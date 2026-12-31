// SPDX-License-Identifier: Apache-2.0

package guestidentity

import (
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"strings"
)

type oemTemplate struct {
	vendor            string
	families          []string
	biosVendor        string
	biosPrefixes      []string
	acpiOEMID         string
	acpiTableIDs      []string
	boardPrefixes     []string
	hwVersions        []string
	skuPrefixes       []string
	cpuModels         []string
	memMfrs           []string
	memParts          []string
	memSpeeds         []int
	memLocators       []string
	memBanks          []string
	batteryMfrs       []string
	batteryModels     []string
	batteryMinMWh     int
	batteryMaxMWh     int
	batteryVoltagesMV []int
}

// All strings below are strictly comma-free because Identity.Validate rejects commas
// (QEMU SMBIOS and CPU model-id options treat commas as field separators).
var oemTemplates = map[string]oemTemplate{
	"Dell": {
		vendor:            "Dell Inc.",
		families:          []string{"XPS", "Latitude", "Precision", "Inspiron"},
		biosVendor:        "Dell Inc.",
		biosPrefixes:      []string{"1.14.", "1.18.", "1.22.", "2.10."},
		acpiOEMID:         "DELL  ",
		acpiTableIDs:      []string{"DELLSYS ", "CBX3   ", "CL09   "},
		boardPrefixes:     []string{"0X8J", "0R2C", "0W5K", "0G9H"},
		hwVersions:        []string{"Not Specified", "A00", "A01", "1.0"},
		skuPrefixes:       []string{"0A", "0B", "0C", "0D"},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 7 155H", "Intel(R) Core(TM) Ultra 5 125H", "Intel(R) Core(TM) i7-1365U", "Intel(R) Core(TM) i5-1345U"},
		memMfrs:           []string{"SK Hynix", "Samsung", "Micron Technology"},
		memParts:          []string{"HMCG78AGBSA095N", "HMCG66AGBSA092N", "M425R2GA3BB0-CQK"},
		memSpeeds:         []int{4800, 5200, 5600, 6400},
		memLocators:       []string{"DIMM A", "DIMM B", "ChannelA-DIMM0"},
		memBanks:          []string{"BANK 0", "BANK 2", "P0 CHANNEL A"},
		batteryMfrs:       []string{"LGC", "SMP", "BYD"},
		batteryModels:     []string{"DELL 4K1VM23", "DELL 7FMXV31", "DELL R8D7N"},
		batteryMinMWh:     54000,
		batteryMaxMWh:     86000,
		batteryVoltagesMV: []int{11400, 11520, 15200, 15400},
	},
	"Lenovo": {
		vendor:            "LENOVO",
		families:          []string{"ThinkPad", "IdeaPad", "Yoga", "ThinkBook"},
		biosVendor:        "LENOVO",
		biosPrefixes:      []string{"N3QET", "N3MET", "R2CET", "N3XET"},
		acpiOEMID:         "LENOVO",
		acpiTableIDs:      []string{"TP-N3Q  ", "TP-N3M  ", "CB-01   "},
		boardPrefixes:     []string{"21KC", "21HM", "21LE", "LNVNB"},
		hwVersions:        []string{"ThinkPad", "SDK0T76465 WIN", "Not Specified", "Rev 1.0"},
		skuPrefixes:       []string{"LENOVO_MT_", "TP_"},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 5 125U", "Intel(R) Core(TM) Ultra 7 155U", "Intel(R) Core(TM) i7-1360P", "AMD Ryzen 7 PRO 7840U w/ Radeon 780M Graphics"},
		memMfrs:           []string{"Samsung", "SK Hynix", "Micron Technology"},
		memParts:          []string{"M425R2GA3BB0-CQK", "M425R1GB4BB0-CQK", "HMCG78AGBSA095N"},
		memSpeeds:         []int{4800, 5200, 5600, 6400},
		memLocators:       []string{"ChannelA-DIMM0", "Controller0-ChannelA", "DIMM 0"},
		memBanks:          []string{"BANK 0", "P0 CHANNEL A"},
		batteryMfrs:       []string{"Celxpert", "Sunwoda", "LGC"},
		batteryModels:     []string{"5B10W51829", "5B11M90012", "5B10W13954"},
		batteryMinMWh:     52500,
		batteryMaxMWh:     76000,
		batteryVoltagesMV: []int{11520, 11550, 15400, 15440},
	},
	"HP": {
		vendor:            "HP",
		families:          []string{"HP EliteBook", "HP ProBook", "HP ZBook", "HP Spectre"},
		biosVendor:        "HP",
		biosPrefixes:      []string{"V70 Ver. 01.", "U71 Ver. 01.", "W72 Ver. 01."},
		acpiOEMID:         "HPQOEM",
		acpiTableIDs:      []string{"SLIC-MPC", "8A2B    ", "8B4C    "},
		boardPrefixes:     []string{"8A2B", "8B4C", "89C6", "8C14"},
		hwVersions:        []string{"SBKPF", "Not Specified", "KBC Version 42.18.00"},
		skuPrefixes:       []string{"7Y", "8A", "9B"},
		cpuModels:         []string{"Intel(R) Core(TM) i7-1355U", "Intel(R) Core(TM) Ultra 7 165U", "AMD Ryzen 7 PRO 7840HS w/ Radeon 780M Graphics"},
		memMfrs:           []string{"Micron Technology", "SK Hynix", "Samsung"},
		memParts:          []string{"MTC8C1084S1SC56BD1", "MTC4C10163S1SC48BA1", "M425R1GB4BB0-CQK"},
		memSpeeds:         []int{4800, 5200, 5600},
		memLocators:       []string{"Bottom-Slot 1(left)", "DIMM0", "Top-Slot 1"},
		memBanks:          []string{"BANK 0", "P0 CHANNEL A"},
		batteryMfrs:       []string{"Hewlett-Packard", "SMP", "LGC"},
		batteryModels:     []string{"SS03051XL", "RO04056XL", "TA03056XL"},
		batteryMinMWh:     51300,
		batteryMaxMWh:     68000,
		batteryVoltagesMV: []int{11550, 15400, 15440},
	},
	"ASUS": {
		vendor:            "ASUSTeK COMPUTER INC.",
		families:          []string{"Zenbook", "Vivobook", "ROG Zephyrus", "ExpertBook"},
		biosVendor:        "American Megatrends Inc.",
		biosPrefixes:      []string{"UX3405MA.", "UX5406SA.", "GA403UV."},
		acpiOEMID:         "_ASUS_",
		acpiTableIDs:      []string{"Notebook", "A M I   "},
		boardPrefixes:     []string{"UX3405", "GA403", "B5404", "X1504"},
		hwVersions:        []string{"1.0", "Rev 1.0", "2.0"},
		skuPrefixes:       []string{"90NB", "UX", "GA"},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 7 155H", "Intel(R) Core(TM) Ultra 9 185H", "AMD Ryzen 9 8945HS w/ Radeon 780M Graphics"},
		memMfrs:           []string{"Micron Technology", "Samsung", "SK Hynix"},
		memParts:          []string{"MT62F2G32D4DS-026", "HMCG78AGBSA095N"},
		memSpeeds:         []int{5600, 6400},
		memLocators:       []string{"Controller0-ChannelA-DIMM0", "DIMM_A1"},
		memBanks:          []string{"BANK 0", "P0 CHANNEL A"},
		batteryMfrs:       []string{"ASUSTeK", "Coslight"},
		batteryModels:     []string{"C41N2109", "C41N2204", "C41N2301"},
		batteryMinMWh:     63000,
		batteryMaxMWh:     75000,
		batteryVoltagesMV: []int{15400, 15440, 15200},
	},
	"Acer": {
		vendor:            "Acer",
		families:          []string{"Swift Go", "TravelMate", "Aspire", "Nitro"},
		biosVendor:        "Insyde Corp.",
		biosPrefixes:      []string{"V1.1", "V1.2", "V2.0"},
		acpiOEMID:         "ACRSYS",
		acpiTableIDs:      []string{"ACRPRDCT", "INSYDE  "},
		boardPrefixes:     []string{"SFG14", "TMP414", "A515"},
		hwVersions:        []string{"V1.12", "1.0", "Not Specified"},
		skuPrefixes:       []string{"00000000", "NX."},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 5 125H", "Intel(R) Core(TM) i7-1355U", "AMD Ryzen 7 7840U w/ Radeon 780M Graphics"},
		memMfrs:           []string{"SK Hynix", "Micron Technology", "Samsung"},
		memParts:          []string{"HMCG66AGBSA092N", "MTC8C1084S1SC56BD1"},
		memSpeeds:         []int{4800, 5200, 5600},
		memLocators:       []string{"DIMM 0", "ChannelA-DIMM0"},
		memBanks:          []string{"BANK 0", "BANK 1"},
		batteryMfrs:       []string{"SMP", "LGC", "Simplo"},
		batteryModels:     []string{"AP21D8M", "AP20CBL", "KT00407"},
		batteryMinMWh:     50000,
		batteryMaxMWh:     65000,
		batteryVoltagesMV: []int{11400, 11520, 15400},
	},
	"MSI": {
		vendor:            "Micro-Star International Co. Ltd.",
		families:          []string{"Prestige", "Summit", "Modern", "Stealth"},
		biosVendor:        "American Megatrends Inc.",
		biosPrefixes:      []string{"E14P2IMS.10", "E15K1IMS.11", "E16R8IMS.20"},
		acpiOEMID:         "MSI   ",
		acpiTableIDs:      []string{"MSI_NB  ", "A M I   "},
		boardPrefixes:     []string{"MS-14P2", "MS-15K1", "MS-16R8"},
		hwVersions:        []string{"REV:1.0", "1.0", "REV:1.2"},
		skuPrefixes:       []string{"14P2.", "15K1."},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 7 155H", "Intel(R) Core(TM) i7-13700H", "AMD Ryzen 7 8845HS w/ Radeon 780M Graphics"},
		memMfrs:           []string{"Samsung", "SK Hynix", "Kingston"},
		memParts:          []string{"M425R2GA3BB0-CQK", "KVR56S46BS8-16"},
		memSpeeds:         []int{5200, 5600},
		memLocators:       []string{"Controller0-DIMMA", "DIMM 0"},
		memBanks:          []string{"BANK 0", "BANK 2"},
		batteryMfrs:       []string{"MSI", "SMP"},
		batteryModels:     []string{"BTY-M492", "BTY-M552"},
		batteryMinMWh:     53800,
		batteryMaxMWh:     82000,
		batteryVoltagesMV: []int{11400, 15200, 15400},
	},
	"Gigabyte": {
		vendor:            "GIGABYTE",
		families:          []string{"AERO", "AORUS", "G5"},
		biosVendor:        "American Megatrends Inc.",
		biosPrefixes:      []string{"FB0", "FD0", "FE1"},
		acpiOEMID:         "GIGA  ",
		acpiTableIDs:      []string{"A M I   ", "GBTUACPI"},
		boardPrefixes:     []string{"AERO14", "AORUS15", "G5KF"},
		hwVersions:        []string{"Default string", "1.0", "Rev 1.0"},
		skuPrefixes:       []string{"GB", "Default"},
		cpuModels:         []string{"Intel(R) Core(TM) i7-13700H", "Intel(R) Core(TM) Ultra 7 155H", "AMD Ryzen 7 7840HS w/ Radeon 780M Graphics"},
		memMfrs:           []string{"Micron Technology", "Crucial", "Samsung"},
		memParts:          []string{"CT16G56C46S5.M8G1", "M425R2GA3BB0-CQK"},
		memSpeeds:         []int{4800, 5200, 5600},
		memLocators:       []string{"DIMM 0", "Controller0-ChannelA-DIMM0"},
		memBanks:          []string{"BANK 0", "P0 CHANNEL A"},
		batteryMfrs:       []string{"GIGABYTE", "LGC"},
		batteryModels:     []string{"GAG-J40", "GAG-N4A"},
		batteryMinMWh:     54000,
		batteryMaxMWh:     99000,
		batteryVoltagesMV: []int{15200, 15400},
	},
	"ASRock": {
		vendor:            "ASRock",
		families:          []string{"DeskMini", "NUC BOX", "B650"},
		biosVendor:        "American Megatrends Inc.",
		biosPrefixes:      []string{"P1.4", "P2.1", "L3.0"},
		acpiOEMID:         "ALASKA",
		acpiTableIDs:      []string{"A M I   ", "ASROCK  "},
		boardPrefixes:     []string{"NUCB", "B650M", "X300M"},
		hwVersions:        []string{"Default string", "1.0"},
		skuPrefixes:       []string{"ASR-", "Default"},
		cpuModels:         []string{"AMD Ryzen 7 7840U w/ Radeon 780M Graphics", "AMD Ryzen 5 7640HS w/ Radeon 760M Graphics", "Intel(R) Core(TM) i5-1340P"},
		memMfrs:           []string{"Crucial", "Kingston", "Samsung"},
		memParts:          []string{"CT16G56C46S5.M8G1", "KF556S40IB-16"},
		memSpeeds:         []int{4800, 5200, 5600},
		memLocators:       []string{"DIMM 0", "ChannelA-DIMM0"},
		memBanks:          []string{"P0 CHANNEL A", "BANK 0"},
		batteryMfrs:       []string{"ASRock", "SMP"},
		batteryModels:     []string{"ASR-BAT-54", "BT-4C55"},
		batteryMinMWh:     52000,
		batteryMaxMWh:     65000,
		batteryVoltagesMV: []int{11400, 15200},
	},
	"Framework": {
		vendor:            "Framework",
		families:          []string{"Laptop", "Laptop 13", "Laptop 16"},
		biosVendor:        "INSYDE Corp.",
		biosPrefixes:      []string{"03.05", "03.07", "03.09"},
		acpiOEMID:         "FRMWRK",
		acpiTableIDs:      []string{"FRMW0001", "FRMW0002"},
		boardPrefixes:     []string{"FRANMD", "FRANMG", "FRANMZ"},
		hwVersions:        []string{"A5", "A7", "Not Specified"},
		skuPrefixes:       []string{"FRANMDCP", "FRANMZCP"},
		cpuModels:         []string{"AMD Ryzen 7 7840U w/ Radeon 780M Graphics", "AMD Ryzen 5 7640U w/ Radeon 760M Graphics", "Intel(R) Core(TM) Ultra 7 155H"},
		memMfrs:           []string{"Crucial", "Kingston"},
		memParts:          []string{"CT16G56C46S5.M8G1", "KF556S40IB-16"},
		memSpeeds:         []int{5600},
		memLocators:       []string{"DIMM 0", "Controller0-ChannelA-DIMM0"},
		memBanks:          []string{"P0 CHANNEL A", "BANK 0"},
		batteryMfrs:       []string{"NVT", "ATL"},
		batteryModels:     []string{"FRANBBAT01", "FRANBBAT02"},
		batteryMinMWh:     55000,
		batteryMaxMWh:     61000,
		batteryVoltagesMV: []int{15440, 15400},
	},
	"System76": {
		vendor:            "System76",
		families:          []string{"Lemur Pro", "Galago Pro", "Pangolin", "Oryx Pro"},
		biosVendor:        "coreboot",
		biosPrefixes:      []string{"2024-09-12_", "2024-11-04_", "2025-01-18_"},
		acpiOEMID:         "SYS76 ",
		acpiTableIDs:      []string{"LEMP13  ", "GALP7   ", "PANG14  "},
		boardPrefixes:     []string{"lemp13", "galp7", "pang14"},
		hwVersions:        []string{"1.0", "Rev 1.0"},
		skuPrefixes:       []string{"S76-"},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 7 155U", "AMD Ryzen 7 7840U w/ Radeon 780M Graphics"},
		memMfrs:           []string{"Samsung", "Crucial"},
		memParts:          []string{"M425R2GA3BB0-CQK", "CT16G56C46S5.M8G1"},
		memSpeeds:         []int{5600},
		memLocators:       []string{"DIMM A", "Controller0-ChannelA-DIMM0"},
		memBanks:          []string{"BANK 0", "P0 CHANNEL A"},
		batteryMfrs:       []string{"LGC", "Celxpert"},
		batteryModels:     []string{"S76-BAT-73WH", "S76-BAT-54WH"},
		batteryMinMWh:     54000,
		batteryMaxMWh:     73000,
		batteryVoltagesMV: []int{15400, 11550},
	},
	"Samsung": {
		vendor:            "SAMSUNG ELECTRONICS CO. LTD.",
		families:          []string{"Galaxy Book", "Galaxy Book4 Pro", "Galaxy Book3"},
		biosVendor:        "American Megatrends Inc.",
		biosPrefixes:      []string{"P05RGM.", "P08RGM.", "P10RGH."},
		acpiOEMID:         "SECCSD",
		acpiTableIDs:      []string{"LH43STAR", "BOOK4PRO"},
		boardPrefixes:     []string{"NP940X", "NP960X", "NP750X"},
		hwVersions:        []string{"P05RGM", "P08RGM", "1.0"},
		skuPrefixes:       []string{"SCAI-"},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 7 155H", "Intel(R) Core(TM) Ultra 5 125H", "Intel(R) Core(TM) i7-1360P"},
		memMfrs:           []string{"Samsung"},
		memParts:          []string{"K3KL9L90CM-MGCT", "M425R2GA3BB0-CQK"},
		memSpeeds:         []int{5200, 6400},
		memLocators:       []string{"Controller0-ChannelA", "DIMM 0"},
		memBanks:          []string{"BANK 0", "BANK 1"},
		batteryMfrs:       []string{"SDI", "Samsung SDI"},
		batteryModels:     []string{"AA-PBMN4VN", "EB-B940ABY"},
		batteryMinMWh:     63000,
		batteryMaxMWh:     76000,
		batteryVoltagesMV: []int{15440, 15200},
	},
	"LG": {
		vendor:            "LG Electronics",
		families:          []string{"LG gram", "LG gram Pro"},
		biosVendor:        "Phoenix Technologies Ltd.",
		biosPrefixes:      []string{"L2ZG0", "M2ZG1", "N2ZG0"},
		acpiOEMID:         "LGE   ",
		acpiTableIDs:      []string{"GRAM16  ", "GRAM17  "},
		boardPrefixes:     []string{"16Z90S", "17Z90S", "14Z90S"},
		hwVersions:        []string{"0.1", "1.0", "Not Specified"},
		skuPrefixes:       []string{"16Z90S", "17Z90S"},
		cpuModels:         []string{"Intel(R) Core(TM) Ultra 7 155H", "Intel(R) Core(TM) Ultra 5 125H", "Intel(R) Core(TM) i7-1360P"},
		memMfrs:           []string{"SK Hynix", "Samsung"},
		memParts:          []string{"H58G66AK8BX067", "M425R2GA3BB0-CQK"},
		memSpeeds:         []int{6400, 5600},
		memLocators:       []string{"Controller0-ChannelA-DIMM0", "DIMM0"},
		memBanks:          []string{"BANK 0", "BANK 1"},
		batteryMfrs:       []string{"LGC", "LG Energy Solution"},
		batteryModels:     []string{"LBS1224E", "LBV7227E"},
		batteryMinMWh:     72000,
		batteryMaxMWh:     90000,
		batteryVoltagesMV: []int{7740, 15480, 15400},
	},
	"Razer": {
		vendor:            "Razer",
		families:          []string{"Blade", "Blade 14", "Blade 16"},
		biosVendor:        "American Megatrends Inc.",
		biosPrefixes:      []string{"1.04", "1.07", "2.01"},
		acpiOEMID:         "RZR   ",
		acpiTableIDs:      []string{"BLADE   ", "RZ09    "},
		boardPrefixes:     []string{"RZ09-0482", "RZ09-0508", "RZ09-0483"},
		hwVersions:        []string{"9.04", "1.0", "Rev 1.0"},
		skuPrefixes:       []string{"RZ09-"},
		cpuModels:         []string{"AMD Ryzen 9 8945HS w/ Radeon 780M Graphics", "Intel(R) Core(TM) i9-14900HX", "Intel(R) Core(TM) i7-13800H"},
		memMfrs:           []string{"Samsung", "SK Hynix"},
		memParts:          []string{"M425R2GA3BB0-CQK", "HMCG78AGBSA095N"},
		memSpeeds:         []int{5600},
		memLocators:       []string{"Controller0-DIMMA", "DIMM 0"},
		memBanks:          []string{"BANK 0", "P0 CHANNEL A"},
		batteryMfrs:       []string{"Razer", "BYD"},
		batteryModels:     []string{"RC30-0482", "RC30-0508"},
		batteryMinMWh:     68000,
		batteryMaxMWh:     95200,
		batteryVoltagesMV: []int{15400, 15200},
	},
}

