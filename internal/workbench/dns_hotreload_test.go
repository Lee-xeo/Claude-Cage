package workbench

import (
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
)

func TestNetworkOnlyConfigChange(t *testing.T) {
	base := cage.DefaultConfig()
	basePrefs := Preferences{AutoTimezone: true, AutoLanguage: true}

	if networkOnlyConfigChange(base, base, basePrefs, basePrefs) {
		t.Fatal("identical config should not report networkOnlyConfigChange")
	}

	// Only DNS endpoints/TTL split are hot-reloadable; expired cache results are
	// never reused across the epoch transition.
	for name, change := range map[string]func(*cage.Config){
		"primary DNS": func(c *cage.Config) { c.DNSURL = "https://9.9.9.9/dns-query" },
		"DNS options": func(c *cage.Config) {
			c.DNS = cage.NewDNSOptions([]string{"https://dns.quad9.net/dns-query"}, []string{"https://223.5.5.5/dns-query"}, true)
		},
		"TLS split": func(c *cage.Config) { c.TLSClientHelloSplit = true },
	} {
		next := base
		change(&next)
		if !networkOnlyConfigChange(base, next, basePrefs, basePrefs) {
			t.Fatalf("%s change should be hot-reloadable", name)
		}
	}

	for name, change := range map[string]func(*cage.Config){
		"timezone":         func(c *cage.Config) { c.Timezone = "America/New_York" },
		"locale":           func(c *cage.Config) { c.Locale = "ja_JP.UTF-8" },
		"browser language": func(c *cage.Config) { c.BrowserLanguage = "ja-JP" },
		"proxy revision":   func(c *cage.Config) { c.ProxyRevision = "new" },
		"proxy endpoint":   func(c *cage.Config) { c.ProxyURL = "socks5://127.0.0.1:17999" },
		"exit policy":      func(c *cage.Config) { c.ExitPolicy.Region = "California" },
	} {
		next := base
		change(&next)
		if networkOnlyConfigChange(base, next, basePrefs, basePrefs) {
			t.Fatalf("%s change must require a restart", name)
		}
	}

	dnsPrimary := base
	dnsPrimary.DNSURL = "https://9.9.9.9/dns-query"
	autoPrefs := basePrefs
	autoPrefs.AutoTimezone = false
	if networkOnlyConfigChange(base, dnsPrimary, basePrefs, autoPrefs) {
		t.Fatal("auto timezone toggle must require restart")
	}
	autoPrefs = basePrefs
	autoPrefs.AutoLanguage = false
	if networkOnlyConfigChange(base, dnsPrimary, basePrefs, autoPrefs) {
		t.Fatal("auto language toggle must require restart")
	}
}
