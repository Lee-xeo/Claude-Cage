// SPDX-License-Identifier: Apache-2.0

package qemu

import (
	"encoding/binary"
	"os"
	"path/filepath"

	"github.com/Lee-xeo/Claude-Cage/shared/guestidentity"
)

// Pure-Go ACPI 2.0 AML SSDT generator for battery/AC/lid simulation.
// Produces a valid SSDT with real OEM ID and defines:
//   \_SB.ADP1 (ACPI0003) - AC adapter (_PSR=0 when on battery)
//   \_SB.BAT0 (PNP0C0A)  - Li-Ion battery (_BIF, _BST Discharging)
//   \_SB.LID0 (PNP0C0D)  - Laptop lid (_LID=1 open)
// Zero external iasl dependency.

func amlPkgLength(bodyLen int) []byte {
	// Include the length bytes themselves in PkgLength.
	if bodyLen+1 < 64 {
		return []byte{byte(bodyLen + 1)}
	}
	total := bodyLen + 2
	b0 := byte(0x40 | (total & 0x0F))
	b1 := byte(total >> 4)
	if total >= 4096 {
		total = bodyLen + 3
		return []byte{byte(0x80 | (total & 0x0F)), byte((total >> 4) & 0xFF), byte((total >> 12) & 0xFF)}
	}
	return []byte{b0, b1}
}

func amlWrap(prefix []byte, body []byte) []byte {
	pkg := amlPkgLength(len(body))
	out := make([]byte, 0, len(prefix)+len(pkg)+len(body))
	out = append(out, prefix...)
	out = append(out, pkg...)
	out = append(out, body...)
	return out
}

func amlString(s string) []byte {
	out := make([]byte, 0, len(s)+2)
	out = append(out, 0x0D) // StringPrefix
	out = append(out, []byte(s)...)
	out = append(out, 0x00)
	return out
}

func amlDWord(v uint32) []byte {
	out := make([]byte, 5)
	out[0] = 0x0C // DWordPrefix
	binary.LittleEndian.PutUint32(out[1:], v)
	return out
}

func amlNameString(name4 string) []byte {
	b := []byte{'_', '_', '_', '_'}
	copy(b, name4)
	return b
}

func amlNameObj(name4 string, value []byte) []byte {
	out := make([]byte, 0, 5+len(value))
	out = append(out, 0x08) // NameOp
	out = append(out, amlNameString(name4)...)
	out = append(out, value...)
	return out
}

func amlMethod(name4 string, args byte, retValue []byte) []byte {
	var body []byte
	body = append(body, amlNameString(name4)...)
	body = append(body, args)
	body = append(body, 0xA4) // ReturnOp
	body = append(body, retValue...)
	return amlWrap([]byte{0x14}, body)
}

func amlPackage(elements ...[]byte) []byte {
	var body []byte
	body = append(body, byte(len(elements)))
	for _, el := range elements {
		body = append(body, el...)
	}
	return amlWrap([]byte{0x12}, body)
}

func amlDevice(name4 string, children ...[]byte) []byte {
	var body []byte
	body = append(body, amlNameString(name4)...)
	for _, ch := range children {
		body = append(body, ch...)
	}
	return amlWrap([]byte{0x5B, 0x82}, body)
}

func padFixed(s string, n int) []byte {
	out := make([]byte, n)
	for i := range out {
		out[i] = ' '
	}
	copy(out, s)
	return out
}

func uuidHashByte(uuid string, idx int) uint32 {
	var h uint32 = 2166136261 ^ uint32(idx)
	for i := 0; i < len(uuid); i++ {
		h ^= uint32(uuid[i])
		h *= 16777619
	}
	return h
}

