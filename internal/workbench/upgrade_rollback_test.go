package workbench

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func TestUpgradeSnapshotCreateVerifyRestoreAndPrune(t *testing.T) {
	profile := t.TempDir()
	origCfg := []byte(`{"proxy_url":"socks5://127.0.0.1:17896"}`)
	origPrefs := []byte(`{"balanced_display":true}`)
	if err := os.WriteFile(filepath.Join(profile, "config.json"), origCfg, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "workbench.json"), origPrefs, 0o600); err != nil {
		t.Fatal(err)
	}

	snap, err := createUpgradeSnapshot(profile, "component-update")
	if err != nil {
		t.Fatal(err)
	}
	if !snap.Verified || !slices.Equal(snap.Files, []string{"config.json", "workbench.json"}) {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}

	// Mutate live files, then restore from verified snapshot.
	if err := os.WriteFile(filepath.Join(profile, "config.json"), []byte(`{"broken":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	restored, err := restoreUpgradeSnapshot(profile, snap.ID)
	if err != nil {
		t.Fatalf("restoreUpgradeSnapshot: %v", err)
	}
	if !slices.Equal(restored, []string{"config.json", "workbench.json"}) {
		t.Fatalf("unexpected restored list: %v", restored)
	}
	got, _ := os.ReadFile(filepath.Join(profile, "config.json"))
	if string(got) != string(origCfg) {
		t.Fatalf("config not restored: got %s want %s", got, origCfg)
	}

	// Reject corrupted archive.
	badArchive := filepath.Join(upgradeBackupsDir(profile), snap.ID+".tar.gz")
	data, err := os.ReadFile(badArchive)
	if err != nil {
		t.Fatal(err)
	}
	data[len(data)-8] ^= 1 // gzip checksum, beyond the tar end-of-archive marker
	if err := os.WriteFile(badArchive, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := restoreUpgradeSnapshot(profile, snap.ID); err == nil {
		t.Fatal("accepted a corrupted gzip checksum")
	}
	_ = os.WriteFile(badArchive, []byte("not-gzip"), 0o600)
	if _, err := restoreUpgradeSnapshot(profile, snap.ID); err == nil {
		t.Fatal("expected corrupted archive to be rejected")
	}

	// Reject path-traversal entry in tar.gz.
	travPath := filepath.Join(t.TempDir(), "trav.tar.gz")
	f, _ := os.Create(travPath)
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	_ = tw.WriteHeader(&tar.Header{Name: "../evil.json", Mode: 0o600, Size: 2})
	_, _ = tw.Write([]byte("{}"))
	_ = tw.Close()
	_ = gz.Close()
	_ = f.Close()
	if _, err := verifyTarGzIntegrity(travPath); err == nil {
		t.Fatal("expected traversal entry to be rejected")
	}

	// Verify retention pruning keeps latest 5 snapshots.
	profile2 := t.TempDir()
	_ = os.WriteFile(filepath.Join(profile2, "config.json"), origCfg, 0o600)
	for range 7 {
		if _, err := createUpgradeSnapshot(profile2, "prune-test"); err != nil {
			t.Fatal(err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if list := listUpgradeSnapshots(profile2); len(list) != upgradeSnapshotKeep {
		t.Fatalf("expected %d kept snapshots, got %d", upgradeSnapshotKeep, len(list))
	}
}

func TestUpgradeSnapshotsHTTPEndpoints(t *testing.T) {
	s := testServer(t)
	s.preferences.HostTools = true
	s.preferences.ProjectFileCache = false
	if err := writePrivate(filepath.Join(s.profile, "workbench.json"), s.preferences); err != nil {
		t.Fatal(err)
	}
	snap, err := createUpgradeSnapshot(s.profile, "manual")
	if err != nil {
		t.Fatal(err)
	}
	listed := desktopRequestForTest(s, http.MethodGet, "/api/environment/upgrade-snapshots", nil)
	if listed.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listed.Code, listed.Body.String())
	}
	var payload struct {
		Snapshots []upgradeSnapshot `json:"snapshots"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Snapshots) != 1 || payload.Snapshots[0].ID != snap.ID {
		t.Fatalf("unexpected snapshots: %+v", payload.Snapshots)
	}
	s.preferences.HostTools = false
	s.preferences.HostPluginsOff = "commands"
	s.preferences.ProjectFileCache = true
	if err := writePrivate(filepath.Join(s.profile, "workbench.json"), s.preferences); err != nil {
		t.Fatal(err)
	}
	rollback := func() int {
		return desktopRequestForTest(s, http.MethodPost, "/api/environment/upgrade-snapshots/rollback", []byte(`{"id":"`+snap.ID+`"}`)).Code
	}
	s.op.Lock()
	code := rollback()
	s.op.Unlock()
	if code != http.StatusConflict {
		t.Fatalf("rollback raced another lifecycle operation: %d", code)
	}
	s.ready = true
	if rollback() != http.StatusConflict {
		t.Fatal("rollback allowed a running environment")
	}
	s.ready = false
	s.jobs.mu.Lock()
	s.jobs.state = Job{ID: "pending", Kind: "start", Running: true}
	s.jobs.mu.Unlock()
	if rollback() != http.StatusConflict {
		t.Fatal("rollback allowed a job waiting for the operation lock")
	}
	s.jobs.mu.Lock()
	s.jobs.state = Job{}
	s.jobs.mu.Unlock()
	s.closing = true
	if code := rollback(); code != http.StatusServiceUnavailable {
		t.Fatalf("rollback during shutdown returned %d, want 503", code)
	}
	s.closing = false
	rolled := desktopRequestForTest(s, http.MethodPost, "/api/environment/upgrade-snapshots/rollback", []byte(`{"id":"`+snap.ID+`"}`))
	if rolled.Code != http.StatusOK {
		t.Fatalf("rollback status=%d body=%s", rolled.Code, rolled.Body.String())
	}
	var disk Preferences
	raw, err := os.ReadFile(filepath.Join(s.profile, "workbench.json"))
	if err != nil || json.Unmarshal(raw, &disk) != nil || disk.HostTools || disk.HostPluginsOff != "commands" || s.preferences.HostTools || s.preferences.HostPluginsOff != "commands" {
		t.Fatalf("rollback changed current host grants: %v", err)
	}
	if s.preferences.ProjectFileCache {
		t.Fatal("successful rollback left stale in-memory preferences")
	}
}

