package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/Lee-xeo/Claude-Cage/internal/uilocale"
	"github.com/Lee-xeo/Claude-Cage/internal/workbench"
)

// Only cage update needs this vocabulary. Keep it separate from the
// general CLI so other commands don't parse or use partial translations.
// Run node ui/scripts/sync-update-translations.mjs --write after UI edits.
//
//go:embed update_messages/*.json
var updateCatalogs embed.FS

func readUpdateMessages(language string) (map[string]string, error) {
	data, err := updateCatalogs.ReadFile("update_messages/" + language + ".json")
	if err != nil {
		return nil, err
	}
	var messages map[string]string
	if err := json.Unmarshal(data, &messages); err != nil {
		return nil, err
	}
	return messages, nil
}

// These are the variable fields that can arrive at the CLI before the
// installer takes over. Never treat a path, status or command as a key.
var updateDetails = []struct {
	pattern *regexp.Regexp
	format  string
}{
	{regexp.MustCompile("^更新源返回 HTTP ([0-9]{3})，请稍后重试$"), "更新源返回 HTTP %s，请稍后重试"},
	{regexp.MustCompile("^当前 macOS 应用没有可验证的 Apple 开发者签名（状态码 (-?[0-9]+)），无法自动安装更新$"), "当前 macOS 应用没有可验证的 Apple 开发者签名（状态码 %s），无法自动安装更新"},
	{regexp.MustCompile("^更新应用的 Apple 签名无效或发布者不匹配（(.+)，状态码 (-?[0-9]+)）$"), "更新应用的 Apple 签名无效或发布者不匹配（%s，状态码 %s）"},
	{regexp.MustCompile("^当前 Windows 程序签名无法验证（(0x[0-9A-F]{8})）。$"), "当前 Windows 程序签名无法验证（%s）。"},
	{regexp.MustCompile("^Windows 无法验证安装包签名（(0x[0-9A-F]{8})）；原应用已保留。请确认系统证书信任状态。$"), "Windows 无法验证安装包签名（%s）；原应用已保留。请确认系统证书信任状态。"},
	{regexp.MustCompile("^上一次安装或更新尚未完成恢复，本次更新未开始，原应用未改动。请先处理 (.+) 中记录的目录$"), "上一次安装或更新尚未完成恢复，本次更新未开始，原应用未改动。请先处理 %s 中记录的目录"},
	{regexp.MustCompile("(?s)^安装文件保留未完成：(.+)$"), "安装文件保留未完成：%s"},
}

var updateProcessExit = regexp.MustCompile("^程序提前结束（退出码 (-?[0-9]+)），未返回可识别的原因$")

func hostUpdateText(profile string) workbench.CLIText {
	language := uilocale.Load(profile).Active(uilocale.Host)
	if language == uilocale.Default {
		return func(source string) string { return source }
	}
	messages, err := readUpdateMessages(language)
	if err != nil {
		return func(source string) string { return source }
	}
	text := func(source string) string {
		if translated := messages[source]; translated != "" {
			return translated
		}
		return source
	}
	return func(source string) string {
		if direct := text(source); direct != source {
			return direct
		}
		for _, detail := range updateDetails {
			if fields := detail.pattern.FindStringSubmatch(source); fields != nil {
				if len(fields) == 2 {
					return fmt.Sprintf(text(detail.format), fields[1])
				}
				return fmt.Sprintf(text(detail.format), fields[1], fields[2])
			}
		}
		const route = "主机网络无法连接更新源，Cage 代理也不可用："
		if reason, ok := strings.CutPrefix(source, route); ok && reason != "" {
			return fmt.Sprintf(text(route+"%s"), text(reason))
		}
		const action = "连接应用更新源"
		const advice = "请检查主机网络与系统代理；主机连接失败时还会尝试 Cage 所选代理。恢复网络后可重新检测更新。"
		if body, ok := strings.CutPrefix(source, action+"失败："); ok {
			if reason, ok := strings.CutSuffix(body, "。"+advice); ok {
				detail := text(reason)
				if match := updateProcessExit.FindStringSubmatch(reason); match != nil {
					detail = fmt.Sprintf(text("程序提前结束（退出码 %s），未返回可识别的原因"), match[1])
				}
				return fmt.Sprintf(text("%s失败：%s。%s"), text(action), detail, text(advice))
			}
		}
		const stop = "。保存工作后运行 cage stop，再重试 cage update。"
		if prompt, ok := strings.CutSuffix(source, stop); ok {
			const question = "请保存文件后确认停止环境并安装更新。终端任务会结束，项目和登录状态会保留。"
			translated := text(prompt)
			if reason, ok := strings.CutPrefix(prompt, question+"当前原因："); ok {
				translated = fmt.Sprintf(text("%s当前原因：%s"), text(question), text(reason))
			}
			return fmt.Sprintf(text("%s"+stop), translated)
		}
		return source
	}
}
