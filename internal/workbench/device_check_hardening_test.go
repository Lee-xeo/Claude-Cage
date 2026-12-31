package workbench

import (
	"strings"
	"testing"
)

func TestEvaluateSystemChecksHardening(t *testing.T) {
	onBat := true
	offBat := false
	find := func(items []deviceCheckItem, id string) deviceCheckItem {
		t.Helper()
		for _, item := range items {
			if item.ID == id {
				return item
			}
		}
		t.Fatalf("missing check %q in %+v", id, items)
		return deviceCheckItem{}
	}

	clean := evaluateSystemChecks(nil, &deviceSystemObservation{
		SysVendor:     "Lenovo",
		ProductName:   "21KC",
		BIOSVendor:    "LENOVO",
		CPUModel:      "Intel(R) Core(TM) Ultra 7 155H",
		DiskModel:     "Samsung SSD 980 PRO 1TB",
		CPUHypervisor: &offBat,
		HostsLima:     &offBat,
		BatteryStatus: "Discharging",
		ACOnline:      "0",
		OnBattery:     &onBat,
	})
	if c := find(clean, "guest-proxy-absence"); c.State != "passed" {
		t.Fatalf("clean proxy check = %+v", c)
	}
	if c := find(clean, "hardware-identity"); c.State != "passed" {
		t.Fatalf("clean hardware check = %+v", c)
	}
	if c := find(clean, "power-environment"); c.State != "passed" {
		t.Fatalf("clean power check = %+v", c)
	}

	hv := evaluateSystemChecks(nil, &deviceSystemObservation{
		SysVendor:     "Dell Inc.",
		ProductName:   "XPS 13",
		CPUHypervisor: &onBat,
		HostsLima:     &offBat,
	})
	if c := find(hv, "hardware-identity"); c.State != "warning" {
		t.Fatalf("hypervisor cpu flag check = %+v", c)
	}

	badLima := evaluateSystemChecks(nil, &deviceSystemObservation{
		SysVendor: "Dell Inc.",
		HostsLima: &onBat,
	})
	if c := find(badLima, "hardware-identity"); c.State != "failed" {
		t.Fatalf("hosts lima check = %+v", c)
	}

	badDisk := evaluateSystemChecks(nil, &deviceSystemObservation{
		DiskModel: "QEMU HARDDISK",
	})
	if c := find(badDisk, "hardware-identity"); c.State != "failed" {
		t.Fatalf("bad disk check = %+v", c)
	}

	bad := evaluateSystemChecks(nil, &deviceSystemObservation{
		ProxyEnvKeys:  []string{"HTTP_PROXY"},
		ProxyPorts:    []int{17896},
		SysVendor:     "QEMU",
		ProductName:   "Standard PC",
		BatteryStatus: "Full",
		ACOnline:      "1",
		OnBattery:     &offBat,
	})
	if c := find(bad, "guest-proxy-absence"); c.State != "failed" {
		t.Fatalf("bad proxy check = %+v", c)
	}
	if c := find(bad, "hardware-identity"); c.State != "failed" {
		t.Fatalf("bad hardware check = %+v", c)
	}
	if c := find(bad, "power-environment"); c.State != "warning" {
		t.Fatalf("bad power check = %+v", c)
	}
}

func TestMaintenanceScriptVirtualNICModeHasNoProxy(t *testing.T) {
	script := maintenanceScriptWithAPTScope("echo ok", "", false, "")
	if strings.Contains(script, "18961") || strings.Contains(script, "CAGE_INSTALL_PROXY") {
		t.Fatalf("virtual-NIC maintenance script leaked proxy config: %s", script)
	}
	if !strings.Contains(script, "unset http_proxy https_proxy") {
		t.Fatalf("virtual-NIC maintenance script did not unset proxy env: %s", script)
	}
}
