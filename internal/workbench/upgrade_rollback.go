package workbench

import (
	"archive/tar"
	"compress/gzip"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

const upgradeSnapshotKeep = 5

var (
	upgradeSnapshotFiles = []string{
		"config.json",
		"workbench.json",
		"dns.json",
		"guest-profile.json",
		"projects.json",
		"appearance.json",
		"instances.json",
	}
	upgradeSnapshotIDPattern = regexp.MustCompile(`^snapshot-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$`)
)

type upgradeSnapshot struct {
	ID        string    `json:"id"`
	Reason    string    `json:"reason"`
	CreatedAt time.Time `json:"created_at"`
	Archive   string    `json:"archive"`
	Files     []string  `json:"files"`
	Bytes     int64     `json:"bytes"`
	Verified  bool      `json:"verified"`
}

func upgradeBackupsDir(profileDir string) string {
	return filepath.Join(profileDir, "state", "upgrade-backups")
}

func allowedSnapshotFile(name string) bool {
	for _, allowed := range upgradeSnapshotFiles {
		if name == allowed {
			return true
		}
	}
	return false
}

// verifyTarGzIntegrity decompresses and reads every entry payload inside path,
// rejecting path traversal, symlinks, non-regular entries and unexpected names.
func verifyTarGzIntegrity(path string) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return nil, fmt.Errorf("invalid gzip stream: %w", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	var names []string
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("corrupt tar entry: %w", err)
		}
		clean := filepath.ToSlash(filepath.Clean(hdr.Name))
		if clean == "." || strings.Contains(clean, "/") || strings.HasPrefix(clean, "..") || !allowedSnapshotFile(clean) {
			return nil, fmt.Errorf("disallowed entry %q in upgrade snapshot", hdr.Name)
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA {
			return nil, fmt.Errorf("non-regular entry %q in upgrade snapshot", hdr.Name)
		}
		if hdr.Size < 0 || hdr.Size > 16<<20 {
			return nil, fmt.Errorf("entry %q exceeds size limit", hdr.Name)
		}
		if _, err := io.Copy(io.Discard, io.LimitReader(tr, hdr.Size+1)); err != nil {
			return nil, fmt.Errorf("failed reading entry %q: %w", hdr.Name, err)
		}
		names = append(names, clean)
	}
	if len(names) == 0 {
		return nil, errors.New("upgrade snapshot archive is empty")
	}
	sort.Strings(names)
	return names, nil
}

func createUpgradeSnapshot(profileDir, reason string) (upgradeSnapshot, error) {
	backupsDir := upgradeBackupsDir(profileDir)
	if err := os.MkdirAll(backupsDir, 0o700); err != nil {
		return upgradeSnapshot{}, err
	}
	var present []string
	for _, name := range upgradeSnapshotFiles {
		info, err := os.Lstat(filepath.Join(profileDir, name))
		if err == nil && info.Mode().IsRegular() {
			present = append(present, name)
		}
	}
	if len(present) == 0 {
		return upgradeSnapshot{}, nil
	}
	now := time.Now().UTC()
	var nonce [3]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return upgradeSnapshot{}, err
	}
	id := fmt.Sprintf("snapshot-%s-%s", now.Format("20060102T150405Z"), hex.EncodeToString(nonce[:]))
	archivePath := filepath.Join(backupsDir, id+".tar.gz")
	metaPath := filepath.Join(backupsDir, id+".json")

	tmp, err := os.CreateTemp(backupsDir, ".snap-*")
	if err != nil {
		return upgradeSnapshot{}, err
	}
	tmpPath := tmp.Name()
	gz := gzip.NewWriter(tmp)
	tw := tar.NewWriter(gz)
	for _, name := range present {
		srcPath := filepath.Join(profileDir, name)
		data, err := os.ReadFile(srcPath)
		if err != nil {
			_ = tw.Close()
			_ = gz.Close()
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return upgradeSnapshot{}, err
		}
		hdr := &tar.Header{
			Name: name,
			Mode: 0o600,
			Size: int64(len(data)),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			_ = tw.Close()
			_ = gz.Close()
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return upgradeSnapshot{}, err
		}
		if _, err := tw.Write(data); err != nil {
			_ = tw.Close()
			_ = gz.Close()
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return upgradeSnapshot{}, err
		}
	}
	if err := tw.Close(); err != nil {
		_ = gz.Close()
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return upgradeSnapshot{}, err
	}
	if err := gz.Close(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return upgradeSnapshot{}, err
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return upgradeSnapshot{}, err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return upgradeSnapshot{}, err
	}

	// Verify archive integrity immediately before promoting it.
	verifiedFiles, err := verifyTarGzIntegrity(tmpPath)
	if err != nil {
		_ = os.Remove(tmpPath)
		return upgradeSnapshot{}, fmt.Errorf("upgrade snapshot verification failed: %w", err)
	}
	if err := os.Rename(tmpPath, archivePath); err != nil {
		_ = os.Remove(tmpPath)
		return upgradeSnapshot{}, err
	}
	info, err := os.Stat(archivePath)
	if err != nil {
		return upgradeSnapshot{}, err
	}
	snap := upgradeSnapshot{
		ID:        id,
		Reason:    reason,
		CreatedAt: now,
		Archive:   filepath.Base(archivePath),
		Files:     verifiedFiles,
		Bytes:     info.Size(),
		Verified:  true,
	}
	raw, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return upgradeSnapshot{}, err
	}
	if err := os.WriteFile(metaPath, append(raw, '\n'), 0o600); err != nil {
		return upgradeSnapshot{}, err
	}
	pruneUpgradeSnapshots(profileDir, upgradeSnapshotKeep)
	return snap, nil
}

