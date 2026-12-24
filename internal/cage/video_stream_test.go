package cage

import (
	"encoding/json"
	"os/exec"
	"testing"
)

func TestVideoStreamCapabilitiesAndFraming(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
		if err != nil {
			t.Skip("python unavailable")
		}
	}
	// 1. Capabilities probe returns valid JSON schema.
	out, err := exec.Command(python, "video-stream.py", "--capabilities").CombinedOutput()
	if err != nil {
		t.Fatalf("capabilities failed: %v\n%s", err, out)
	}
	var caps struct {
		Available bool   `json:"available"`
		Codec     string `json:"codec"`
		Chroma    string `json:"chroma"`
		FPS       int    `json:"fps"`
	}
	if err := json.Unmarshal(out, &caps); err != nil {
		t.Fatalf("invalid capabilities JSON %q: %v", out, err)
	}
	if caps.Codec != "avc1.f40032" || caps.Chroma != "4:4:4" || caps.FPS != 60 {
		t.Fatalf("unexpected capabilities: %+v", caps)
	}

	// 2. Pack/unpack and Annex-B keyframe/delta access unit splitting.
	pyTest := `
import importlib.util
spec = importlib.util.spec_from_file_location("vs", "video-stream.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

stream = (
    b"\x00\x00\x00\x01\x67\x44\x00\x32"
    b"\x00\x00\x00\x01\x68\xce\x3c\x80"
    b"\x00\x00\x00\x01\x65\x88\x84\x00"
    b"\x00\x00\x00\x01\x41\x9a\x22\x11"
)
units = m.split_access_units(stream)
assert len(units) == 2, units
assert units[0][1] is True and units[1][1] is False, units
framed = m.pack_video_frame(units[0][0], 123456, True)
key, ts, payload = m.unpack_video_frame(framed)
assert key is True and ts == 123456 and payload == units[0][0]
`
	if out, err := exec.Command(python, "-c", pyTest).CombinedOutput(); err != nil {
		t.Fatalf("framing test failed: %v\n%s", err, out)
	}
}
