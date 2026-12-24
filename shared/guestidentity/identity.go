// SPDX-License-Identifier: Apache-2.0

// Package guestidentity creates public, per-environment machine identifiers.
// These identifiers are not credentials and must never be used for authentication.
package guestidentity

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strings"
)

type Identity struct {
	Hostname          string         `json:"hostname" yaml:"hostname"`
	UUID              string         `json:"uuid" yaml:"uuid"`
	MACAddress        string         `json:"macAddress" yaml:"macAddress"`
	GatewayMACAddress string         `json:"gatewayMacAddress" yaml:"gatewayMacAddress"`
	SystemSerial      string         `json:"systemSerial,omitempty" yaml:"systemSerial,omitempty"`
	BoardSerial       string         `json:"boardSerial,omitempty" yaml:"boardSerial,omitempty"`
	ChassisSerial     string         `json:"chassisSerial,omitempty" yaml:"chassisSerial,omitempty"`
	SMBIOS            *SMBIOSProfile `json:"smbios,omitempty" yaml:"smbios,omitempty"`
}

// New uses independent random bytes for the hostname, UUID, MACs and hardware serials.
// Persist its result at creation; reconnecting must reuse the saved identity.
func New() (*Identity, error) { return generate(rand.Reader) }

func generate(random io.Reader) (*Identity, error) {
	hostname, vendor, err := generateHostnameWithVendor(random)
	if err != nil {
		return nil, fmt.Errorf("generate guest hostname: %w", err)
	}
	var b [28]byte
	if _, err := io.ReadFull(random, b[:]); err != nil {
		return nil, err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	mac := func(raw []byte) string {
		raw[0] = raw[0]&0xfc | 0x02 // locally administered, unicast
		return net.HardwareAddr(raw).String()
	}
	guest, gateway := mac(b[16:22]), mac(b[22:28])
	if guest == gateway {
		b[27] ^= 1
		gateway = mac(b[22:28])
	}
	smbios, systemSerial, boardSerial, chassisSerial, err := generateSMBIOS(random, vendor)
	if err != nil {
		return nil, err
	}
	return &Identity{
		Hostname:   hostname,
		UUID:       fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:16]),
		MACAddress: guest, GatewayMACAddress: gateway,
		SystemSerial: systemSerial, BoardSerial: boardSerial, ChassisSerial: chassisSerial,
		SMBIOS: smbios,
	}, nil
}

var hostnamePattern = regexp.MustCompile(`^[A-Za-z](?:[A-Za-z0-9-]{0,13}[A-Za-z0-9])?$`)
var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var serialPattern = regexp.MustCompile(`^[A-Z0-9/][A-Z0-9/-]{5,30}[A-Z0-9/]$`)

func (i *Identity) Validate() error {
	if i == nil || !hostnamePattern.MatchString(i.Hostname) || !uuidPattern.MatchString(i.UUID) {
		return errors.New("invalid guest hostname or UUID")
	}
	for _, text := range []string{i.MACAddress, i.GatewayMACAddress} {
		mac, err := net.ParseMAC(text)
		if err != nil || len(mac) != 6 || mac.String() != text || mac[0]&3 != 2 {
			return errors.New("guest MAC must be a canonical locally administered unicast address")
		}
	}
	if i.MACAddress == i.GatewayMACAddress {
		return errors.New("guest and gateway MAC must differ")
	}
	for _, serial := range []string{i.SystemSerial, i.BoardSerial, i.ChassisSerial} {
		if serial != "" && !serialPattern.MatchString(serial) {
			return errors.New("invalid guest hardware serial")
		}
	}
	if i.SMBIOS != nil {
		if err := i.SMBIOS.Validate(); err != nil {
			return err
		}
	}
	return nil
}

// MachineID is the systemd/D-Bus representation of the environment UUID.
func (i *Identity) MachineID() string { return strings.ReplaceAll(i.UUID, "-", "") }
