package workbench

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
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
	snap, err := createUpgradeSnapshot(s.profile, "manual")
	if err != nil {
		t.Fatal(err)
	}
	listed := request(s, http.MethodGet, "/api/environment/upgrade-snapshots", "", "", true)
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
	rolled := request(s, http.MethodPost, "/api/environment/upgrade-snapshots/rollback", s.origin, `{"id":"`+snap.ID+`"}`, true)
	if rolled.Code != http.StatusOK {
		t.Fatalf("rollback status=%d body=%s", rolled.Code, rolled.Body.String())
	}
}
