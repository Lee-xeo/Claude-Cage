package cage

import (
	"bytes"
	"context"
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/miekg/dns"
)

// A timeout at either resolver must preserve the other warm HTTP/2 session.
func TestDNSWarmPeerSurvivesTimeout(t *testing.T) {
	for stalled, name := range []string{"primary", "backup"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var stalledHits, healthyHits atomic.Int32
			peers := make(chan string, 17)
			server := func(stall bool) *httptest.Server {
				s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					body, _ := io.ReadAll(r.Body)
					q := new(dns.Msg)
					if r.ProtoMajor != 2 || q.Unpack(body) != nil || q.Id != 0 {
						t.Error("expected HTTP/2 with zero DNS ID")
						w.WriteHeader(400)
						return
					}
					if stall {
						if stalledHits.Add(1) == 1 {
							w.WriteHeader(503)
							return
						}
						<-r.Context().Done()
						return
					}
					healthyHits.Add(1)
					peers <- r.RemoteAddr
					wire, _ := new(dns.Msg).SetReply(q).Pack()
					w.Write(wire)
				}))
				s.EnableHTTP2 = true
				s.StartTLS()
				t.Cleanup(s.Close)
				return s
			}
			primary, backup := server(stalled == 0), server(stalled == 1)
			p, _ := testProxy(t)
			t.Cleanup(p.Close)
			c := DefaultConfig()
			c.ProxyURL, c.DNSURL = p.URL, primary.URL
			c.DNS = NewDNSOptions([]string{backup.URL}, nil, false)
			g, err := NewEgressGate(c)
			if err != nil {
				t.Fatal(err)
			}
			defer g.Close("test")
			fixtureGrant(t, g)
			pool := primary.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs.Clone()
			pool.AddCert(backup.Certificate())
			g.raw.client.Transport.(*http.Transport).TLSClientConfig = &tls.Config{RootCAs: pool}
			g.raw.dnsAnswered(stalled)
			query := new(dns.Msg).SetQuestion("burst.example.", dns.TypeA)
			if _, err := g.ExchangeDNS(t.Context(), query); err != nil {
				t.Fatal(err)
			}
			warm := <-peers
			g.raw.dnsAnswered(stalled)
			done := make(chan bool, 16)
			for i := range 16 {
				go func() {
					q := query.Copy()
					q.Id = uint16(i + 1)
					r, err := g.ExchangeDNS(t.Context(), q)
					done <- err == nil && r != nil && r.Id == q.Id
				}()
			}
			for range 16 {
				if !<-done {
					t.Error("missing or mismatched guest answer")
				}
			}
			if stalledHits.Load() != 2 || healthyHits.Load() != 2 {
				t.Errorf("including warm-up: stalled=%d healthy=%d, want 2 each", stalledHits.Load(), healthyHits.Load())
			}
			select {
			case next := <-peers:
				if next != warm {
					t.Error("healthy tunnel was discarded")
				}
			default:
				t.Error("healthy endpoint not used")
			}
		})
	}
}

func TestDNSFlightIsolationAndCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var d dnsFlights
		permit, stop := context.WithCancel(t.Context())
		defer stop()
		key := dnsFlightKey{auth: nodeDNSAuthorization{epoch: 1, permit: permit}, wire: "query"}
		leader, cancel := context.WithCancel(t.Context())
		var calls atomic.Int32
		release := make(chan struct{})
		exchange := func(ctx context.Context) (*dns.Msg, error) {
			calls.Add(1)
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-release:
				return new(dns.Msg).SetQuestion("guest.example.", dns.TypeA), nil
			}
		}
		go func() {
			if _, _, err := d.lookup(leader, key, 1, exchange); err != context.Canceled {
				t.Errorf("first waiter: %v", err)
			}
		}()
		synctest.Wait()
		answers := make(chan *dns.Msg, 2)
		for i := range 2 {
			go func() {
				r, _, err := d.lookup(t.Context(), key, uint16(i+2), exchange)
				if err != nil {
					t.Error(err)
				}
				answers <- r
			}()
		}
		for i := range 3 {
			other := key
			switch i {
			case 0:
				other.auth.epoch++
			case 1:
				other.auth.permit = t.Context()
			case 2:
				other.wire += "different EDNS options"
			}
			go func() {
				if _, _, err := d.lookup(t.Context(), other, 0, exchange); err != nil {
					t.Error(err)
				}
			}()
		}
		synctest.Wait()
		cancel()
		synctest.Wait()
		if calls.Load() != 4 {
			t.Fatalf("got %d upstream calls, want 4", calls.Load())
		}
		close(release)
		synctest.Wait()
		a, b := <-answers, <-answers
		if a == nil || b == nil || a.Id == b.Id || a.Id+b.Id != 5 {
			t.Fatal("wrong guest IDs")
		}
		a.Question[0].Name = "changed."
		if b.Question[0].Name != "guest.example." {
			t.Error("mutable reply shared")
		}
		if _, _, err := d.lookup(t.Context(), key, 1, exchange); err != nil || calls.Load() != 5 {
			t.Error("completed result cached")
		}
	})
}

type stalledDoH struct {
	calls atomic.Int32
}

func (s *stalledDoH) RoundTrip(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()
	s.calls.Add(1)
	<-r.Context().Done()
	return nil, r.Context().Err()
}

// Concurrent unrelated lookups must keep their own deadlines. A duplicate
// only joins its matching query, and the last cancellation releases the work.
func TestDNSFlightPreservesConcurrentLookups(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := fixtureGate(t)
		fixtureGrant(t, g)
		transport := new(stalledDoH)
		g.raw.client.Transport = transport
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		const distinct = 129
		for i := range distinct + 1 {
			q := new(dns.Msg).SetQuestion(strconv.Itoa(i%distinct)+".example.", dns.TypeA)
			go g.ExchangeDNS(ctx, q)
		}
		synctest.Wait()
		if n := transport.calls.Load(); n != distinct {
			t.Fatalf("upstream requests: %d, want %d", n, distinct)
		}
		cancel()
		synctest.Wait()
		if len(g.raw.flights.active) != 0 || g.Status().DNSUnavailable {
			t.Fatal("cancellation left work or changed upstream health")
		}
	})
}

func TestMaintenanceReplacementClosesBothDoHPools(t *testing.T) {
	// Leave an idle HTTP/2 tunnel on each endpoint. Replacing the lease must
	// close both even when the next lease allows the very same hostname.
	endpoint := func(primary bool) (*httptest.Server, <-chan struct{}) {
		closed := make(chan struct{}, 2)
		s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, err := io.ReadAll(r.Body)
			q := new(dns.Msg)
			if err != nil || q.Unpack(body) != nil || r.ProtoMajor != 2 {
				t.Error("invalid DoH request")
				w.WriteHeader(400)
				return
			}
			if primary {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			wire, _ := new(dns.Msg).SetReply(q).Pack()
			w.Write(wire)
		}))
		s.Config.ConnState = func(_ net.Conn, state http.ConnState) {
			if state == http.StateClosed {
				select {
				case closed <- struct{}{}:
				default:
				}
			}
		}
		s.EnableHTTP2 = true
		s.StartTLS()
		t.Cleanup(s.Close)
		return s, closed
	}
	primary, first := endpoint(true)
	backup, second := endpoint(false)
	proxy, hits := testProxy(t)
	cfg := DefaultConfig()
	cfg.ProxyURL, cfg.DNSURL = proxy.URL, primary.URL
	cfg.DNS = NewDNSOptions([]string{backup.URL}, nil, false)
	g, err := NewEgressGate(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer g.EndMaintenance("")
	begin := func() {
		t.Helper()
		if _, err := g.BeginMaintenance([]string{"deb.debian.org"}, time.Minute); err != nil {
			t.Fatal(err)
		}
		roots := primary.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs.Clone()
		roots.AddCert(backup.Certificate())
		g.maintenance.resolver.client.Transport.(*http.Transport).TLSClientConfig = &tls.Config{RootCAs: roots}
	}
	query := func(want int32) {
		t.Helper()
		if _, err := g.ExchangeDNS(t.Context(), new(dns.Msg).SetQuestion("deb.debian.org.", dns.TypeA)); err != nil || hits.Load() != want {
			t.Fatalf("maintenance failover: err=%v CONNECTs=%d want %d", err, hits.Load(), want)
		}
	}
	begin()
	query(2)
	begin()
	for i, ch := range []<-chan struct{}{first, second} {
		select {
		case <-ch:
		case <-time.After(3 * time.Second):
			t.Fatalf("old DoH endpoint %d still connected", i)
		}
	}
	query(4)
}

