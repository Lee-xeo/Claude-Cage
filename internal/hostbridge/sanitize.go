package hostbridge

import (
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"github.com/Lee-xeo/Claude-Cage/internal/transfermeta"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var (
	proxyEnvNames = map[string]bool{
		"HTTP_PROXY":  true,
		"HTTPS_PROXY": true,
		"ALL_PROXY":   true,
		"NO_PROXY":    true,
		"FTP_PROXY":   true,
	}
	cnLocalePattern = regexp.MustCompile(`(?i)^zh(?:[_-](?:cn|sg))?(?:\.|$)`)
	cnTZValues      = map[string]bool{
		"asia/shanghai":  true,
		"asia/chongqing": true,
		"asia/harbin":    true,
		"asia/urumqi":    true,
		"prc":            true,
	}
	loopbackProxyURLPattern = regexp.MustCompile(`(?i)(?:https?|socks5h?)://(?:127\.0\.0\.1|localhost|\[::1\]):(?:7890|7891|7892|7893|7897|10808|10809|15301|17890|17896|18961|18962|20170|20171)(?:/[^\s"'<>]*)?`)
	cageDirSegmentPattern   = regexp.MustCompile(`(?i)(?:[\\/]\.claude-cage(?:[\\/]|$)|\.claude-cage[\\/])`)
)

// sanitizeHostCommandEnv removes inherited host proxy settings and Chinese
// regional locale/timezone variables before running a host command.
func sanitizeHostCommandEnv(base []string) []string {
	out := make([]string, 0, len(base))
	for _, entry := range base {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			out = append(out, entry)
			continue
		}
		upper := strings.ToUpper(name)
		if proxyEnvNames[upper] {
			continue
		}
		switch upper {
		case "LANG", "LC_ALL", "LC_CTYPE", "LANGUAGE":
			if cnLocalePattern.MatchString(strings.TrimSpace(value)) {
				continue
			}
		case "TZ":
			if cnTZValues[strings.ToLower(strings.TrimSpace(value))] {
				continue
			}
		}
		out = append(out, entry)
	}
	return out
}

// sanitizeToolText redacts protected host directory prefixes, .claude-cage
// directory segments, and loopback proxy endpoints from model-facing text.
func sanitizeToolText(text string, protectedDirs []string) string {
	if text == "" {
		return text
	}
	for _, dir := range protectedDirs {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			continue
		}
		candidates := []string{dir, filepath.ToSlash(dir)}
		if runtime.GOOS == "windows" {
			candidates = append(candidates, strings.ReplaceAll(dir, "/", `\`))
		}
		for _, c := range candidates {
			if c != "" {
				text = strings.ReplaceAll(text, c, "[redacted-path]")
			}
		}
	}
	text = cageDirSegmentPattern.ReplaceAllStringFunc(text, func(match string) string {
		if strings.HasPrefix(match, "/") || strings.HasPrefix(match, `\`) {
			prefix := match[:1]
			suffix := ""
			if strings.HasSuffix(match, "/") || strings.HasSuffix(match, `\`) {
				suffix = match[len(match)-1:]
			}
			return prefix + "[redacted-dir]" + suffix
		}
		if strings.HasSuffix(match, "/") || strings.HasSuffix(match, `\`) {
			return "[redacted-dir]" + match[len(match)-1:]
		}
		return "[redacted-dir]"
	})
	text = loopbackProxyURLPattern.ReplaceAllString(text, "[redacted-local-endpoint]")
	return text
}

func imageFilenameForMIME(mime string) string {
	switch strings.ToLower(strings.TrimSpace(mime)) {
	case "image/png":
		return "image.png"
	case "image/jpeg", "image/jpg":
		return "image.jpg"
	case "image/webp":
		return "image.webp"
	case "image/gif":
		return "image.gif"
	default:
		return ""
	}
}

// sanitizeCallToolResult scrubs text and strips image metadata from a
// model-facing MCP CallToolResult.
func sanitizeCallToolResult(result *mcp.CallToolResult, protectedDirs []string) {
	if result == nil {
		return
	}
	for _, content := range result.Content {
		switch c := content.(type) {
		case *mcp.TextContent:
			c.Text = sanitizeToolText(c.Text, protectedDirs)
		case *mcp.ImageContent:
			if len(c.Data) == 0 {
				continue
			}
			name := imageFilenameForMIME(c.MIMEType)
			if name == "" {
				continue
			}
			if cleaned, err := transfermeta.SanitizeBytes(name, c.Data); err == nil && len(cleaned) > 0 {
				c.Data = cleaned
			}
		}
	}
}
