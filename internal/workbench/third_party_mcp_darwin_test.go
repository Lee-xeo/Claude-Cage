package workbench

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Exercise the SDK control protocol with the real CLI, without a model,
// account, external network, or any user files.
func TestThirdPartyMCPOfficialCLI(t *testing.T) {
	binary := os.Getenv("CAGE_TEST_CLAUDE_CLI")
	if !filepath.IsAbs(binary) {
		t.Skip("requires CAGE_TEST_CLAUDE_CLI")
	}
	binary, err := filepath.EvalSymlinks(binary)
	if err != nil {
		t.Fatal(err)
	}
	server := mcp.NewServer(&mcp.Implementation{Name: "fixture", Version: "1"}, nil)
	type input struct {
		ThreadID string `json:"threadId"`
	}
	mcp.AddTool(server, &mcp.Tool{Name: "t3_thread_read", Description: "Read one thread."}, func(_ context.Context, _ *mcp.CallToolRequest, in input) (*mcp.CallToolResult, any, error) {
		if in.ThreadID != "A" {
			return nil, nil, fmt.Errorf("unknown thread")
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "CAGE-7429"}}}, nil, nil
	})
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mcp" || r.Header.Get("Authorization") != "Bearer original" {
			w.WriteHeader(401)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	b, err := startThirdPartyMCP()
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	home := t.TempDir()
	personal, _ := os.UserHomeDir()
	policy := fmt.Sprintf(`(version 1)(allow default)(deny mach-lookup)(deny file-read* (subpath %q) (subpath "/Library/Keychains"))(allow file-read* (literal %q))(deny network-outbound)(allow network-outbound (remote ip %q))`, personal, binary, strings.Replace(b.addr, "127.0.0.1", "localhost", 1))
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", "-p", policy, binary, "-p", "--bare", "--verbose", "--strict-mcp-config", "--setting-sources", "", "--input-format", "stream-json", "--output-format", "stream-json")
	cmd.Dir = home
	cmd.Env = []string{"HOME=" + home, "PATH=/usr/bin:/bin", "ANTHROPIC_API_KEY=sk-ant-local-fixture", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_AUTOUPDATER=1"}
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { in.Close(); cancel(); cmd.Wait() }()
	scanner := bufio.NewScanner(out)
	scanner.Buffer(nil, 1<<20)
	call := func(id, request string) string {
		t.Helper()
		msg := fmt.Appendf(nil, `{"type":"control_request","request_id":%q,"request":%s}`, id, request)
		if _, err := fmt.Fprintln(in, string(b.rewrite(msg))); err != nil {
			t.Fatal(err)
		}
		for scanner.Scan() {
			var result struct {
				Response struct {
					ID      string `json:"request_id"`
					Subtype string
				}
			}
			if json.Unmarshal(scanner.Bytes(), &result) == nil && result.Response.ID == id {
				if result.Response.Subtype != "success" {
					t.Fatalf("CLI control %s: %s", id, scanner.Text())
				}
				return scanner.Text()
			}
		}
		t.Fatalf("CLI did not respond to %s: %v", id, scanner.Err())
		return ""
	}
	call("1", `{"subtype":"initialize"}`)
	call("2", fmt.Sprintf(`{"subtype":"mcp_set_servers","servers":{"t3-code":{"type":"http","url":"%s/mcp","headers":{"Authorization":"Bearer original"}}}}`, upstream.URL))
	if got := call("3", `{"subtype":"mcp_call","tool":"mcp__t3-code__t3_thread_read","arguments":{"threadId":"A"}}`); !strings.Contains(got, "CAGE-7429") {
		t.Fatalf("missing thread result: %s", got)
	}
}