var defaultOEMTemplate = oemTemplates["Lenovo"]

var nvmeDiskModels = []string{
	"Samsung SSD 980 PRO 1TB",
	"Samsung PM9A1 NVMe 512GB",
	"Samsung MZVL2512HCJQ-00B00",
	"WD_BLACK SN850X 1000GB",
	"WD PC SN740 SDDQNQD-512G",
	"WD PC SN810 SDCPNRY-512G",
	"SK hynix BC711 HFM512GD3JX013N",
	"SK hynix Platinum P41 1TB",
	"Hynix PC801 HFS001TEJ9X101N",
	"KIOXIA KBG50ZNS512G NVMe",
	"Micron 2450 MTFDKBA512TFK",
	"Micron 3400 MTFDKBA1T0TFH",
	"Solidigm P41 Plus 1TB",
	"Crucial P5 Plus 1000GB",
	"KINGSTON OM8PGP4512Q-A0",
	"INTEL SSDPEKNU512GZ",
	"Sabrent Rocket 4.0 1TB",
	"Lexar NM790 1TB",
}

// Physical NIC OUIs (all globally unique unicast: first octet & 3 == 0).
var physicalNICOUIs = [][3]byte{
	{0x00, 0x1b, 0x21}, // Intel
	{0x3c, 0x97, 0x0e}, // Intel/Lenovo
	{0x48, 0x51, 0xb7}, // Intel
	{0x64, 0x00, 0x6a}, // Dell
	{0x70, 0x85, 0xc2}, // Realtek/ASRock
	{0x84, 0x7b, 0xeb}, // Dell
	{0x8c, 0x8c, 0xaa}, // Intel
	{0x94, 0xde, 0x80}, // Gigabyte
	{0xa4, 0xbb, 0x6d}, // Dell
	{0xac, 0x1a, 0x3d}, // Intel
	{0xb4, 0x2e, 0x99}, // Realtek
	{0xbc, 0x5f, 0xf4}, // Realtek
	{0xc0, 0x3f, 0xd5}, // Realtek
	{0xc8, 0x5b, 0x76}, // Lenovo
	{0xd0, 0x50, 0x99}, // Realtek
	{0xd4, 0x3d, 0x7e}, // Micro-Star
	{0xd8, 0xcb, 0x8a}, // Micro-Star
	{0xdc, 0x4a, 0x3e}, // HP
	{0xe0, 0x3f, 0x49}, // ASUS
	{0xe8, 0x6a, 0x64}, // Lenovo
	{0xf0, 0x2f, 0x74}, // ASUS
	{0xf4, 0x8e, 0x38}, // Dell
	{0x28, 0xd2, 0x44}, // Lenovo
	{0x34, 0x97, 0xf6}, // ASUS
}

