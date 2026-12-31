package workbench

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/guestprofile"
)

func TestAudioOutputSleepsAndCapturesFirstNotification(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("the audio server runs on Linux")
	}
	for _, bin := range []string{"python3", "pulseaudio", "pactl", "parec", "paplay"} {
		if _, err := exec.LookPath(bin); err != nil {
			t.Skipf("PulseAudio integration requires %s", bin)
		}
	}
	profile, err := guestprofile.New(guestprofile.Options{AudioModel: "scarlett-solo-4"})
	if err != nil {
		t.Fatal(err)
	}
	script, err := os.ReadFile("../cage/guest-audio.sh")
	if err != nil {
		t.Fatal(err)
	}
	_, cfg, _ := strings.Cut(string(script), "<<'PULSE'\n")
	cfg, _, found := strings.Cut(cfg, "\nPULSE\n")
	if !found {
		t.Fatal("audio provisioning omitted the PulseAudio configuration")
	}
	command := func(url string) string {
		return profile.Linux(audioCaptureCommand(httptest.NewRequest("GET", url, nil)))
	}
	monitor, err := os.ReadFile("../cage/guest-audio-monitor.py")
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal([]string{profile.Linux(cfg), profile.Linux(string(monitor)), command("/api/audio?silence=compact"), command("/api/audio")})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "python3", "-IS", "audio_monitor_test.py")
	cmd.Stdin = bytes.NewReader(input)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("audio output: %v\n%s", err, output)
	}
}
