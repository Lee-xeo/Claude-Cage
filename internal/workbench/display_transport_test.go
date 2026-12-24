package workbench

import (
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
)

func TestDisplayTransportValidation(t *testing.T) {
	cfg := cage.DefaultConfig()
	profile := t.TempDir()
	for _, valid := range []string{"", "rfb", "video"} {
		in := settingsView(cfg, Preferences{Keyboard: "native", DisplayTransport: valid})
		_, prefs, err := proposedSettings(in, cfg, profile)
		if err != nil || prefs.DisplayTransport != valid {
			t.Fatalf("expected valid transport %q, got %q err=%v", valid, prefs.DisplayTransport, err)
		}
	}
	bad := settingsView(cfg, Preferences{Keyboard: "native", DisplayTransport: "rdp"})
	if _, _, err := proposedSettings(bad, cfg, profile); err == nil {
		t.Fatal("expected invalid display_transport to be rejected")
	}
}