// Home-router / gateway OUIs (all globally unique unicast: first octet & 3 == 0).
var routerOUIs = [][3]byte{
	{0x14, 0xcc, 0x20}, // TP-Link
	{0x2c, 0x4d, 0x54}, // ASUS
	{0x30, 0xb5, 0xc2}, // TP-Link
	{0x44, 0xd9, 0xe7}, // Ubiquiti
	{0x50, 0xc7, 0xbf}, // TP-Link
	{0x60, 0x38, 0xe0}, // Belkin/Linksys
	{0x6c, 0x5a, 0xb0}, // TP-Link
	{0x74, 0xda, 0x38}, // Netgear
	{0x80, 0x2a, 0xa8}, // Ubiquiti
	{0x9c, 0x3d, 0xcf}, // Netgear
	{0xa0, 0x40, 0xa0}, // Netgear
	{0xb0, 0x4e, 0x26}, // TP-Link
	{0xc0, 0x56, 0x27}, // Linksys
	{0xd8, 0x0d, 0x17}, // TP-Link
	{0xe4, 0xf4, 0xc6}, // Netgear
	{0xf8, 0x1a, 0x67}, // TP-Link
}

var (
	biosDatePattern  = regexp.MustCompile(`^(0[1-9]|1[0-2])/(0[1-9]|[12][0-9]|3[01])/20[2-3][0-9]$`)
	forbiddenVMWords = []string{"qemu", "bochs", "vmware", "virtualbox", "vbox", "xen", "lima", "cage", "seabios"}
	acpiASLRevs      = []uint32{0x20200717, 0x20210930, 0x20220331, 0x20230628, 0x20240321}
	intelSockets     = []string{"U3E1", "BGA1744", "LGA1700"}
	amdSockets       = []string{"FP7", "FP8", "AM5"}
	assetTagDefaults = []string{"No Asset Tag", "Default string", "Not Specified"}
	hostnameHandles  = []string{
		"alex", "sam", "chris", "mira", "noah", "emma", "liam", "maya",
		"lucas", "hana", "ren", "kai", "leo", "nina", "omar", "sara",
		"yuki", "zhen", "chen", "lin", "ming", "wei", "yan", "dan",
		"ben", "max", "eli", "owen", "zoe", "ivan", "vera", "jude",
	}
	hostnameRoles  = []string{"pc", "dev", "ws", "box", "lab", "lin"}
	hostnameDistro = []string{"debian", "ubuntu", "fedora", "arch", "linux", "work", "note", "desk"}
	hostnameWords1 = []string{"pine", "cedar", "maple", "oak", "birch", "slate", "ridge", "amber", "drift", "frost"}
	hostnameWords2 = []string{"pc", "ws", "dev", "lab", "box", "lin"}
)

