package workbench

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/Lee-xeo/Claude-Cage/internal/desktopclient"
)

func TestWorkbenchStartupPreservesInvalidPreferences(t *testing.T) {
	for _, tc := range []struct{ name, saved string }{
		{"truncated", `{"balanced_display":true,"keyboard":`},
		{"wrong type", `{"balanced_display":true,"keyboard":42}`},
		{"invalid UTF-8", `{"browser_home_url":"https://example.invalid/` + "\xff" + `"}`},
		{"null", "null\n"},
		{"unpaired surrogate", `{"workspace":"\ud800"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &Server{profile: filepath.Join(t.TempDir(), "profile"), preferences: newPreferences()}
			if err := os.Mkdir(s.profile, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(s.profile, "workbench.json")
			if err := os.WriteFile(path, []byte(tc.saved), 0600); err != nil {
				t.Fatal(err)
			}
			// A detached controller cannot pass its startup error back to the
			// launcher. A missing executable keeps a failed preflight isolated.
			_, started, launchErr := workloadLauncher.StartControllerExecutable(t.Context(), filepath.Join(s.profile, "config.json"), filepath.Join(s.profile, "missing"))
			if started || launchErr == nil || !strings.Contains(launchErr.Error(), "workbench.json") || strings.Contains(launchErr.Error(), s.profile) {
				t.Errorf("launcher did not identify the settings file: %v", launchErr)
			}
			if err := s.prepareWorkbench(); err == nil {
				t.Error("startup accepted invalid preferences")
			} else if launchErr == nil || err.Error() != launchErr.Error() {
				t.Errorf("launcher and service reported different errors: %v / %v", launchErr, err)
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != tc.saved {
				t.Fatalf("startup replaced the original preferences (read error: %v)", err)
			}
		})
	}
}

func TestWorkbenchStartupPreservesDanglingSettingsLink(t *testing.T) {
	s := &Server{profile: t.TempDir(), preferences: newPreferences()}
	path := filepath.Join(s.profile, "workbench.json")
	target := filepath.Join(s.profile, "offline", "workbench.json")
	if err := os.Symlink(target, path); err != nil {
		t.Skipf("creating a symbolic link requires permission: %v", err)
	}
	if err := s.prepareWorkbench(); err == nil || !strings.Contains(err.Error(), "workbench.json") {
		t.Fatalf("dangling preferences link treated as first launch: %v", err)
	}
	if got, err := os.Readlink(path); err != nil || got != target {
		t.Fatalf("lost preferences link: %q %v", got, err)
	}
}

func TestWorkbenchStartupPreservesDeniedPreferences(t *testing.T) {
	s := &Server{profile: t.TempDir(), preferences: newPreferences()}
	path := filepath.Join(s.profile, "workbench.json")
	const saved = `{"balanced_display":true}`
	if err := os.WriteFile(path, []byte(saved), 0000); err != nil {
		t.Fatal(err)
	}
	if _, err := os.ReadFile(path); !os.IsPermission(err) {
		t.Skip("this user or filesystem can still read mode 000 files")
	}
	if err := s.prepareWorkbench(); err == nil || !strings.Contains(err.Error(), "workbench.json") {
		t.Fatalf("missing permissions hint: %v", err)
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != saved {
		t.Fatalf("permissions failure replaced settings: %v", err)
	}
}

func TestWorkbenchPreferencesBreakAfterStartup(t *testing.T) {
	s := testServer(t)
	t.Cleanup(func() { _ = os.RemoveAll(cage.DefaultEnvironmentDir(s.profile)) })
	if err := s.prepareEnvironment(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(s.profile, "workbench.json")
	const broken = `{"keyboard":`
	if err := os.WriteFile(path, []byte(broken), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := loadConfig(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	next := s.preferences
	next.AutoTimezone = !next.AutoTimezone
	if err := s.apply(savedProfile{cfg, next}, false); err == nil || !strings.Contains(err.Error(), "workbench.json") {
		t.Fatalf("settings update missed the read error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(s.profile, "previous-profile.json")); !os.IsNotExist(err) {
		t.Fatal("settings change began replacing the profile before checking its preferences")
	}
	if err := s.prepareEnvironment(); err == nil {
		t.Fatal("environment setup overwrote unreadable preferences")
	}
	w := request(s, http.MethodPost, "/api/browser/preferences", s.origin, `{"browser_home_url":"https://example.invalid/"}`, true)
	if w.Code == http.StatusOK {
		t.Fatal("a browser setting overwrote unreadable preferences")
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != broken {
		t.Fatalf("lost original preferences: %q %v", got, err)
	}
}

func TestWorkbenchStartupRetriesUnreadablePreferences(t *testing.T) {
	s := &Server{profile: filepath.Join(t.TempDir(), "profile"), preferences: newPreferences()}
	path := filepath.Join(s.profile, "workbench.json")
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.prepareWorkbench(); err == nil || !strings.Contains(err.Error(), "workbench.json") || strings.Contains(err.Error(), s.profile) {
		t.Errorf("expected a safe read error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(s.profile, "environment.json")); !os.IsNotExist(err) {
		t.Error("initialized the environment despite a failed settings read")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	const home = "https://example.invalid/\ufffd"
	if err := writePrivate(path, map[string]any{"balanced_display": true, "project_file_cache": false, "browser_home_url": home}); err != nil {
		t.Fatal(err)
	}
	if err := s.prepareWorkbench(); err != nil {
		t.Fatal(err)
	}
	if p := s.preferences; !p.BalancedDisplay || p.AutoLanguage || !p.AutoTimezone || p.HostPluginsOff != "" {
		t.Error("did not restore legacy settings after repair")
	}
	if s.preferences.ProjectFileCache || s.preferences.BrowserHomeURL != home {
		t.Error("did not preserve explicit settings after repair")
	}
}

func TestEnvironmentUpgradeSeparatesPrivateLegacyWorkspaceFromVMIdentity(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	for _, system := range []string{"linux"} {
		t.Run(system, func(t *testing.T) {
			s := testServer(t)
			s.profile = filepath.Join(home, ".claude-cage", system)
			legacy := s.profile + "-workspace"
			selected := filepath.Join(home, "projects", system)
			for _, path := range []string{s.profile, legacy, selected} {
				if err := os.MkdirAll(path, 0700); err != nil {
					t.Fatal(err)
				}
			}
			s.preferences.Workspace = selected
			if err := writePrivate(filepath.Join(s.profile, "environment.json"), map[string]string{"directory": legacy}); err != nil {
				t.Fatal(err)
			}
			identity := cage.InstanceName(s.profile, legacy)
			disk := filepath.Join(s.profile, "state", "lima", identity, "disk")
			if err := writePrivate(filepath.Join(filepath.Dir(disk), "lima.yaml"), map[string]string{}); err != nil {
				t.Fatal(err)
			}
			original := []byte("persistent disk and existing project data")
			for _, file := range []string{disk, filepath.Join(legacy, "project.txt"), filepath.Join(s.profile, "account.json")} {
				if err := os.WriteFile(file, original, 0600); err != nil {
					t.Fatal(err)
				}
			}
			for restart := 0; restart < 2; restart++ {
				if err := s.prepareEnvironment(); err != nil {
					t.Fatal(err)
				}
				if s.environmentDir() != cage.DefaultEnvironmentDir(s.profile) || s.workspace() != selected || cage.InstanceName(s.profile, s.environmentDir()) != identity {
					t.Fatal("startup changed the VM identity or selected project")
				}
				if _, err := desktopclient.ValidateWorkspace(legacy, s.profile); err == nil {
					t.Fatal("legacy location bypassed private-profile protection")
				}
				for _, file := range []string{disk, filepath.Join(legacy, "project.txt"), filepath.Join(s.profile, "account.json")} {
					if data, err := os.ReadFile(file); err != nil || !bytes.Equal(data, original) {
						t.Fatalf("startup changed existing personal data: %s %v", file, err)
					}
				}
			}
		})
	}
}

type browserTransport func(*http.Request) (*http.Response, error)

func (f browserTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestEnvironmentIdentityDoesNotFollowLastProject(t *testing.T) {
	s := testServer(t)
	s.profile = filepath.Join(t.TempDir(), "private")
	s.preferences.Workspace = t.TempDir()
	previous := s.preferences.Workspace
	if err := s.prepareEnvironment(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(environmentWorkspace(s.profile)) })
	if s.environmentDir() == previous || s.environmentDir() != environmentWorkspace(s.profile) || s.workspace() != previous {
		t.Fatal("environment identity followed the selected project")
	}
	if _, err := desktopclient.ValidateWorkspace(s.environmentDir(), s.profile); err != nil {
		t.Fatal(err)
	}
	var saved Preferences
	b, err := os.ReadFile(filepath.Join(s.profile, "workbench.json"))
	if err != nil || json.Unmarshal(b, &saved) != nil || saved.Workspace != s.workspace() {
		t.Fatal("environment workspace was not persisted")
	}
}

func TestFreshEnvironmentHasNoProjectGrantAcrossRestarts(t *testing.T) {
	s := testServer(t)
	t.Cleanup(func() { _ = os.RemoveAll(cage.DefaultEnvironmentDir(s.profile)) })
	for range 2 {
		if err := s.prepareEnvironment(); err != nil {
			t.Fatal(err)
		}
		projects, err := s.projectPaths()
		if err != nil || len(projects) != 0 || s.workspace() != "" {
			t.Fatal("fresh environment implicitly granted a project", projects, s.workspace(), err)
		}
		if _, err := s.projectWorkspace(s.environmentDir()); err == nil {
			t.Fatal("internal download directory authorized as a project")
		}
		if _, err := os.Stat(s.profile + "-workspace"); !os.IsNotExist(err) {
			t.Fatal("fresh environment created a default workspace", err)
		}
	}
}

func TestEnvironmentEntryPreservesLiveProject(t *testing.T) {
	s := testServer(t)
	s.preferences.Workspace, _ = filepath.EvalSymlinks(t.TempDir())
	workspace := s.workspace()
	path := filepath.Join(s.profile, "state", "lima", cage.InstanceName(s.profile, workspace), "cage-running.json")
	if err := writePrivate(filepath.Join(filepath.Dir(path), "lima.yaml"), map[string]string{}); err != nil {
		t.Fatal(err)
	}
	if err := writePrivate(path, map[string]int{"pid": os.Getpid()}); err != nil {
		t.Fatal(err)
	}
	if err := s.prepareEnvironment(); err != nil {
		t.Fatal(err)
	}
	if s.workspace() != workspace || cage.EnvironmentIdentityDir(s.profile) != workspace {
		t.Fatal("live project was replaced")
	}
}

func TestBrowserHomeValidationAndDefault(t *testing.T) {
	s := testServer(t)
	cfg, _ := loadConfig(s.configPath)
	input := settingsView(cfg, s.preferences)
	if input.BrowserHomeURL != defaultBrowserHomeURL {
		t.Fatal("legacy preferences did not default to Bing")
	}
	for _, value := range []string{"chrome://new-tab-page-third-party/", "javascript:alert(1)", "file:///private", "https://user:secret@example.com/", "https://", "bing.com"} {
		input.BrowserHomeURL = value
		if _, _, err := proposedSettings(input, cfg, s.profile); err == nil {
			t.Fatalf("accepted invalid home %q", value)
		}
	}
	input.BrowserHomeURL = " https://example.com/start?q=hello "
	_, p, err := proposedSettings(input, cfg, s.profile)
	if err != nil || p.BrowserHomeURL != "https://example.com/start?q=hello" {
		t.Fatalf("valid home: %v", err)
	}
}

func TestBrowserHomeSavesWithoutRestartAndRoutesNewPages(t *testing.T) {
	s := testServer(t)
	cfg, _ := loadConfig(s.configPath)
	s.ready = true
	s.credentials.Token = "private-guest-token"
	var paths []string
	s.browserControl = browserClientForTest(t, s, browserTransport(func(r *http.Request) (*http.Response, error) {
		paths = append(paths, r.URL.Path)
		var input struct {
			URL string `json:"url"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Fatal(err)
		}
		if input.URL != "https://example.com/start" {
			t.Fatalf("incorrect home sent: %q", input.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"id":"page"}`)), Header: http.Header{}}, nil
	}))
	p := s.preferences
	p.BrowserHomeURL = "https://example.com/start"
	if err := s.apply(savedProfile{cfg, p}, true); err != nil {
		t.Fatal(err)
	}
	if !s.ready {
		t.Fatal("preference change stopped the environment")
	}
	links := captureBrowserLinks(t, s)
	w := request(s, "POST", "/api/browser/new", s.origin, `{}`, true)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if strings.Join(paths, ",") != "/homepage" || len(links) != 1 || (<-links).url != p.BrowserHomeURL {
		t.Fatalf("unexpected lifecycle or browser requests: %v", paths)
	}
	b, err := os.ReadFile(filepath.Join(s.profile, "workbench.json"))
	var saved Preferences
	if err != nil || json.Unmarshal(b, &saved) != nil || saved.BrowserHomeURL != p.BrowserHomeURL {
		t.Fatal("home was not persisted")
	}
}
