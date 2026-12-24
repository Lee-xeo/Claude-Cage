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
	withProfile := &guestidentity.Identity{
		UUID:          "12345678-1234-4123-8123-123456789abc",
		SystemSerial:  "7B9K2M4",
		BoardSerial:   "/7B9K2M4/CNFCW00123ABCD/",
		ChassisSerial: "7B9K2M4",
		SMBIOS: &guestidentity.SMBIOSProfile{
			Vendor:       "Dell Inc.",
			Product:      "OptiPlex 7010",
			Family:       "OptiPlex",
			SKU:          "0B91",
			BoardVendor:  "Dell Inc.",
			BoardProduct: "0P7R8W",
			ChassisType:  3,
			BIOSVendor:   "Dell Inc.",
			BIOSVersion:  "1.14.0",
			BIOSDate:     "03/12/2024",
		},
	}
	wantProfile := []string{
		"-uuid", withProfile.UUID,
		"-smbios", "type=0,vendor=Dell Inc.,version=1.14.0,date=03/12/2024",
		"-smbios", "type=1,manufacturer=Dell Inc.,product=OptiPlex 7010,serial=7B9K2M4,sku=0B91,family=OptiPlex,uuid=" + withProfile.UUID,
		"-smbios", "type=2,manufacturer=Dell Inc.,product=0P7R8W,serial=/7B9K2M4/CNFCW00123ABCD/",
		"-smbios", "type=3,manufacturer=Dell Inc.,type=3,serial=7B9K2M4",
	}
	if got := guestIdentityArgs(withProfile); !slices.Equal(got, wantProfile) {
		t.Fatalf("profile identity args = %v, want %v", got, wantProfile)
	}
}
