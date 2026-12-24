package workbench

import (
	"errors"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
)

func TestBoundaryProbeInputOmitsHostUsername(t *testing.T) {
	input := boundaryProbeInput(18000, "nonce", "/tmp/priv", "/tmp/share", "chal")
	for key := range input {
		lower := strings.ToLower(key)
		if strings.Contains(lower, "marker") || strings.Contains(lower, "user") || strings.Contains(lower, "host_home") {
			t.Fatalf("boundaryProbeInput must not send host identity field %q to guest", key)
		}
	}
}

func TestRuntimeIdentityAudit(t *testing.T) {
	t.Run("nil observation is unknown", func(t *testing.T) {
		state, _, _ := evaluateRuntimeIdentityAudit(nil, []string{"claude-cage"}, true)
		if state != cage.CheckUnknown {
			t.Fatalf("got %s, want unknown", state)
		}
	})
	t.Run("clean audit passes", func(t *testing.T) {
		obs := &runtimeAuditObservation{
			ScannedProcs: 12,
			Mounts:       []mountDescriptor{{FS: "fuse.sshfs", Root: "/", Target: "/workspace/app", Source: "sftp"}},
			DMI:          map[string]string{"sys_vendor": "Dell Inc.", "product_name": "OptiPlex 7010", "bios_vendor": "Dell Inc."},
		}
		state, _, _ := evaluateRuntimeIdentityAudit(obs, []string{"alice-host", "claude-cage"}, true)
		if state != cage.CheckPassed {
			t.Fatalf("got %s, want passed", state)
		}
	})
	t.Run("detects leaked process env var", func(t *testing.T) {
		obs := &runtimeAuditObservation{
			ScannedProcs: 8,
			ProcEnvLeaks: []procEnvLeak{{Proc: "firefox-esr", Var: "CAGE_LANGUAGE", Kind: "product_env"}},
		}
		state, evidence, _ := evaluateRuntimeIdentityAudit(obs, []string{"alice-host"}, false)
		if state != cage.CheckFailed || !strings.Contains(evidence, "CAGE_LANGUAGE") {
			t.Fatalf("got state=%s evidence=%q", state, evidence)
		}
	})
	t.Run("detects host username in mountinfo", func(t *testing.T) {
		obs := &runtimeAuditObservation{
			ScannedProcs: 5,
			Mounts:       []mountDescriptor{{FS: "fuse.sshfs", Root: "/Users/alice-host/proj", Target: "/mnt/proj", Source: "host"}},
		}
		state, evidence, _ := evaluateRuntimeIdentityAudit(obs, []string{"alice-host"}, false)
		if state != cage.CheckFailed || !strings.Contains(evidence, "/mnt/proj") {
			t.Fatalf("got state=%s evidence=%q", state, evidence)
		}
	})
	t.Run("detects QEMU DMI strings when running under qemu", func(t *testing.T) {
		obs := &runtimeAuditObservation{
			ScannedProcs: 3,
			DMI:          map[string]string{"sys_vendor": "QEMU", "bios_vendor": "SeaBIOS"},
		}
		state, evidence, _ := evaluateRuntimeIdentityAudit(obs, nil, true)
		if state != cage.CheckFailed || !strings.Contains(evidence, "QEMU") {
			t.Fatalf("got state=%s evidence=%q", state, evidence)
		}
		// Non-QEMU runtimes should not fail on that field alone.
		if nonQemu, _, _ := evaluateRuntimeIdentityAudit(obs, nil, false); nonQemu != cage.CheckPassed {
			t.Fatalf("non-qemu got %s, want passed", nonQemu)
		}
	})
}

func TestDualExitConsistency(t *testing.T) {
	if st, _, _ := evaluateDualExitConsistency("198.51.100.1", "198.51.100.1", nil); st != cage.CheckPassed {
		t.Fatalf("matching dual exit got %s, want passed", st)
	}
	if st, ev, _ := evaluateDualExitConsistency("198.51.100.1", "223.5.5.5", nil); st != cage.CheckFailed || !strings.Contains(ev, "中国大陆") {
		t.Fatalf("mainland split leak got st=%s ev=%q", st, ev)
	}
	if st, _, _ := evaluateDualExitConsistency("198.51.100.1", "", errors.New("timeout")); st != cage.CheckUnknown {
		t.Fatalf("unreachable domestic probe got %s, want unknown", st)
	}
	if st, _, _ := evaluateDualExitConsistency("", "", nil); st != cage.CheckUnknown {
		t.Fatalf("missing overseas IP got %s, want unknown", st)
	}
}
