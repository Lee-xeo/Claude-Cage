package workbench

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func startControlledRequest(t *testing.T, manager *terminalManager, input terminalRequest, kind string) (*terminalSession, *controlledTerminal) {
	t.Helper()
	file := newControlledTerminal()
	close(file.waitRelease)
	session, err := manager.startReplacing(input, nil, "/project", kind, claudeSelection{}, nil, func() (terminalPTY, error) {
		return file, nil
	})
	if err != nil {
		_ = file.Close()
		t.Fatal(err)
	}
	return session, file
}

// exitNormally ends the process by itself, as when Claude quits with status 0.
func exitNormally(t *testing.T, session *terminalSession, file *controlledTerminal) {
	t.Helper()
	_ = file.writer.Close()
	awaitTerminalSignal(t, session.done)
}

func targetOf(session *terminalSession) terminalTarget {
	return terminalTarget{ID: session.id, Generation: session.creationOrder}
}

func TestTerminalCountsAndBulkActionsTouchOnlyTheirState(t *testing.T) {
	var manager terminalManager
	t.Cleanup(manager.close)
	shell, _ := startControlledRequest(t, &manager, terminalRequest{}, "shell")
	host, _ := startControlledRequest(t, &manager, terminalRequest{hostInput: true}, "claude")
	ended, endedFile := startControlledRequest(t, &manager, terminalRequest{}, "claude")
	login, _ := startControlledRequest(t, &manager, terminalRequest{BackgroundLogin: true}, "claude-login")
	exitNormally(t, ended, endedFile)

	if got, want := manager.counts(), (terminalCounts{Running: 2, Claude: 1, HostControlled: 1, Ended: 1}); got != want {
		t.Fatalf("counts = %+v, want %+v", got, want)
	}
	summary := host.summary()
	if summary["host_started"] != true || summary["host_input"] != true || summary["generation"] != host.creationOrder {
		t.Fatalf("host terminal summary lacks its state: %v", summary)
	}

	// Ended cleanup removes only the ended tab, even when running ones are named.
	dismissed, kept := manager.dismissEnded([]terminalTarget{targetOf(shell), targetOf(ended), {ID: host.id}, targetOf(login)})
	if !slices.Equal(dismissed, []string{ended.id}) || !slices.Equal(kept, []string{shell.id, host.id, login.id}) {
		t.Fatalf("dismissed=%v kept=%v", dismissed, kept)
	}
	if manager.get(ended.id) != nil || !ended.dismissed {
		t.Fatal("ended terminal was not dismissed")
	}
	for _, running := range []*terminalSession{shell, host, login} {
		if manager.get(running.id) != running || running.ended() {
			t.Fatal("ended cleanup stopped or removed a running terminal")
		}
	}

	// Stopping needs the exact identity and leaves background logins alone.
	stopped, skipped, failed := manager.stopRunning([]terminalTarget{targetOf(shell), targetOf(host), {ID: login.id, Generation: login.creationOrder}, {ID: ended.id, Generation: ended.creationOrder}}, 5*time.Second)
	if !slices.Equal(stopped, []string{shell.id, host.id}) || !slices.Equal(skipped, []string{login.id, ended.id}) || len(failed) != 0 {
		t.Fatalf("stopped=%v skipped=%v failed=%v", stopped, skipped, failed)
	}
	for _, session := range []*terminalSession{shell, host} {
		if manager.get(session.id) != session || !session.ended() || session.dismissed {
			t.Fatal("a stopped terminal must stay listed with its output")
		}
	}
	if login.ended() {
		t.Fatal("stopping terminals ended a background login")
	}
	if got, want := manager.counts(), (terminalCounts{Ended: 2}); got != want {
		t.Fatalf("counts after stop = %+v, want %+v", got, want)
	}
}

