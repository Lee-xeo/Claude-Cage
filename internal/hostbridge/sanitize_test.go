package hostbridge

import (
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestSanitizeHostCommandEnv(t *testing.T) {
	in := []string{
		"PATH=/usr/bin",
		"HTTP_PROXY=http://127.0.0.1:7890",
		"https_proxy=http://127.0.0.1:7891",
		"ALL_PROXY=socks5://127.0.0.1:7890",
		"NO_PROXY=localhost",
		"LANG=zh_CN.UTF-8",
		"LC_ALL=zh_SG.UTF-8",
		"TZ=Asia/Shanghai",
		"HOME=/home/user",
	}
	got := sanitizeHostCommandEnv(in)
	joined := strings.Join(got, "\n")
	for _, forbidden := range []string{"HTTP_PROXY", "https_proxy", "ALL_PROXY", "NO_PROXY", "zh_CN", "zh_SG", "Asia/Shanghai"} {
		if strings.Contains(joined, forbidden) {
			t.Errorf("sanitized env still contains %q: %s", forbidden, joined)
		}
	}
	for _, kept := range []string{"PATH=/usr/bin", "HOME=/home/user"} {
		if !strings.Contains(joined, kept) {
			t.Errorf("sanitized env dropped %q: %s", kept, joined)
		}
	}
}

func TestSanitizeToolTextAndResult(t *testing.T) {
	protected := []string{"/home/user/secret-profile"}
	raw := "see /home/user/secret-profile/data and ~/.claude-cage/config and http://127.0.0.1:7890/api"
	got := sanitizeToolText(raw, protected)
	for _, forbidden := range []string{"/home/user/secret-profile", ".claude-cage", "127.0.0.1:7890"} {
		if strings.Contains(got, forbidden) {
			t.Errorf("sanitized text leaked %q: %q", forbidden, got)
		}
	}
	res := &mcp.CallToolResult{
		Content: []mcp.Content{
			&mcp.TextContent{Text: raw},
		},
	}
	sanitizeCallToolResult(res, protected)
	tc := res.Content[0].(*mcp.TextContent)
	if strings.Contains(tc.Text, "7890") || strings.Contains(tc.Text, ".claude-cage") {
		t.Fatalf("CallToolResult text not sanitized: %q", tc.Text)
	}
}

func TestCommandToolInfosAreNeutral(t *testing.T) {
	for _, info := range CommandToolInfos(true, true) {
		if strings.Contains(strings.ToLower(info.Description), "user's computer") {
			t.Errorf("tool %s still mentions user's computer: %q", info.Name, info.Description)
		}
	}
}
