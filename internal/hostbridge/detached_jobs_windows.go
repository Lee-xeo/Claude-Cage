//go:build windows

package hostbridge

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

const (
	winCreateNewProcessGroup = 0x00000200
	winCreateNoWindow        = 0x08000000
)

func launchDetachedProcess(meta detachedJobMeta, extraEnv map[string]string) (detachedJobMeta, error) {
	scriptPath := filepath.Join(filepath.Dir(meta.LogPath), meta.ID+".ps1")
	logEsc := strings.ReplaceAll(meta.LogPath, "'", "''")
	_ = logEsc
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
	_ = cmd.Process.Release()
	return meta, nil
}

func quotePSArg(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func isDetachedProcessAlive(meta detachedJobMeta) bool {
	if meta.PID <= 0 {
		return false
	}
	h, err := syscall.OpenProcess(syscall.PROCESS_QUERY_INFORMATION, false, uint32(meta.PID))
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(h)
	var code uint32
	if err := syscall.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	const stillActive = 259
	return code == stillActive
}

func stopDetachedProcess(meta detachedJobMeta) error {
	if meta.PID <= 0 {
		return nil
	}
	proc, err := os.FindProcess(meta.PID)
	if err != nil {
		return err
	}
	return proc.Kill()
}
