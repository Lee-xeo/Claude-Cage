package cage

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/miekg/dns"
)

func dnsFixtureAnswer(t *testing.T, name string, ttl uint32) (*dns.Msg, *dns.Msg) {
	t.Helper()
	q := new(dns.Msg).SetQuestion(name, dns.TypeA)
	q.Id = 42
	reply := new(dns.Msg)
	reply.SetReply(q)
	rr, err := dns.NewRR("example.com. " + strconv.FormatUint(uint64(ttl), 10) + " IN A 93.184.216.34")
	if err != nil {
		t.Fatal(err)
	}
	rr.Header().Name = name
	reply.Answer = append(reply.Answer, rr)
	return q, reply
}

func TestFreshDNSCacheNeverServesExpiredAnswers(t *testing.T) {
	c := newFreshDNSCache()
	q, reply := dnsFixtureAnswer(t, "example.com.", 30)
	base := time.Now()
	c.store(q, reply, base)

	got := c.lookup(q, base.Add(5*time.Second))
	if got == nil || got.Id != 42 || len(got.Answer) != 1 || got.Answer[0].Header().Ttl != 25 {
		t.Fatalf("expected fresh answer with 25s remaining TTL, got %+v", got)
	}
	if got = c.lookup(q, base.Add(30*time.Second)); got != nil {
		t.Fatalf("expired answer was served: %+v", got)
	}
	// Expired entries are gone; a later lookup is still a miss.
	if got = c.lookup(q, base.Add(31*time.Second)); got != nil {
		t.Fatalf("evicted answer reappeared: %+v", got)
	}

	// Zero-TTL and negative answers are never cached.
	zero, zeroReply := dnsFixtureAnswer(t, "zero.example.", 0)
	c.store(zero, zeroReply, base)
	if got = c.lookup(zero, base); got != nil {
		t.Fatalf("zero-TTL answer was cached: %+v", got)
	}
	// Negative answers are not cached.
	negQ := new(dns.Msg).SetQuestion("missing.example.", dns.TypeA)
	neg := new(dns.Msg).SetRcode(negQ, dns.RcodeNameError)
	c.store(negQ, neg, base)
	if got = c.lookup(negQ, base); got != nil {
		t.Fatalf("negative answer was cached: %+v", got)
	}
	c.store(q, reply, base)
	for i := 0; i < 2000; i++ {
		k := new(dns.Msg).SetQuestion("host"+strconv.Itoa(i)+".example.", dns.TypeA)
		_, r := dnsFixtureAnswer(t, k.Question[0].Name, 60)
		c.store(k, r, base)
	}
	if len(c.entries) > dnsCacheMaxEntries {
		t.Fatalf("cache exceeded bound: %d", len(c.entries))
	}
}

