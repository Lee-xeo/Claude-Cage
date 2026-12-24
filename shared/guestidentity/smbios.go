// SPDX-License-Identifier: Apache-2.0

package guestidentity

import (
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// SMBIOSProfile groups coherent commercial OEM firmware and chassis metadata
// that pairs with vendor-formatted system, motherboard and chassis serials.
type SMBIOSProfile struct {
	Vendor       string `json:"vendor,omitempty" yaml:"vendor,omitempty"`
	Product      string `json:"product,omitempty" yaml:"product,omitempty"`
	Family       string `json:"family,omitempty" yaml:"family,omitempty"`
	SKU          string `json:"sku,omitempty" yaml:"sku,omitempty"`
	BoardVendor  string `json:"boardVendor,omitempty" yaml:"boardVendor,omitempty"`
	BoardProduct string `json:"boardProduct,omitempty" yaml:"boardProduct,omitempty"`
	ChassisType  int    `json:"chassisType,omitempty" yaml:"chassisType,omitempty"`
	BIOSVendor   string `json:"biosVendor,omitempty" yaml:"biosVendor,omitempty"`
	BIOSVersion  string `json:"biosVersion,omitempty" yaml:"biosVersion,omitempty"`
	BIOSDate     string `json:"biosDate,omitempty" yaml:"biosDate,omitempty"`
}

type smbiosTemplate struct {
	vendorKey string
	profile   SMBIOSProfile
}

// Curated commercial desktop, workstation and mini-PC SMBIOS templates.
// ChassisType follows SMBIOS Table 17 codes (3=Desktop, 4=Low Profile, 6=Mini Tower, 35=Mini PC).
var smbiosCatalog = []smbiosTemplate{
	// Dell OptiPlex / Precision
	{vendorKey: "Dell", profile: SMBIOSProfile{
		Vendor: "Dell Inc.", Product: "OptiPlex 7010", Family: "OptiPlex", SKU: "0B91",
		BoardVendor: "Dell Inc.", BoardProduct: "0P7R8W", ChassisType: 3,
		BIOSVendor: "Dell Inc.", BIOSVersion: "1.14.0", BIOSDate: "03/12/2024",
	}},
	{vendorKey: "Dell", profile: SMBIOSProfile{
		Vendor: "Dell Inc.", Product: "OptiPlex Micro 7020", Family: "OptiPlex", SKU: "0C6A",
		BoardVendor: "Dell Inc.", BoardProduct: "04V2W9", ChassisType: 35,
		BIOSVendor: "Dell Inc.", BIOSVersion: "1.7.1", BIOSDate: "08/19/2024",
	}},
	{vendorKey: "Dell", profile: SMBIOSProfile{
		Vendor: "Dell Inc.", Product: "OptiPlex 5000", Family: "OptiPlex", SKU: "0AE5",
		BoardVendor: "Dell Inc.", BoardProduct: "09K3X1", ChassisType: 4,
		BIOSVendor: "Dell Inc.", BIOSVersion: "1.21.0", BIOSDate: "05/08/2024",
	}},
	{vendorKey: "Dell", profile: SMBIOSProfile{
		Vendor: "Dell Inc.", Product: "Precision 3460", Family: "Precision", SKU: "0B12",
		BoardVendor: "Dell Inc.", BoardProduct: "0C3N7M", ChassisType: 4,
		BIOSVendor: "Dell Inc.", BIOSVersion: "2.12.0", BIOSDate: "06/20/2024",
	}},
	{vendorKey: "Dell", profile: SMBIOSProfile{
		Vendor: "Dell Inc.", Product: "Precision 3660", Family: "Precision", SKU: "0B14",
		BoardVendor: "Dell Inc.", BoardProduct: "0K2F9D", ChassisType: 6,
		BIOSVendor: "Dell Inc.", BIOSVersion: "2.18.0", BIOSDate: "09/04/2024",
	}},
	// Lenovo ThinkCentre
	{vendorKey: "Lenovo", profile: SMBIOSProfile{
		Vendor: "LENOVO", Product: "12E2S00100", Family: "ThinkCentre M70q Gen 4", SKU: "LENOVO_MT_12E2_BU_Think_FM_ThinkCentre",
		BoardVendor: "LENOVO", BoardProduct: "331E", ChassisType: 35,
		BIOSVendor: "LENOVO", BIOSVersion: "M4XKT28A", BIOSDate: "04/18/2024",
	}},
	{vendorKey: "Lenovo", profile: SMBIOSProfile{
		Vendor: "LENOVO", Product: "12TFS00400", Family: "ThinkCentre M70q Gen 5", SKU: "LENOVO_MT_12TF_BU_Think_FM_ThinkCentre",
		BoardVendor: "LENOVO", BoardProduct: "334F", ChassisType: 35,
		BIOSVendor: "LENOVO", BIOSVersion: "M56KT14A", BIOSDate: "10/11/2024",
	}},
	{vendorKey: "Lenovo", profile: SMBIOSProfile{
		Vendor: "LENOVO", Product: "11T4S02000", Family: "ThinkCentre M80q Gen 3", SKU: "LENOVO_MT_11T4_BU_Think_FM_ThinkCentre",
		BoardVendor: "LENOVO", BoardProduct: "3308", ChassisType: 35,
		BIOSVendor: "LENOVO", BIOSVersion: "M4AKT31A", BIOSDate: "02/27/2024",
	}},
	{vendorKey: "Lenovo", profile: SMBIOSProfile{
		Vendor: "LENOVO", Product: "12DGS00900", Family: "ThinkCentre M90t Gen 4", SKU: "LENOVO_MT_12DG_BU_Think_FM_ThinkCentre",
		BoardVendor: "LENOVO", BoardProduct: "3325", ChassisType: 6,
		BIOSVendor: "LENOVO", BIOSVersion: "M4TKT24A", BIOSDate: "07/16/2024",
	}},
	// HP EliteDesk / ProDesk / Elite Mini
	{vendorKey: "HP", profile: SMBIOSProfile{
		Vendor: "HP", Product: "HP Elite Mini 800 G9", Family: "103C_53307F HP Elite", SKU: "6M4B8EA#ABA",
		BoardVendor: "HP", BoardProduct: "8952", ChassisType: 35,
		BIOSVendor: "HP", BIOSVersion: "U21 Ver. 02.14.00", BIOSDate: "05/21/2024",
	}},
	{vendorKey: "HP", profile: SMBIOSProfile{
		Vendor: "HP", Product: "HP EliteDesk 800 G6", Family: "103C_53307F HP EliteDesk", SKU: "1D2T8EA#ABA",
		BoardVendor: "HP", BoardProduct: "8710", ChassisType: 4,
		BIOSVendor: "HP", BIOSVersion: "S21 Ver. 02.16.01", BIOSDate: "01/19/2024",
	}},
	{vendorKey: "HP", profile: SMBIOSProfile{
		Vendor: "HP", Product: "HP ProDesk 600 G6", Family: "103C_53307F HP ProDesk", SKU: "294V2EA#ABA",
		BoardVendor: "HP", BoardProduct: "8714", ChassisType: 4,
		BIOSVendor: "HP", BIOSVersion: "S07 Ver. 02.17.00", BIOSDate: "04/09/2024",
	}},
	{vendorKey: "HP", profile: SMBIOSProfile{
		Vendor: "HP", Product: "HP Pro Mini 400 G9", Family: "103C_53307F HP Pro", SKU: "6D3H1EA#ABA",
		BoardVendor: "HP", BoardProduct: "8955", ChassisType: 35,
		BIOSVendor: "HP", BIOSVersion: "U23 Ver. 02.13.00", BIOSDate: "06/28/2024",
	}},
	// ASUS Mini PC PN
	{vendorKey: "ASUS", profile: SMBIOSProfile{
		Vendor: "ASUSTeK COMPUTER INC.", Product: "MINIPC PN64", Family: "Mini PC", SKU: "90MR00V1-M00010",
		BoardVendor: "ASUSTeK COMPUTER INC.", BoardProduct: "PN64", ChassisType: 35,
		BIOSVendor: "American Megatrends Inc.", BIOSVersion: "1.12.00", BIOSDate: "03/28/2024",
	}},
	{vendorKey: "ASUS", profile: SMBIOSProfile{
		Vendor: "ASUSTeK COMPUTER INC.", Product: "MINIPC PN53", Family: "Mini PC", SKU: "90MR00W2-M00040",
		BoardVendor: "ASUSTeK COMPUTER INC.", BoardProduct: "PN53", ChassisType: 35,
		BIOSVendor: "American Megatrends Inc.", BIOSVersion: "1.18.00", BIOSDate: "07/04/2024",
	}},
	{vendorKey: "ASUS", profile: SMBIOSProfile{
		Vendor: "ASUSTeK COMPUTER INC.", Product: "MINIPC PN42", Family: "Mini PC", SKU: "90MR00Y1-M00020",
		BoardVendor: "ASUSTeK COMPUTER INC.", BoardProduct: "PN42", ChassisType: 35,
		BIOSVendor: "American Megatrends Inc.", BIOSVersion: "1.09.00", BIOSDate: "09/15/2024",
	}},
}

var biosDatePattern = regexp.MustCompile(`^\d{2}/\d{2}/\d{4}$`)

func randomChars(random io.Reader, alphabet string, length int) (string, error) {
	if len(alphabet) == 0 || length < 0 {
		return "", errors.New("invalid character alphabet")
	}
	limit := 256 - (256 % len(alphabet))
	result := make([]byte, 0, length)
	for len(result) < length {
		var value [1]byte
		if _, err := io.ReadFull(random, value[:]); err != nil {
			return "", err
		}
		if int(value[0]) < limit {
			result = append(result, alphabet[int(value[0])%len(alphabet)])
		}
	}
	return string(result), nil
}

func generateVendorSerials(random io.Reader, vendorKey string) (systemSerial, boardSerial, chassisSerial string, err error) {
	const (
		alnum       = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
		digits      = "0123456789"
		dellTagSet  = "BCDFGHJKLMNPQRSTVWXYZ0123456789" // no vowels, matches Dell Service Tag rules
		hexMonths   = "123456789ABC"
	)
	switch vendorKey {
	case "Dell":
		tag, err := randomChars(random, dellTagSet, 7)
		if err != nil {
			return "", "", "", err
		}
		part3, err := randomChars(random, digits, 3)
		if err != nil {
			return "", "", "", err
		}
		tail4, err := randomChars(random, alnum, 4)
		if err != nil {
			return "", "", "", err
		}
		return tag, "/" + tag + "/CNFCW00" + part3 + tail4 + "/", tag, nil
	case "Lenovo":
		prefixIdx, err := randomIndex(random, 2)
		if err != nil {
			return "", "", "", err
		}
		prefix := []string{"MJ", "PC"}[prefixIdx]
		sysSuffix, err := randomChars(random, alnum, 6)
		if err != nil {
			return "", "", "", err
		}
		boardSuffix, err := randomChars(random, alnum, 7)
		if err != nil {
			return "", "", "", err
		}
		sys := prefix + sysSuffix
		return sys, "L1HF" + boardSuffix, sys, nil
	case "HP":
		prefixIdx, err := randomIndex(random, 2)
		if err != nil {
			return "", "", "", err
		}
		prefix := []string{"MXL", "2UA"}[prefixIdx]
		yearIdx, err := randomIndex(random, 5)
		if err != nil {
			return "", "", "", err
		}
		weekIdx, err := randomIndex(random, 52)
		if err != nil {
			return "", "", "", err
		}
		tail4, err := randomChars(random, alnum, 4)
		if err != nil {
			return "", "", "", err
		}
		board13, err := randomChars(random, alnum, 13)
		if err != nil {
			return "", "", "", err
		}
		sys := fmt.Sprintf("%s%d%02d%s", prefix, 1+yearIdx, 1+weekIdx, tail4)
		return sys, "P" + board13, sys, nil
	case "ASUS":
		leadIdx, err := randomIndex(random, 2)
		if err != nil {
			return "", "", "", err
		}
		month, err := randomChars(random, hexMonths, 1)
		if err != nil {
			return "", "", "", err
		}
		tail9, err := randomChars(random, digits, 9)
		if err != nil {
			return "", "", "", err
		}
		board11, err := randomChars(random, digits, 11)
		if err != nil {
			return "", "", "", err
		}
		sys := []string{"N", "P"}[leadIdx] + month + "N0CX" + tail9
		return sys, "2305" + board11, sys, nil
	default:
		sys, err := randomHostnameSuffix(random, 12)
		if err != nil {
			return "", "", "", err
		}
		board, err := randomHostnameSuffix(random, 12)
		if err != nil {
			return "", "", "", err
		}
		chassis, err := randomHostnameSuffix(random, 12)
		if err != nil {
			return "", "", "", err
		}
		return sys, board, chassis, nil
	}
}

func generateSMBIOS(random io.Reader, preferredVendor string) (*SMBIOSProfile, string, string, string, error) {
	candidates := make([]smbiosTemplate, 0, len(smbiosCatalog))
	if preferredVendor != "" {
		for _, item := range smbiosCatalog {
			if strings.EqualFold(item.vendorKey, preferredVendor) {
				candidates = append(candidates, item)
			}
		}
	}
	if len(candidates) == 0 {
		candidates = smbiosCatalog
	}
	index, err := randomIndex(random, len(candidates))
	if err != nil {
		return nil, "", "", "", err
	}
	chosen := candidates[index]
	sys, board, chassis, err := generateVendorSerials(random, chosen.vendorKey)
	if err != nil {
		return nil, "", "", "", err
	}
	profile := chosen.profile
	return &profile, sys, board, chassis, nil
}

func validSMBIOSField(value string) bool {
	if len(value) == 0 || len(value) > 96 {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if c < 0x20 || c > 0x7e || c == ',' || c == '=' {
			return false
		}
	}
	return strings.TrimSpace(value) == value
}

// Validate checks every SMBIOS string for length, printable ASCII, and absence
// of QEMU -smbios option separators (comma and equals).
func (p *SMBIOSProfile) Validate() error {
	if p == nil {
		return errors.New("SMBIOS profile is nil")
	}
	for _, field := range []string{
		p.Vendor, p.Product, p.Family, p.SKU,
		p.BoardVendor, p.BoardProduct,
		p.BIOSVendor, p.BIOSVersion, p.BIOSDate,
	} {
		if !validSMBIOSField(field) {
			return errors.New("invalid SMBIOS profile field")
		}
	}
	if p.ChassisType < 1 || p.ChassisType > 36 {
		return errors.New("invalid SMBIOS chassis type")
	}
	if !biosDatePattern.MatchString(p.BIOSDate) {
		return errors.New("invalid SMBIOS BIOS date")
	}
	return nil
}
