package workbench

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

// A single launch owns the listener and its SSH reverse forward. Only the
// local launcher's control stream can add routes. Never interpret a URL,
// destination header or original provider credential from the environment.
type thirdPartyMCP struct {
	addr      string
	server    http.Server
	transport http.Transport
	mu        sync.Mutex
	routes    map[string]*localMCPRoute // server name -> credential pair
}

type localMCPRoute struct {
	target, authorization, local string
	dynamic                      bool
	ctx                          context.Context
	cancel                       context.CancelFunc
}

func startThirdPartyMCP() (*thirdPartyMCP, error) {
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	b := &thirdPartyMCP{addr: ln.Addr().String(), routes: make(map[string]*localMCPRoute)}
	b.server.Handler = b
	b.server.ReadHeaderTimeout = 5 * time.Second
	b.server.IdleTimeout = 60 * time.Second
	go b.server.Serve(ln)
	return b, nil
}

// Keep the port reserved until SSH exits, even after revocation. Otherwise
// an unrelated process could inherit a still-forwarded address.
func (b *thirdPartyMCP) revoke() {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, r := range b.routes {
		r.cancel()
	}
	b.routes = nil
	b.transport.CloseIdleConnections()
}

func (b *thirdPartyMCP) close() {
	b.revoke()
	_ = b.server.Close()
}

var localMCPPath = regexp.MustCompile(`^/mcp(/up/[a-zA-Z0-9_-]+)?$`)

func localMCPDestination(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" || u.User != nil || raw != "http://"+u.Host+u.Path || !localMCPPath.MatchString(u.Path) {
		return false
	}
	host, err := netip.ParseAddrPort(u.Host)
	return err == nil && host.Port() != 0 && (u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")
}

type mcpObject = map[string]json.RawMessage

func localMCPConfig(server mcpObject) (target, auth string, ok bool) {
	var headers map[string]string
	if string(server["type"]) != `"http"` || json.Unmarshal(server["url"], &target) != nil ||
		!localMCPDestination(target) || json.Unmarshal(server["headers"], &headers) != nil || len(headers) != 1 {
		return "", "", false
	}
	for key, value := range headers {
		if strings.EqualFold(key, "Authorization") {
			auth = value
		}
	}
	token, bearer := strings.CutPrefix(auth, "Bearer ")
	return target, auth, bearer && token != "" && !strings.ContainsAny(token, " \t\r\n")
}

