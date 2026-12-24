package workbench

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"al.essio.dev/pkg/shellescape"
)

const (
	hostSkillManifestName = ".synced-skills-manifest.json"
	hostSkillMaxCount     = 64
	hostSkillMaxBytes     = 5 << 20
	hostSkillMaxFiles     = 256
)

var hostSkillNamePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

type hostSkillEntry struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	SHA256      string `json:"sha256"`
	Files       int    `json:"files"`
	Bytes       int64  `json:"bytes"`
	dir         string
}

type hostSkillManifestEntry struct {
	SHA256 string `json:"sha256"`
}

// hostSkillManifest is persisted inside ~/.claude/skills/ in the guest.
// It stores only neutral skill names and content hashes — never host paths or usernames.
type hostSkillManifest struct {
	Version int                               `json:"version"`
	Skills  map[string]hostSkillManifestEntry `json:"skills"`
}

type hostSkillsSyncResult struct {
	Added     []string `json:"added,omitempty"`
	Updated   []string `json:"updated,omitempty"`
	Pruned    []string `json:"pruned,omitempty"`
	Unchanged []string `json:"unchanged,omitempty"`
	Conflicts []string `json:"conflicts,omitempty"`
}

type hostSkillsState struct {
	LastSyncedAt *time.Time            `json:"last_synced_at,omitempty"`
	LastResult   *hostSkillsSyncResult `json:"last_result,omitempty"`
	Error        string                `json:"error,omitempty"`
}

type hostSkillsDiff struct {
	Add    []hostSkillEntry
	Update []hostSkillEntry
	Prune  []string
	Keep   []string
	Clash  []string
}

func defaultHostSkillsDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".agents", "skills")
}

func (s *Server) resolvedHostSkillsDir() (source, defaultDir string) {
	defaultDir = defaultHostSkillsDir()
	s.mu.Lock()
	configured := strings.TrimSpace(s.preferences.HostSkillsSource)
	s.mu.Unlock()
	if configured != "" {
		return configured, defaultDir
	}
	return defaultDir, defaultDir
}

func extractSkillDescription(data []byte) string {
	text := strings.ReplaceAll(string(data), "\r\n", "\n")
	lines := strings.Split(text, "\n")
	inFrontmatter := false
	for i, raw := range lines {
		line := strings.TrimSpace(raw)
		if i == 0 && line == "---" {
			inFrontmatter = true
			continue
		}
		if inFrontmatter {
			if line == "---" {
				inFrontmatter = false
				continue
			}
			if strings.HasPrefix(line, "description:") {
				val := strings.TrimSpace(strings.TrimPrefix(line, "description:"))
				val = strings.Trim(val, `"'`)
				if val != "" {
					if len(val) > 160 {
						val = val[:160]
					}
					return val
				}
			}
			continue
		}
		if line == "" || strings.HasPrefix(line, "---") {
			continue
		}
		line = strings.TrimLeft(line, "# ")
		if len(line) > 160 {
			line = line[:160]
		}
		return line
	}
	return ""
}

