package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
	"unicode"

	"github.com/Lee-xeo/Claude-Cage/internal/appupdate"
	"github.com/Lee-xeo/Claude-Cage/internal/uilocale"
)

func originalUpdateText(s string) string { return s }

func TestHostUpdateCheckReportsLocalRetryTime(t *testing.T) {
	cause := errors.New("更新源请求受限，请稍后重试")
	at := time.Date(2026, time.January, 10, 11, 12, 13, 0, time.UTC)
	err := hostCheckError(appupdate.State{RetryAt: at.Format(time.RFC3339)}, cause, originalUpdateText)
	if !errors.Is(err, cause) || !strings.Contains(err.Error(), at.Local().Format(time.DateTime)) ||
		!strings.Contains(err.Error(), "https://github.com/Lee-xeo/Claude-Cage/releases") {
		t.Fatalf("missing retry time or release page: %v", err)
	}
	if got := hostCheckError(appupdate.State{}, cause, originalUpdateText); got != cause {
		t.Fatalf("unrelated failure: %v", got)
	}
}

func TestHostUpdateLanguage(t *testing.T) {
	dir := t.TempDir()
	data, err := os.ReadFile(filepath.Join("..", "..", "internal", "uilocale", "languages.json"))
	if err != nil {
		t.Fatal(err)
	}
	var languages []struct{ ID string }
	if err := json.Unmarshal(data, &languages); err != nil {
		t.Fatal(err)
	}

	// The confirmation prompts and status lines are rendered at the CLI boundary.
	// Keep every format token, including the wrapped error and both version numbers.
	var sources []string
	literal := regexp.MustCompile(`(?:text|errors\.New)\("([^"]*[\p{Han}][^"]*)"\)`)
	for _, name := range []string{"update.go", "update_linux.go", "update_native.go", "update_unsupported.go", "../../internal/appupdate/package_linux.go"} {
		body, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		for _, match := range literal.FindAllSubmatch(body, -1) {
			sources = append(sources, string(match[1]))
		}
	}
	if len(sources) < 35 {
		t.Fatal("missing update messages")
	}
	for _, lang := range languages {
		t.Run(lang.ID, func(t *testing.T) {
			body, _ := json.Marshal(uilocale.Preference{Language: lang.ID})
			if err := os.WriteFile(filepath.Join(dir, uilocale.PreferenceFile), body, 0600); err != nil {
				t.Fatal(err)
			}
			text := hostUpdateText(dir)
			var catalog map[string]string
			if lang.ID != uilocale.Default {
				var err error
				if catalog, err = readUpdateMessages(lang.ID); err != nil {
					t.Fatal(err)
				}
			}
			for _, source := range sources {
				if lang.ID != uilocale.Default && strings.TrimSpace(catalog[source]) == "" {
					t.Errorf("missing CLI translation for %q", source)
				}
				got := text(source)
				if lang.ID == uilocale.Default && got != source || !strings.HasPrefix(lang.ID, "zh-") && strings.IndexFunc(got, func(r rune) bool { return unicode.Is(unicode.Han, r) }) >= 0 {
					t.Fatalf("unexpected translation for %q: %q", source, got)
				}
			}
			var out bytes.Buffer
			report := hostUpdateProgress(&out, text)
			state := appupdate.State{Phase: "checking", Message: "正在检查更新"}
			report(state)
			state = appupdate.State{Phase: "downloading", Message: "连接中断，正在从已下载的位置继续", ReceivedBytes: 44, TotalBytes: 100}
			report(state)
			report(state)
			report(appupdate.State{Phase: "verifying", Message: "unrecognized\x1b"})
			want := text("正在检查更新") + "\n" + text(state.Message) + " 40%\nunrecognized\n"
			if out.String() != want {
				t.Fatalf("progress = %q, want %q", out.String(), want)
			}
			if lang.ID != uilocale.Default && (text(state.Message) == state.Message || text("正在检查更新") == "正在检查更新") {
				t.Fatalf("missing checking or resume translation: %s", out.String())
			}
			cause := errors.New("更新源请求受限，请稍后重试")
			got := hostCheckError(appupdate.State{RetryAt: "2026-01-10T11:12:13Z"}, text.DisplayError(cause), text)
			if !errors.Is(got, cause) || strings.Contains(got.Error(), "%!") || !strings.Contains(got.Error(), text(cause.Error())) || !strings.Contains(got.Error(), "https://github.com/Lee-xeo/Claude-Cage/releases") {
				t.Fatalf("lost update cause or release URL: %v", got)
			}
			for _, diagnostic := range []struct{ source, token string }{
				{"更新源返回 HTTP 503，请稍后重试", "HTTP 503"},
				{"连接应用更新源失败：程序提前结束（退出码 127），未返回可识别的原因。请检查主机网络与系统代理；主机连接失败时还会尝试 Cage 所选代理。恢复网络后可重新检测更新。", "127"},
				{"上一次安装或更新尚未完成恢复，本次更新未开始，原应用未改动。请先处理 C:\\Cage test\\{1}%s.json 中记录的目录", "C:\\Cage test\\{1}%s.json"},
				{"安装文件保留未完成：random\nraw {0}", "random\nraw {0}"},
				{"环境仍在运行。保存工作后运行 cage stop，再重试 cage update。", "cage update"},
				{"主机网络无法连接更新源，Cage 代理也不可用：Cage 所选代理未运行", "Cage"},
				{"连接应用更新源失败：等待响应超时。请检查主机网络与系统代理；主机连接失败时还会尝试 Cage 所选代理。恢复网络后可重新检测更新。", text("等待响应超时")},
				{"请保存文件后确认停止环境并安装更新。终端任务会结束，项目和登录状态会保留。当前原因：仍有终端会话在运行。。保存工作后运行 cage stop，再重试 cage update。", "cage stop"},
				{"当前 macOS 应用没有可验证的 Apple 开发者签名（状态码 -67062），无法自动安装更新", "-67062"},
				{"更新应用的 Apple 签名无效或发布者不匹配（Cage.app，状态码 -67050）", "Cage.app"},
				{"Windows 无法验证安装包签名（0x800B0109）；原应用已保留。请确认系统证书信任状态。", "0x800B0109"},
				{"当前 Windows 程序签名无法验证（0x800B0109）。", "0x800B0109"},
			} {
				got := text.DisplayError(errors.New(diagnostic.source)).Error()
				if !strings.Contains(got, diagnostic.token) || strings.Contains(got, "%!") ||
					lang.ID == uilocale.Default && got != diagnostic.source ||
					!strings.HasPrefix(lang.ID, "zh-") && strings.IndexFunc(got, func(r rune) bool { return unicode.Is(unicode.Han, r) }) >= 0 {
					t.Errorf("update diagnostic %q became %q", diagnostic.source, got)
				}
			}
			unknown := errors.New("unexpected — 未知")
			if text.DisplayError(unknown) != unknown || text.DisplayError(nil) != nil {
				t.Fatal("changed unrelated error")
			}
		})
	}
}

