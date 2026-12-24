//go:build !windows

package hostbridge

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
)

func quotePOSIX(s string) string {
	out := "'"
	for i := 0; i < len(s); i++ {
		if s[i] == '\'' {
			out += `'\''`
		} else {
			out += string(s[i])
		}
	}
	return out + "'"
}

func launchDetachedProcess(meta detachedJobMeta, extraEnv map[string]string) (detachedJobMeta, error) {
	wrapper := fmt.Sprintf("(%s) >%s 2>&1; ec=$?; printf '%%d\\n' \"$ec\" >%s; exit $ec",
		meta.Command, quotePOSIX(meta.LogPath), quotePOSIX(meta.ExitPath))

	if tmux, err := exec.LookPath("tmux"); err == nil {
		cmd := exec.Command(tmux, "-L", detachedTmuxSocket, "new-session", "-d", "-s", meta.ID, "-c", meta.Dir, "sh", "-c", wrapper)
		cmd.Env = mergeEnv(os.Environ(), extraEnv)
		if err := cmd.Run(); err != nil {
			return meta, fmt.Errorf("start persistent session: %w", err)
		}
		meta.Backend = "tmux"
		meta.TmuxSocket = detachedTmuxSocket
		meta.TmuxSession = meta.ID
		return meta, nil
	}

	cmd := exec.Command("sh", "-c", wrapper)
	cmd.Dir = meta.Dir
	cmd.Env = mergeEnv(os.Environ(), extraEnv)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return meta, fmt.Errorf("start detached process: %w", err)
	}
	meta.Backend = "process"
	meta.PID = cmd.Process.Pid
	_ = cmd.Process.Release()
	return meta, nil
}

func isDetachedProcessAlive(meta detachedJobMeta) bool {
	if meta.Backend == "tmux" && meta.TmuxSocket != "" && meta.TmuxSession != "" {
		return exec.Command("tmux", "-L", meta.TmuxSocket, "has-session", "-t", meta.TmuxSession).Run() == nil
	}
	if meta.PID <= 0 {
		return false
	}
	proc, err := os.FindProcess(meta.PID)
	if err != nil {
		return false
	}
	return proc.Signal(syscall.Signal(0)) == nil
}

func stopDetachedProcess(meta detachedJobMeta) error {
	if meta.Backend == "tmux" && meta.TmuxSocket != "" && meta.TmuxSession != "" {
		return exec.Command("tmux", "-L", meta.TmuxSocket, "kill-session", "-t", meta.TmuxSession).Run()
	}
	if meta.PID <= 0 {
		return nil
	}
	return syscall.Kill(-meta.PID, syscall.SIGTERM)
}
