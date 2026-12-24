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

	// DNS primary, backup, public fallback, bootstrap, TLS split and exit policy are hot-reloadable.
	dnsPrimary := base
	dnsPrimary.DNSURL = "https://9.9.9.9/dns-query"
	if !networkOnlyConfigChange(base, dnsPrimary, basePrefs, basePrefs) {
		t.Fatal("primary DNS change should be hot-reloadable")
	}
	dnsOpts := base
	dnsOpts.DNS = cage.NewDNSOptions([]string{"https://dns.quad9.net/dns-query"}, []string{"https://223.5.5.5/dns-query"}, true)
	if !networkOnlyConfigChange(base, dnsOpts, basePrefs, basePrefs) {
		t.Fatal("DNS options change should be hot-reloadable")
	}
	tlsSplit := base
	tlsSplit.TLSClientHelloSplit = true
	if !networkOnlyConfigChange(base, tlsSplit, basePrefs, basePrefs) {
		t.Fatal("TLSClientHelloSplit change should be hot-reloadable")
	}

	// Guest timezone/locale/browser language or proxy endpoint changes require restart.
	tz := base
	tz.Timezone = "America/New_York"
	if networkOnlyConfigChange(base, tz, basePrefs, basePrefs) {
		t.Fatal("timezone change must require restart")
	}
	loc := base
	loc.Locale = "ja_JP.UTF-8"
	if networkOnlyConfigChange(base, loc, basePrefs, basePrefs) {
		t.Fatal("locale change must require restart")
	}
	lang := base
	lang.BrowserLanguage = "ja-JP"
	if networkOnlyConfigChange(base, lang, basePrefs, basePrefs) {
		t.Fatal("browser language change must require restart")
	}
	proxy := base
	proxy.ProxyURL = "socks5://127.0.0.1:17999"
	if networkOnlyConfigChange(base, proxy, basePrefs, basePrefs) {
		t.Fatal("proxy endpoint change must require restart")
	}
	autoPrefs := basePrefs
	autoPrefs.AutoTimezone = false
	if networkOnlyConfigChange(base, dnsPrimary, basePrefs, autoPrefs) {
		t.Fatal("auto timezone toggle must require restart")
	}
}
