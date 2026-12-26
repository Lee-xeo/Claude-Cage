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
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/desktopclient"
	"github.com/Lee-xeo/Claude-Cage/internal/durable"
	"github.com/Lee-xeo/Claude-Cage/internal/host"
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
	return readUpgradeArchive(path, nil)
}

// Stage exactly the bytes we validate. Never reopen a verified archive by name.
func readUpgradeArchive(path string, accept func(string, []byte) error) ([]string, error) {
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
		clean := hdr.Name
		if !allowedSnapshotFile(clean) || slices.Contains(names, clean) {
			return nil, fmt.Errorf("disallowed entry %q in upgrade snapshot", hdr.Name)
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA {
			return nil, fmt.Errorf("non-regular entry %q in upgrade snapshot", hdr.Name)
		}
		if hdr.Size < 0 || hdr.Size > 16<<20 {
			return nil, fmt.Errorf("entry %q exceeds size limit", hdr.Name)
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			return nil, fmt.Errorf("failed reading entry %q: %w", hdr.Name, err)
		}
		if !json.Valid(data) {
			return nil, fmt.Errorf("invalid JSON in snapshot entry %q", clean)
		}
		if accept != nil {
			if err := accept(clean, data); err != nil {
				return nil, err
			}
		}
		names = append(names, clean)
	}
	if len(names) == 0 {
		return nil, errors.New("upgrade snapshot archive is empty")
	}
	// tar.Reader stops at its end marker before gzip verifies the checksum.
	if n, err := io.Copy(io.Discard, io.LimitReader(gz, 1)); err != nil || n != 0 {
		return nil, errors.New("invalid gzip trailer in upgrade snapshot")
	}
	sort.Strings(names)
	return names, nil
}

