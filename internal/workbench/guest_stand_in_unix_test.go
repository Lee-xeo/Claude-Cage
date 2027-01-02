//go:build !windows

package workbench

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/desktopclient"
)

// localGuest stands in for the environment in tests of code that takes a
// Guest: scripts run in a local Bash whose home is a temporary directory.
// No Server and no SSH are involved.
type localGuest struct {
	home string
	runs int
}

func newLocalGuest(t *testing.T) *localGuest {
	t.Helper()
	for _, name := range []string{"python3", "bash"} {
		if _, err := exec.LookPath(name); err != nil {
			t.Skip(name + " is unavailable")
		}
	}
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return &localGuest{home: home}
}

func (g *localGuest) Command(ctx context.Context, remote string) *exec.Cmd {
	g.runs++
	cmd := exec.CommandContext(ctx, "bash", "--noprofile", "--norc", "-c", remote)
	cmd.Env = []string{"HOME=" + g.home, "PATH=/usr/bin:/bin", "LANG=C.UTF-8"}
	cmd.Dir = g.home
	return cmd
}

func (g *localGuest) Run(ctx context.Context, script string) ([]byte, error) {
	output, _, err := g.QuickInput(ctx, script, nil, 64<<10)
	return output, err
}

func (g *localGuest) Quick(ctx context.Context, script string) ([]byte, error) {
	return g.Run(ctx, script)
}

func (g *localGuest) QuickInput(ctx context.Context, script string, input []byte, limit int) ([]byte, string, error) {
	var stdout, stderr bytes.Buffer
	cmd := g.Command(ctx, script)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = bytes.NewReader(input), &stdout, &stderr
	err := cmd.Run()
	if err == nil && stdout.Len() > limit {
		err = errors.New("guest control response exceeded its limit")
	}
	return stdout.Bytes(), stderr.String(), err
}

var _ Guest = (*localGuest)(nil)

