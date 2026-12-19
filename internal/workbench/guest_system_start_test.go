package workbench

import (
	"maps"
	"net/http"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/guestos"
	"github.com/Lee-xeo/Claude-Cage/internal/guestprofile"
	"github.com/Lee-xeo/Claude-Cage/internal/hostimage"
	"github.com/google/uuid"
)

func TestRecordedDebianInstallationRequiresMatchingLinuxHost(t *testing.T) {
	for _, arch := range []string{"amd64", "arm64"} {
		t.Run(arch, func(t *testing.T) {
			s := testServer(t)
			plan := hostimage.Plan{
				Host:    hostimage.Identity{System: "debian-12", Version: "12", Arch: arch},
				Version: "12", Format: "qcow2", Path: filepath.Join(s.profile, "debian.qcow2"),
			}
			install := guestos.Installation{Version: 1, System: plan.Host.System, ID: uuid.New(), Source: plan}
			if err := guestos.SaveInstallation(s.profile, install); err != nil {
				t.Fatal(err)
			}
			v, err := s.guestInstallView()
			match := runtime.GOOS == "linux" && runtime.GOARCH == arch
			if v.Available != match || (err == nil) != match {
				t.Fatalf("saved %s on %s/%s: available=%t, err=%v", arch, runtime.GOOS, runtime.GOARCH, v.Available, err)
			}
		})
	}
}

func TestUnsupportedGuestSystemCannotStartDebian(t *testing.T) {
	s := testServer(t)
	for _, system := range []string{"macos", "windows-11", "debian-12", "ubuntu-22.04", "ubuntu-24.04", "unknown"} {
		response := request(s, http.MethodPost, "/api/start", s.origin, `{"guest_system":"`+system+`"}`, true)
		if response.Code != http.StatusConflict || s.jobs.snapshot().ID != "" {
			t.Fatalf("%s: got %d, job %v", system, response.Code, s.jobs.snapshot())
		}
	}
}

func TestVenusRejectsLegacyImagesBeforeInstallWork(t *testing.T) {
	for _, tc := range []struct {
		name, system, version string
		pending, retry        bool
	}{
		{"pending Debian 12", "debian-12", "12", true, false},
		{"pending Debian 12 retry", "debian-12", "12", true, true},
		{"bound Debian 12", "debian-12", "12", false, false},
		{"pending custom Debian 13", guestos.Debian13, "13", true, false},
		{"bound custom Debian 13 retry", guestos.Debian13, "13", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.pending && (runtime.GOOS != "linux" || (runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64")) {
				t.Skip("resuming recorded Debian media requires a matching Linux host")
			}
			s := testServer(t)
			arch := "amd64"
			if tc.pending {
				arch = runtime.GOARCH
			}
			plan := hostimage.Plan{
				Host:    hostimage.Identity{System: tc.system, Version: tc.version, Arch: arch},
				Version: tc.version, Format: "qcow2", Path: filepath.Join(s.profile, "debian.qcow2"),
				Digest: "sha256:" + strings.Repeat("a", 64),
			}
			if tc.pending {
				if err := guestos.SaveInstallation(s.profile, guestos.Installation{Version: 1, System: tc.system, ID: uuid.New(), Source: plan}); err != nil {
					t.Fatal(err)
				}
			} else if err := hostimage.WriteLinuxTemplate(filepath.Join(s.profile, "state"), plan); err != nil {
				t.Fatal(err)
			}
			body := `{"guest_system":"` + tc.system + `","guest_profile":{"gpu_backend":"venus"}}`
			if tc.retry {
				if _, err := guestprofile.Create(s.profile, guestprofile.Options{GPUBackend: "venus"}); err != nil {
					t.Fatal(err)
				}
				body = `{}`
			}
			installFiles := func() map[string]string {
				files := profileFilesForTest(t, s.profile)
				// Reads may create the storage lock, and API errors are logged.
				delete(files, filepath.Join(s.profile, "environment-storage.lock"))
				for path := range files {
					if strings.HasPrefix(path, filepath.Join(s.profile, "logs")+string(filepath.Separator)) {
						delete(files, path)
					}
				}
				return files
			}
			before := installFiles()
			// The request must fail before even trying to submit a job. If it
			// reaches job submission, the closed queue returns 503 instead.
			s.jobs.close()
			response := desktopRequestForTest(s, http.MethodPost, "/api/start", []byte(body))
			if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Venus") {
				t.Fatalf("expected Venus image rejection before job submission, got %d %s", response.Code, response.Body.String())
			}
			if !maps.Equal(before, installFiles()) {
				t.Fatal("rejected request changed the profile or installation files")
			}
			if !tc.retry {
				for _, backend := range []string{"default", "virgl"} {
					response := desktopRequestForTest(s, http.MethodPost, "/api/start", []byte(strings.Replace(body, "venus", backend, 1)))
					if response.Code != http.StatusServiceUnavailable {
						t.Fatalf("expected %s to reach job submission, got %d %s", backend, response.Code, response.Body.String())
					}
				}
			}
		})
	}
}

func TestVenusAllowsBuiltInDebian13Image(t *testing.T) {
	s := testServer(t)
	s.jobs.close() // Check admission without starting a VM or probing the host GPU.
	for _, system := range []string{`"guest_system":"debian-13",`, ""} {
		body := `{` + system + `"guest_profile":{"gpu_backend":"venus"}}`
		response := desktopRequestForTest(s, http.MethodPost, "/api/start", []byte(body))
		if response.Code != http.StatusServiceUnavailable {
			t.Fatalf("expected supported image to reach job submission, got %d %s", response.Code, response.Body.String())
		}
	}
}

func TestIncompleteInstallationPreventsImplicitLinuxStart(t *testing.T) {
	s := testServer(t)
	if err := guestos.SaveInstallation(s.profile, guestos.Installation{Version: 1, System: guestos.MacOS, ID: uuid.New()}); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{"{}", `{"guest_system":"debian-13"}`} {
		w := request(s, "POST", "/api/start", s.origin, body, true)
		if w.Code != http.StatusConflict || s.jobs.snapshot().ID != "" {
			t.Fatalf("created a Linux job from pending macOS (%s): %d", body, w.Code)
		}
	}
	if err := s.startEnvironment(false); err == nil || !strings.Contains(err.Error(), "原生客户机") {
		t.Fatalf("indirect Linux start: %v", err)
	}
}
