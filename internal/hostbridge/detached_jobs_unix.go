//go:build !windows

package hostbridge

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"

	"github.com/Lee-xeo/Claude-Cage/shared/processid"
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
	shell, err := shellCommand(meta.Command, meta.Shell)
	if err != nil {
		return meta, err
	}
	wrapper := fmt.Sprintf("%s -c %s >%s 2>&1; ec=$?; printf '%%d\\n' \"$ec\" >%s; exit $ec",
		quotePOSIX(shell.Path), quotePOSIX(meta.Command), quotePOSIX(meta.LogPath), quotePOSIX(meta.ExitPath))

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

	// Only the original session leader signals its own group. The controller
	// never sends a signal to a group by a saved numeric ID.
	cmd := exec.Command("sh", "-c", `trap 'trap "" TERM; kill -TERM 0; exit 143' TERM
(`+wrapper+`) &
wait "$!"`)
	cmd.Dir = meta.Dir
	cmd.Env = mergeEnv(os.Environ(), extraEnv)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return meta, fmt.Errorf("start detached process: %w", err)
	}
	meta.Backend = "process"
	meta.PID = cmd.Process.Pid
	meta.StartToken = processid.StartToken(meta.PID)
	if meta.StartToken == "" {
		if _, done := readDetachedExitCode(meta.ExitPath); !done {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return meta, fmt.Errorf("cannot identify detached process")
		}
	}
	// Reap a direct child while this bridge is still alive.
	go func() { _ = cmd.Wait() }()
	return meta, nil
}

func isDetachedProcessAlive(meta detachedJobMeta) bool {
	if meta.Backend == "tmux" && meta.TmuxSocket != "" && meta.TmuxSession != "" {
		return exec.Command("tmux", "-L", meta.TmuxSocket, "has-session", "-t", "="+meta.TmuxSession).Run() == nil
	}
	if !matchesDetachedProcess(meta) {
		return false
	}
	return syscall.Kill(meta.PID, 0) == nil
}

func matchesDetachedProcess(meta detachedJobMeta) bool {
	return meta.Backend == "process" && meta.PID > 0 && meta.StartToken != "" && processid.StartToken(meta.PID) == meta.StartToken
}

func stopDetachedProcess(meta detachedJobMeta) error {
	if meta.Backend == "tmux" && meta.TmuxSocket != "" && meta.TmuxSession != "" {
		return exec.Command("tmux", "-L", meta.TmuxSocket, "kill-session", "-t", "="+meta.TmuxSession).Run()
	}
	if meta.PID <= 0 || meta.StartToken == "" {
		return fmt.Errorf("missing detached process identity")
	}
	// FindProcess obtains a pidfd where supported. Verify after opening it.
	proc, err := os.FindProcess(meta.PID)
	if err != nil {
		return err
	}
	defer proc.Release()
	if !matchesDetachedProcess(meta) {
		return fmt.Errorf("detached process identity changed")
	}
	return proc.Signal(syscall.SIGTERM)
}
