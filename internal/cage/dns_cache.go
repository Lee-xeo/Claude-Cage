package cage

import (
	"strings"
	"sync"
	"time"

	"github.com/miekg/dns"
)

const (
	dnsCacheMaxEntries    = 1024
	dnsCacheMinFreshTTL   = 10 * time.Second
	dnsCacheMaxFreshTTL   = 300 * time.Second
	dnsCacheStaleWindow   = time.Hour
	dnsCacheStaleReplyTTL = 15 // seconds
)

type dnsCacheKey struct {
	name   string
	qtype  uint16
	qclass uint16
}

type dnsCacheEntry struct {
	reply      *dns.Msg
	storedAt   time.Time
	freshUntil time.Time
	staleUntil time.Time
}

// optimisticDNSCache holds positive DNS answers scoped strictly to one active
// egress-gate epoch. Any transition (lease expiry, revocation, fault drill, or
// config reload) calls clear(), so stale records can never outlive a lease.
type optimisticDNSCache struct {
	mu       sync.Mutex
	entries  map[dnsCacheKey]dnsCacheEntry
	inflight map[dnsCacheKey]bool
}

func newOptimisticDNSCache() *optimisticDNSCache {
	return &optimisticDNSCache{
		entries:  make(map[dnsCacheKey]dnsCacheEntry),
		inflight: make(map[dnsCacheKey]bool),
	}
}

func singleQuestionKey(q *dns.Msg) (dnsCacheKey, bool) {
	if q == nil || len(q.Question) != 1 {
		return dnsCacheKey{}, false
	}
	question := q.Question[0]
	if question.Name == "" {
		return dnsCacheKey{}, false
	}
	return dnsCacheKey{
		name:   strings.ToLower(question.Name),
		qtype:  question.Qtype,
		qclass: question.Qclass,
	}, true
}

func minAnswerTTL(reply *dns.Msg) time.Duration {
	if reply == nil || len(reply.Answer) == 0 {
		return dnsCacheMinFreshTTL
	}
	minSec := uint32(dnsCacheMaxFreshTTL / time.Second)
	for _, rr := range reply.Answer {
		if h := rr.Header(); h != nil && h.Ttl < minSec {
			minSec = h.Ttl
		}
	}
	ttl := time.Duration(minSec) * time.Second
	if ttl < dnsCacheMinFreshTTL {
		return dnsCacheMinFreshTTL
	}
	if ttl > dnsCacheMaxFreshTTL {
		return dnsCacheMaxFreshTTL
	}
	return ttl
}

func cloneReplyWithTTL(src *dns.Msg, queryID uint16, ttl uint32) *dns.Msg {
	cp := src.Copy()
	cp.Id = queryID
	for _, rr := range cp.Answer {
		if h := rr.Header(); h != nil {
			h.Ttl = ttl
		}
	}
	return cp
}

func (c *optimisticDNSCache) lookup(q *dns.Msg, now time.Time) (reply *dns.Msg, fresh bool, stale bool) {
	if c == nil {
		return nil, false, false
	}
	key, ok := singleQuestionKey(q)
	if !ok {
		return nil, false, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, exists := c.entries[key]
	if !exists {
		return nil, false, false
	}
	if now.Before(entry.freshUntil) {
		rem := uint32(entry.freshUntil.Sub(now) / time.Second)
		if rem < 1 {
			rem = 1
		}
		return cloneReplyWithTTL(entry.reply, q.Id, rem), true, false
	}
	if now.Before(entry.staleUntil) {
		return cloneReplyWithTTL(entry.reply, q.Id, dnsCacheStaleReplyTTL), false, true
	}
	delete(c.entries, key)
	return nil, false, false
}

func (c *optimisticDNSCache) store(q, reply *dns.Msg, now time.Time) {
	if c == nil || reply == nil || reply.Rcode != dns.RcodeSuccess || len(reply.Answer) == 0 {
		return
	}
	key, ok := singleQuestionKey(q)
	if !ok {
		return
	}
	ttl := minAnswerTTL(reply)
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.entries) >= dnsCacheMaxEntries {
		var oldestKey dnsCacheKey
		var oldestTime time.Time
		first := true
		for k, v := range c.entries {
			if first || v.storedAt.Before(oldestTime) {
				oldestKey = k
				oldestTime = v.storedAt
				first = false
			}
		}
		if !first {
			delete(c.entries, oldestKey)
		}
	}
	c.entries[key] = dnsCacheEntry{
		reply:      reply.Copy(),
		storedAt:   now,
		freshUntil: now.Add(ttl),
		staleUntil: now.Add(ttl + dnsCacheStaleWindow),
	}
}

func (c *optimisticDNSCache) claimRefresh(q *dns.Msg) (release func(), ok bool) {
	if c == nil {
		return nil, false
	}
	key, valid := singleQuestionKey(q)
	if !valid {
		return nil, false
	}
	c.mu.Lock()
	if c.inflight[key] {
		c.mu.Unlock()
		return nil, false
	}
	c.inflight[key] = true
	c.mu.Unlock()
	return func() {
		c.mu.Lock()
		delete(c.inflight, key)
		c.mu.Unlock()
	}, true
}

func (c *optimisticDNSCache) clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	clear(c.entries)
	clear(c.inflight)
	c.mu.Unlock()
}
