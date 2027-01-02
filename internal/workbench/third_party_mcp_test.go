package workbench

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mcpFixtureBridge(t *testing.T) *thirdPartyMCP {
	t.Helper()
	b, err := startThirdPartyMCP()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(b.close)
	return b
}

func registerTestMCP(t *testing.T, b *thirdPartyMCP, endpoint string, initial bool) string {
	t.Helper()
	subtype, field := "mcp_set_servers", "servers"
	if initial {
		subtype, field = "initialize", "mcpServers"
	}
	msg := fmt.Appendf(nil, `{"type":"control_request","request_id":"id","request":{"subtype":%q,"%s":{"tool":{"type":"http","url":%q,"timeout":123,"headers":{"Authorization":"Bearer original"}}}}}`, subtype, field, endpoint)
	changed := b.rewrite(msg)
	var result struct{ Request map[string]json.RawMessage }
	var servers map[string]struct {
		URL     string
		Headers map[string]string
		Timeout int
	}
	if json.Unmarshal(changed, &result) != nil || json.Unmarshal(result.Request[field], &servers) != nil || strings.Contains(string(changed), "original") {
		t.Fatal("registration leaked credentials or corrupted SDK message")
	}
	tool := servers["tool"]
	if tool.Timeout != 123 || tool.URL != "http://"+b.addr+"/mcp" || tool.Headers["Authorization"] == "" {
		t.Fatal("invalid registration")
	}
	return tool.Headers["Authorization"]
}

func TestThirdPartyMCPIsolation(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer original" || r.Header.Get("Cookie") != "" || r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Mcp-Session-Id") != "123" {
			t.Error("incorrect upstream headers")
		}
		if r.URL.Path == "/mcp" {
			http.Redirect(w, r, "/admin", 307)
			return
		}
		if r.URL.Path != "/mcp/up/playwright-edge" {
			t.Error("unexpected destination")
		}
		w.Header().Set("Mcp-Session-Id", "abc")
		w.Header().Set("Set-Cookie", "session=private")
		io.WriteString(w, "ok")
	}))
	defer server.Close()
	a, b := mcpFixtureBridge(t), mcpFixtureBridge(t)
	auth := registerTestMCP(t, a, server.URL+"/mcp/up/playwright-edge", true)
	second := registerTestMCP(t, b, server.URL+"/mcp", false)
	check := func(b *thirdPartyMCP, key, path string, status int) {
		t.Helper()
		req, _ := http.NewRequestWithContext(t.Context(), "POST", "http://"+b.addr+path, strings.NewReader(`{"jsonrpc":"2.0","method":"tools/list","id":1}`))
		req.Header.Set("Authorization", key)
		req.Header.Set("Cookie", "private")
		req.Header.Set("X-Forwarded-For", "invalid")
		req.Header.Set("Mcp-Session-Id", "123")
		req.Header.Set("Content-Type", "application/json")
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, _ := io.ReadAll(res.Body)
		if res.StatusCode != status || res.Header.Get("Set-Cookie") != "" || res.Header.Get("Location") != "" || (status == 200 && (string(data) != "ok" || res.Header.Get("Mcp-Session-Id") != "abc")) {
			t.Fatalf("unexpected response %d", res.StatusCode)
		}
	}
	check(a, second, "/mcp", 403)
	check(b, auth, "/mcp", 403)
	check(a, "Bearer original", "/mcp", 403)
	check(a, auth, "/admin", 403)
	check(a, auth, "/mcp?url=other", 403)
	check(a, auth, "/mcp", 200)
	check(b, second, "/mcp", 502)
	b.rewrite([]byte(`{"type":"control_request","request":{"subtype":"mcp_set_servers","servers":{}}}`))
	check(b, second, "/mcp", 403)
	replaced := registerTestMCP(t, b, server.URL+"/mcp", false)
	b.revoke()
	check(b, replaced, "/mcp", 403)
	late := b.rewrite([]byte(`{"type":"control_request","request":{"subtype":"mcp_set_servers","servers":{"tool":{"type":"http","url":"http://127.0.0.1:3773/mcp","headers":{"Authorization":"Bearer late"}}}}}`))
	if strings.Contains(string(late), "Bearer") || !strings.Contains(string(late), `"servers":{}`) {
		t.Fatal("late registration after revocation")
	}
	if calls.Load() != 2 {
		t.Fatalf("unexpected upstream requests: %d", calls.Load())
	}
	a.close()
	if conn, err := net.DialTimeout("tcp", a.addr, time.Second); err == nil {
		conn.Close()
		t.Fatal("listener survived exit")
	}
}

func TestThirdPartyMCPOnlyExplicitLoopback(t *testing.T) {
	for _, url := range []string{"http://localhost:1234/mcp", "http://[::1%25en0]:12/mcp", "http://0.0.0.0:3773/mcp", "http://127.0.0.1:1@host:3773/mcp", "http://192.168.1.1:1/mcp", "http://127.0.0.1:1/mcp/up/..", "http://127.0.0.1:1/mcp%2fup%2ftest", "http://127.0.0.1:1/admin", "http://127.0.0.1:1/mcp#x", "http://127.0.0.1:1/mcp?q=x"} {
		if localMCPDestination(url) {
			t.Errorf("accepted %s", url)
		}
	}
	if !localMCPDestination("http://[::1]:3773/mcp") {
		t.Fatal("IPv6 loopback rejected")
	}
}

func TestThirdPartyMCPRevokesActiveStream(t *testing.T) {
	s := testServer(t)
	stopped := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(stopped)
	}))
	defer server.Close()
	b := mcpFixtureBridge(t)
	defer b.close()
	s.registerCLIUse(&hostCLIUse{mcp: b})
	auth := registerTestMCP(t, b, server.URL+"/mcp", false)
	req, _ := http.NewRequestWithContext(t.Context(), "GET", "http://"+b.addr+"/mcp", nil)
	req.Header.Set("Authorization", auth)
	client := server.Client()
	client.Timeout = 5 * time.Second
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if _, err = io.ReadFull(resp.Body, make([]byte, len("data: first\n\n"))); err != nil {
		t.Fatal(err)
	}
	if w := desktopRequestForTest(s, "POST", "/api/third-party", []byte(`{"enabled":false}`)); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	select {
	case <-stopped:
	case <-time.After(3 * time.Second):
		t.Fatal("stream survived revocation")
	}
}
