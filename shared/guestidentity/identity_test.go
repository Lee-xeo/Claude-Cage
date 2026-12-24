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
		if identity.SMBIOS == nil {
			t.Fatal("missing SMBIOS profile")
		}
		if err := identity.SMBIOS.Validate(); err != nil {
			t.Fatalf("invalid SMBIOS profile: %v", err)
		}
		if identity.SystemSerial == "" || identity.BoardSerial == "" || identity.ChassisSerial == "" {
			t.Fatal("missing hardware serials")
		}
		data, err := json.Marshal(identity)
		if err != nil {
			t.Fatal(err)
		}
		if len(data) > 1024 {
			t.Fatalf("marshaled identity exceeds container label limit: %d bytes", len(data))
		}
		var restored Identity
		if err := json.Unmarshal(data, &restored); err != nil {
			t.Fatal("identity did not round trip")
		}
		if restored.Hostname != identity.Hostname || restored.UUID != identity.UUID ||
			restored.SystemSerial != identity.SystemSerial || restored.BoardSerial != identity.BoardSerial ||
			restored.ChassisSerial != identity.ChassisSerial || restored.SMBIOS == nil ||
			*restored.SMBIOS != *identity.SMBIOS {
			t.Fatal("identity did not round trip")
		}
	}
}

func TestRandomnessFailureAndMACCollision(t *testing.T) {
	// Check every truncation of a deterministic valid generation, including
	// failures after the hostname has already consumed its random bytes.
	random := bytes.NewReader(make([]byte, 512))
	identity, err := generate(random)
	consumed := 512 - random.Len()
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

func TestLegacyIdentityWithoutSMBIOSValidates(t *testing.T) {
	legacy := &Identity{
		Hostname:          "DESKTOP-ABC1234",
		UUID:              "12345678-1234-4123-8123-123456789abc",
		MACAddress:        "02:11:22:33:44:55",
		GatewayMACAddress: "02:11:22:33:44:56",
		SystemSerial:      "A1B2C3D4E5F6",
		BoardSerial:       "G7H8J9K0L1M2",
		ChassisSerial:     "N3P4Q5R6S7T8",
	}
	if err := legacy.Validate(); err != nil {
		t.Fatalf("legacy identity rejected: %v", err)
	}
}

func TestVendorSerialFormats(t *testing.T) {
	for _, vendor := range []string{"Dell", "Lenovo", "HP", "ASUS"} {
		profile, sys, board, chassis, err := generateSMBIOS(bytes.NewReader(make([]byte, 256)), vendor)
		if err != nil {
			t.Fatalf("%s: %v", vendor, err)
		}
		if err := profile.Validate(); err != nil {
			t.Fatalf("%s profile invalid: %v", vendor, err)
		}
		if sys != chassis {
			t.Fatalf("%s system/chassis serial mismatch: %q vs %q", vendor, sys, chassis)
		}
		switch vendor {
		case "Dell":
			if len(sys) != 7 || strings.ContainsAny(sys, "AEIOU") || !strings.HasPrefix(board, "/"+sys+"/CNFCW00") || !strings.HasSuffix(board, "/") {
				t.Fatalf("unexpected Dell serials: sys=%q board=%q", sys, board)
			}
		case "Lenovo":
			if len(sys) != 8 || (!strings.HasPrefix(sys, "MJ") && !strings.HasPrefix(sys, "PC")) || !strings.HasPrefix(board, "L1HF") {
				t.Fatalf("unexpected Lenovo serials: sys=%q board=%q", sys, board)
			}
		case "HP":
			if len(sys) != 10 || (!strings.HasPrefix(sys, "MXL") && !strings.HasPrefix(sys, "2UA")) || !strings.HasPrefix(board, "P") || len(board) != 14 {
				t.Fatalf("unexpected HP serials: sys=%q board=%q", sys, board)
			}
		case "ASUS":
			if len(sys) != 15 || !strings.Contains(sys, "N0CX") || !strings.HasPrefix(board, "2305") || len(board) != 15 {
				t.Fatalf("unexpected ASUS serials: sys=%q board=%q", sys, board)
			}
		}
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
		func(i *Identity) {
			p := *i.SMBIOS
			p.Vendor = "Dell, Inc."
			i.SMBIOS = &p
		},
		func(i *Identity) {
			p := *i.SMBIOS
			p.Product = "OptiPlex=7010"
			i.SMBIOS = &p
		},
		func(i *Identity) {
			p := *i.SMBIOS
			p.BIOSDate = "2024-03-12"
			i.SMBIOS = &p
		},
		func(i *Identity) {
			p := *i.SMBIOS
			p.ChassisType = 99
			i.SMBIOS = &p
		},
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
}