func scanHostSkills(sourceDir string) ([]hostSkillEntry, error) {
	if sourceDir == "" {
		return nil, nil
	}
	entries, err := os.ReadDir(sourceDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	realRoot, err := filepath.EvalSymlinks(sourceDir)
	if err != nil {
		return nil, err
	}
	var skills []hostSkillEntry
	for _, entry := range entries {
		name := entry.Name()
		if !hostSkillNamePattern.MatchString(name) || strings.EqualFold(name, "synced") {
			continue
		}
		if len(skills) >= hostSkillMaxCount {
			break
		}
		skillPath := filepath.Join(sourceDir, name)
		info, err := os.Stat(skillPath)
		if err != nil || !info.IsDir() {
			continue
		}
		realSkill, err := filepath.EvalSymlinks(skillPath)
		if err != nil || !isSubpath(realRoot, realSkill) {
			continue
		}
		skillFile := filepath.Join(realSkill, "SKILL.md")
		mdInfo, err := os.Lstat(skillFile)
		if err != nil || !mdInfo.Mode().IsRegular() {
			continue
		}
		entryInfo, err := hashHostSkillDir(name, realSkill)
		if err != nil {
			continue
		}
		skills = append(skills, entryInfo)
	}
	sort.Slice(skills, func(i, j int) bool { return skills[i].Name < skills[j].Name })
	return skills, nil
}

func isSubpath(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func hashHostSkillDir(name, root string) (hostSkillEntry, error) {
	type fileItem struct {
		rel  string
		path string
		size int64
	}
	var files []fileItem
	var totalBytes int64
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.Type()&os.ModeSymlink != 0 {
			// Skip symlinks to prevent escaping the skill directory.
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil || !info.Mode().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		files = append(files, fileItem{rel: filepath.ToSlash(rel), path: p, size: info.Size()})
		totalBytes += info.Size()
		if len(files) > hostSkillMaxFiles || totalBytes > hostSkillMaxBytes {
			return errors.New("skill exceeds sync size or file count limit")
		}
		return nil
	})
	if err != nil {
		return hostSkillEntry{}, err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].rel < files[j].rel })
	hasher := sha256.New()
	var desc string
	for _, f := range files {
		data, err := os.ReadFile(f.path)
		if err != nil {
			return hostSkillEntry{}, err
		}
		if f.rel == "SKILL.md" {
			desc = extractSkillDescription(data)
		}
		hasher.Write([]byte(f.rel))
		hasher.Write([]byte{0})
		hasher.Write(data)
		hasher.Write([]byte{0})
	}
	return hostSkillEntry{
		Name:        name,
		Description: desc,
		SHA256:      hex.EncodeToString(hasher.Sum(nil)),
		Files:       len(files),
		Bytes:       totalBytes,
		dir:         root,
	}, nil
}

func computeHostSkillsDiff(hostSkills []hostSkillEntry, manifest hostSkillManifest, guestExisting map[string]bool) hostSkillsDiff {
	diff := hostSkillsDiff{}
	seen := make(map[string]bool, len(hostSkills))
	for _, skill := range hostSkills {
		seen[skill.Name] = true
		prev, managed := manifest.Skills[skill.Name]
		if guestExisting[skill.Name] && !managed {
			// Never overwrite an unmanaged local guest skill.
			diff.Clash = append(diff.Clash, skill.Name)
			continue
		}
		if !managed || !guestExisting[skill.Name] {
			diff.Add = append(diff.Add, skill)
		} else if prev.SHA256 != skill.SHA256 {
			diff.Update = append(diff.Update, skill)
		} else {
			diff.Keep = append(diff.Keep, skill.Name)
		}
	}
	for name := range manifest.Skills {
		if !seen[name] {
			diff.Prune = append(diff.Prune, name)
		}
	}
	sort.Strings(diff.Prune)
	sort.Strings(diff.Keep)
	sort.Strings(diff.Clash)
	return diff
}

