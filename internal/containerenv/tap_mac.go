package containerenv

import (
	"errors"
	"fmt"

	"github.com/Lee-xeo/Claude-Cage/shared/guestidentity"
)

func resolveTAPGuestMAC(macs ...string) (string, error) {
	if len(macs) > 1 {
		return "", errors.New("expected at most one guest MAC")
	}
	if len(macs) == 0 {
		return GuestMAC, nil
	}
	mac, err := guestidentity.ParseMAC(macs[0])
	if err != nil {
		return "", fmt.Errorf("invalid guest MAC: %w", err)
	}
	return mac.String(), nil
}
