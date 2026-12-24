package cage

import (
	"context"
	"testing"
	"time"

	"github.com/miekg/dns"
)

func TestOptimisticDNSCacheLifecycleAndStaleFallback(t *testing.T) {
	c := newOptimisticDNSCache()
	q := new(dns.Msg).SetQuestion("example.com.", dns.TypeA)
	q.Id = 42
	reply := new(dns.Msg)
	reply.SetReply(q)
	rr, err := dns.NewRR("example.com. 30 IN A 93.184.216.34")
	if err != nil {
		t.Fatal(err)
	}
	reply.Answer = append(reply.Answer, rr)

	base := time.Now()
	c.store(q, reply, base)

	// Fresh hit preserves caller ID and remaining TTL.
	got, fresh, stale := c.lookup(q, base.Add(5*time.Second))
	if !fresh || stale || got == nil || got.Id != 42 || len(got.Answer) != 1 {
		t.Fatalf("expected fresh hit, got fresh=%v stale=%v msg=%v", fresh, stale, got)
	}

	// Expired past TTL but inside 1h optimistic window returns stale reply with TTL=15.
	got, fresh, stale = c.lookup(q, base.Add(2*time.Minute))
	if fresh || !stale || got == nil || got.Answer[0].Header().Ttl != dnsCacheStaleReplyTTL {
		t.Fatalf("expected stale hit with TTL 15, got fresh=%v stale=%v msg=%v", fresh, stale, got)
	}

	// Expired beyond 1h stale window is evicted.
	got, fresh, stale = c.lookup(q, base.Add(2*time.Hour))
	if fresh || stale || got != nil {
		t.Fatalf("expected expired miss, got fresh=%v stale=%v msg=%v", fresh, stale, got)
	}

	// Re-populate and verify clear() removes all entries (gate revocation invariant).
	c.store(q, reply, base)
	c.clear()
	got, fresh, stale = c.lookup(q, base.Add(time.Second))
	if fresh || stale || got != nil {
		t.Fatalf("expected cleared cache miss, got fresh=%v stale=%v msg=%v", fresh, stale, got)
	}
}

func TestGateHotReloadNetworkAndCacheRevocation(t *testing.T) {
	cfg := DefaultConfig()
	g, err := NewEgressGate(cfg)
	if err != nil {
		t.Fatal(err)
	}
	// Seed cache and verify HotReloadNetwork clears cache and updates config.
	q := new(dns.Msg).SetQuestion("example.org.", dns.TypeA)
	ans := new(dns.Msg)
	ans.SetReply(q)
	rr, _ := dns.NewRR("example.org. 60 IN A 93.184.216.34")
	ans.Answer = append(ans.Answer, rr)
	g.dnsCache.store(q, ans, time.Now())

	// Guest locale change must be rejected by HotReloadNetwork.
	bad := cfg
	bad.Locale = "ja_JP.UTF-8"
	if err := g.HotReloadNetwork(bad); err == nil {
		t.Fatal("expected HotReloadNetwork to reject locale change")
	}

	// DNS change succeeds, clears cache, transitions gate closed, and updates fingerprint.
	next := cfg
	next.DNSURL = "https://9.9.9.9/dns-query"
	next.TLSClientHelloSplit = true
	if err := g.HotReloadNetwork(next); err != nil {
		t.Fatalf("HotReloadNetwork DNS change failed: %v", err)
	}
	if status := g.Status(); status.Mode != GateClosed || status.Configuration != next.Fingerprint() {
		t.Fatalf("unexpected status after hot reload: %+v", status)
	}
	if _, fresh, stale := g.dnsCache.lookup(q, time.Now()); fresh || stale {
		t.Fatal("HotReloadNetwork did not clear optimistic DNS cache")
	}
	// Closed gate refuses DNS even with cached records.
	g.dnsCache.store(q, ans, time.Now())
	if _, err := g.ExchangeDNS(context.Background(), q); err != ErrGateClosed {
		t.Fatalf("expected ErrGateClosed on closed gate, got %v", err)
	}
}