type orderedDoH struct {
	release chan struct{}
	failA   bool
	hits    atomic.Int32
}

func (s *orderedDoH) RoundTrip(r *http.Request) (*http.Response, error) {
	s.hits.Add(1)
	defer r.Body.Close()
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	q := new(dns.Msg)
	if err := q.Unpack(b); err != nil {
		return nil, err
	}
	a := q.Question[0].Name == "a.example."
	if a {
		select {
		case <-s.release:
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	}
	status := http.StatusOK
	if a == s.failA {
		status = http.StatusBadRequest
	}
	data, err := new(dns.Msg).SetReply(q).Pack()
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(data))}, nil
}

func TestDNSFlightObservationOrder(t *testing.T) {
	for _, tc := range []struct {
		name                      string
		failA, cancelFirst, skipB bool
	}{
		{name: "late failure", failA: true},
		{name: "late success"},
		{name: "late failure after cancellation", failA: true, cancelFirst: true},
		{name: "late success after cancellation", cancelFirst: true},
		{name: "surviving waiter reports original failure", failA: true, cancelFirst: true, skipB: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				g := fixtureGate(t)
				fixtureGrant(t, g)
				s := &orderedDoH{release: make(chan struct{}), failA: tc.failA}
				g.raw.client.Transport = s
				startA := func(ctx context.Context) <-chan error {
					done := make(chan error, 1)
					go func() { _, err := g.ExchangeDNS(ctx, new(dns.Msg).SetQuestion("a.example.", dns.TypeA)); done <- err }()
					synctest.Wait()
					return done
				}
				leader, cancel := context.WithCancel(t.Context())
				defer cancel()
				wantStart, wantFailure, wantHits := time.Now(), tc.failA, int32(1)
				first := startA(leader)
				time.Sleep(time.Millisecond)
				if !tc.skipB {
					wantStart, wantFailure, wantHits = time.Now(), !tc.failA, 2
					_, err := g.ExchangeDNS(t.Context(), new(dns.Msg).SetQuestion("b.example.", dns.TypeA))
					if (err != nil) != wantFailure || g.Status().DNSUnavailable != wantFailure || !g.lastDNSStart.Equal(wantStart) {
						t.Fatal("B did not establish the expected health observation")
					}
				}
				time.Sleep(time.Millisecond)
				second := startA(t.Context())
				if tc.cancelFirst {
					cancel()
					if err := <-first; err != context.Canceled {
						t.Fatalf("first waiter: %v", err)
					}
				}
				close(s.release)
				if !tc.cancelFirst && ((<-first) != nil) != tc.failA {
					t.Fatal("unexpected leader result")
				}
				if err := <-second; (err != nil) != tc.failA || err == context.Canceled {
					t.Fatalf("unexpected follower result: %v", err)
				}
				if s.hits.Load() != wantHits {
					t.Fatalf("got %d upstream calls, want %d", s.hits.Load(), wantHits)
				}
				if got := g.Status().DNSUnavailable; got != wantFailure || !g.lastDNSStart.Equal(wantStart) {
					t.Fatalf("DNSUnavailable=%v, want %v, start offset=%v", got, wantFailure, g.lastDNSStart.Sub(wantStart))
				}
			})
		})
	}
}
