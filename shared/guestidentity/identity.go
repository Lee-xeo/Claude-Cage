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
	Hostname            string `json:"hostname" yaml:"hostname"`
	UUID                string `json:"uuid" yaml:"uuid"`
	MACAddress          string `json:"macAddress" yaml:"macAddress"`
	GatewayMACAddress   string `json:"gatewayMacAddress" yaml:"gatewayMacAddress"`
	SystemSerial        string `json:"systemSerial,omitempty" yaml:"systemSerial,omitempty"`
	BoardSerial         string `json:"boardSerial,omitempty" yaml:"boardSerial,omitempty"`
	ChassisSerial       string `json:"chassisSerial,omitempty" yaml:"chassisSerial,omitempty"`
	HardwareVendor      string `json:"hardwareVendor,omitempty" yaml:"hardwareVendor,omitempty"`
	HardwareProduct     string `json:"hardwareProduct,omitempty" yaml:"hardwareProduct,omitempty"`
	HardwareFamily      string `json:"hardwareFamily,omitempty" yaml:"hardwareFamily,omitempty"`
	HardwareSKU         string `json:"hardwareSku,omitempty" yaml:"hardwareSku,omitempty"`
	HardwareVersion     string `json:"hardwareVersion,omitempty" yaml:"hardwareVersion,omitempty"`
	BoardVendor         string `json:"boardVendor,omitempty" yaml:"boardVendor,omitempty"`
	BoardProduct        string `json:"boardProduct,omitempty" yaml:"boardProduct,omitempty"`
	BoardVersion        string `json:"boardVersion,omitempty" yaml:"boardVersion,omitempty"`
	BIOSVendor          string `json:"biosVendor,omitempty" yaml:"biosVendor,omitempty"`
	BIOSVersion         string `json:"biosVersion,omitempty" yaml:"biosVersion,omitempty"`
	BIOSDate            string `json:"biosDate,omitempty" yaml:"biosDate,omitempty"`
	ChassisVendor       string `json:"chassisVendor,omitempty" yaml:"chassisVendor,omitempty"`
	ChassisAssetTag     string `json:"chassisAssetTag,omitempty" yaml:"chassisAssetTag,omitempty"`
	CPUManufacturer     string `json:"cpuManufacturer,omitempty" yaml:"cpuManufacturer,omitempty"`
	CPUVersion          string `json:"cpuVersion,omitempty" yaml:"cpuVersion,omitempty"`
	MemoryManufacturer  string `json:"memoryManufacturer,omitempty" yaml:"memoryManufacturer,omitempty"`
	MemoryPartNumber    string `json:"memoryPartNumber,omitempty" yaml:"memoryPartNumber,omitempty"`
	MemorySerial        string `json:"memorySerial,omitempty" yaml:"memorySerial,omitempty"`
	MemorySpeed         int    `json:"memorySpeed,omitempty" yaml:"memorySpeed,omitempty"`
	MemoryLocator       string `json:"memoryLocator,omitempty" yaml:"memoryLocator,omitempty"`
	MemoryBank          string `json:"memoryBank,omitempty" yaml:"memoryBank,omitempty"`
	CPUSocket           string `json:"cpuSocket,omitempty" yaml:"cpuSocket,omitempty"`
	DiskModel           string `json:"diskModel,omitempty" yaml:"diskModel,omitempty"`
	DiskSerial          string `json:"diskSerial,omitempty" yaml:"diskSerial,omitempty"`
	ACPIOEMID           string `json:"acpiOemId,omitempty" yaml:"acpiOemId,omitempty"`
	ACPIOEMTableID      string `json:"acpiOemTableId,omitempty" yaml:"acpiOemTableId,omitempty"`
	ACPIASLRev          uint32 `json:"acpiAslRev,omitempty" yaml:"acpiAslRev,omitempty"`
	PowerProfile        string `json:"powerProfile,omitempty" yaml:"powerProfile,omitempty"`
	BatteryManufacturer string `json:"batteryManufacturer,omitempty" yaml:"batteryManufacturer,omitempty"`
	BatteryModel        string `json:"batteryModel,omitempty" yaml:"batteryModel,omitempty"`
	BatterySerial       string `json:"batterySerial,omitempty" yaml:"batterySerial,omitempty"`
	BatteryDesignMWh    int    `json:"batteryDesignMWh,omitempty" yaml:"batteryDesignMWh,omitempty"`
	BatteryDesignMV     int    `json:"batteryDesignMV,omitempty" yaml:"batteryDesignMV,omitempty"`
	BatteryHealthPct    int    `json:"batteryHealthPct,omitempty" yaml:"batteryHealthPct,omitempty"`
	BatteryChargePct    int    `json:"batteryChargePct,omitempty" yaml:"batteryChargePct,omitempty"`
	BatteryRateMW       int    `json:"batteryRateMW,omitempty" yaml:"batteryRateMW,omitempty"`
}