func TestUpgradeSnapshotUsesSharedRegistryLock(t *testing.T) {
	root := t.TempDir()
	profile := filepath.Join(root, "instances", "secondary")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(profile, "config.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	snap, err := createUpgradeSnapshot(profile, "manual")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "instances.lock")); err != nil {
		t.Fatalf("snapshot missed the shared registry lock: %v", err)
	}
	if _, err := restoreUpgradeSnapshot(profile, snap.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(profile, "instances.lock")); !os.IsNotExist(err) {
		t.Fatalf("snapshot used a private registry lock: %v", err)
	}
}

func TestUpgradeSnapshotFailureRestoresAllReplacedFiles(t *testing.T) {
	for _, preexisting := range []bool{true, false} {
		dir := t.TempDir()
		cfg := filepath.Join(dir, "config.json")
		prefs := filepath.Join(dir, "workbench.json")
		for _, path := range []string{cfg, prefs} {
			if err := os.WriteFile(path, []byte(`{"value":"old"}`), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		snap, err := createUpgradeSnapshot(dir, "manual")
		if err != nil {
			t.Fatal(err)
		}
		const live = `{"value":"live"}`
		if preexisting {
			err = os.WriteFile(cfg, []byte(live), 0o600)
		} else {
			err = os.Remove(cfg)
		}
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(prefs, []byte(live), 0o600); err != nil {
			t.Fatal(err)
		}
		denied := errors.New("file in use")
		files, err := restoreUpgradeFiles(dir, snap.ID, nil, func(src, dst string) error {
			if dst == prefs {
				return denied
			}
			return os.Rename(src, dst)
		})
		if !errors.Is(err, denied) || len(files) != 0 {
			t.Fatalf("rollback reported partial success: %v %v", files, err)
		}
		got, err := os.ReadFile(cfg)
		if preexisting && (err != nil || string(got) != live) || !preexisting && !os.IsNotExist(err) {
			t.Fatalf("config existence=%v, got %s %v", preexisting, got, err)
		}
		if got, err := os.ReadFile(prefs); err != nil || string(got) != live {
			t.Fatalf("untouched preferences changed: %s %v", got, err)
		}
		if _, err := os.Stat(filepath.Join(dir, upgradeJournal)); !os.IsNotExist(err) {
			t.Fatalf("rollback journal left after successful undo: %v", err)
		}
	}
}

func TestUpgradeSnapshotRecoversInterruptedReplacement(t *testing.T) {
	dir := t.TempDir()
	journal := filepath.Join(dir, upgradeJournal)
	if err := os.Mkdir(journal, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := stageUpgradeFile(filepath.Join(journal, "snapshot"), []byte("snapshot-20261225T010203Z-aabbcc")); err != nil {
		t.Fatal(err)
	}
	cfg := filepath.Join(dir, "config.json")
	if err := os.WriteFile(cfg, []byte(`{"live":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := prepareUpgradeFile(dir, journal, "config.json", []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(journal, "config.json.new"), cfg); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := recoverInterruptedUpgrade(dir); err != nil {
			t.Fatal(err)
		}
		if got, err := os.ReadFile(cfg); err != nil || string(got) != `{"live":true}` {
			t.Fatalf("recovery lost original configuration: %s %v", got, err)
		}
	}
}

func TestUpgradeSnapshotRequiresLocalWindow(t *testing.T) {
	s := testServer(t)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/environment/upgrade-snapshots"},
		{http.MethodPost, "/api/environment/upgrade-snapshots/rollback"},
	} {
		if w := request(s, tc.method, tc.path, s.origin, "{}", true); w.Code != http.StatusForbidden {
			t.Fatalf("%s %s with session only returned %d", tc.method, tc.path, w.Code)
		}
	}
}