func generatePhysicalMAC(random io.Reader, ouis [][3]byte) (string, error) {
	idx, err := randomIndex(random, len(ouis))
	if err != nil {
		return "", err
	}
	var tail [3]byte
	if _, err := io.ReadFull(random, tail[:]); err != nil {
		return "", err
	}
	oui := ouis[idx]
	return net.HardwareAddr{oui[0], oui[1], oui[2], tail[0], tail[1], tail[2]}.String(), nil
}

func containsForbiddenVMWord(s string) bool {
	lower := strings.ToLower(s)
	for _, w := range forbiddenVMWords {
		if strings.Contains(lower, w) {
			return true
		}
	}
	return false
}

func randomSafeCode(random io.Reader, prefix string, suffixLen int) (string, error) {
	for range 32 {
		suffix, err := randomHostnameSuffix(random, suffixLen)
		if err != nil {
			return "", err
		}
		candidate := prefix + suffix
		if !containsForbiddenVMWord(candidate) {
			return candidate, nil
		}
	}
	return "", errors.New("failed to generate clean hardware code")
}

func pickString(random io.Reader, items []string) (string, error) {
	idx, err := randomIndex(random, len(items))
	if err != nil {
		return "", err
	}
	return items[idx], nil
}

func pickInt(random io.Reader, items []int) (int, error) {
	idx, err := randomIndex(random, len(items))
	if err != nil {
		return 0, err
	}
	return items[idx], nil
}

