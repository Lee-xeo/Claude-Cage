// Package workbench owns the trusted host UI; guest web content never runs in it.
package desktopclient

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/Lee-xeo/Claude-Cage/internal/controlapi"
	"github.com/Lee-xeo/Claude-Cage/internal/host"
)

// CheckWorkbenchPreferences checks whether the controller can load the
// profile before releasing a running instance or replacing its preferences.
func CheckWorkbenchPreferences(profile string) error {
	_, err := ReadWorkbenchPreferences(profile, controlapi.Preferences{})
	return err
}

// ReadWorkbenchPreferences distinguishes a new profile from a failed read.
// The controller saves these settings again while preparing the environment.
func ReadWorkbenchPreferences(profile string, defaults controlapi.Preferences) (controlapi.Preferences, error) {
	path := filepath.Join(profile, "workbench.json")
	// An unavailable symlink target also produces ENOENT. Only a missing
	// directory entry is a new profile.
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return defaults, nil
	}
	if err == nil && info.Mode()&os.ModeSymlink != 0 {
		info, err = os.Stat(path)
	}
	const unreadable = "无法读取 workbench.json。请检查文件权限后重试。"
	if err != nil || !info.Mode().IsRegular() {
		return controlapi.Preferences{}, errors.New(unreadable)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return controlapi.Preferences{}, errors.New(unreadable)
	}
	// Existing profiles without these fields used manual language settings
	// and did not disable the built-in commands plugin.
	prefs := &defaults
	prefs.AutoLanguage = false
	prefs.HostPluginsOff = ""
	if !utf8.Valid(data) || json.Unmarshal(data, &prefs) != nil || prefs == nil || !validJSONSurrogates(data) {
		return controlapi.Preferences{}, errors.New("workbench.json 格式无效。请修复文件或从备份恢复后重试。")
	}
	return *prefs, nil
}

// Unmarshal has already checked the escape syntax, but accepts lone UTF-16
// surrogates. Skip escaped backslashes and require each surrogate to pair.
func validJSONSurrogates(data []byte) bool {
	for i := 0; i+6 <= len(data); i++ {
		if data[i] != '\\' {
			continue
		}
		if data[i+1] != 'u' {
			i++
			continue
		}
		first, _ := strconv.ParseUint(string(data[i+2:i+6]), 16, 16)
		if !utf16.IsSurrogate(rune(first)) {
			continue
		}
		if i+12 > len(data) || string(data[i+6:i+8]) != "\\u" {
			return false
		}
		second, _ := strconv.ParseUint(string(data[i+8:i+12]), 16, 16)
		if utf16.DecodeRune(rune(first), rune(second)) == utf8.RuneError {
			return false
		}
		i += 11
	}
	return true
}

func WritePrivate(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if err = host.EnsurePrivateDir(filepath.Dir(path)); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".cage-write-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = host.ProtectFile(f.Name()); err == nil {
		_, err = f.Write(append(b, '\n'))
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
