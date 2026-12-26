package cage

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestChromeManagedPolicyGenerationAndSanitization(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
		if err != nil {
			t.Skip("python unavailable")
		}
	}
	script := "chrome-managed-policy.py"
	dir := t.TempDir()

	// 1. Default policy locks locale, disables preferences sync, restricts WebRTC UDP, omits extension.
	policyFile := filepath.Join(dir, "browser-policy.json")
	cmd := exec.Command(python, script, "--apply", "--lang", "en-US", "--policy-path", policyFile)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("apply default failed: %v\n%s", err, out)
	}
	raw, err := os.ReadFile(policyFile)
	if err != nil {
		t.Fatal(err)
	}
	var policy map[string]any
	if err := json.Unmarshal(raw, &policy); err != nil {
		t.Fatal(err)
	}
	if policy["ApplicationLocaleValue"] != "en-US" {
		t.Fatalf("ApplicationLocaleValue=%v", policy["ApplicationLocaleValue"])
	}
	if policy["WebRtcIPHandlingPolicy"] != "disable_non_proxied_udp" {
		t.Fatalf("WebRtcIPHandlingPolicy=%v", policy["WebRtcIPHandlingPolicy"])
	}
	syncDisabled, _ := json.Marshal(policy["SyncTypesListDisabled"])
	if string(syncDisabled) != `["preferences"]` {
		t.Fatalf("SyncTypesListDisabled=%s", syncDisabled)
	}
	if _, exists := policy["ExtensionInstallForcelist"]; exists {
		t.Fatalf("expected no ExtensionInstallForcelist by default, got %v", policy["ExtensionInstallForcelist"])
	}

	// 2. Enabling Claude in Chrome adds the official extension ID.
	extPolicyFile := filepath.Join(dir, "browser-policy-ext.json")
	cmd = exec.Command(python, script, "--apply", "--lang", "ja-JP", "--claude-extension", "--policy-path", extPolicyFile)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("apply with extension failed: %v\n%s", err, out)
	}
	raw, _ = os.ReadFile(extPolicyFile)
	policy = nil
	_ = json.Unmarshal(raw, &policy)
	listRaw, _ := json.Marshal(policy["ExtensionInstallForcelist"])
	if !strings.Contains(string(listRaw), "fcoeoabgfenejglbffodgkkbkcdhcgfn") {
		t.Fatalf("missing official extension ID in %s", listRaw)
	}

	// 3. Sanitizing Default/Preferences removes synced Chinese language drift for non-zh locale.
	profileDir := filepath.Join(dir, "chrome-profile")
	prefsPath := filepath.Join(profileDir, "Default", "Preferences")
	if err := os.MkdirAll(filepath.Dir(prefsPath), 0o755); err != nil {
		t.Fatal(err)
	}
	seed := `{"intl":{"accept_languages":"zh-CN,zh,en-US,en","selected_languages":"zh-CN,en-US"},"spellcheck":{"dictionaries":["zh-CN"],"dictionary":"zh-CN"}}`
	if err := os.WriteFile(prefsPath, []byte(seed), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd = exec.Command(python, script, "--lang", "en-US", "--sanitize-profile", profileDir)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("sanitize failed: %v\n%s", err, out)
	}
	cleanedRaw, _ := os.ReadFile(prefsPath)
	var cleaned struct {
		Intl struct {
			Accept   string `json:"accept_languages"`
			Selected string `json:"selected_languages"`
		} `json:"intl"`
		Spellcheck struct {
			Dictionaries []string `json:"dictionaries"`
			Dictionary   string   `json:"dictionary"`
		} `json:"spellcheck"`
	}
	if err := json.Unmarshal(cleanedRaw, &cleaned); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(cleaned.Intl.Accept), "zh") || strings.Contains(strings.ToLower(cleaned.Intl.Selected), "zh") {
		t.Fatalf("Chinese language drift remained after sanitize: %+v", cleaned.Intl)
	}
	if !strings.HasPrefix(cleaned.Intl.Accept, "en-US") || !slices.Equal(cleaned.Spellcheck.Dictionaries, []string{"en-US"}) || cleaned.Spellcheck.Dictionary != "en-US" {
		t.Fatalf("unexpected sanitized prefs: %+v", cleaned)
	}
}
