// SPDX-License-Identifier: Apache-2.0

package qemu

import (
	"bytes"
	"encoding/binary"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/shared/guestidentity"
)

func TestBuildPowerSSDTValidHeaderAndChecksum(t *testing.T) {
	id, err := guestidentity.NewForOS("linux")
	if err != nil {
		t.Fatal(err)
	}
	table, err := buildPowerSSDT(id)
	if err != nil {
		t.Fatal(err)
	}
	if len(table) <= 36 {
		t.Fatalf("SSDT too short: %d", len(table))
	}
	if string(table[0:4]) != "SSDT" {
		t.Fatalf("bad signature: %q", string(table[0:4]))
	}
	if int(binary.LittleEndian.Uint32(table[4:8])) != len(table) {
		t.Fatalf("header length mismatch")
	}
	var sum byte
	for _, b := range table {
		sum += b
	}
	if sum != 0 {
		t.Fatalf("invalid ACPI checksum sum=%d", sum)
	}
	for _, needle := range [][]byte{
		[]byte("ACPI0003"),
		{0x41, 0xD0, 0x0C, 0x0A}, // PNP0C0A
		{0x41, 0xD0, 0x0C, 0x0D}, // PNP0C0D
		[]byte("_BIF"),
		[]byte("_BST"),
		[]byte("_PSR"),
		[]byte("_LID"),
	} {
		if !bytes.Contains(table, needle) {
			t.Fatalf("SSDT missing %x", needle)
		}
	}
	for _, bad := range [][]byte{[]byte("QEMU"), []byte("BOCHS"), []byte("LIMA")} {
		if bytes.Contains(bytes.ToUpper(table), bad) {
			t.Fatalf("SSDT contains VM marker %s", bad)
		}
	}
}