func TestTerminalBulkActionsSkipLoginReplacement(t *testing.T) {
	var manager terminalManager
	t.Cleanup(manager.close)
	login, loginFile := startControlledRequest(t, &manager, terminalRequest{}, "claude-login")
	exitNormally(t, login, loginFile)
	old := targetOf(login)
	// An ended login may still be replaced in place by its Claude terminal.
	if dismissed, kept := manager.dismissEnded([]terminalTarget{old}); len(dismissed) != 0 || !slices.Equal(kept, []string{login.id}) {
		t.Fatalf("ended login awaiting replacement: dismissed=%v kept=%v", dismissed, kept)
	}
	replacement := startControlledTerminal(t, &manager, login, false, "claude")
	if replacement.id != login.id || replacement.creationOrder == login.creationOrder {
		t.Fatal("fixture: replacement must reuse the ID with a new generation")
	}
	// A list read before the replacement names the old generation.
	if dismissed, _ := manager.dismissEnded([]terminalTarget{old, {ID: old.ID}}); len(dismissed) != 0 {
		t.Fatalf("ended cleanup removed the replacement: %v", dismissed)
	}
	if stopped, skipped, _ := manager.stopRunning([]terminalTarget{old, {ID: old.ID}}, time.Second); len(stopped) != 0 || len(skipped) != 2 {
		t.Fatalf("stale identity stopped the replacement: stopped=%v skipped=%v", stopped, skipped)
	}
	if manager.get(replacement.id) != replacement || replacement.ended() {
		t.Fatal("replacement terminal was stopped or removed")
	}
}

func TestBulkStopKeepsLoginTabWithoutAllowingReplacement(t *testing.T) {
	var manager terminalManager
	t.Cleanup(manager.close)
	login, _ := startControlledRequest(t, &manager, terminalRequest{}, "claude-login")
	stopped, skipped, failed := manager.stopRunning([]terminalTarget{targetOf(login)}, time.Second)
	if !slices.Equal(stopped, []string{login.id}) || len(skipped) != 0 || len(failed) != 0 {
		t.Fatalf("stopping a login: stopped=%v skipped=%v failed=%v", stopped, skipped, failed)
	}
	if manager.get(login.id) != login || !login.ended() || login.replaceable() {
		t.Fatal("a stopped login must keep its tab without opening a replacement")
	}
}

func TestHostTerminalAutoDismissNeedsNormalExitAndOptIn(t *testing.T) {
	start := func(t *testing.T, enabled bool, host bool) (*terminalManager, *terminalSession, *controlledTerminal) {
		manager := &terminalManager{}
		t.Cleanup(manager.close)
		var setting atomic.Bool
		setting.Store(enabled)
		input := terminalRequest{hostInput: host}
		if host {
			// The same wiring as the host CLI launch.
			input.dismissOnExit = setting.Load
		}
		session, file := startControlledRequest(t, manager, input, "claude")
		return manager, session, file
	}
	t.Run("normal exit with opt-in", func(t *testing.T) {
		manager, session, file := start(t, true, true)
		// A host terminal detaching only clears host_input; Claude keeps running.
		session.mu.Lock()
		session.hostInput = false
		session.mu.Unlock()
		if manager.get(session.id) != session || session.ended() || session.summary()["host_started"] != true {
			t.Fatal("detaching the host terminal closed or forgot a running terminal")
		}
		exitNormally(t, session, file)
		manager.workers.Wait()
		if manager.get(session.id) != nil || !session.dismissed {
			t.Fatal("normal exit was not dismissed with the opt-in")
		}
	})
	t.Run("default off", func(t *testing.T) {
		manager, session, file := start(t, false, true)
		exitNormally(t, session, file)
		manager.workers.Wait()
		if manager.get(session.id) != session {
			t.Fatal("ended host terminal was dismissed without the opt-in")
		}
	})
	t.Run("stop or disconnect", func(t *testing.T) {
		manager, session, _ := start(t, true, true)
		// closeOnDisconnect, a user stop and a lock all stop the PTY first.
		session.stopPTY()
		awaitTerminalSignal(t, session.done)
		manager.workers.Wait()
		if manager.get(session.id) != session || session.normalExit {
			t.Fatal("a stopped host terminal was treated as a normal exit")
		}
	})
	t.Run("workbench terminal", func(t *testing.T) {
		manager, session, file := start(t, true, false)
		exitNormally(t, session, file)
		manager.workers.Wait()
		if manager.get(session.id) != session {
			t.Fatal("the opt-in dismissed a terminal not started from a host terminal")
		}
	})
}

func TestHostTerminalAutoDismissAfterRealPTYExit(t *testing.T) {
	var manager terminalManager
	t.Cleanup(manager.close)
	cmd := terminalChildCommand("echo")
	input := terminalRequest{hostInput: true, dismissOnExit: func() bool { return true }}
	session, err := manager.startReplacing(input, cmd, "/project", "claude", claudeSelection{}, nil,
		func() (terminalPTY, error) { return startTerminal(cmd, 100, 30) })
	if err != nil {
		t.Fatal(err)
	}
	subscription := session.subscribe()
	defer subscription.Close()
	readTerminalUntil(t, subscription, "terminal-ready")
	if err := session.enqueueInput(t.Context(), terminalInputLine("exit")); err != nil {
		t.Fatal(err)
	}
	awaitTerminalSignal(t, session.done)
	manager.workers.Wait()
	if !session.normalExit || manager.get(session.id) != nil {
		t.Fatal("normal exit did not dismiss the host terminal")
	}
}

