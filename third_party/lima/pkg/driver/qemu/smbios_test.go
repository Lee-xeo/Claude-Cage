// SPDX-License-Identifier: Apache-2.0
package qemu

import (
	"slices"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/shared/guestidentity"
)

func TestGuestIdentityArgs(t *testing.T) {
	if got := guestIdentityArgs(nil); got != nil {
		t.Fatalf("nil identity produced %v", got)
	}
	legacy := &guestidentity.Identity{UUID: "12345678-1234-4123-8123-123456789abc"}
	wantLegacy := []string{"-uuid", legacy.UUID}
	if got := guestIdentityArgs(legacy); !slices.Equal(got, wantLegacy) {
		t.Fatalf("legacy identity args = %v, want %v", got, wantLegacy)
	}
	full := &guestidentity.Identity{
		UUID:          "12345678-1234-4123-8123-123456789abc",
		SystemSerial:  "A1B2C3D4E5F6",
		BoardSerial:   "G7H8J9K0L1M2",
		ChassisSerial: "N3P4Q5R6S7T8",
	}
	wantFull := []string{
		"-uuid", full.UUID,
		"-smbios", "type=1,uuid=" + full.UUID + ",serial=" + full.SystemSerial,
		"-smbios", "type=2,serial=" + full.BoardSerial,
		"-smbios", "type=3,serial=" + full.ChassisSerial,
	}
	if got := guestIdentityArgs(full); !slices.Equal(got, wantFull) {
		t.Fatalf("full identity args = %v, want %v", got, wantFull)
	}
}

func TestHardenCPUArg(t *testing.T) {
	id := &guestidentity.Identity{CPUVersion: "Intel(R) Core(TM) Ultra 7 155H"}
	if got := hardenCPUArg("host", "kvm", "x86_64", id); got != "host,-hypervisor,kvm=off" {
		t.Fatalf("kvm host = %q", got)
	}
	if got := hardenCPUArg("host", "hvf", "x86_64", id); got != "host,-hypervisor" {
		t.Fatalf("hvf host = %q", got)
	}
	if got := hardenCPUArg("max", "tcg", "x86_64", id); got != "max,-hypervisor,model-id=Intel(R) Core(TM) Ultra 7 155H" {
		t.Fatalf("tcg max = %q", got)
	}
	if got := hardenCPUArg("qemu64", "whpx", "x86_64", id); got != "qemu64,model-id=Intel(R) Core(TM) Ultra 7 155H" {
		t.Fatalf("whpx qemu64 = %q", got)
	}
	if got := hardenCPUArg("max", "hvf", "aarch64", id); got != "max" {
		t.Fatalf("aarch64 max changed: %q", got)
	}
}

func TestACPIOEMAndBootDiskArgs(t *testing.T) {
	id := &guestidentity.Identity{
		ACPIOEMID:      "DELL  ",
		ACPIOEMTableID: "DELLSYS ",
		DiskModel:      "Samsung SSD 980 PRO 1TB",
		DiskSerial:     "ABCD1234EFGH5678",
	}
	args := []string{"-machine", "q35,accel=kvm,vmport=off"}
	help := "x-oem-id=<str> - ACPI OEM ID\nx-oem-table-id=<str> - ACPI OEM Table ID\n"
	got := applyACPIOEMToMachineArgs(args, help, id)
	if got[1] != "q35,accel=kvm,vmport=off,x-oem-id=DELL,x-oem-table-id=DELLSYS" {
		t.Fatalf("acpi oem machine arg = %q", got[1])
	}
	if unchanged := applyACPIOEMToMachineArgs(args, "other-prop=<str>", id); unchanged[1] != args[1] {
		t.Fatalf("modified unsupported machine args: %v", unchanged)
	}

	nvmeArgs := bootDiskArgs("/tmp/disk", "virtio-blk-pci", "Linux", "x86_64", `name "nvme", bus PCI`, "model=<str>", id)
	if len(nvmeArgs) != 4 || nvmeArgs[3] != "nvme,drive=boot-disk,bootindex=1,serial=ABCD1234EFGH5678,model=Samsung SSD 980 PRO 1TB" {
		t.Fatalf("unexpected nvme args: %v", nvmeArgs)
	}
	fallback := bootDiskArgs("/tmp/disk", "virtio-blk-pci", "Linux", "x86_64", `name "virtio-blk-pci"`, "", id)
	if len(fallback) != 4 || fallback[3] != "virtio-blk-pci,drive=boot-disk,bootindex=1,serial=ABCD1234EFGH5678" {
		t.Fatalf("unexpected fallback args: %v", fallback)
	}
}
