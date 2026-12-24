package instances

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/guestprofile"
)

func TestInstancesRegistryLifecycle(t *testing.T) {
	root := t.TempDir()
	defaultCfg := filepath.Join(root, "config.json")

	items, err := List(root, defaultCfg)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || !items[0].Default || !items[0].Current {
		t.Fatalf("expected default current instance, got %+v", items)
	}

	// Create two instances with independent guest profiles.
	a, err := Create(root, "Work Account", "isolated work profile")
	if err != nil {
		t.Fatal(err)
	}
	b, err := Create(root, "Work Account", "second profile")
	if err != nil {
		t.Fatal(err)
	}
	if a.ID == b.ID {
		t.Fatalf("expected unique IDs, got %q and %q", a.ID, b.ID)
	}
	if RegistryRoot(a.ProfileDir) != filepath.Clean(root) {
		t.Fatalf("RegistryRoot(%q) = %q, want %q", a.ProfileDir, RegistryRoot(a.ProfileDir), root)
	}
	gpA, err := guestprofile.Load(a.ProfileDir)
	if err != nil || gpA == nil {
		t.Fatalf("missing guest profile for %s: %v", a.ID, err)
	}
	gpB, err := guestprofile.Load(b.ProfileDir)
	if err != nil || gpB == nil {
		t.Fatalf("missing guest profile for %s: %v", b.ID, err)
	}
	if gpA.Hostname == gpB.Hostname && gpA.Username == gpB.Username {
		t.Fatalf("expected independent identities, got identical %+v", gpA)
	}

	// Refuse removing default or currently active instance.
	if err := Remove(root, DefaultID, defaultCfg, false); err == nil {
		t.Fatal("must refuse removing default instance")
	}
	if err := Remove(root, a.ID, a.ConfigPath, false); err == nil {
		t.Fatal("must refuse removing active instance")
	}

	// Remove with purge deletes data directory.
	if err := Remove(root, b.ID, defaultCfg, true); err != nil {
		t.Fatalf("remove b failed: %v", err)
	}
	if _, err := os.Stat(b.ProfileDir); !os.IsNotExist(err) {
		t.Fatalf("expected %s deleted, stat err=%v", b.ProfileDir, err)
	}
}