func buildPowerSSDT(identity *guestidentity.Identity) ([]byte, error) {
	oemID := "LENOVO"
	oemTableID := "TP-N3Q  "
	battery := true
	designMWh := uint32(58000)
	designMV := uint32(15400)
	healthPct := uint32(95)
	chargePct := uint32(74)
	dischargeRateMW := uint32(8400)
	aslRev := uint32(0x20230628)
	batMfr := "Celxpert"
	batModel := "5B10W51829"
	batSerial := "A1B2C3D4E5"

	if identity != nil {
		if identity.ACPIOEMID != "" {
			oemID = identity.ACPIOEMID
		}
		if identity.ACPIOEMTableID != "" {
			oemTableID = identity.ACPIOEMTableID
		}
		if identity.PowerProfile == "ac" {
			battery = false
		}
		if identity.BatteryDesignMWh > 0 {
			designMWh = uint32(identity.BatteryDesignMWh)
		}
		if identity.BatteryDesignMV > 0 {
			designMV = uint32(identity.BatteryDesignMV)
		} else if identity.UUID != "" {
			voltages := []uint32{11400, 11520, 11550, 15200, 15400, 15440}
			designMV = voltages[int(uuidHashByte(identity.UUID, 1))%len(voltages)]
		}
		if identity.BatteryHealthPct >= 50 && identity.BatteryHealthPct <= 100 {
			healthPct = uint32(identity.BatteryHealthPct)
		} else if identity.UUID != "" {
			healthPct = 88 + (uuidHashByte(identity.UUID, 2) % 12)
		}
		if identity.BatteryChargePct > 0 && identity.BatteryChargePct <= 100 {
			chargePct = uint32(identity.BatteryChargePct)
		}
		if identity.BatteryRateMW > 0 {
			dischargeRateMW = uint32(identity.BatteryRateMW)
		} else if identity.UUID != "" {
			dischargeRateMW = 4200 + (uuidHashByte(identity.UUID, 3) % 10401)
		}
		if identity.ACPIASLRev != 0 {
			aslRev = identity.ACPIASLRev
		} else if identity.UUID != "" {
			revs := []uint32{0x20200717, 0x20210930, 0x20220331, 0x20230628, 0x20240321}
			aslRev = revs[int(uuidHashByte(identity.UUID, 4))%len(revs)]
		}
		if identity.BatteryManufacturer != "" {
			batMfr = identity.BatteryManufacturer
		}
		if identity.BatteryModel != "" {
			batModel = identity.BatteryModel
		}
		if identity.BatterySerial != "" {
			batSerial = identity.BatterySerial
		}
	}

	lastFull := designMWh * healthPct / 100
	remaining := lastFull * chargePct / 100
	psrVal := byte(0x00) // Zero = AC offline (on battery)
	bstState := uint32(0x01)
	bstRate := dischargeRateMW
	presentMV := designMV - ((100 - chargePct) * designMV / 1200) - 120
	if !battery {
		psrVal = 0x01
		bstState = 0x00
		bstRate = 0
		presentMV = designMV + 180
	}

	adp1 := amlDevice("ADP1",
		amlNameObj("_HID", amlString("ACPI0003")),
		amlNameObj("_STA", []byte{0x0A, 0x0F}),
		amlMethod("_PSR", 0x00, []byte{psrVal}),
	)

	// PNP0C0A EisaId = 0x0A0CD041 (little-endian DWord)
	bat0 := amlDevice("BAT0",
		amlNameObj("_HID", amlDWord(0x0A0CD041)),
		amlNameObj("_UID", []byte{0x01}),
		amlNameObj("_STA", []byte{0x0A, 0x1F}),
		amlMethod("_BIF", 0x00, amlPackage(
			[]byte{0x00},                // Power Unit: mWh
			amlDWord(designMWh),         // Design Capacity
			amlDWord(lastFull),          // Last Full Charge Capacity
			[]byte{0x01},                // Battery Technology: Secondary
			amlDWord(designMV),          // Design Voltage (mV)
			amlDWord(designMWh/10),      // Warning Capacity
			amlDWord(designMWh/25),      // Low Capacity
			[]byte{0x01},                // Granularity 1
			[]byte{0x01},                // Granularity 2
			amlString(batModel),         // Model Number
			amlString(batSerial),        // Serial Number
			amlString("LION"),           // Battery Type
			amlString(batMfr),           // OEM Information
		)),
		amlMethod("_BST", 0x00, amlPackage(
			amlDWord(bstState),  // State: 1=Discharging
			amlDWord(bstRate),   // Present Rate (mW)
			amlDWord(remaining), // Remaining Capacity (mWh)
			amlDWord(presentMV), // Present Voltage (mV)
		)),
	)

	// PNP0C0D EisaId = 0x0D0CD041 (little-endian DWord)
	lid0 := amlDevice("LID0",
		amlNameObj("_HID", amlDWord(0x0D0CD041)),
		amlNameObj("_STA", []byte{0x0A, 0x0F}),
		amlMethod("_LID", 0x00, []byte{0x01}), // Open
	)

	var scopeBody []byte
	scopeBody = append(scopeBody, '\\')
	scopeBody = append(scopeBody, amlNameString("_SB_")...)
	scopeBody = append(scopeBody, adp1...)
	scopeBody = append(scopeBody, bat0...)
	scopeBody = append(scopeBody, lid0...)
	scope := amlWrap([]byte{0x10}, scopeBody)

	tableLen := 36 + len(scope)
	table := make([]byte, tableLen)
	copy(table[0:4], "SSDT")
	binary.LittleEndian.PutUint32(table[4:8], uint32(tableLen))
	table[8] = 2 // Revision 2
	// table[9] = Checksum (computed below)
	copy(table[10:16], padFixed(oemID, 6))
	copy(table[16:24], padFixed(oemTableID, 8))
	binary.LittleEndian.PutUint32(table[24:28], 1)
	copy(table[28:32], "INTL")
	binary.LittleEndian.PutUint32(table[32:36], aslRev)
	copy(table[36:], scope)

	var sum byte
	for _, b := range table {
		sum += b
	}
	table[9] = byte(0 - int(sum))
	return table, nil
}

func writePowerSSDT(instanceDir string, identity *guestidentity.Identity) (string, error) {
	data, err := buildPowerSSDT(identity)
	if err != nil {
		return "", err
	}
	target := filepath.Join(instanceDir, "cage-acpi-power.aml")
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return target, nil
}