func TestDNSCacheIsolatedAcrossGateTransitions(t *testing.T) {
	q, reply := dnsFixtureAnswer(t, "example.org.", 60)
	now := time.Now()
	seed := func(g *EgressGate) *freshDNSCache {
		cache := g.dnsCache
		cache.store(q, reply, now)
		if cache.lookup(q, now) == nil {
			t.Fatal("failed to seed DNS cache")
		}
		return cache
	}
	checkCleared := func(t *testing.T, g *EgressGate, oldCache *freshDNSCache, wantClosed bool) {
		t.Helper()
		if oldCache.lookup(q, now) == nil {
			t.Fatal("old cache pointer unexpectedly lost its entry")
		}
		if g.dnsCache == oldCache || g.dnsCache.lookup(q, now) != nil {
			t.Fatal("transition reused the previous DNS cache")
		}
		oldCache.store(q, reply, now) // a late writer holding the old epoch cache
		if g.dnsCache.lookup(q, now) != nil {
			t.Fatal("late write to the old cache became visible")
		}
		if wantClosed {
			if _, err := g.ExchangeDNS(context.Background(), q); !errors.Is(err, ErrGateClosed) {
				t.Fatalf("closed gate reused cached DNS after transition: %v", err)
			}
		}
	}

	t.Run("switching egress", func(t *testing.T) {
		cfg := DefaultConfig()
		cfg.ProxyURL = "socks5://127.0.0.1:9"
		cfg.ProxyRevision = "rev-a"
		g, err := NewEgressGate(cfg)
		if err != nil {
			t.Fatal(err)
		}
		defer g.Close("done")
		fixtureGrant(t, g)
		epoch := g.Status().Epoch
		oldCache := seed(g)

		next := cfg
		next.ProxyRevision = "rev-b"
		if err := g.SyncProxyRevision(next); err != nil {
			t.Fatal(err)
		}
		if status := g.Status(); status.Mode != GateClosed || status.Epoch == epoch {
			t.Fatalf("egress switch did not revoke gate: %+v", status)
		}
		checkCleared(t, g, oldCache, true)
	})

	t.Run("pausing network", func(t *testing.T) {
		g := fixtureGate(t)
		fixtureGrant(t, g)
		epoch := g.Status().Epoch
		oldCache := seed(g)

		g.Close("用户暂停联网")
		if status := g.Status(); status.Mode != GateClosed || status.Epoch == epoch {
			t.Fatalf("pause did not close gate: %+v", status)
		}
		checkCleared(t, g, oldCache, true)

		// Reopening the same configuration still uses a new epoch/cache.
		fixtureGrant(t, g)
		if g.dnsCache == oldCache || g.dnsCache.lookup(q, now) != nil {
			t.Fatal("reopened gate reused DNS cache from before pause")
		}
	})

	t.Run("authorization expiry", func(t *testing.T) {
		g := fixtureGate(t)
		fixtureGrant(t, g)
		epoch := g.Status().Epoch
		oldCache := seed(g)

		g.mu.Lock()
		g.armUntilLocked(time.Now().Add(-time.Second))
		g.mu.Unlock()
		if status := g.Status(); status.Mode != GateClosed || status.Epoch == epoch {
			t.Fatalf("expired authorization did not close gate: %+v", status)
		}
		checkCleared(t, g, oldCache, true)
	})
}

func TestGateHotReloadNetworkRevokesStateAndOldResolver(t *testing.T) {
	cfg := DefaultConfig()
	cfg.ProxyURL = "socks5://127.0.0.1:9"
	g, err := NewEgressGate(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close("done")
	fixtureGrant(t, g)
	epoch := g.Status().Epoch
	q, reply := dnsFixtureAnswer(t, "example.net.", 60)
	now := time.Now()
	oldCache := g.dnsCache
	oldCache.store(q, reply, now)
	oldRaw := g.raw
	oldDial := oldRaw.client.Transport.(*http.Transport).DialContext

	// Non-network settings are rejected without touching the live gate.
	bad := cfg
	bad.Locale = "ja_JP.UTF-8"
	if err := g.HotReloadNetwork(bad); err == nil {
		t.Fatal("locale change was accepted by HotReloadNetwork")
	}
	if status := g.Status(); status.Mode != GateOpen || status.Epoch != epoch {
		t.Fatalf("rejected hot reload changed gate state: %+v", status)
	}

	next := cfg
	next.DNSURL = "https://9.9.9.9/dns-query"
	next.TLSClientHelloSplit = true
	if err := g.HotReloadNetwork(next); err != nil {
		t.Fatalf("HotReloadNetwork: %v", err)
	}
	status := g.Status()
	if status.Mode != GateClosed || status.Configuration != next.Fingerprint() || status.Epoch == epoch {
		t.Fatalf("unexpected status after hot reload: %+v", status)
	}
	if g.raw == oldRaw {
		t.Fatal("hot reload did not install a new resolver transport")
	}
	oldCache.store(q, reply, now)
	if g.dnsCache == oldCache || g.dnsCache.lookup(q, now) != nil {
		t.Fatal("hot reload reused DNS cache from the old network configuration")
	}
	if _, err := g.ExchangeDNS(context.Background(), q); !errors.Is(err, ErrGateClosed) {
		t.Fatalf("closed gate served old cached DNS: %v", err)
	}

	fixtureGrant(t, g)
	if _, err := oldDial(t.Context(), "tcp", "127.0.0.1:1"); !errors.Is(err, ErrGateClosed) {
		t.Fatalf("superseded resolver transport dialed under new authorization: %v", err)
	}
}