// New uses independent random bytes for the hostname, UUID, MACs and hardware serials.
// Persist its result at creation; reconnecting must reuse the saved identity.
func New() (*Identity, error) { return generate(rand.Reader) }

// NewForOS generates a hardware-coherent identity tailored for guestOS.
// For "linux", hostnames are lowercase Linux-style OEM names (never DESKTOP-/LAPTOP-)
// and firmware/ACPI/battery/NIC fields describe a real physical laptop.
func NewForOS(guestOS string) (*Identity, error) {
	id, err := generate(rand.Reader)
	if err != nil {
		return nil, err
	}
	if strings.EqualFold(guestOS, "linux") || guestOS == "" {
		catalog, err := loadHardwareCatalog()
		if err != nil {
			return nil, err
		}
		idx, err := randomIndex(rand.Reader, len(catalog.computers))
		if err != nil {
			return nil, err
		}
		profile := catalog.computers[idx]
		hostname, err := generateLinuxHostname(rand.Reader, profile)
		if err != nil {
			return nil, err
		}
		id.Hostname = hostname
		guestMAC, err := generatePhysicalMAC(rand.Reader, physicalNICOUIs)
		if err != nil {
			return nil, err
		}
		gatewayMAC, err := generatePhysicalMAC(rand.Reader, routerOUIs)
		if err != nil {
			return nil, err
		}
		for gatewayMAC == guestMAC {
			gatewayMAC, err = generatePhysicalMAC(rand.Reader, routerOUIs)
			if err != nil {
				return nil, err
			}
		}
		id.MACAddress = guestMAC
		id.GatewayMACAddress = gatewayMAC
		if err := populateHardwareProfile(rand.Reader, id, profile); err != nil {
			return nil, err
		}
	}
	return id, nil
}

func generate(random io.Reader) (*Identity, error) {
	hostname, err := generateHostname(random)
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
	systemSerial, err := randomHostnameSuffix(random, 12)
	if err != nil {
		return nil, err
	}
	boardSerial, err := randomHostnameSuffix(random, 12)
	if err != nil {
		return nil, err
	}
	chassisSerial, err := randomHostnameSuffix(random, 12)
	if err != nil {
		return nil, err
	}
	return &Identity{
		Hostname:   hostname,
		UUID:       fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:16]),
		MACAddress: guest, GatewayMACAddress: gateway,
		SystemSerial: systemSerial, BoardSerial: boardSerial, ChassisSerial: chassisSerial,
	}, nil
}

var hostnamePattern = regexp.MustCompile(`^[A-Za-z](?:[A-Za-z0-9-]{0,13}[A-Za-z0-9])?$`)
var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var serialPattern = regexp.MustCompile(`^[A-Z0-9]{8,24}$`)

var forbiddenHypervisorOUIs = [][3]byte{
	{0x52, 0x54, 0x00}, // QEMU/KVM
	{0x00, 0x05, 0x69}, // VMware
	{0x00, 0x0c, 0x29}, // VMware
	{0x00, 0x50, 0x56}, // VMware
	{0x08, 0x00, 0x27}, // VirtualBox
	{0x00, 0x15, 0x5d}, // Hyper-V
	{0x00, 0x16, 0x3e}, // Xen
	{0x00, 0x1c, 0x42}, // Parallels
}

