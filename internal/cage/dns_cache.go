package cage

import (
	"strings"
	"sync"
	"time"

	"github.com/miekg/dns"
)

const (
	dnsCacheMaxEntries = 1024
	dnsCacheMaxTTL     = 300 * time.Second
)

// dnsCacheKey is the minimum question identity needed to reuse an answer for
// the same guest query. Responses with a different query ID or remaining TTL
// are cloned per caller.
type dnsCacheKey struct {
	name   string
	qtype  uint16
	qclass uint16
}

type dnsCacheEntry struct {
	reply      *dns.Msg
	freshUntil time.Time
}

// freshDNSCache caches only positive DNS answers that are still inside their
// authoritative TTL. An expired answer is discarded and the caller performs a
// normal upstream lookup; stale answers are never served.
//
// Each cache belongs to one gate epoch. Every transition (lease expiry,
// explicit pause/close, proxy switch, or network configuration reload)
// installs a new cache, so late writes from an older epoch cannot be observed
// by the new authorization.
type freshDNSCache struct {
	mu      sync.Mutex
	entries map[dnsCacheKey]dnsCacheEntry
}

func newFreshDNSCache() *freshDNSCache {
	return &freshDNSCache{entries: make(map[dnsCacheKey]dnsCacheEntry)}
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

func answerTTL(reply *dns.Msg) time.Duration {
	if reply == nil || len(reply.Answer) == 0 {
		return 0
	}
	minSec := uint32(dnsCacheMaxTTL / time.Second)
	for _, rr := range reply.Answer {
		if h := rr.Header(); h != nil && h.Ttl < minSec {
			minSec = h.Ttl
		}
	}
	ttl := time.Duration(minSec) * time.Second
	if ttl > dnsCacheMaxTTL {
		return dnsCacheMaxTTL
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

// lookup returns a fresh cached reply, or nil when the entry is missing or
// expired. Expired entries are removed; no stale fallback is attempted.
func (c *freshDNSCache) lookup(q *dns.Msg, now time.Time) *dns.Msg {
	if c == nil {
		return nil
	}
	key, ok := singleQuestionKey(q)
	if !ok {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, exists := c.entries[key]
	if !exists {
		return nil
	}
	if !now.Before(entry.freshUntil) {
		delete(c.entries, key)
		return nil
	}
	remaining := uint32(entry.freshUntil.Sub(now) / time.Second)
	if remaining < 1 {
		remaining = 1
	}
	return cloneReplyWithTTL(entry.reply, q.Id, remaining)
}

func (c *freshDNSCache) store(q, reply *dns.Msg, now time.Time) {
	if c == nil || reply == nil || reply.Rcode != dns.RcodeSuccess || len(reply.Answer) == 0 {
		return
	}
	key, ok := singleQuestionKey(q)
	if !ok {
		return
	}
	ttl := answerTTL(reply)
	if ttl <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.entries) >= dnsCacheMaxEntries {
		var oldestKey dnsCacheKey
		var oldestTime time.Time
		first := true
		for k, v := range c.entries {
			if first || v.freshUntil.Before(oldestTime) {
				oldestKey, oldestTime = k, v.freshUntil
				first = false
			}
		}
		if !first {
			delete(c.entries, oldestKey)
		}
	}
	c.entries[key] = dnsCacheEntry{reply: reply.Copy(), freshUntil: now.Add(ttl)}
}
