package desktopclient

import (
	"os"
	"path/filepath"

	"github.com/Lee-xeo/Claude-Cage/internal/host"
)

// LockInstanceRegistry serializes read-modify-write across desktop windows,
// the CLI and snapshot restores. Its inode survives registry replacement.
func LockInstanceRegistry(rootDir string) (func(), error) {
	if err := host.EnsurePrivateDir(rootDir); err != nil {
		return nil, err
	}
	f, err := openControlLockFile(filepath.Join(rootDir, "instances.lock"), os.O_CREATE|os.O_RDWR)
	if err != nil {
		return nil, err
	}
	if err := WaitForControllerProbe(func() error { return LockController(f) }, ControllerLockContended); err != nil {
		f.Close()
		return nil, err
	}
	return func() {
		_ = UnlockController(f)
		_ = f.Close()
	}, nil
}

// InstanceRegistryRoot resolves the shared root directory even when running inside
// <root>/instances/<id>, so every instance observes the same registry.
func InstanceRegistryRoot(currentProfile string) string {
	clean := filepath.Clean(currentProfile)
	parent := filepath.Dir(clean)
	if filepath.Base(parent) == "instances" {
		return filepath.Dir(parent)
	}
	return clean
}
