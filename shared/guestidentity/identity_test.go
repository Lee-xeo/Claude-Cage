package guestidentity

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
)

func TestNewIndependentIdentities(t *testing.T) {
	names, ids, macs := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for range 1000 {
		identity, err := New()
		if err != nil {
			t.Fatal(err)
		}
		if err := identity.Validate(); err != nil {
			t.Fatal(err)
		}
		for _, prefix := range []string{"cage-", "claude-", "lima-", "agent-vm-"} {
			if strings.HasPrefix(strings.ToLower(identity.Hostname), prefix) {
				t.Fatal("project prefix in guest hostname")
			}
		}
		if len(identity.Hostname) > 15 || names[identity.Hostname] || ids[identity.UUID] {
			t.Fatal("duplicate or invalid machine identity")
		}
		names[identity.Hostname], ids[identity.UUID] = true, true
		for _, value := range []string{identity.MACAddress, identity.GatewayMACAddress} {
			address, err := net.ParseMAC(value)
			if err != nil || len(address) != 6 || address[0]&3 != 2 || macs[value] {
				t.Fatal("duplicate or invalid MAC")
			}
			macs[value] = true
		}
		if len(identity.MachineID()) != 32 {
			t.Fatal("invalid systemd machine ID")
		}
		if len(identity.SystemSerial) != 12 || len(identity.BoardSerial) != 12 || len(identity.ChassisSerial) != 12 {
			t.Fatal("missing hardware serials")
		}
		data, err := json.Marshal(identity)
		if err != nil {
			t.Fatal(err)
		}
		var restored Identity
		if err := json.Unmarshal(data, &restored); err != nil || restored != *identity {
			t.Fatal("identity did not round trip")
		}
	}
}

func TestRandomnessFailureAndMACCollision(t *testing.T) {
	// Check every truncation of a deterministic valid generation, including
	// failures after the hostname has already consumed its random bytes.
	random := bytes.NewReader(make([]byte, 256))
	identity, err := generate(random)
	consumed := 256 - random.Len()
	for size := range consumed {
		if _, err := generate(bytes.NewReader(make([]byte, size))); !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatalf("accepted short random input of %d bytes: %v", size, err)
		}
	}
	if err != nil {
		t.Fatal(err)
	}
	if err := identity.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestValidateRejectsUnsafeIdentity(t *testing.T) {
	identity, err := New()
	if err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*Identity){
		func(i *Identity) { i.Hostname = "bad;command" },
		func(i *Identity) { i.Hostname = strings.Repeat("a", 16) },
		func(i *Identity) { i.UUID = "not-a-uuid" },
		func(i *Identity) { i.MACAddress = "01:00:00:00:00:00" },
		func(i *Identity) { i.MACAddress = "00:00:00:00:00:00" },
		func(i *Identity) { i.GatewayMACAddress = i.MACAddress },
		func(i *Identity) { i.SystemSerial = "BAD,COMMA" },
		func(i *Identity) { i.BoardSerial = "SHORT" },
		func(i *Identity) { i.ChassisSerial = "lower1234567" },
		func(i *Identity) { i.MACAddress = "52:54:00:12:34:56" },
		func(i *Identity) { i.MACAddress = "00:50:56:12:34:56" },
		func(i *Identity) { i.MACAddress = "08:00:27:12:34:56" },
		func(i *Identity) { i.MACAddress = "00:15:5d:12:34:56" },
		func(i *Identity) { i.MACAddress = "00:16:3e:12:34:56" },
		func(i *Identity) { i.MACAddress = "00:1c:42:12:34:56" },
		func(i *Identity) { i.DiskModel = "QEMU HARDDISK" },
		func(i *Identity) { i.BatteryHealthPct = 10 },
		func(i *Identity) { i.BatteryDesignMV = 500 },
	} {
		broken := *identity
		mutate(&broken)
		if broken.Validate() == nil {
			t.Fatal("accepted invalid identity")
		}
	}
	var absent *Identity
	if absent.Validate() == nil {
		t.Fatal("accepted nil identity")
	}
	missingGateway := *identity
	missingGateway.GatewayMACAddress = ""
	if err := missingGateway.Validate(); err == nil || !strings.Contains(err.Error(), "gateway MAC") {
		t.Fatalf("missing gateway MAC error = %v, want gateway MAC message", err)
	}
	invalidGuest := *identity
	invalidGuest.MACAddress = ""
	if err := invalidGuest.Validate(); err == nil || !strings.Contains(err.Error(), "guest MAC") {
		t.Fatalf("missing guest MAC error = %v, want guest MAC message", err)
	}
}

