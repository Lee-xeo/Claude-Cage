package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
)

func TestThirdPartyDesktopControl(t *testing.T) {
	s := testServer(t)
	s.exe = filepath.Join(t.TempDir(), "cage")
	if err := os.WriteFile(s.exe, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(filepath.Dir(s.exe), "cage-claude")
	if runtime.GOOS == "windows" {
		path += ".exe"
	}
	if err := os.WriteFile(path, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	check := func(body string, enabled, localMCP bool) {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		w := desktopRequestForTest(s, method, "/api/third-party", []byte(body))
		var got struct {
			LocalMCP bool `json:"local_mcp"`
			Enabled  bool
			Path     string
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Enabled != enabled || got.LocalMCP != localMCP || got.Path != path {
			t.Fatalf("settings %d %s", w.Code, w.Body.String())
		}
	}
	check("", false, false)
	if w := request(s, "POST", "/api/third-party", s.origin, `{"enabled":true,"local_mcp":true}`, true); w.Code != 403 {
		t.Fatalf("non-desktop write: %d", w.Code)
	}
	check(`{"enabled":true}`, true, false)
	check("", true, false)
	check(`{"enabled":true,"local_mcp":true}`, true, true)
	check("", true, true)
	if w := desktopRequestForTest(s, "POST", "/api/third-party", []byte(`{"enabled":true,"account":"000000000000000000000000"}`)); w.Code == 200 {
		t.Fatal("unknown account accepted")
	}
	check(`{"enabled":false}`, false, false)
	check("", false, false)
}

func TestThirdPartyProjectBoundaries(t *testing.T) {
	s := testServer(t)
	project, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	other, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	if err := s.rememberSharedProject(other); err != nil {
		t.Fatal(err)
	}
	s.projectShares = map[string]*projectShare{other: {}, cache: {}}
	use := &hostCLIUse{projectOnly: true, workspace: project, folders: []string{project}}
	args := []string{"--input-format", "stream-json", "--add-dir=" + cache, "--add-dir", cache, other, "--plugin-dir", cache, "--add-dir", cache, "--session-id", "test", "--", "--add-dir", cache}
	got, err := s.cliArguments(args, project, use)
	want := []string{"--input-format", "stream-json", "--add-dir", guestPath(other), "--session-id", "test", "--", "--add-dir", cache}
	if err != nil || !slices.Equal(got, want) || len(use.extra) != 0 || !slices.Contains(use.folders, other) {
		t.Fatalf("args %q, granted %v, extra %v: %v", got, use.folders, use.extra, err)
	}
}

func thirdPartyDiscoveryArgs() []string {
	return []string{"--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--setting-sources=", "--strict-mcp-config", "--no-session-persistence", "--settings", `{"disableAllHooks":true}`}
}

func TestThirdPartyLaunchPolicy(t *testing.T) {
	s := testServer(t)
	s.ready = true
	probe := hostCLIRequest{Action: ThirdPartyAction, Args: thirdPartyDiscoveryArgs()}
	if _, err := s.hostCLIStart(t.Context(), nil, probe); err == nil || err.Error() != "请在 Cage 设置中开启第三方接入" {
		t.Fatalf("unexpected result from disabled launcher: %v", err)
	}
	if err := writePrivate(thirdPartyFile(s.profile), thirdPartySettings{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if !cliOutsideProject(probe.Action, probe.Args) || cliOutsideProject("run", probe.Args) || cliOutsideProject(probe.Action, append(probe.Args, "--session-id", "test")) {
		t.Fatal("probe must not mount the client data folder or change normal launches")
	}
	for _, args := range [][]string{{"auth", "logout"}, {"auth", "login"}, {"setup-token"}} {
		probe.Args = args
		if _, err := s.hostCLIStart(t.Context(), nil, probe); err == nil || err.Error() != "请在 Cage 中管理 Claude 登录" {
			t.Fatalf("credential mutation %q: %v", args, err)
		}
	}
}
