package cage

import (
	"regexp"
	"strings"
	"testing"
)

// The agent does not start when a module it imports is missing in the guest.
func TestBrowserAgentModulesAreProvisioned(t *testing.T) {
	modules := regexp.MustCompile(`from "\./([a-z-]+\.mjs)"`).FindAllStringSubmatch(browserAgent, -1)
	if !strings.Contains(browserAgent, `from "./browser-editor-terminal.mjs"`) {
		t.Fatal("the agent lost its editor terminal module")
	}
	for _, script := range []string{DefaultConfig().SetupScript(), DefaultConfig().StartScript()} {
		for _, module := range modules {
			if !strings.Contains(script, "sudo tee /usr/local/lib/"+module[1]+" >/dev/null") {
				t.Errorf("browser agent module is not installed: %s", module[1])
			}
		}
	}
}

func TestFirefoxProvisioningUsesOnlyFirefox(t *testing.T) {
	for _, script := range []string{DefaultConfig().SetupScript(), DefaultConfig().StartScript()} {
		for _, retired := range []string{"/usr/bin/chromium", "--remote-debugging-pipe", "--disable-blink-features", "/etc/chromium/policies/managed/command-line-warnings.json"} {
			if strings.Contains(script, retired) {
				t.Errorf("obsolete launcher in guest script: %s", retired)
			}
		}
		for _, required := range []string{"/usr/bin/firefox-esr", "/usr/local/lib/firefox.mjs", "/usr/local/lib/firefox-profile.py", "ExecStartPre=+/usr/local/libexec/browser-ports"} {
			if !strings.Contains(script, required) {
				t.Errorf("missing Firefox dependency: %s", required)
			}
		}
	}
}
