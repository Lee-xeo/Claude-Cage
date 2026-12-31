package diagnostics

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestStreamRotationKeepsFilesWrittenWithinTheSameClockTick(t *testing.T) {
	s := New(t.TempDir())
	s.fileBytes = 1200
	s.maxBytes = 100000
	fixed := time.Now()
	s.now = func() time.Time { return fixed }
	w := s.Stream("setup", "info")
	var input strings.Builder
	for i := 0; i < 200; i++ {
		fmt.Fprintf(&input, "package %d installed\n", i)
	}
	if _, err := w.Write([]byte(input.String())); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	events := readEvents(t, s)
	if len(events) != 200 {
		t.Fatalf("rotations within a single clock tick lost events: got %d, want 200", len(events))
	}
	seen := map[string]bool{}
	for _, ev := range events {
		seen[ev.Message] = true
	}
	for i := 0; i < 200; i++ {
		if !seen[fmt.Sprintf("package %d installed", i)] {
			t.Fatalf("package %d event missing", i)
		}
	}
}
