//go:build windows

package hostbridge

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"github.com/Lee-xeo/Claude-Cage/shared/processid"
	"golang.org/x/sys/windows"
)

const (
	winCreateNewProcessGroup = 0x00000200
	winCreateNoWindow        = 0x08000000
)

func launchDetachedProcess(meta detachedJobMeta, extraEnv map[string]string) (detachedJobMeta, error) {
	scriptPath := filepath.Join(filepath.Dir(meta.LogPath), meta.ID+".ps1")
	exitEsc := strings.ReplaceAll(meta.ExitPath, "'", "''")
	dirEsc := strings.ReplaceAll(meta.Dir, "'", "''")

	var body string
	if meta.Shell == "cmd" {
		body = fmt.Sprintf(
			"Set-Location -LiteralPath '%s'\r\ncmd /c %s\r\n$ec = $LASTEXITCODE\r\nif ($null -eq $ec) { $ec = 0 }\r\n[System.IO.File]::WriteAllText('%s', \"$ec\")\r\nexit $ec\r\n",
			dirEsc, quotePSArg(meta.Command), exitEsc,
		)
	} else {
		body = fmt.Sprintf(
			"Set-Location -LiteralPath '%s'\r\n$ErrorActionPreference = 'Continue'\r\n$ec = 0\r\ntry {\r\n%s\r\n  if ($null -ne $LASTEXITCODE) { $ec = $LASTEXITCODE }\r\n} catch {\r\n  [Console]::Error.WriteLine($_)\r\n  $ec = 1\r\n}\r\n[System.IO.File]::WriteAllText('%s', \"$ec\")\r\nexit $ec\r\n",
			dirEsc, meta.Command, exitEsc,
		)
	}
	if err := os.WriteFile(scriptPath, []byte(body), 0o600); err != nil {
		return meta, err
	}
	ps := "powershell"
	if _, err := exec.LookPath("pwsh"); err == nil {
		ps = "pwsh"
	}
	cmd := exec.Command(ps, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath)
	cmd.Dir = meta.Dir
	cmd.Env = mergeEnv(os.Environ(), extraEnv)
	logFile, err := os.OpenFile(meta.LogPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err == nil {
		cmd.Stdout = logFile
		cmd.Stderr = logFile
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: winCreateNewProcessGroup | winCreateNoWindow,
		HideWindow:    true,
	}
	if err := cmd.Start(); err != nil {
		if logFile != nil {
			_ = logFile.Close()
		}
		_ = os.Remove(scriptPath)
		return meta, fmt.Errorf("start detached process: %w", err)
	}
	if logFile != nil {
		_ = logFile.Close()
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
	_ = cmd.Process.Release()
	return meta, nil
}

func quotePSArg(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// Validate the creation time on the very handle that will be signaled.
func openDetachedProcess(meta detachedJobMeta, access uint32) (windows.Handle, error) {
	if meta.Backend != "process" || meta.PID <= 0 || meta.StartToken == "" {
		return 0, fmt.Errorf("missing detached process identity")
	}
	h, err := windows.OpenProcess(access|windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(meta.PID))
	if err != nil {
		return 0, err
	}
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil || strconv.FormatInt(created.Nanoseconds(), 10) != meta.StartToken {
		windows.CloseHandle(h)
		return 0, fmt.Errorf("detached process identity changed")
	}
	return h, nil
}

func isDetachedProcessAlive(meta detachedJobMeta) bool {
	h, err := openDetachedProcess(meta, 0)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	wait, err := windows.WaitForSingleObject(h, 0)
	return err == nil && wait == uint32(windows.WAIT_TIMEOUT)
}

func stopDetachedProcess(meta detachedJobMeta) error {
	h, err := openDetachedProcess(meta, windows.PROCESS_TERMINATE)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(h)
	if err := windows.TerminateProcess(h, 1); err != nil {
		return err
	}
	wait, err := windows.WaitForSingleObject(h, 2000)
	if err != nil {
		return err
	}
	if wait != windows.WAIT_OBJECT_0 {
		return fmt.Errorf("could not confirm detached process exit")
	}
	return nil
}