func TestHostTerminalAutoDismissPreferenceIsOptIn(t *testing.T) {
	s := testServer(t)
	if s.autoDismissHostTerminals() {
		t.Fatal("auto-dismiss enabled by default")
	}
	c, err := loadConfig(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.preferences.AutoDismissHostTerminals = true
	settings := settingsView(c, s.preferences)
	s.mu.Unlock()
	data, err := json.Marshal(settings)
	if err != nil {
		t.Fatal(err)
	}
	var legacy map[string]any
	if err := json.Unmarshal(data, &legacy); err != nil {
		t.Fatal(err)
	}
	delete(legacy, "auto_dismiss_host_terminals")
	data, _ = json.Marshal(legacy)
	r := httptest.NewRequest("POST", "/api/settings", bytes.NewReader(data))
	r.Header.Set("Content-Type", "application/json")
	proposed, ok := s.proposed(httptest.NewRecorder(), r)
	if !ok || !proposed.Preferences.AutoDismissHostTerminals {
		t.Fatal("a client that omits the option reset it")
	}
}

func TestTerminalBulkRoutesAndRuntimeStatusCounts(t *testing.T) {
	s := testServer(t)
	running, _ := startControlledRequest(t, &s.terminals, terminalRequest{hostInput: true}, "claude")
	ended, endedFile := startControlledRequest(t, &s.terminals, terminalRequest{}, "shell")
	exitNormally(t, ended, endedFile)
	t.Cleanup(s.terminals.closeAll)

	w := request(s, "GET", "/api/status?view=runtime", "", "", true)
	var status hostCLIStatus
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &status) != nil || status.Terminals == nil {
		t.Fatalf("runtime status: %d %s", w.Code, w.Body)
	}
	if want := (terminalCounts{Running: 1, Claude: 1, HostControlled: 1, Ended: 1}); *status.Terminals != want {
		t.Fatalf("runtime counts = %+v, want %+v", *status.Terminals, want)
	}
	if line := cliTerminalLine(status.Terminals); !strings.Contains(line, "运行中 1 个") || !strings.Contains(line, "已结束 1 个") {
		t.Fatalf("status line: %q", line)
	}
	// A service that predates the counts prints no terminal line.
	if cliTerminalLine(nil) != "" {
		t.Fatal("older status produced a terminal line")
	}

	body := func(targets ...terminalTarget) string {
		data, _ := json.Marshal(terminalBulkRequest{Terminals: targets})
		return string(data)
	}
	if w := request(s, "POST", "/api/terminals/dismiss-ended", s.origin, body(targetOf(running), targetOf(ended)), false); w.Code == http.StatusOK {
		t.Fatal("unauthenticated cleanup was accepted")
	}
	w = request(s, "POST", "/api/terminals/dismiss-ended", s.origin, body(targetOf(running), targetOf(ended)), true)
	var dismissed struct{ Dismissed, Kept []string }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &dismissed) != nil ||
		!slices.Equal(dismissed.Dismissed, []string{ended.id}) || !slices.Equal(dismissed.Kept, []string{running.id}) {
		t.Fatalf("dismiss-ended: %d %s", w.Code, w.Body)
	}
	if running.ended() {
		t.Fatal("ended cleanup stopped a running terminal")
	}
	w = request(s, "POST", "/api/terminals/stop-running", s.origin, body(targetOf(running)), true)
	var stopped struct{ Stopped, Skipped, Failed []string }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &stopped) != nil ||
		!slices.Equal(stopped.Stopped, []string{running.id}) || len(stopped.Skipped)+len(stopped.Failed) != 0 {
		t.Fatalf("stop-running: %d %s", w.Code, w.Body)
	}
	if s.terminals.get(running.id) != running || !running.ended() {
		t.Fatal("stopped terminal must stay listed")
	}
	tooMany := make([]terminalTarget, terminalBulkLimit+1)
	if w := request(s, "POST", "/api/terminals/stop-running", s.origin, body(tooMany...), true); w.Code != http.StatusBadRequest {
		t.Fatalf("unbounded request: %d", w.Code)
	}
}
