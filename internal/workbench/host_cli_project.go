package workbench

import (
	"context"
	"crypto/subtle"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/Lee-xeo/Claude-Cage/internal/desktopclient"
	"github.com/Lee-xeo/Claude-Cage/internal/hostbridge"
	"github.com/Lee-xeo/Claude-Cage/internal/paths"
	"github.com/Lee-xeo/Claude-Cage/internal/storagepath"
)

// A process holds additional mounts until it exits, including a detached PTY.
// The current project itself is an ordinary persistent workbench project.
type hostCLIUse struct {
	shell       *terminalSession
	display     string
	account     string
	profile     string
	changesAuth bool
	projectOnly bool
	workspace   string
	folders     []string
	extra       []string
	scope       string
	cancel      context.CancelFunc
}

type hostToolScope struct {
	workspace string
	folders   []string
	extra     []string
}

func (s *Server) registerHostToolScope(workspace string, folders, extra []string) (string, error) {
	token, err := hostbridge.NewToken()
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostToolScopes == nil {
		s.hostToolScopes = make(map[string]*hostToolScope)
	}
	s.hostToolScopes[token] = &hostToolScope{
		workspace: workspace,
		folders:   slices.Clone(folders),
		extra:     slices.Clone(extra),
	}
	return token, nil
}

func (s *Server) unregisterHostToolScope(token string) {
	if token == "" {
		return
	}
	s.mu.Lock()
	delete(s.hostToolScopes, token)
	s.mu.Unlock()
}

func nativeCLIProfile(account claudeSelection) string {
	if account.GuestID != "" {
		return account.GuestID
	}
	return "default"
}

func (s *Server) checkCLIAccountUse(account claudeSelection, changing bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for use := range s.hostCLIUses {
		if use.profile == nativeCLIProfile(account) && (changing || use.changesAuth) {
			return errors.New("该账号的 CLI 任务与登录变更不能同时执行，请在当前任务结束后重试")
		}
	}
	return nil
}

// Caller holds the environment operation lock. A lock during a mount must
// not turn into a persisted directory grant after the user has locked Cage.
func (s *Server) shareCLIProject(ctx context.Context, dir string) error {
	s.mu.Lock()
	previous := s.projectShares[dir]
	s.mu.Unlock()
	if err := s.ensureProjectShare(dir); err != nil {
		return err
	}
	s.account.mu.Lock()
	err := errMobileLocked
	if s.mobileAuthorized(ctx) {
		err = s.rememberSharedProject(dir)
	}
	s.account.mu.Unlock()
	if err != nil && previous == nil {
		s.detachProjectFolders([]string{dir})
	}
	return err
}

func (s *Server) registerCLIUse(use *hostCLIUse) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostCLIUses == nil {
		s.hostCLIUses = make(map[*hostCLIUse]bool)
	}
	s.hostCLIUses[use] = true
}

// Caller holds op. A temporary mount may have been made persistent, or acquired
// by another process, after this command started.
func (s *Server) releaseCLIUse(use *hostCLIUse) {
	s.mu.Lock()
	delete(s.hostCLIUses, use)
	var unused []string
	for _, path := range use.extra {
		used := false
		for other := range s.hostCLIUses {
			if slices.Contains(other.extra, path) {
				used = true
				break
			}
		}
		if !used {
			unused = append(unused, path)
		}
	}
	s.mu.Unlock()
	if len(unused) == 0 {
		return
	}
	grants, err := s.projectPaths()
	if err != nil {
		return
	}
	s.detachProjectFolders(slices.DeleteFunc(unused, func(p string) bool { return slices.Contains(grants, p) }))
}

func (s *Server) releaseCLIProcess(use *hostCLIUse) {
	s.op.Lock()
	defer s.op.Unlock()
	s.releaseCLIUse(use)
}