func TestNewForOSLinuxAllVendorsAndDiversity(t *testing.T) {
	catalog, err := loadHardwareCatalog()
	if err != nil {
		t.Fatal(err)
	}
	seenVendors := map[string]bool{}
	allProfiles := append(append([]hardwareProfile(nil), catalog.computers...), catalog.motherboards...)
	for _, p := range allProfiles {
		if seenVendors[p.vendor] {
			continue
		}
		seenVendors[p.vendor] = true
		id, err := NewForOS("linux")
		if err != nil {
			t.Fatal(err)
		}
		if err := populateHardwareProfile(bytes.NewReader(bytes.Repeat([]byte{17, 42, 7, 99, 13, 5}, 64)), id, p); err != nil {
			t.Fatalf("vendor %s: populate failed: %v", p.vendor, err)
		}
		if err := id.Validate(); err != nil {
			t.Fatalf("vendor %s: Validate failed: %v", p.vendor, err)
		}
		if strings.HasPrefix(id.CPUVersion, "AMD") && !strings.Contains(id.CPUManufacturer, "Advanced Micro Devices") {
			t.Fatalf("vendor %s: CPU vendor mismatch: %s vs %s", p.vendor, id.CPUManufacturer, id.CPUVersion)
		}
		if strings.HasPrefix(id.CPUVersion, "Intel") && !strings.Contains(id.CPUManufacturer, "Intel") {
			t.Fatalf("vendor %s: CPU vendor mismatch: %s vs %s", p.vendor, id.CPUManufacturer, id.CPUVersion)
		}
	}
	if len(seenVendors) != 13 {
		t.Fatalf("expected 13 catalog vendors, got %d: %v", len(seenVendors), seenVendors)
	}

	diskModels, voltages, aslRevs, hostnames := map[string]bool{}, map[int]bool{}, map[uint32]bool{}, map[string]bool{}
	for range 200 {
		id, err := NewForOS("linux")
		if err != nil {
			t.Fatal(err)
		}
		if err := id.Validate(); err != nil {
			t.Fatalf("NewForOS(linux) invalid (%v): %+v", err, id)
		}
		if strings.ToLower(id.Hostname) != id.Hostname {
			t.Fatalf("linux hostname not lowercase: %q", id.Hostname)
		}
		for _, prefix := range []string{"desktop-", "laptop-", "cage-", "claude-", "lima-", "agent-vm-"} {
			if strings.HasPrefix(id.Hostname, prefix) {
				t.Fatalf("forbidden prefix in linux hostname: %q", id.Hostname)
			}
		}
		mac, err := net.ParseMAC(id.MACAddress)
		if err != nil || mac[0]&3 != 0 {
			t.Fatalf("expected globally unique physical OUI MAC, got %q", id.MACAddress)
		}
		gwMAC, err := net.ParseMAC(id.GatewayMACAddress)
		if err != nil || gwMAC[0]&3 != 0 {
			t.Fatalf("expected globally unique router OUI gateway MAC, got %q", id.GatewayMACAddress)
		}
		if _, err := ParseMAC(id.MACAddress); err != nil {
			t.Fatalf("ParseMAC rejected linux guest MAC %q: %v", id.MACAddress, err)
		}
		if _, err := ParseMAC(id.GatewayMACAddress); err != nil {
			t.Fatalf("ParseMAC rejected linux gateway MAC %q: %v", id.GatewayMACAddress, err)
		}
		diskModels[id.DiskModel] = true
		voltages[id.BatteryDesignMV] = true
		aslRevs[id.ACPIASLRev] = true
		hostnames[id.Hostname] = true
	}
	if len(diskModels) < 5 || len(voltages) < 3 || len(aslRevs) < 3 || len(hostnames) != 200 {
		t.Fatalf("insufficient diversity: disks=%d voltages=%d aslRevs=%d hostnames=%d (want 200)",
			len(diskModels), len(voltages), len(aslRevs), len(hostnames))
	}
}

func TestParseMAC(t *testing.T) {
	for _, guestOS := range []string{"linux", "darwin", "windows"} {
		id, err := NewForOS(guestOS)
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range []string{id.MACAddress, id.GatewayMACAddress} {
			parsed, err := ParseMAC(value)
			if err != nil || parsed.String() != value {
				t.Fatalf("ParseMAC(%q) for %s = (%v, %v), want canonical match", value, guestOS, parsed, err)
			}
		}
	}
	for _, bad := range []string{
		"",
		"not-a-mac",
		"01:00:5e:00:00:01",
		"ff:ff:ff:ff:ff:ff",
		"00:00:00:00:00:00",
		"14:CC:20:11:22:33",
		"5a:94:EF:e4:0c:dd",
		"5a-94-ef-e4-0c-dd",
		"14:cc:20:ff:fe:11:22:33",
		"52:54:00:12:34:56",
		"00:05:69:12:34:56",
		"00:0c:29:12:34:56",
		"00:50:56:12:34:56",
		"08:00:27:12:34:56",
		"00:15:5d:12:34:56",
		"00:16:3e:12:34:56",
		"00:1c:42:12:34:56",
	} {
		if _, err := ParseMAC(bad); err == nil {
			t.Fatalf("ParseMAC accepted invalid MAC %q", bad)
		}
	}
}
