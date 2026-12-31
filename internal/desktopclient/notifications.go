package desktopclient

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
)

const NotificationPreferenceFile = "notifications.json"

type NotificationPreferences struct {
	TurnCompletion string `json:"turn_completion"`
	Approval       string `json:"approval"`
	Sound          bool   `json:"sound"`
}

// Notifications stay off until the user enables them in Settings, so a fresh
// install never triggers a system permission prompt. A saved file is an
// explicit choice and is always honored as written.
func defaultNotificationPreferences() NotificationPreferences {
	return NotificationPreferences{
		TurnCompletion: "off",
		Approval:       "off",
		Sound:          true,
	}
}

func validNotificationMode(mode string) bool {
	return mode == "unfocused" || mode == "always" || mode == "off"
}

func LoadNotificationPreferences(profile string) NotificationPreferences {
	pref, err := readNotificationPreferences(profile)
	if err != nil {
		return defaultNotificationPreferences()
	}
	return pref
}

// Background delivery can safely fall back to silence. An editor needs to
// distinguish a new profile from a file it must not overwrite.
func readNotificationPreferences(profile string) (NotificationPreferences, error) {
	pref := defaultNotificationPreferences()
	data, err := os.ReadFile(filepath.Join(profile, NotificationPreferenceFile))
	if os.IsNotExist(err) {
		return pref, nil
	}
	if err != nil {
		return pref, err
	}
	if err := json.Unmarshal(data, &pref); err != nil {
		return defaultNotificationPreferences(), err
	}
	if !validNotificationMode(pref.TurnCompletion) {
		pref.TurnCompletion = "off"
	}
	if !validNotificationMode(pref.Approval) {
		pref.Approval = "off"
	}
	return pref, nil
}

func (s *Endpoint) notificationProfileDir() string {
	if s.AppUpdateConfigPath != "" {
		return filepath.Dir(s.AppUpdateConfigPath)
	}
	return s.Profile
}

type notificationPatch struct {
	TurnCompletion *string `json:"turn_completion"`
	Approval       *string `json:"approval"`
	Sound          *bool   `json:"sound"`
}

func (s *Endpoint) saveNotificationPatch(profile string, patch notificationPatch) (NotificationPreferences, error) {
	// Endpoints are created per request. Serialize only the local file merge
	// on their shared listener state, never the request or response stream.
	s.notificationMu.Lock()
	defer s.notificationMu.Unlock()
	pref, err := readNotificationPreferences(profile)
	if err != nil {
		return pref, err
	}
	if patch.TurnCompletion != nil {
		pref.TurnCompletion = *patch.TurnCompletion
	}
	if patch.Approval != nil {
		pref.Approval = *patch.Approval
	}
	if patch.Sound != nil {
		pref.Sound = *patch.Sound
	}
	return pref, WritePrivate(filepath.Join(profile, NotificationPreferenceFile), pref)
}

func (s *Endpoint) NotificationPreferences(w http.ResponseWriter, r *http.Request) {
	profile := s.notificationProfileDir()
	if r.Method == http.MethodPost {
		var patch notificationPatch
		if !ReadJSON(w, r, &patch, 2048) {
			return
		}
		if (patch.TurnCompletion != nil && !validNotificationMode(*patch.TurnCompletion)) ||
			(patch.Approval != nil && !validNotificationMode(*patch.Approval)) {
			http.Error(w, "请选择有效的通知方式。", http.StatusBadRequest)
			return
		}
		pref, err := s.saveNotificationPatch(profile, patch)
		if err != nil {
			http.Error(w, "无法保存通知设置，请重试。", http.StatusInternalServerError)
			return
		}
		JSONReply(w, pref)
		return
	}
	pref, err := readNotificationPreferences(profile)
	if err != nil {
		http.Error(w, "无法读取通知设置。请检查 notifications.json 文件后重试。", http.StatusInternalServerError)
		return
	}
	JSONReply(w, pref)
}