func (s *Server) cliExtraDir(value, cwd string, use *hostCLIUse) (string, error) {
	if value == "" {
		return value, nil
	}
	hostDir := value
	if !filepath.IsAbs(hostDir) {
		if strings.HasPrefix(value, "/") {
			if use.projectOnly {
				return "", nil
			}
			return value, nil
		}
		hostDir = filepath.Join(cwd, value)
	}
	resolved, err := paths.Resolve(hostDir)
	if os.IsNotExist(err) {
		if use.projectOnly {
			return "", nil
		}
		return value, nil
	} // It may be a guest-only path.
	if err != nil {
		return "", err
	}
	if _, err = os.Stat(resolved); os.IsNotExist(err) {
		if use.projectOnly {
			return "", nil
		}
		return value, nil
	} else if err != nil {
		return "", err
	}
	resolved, err = desktopclient.ValidateWorkspace(resolved, s.profile)
	if err != nil {
		return "", err
	}
	for _, root := range append(slices.Clone(use.folders), use.extra...) {
		if storagepath.Contains(root, resolved) {
			return guestPath(resolved), nil
		}
	}
	grants, err := s.projectPaths()
	if err != nil {
		return "", err
	}
	root, _ := sharedRoot(runProjects{Projects: grants}, resolved)
	if root != "" {
		if err := s.ensureProjectShare(root); err != nil {
			return "", err
		}
		use.folders = append(use.folders, root)
	} else if use.projectOnly {
		// Extra directories supplied by an SDK (e.g. a shared attachment
		// cache) are not grants. Keep the normal CLI's explicit mounts.
		return "", nil
	} else {
		if err := s.ensureProjectShare(resolved); err != nil {
			return "", err
		}
		use.extra = append(use.extra, resolved)
	}
	return guestPath(resolved), nil
}

func cliInfo(args []string) bool {
	_, found := cliOption(args, "--help", "-h", "--version", "-v", "-V")
	return found
}

// A provider's SDK discovery request has no user prompt. T3 Code runs
// this in its private data directory. Do not mount or remember it.
func cliOutsideProject(action string, args []string) bool {
	if cliGlobal(args) {
		return true
	}
	if action != ThirdPartyAction {
		return false
	}
	_, ephemeral := cliOption(args, "--no-session-persistence")
	input, _ := cliOption(args, "--input-format")
	_, sources := cliOption(args, "--setting-sources")
	settings, _ := cliOption(args, "--settings")
	_, strict := cliOption(args, "--strict-mcp-config")
	_, turn := cliOption(args, "--session-id", "--resume", "-r", "--continue", "-c")
	return ephemeral && input == "stream-json" && sources && !turn && (strict || strings.Contains(settings, `"disableAllHooks":true`))
}

func cliGlobal(args []string) bool {
	if cliInfo(args) {
		return true
	}
	command, _ := cliWords(args)
	return slices.Contains([]string{"auth", "agents", "attach", "logs", "stop", "kill", "rm", "daemon", "install", "update", "upgrade", "setup-token"}, command)
}

func cliSubcommand(args []string) bool {
	command, _ := cliWords(args)
	return slices.Contains([]string{"agents", "attach", "auth", "auto-mode", "daemon", "doctor", "gateway", "import", "install", "logs", "mcp", "plugin", "plugins", "purge", "respawn", "rm", "setup-token", "stop", "kill", "update", "upgrade", "ultrareview"}, command)
}

// Identify the command and its verb without treating a prompt or an option's
// operand as an account mutation. The original argv still reaches Claude.
func cliWords(args []string) (string, string) {
	operands := make([]bool, len(args))
	end := walkCLIArgs(args, func(opt cliArg) {
		if opt.valueAt >= 0 {
			operands[opt.valueAt] = true
		}
	})
	var first string
	for i, token := range args[:end] {
		if operands[i] || strings.HasPrefix(token, "-") {
			continue
		}
		if first != "" {
			return first, token
		}
		if token == "" {
			break
		}
		first = token
	}
	return first, ""
}

// This walk identifies the
// options for which the host must supply a service (a PTY, a mount or resume
// ownership). An operand of another option must never grant a host directory.
type cliArg struct {
	key     string
	keyAt   int
	valueAt int
	inline  bool
	value   string
}

