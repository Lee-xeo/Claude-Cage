package workbench

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestScanHostSkillsValidationAndDeterministicHash(t *testing.T) {
	root := t.TempDir()
	// Valid skill
	alpha := filepath.Join(root, "alpha-skill")
	if err := os.MkdirAll(filepath.Join(alpha, "refs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(alpha, "SKILL.md"), []byte("---\ndescription: Helps analyze logs\n---\n# Alpha\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(alpha, "refs", "guide.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Forbidden "synced" directory
	synced := filepath.Join(root, "synced")
	_ = os.MkdirAll(synced, 0o755)
	_ = os.WriteFile(filepath.Join(synced, "SKILL.md"), []byte("should skip"), 0o644)
	// Missing SKILL.md
	_ = os.MkdirAll(filepath.Join(root, "no-manifest"), 0o755)

	skills, err := scanHostSkills(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(skills) != 1 || skills[0].Name != "alpha-skill" || skills[0].Description != "Helps analyze logs" {
		t.Fatalf("unexpected scanned skills: %+v", skills)
	}
	// Second scan yields identical hash.
	skills2, err := scanHostSkills(root)
	if err != nil || skills2[0].SHA256 != skills[0].SHA256 {
		t.Fatalf("hash not deterministic: %+v vs %+v (%v)", skills, skills2, err)
	}
}

func TestComputeHostSkillsDiffAndManifestLeakFree(t *testing.T) {
	hostSkills := []hostSkillEntry{
		{Name: "added", SHA256: "h1"},
		{Name: "updated", SHA256: "h2-new"},
		{Name: "kept", SHA256: "h3"},
		{Name: "local-conflict", SHA256: "h4"},
	}
	manifest := hostSkillManifest{
		Version: 1,
		Skills: map[string]hostSkillManifestEntry{
			"updated": {SHA256: "h2-old"},
			"kept":    {SHA256: "h3"},
			"removed": {SHA256: "h5"},
		},
	}
	existing := map[string]bool{
		"updated":        true,
		"kept":           true,
		"removed":        true,
		"local-conflict": true,
	}
	diff := computeHostSkillsDiff(hostSkills, manifest, existing)
	if len(diff.Add) != 1 || diff.Add[0].Name != "added" {
		t.Fatalf("unexpected add: %+v", diff.Add)
	}
	if len(diff.Update) != 1 || diff.Update[0].Name != "updated" {
		t.Fatalf("unexpected update: %+v", diff.Update)
	}
	if !slices.Equal(diff.Prune, []string{"removed"}) {
		t.Fatalf("unexpected prune: %v", diff.Prune)
	}
	if !slices.Equal(diff.Keep, []string{"kept"}) {
		t.Fatalf("unexpected keep: %v", diff.Keep)
	}
	if !slices.Equal(diff.Clash, []string{"local-conflict"}) {
		t.Fatalf("unexpected conflict: %v", diff.Clash)
	}
	next := buildGuestManifest(hostSkills, manifest, diff)
	raw, _ := json.Marshal(next)
	if strings.Contains(string(raw), "local-conflict") || strings.Contains(string(raw), "removed") || strings.Contains(string(raw), string(filepath.Separator)) {
		t.Fatalf("guest manifest leaked unexpected or host-path info: %s", raw)
	}
}

func TestHostSkillsHTTPEndpoints(t *testing.T) {
	s := testServer(t)
	dir := t.TempDir()
	skillDir := filepath.Join(dir, "demo")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("# Demo Skill\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Reject nonexistent directory.
	bad := request(s, http.MethodPost, "/api/host-skills", s.origin, `{"source":"`+filepath.ToSlash(filepath.Join(dir, "missing"))+`"}`, true)
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("missing source status=%d body=%s", bad.Code, bad.Body.String())
	}

	// Enable with valid directory.
	body, _ := json.Marshal(map[string]any{"enabled": true, "source": dir})
	ok := request(s, http.MethodPost, "/api/host-skills", s.origin, string(body), true)
	if ok.Code != http.StatusOK {
		t.Fatalf("update status=%d body=%s", ok.Code, ok.Body.String())
	}
	get := request(s, http.MethodGet, "/api/host-skills", "", "", true)
	if get.Code != http.StatusOK {
		t.Fatalf("get status=%d body=%s", get.Code, get.Body.String())
	}
	var payload struct {
		Enabled bool             `json:"enabled"`
		Skills  []hostSkillEntry `json:"skills"`
	}
	if err := json.Unmarshal(get.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.Enabled || len(payload.Skills) != 1 || payload.Skills[0].Name != "demo" {
		t.Fatalf("unexpected payload: %+v", payload)
	}
}
