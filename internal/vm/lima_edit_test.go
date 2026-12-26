package vm

import (
	"errors"
	"github.com/lima-vm/lima/v2/pkg/limatype/dirnames"
	"github.com/lima-vm/lima/v2/pkg/store"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The first editor may be between validation and rename. Even an empty edit
// must wait to inspect the file, and both must observe a launch while queued.
func TestLimaEditQueuedLaunch(t *testing.T) {
	const name = "p-12345678"
	l := newTestLima(t)
	none := []Mount{}
	if err := l.Create(t.Context(), name, "template:debian-13", Settings{Mounts: &none, CPUs: 2}, io.Discard); err != nil {
		t.Fatal(err)
	}
	dir, err := dirnames.InstanceDir(name)
	if err != nil {
		t.Fatal(err)
	}
	key := dir
	if runtime.GOOS == "windows" {
		key = strings.ToLower(dir)
	}
	path := filepath.Join(dir, "lima.yaml")
	old, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	unlock, err := lockLimaConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 2)
	for _, settings := range []Settings{{}, {CPUs: 3}} {
		go func() { done <- l.Edit(t.Context(), name, settings) }()
	}
	// Observe registration instead of relying on the scheduler or sleeping.
	deadline := time.After(10 * time.Second)
	for {
		configLocks.Lock()
		queued := configLocks.byDir[key].users == 3
		configLocks.Unlock()
		if queued {
			break
		}
		select {
		case err := <-done:
			unlock()
			<-done
			t.Fatalf("editor returned before release: %v", err)
		case <-deadline:
			unlock()
			t.Fatal("editors did not queue")
		default:
			runtime.Gosched()
		}
	}
	err = store.RecordHostAgentLaunch(dir, os.Getpid())
	unlock()
	for range 2 {
		if got := <-done; !errors.Is(got, ErrStartPending) {
			t.Errorf("queued editor ignored pending launch: %v", got)
		}
	}
	if err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != string(old) {
		t.Fatalf("pending launch did not preserve configuration: %v", err)
	}
	configLocks.Lock()
	defer configLocks.Unlock()
	if configLocks.byDir[key] != nil {
		t.Error("idle lock retained")
	}
}

// Exercise repeated reads interleaved with real renames, not just a burst
// of edits whose inspections may all finish before the first replacement.
func TestLimaEditInterleaved(t *testing.T) {
	const name = "p-12345678"
	l := newTestLima(t)
	none := []Mount{}
	if err := l.Create(t.Context(), name, "template:debian-13", Settings{Mounts: &none, CPUs: 2}, io.Discard); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	done := make(chan error, 2)
	for _, writer := range []bool{false, true} {
		go func() {
			<-start
			for i := range 6 {
				settings := Settings{}
				if writer {
					settings.CPUs = 3 + i%2
				}
				if err := l.Edit(t.Context(), name, settings); err != nil {
					done <- err
					return
				}
			}
			done <- nil
		}()
	}
	close(start)
	for range 2 {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	if inst, err := l.Get(t.Context(), name); err != nil || inst.CPUs != 4 {
		t.Fatalf("final instance: %+v, %v", inst, err)
	}
}
