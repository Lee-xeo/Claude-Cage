// SPDX-FileCopyrightText: Copyright The Lima Authors
// SPDX-License-Identifier: Apache-2.0

package usernet

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/shared/guestidentity"
)

func TestStartGVisorNetstackGatewayMACValidation(t *testing.T) {
	for _, guestOS := range []string{"linux", "darwin", "windows"} {
		t.Run("accepts_"+guestOS+"_identity", func(t *testing.T) {
			id, err := guestidentity.NewForOS(guestOS)
			if err != nil {
				t.Fatal(err)
			}
			dir, err := os.MkdirTemp("", "usernet-mac-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(dir) })

			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)

			err = StartGVisorNetstack(ctx, &GVisorNetstackOpts{
				GatewayMACAddress: id.GatewayMACAddress,
				MTU:               1500,
				Endpoint:          filepath.Join(dir, "ep.sock"),
				Async:             true,
				Subnet:            "192.168.5.0/24",
				DefaultLeases: map[string]string{
					"192.168.5.15": id.MACAddress,
				},
			})
			if err != nil {
				t.Fatalf("StartGVisorNetstack rejected valid %s gateway MAC %q: %v", guestOS, id.GatewayMACAddress, err)
			}
		})
	}

	for _, tc := range []struct {
		name string
		mac  string
	}{
		{"malformed", "not-a-mac"},
		{"multicast", "01:00:5e:00:00:01"},
		{"broadcast", "ff:ff:ff:ff:ff:ff"},
		{"all_zero", "00:00:00:00:00:00"},
		{"non_canonical_uppercase_physical", "14:CC:20:11:22:33"},
		{"non_canonical_uppercase_local", "5a:94:EF:e4:0c:dd"},
		{"non_canonical_dash_local", "5a-94-ef-e4-0c-dd"},
		{"eui64", "14:cc:20:ff:fe:11:22:33"},
		{"hypervisor_qemu", "52:54:00:12:34:56"},
		{"hypervisor_vmware_1", "00:05:69:12:34:56"},
		{"hypervisor_vmware_2", "00:0c:29:12:34:56"},
		{"hypervisor_vmware_3", "00:50:56:12:34:56"},
		{"hypervisor_vbox", "08:00:27:12:34:56"},
		{"hypervisor_hyperv", "00:15:5d:12:34:56"},
		{"hypervisor_xen", "00:16:3e:12:34:56"},
		{"hypervisor_parallels", "00:1c:42:12:34:56"},
	} {
		t.Run("rejects_"+tc.name, func(t *testing.T) {
			dir, err := os.MkdirTemp("", "usernet-mac-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(dir) })

			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)

			err = StartGVisorNetstack(ctx, &GVisorNetstackOpts{
				GatewayMACAddress: tc.mac,
				MTU:               1500,
				Endpoint:          filepath.Join(dir, "ep.sock"),
				Async:             true,
				Subnet:            "192.168.5.0/24",
			})
			if err == nil || !strings.Contains(err.Error(), "invalid gateway MAC address") {
				t.Fatalf("StartGVisorNetstack(%q) err = %v, want invalid gateway MAC address", tc.mac, err)
			}
		})
	}
}
