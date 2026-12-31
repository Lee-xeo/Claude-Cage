package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/lima-vm/sshocker/pkg/reversesshfs"
)

type staleShareGuest struct {
	Guest
	onCheck func()
}

func (g staleShareGuest) Run(context.Context, string) ([]byte, error) { return nil, nil }

func (g staleShareGuest) Quick(context.Context, string) ([]byte, error) {
	g.onCheck()
	return nil, errors.New("stale mount")
}

func TestProjectRefreshRespectsRemovalAndReplacedShares(t *testing.T) {
	s := &Server{profile: t.TempDir(), ready: true}
	s.op.Lock()
	defer s.op.Unlock()
	if _, err := s.refreshProjectFilesInGuest(t.Context()); !errors.Is(err, errJobBusy) {
		t.Fatalf("refresh while removing a project: %v", err)
	}
	path := t.TempDir()
	for _, scenario := range []string{"removed", "replaced", "revoked"} {
		t.Run(scenario, func(t *testing.T) {
			s.preferences.Workspace = path
			share := &projectShare{detach: func() { t.Error("stale snapshot detached a share") }}
			s.projectShares = map[string]*projectShare{path: share}
			guest := staleShareGuest{onCheck: func() {
				switch scenario {
				case "removed":
					delete(s.projectShares, path)
				case "replaced":
					s.projectShares[path] = &projectShare{detach: func() { t.Error("detached replacement") }}
				case "revoked":
					s.preferences.Workspace = ""
				}
			}}
			result, err := s.refreshProjectFilesLocked(t.Context(), guest)
			if err != nil || result.Checked != 1 || len(result.Reconnected)+len(result.Failed) != 0 {
				t.Fatalf("reconnected an obsolete share: %+v, %v", result, err)
			}
		})
	}
}

func TestProjectRefreshAfterPublishedRecovery(t *testing.T) {
	s := &Server{profile: t.TempDir(), ready: true}
	s.preferences.ProjectFileCache = true
	expected := networkRecovery{RunID: "test", Configuration: "saved", Epoch: 3}
	s.recovery = expected
	s.publishGate(cage.GateStatus{Mode: cage.GateOpen, RunID: "test", Configuration: "saved", Epoch: 5, Report: &cage.SafetyReport{}})
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.shouldHealSharesLocked(expected) {
		t.Fatal("publishing the recovered grant lost the share repair")
	}
	s.recovery = networkRecovery{RunID: "newer"}
	if s.shouldHealSharesLocked(expected) {
		t.Fatal("repair ran after a newer retry")
	}
}

func TestProjectShareOptionsCacheNamesAndAttributes(t *testing.T) {
	off, on := projectShareOptions(nil, false), projectShareOptions(nil, true)
	// sshfs's own cache stays off in both: nothing can drop it on request.
	if !strings.Contains(off, "cache=no") || strings.Contains(off, "timeout") {
		t.Fatalf("uncached share: %q", off)
	}
	if on != off+",entry_timeout=20,attr_timeout=20,negative_timeout=20" {
		t.Fatalf("cached share: %q", on)
	}
}

// 挂载呈现的属主与 SFTP 服务视为不变的属主是同一组客机 ID。
func TestProjectShareOwnerFromPrepareOutput(t *testing.T) {
	owner := parseGuestOwner([]byte("ignored\n501\n20\n"))
	if owner == nil || *owner != (reversesshfs.Owner{UID: 501, GID: 20}) {
		t.Fatalf("owner: %+v", owner)
	}
	if got := projectShareOptions(owner, false); !strings.HasSuffix(got, ",uid=501,gid=20") || strings.Contains(got, "$(") {
		t.Fatalf("options: %q", got)
	}
	for _, out := range []string{"", "1000\n", "x\n1000\n", "1000\n-1\n", "4294967296\n1\n"} {
		if owner := parseGuestOwner([]byte(out)); owner != nil {
			t.Fatalf("%q: %+v", out, owner)
		}
	}
	if got := projectShareOptions(nil, false); !strings.Contains(got, `uid="$(id -u)",gid="$(id -g)"`) {
		t.Fatalf("fallback options: %q", got)
	}
}