func populateHardwareProfile(random io.Reader, id *Identity, profile hardwareProfile) error {
	tmpl, ok := oemTemplates[profile.vendor]
	if !ok {
		tmpl = defaultOEMTemplate
	}
	family, err := pickString(random, tmpl.families)
	if err != nil {
		return err
	}
	acpiTableID, err := pickString(random, tmpl.acpiTableIDs)
	if err != nil {
		return err
	}
	biosPrefix, err := pickString(random, tmpl.biosPrefixes)
	if err != nil {
		return err
	}
	boardPrefix, err := pickString(random, tmpl.boardPrefixes)
	if err != nil {
		return err
	}
	hwVersion, err := pickString(random, tmpl.hwVersions)
	if err != nil {
		return err
	}
	skuPrefix, err := pickString(random, tmpl.skuPrefixes)
	if err != nil {
		return err
	}
	cpuModel, err := pickString(random, tmpl.cpuModels)
	if err != nil {
		return err
	}
	cpuMfr := "Intel(R) Corporation"
	socketPool := intelSockets
	if strings.HasPrefix(cpuModel, "AMD") {
		cpuMfr = "Advanced Micro Devices Inc."
		socketPool = amdSockets
	}
	cpuSocket, err := pickString(random, socketPool)
	if err != nil {
		return err
	}
	memMfr, err := pickString(random, tmpl.memMfrs)
	if err != nil {
		return err
	}
	memPart, err := pickString(random, tmpl.memParts)
	if err != nil {
		return err
	}
	memSpeed, err := pickInt(random, tmpl.memSpeeds)
	if err != nil {
		return err
	}
	memLocator, err := pickString(random, tmpl.memLocators)
	if err != nil {
		return err
	}
	memBank, err := pickString(random, tmpl.memBanks)
	if err != nil {
		return err
	}
	diskModel, err := pickString(random, nvmeDiskModels)
	if err != nil {
		return err
	}
	batMfr, err := pickString(random, tmpl.batteryMfrs)
	if err != nil {
		return err
	}
	batModel, err := pickString(random, tmpl.batteryModels)
	if err != nil {
		return err
	}
	batVoltage, err := pickInt(random, tmpl.batteryVoltagesMV)
	if err != nil {
		return err
	}
	aslIdx, err := randomIndex(random, len(acpiASLRevs))
	if err != nil {
		return err
	}
	monthIdx, err := randomIndex(random, 12)
	if err != nil {
		return err
	}
	dayIdx, err := randomIndex(random, 28)
	if err != nil {
		return err
	}
	yearIdx, err := randomIndex(random, 3)
	if err != nil {
		return err
	}
	chargeOffset, err := randomIndex(random, 60) // 32..91
	if err != nil {
		return err
	}
	healthOffset, err := randomIndex(random, 12) // 88..99
	if err != nil {
		return err
	}
	rateOffset, err := randomIndex(random, 10401) // 4200..14600
	if err != nil {
		return err
	}
	memSerial, err := randomSafeCode(random, "", 10)
	if err != nil {
		return err
	}
	diskSerialLen, err := randomIndex(random, 5) // 12..16
	if err != nil {
		return err
	}
	diskSerial, err := randomSafeCode(random, "", 12+diskSerialLen)
	if err != nil {
		return err
	}
	batSerial, err := randomSafeCode(random, "", 10)
	if err != nil {
		return err
	}
	boardProduct, err := randomSafeCode(random, boardPrefix, 4)
	if err != nil {
		return err
	}
	hardwareSKU, err := randomSafeCode(random, skuPrefix, 4)
	if err != nil {
		return err
	}
	biosRev, err := randomIndex(random, 40)
	if err != nil {
		return err
	}
	assetStyle, err := randomIndex(random, 4)
	if err != nil {
		return err
	}
	var assetTag string
	if assetStyle < len(assetTagDefaults) {
		assetTag = assetTagDefaults[assetStyle]
	} else {
		tagSuffix, err := randomSafeCode(random, "", 6)
		if err != nil {
			return err
		}
		assetTag = tagSuffix
	}

	id.HardwareVendor = tmpl.vendor
	id.HardwareProduct = profile.model
	id.HardwareFamily = family
	id.HardwareSKU = hardwareSKU
	id.HardwareVersion = hwVersion
	id.BoardVendor = tmpl.vendor
	id.BoardProduct = boardProduct
	id.BoardVersion = hwVersion
	id.BIOSVendor = tmpl.biosVendor
	id.BIOSVersion = fmt.Sprintf("%s%02d", biosPrefix, 10+biosRev)
	id.BIOSDate = fmt.Sprintf("%02d/%02d/%04d", monthIdx+1, dayIdx+1, 2024+yearIdx)
	id.ChassisVendor = tmpl.vendor
	id.ChassisAssetTag = assetTag
	id.CPUManufacturer = cpuMfr
	id.CPUVersion = cpuModel
	id.CPUSocket = cpuSocket
	id.MemoryManufacturer = memMfr
	id.MemoryPartNumber = memPart
	id.MemorySerial = memSerial
	id.MemorySpeed = memSpeed
	id.MemoryLocator = memLocator
	id.MemoryBank = memBank
	id.DiskModel = diskModel
	id.DiskSerial = diskSerial
	id.ACPIOEMID = tmpl.acpiOEMID
	id.ACPIOEMTableID = acpiTableID
	id.ACPIASLRev = acpiASLRevs[aslIdx]
	id.PowerProfile = "battery"
	id.BatteryManufacturer = batMfr
	id.BatteryModel = batModel
	id.BatterySerial = batSerial
	id.BatteryDesignMWh = tmpl.batteryMinMWh
	if tmpl.batteryMaxMWh > tmpl.batteryMinMWh {
		delta, err := randomIndex(random, tmpl.batteryMaxMWh-tmpl.batteryMinMWh+1)
		if err != nil {
			return err
		}
		id.BatteryDesignMWh = tmpl.batteryMinMWh + delta
	}
	id.BatteryDesignMV = batVoltage
	id.BatteryHealthPct = 88 + healthOffset
	id.BatteryChargePct = 32 + chargeOffset
	id.BatteryRateMW = 4200 + rateOffset
	return nil
}