func listUpgradeSnapshots(profileDir string) []upgradeSnapshot {
	backupsDir := upgradeBackupsDir(profileDir)
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		return []upgradeSnapshot{}
	}
	var out []upgradeSnapshot
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(backupsDir, name))
		if err != nil {
			continue
		}
		var snap upgradeSnapshot
		if json.Unmarshal(raw, &snap) != nil || !upgradeSnapshotIDPattern.MatchString(snap.ID) {
			continue
		}
		out = append(out, snap)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	if out == nil {
		out = []upgradeSnapshot{}
	}
	return out
}

func pruneUpgradeSnapshots(profileDir string, keep int) {
	if keep <= 0 {
		return
	}
	snaps := listUpgradeSnapshots(profileDir)
	backupsDir := upgradeBackupsDir(profileDir)
	for i := keep; i < len(snaps); i++ {
		_ = os.Remove(filepath.Join(backupsDir, snaps[i].ID+".tar.gz"))
		_ = os.Remove(filepath.Join(backupsDir, snaps[i].ID+".json"))
	}
}

func restoreUpgradeSnapshot(profileDir, snapshotID string) ([]string, error) {
	if !upgradeSnapshotIDPattern.MatchString(snapshotID) {
		return nil, errors.New("无效的快照编号")
	}
	archivePath := filepath.Join(upgradeBackupsDir(profileDir), snapshotID+".tar.gz")
	if _, err := verifyTarGzIntegrity(archivePath); err != nil {
		return nil, fmt.Errorf("快照校验失败，已取消回滚：%w", err)
	}
	f, err := os.Open(archivePath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	var restored []string
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return restored, err
		}
		clean := filepath.ToSlash(filepath.Clean(hdr.Name))
		if !allowedSnapshotFile(clean) || (hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA) {
			return restored, fmt.Errorf("快照包含不允许的条目 %q", hdr.Name)
		}
		data, err := io.ReadAll(io.LimitReader(tr, hdr.Size+1))
		if err != nil {
			return restored, err
		}
		tmp, err := os.CreateTemp(profileDir, ".rollback-*")
		if err != nil {
			return restored, err
		}
		tmpPath := tmp.Name()
		if _, err := tmp.Write(data); err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return restored, err
		}
		if err := tmp.Chmod(0o600); err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return restored, err
		}
		if err := tmp.Close(); err != nil {
			_ = os.Remove(tmpPath)
			return restored, err
		}
		if err := os.Rename(tmpPath, filepath.Join(profileDir, clean)); err != nil {
			_ = os.Remove(tmpPath)
			return restored, err
		}
		restored = append(restored, clean)
	}
	sort.Strings(restored)
	return restored, nil
}

func (s *Server) getUpgradeSnapshots(w http.ResponseWriter, r *http.Request) {
	jsonReply(w, map[string]any{
		"snapshots": listUpgradeSnapshots(s.profile),
	})
}

func (s *Server) rollbackUpgradeSnapshot(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	s.mu.Lock()
	busy := s.jobs.snapshot().Running
	s.mu.Unlock()
	if busy {
		http.Error(w, "当前有正在执行的任务，请完成后再回滚快照", http.StatusConflict)
		return
	}
	restored, err := restoreUpgradeSnapshot(s.profile, body.ID)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	jsonReply(w, map[string]any{
		"restored": restored,
		"id":       body.ID,
	})
}
