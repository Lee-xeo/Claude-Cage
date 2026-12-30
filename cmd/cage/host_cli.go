package main

import (
	"errors"

	"github.com/Lee-xeo/Claude-Cage/internal/cagecmd"
	"github.com/Lee-xeo/Claude-Cage/internal/workbench"
)

const (
	closeOnDisconnectFlag = "--cage-close-on-disconnect"
	temporaryShareFlag    = "--cage-temp-share"
)

// claudeHostOptions takes Cage's own leading options after `cage claude`.
// Each option is consumed at most once at the front; every other word,
// including a literal "--" and anything after it, reaches the guest unchanged.
func claudeHostOptions(args []string) (workbench.HostCLIOptions, []string) {
	var options workbench.HostCLIOptions
	for len(args) > 0 {
		switch args[0] {
		case closeOnDisconnectFlag:
			if options.CloseOnDisconnect {
				return options, args
			}
			options.CloseOnDisconnect = true
			args = args[1:]
		case temporaryShareFlag:
			if options.TemporaryShare {
				return options, args
			}
			options.TemporaryShare = true
			args = args[1:]
		default:
			return options, args
		}
	}
	return options, args
}

// Only explicit Claude and named-account invocations may forward arguments
// to the guest. The account name stays separate from its Claude arguments.
func cageArgs(args []string) (command []string, named bool, err error) {
	if len(args) == 0 {
		return []string{"help"}, false, nil
	}
	if cagecmd.IsCommand(args[0]) {
		return args, false, nil
	}
	if args[0] == "--debug" {
		for _, word := range args {
			if word != "--debug" {
				if word == "hostagent" {
					return args, false, nil
				}
				break
			}
		}
	}
	if !cagecmd.ValidAccountName(args[0]) {
		return nil, false, errors.New("使用默认账号请运行 cage claude [参数]，指定账号请运行 cage <名称> [参数]。运行 cage 查看帮助。")
	}
	return args, true, nil
}
