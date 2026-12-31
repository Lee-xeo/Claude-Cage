package cage

import (
	"context"
	"sync"
	"time"

	"github.com/miekg/dns"
)

// One table per Egress. Only guest lookups with an explicit gate generation
// participate. Account requests also carry the specific revocable permit.
type dnsFlightKey struct {
	auth nodeDNSAuthorization
	wire string // complete packed query including EDNS and flags, ID already zeroed
}

type dnsFlight struct {
	started time.Time // Set once on admission, never when another waiter joins.
	done    chan struct{}
	cancel  context.CancelFunc
	waiters int
	reply   *dns.Msg
	err     error
}

type dnsFlights struct {
	mu     sync.Mutex
	active map[dnsFlightKey]*dnsFlight
}

func (d *dnsFlights) lookup(ctx context.Context, key dnsFlightKey, id uint16, exchange func(context.Context) (*dns.Msg, error)) (*dns.Msg, time.Time, error) {
	if err := ctx.Err(); err != nil {
		return nil, time.Time{}, err
	}
	d.mu.Lock()
	f := d.active[key]
	if f == nil {
		if d.active == nil {
			d.active = make(map[dnsFlightKey]*dnsFlight)
		}
		// Retain the dial authorization, but no individual waiter owns the
		// shared deadline. The last departing waiter cancels outstanding work.
		shared, cancel := context.WithCancel(context.WithoutCancel(ctx))
		f = &dnsFlight{started: time.Now(), done: make(chan struct{}), cancel: cancel}
		d.active[key] = f
		go func() {
			defer cancel()
			f.reply, f.err = exchange(shared)
			d.mu.Lock()
			if d.active[key] == f {
				delete(d.active, key)
			}
			close(f.done)
			d.mu.Unlock()
		}()
	}
	f.waiters++
	d.mu.Unlock()
	select {
	case <-ctx.Done():
		d.mu.Lock()
		f.waiters--
		if f.waiters == 0 && d.active[key] == f {
			delete(d.active, key)
			f.cancel()
		}
		d.mu.Unlock()
		return nil, time.Time{}, ctx.Err()
	case <-f.done:
		if err := ctx.Err(); err != nil {
			return nil, time.Time{}, err
		}
		if f.reply == nil {
			return nil, f.started, f.err
		}
		// FitReply may truncate the response independently for each guest.
		r := f.reply.Copy()
		r.Id = id
		return r, f.started, f.err
	}
}