func walkCLIArgs(args []string, visit func(cliArg)) int {
	for i := 0; i < len(args); i++ {
		token := args[i]
		if token == "--" {
			return i
		}
		if !strings.HasPrefix(token, "-") {
			continue
		}
		key, value, inline := strings.Cut(token, "=")
		n := cliArg{key: key, keyAt: i, valueAt: -1, inline: inline, value: value}
		if inline {
			n.valueAt = i
		}
		switch key {
		case "--add-dir", "--mcp-config", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--betas", "--file":
			if inline {
				visit(n)
				continue
			} else if i+1 == len(args) || strings.HasPrefix(args[i+1], "-") {
				visit(n)
			}
			for i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				n.inline = false
				n.valueAt = i
				n.value = args[i]
				visit(n)
			}
			continue
		case "--resume", "-r", "--from-pr", "--remote-control", "--teleport", "--worktree", "-w", "--debug", "-d", "--prompt-suggestions", "--cloud":
			if !inline && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				n.valueAt = i
				n.value = args[i]
			}
		case "--model", "--name", "-n", "--permission-mode", "--permission-prompts", "--permission-prompt-tool", "--append-system-prompt", "--system-prompt", "--append-system-prompt-file", "--system-prompt-file", "--settings", "--setting-sources", "--session-id", "--agents", "--agent", "--input-format", "--output-format", "--json-schema", "--fallback-model", "--effort", "--max-turns", "--max-budget-usd", "--max-thinking-tokens", "--debug-file", "--plugin-dir", "--plugin-url", "--allowed-agents", "--sdk-url", "--plugin-manifest", "--task-budget", "--autocompact", "--environment", "--remote-control-session-name-prefix", "--system-prompt-snapshot":
			if !inline && i+1 < len(args) {
				i++
				n.valueAt = i
				n.value = args[i]
			}
		}
		visit(n)
	}
	return len(args)
}

func cliOption(args []string, names ...string) (string, bool) {
	var value string
	var found bool
	walkCLIArgs(args, func(opt cliArg) {
		if slices.Contains(names, opt.key) {
			found = true
			value = opt.value
		}
	})
	return value, found
}

func (s *Server) cliArguments(args []string, dir string, use *hostCLIUse) ([]string, error) {
	out := slices.Clone(args)
	var err error
	var files []cliArg
	var omitted []cliArg
	end := walkCLIArgs(args, func(opt cliArg) {
		if err != nil || opt.valueAt < 0 {
			return
		}
		path := opt.value
		switch opt.key {
		case "--plugin-dir":
			if !use.projectOnly {
				files = append(files, opt)
				return
			}
			fallthrough
		case "--add-dir":
			path, err = s.cliExtraDir(opt.value, dir, use)
			if use.projectOnly && path == "" {
				omitted = append(omitted, opt)
				return
			}
		case "--settings", "--mcp-config", "--append-system-prompt-file", "--system-prompt-file":
			files = append(files, opt)
			return
		default:
			return
		}
		if opt.inline {
			out[opt.valueAt] = opt.key + "=" + path
		} else {
			out[opt.valueAt] = path
		}
	})
	if err != nil {
		return nil, err
	}
	// Resolve paths after all explicit grants, including --add-dir appearing
	// later in argv. Inline JSON and guest-relative paths retain their meaning.
	roots := append(slices.Clone(use.folders), use.extra...)
	for _, option := range files {
		if !filepath.IsAbs(option.value) {
			continue
		}
		resolved, err := paths.Resolve(option.value)
		if err != nil {
			continue
		}
		for _, root := range roots {
			if storagepath.Contains(root, resolved) {
				out[option.valueAt] = guestPath(resolved)
				if option.inline {
					out[option.valueAt] = option.key + "=" + out[option.valueAt]
				}
				break
			}
		}
	}
	// Remove from the end so a variadic --add-dir keeps its original
	// option as long as any operand remains.
	for _, opt := range slices.Backward(omitted) {
		i := opt.valueAt
		out = slices.Delete(out, i, i+1)
		end--
		if opt.keyAt == i-1 && (i == end || strings.HasPrefix(out[i], "-")) {
			out = slices.Delete(out, i-1, i)
			end--
		}
	}
	if cliSubcommand(args) || cliGlobal(args) {
		return out, nil
	}
	if _, bare := cliOption(args, "--bare"); bare {
		return out, nil
	}
	var additional []string
	folders, err := s.projectFolders(use.workspace)
	if err != nil {
		return nil, err
	}
	for _, folder := range folders {
		if !storagepath.Contains(folder, dir) {
			additional = append(additional, "--add-dir="+guestPath(folder))
		}
	}
	return slices.Insert(out, end, additional...), nil
}

// The common guest MCP connection does not identify a particular PTY. A
// project-bound tool may run only if every possible CLI caller shares that
// folder. Explicit calls from the installed plugin's own view remain separate.
func (s *Server) checkCLIHostProject(dir string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for use := range s.hostCLIUses {
		if (use.workspace != "" || use.profile != "") && !slices.Contains(use.folders, dir) && !slices.Contains(use.extra, dir) {
			return errors.New("多个终端使用不同项目，无法确认此工具的目标目录。请在对应项目中执行。")
		}
	}
	return nil
}