func createUpgradeSnapshot(profileDir, reason string) (upgradeSnapshot, error) {
	unlock, err := desktopclient.LockInstanceRegistry(desktopclient.InstanceRegistryRoot(profileDir))
	if err != nil {
		return upgradeSnapshot{}, err
	}
	defer unlock()
	if err := recoverUpgradeLocked(profileDir); err != nil {
		return upgradeSnapshot{}, err
	}
	backupsDir := upgradeBackupsDir(profileDir)
	if err := os.MkdirAll(backupsDir, 0o700); err != nil {
		return upgradeSnapshot{}, err
	}
	var present []string
	for _, name := range upgradeSnapshotFiles {
		info, err := os.Lstat(filepath.Join(profileDir, name))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return upgradeSnapshot{}, err
		}
		if !info.Mode().IsRegular() || info.Size() > 16<<20 {
			return upgradeSnapshot{}, fmt.Errorf("无法备份配置文件 %s", name)
		}
		present = append(present, name)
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
	if err := tmp.Sync(); err != nil {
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
	if err := writePrivate(metaPath, snap); err != nil {
		_ = os.Remove(archivePath)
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
		if json.Unmarshal(raw, &snap) != nil || !upgradeSnapshotIDPattern.MatchString(snap.ID) || name != snap.ID+".json" {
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

const upgradeJournal = ".upgrade-rollback-pending"

// The live files remain untouched until every replacement and every before-image
// has been flushed to a private directory on the profile filesystem.
func stageUpgradeFile(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if err = host.ProtectFile(path); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

func prepareUpgradeFile(profile, stage, name string, data []byte) error {
	if err := stageUpgradeFile(filepath.Join(stage, name+".new"), data); err != nil {
		return err
	}
	live := filepath.Join(profile, name)
	info, err := os.Lstat(live)
	if os.IsNotExist(err) {
		return stageUpgradeFile(filepath.Join(stage, name+".absent"), nil)
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() > 16<<20 {
		return fmt.Errorf("无法暂存配置文件 %s", name)
	}
	old, err := os.ReadFile(live)
	if err != nil {
		return err
	}
	return stageUpgradeFile(filepath.Join(stage, name+".old"), old)
}

// Moving the journal out of its well-known location commits the whole set.
// A crash before this rename leaves a recoverable journal, even between files.
func retireUpgradeJournal(profile, journal string) error {
	discard := journal + "-" + randomToken()
	if err := os.Rename(journal, discard); err != nil {
		return err
	}
	if err := durable.SyncDir(profile); err != nil {
		// Put the journal back so the caller can still undo this commit.
		return errors.Join(err, os.Rename(discard, journal))
	}
	_ = os.RemoveAll(discard)
	return nil
}

func recoverInterruptedUpgrade(profile string) error {
	if _, err := os.Lstat(filepath.Join(profile, upgradeJournal)); os.IsNotExist(err) {
		return nil
	}
	unlock, err := desktopclient.LockInstanceRegistry(desktopclient.InstanceRegistryRoot(profile))
	if err != nil {
		return err
	}
	defer unlock()
	return recoverUpgradeLocked(profile)
}

// Only a consumed .new file can have replaced its destination. A consumed
// .old file has already been restored, so recovery can itself be retried.
func recoverUpgradeLocked(profile string) error {
	journal := filepath.Join(profile, upgradeJournal)
	info, err := os.Lstat(journal)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("回滚日志目录无效")
	}
	if marker, err := os.ReadFile(filepath.Join(journal, "snapshot")); err != nil || !upgradeSnapshotIDPattern.Match(marker) {
		return errors.New("回滚日志标记无效")
	}
	for _, name := range upgradeSnapshotFiles {
		src := filepath.Join(journal, name)
		if _, err := os.Lstat(src + ".new"); err == nil {
			continue
		} else if !os.IsNotExist(err) {
			return err
		}
		dst := filepath.Join(profile, name)
		if old, err := os.Lstat(src + ".old"); err == nil {
			if !old.Mode().IsRegular() {
				return fmt.Errorf("回滚日志文件无效 %s", name)
			}
			if err := os.Rename(src+".old", dst); err != nil {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		} else if _, err := os.Lstat(src + ".absent"); err == nil {
			if err := os.Remove(dst); err != nil && !os.IsNotExist(err) {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	if err := durable.SyncDir(profile); err != nil {
		return err
	}
	return retireUpgradeJournal(profile, journal)
}

func restoreUpgradeSnapshot(profile, snapshotID string) ([]string, error) {
	return restoreUpgradeFiles(profile, snapshotID, nil, os.Rename)
}

// replace is injectable to exercise a failure between two file replacements.
func restoreUpgradeFiles(profile, snapshotID string, prefs *Preferences, replace func(string, string) error) ([]string, error) {
	if !upgradeSnapshotIDPattern.MatchString(snapshotID) {
		return nil, errors.New("无效的快照编号")
	}
	unlock, err := desktopclient.LockInstanceRegistry(desktopclient.InstanceRegistryRoot(profile))
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := recoverUpgradeLocked(profile); err != nil {
		return nil, err
	}
	stage, err := os.MkdirTemp(profile, ".rollback-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(stage)
	archive := filepath.Join(upgradeBackupsDir(profile), snapshotID+".tar.gz")
	names, err := readUpgradeArchive(archive, func(name string, data []byte) error {
		if name == "workbench.json" && prefs != nil {
			// Restoring older settings must not renew revoked host access.
			// Keep unknown settings and write the same grants to disk and memory.
			var settings, grants map[string]json.RawMessage
			if err := json.Unmarshal(data, &settings); err != nil || settings == nil {
				return errors.New("无效的工作台快照配置")
			}
			current, err := json.Marshal(*prefs)
			if err != nil {
				return err
			}
			if err := json.Unmarshal(current, &grants); err != nil {
				return err
			}
			for key := range settings {
				if strings.EqualFold(key, "host_tools") || strings.EqualFold(key, "host_plugins_off") ||
					strings.EqualFold(key, "host_skills_sync") || strings.EqualFold(key, "host_skills_source") {
					delete(settings, key)
				}
			}
			for _, key := range []string{"host_tools", "host_plugins_off", "host_skills_sync", "host_skills_source"} {
				if value, ok := grants[key]; ok {
					settings[key] = value
				}
			}
			data, err = json.Marshal(settings)
			if err != nil {
				return err
			}
			// Match startup defaults for legacy settings omitted from JSON.
			p := newPreferences()
			p.AutoLanguage = false
			p.HostPluginsOff = ""
			if err := json.Unmarshal(data, &p); err != nil {
				return err
			}
			if p.Keyboard == "" {
				p.Keyboard = defaultKeyboard()
			}
			*prefs = p
		}
		return prepareUpgradeFile(profile, stage, name, data)
	})
	if err != nil {
		return nil, fmt.Errorf("快照校验或暂存失败，已取消回滚：%w", err)
	}
	if err := stageUpgradeFile(filepath.Join(stage, "snapshot"), []byte(snapshotID)); err != nil {
		return nil, err
	}
	if err := durable.SyncDir(stage); err != nil {
		return nil, err
	}
	journal := filepath.Join(profile, upgradeJournal)
	if err := os.Rename(stage, journal); err != nil {
		return nil, err
	}
	abort := func(cause error) ([]string, error) {
		return nil, errors.Join(cause, recoverUpgradeLocked(profile))
	}
	if err := durable.SyncDir(profile); err != nil {
		return abort(err)
	}
	for _, name := range names {
		if err := replace(filepath.Join(journal, name+".new"), filepath.Join(profile, name)); err != nil {
			return abort(err)
		}
	}
	if err := durable.SyncDir(profile); err != nil {
		return abort(err)
	}
	if err := retireUpgradeJournal(profile, journal); err != nil {
		return abort(err)
	}
	return names, nil
}

func (s *Server) getUpgradeSnapshots(w http.ResponseWriter, r *http.Request) {
	if !s.endpoint().LocalProfileWindow(r) {
		http.Error(w, "请在本机 Cage 窗口管理升级快照", http.StatusForbidden)
		return
	}
	jsonReply(w, map[string]any{
		"snapshots": listUpgradeSnapshots(s.profile),
	})
}

func (s *Server) rollbackUpgradeSnapshot(w http.ResponseWriter, r *http.Request) {
	if !s.endpoint().LocalProfileWindow(r) {
		http.Error(w, "请在本机 Cage 窗口管理升级快照", http.StatusForbidden)
		return
	}
	var body struct {
		ID string `json:"id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if !s.op.TryLock() {
		http.Error(w, errJobBusy.Error(), http.StatusConflict)
		return
	}
	defer s.op.Unlock()
	s.mu.Lock()
	prefs := s.preferences
	busy := s.closing || s.ready || s.jobs.snapshot().Running
	s.mu.Unlock()
	if busy {
		http.Error(w, "请等待任务结束并停止环境后再回滚快照", http.StatusConflict)
		return
	}
	if running, err := controllerVMState(s.profile); err != nil || running {
		http.Error(w, "环境正在运行或状态无法确认，已取消回滚", http.StatusConflict)
		return
	}
	restored, err := restoreUpgradeFiles(s.profile, body.ID, &prefs, os.Rename)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if slices.Contains(restored, "workbench.json") {
		s.mu.Lock()
		s.preferences = prefs
		s.mu.Unlock()
	}
	jsonReply(w, map[string]any{
		"restored": restored,
		"id":       body.ID,
	})
}