func generateLinuxHostname(random io.Reader, profile hardwareProfile) (string, error) {
	style, err := randomIndex(random, 6)
	if err != nil {
		return "", err
	}
	var hostname string
	switch style {
	case 0:
		prefix := strings.ToLower(profile.prefix)
		if len(prefix) > 9 {
			prefix = prefix[:9]
		}
		suffixLen, err := randomIndex(random, 2) // 4..5
		if err != nil {
			return "", err
		}
		raw, err := randomHostnameSuffix(random, 4+suffixLen)
		if err != nil {
			return "", err
		}
		hostname = prefix + "-" + strings.ToLower(raw)
	case 1:
		vendor := strings.ToLower(profile.vendor)
		if len(vendor) > 8 {
			vendor = vendor[:8]
		}
		raw, err := randomHostnameSuffix(random, 4)
		if err != nil {
			return "", err
		}
		hostname = vendor + "-" + strings.ToLower(raw)
	case 2:
		handle, err := pickString(random, hostnameHandles)
		if err != nil {
			return "", err
		}
		role, err := pickString(random, hostnameRoles)
		if err != nil {
			return "", err
		}
		raw, err := randomHostnameSuffix(random, 4)
		if err != nil {
			return "", err
		}
		hostname = handle + "-" + role + "-" + strings.ToLower(raw)
	case 3:
		distro, err := pickString(random, hostnameDistro)
		if err != nil {
			return "", err
		}
		suffixLen, err := randomIndex(random, 2) // 4..5
		if err != nil {
			return "", err
		}
		raw, err := randomHostnameSuffix(random, 4+suffixLen)
		if err != nil {
			return "", err
		}
		hostname = distro + "-" + strings.ToLower(raw)
	case 4:
		prefix := strings.ToLower(profile.prefix)
		if len(prefix) > 9 {
			prefix = prefix[:9]
		}
		suffixLen, err := randomIndex(random, 2) // 4..5
		if err != nil {
			return "", err
		}
		raw, err := randomHostnameSuffix(random, 4+suffixLen)
		if err != nil {
			return "", err
		}
		hostname = prefix + strings.ToLower(raw)
	default:
		w1, err := pickString(random, hostnameWords1)
		if err != nil {
			return "", err
		}
		w2, err := pickString(random, hostnameWords2)
		if err != nil {
			return "", err
		}
		raw, err := randomHostnameSuffix(random, 4)
		if err != nil {
			return "", err
		}
		hostname = w1 + "-" + w2 + "-" + strings.ToLower(raw)
	}
	if len(hostname) > 15 {
		hostname = strings.TrimRight(hostname[:15], "-")
	}
	if !hostnamePattern.MatchString(hostname) {
		return "", fmt.Errorf("generated linux hostname %q invalid", hostname)
	}
	return hostname, nil
}