var (
	errHostToolScopeDenied  = errors.New("当前终端会话无权访问此项目目录，请在对应项目中执行。")
	errHostToolScopeInvalid = errors.New("当前终端会话作用域无效或已结束，请在对应项目中重试。")
	errHostToolScopeRevoked = errors.New("当前终端所属项目的共享授权已取消，请在有效项目中重新打开终端。")
)

type resolvedHostToolScope struct {
	workspace string
	profile   string
	folders   []string
	extra     []string
}

func (s *Server) resolveHostToolScopeLocked(scope string) (resolvedHostToolScope, error) {
	for use := range s.hostCLIUses {
		if use.scope != "" && subtle.ConstantTimeCompare([]byte(use.scope), []byte(scope)) == 1 {
			if use.workspace != "" {
				if _, shared := s.projectShares[use.workspace]; !shared {
					return resolvedHostToolScope{}, errHostToolScopeRevoked
				}
			}
			return resolvedHostToolScope{
				workspace: use.workspace,
				profile:   use.profile,
				folders:   use.folders,
				extra:     use.extra,
			}, nil
		}
	}
	for token, entry := range s.hostToolScopes {
		if subtle.ConstantTimeCompare([]byte(token), []byte(scope)) == 1 {
			if entry.workspace != "" {
				if _, shared := s.projectShares[entry.workspace]; !shared {
					return resolvedHostToolScope{}, errHostToolScopeRevoked
				}
			}
			return resolvedHostToolScope{
				workspace: entry.workspace,
				folders:   entry.folders,
				extra:     entry.extra,
			}, nil
		}
	}
	return resolvedHostToolScope{}, errHostToolScopeInvalid
}

// checkHostToolScopeContext validates the calling terminal's session scope
// when present, refusing expired/unknown scopes and terminals whose bound
// project share has been revoked. Legacy unscoped callers pass through.
func (s *Server) checkHostToolScopeContext(ctx context.Context) error {
	scope := hostbridge.ClientScopeFromContext(ctx)
	if scope == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.resolveHostToolScopeLocked(scope)
	return err
}

// checkCLIHostProjectContext binds project checks to the calling terminal's
// session scope token when supplied by the guest MCP relay, allowing multiple
// projects' terminals to invoke host tools in parallel without weakening
// isolation for unscoped or unknown callers.
func (s *Server) checkCLIHostProjectContext(ctx context.Context, dir string) error {
	scope := hostbridge.ClientScopeFromContext(ctx)
	if scope == "" {
		return s.checkCLIHostProject(dir)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	resolved, err := s.resolveHostToolScopeLocked(scope)
	if err != nil {
		return err
	}
	if dir == "" {
		return errHostToolScopeDenied
	}
	if resolved.workspace == "" && resolved.profile == "" {
		return nil
	}
	if slices.Contains(resolved.folders, dir) || slices.Contains(resolved.extra, dir) {
		if _, shared := s.projectShares[dir]; !shared {
			return errHostToolScopeRevoked
		}
		return nil
	}
	return errHostToolScopeDenied
}

// hostActiveProjectDirFor resolves the default working directory for an MCP
// tool call, preferring the calling terminal session's bound project workspace
// when a valid client scope token is present. Unlike legacy unscoped callers,
// a scoped caller whose session has ended or whose project share was revoked
// returns an explicit error instead of falling back to another project or home.
func (s *Server) hostActiveProjectDirFor(ctx context.Context) (string, error) {
	scope := hostbridge.ClientScopeFromContext(ctx)
	if scope == "" {
		return s.hostActiveProjectDir(), nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	resolved, err := s.resolveHostToolScopeLocked(scope)
	if err != nil {
		return "", err
	}
	if resolved.workspace != "" {
		return resolved.workspace, nil
	}
	return "", nil
}

// PTYs are counted by terminalManager. A pipe has no visible tab, but still
// holds its account during scheduling, removal and reauthorization.
func (s *Server) activeAccountRuns() map[string]int {
	active := s.mobileCLI.activeAccounts()
	s.mu.Lock()
	defer s.mu.Unlock()
	for use := range s.hostCLIUses {
		if (use.cancel != nil || use.shell != nil) && use.account != "" {
			active[use.account]++
		}
	}
	return active
}