func TestHostUpdateCatalogs(t *testing.T) {
	entries, err := updateCatalogs.ReadDir("update_messages")
	if err != nil || len(entries) == 0 {
		t.Fatalf("cannot list CLI update catalogs: %v", err)
	}
	var reference map[string]string
	verbs := regexp.MustCompile(`%[sw]`)
	for _, entry := range entries {
		id := strings.TrimSuffix(entry.Name(), ".json")
		if !uilocale.Valid(id) || id == uilocale.Default || id == uilocale.System {
			t.Errorf("unexpected CLI catalog: %s", id)
		}
		catalog, err := readUpdateMessages(id)
		if err != nil {
			t.Fatal(err)
		}
		if reference == nil {
			reference = catalog
		}
		if len(catalog) != len(reference) {
			t.Errorf("%s has %d messages, want %d", id, len(catalog), len(reference))
		}
		for source, value := range catalog {
			if _, ok := reference[source]; !ok || strings.TrimSpace(value) == "" || strings.ContainsFunc(value, unicode.IsControl) {
				t.Errorf("%s: unexpected or invalid translation for %q", id, source)
			}
			if !strings.HasPrefix(id, "zh-") && strings.ContainsFunc(value, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
				t.Errorf("%s: untranslated text in %q", id, value)
			}
			for _, token := range []string{"--yes", "--check", "cage update", "cage stop", "cage version", "sudo", "dpkg", "APT", "claude-cage", "SHA-256", ".deb"} {
				if strings.Count(source, token) != strings.Count(value, token) {
					t.Errorf("%s: %q changed in %q", id, token, value)
				}
			}
			// Render distinct sample arguments. Future languages may reorder
			// fields with indexed verbs but must preserve wrapped errors.
			var args []any
			var cause error
			for i, verb := range verbs.FindAllString(source, -1) {
				detail := fmt.Sprintf("arg-%d!", i)
				if verb == "%w" {
					cause = errors.New(detail)
					args = append(args, cause)
				} else {
					args = append(args, detail)
				}
			}
			if len(args) == 0 {
				continue
			}
			got := fmt.Errorf(value, args...)
			if strings.Contains(got.Error(), "%!") || cause != nil && !errors.Is(got, cause) {
				t.Errorf("%s: invalid format %q: %v", id, value, got)
			}
			for _, arg := range args {
				if strings.Count(got.Error(), fmt.Sprint(arg)) != 1 {
					t.Errorf("%s: missing or repeated value %v in %q", id, arg, got)
				}
			}
		}
	}
}
