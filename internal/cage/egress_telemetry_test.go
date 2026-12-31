package cage

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTelemetryAndCLILoadFromWorkbenchJSON(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")
	if err := os.WriteFile(cfgPath, []byte(`{"proxy_url":"socks5://127.0.0.1:17896","dns_url":"https://1.1.1.1/dns-query","timezone":"Etc/UTC","locale":"en_US.UTF-8","browser_language":"en-US"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	baseCfg, err := Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if baseCfg.BlockThirdPartyTelemetry || baseCfg.DisableCLITelemetry {
		t.Fatalf("expected telemetry flags false by default, got block=%v cli=%v", baseCfg.BlockThirdPartyTelemetry, baseCfg.DisableCLITelemetry)
	}
	if err := os.WriteFile(filepath.Join(dir, "workbench.json"), []byte(`{"block_third_party_telemetry":true,"disable_cli_telemetry":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	enabledCfg, err := Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	if !enabledCfg.BlockThirdPartyTelemetry || !enabledCfg.DisableCLITelemetry {
		t.Fatalf("expected telemetry flags true, got block=%v cli=%v", enabledCfg.BlockThirdPartyTelemetry, enabledCfg.DisableCLITelemetry)
	}
	if baseCfg.Fingerprint() == enabledCfg.Fingerprint() {
		t.Fatal("expected Fingerprint to change when BlockThirdPartyTelemetry is enabled")
	}
}