func archiveHostSkill(skill hostSkillEntry) ([]byte, error) {
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	err := filepath.WalkDir(skill.dir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.Type()&os.ModeSymlink != 0 {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		info, err := d.Info()
		if err != nil || !info.Mode().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(skill.dir, p)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		hdr := &tar.Header{
			Name: filepath.ToSlash(rel),
			Mode: int64(info.Mode().Perm() & 0o755),
			Size: int64(len(data)),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		_, err = tw.Write(data)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func buildGuestManifest(hostSkills []hostSkillEntry, prev hostSkillManifest, diff hostSkillsDiff) hostSkillManifest {
	clash := make(map[string]bool, len(diff.Clash))
	for _, name := range diff.Clash {
		clash[name] = true
	}
	next := hostSkillManifest{Version: 1, Skills: make(map[string]hostSkillManifestEntry)}
	for _, skill := range hostSkills {
		if clash[skill.Name] {
			continue
		}
		next.Skills[skill.Name] = hostSkillManifestEntry{SHA256: skill.SHA256}
	}
	// Preserve no pruned entries.
	_ = prev
	return next
}

func (s *Server) syncHostSkillsToGuest(ctx context.Context) (hostSkillsSyncResult, error) {
	result := hostSkillsSyncResult{}
	s.mu.Lock()
	enabled, ready, closing := s.preferences.HostSkillsSync, s.ready, s.closing
	s.mu.Unlock()
	if !enabled || !ready || closing {
		return result, nil
	}
	sourceDir, _ := s.resolvedHostSkillsDir()
	hostSkills, err := scanHostSkills(sourceDir)
	if err != nil {
		s.recordHostSkillsError(err)
		return result, err
	}

	inspectScript := `python3 -c 'import json, os, pathlib
root = pathlib.Path.home() / ".claude" / "skills"
root.mkdir(parents=True, exist_ok=True)
manifest_path = root / ` + fmt.Sprintf("%q", hostSkillManifestName) + `
manifest = {"version": 1, "skills": {}}
if manifest_path.is_file():
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception:
        pass
entries = [p.name for p in root.iterdir() if p.name != ` + fmt.Sprintf("%q", hostSkillManifestName) + ` and not p.name.startswith(".sync-tmp-")]
print(json.dumps({"manifest": manifest, "entries": entries}))'`
	raw, err := s.guest(ctx, inspectScript)
	if err != nil {
		s.recordHostSkillsError(err)
		return result, err
	}
	var state struct {
		Manifest hostSkillManifest `json:"manifest"`
		Entries  []string          `json:"entries"`
	}
	if err := json.Unmarshal(raw, &state); err != nil {
		s.recordHostSkillsError(err)
		return result, err
	}
	if state.Manifest.Skills == nil {
		state.Manifest.Skills = map[string]hostSkillManifestEntry{}
	}
	existing := make(map[string]bool, len(state.Entries))
	for _, name := range state.Entries {
		existing[name] = true
	}

	diff := computeHostSkillsDiff(hostSkills, state.Manifest, existing)
	result.Unchanged = diff.Keep
	result.Conflicts = diff.Clash

	for _, skill := range append(append([]hostSkillEntry{}, diff.Add...), diff.Update...) {
		archive, err := archiveHostSkill(skill)
		if err != nil {
			s.recordHostSkillsError(err)
			return result, err
		}
		b64 := base64.StdEncoding.EncodeToString(archive)
		installCmd := fmt.Sprintf(
			`set -eu
root="$HOME/.claude/skills"
mkdir -p "$root"
tmp=$(mktemp -d "$root/.sync-tmp-XXXXXX")
trap 'rm -rf "$tmp"' EXIT
printf '%%s' %s | base64 -d | tar -xf - -C "$tmp"
dest="$root/%s"
rm -rf "$dest"
mv "$tmp" "$dest"
`,
			shellescape.Quote(b64),
			skill.Name,
		)
		if _, err := s.guest(ctx, installCmd); err != nil {
			s.recordHostSkillsError(err)
			return result, err
		}
	}
	for _, skill := range diff.Add {
		result.Added = append(result.Added, skill.Name)
	}
	for _, skill := range diff.Update {
		result.Updated = append(result.Updated, skill.Name)
	}
	for _, name := range diff.Prune {
		if !hostSkillNamePattern.MatchString(name) || strings.EqualFold(name, "synced") {
			continue
		}
		pruneCmd := fmt.Sprintf(`rm -rf "$HOME/.claude/skills/%s"`, name)
		if _, err := s.guest(ctx, pruneCmd); err != nil {
			s.recordHostSkillsError(err)
			return result, err
		}
		result.Pruned = append(result.Pruned, name)
	}

	nextManifest := buildGuestManifest(hostSkills, state.Manifest, diff)
	manifestBytes, err := json.Marshal(nextManifest)
	if err != nil {
		s.recordHostSkillsError(err)
		return result, err
	}
	writeManifestCmd := fmt.Sprintf(
		`set -eu
root="$HOME/.claude/skills"
mkdir -p "$root"
tmp=$(mktemp "$root/.sync-tmp-manifest-XXXXXX")
printf '%%s' %s | base64 -d > "$tmp"
mv "$tmp" "$root/%s"
`,
		shellescape.Quote(base64.StdEncoding.EncodeToString(manifestBytes)),
		hostSkillManifestName,
	)
	if _, err := s.guest(ctx, writeManifestCmd); err != nil {
		s.recordHostSkillsError(err)
		return result, err
	}

	now := time.Now()
	s.mu.Lock()
	copyRes := result
	s.hostSkills = hostSkillsState{LastSyncedAt: &now, LastResult: &copyRes}
	s.mu.Unlock()
	return result, nil
}

func (s *Server) recordHostSkillsError(err error) {
	s.mu.Lock()
	s.hostSkills.Error = err.Error()
	s.mu.Unlock()
}

func (s *Server) getHostSkills(w http.ResponseWriter, r *http.Request) {
	source, defaultDir := s.resolvedHostSkillsDir()
	skills, err := scanHostSkills(source)
	if skills == nil {
		skills = []hostSkillEntry{}
	}
	s.mu.Lock()
	enabled := s.preferences.HostSkillsSync
	state := s.hostSkills
	s.mu.Unlock()
	errText := state.Error
	if err != nil {
		errText = err.Error()
	}
	jsonReply(w, map[string]any{
		"enabled":        enabled,
		"source":         source,
		"default_source": defaultDir,
		"skills":         skills,
		"last_synced_at": state.LastSyncedAt,
		"last_result":    state.LastResult,
		"error":          errText,
	})
}

func (s *Server) updateHostSkills(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled *bool   `json:"enabled"`
		Source  *string `json:"source"`
		Sync    bool    `json:"sync"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	s.mu.Lock()
	next := s.preferences
	prevEnabled := next.HostSkillsSync
	if body.Enabled != nil {
		next.HostSkillsSync = *body.Enabled
	}
	if body.Source != nil {
		trimmed := strings.TrimSpace(*body.Source)
		if trimmed != "" {
			clean := filepath.Clean(trimmed)
			info, err := os.Stat(clean)
			if err != nil || !info.IsDir() {
				s.mu.Unlock()
				http.Error(w, "宿主机技能目录不存在或不可读取", http.StatusBadRequest)
				return
			}
			next.HostSkillsSource = clean
		} else {
			next.HostSkillsSource = ""
		}
	}
	ready, closing := s.ready, s.closing
	s.mu.Unlock()

	if err := writePrivate(filepath.Join(s.profile, "workbench.json"), next); err != nil {
		http.Error(w, "保存技能同步设置失败", http.StatusInternalServerError)
		return
	}
	s.mu.Lock()
	s.preferences = next
	s.mu.Unlock()

	var syncResult *hostSkillsSyncResult
	var syncErr string
	if next.HostSkillsSync && ready && !closing && (body.Sync || !prevEnabled) {
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		res, err := s.syncHostSkillsToGuest(ctx)
		cancel()
		if err != nil {
			syncErr = err.Error()
		} else {
			syncResult = &res
		}
	}

	source, defaultDir := s.resolvedHostSkillsDir()
	skills, _ := scanHostSkills(source)
	if skills == nil {
		skills = []hostSkillEntry{}
	}
	s.mu.Lock()
	state := s.hostSkills
	s.mu.Unlock()
	if syncResult == nil {
		syncResult = state.LastResult
	}
	if syncErr == "" {
		syncErr = state.Error
	}
	jsonReply(w, map[string]any{
		"enabled":        next.HostSkillsSync,
		"source":         source,
		"default_source": defaultDir,
		"skills":         skills,
		"last_synced_at": state.LastSyncedAt,
		"last_result":    syncResult,
		"error":          syncErr,
	})
}

func (s *Server) syncHostSkillsAsync() {
	s.mu.Lock()
	enabled, ready, closing := s.preferences.HostSkillsSync, s.ready, s.closing
	s.mu.Unlock()
	if !enabled || !ready || closing {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(s.lifetimeContext(), 30*time.Second)
		defer cancel()
		_, _ = s.syncHostSkillsToGuest(ctx)
	}()
}