func TestProjectFileCacheChoiceSurvivesOlderClients(t *testing.T) {
	s := testServer(t)
	cfg, err := cage.Load(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	s.preferences.ProjectFileCache = true
	var payload map[string]any
	settings := request(s, "GET", "/api/settings", "", "", true)
	if err = json.Unmarshal(settings.Body.Bytes(), &payload); err != nil || payload["project_file_cache"] != true {
		t.Fatalf("setting unavailable: %v", payload["project_file_cache"])
	}
	p := s.preferences
	p.ProjectFileCache = false
	if err = s.apply(savedProfile{cfg, p}, true); err != nil {
		t.Fatal(err)
	}
	// A client that omits the preference must preserve the user's choice.
	delete(payload, "project_file_cache")
	body, _ := json.Marshal(payload)
	r := httptest.NewRequest("POST", "/api/settings", strings.NewReader(string(body)))
	r.Header.Set("Content-Type", "application/json")
	next, ok := s.proposed(httptest.NewRecorder(), r)
	if !ok || next.Preferences.ProjectFileCache {
		t.Fatal("a settings save without the preference turned the cache back on")
	}
}

func TestRefreshProjectFilesNeedsARunningLinuxGuest(t *testing.T) {
	s := testServer(t)
	if w := request(s, "POST", "/api/projects/refresh", s.origin, "{}", true); w.Code != 409 {
		t.Fatalf("stopped environment: %d %s", w.Code, w.Body)
	}
}

func TestProjectRefreshResultJSONShape(t *testing.T) {
	data, err := json.Marshal(projectRefreshResult{
		Refreshed:   true,
		Checked:     2,
		Reconnected: []string{"/proj/a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded["refreshed"] != true || decoded["checked"] != float64(2) {
		t.Fatalf("unexpected refresh payload: %s", data)
	}
}

type reconnectGuest struct {
	Guest
	mounted bool
	dropped bool
}

func (g *reconnectGuest) Run(_ context.Context, script string) ([]byte, error) {
	if strings.Contains(script, "drop-fs-cache") || strings.Contains(script, "drop_caches") {
		g.dropped = true
	}
	return nil, nil
}

func (g *reconnectGuest) Quick(context.Context, string) ([]byte, error) {
	if !g.mounted {
		return nil, errors.New("shared directory is not mounted")
	}
	return nil, nil
}

// #1968: repairing a dropped project share only replaces that SSHFS
// transport. Existing terminal sessions stay open, and once the replacement
// is mounted the next mount check sees it as healthy without reconnecting
// again. The share probe itself verifies reading the host challenge and
// writing a guest token back to the host.
func TestProjectRefreshKeepsTerminalAndReconnectsShare(t *testing.T) {
	s := testServer(t)
	project := settledTempDir(t)
	if err := s.rememberSharedProject(project); err != nil {
		t.Fatal(err)
	}
	s.ready = true
	s.preferences.Workspace = project
	detached := false
	oldShare := &projectShare{detach: func() { detached = true }}
	newShare := &projectShare{}
	s.projectShares = map[string]*projectShare{project: oldShare}
	terminal := &terminalSession{id: "keep-terminal", workspace: project, title: "keep"}
	s.terminals.mu.Lock()
	s.terminals.sessions = map[string]*terminalSession{terminal.id: terminal}
	s.terminals.mu.Unlock()

	guest := &reconnectGuest{}
	reconnects := 0
	result, err := s.refreshProjectFilesWithReconnect(t.Context(), guest, func(path string) error {
		reconnects++
		if path != project {
			t.Fatalf("reconnected unexpected project %q", path)
		}
		guest.mounted = true
		s.mu.Lock()
		s.projectShares[path] = newShare
		s.mu.Unlock()
		return nil
	})
	if err != nil || !result.Refreshed || result.Checked != 1 || len(result.Reconnected) != 1 || result.Reconnected[0] != project || len(result.Failed) != 0 {
		t.Fatalf("unexpected refresh result: %+v, %v", result, err)
	}
	if !guest.dropped || !detached || reconnects != 1 || s.projectShares[project] != newShare {
		t.Fatalf("stale share was not replaced: dropped=%v detached=%v reconnects=%d", guest.dropped, detached, reconnects)
	}
	if got := s.terminals.get(terminal.id); got != terminal || terminal.ended() {
		t.Fatal("share reconnect closed the existing terminal session")
	}
	if len(s.projectErrors) != 0 {
		t.Fatalf("successful reconnect kept a project error: %+v", s.projectErrors)
	}

	again, err := s.refreshProjectFilesWithReconnect(t.Context(), guest, func(string) error {
		t.Error("healthy reconnected share was disconnected again")
		return nil
	})
	if err != nil || again.Checked != 1 || len(again.Reconnected) != 0 || len(again.Failed) != 0 {
		t.Fatalf("reconnected share was not healthy on the next refresh: %+v, %v", again, err)
	}
	if got := s.terminals.get(terminal.id); got != terminal || terminal.ended() {
		t.Fatal("follow-up refresh closed the existing terminal session")
	}
}