// The SDK puts some servers in initialize and registers the rest after
// startup. mcp_set_servers replaces the dynamic set, including on removal.
func (b *thirdPartyMCP) rewrite(line []byte) []byte {
	if !bytes.Contains(line, []byte("control_request")) {
		return line
	}
	var msg, request, servers mcpObject
	if json.Unmarshal(line, &msg) != nil || string(msg["type"]) != `"control_request"` || json.Unmarshal(msg["request"], &request) != nil {
		return line
	}
	var field string
	switch string(request["subtype"]) {
	case `"initialize"`:
		field = "mcpServers"
	case `"mcp_set_servers"`:
		field = "servers"
	default:
		return line
	}
	if json.Unmarshal(request[field], &servers) != nil || servers == nil {
		return line
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	changed := false
	for name, prev := range b.routes {
		if _, ok := servers[name]; !ok && prev.dynamic && field == "servers" {
			prev.cancel()
			delete(b.routes, name)
		}
	}
	for name, raw := range servers {
		var server mcpObject
		if json.Unmarshal(raw, &server) != nil {
			server = nil
		}
		target, auth, valid := localMCPConfig(server)
		route := b.routes[name]
		if route != nil && (!valid || route.target != target || route.authorization != auth) {
			route.cancel()
			delete(b.routes, name)
			route = nil
		}
		if !valid {
			continue
		}
		if b.routes == nil {
			// Closed by the user. Never forward the original credential
			// even if the launcher registers more tools before exiting.
			delete(servers, name)
			changed = true
			continue
		}
		if route == nil {
			ctx, cancel := context.WithCancel(context.Background())
			route = &localMCPRoute{target: target, authorization: auth, local: "Bearer " + randomToken(), ctx: ctx, cancel: cancel}
			b.routes[name] = route
		}
		route.dynamic = field == "servers"
		server["url"], _ = json.Marshal("http://" + b.addr + "/mcp")
		server["headers"], _ = json.Marshal(map[string]string{"Authorization": route.local})
		servers[name], _ = json.Marshal(server)
		changed = true
	}
	if !changed {
		return line
	}
	request[field], _ = json.Marshal(servers)
	msg["request"], _ = json.Marshal(request)
	out, _ := json.Marshal(msg)
	return out
}

func (b *thirdPartyMCP) lookup(auth string) *localMCPRoute {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, route := range b.routes {
		if route.local == auth {
			return route
		}
	}
	return nil
}

func (b *thirdPartyMCP) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	route := b.lookup(r.Header.Get("Authorization"))
	if route == nil || r.RequestURI != "/mcp" || r.Host != b.addr || r.Header.Get("Origin") != "" ||
		(r.Method != "POST" && r.Method != "GET" && r.Method != "DELETE") {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if r.Method == "POST" {
		if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
			w.WriteHeader(http.StatusUnsupportedMediaType)
			return
		}
	} else if r.ContentLength != 0 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	stop := context.AfterFunc(route.ctx, cancel)
	defer stop()
	if route.ctx.Err() != nil {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	req, err := http.NewRequestWithContext(ctx, r.Method, route.target, r.Body)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	req.ContentLength = r.ContentLength
	for _, key := range []string{"Accept", "Content-Type", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-Id"} {
		if v := r.Header.Get(key); v != "" {
			req.Header.Set(key, v)
		}
	}
	req.Header.Set("Authorization", route.authorization)
	req.Header.Set("User-Agent", "")
	// No environment proxy, redirect following, upstream cookies or upgrades.
	resp, err := b.transport.RoundTrip(req)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || (resp.StatusCode >= 300 && resp.StatusCode < 400) {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	for _, key := range []string{"Content-Type", "Mcp-Session-Id", "Mcp-Protocol-Version", "Retry-After"} {
		if v := resp.Header.Get(key); v != "" {
			w.Header().Set(key, v)
		}
	}
	w.WriteHeader(resp.StatusCode)
	if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		f := w.(http.Flusher)
		f.Flush()
		buf := make([]byte, 32<<10)
		for {
			n, err := resp.Body.Read(buf)
			if n > 0 {
				if _, e := w.Write(buf[:n]); e != nil {
					return
				}
				f.Flush()
			}
			if err != nil {
				return
			}
		}
	}
	_, _ = io.Copy(w, resp.Body)
}

// SDK input is newline-delimited. WebSocket chunks may split a control
// message anywhere, and the rewritten line may span several guest frames.
// Acknowledge the launcher once per input chunk, the supervisor once per frame.
func (b *thirdPartyMCP) pipe(ctx context.Context, c *hostCLIConn, input <-chan []byte, ack <-chan struct{}, write func([]byte) error) {
	var pending []byte
	send := func(data []byte) bool {
		for len(data) > 0 {
			n := min(len(data), 256<<10)
			if write(data[:n]) != nil {
				return false
			}
			select {
			case <-ctx.Done():
				return false
			case <-ack:
			}
			data = data[n:]
		}
		return true
	}
	for data := range input {
		if data == nil {
			if send(b.rewrite(pending)) {
				_ = write(nil)
			}
			return
		}
		for len(data) > 0 {
			line, tail, ok := bytes.Cut(data, []byte{'\n'})
			pending = append(pending, line...)
			if len(pending) > 32<<20 {
				_ = c.Close()
				return
			}
			if !ok {
				break
			}
			if !send(append(b.rewrite(pending), '\n')) {
				return
			}
			pending = nil
			data = tail
		}
		if c.event(hostCLIEvent{Type: "input-ack"}) != nil {
			_ = c.Close()
			return
		}
	}
}