func isForbiddenMAC(mac net.HardwareAddr) bool {
	if mac[0]&1 != 0 {
		return true // multicast/broadcast
	}
	allZero := true
	allFF := true
	for _, b := range mac {
		if b != 0x00 {
			allZero = false
		}
		if b != 0xff {
			allFF = false
		}
	}
	if allZero || allFF {
		return true
	}
	for _, oui := range forbiddenHypervisorOUIs {
		if mac[0] == oui[0] && mac[1] == oui[1] && mac[2] == oui[2] {
			return true
		}
	}
	return false
}

// ParseMAC validates text as a canonical lowercase 48-bit unicast
// non-hypervisor MAC address. It accepts both globally unique physical OUIs
// (as produced by NewForOS("linux")) and locally administered unicast
// addresses (as produced by New).
func ParseMAC(text string) (net.HardwareAddr, error) {
	mac, err := net.ParseMAC(text)
	if err != nil || len(mac) != 6 || mac.String() != text || isForbiddenMAC(mac) {
		return nil, errors.New("MAC must be a canonical unicast non-hypervisor address")
	}
	return mac, nil
}

func (i *Identity) Validate() error {
	if i == nil || !hostnamePattern.MatchString(i.Hostname) || !uuidPattern.MatchString(i.UUID) {
		return errors.New("invalid guest hostname or UUID")
	}
	if _, err := ParseMAC(i.MACAddress); err != nil {
		return errors.New("guest MAC must be a canonical unicast non-hypervisor address")
	}
	if _, err := ParseMAC(i.GatewayMACAddress); err != nil {
		return errors.New("gateway MAC must be a canonical unicast non-hypervisor address")
	}
	if i.MACAddress == i.GatewayMACAddress {
		return errors.New("guest and gateway MAC must differ")
	}
	for _, serial := range []string{i.SystemSerial, i.BoardSerial, i.ChassisSerial} {
		if serial != "" && !serialPattern.MatchString(serial) {
			return errors.New("invalid guest hardware serial")
		}
	}
	for _, field := range []string{
		i.HardwareVendor, i.HardwareProduct, i.HardwareFamily, i.HardwareSKU, i.HardwareVersion,
		i.BoardVendor, i.BoardProduct, i.BoardVersion,
		i.BIOSVendor, i.BIOSVersion, i.ChassisVendor, i.ChassisAssetTag,
		i.CPUManufacturer, i.CPUVersion, i.CPUSocket,
		i.MemoryManufacturer, i.MemoryPartNumber, i.MemorySerial, i.MemoryLocator, i.MemoryBank,
		i.DiskModel, i.DiskSerial, i.ACPIOEMID, i.ACPIOEMTableID,
		i.BatteryManufacturer, i.BatteryModel, i.BatterySerial,
	} {
		if field == "" {
			continue
		}
		if strings.ContainsRune(field, ',') || containsForbiddenVMWord(field) {
			return errors.New("invalid guest hardware identity field")
		}
	}
	if i.BIOSDate != "" && !biosDatePattern.MatchString(i.BIOSDate) {
		return errors.New("invalid guest BIOS date")
	}
	if i.PowerProfile != "" && i.PowerProfile != "battery" && i.PowerProfile != "ac" {
		return errors.New("invalid guest power profile")
	}
	if i.BatteryChargePct != 0 && (i.BatteryChargePct < 1 || i.BatteryChargePct > 100) {
		return errors.New("invalid guest battery charge percentage")
	}
	if i.BatteryHealthPct != 0 && (i.BatteryHealthPct < 50 || i.BatteryHealthPct > 100) {
		return errors.New("invalid guest battery health percentage")
	}
	if i.BatteryDesignMV != 0 && (i.BatteryDesignMV < 7000 || i.BatteryDesignMV > 25000) {
		return errors.New("invalid guest battery design voltage")
	}
	if i.BatteryRateMW != 0 && (i.BatteryRateMW < 1000 || i.BatteryRateMW > 65000) {
		return errors.New("invalid guest battery discharge rate")
	}
	return nil
}

// MachineID is the systemd/D-Bus representation of the environment UUID.
func (i *Identity) MachineID() string { return strings.ReplaceAll(i.UUID, "-", "") }