// What takes a Guest is tested against the environment's files directly.
func TestTokenUsageAndToolsEntryNeedOnlyAGuest(t *testing.T) {
	guest := newLocalGuest(t)
	ctx := t.Context()
	snapshot, err := readTokenUsage(ctx, guest, 0, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(snapshot.Days) != 0 {
		t.Fatalf("an empty home reported usage: %+v", snapshot)
	}
	// A profile gets the tools entry; removing it leaves the file without one.
	profile := filepath.Join(guest.home, ".claude.json")
	if err := os.WriteFile(profile, []byte(`{"projects":{}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeHostToolsConfig(ctx, guest, "stand-in-token", "add"); err != nil {
		t.Fatal(err)
	}
	added, err := os.ReadFile(profile)
	if err != nil || !strings.Contains(string(added), "mcp-relay/relay.py") || !strings.Contains(string(added), "computer.json") {
		t.Fatalf("the relay entry was not written: %v\n%s", err, added)
	}
	if strings.Contains(string(added), "stand-in-token") || strings.Contains(string(added), "18962") {
		t.Fatalf("profile leaked token or legacy TCP port: %s", added)
	}
	endpoint := filepath.Join(guest.home, ".config", "mcp-relay", "computer.json")
	epData, err := os.ReadFile(endpoint)
	if err != nil || !strings.Contains(string(epData), "stand-in-token") || !strings.Contains(string(epData), "tools.sock") {
		t.Fatalf("the relay endpoint was not written: %v\n%s", err, epData)
	}
	if err := writeHostToolsConfig(ctx, guest, "", "remove"); err != nil {
		t.Fatal(err)
	}
	removed, err := os.ReadFile(profile)
	if err != nil || strings.Contains(string(removed), "mcp-relay/relay.py") {
		t.Fatalf("the relay entry was not removed: %v\n%s", err, removed)
	}
	if _, err := os.Stat(endpoint); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the relay endpoint was not removed: %v", err)
	}
	if guest.runs != 3 {
		t.Fatal(fmt.Sprint("scripts run: ", guest.runs))
	}
}

func TestTokenUsageKeepsReadableProjectsWhenOneDirectoryIsUnreadable(t *testing.T) {
	guest := newLocalGuest(t)
	ctx := t.Context()
	blockedDir := filepath.Join(guest.home, ".claude", "projects", "blocked-project")
	readableDir := filepath.Join(guest.home, ".claude", "projects", "readable-project")
	if err := os.MkdirAll(blockedDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(readableDir, 0700); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Format(time.RFC3339)
	row := func(id string) []byte {
		return []byte(fmt.Sprintf(`{"type":"assistant","uuid":"block-%s","timestamp":%q,"message":{"id":%q,"model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}`+"\n", id, now, id))
	}
	if err := os.WriteFile(filepath.Join(blockedDir, "session.jsonl"), row("blocked"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(readableDir, "session.jsonl"), row("readable"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(blockedDir, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(blockedDir, 0700) })
	if _, err := os.ReadDir(blockedDir); err == nil {
		t.Skip("current user can read mode-0 directories")
	}

	partial, err := readTokenUsage(ctx, guest, 0, true)
	if err != nil {
		t.Fatalf("partial read failed instead of preserving readable projects: %v", err)
	}
	if !partial.Pending {
		t.Fatalf("expected pending=true when one project directory is unreadable: %+v", partial)
	}
	var partialReqs int64
	for _, day := range partial.Days {
		partialReqs += day.Requests
	}
	if partialReqs != 1 {
		t.Fatalf("expected 1 readable request, got %d (%+v)", partialReqs, partial)
	}

	if err := os.Chmod(blockedDir, 0700); err != nil {
		t.Fatal(err)
	}
	final, err := readTokenUsage(ctx, guest, 0, true)
	if err != nil {
		t.Fatalf("recovery read failed: %v", err)
	}
	if final.Pending {
		t.Fatalf("expected pending=false after restoring directory permissions: %+v", final)
	}
	var finalReqs int64
	for _, day := range final.Days {
		finalReqs += day.Requests
	}
	if finalReqs != 2 {
		t.Fatalf("expected 2 requests after recovery, got %d (%+v)", finalReqs, final)
	}
}

// Drive the plugin page handler and the same profile writer used at startup.
func TestHostModeSwitchPublishesClientPermissions(t *testing.T) {
	s := testServer(t)
	guest := newLocalGuest(t)
	s.preferences.HostPluginsOff = desktopclient.HostCommandsPlugin
	change := func(body string) map[string][]string {
		t.Helper()
		w := httptest.NewRecorder()
		s.setHostTools(w, trustedPluginRequest(s, "POST", "/api/host-tools", body))
		if w.Code != 200 {
			t.Fatalf("plugin page: %s", w.Body.String())
		}
		if err := s.applyHostToolsConfig(t.Context(), guest, "test-token"); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(filepath.Join(guest.home, ".claude", "settings.json"))
		if err != nil {
			t.Fatal(err)
		}
		var settings struct{ Permissions map[string][]string }
		if err := json.Unmarshal(raw, &settings); err != nil {
			t.Fatal(err)
		}
		return settings.Permissions
	}
	p := change(`{"enabled":true,"plugin":"commands","on":true,"always":true}`)
	if len(p["allow"]) != 0 || !slices.Equal(p["deny"], []string{"mcp__terminal__run_in_terminal"}) {
		t.Fatalf("client did not get the scope confirmed on the plugin page: %v", p)
	}
	p = change(`{"plugin":"commands","always":false}`)
	if len(p["allow"]) != 0 || !slices.Equal(p["deny"], []string{"mcp__terminal__run_in_terminal"}) {
		t.Fatalf("ask mode did not restore per-call approval: %v", p)
	}
	if p = change(`{"plugin":"commands","on":false}`); len(p) != 0 {
		t.Fatalf("host mode off left client rules: %v", p)
	}
}

// The statistics are a service of their own: built here without a Server,
// they collect from the stand-in and keep their file.
func TestTokenUsageServiceStandsWithoutAServer(t *testing.T) {
	guest := newLocalGuest(t)
	available := false
	usage := &tokenUsageService{
		file:         filepath.Join(t.TempDir(), "token-usage.json"),
		guest:        guest,
		available:    func() bool { return available },
		accountNames: func() map[string]string { return map[string]string{"account-1": "工作账号"} },
	}
	state, err := usage.load()
	if err != nil || !state.Enabled {
		t.Fatalf("a missing file must read as enabled and empty: %+v %v", state, err)
	}
	if err := usage.collect(t.Context(), &state, true); err == nil || guest.runs != 0 {
		t.Fatalf("an environment that cannot be asked was asked: %v", err)
	}
	available = true
	if err := usage.collect(t.Context(), &state, true); err != nil {
		t.Fatal(err)
	}
	if guest.runs != 1 || state.Snapshot.Version != 1 {
		t.Fatalf("runs = %d, snapshot = %+v", guest.runs, state.Snapshot)
	}
	view := fmt.Sprintf("%+v", usage.view(state))
	if !strings.Contains(view, "工作账号") || !strings.Contains(view, "Available:true") {
		t.Fatalf("view = %s", view)
	}
}
