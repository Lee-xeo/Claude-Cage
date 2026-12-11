//go:build !windows

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lima-vm/lima/v2/pkg/osutil"
)

func TestInternalEnvironmentStopKeepsProxy(t *testing.T) {
	s := transferMountServer(t, false, "current")
	bin := t.TempDir()
	args := filepath.Join(bin, "stop-args")
	t.Setenv("CAGE_TEST_STOP_ARGS", args)
	s.exe = filepath.Join(bin, "cage")
	if err := os.WriteFile(s.exe, []byte("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$CAGE_TEST_STOP_ARGS\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.stopEnvironment(); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(args)
	if err != nil || string(got) != "stop\n--keep-proxy\n" {
		t.Fatalf("internal environment stop must preserve the active proxy: %q, %v", got, err)
	}
}

// fakeStopCage installs a fake cage program that appends each invocation's
// arguments as one line. A named base-building stop fails when failBuild is set.
func fakeStopCage(t *testing.T, s *Server, failBuild bool) string {
	t.Helper()
	bin := t.TempDir()
	calls := filepath.Join(bin, "calls")
	t.Setenv("CAGE_TEST_STOP_CALLS", calls)
	script := "#!/bin/sh\necho \"$*\" >> \"$CAGE_TEST_STOP_CALLS\"\n"
	if failBuild {
		script += "case \"$*\" in *base-building*) echo 'Error: could not stop base-building' >&2; exit 1;; esac\n"
	}
	s.exe = filepath.Join(bin, "cage")
	if err := os.WriteFile(s.exe, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	return calls
}

func readStopCalls(t *testing.T, path string) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(b)), "\n")
}

// writeBaseBuildRecord stands in for the reserved hostagent with this test
// process, whose start token makes it a verified live owner.
func writeBaseBuildRecord(t *testing.T, s *Server, record map[string]any) {
	t.Helper()
	dir := filepath.Join(s.profile, "state", "lima", "base-building")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "cage-running.json"), b, 0600); err != nil {
		t.Fatal(err)
	}
}

func liveUntrackedRecord() map[string]any {
	pid := os.Getpid()
	return map[string]any{"pid": pid, "started": osutil.ProcessStartToken(pid), "fingerprint": "setup-outside-workbench"}
}

// #1702: setup launched outside a Workbench job leaves the reserved
// base-building hostagent running with no job_id. Explicit stop and storage
// operations must stop it by name, keeping the proxy and the disk.
func TestStopStopsUntrackedBaseBuildByName(t *testing.T) {
	for _, kind := range []string{"stop", "storage"} {
		t.Run(kind, func(t *testing.T) {
			s := transferMountServer(t, false, "current")
			calls := fakeStopCage(t, s, false)
			writeBaseBuildRecord(t, s, liveUntrackedRecord())
			if status := untrackedBaseBuild(s.profile); status == nil || status["instance"] != "base-building" {
				t.Fatalf("untracked base build not reported: %v", status)
			}
			s.setJobForTest(Job{ID: "op-" + kind, Kind: kind, Running: true})
			if err := s.stopEnvironment(); err != nil {
				t.Fatal(err)
			}
			got := readStopCalls(t, calls)
			want := []string{"stop --keep-proxy base-building", "stop --keep-proxy"}
			if strings.Join(got, "|") != strings.Join(want, "|") {
				t.Fatalf("stop dispatched %q, want %q", got, want)
			}
		})
	}
}

func TestStopPropagatesUntrackedBaseBuildStopFailure(t *testing.T) {
	s := transferMountServer(t, false, "current")
	calls := fakeStopCage(t, s, true)
	writeBaseBuildRecord(t, s, liveUntrackedRecord())
	s.setJobForTest(Job{ID: "op-stop", Kind: "stop", Running: true})
	if err := s.stopEnvironment(); err == nil {
		t.Fatal("failed base-building stop reported as completed")
	}
	if got := readStopCalls(t, calls); len(got) != 1 || got[0] != "stop --keep-proxy base-building" {
		t.Fatalf("continued after the named stop failed: %q", got)
	}
}

func TestStopReportsUndeterminableBaseBuild(t *testing.T) {
	s := transferMountServer(t, false, "current")
	calls := fakeStopCage(t, s, false)
	writeBaseBuildRecord(t, s, map[string]any{"pid": 0, "fingerprint": "f"})
	s.setJobForTest(Job{ID: "op-stop", Kind: "stop", Running: true})
	err := s.stopEnvironment()
	if err == nil || !strings.Contains(err.Error(), "无法确认") {
		t.Fatalf("undeterminable base build liveness was not reported: %v", err)
	}
	if got := readStopCalls(t, calls); len(got) != 0 {
		t.Fatalf("stopped without determining liveness: %q", got)
	}
}

func TestBaseBuildStopKeepsOtherPaths(t *testing.T) {
	cases := []struct {
		name   string
		kind   string
		record map[string]any
		want   []string
	}{
		// Internal restarts never touch the reserved instance.
		{"internal restart", "start", liveUntrackedRecord(), []string{"stop --keep-proxy"}},
		// No record: ordinary stop and storage behave as before.
		{"stop without record", "stop", nil, []string{"stop --keep-proxy"}},
		{"storage without record", "storage", nil, []string{"stop --keep-proxy"}},
		// Job-owned records are stopped as before, whatever their liveness.
		{"job owned", "stop", map[string]any{"pid": os.Getpid(), "started": "other-start", "fingerprint": "f", "job_id": "0123456789ab"}, []string{"stop --keep-proxy base-building", "stop --keep-proxy"}},
	}
	if osutil.ProcessStartToken(os.Getpid()) != "" {
		// A recorded PID now owned by another process is not the hostagent.
		cases = append(cases, struct {
			name   string
			kind   string
			record map[string]any
			want   []string
		}{"reused pid", "stop", map[string]any{"pid": os.Getpid(), "started": "other-start", "fingerprint": "f"}, []string{"stop --keep-proxy"}})
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := transferMountServer(t, false, "current")
			calls := fakeStopCage(t, s, false)
			if c.record != nil {
				writeBaseBuildRecord(t, s, c.record)
			}
			if c.name != "internal restart" && untrackedBaseBuild(s.profile) != nil {
				t.Fatal("status reported a stale, missing or job-owned base build as untracked")
			}
			s.setJobForTest(Job{ID: "op", Kind: c.kind, Running: true})
			if err := s.stopEnvironment(); err != nil {
				t.Fatal(err)
			}
			if got := readStopCalls(t, calls); strings.Join(got, "|") != strings.Join(c.want, "|") {
				t.Fatalf("stop dispatched %q, want %q", got, c.want)
			}
		})
	}
}

func TestStatusShowsUntrackedBaseBuild(t *testing.T) {
	s := testServer(t)
	if w := request(s, "GET", "/api/status", s.origin, "", true); w.Code != 200 || strings.Contains(w.Body.String(), "untracked_base_build") {
		t.Fatalf("status without a base build: %d %s", w.Code, w.Body.String())
	}
	writeBaseBuildRecord(t, s, liveUntrackedRecord())
	w := request(s, "GET", "/api/status", s.origin, "", true)
	var view struct {
		Untracked map[string]string `json:"untracked_base_build"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &view) != nil || view.Untracked["instance"] != "base-building" || view.Untracked["message"] == "" {
		t.Fatalf("status omitted the untracked base build: %d %s", w.Code, w.Body.String())
	}
}
