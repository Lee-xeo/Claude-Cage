package hostbridge

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const detachedTmuxSocket = "hostjobs"

var detachedJobIDPattern = regexp.MustCompile(`^djob-[0-9a-f]{8,24}$`)

type detachedJobMeta struct {
	ID          string    `json:"id"`
	Command     string    `json:"command"`
	Shell       string    `json:"shell,omitempty"`
	Dir         string    `json:"dir"`
	StartedAt   time.Time `json:"started_at"`
	Backend     string    `json:"backend"` // "tmux" or "process"
	TmuxSocket  string    `json:"tmux_socket,omitempty"`
	TmuxSession string    `json:"tmux_session,omitempty"`
	PID         int       `json:"pid,omitempty"`
	StartToken  string    `json:"start_token,omitempty"`
	LogPath     string    `json:"log_path"`
	ExitPath    string    `json:"exit_path"`
}

type jobSummary struct {
	Job           string `json:"job"`
	Running       bool   `json:"running"`
	Detached      bool   `json:"detached,omitempty"`
	Backend       string `json:"backend,omitempty"`
	ExitCode      int    `json:"exit_code,omitempty"`
	StartedAt     string `json:"started_at,omitempty"`
	AttachCommand string `json:"attach_command,omitempty"`
}

func newDetachedJobID() (string, error) {
	var raw [6]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return "djob-" + hex.EncodeToString(raw[:]), nil
}

func (j *Jobs) detachedMetaPath(id string) string {
	return filepath.Join(j.stateDir, id+".json")
}

func (j *Jobs) ensureStateDir() error {
	if j.stateDir == "" {
		return errors.New("persistent job directory is not configured")
	}
	return os.MkdirAll(j.stateDir, 0o700)
}

func (j *Jobs) saveDetachedMeta(meta detachedJobMeta) error {
	if err := j.ensureStateDir(); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(j.stateDir, ".meta-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return os.Rename(tmpPath, j.detachedMetaPath(meta.ID))
}

func (j *Jobs) loadDetachedMeta(id string) (detachedJobMeta, bool) {
	if j.stateDir == "" || !detachedJobIDPattern.MatchString(id) {
		return detachedJobMeta{}, false
	}
	raw, err := os.ReadFile(j.detachedMetaPath(id))
	if err != nil {
		return detachedJobMeta{}, false
	}
	var meta detachedJobMeta
	if json.Unmarshal(raw, &meta) != nil || meta.ID != id {
		return detachedJobMeta{}, false
	}
	if meta.ExitPath != filepath.Join(j.stateDir, id+".exit") || meta.LogPath != filepath.Join(j.stateDir, id+".log") {
		return detachedJobMeta{}, false
	}
	if meta.Backend == "tmux" && (meta.TmuxSocket != detachedTmuxSocket || meta.TmuxSession != id) {
		return detachedJobMeta{}, false
	}
	return meta, true
}

func (j *Jobs) listDetachedMetas() []detachedJobMeta {
	if j.stateDir == "" {
		return nil
	}
	entries, err := os.ReadDir(j.stateDir)
	if err != nil {
		return nil
	}
	var metas []detachedJobMeta
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if meta, ok := j.loadDetachedMeta(id); ok {
			metas = append(metas, meta)
		}
	}
	sort.Slice(metas, func(i, j int) bool { return metas[i].StartedAt.After(metas[j].StartedAt) })
	return metas
}

func readDetachedExitCode(exitPath string) (code int, done bool) {
	raw, err := os.ReadFile(exitPath)
	if err != nil {
		return 0, false
	}
	parsed, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil {
		return -1, true
	}
	return parsed, true
}

func readDetachedLog(logPath string, offset, maxChunk int) (output string, nextOffset, skipped int, truncated bool) {
	f, err := os.Open(logPath)
	if err != nil {
		return "", 0, 0, false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", 0, 0, false
	}
	size := info.Size()
	start := int64(offset)
	if start < 0 {
		start = 0
	}
	if start == 0 && maxChunk > 0 && size > int64(maxChunk) {
		skipped = int(size - int64(maxChunk))
		start = size - int64(maxChunk)
		truncated = true
	}
	if start >= size {
		return "", int(size), skipped, truncated
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return "", int(start), skipped, truncated
	}
	limit := int64(maxChunk)
	if limit <= 0 {
		limit = size - start
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return "", int(start), skipped, truncated
	}
	if int64(len(data)) > limit {
		data = data[:limit]
		truncated = true
	}
	return string(data), int(start) + len(data), skipped, truncated
}

func detachedAttachHint(meta detachedJobMeta) string {
	if meta.Backend == "tmux" && meta.TmuxSocket != "" && meta.TmuxSession != "" {
		return fmt.Sprintf("tmux -L %s attach -t %s", meta.TmuxSocket, meta.TmuxSession)
	}
	return ""
}

func (j *Jobs) startDetached(command, shell, dir string, extraEnv map[string]string) (commandOutput, error) {
	if err := j.ensureStateDir(); err != nil {
		return commandOutput{}, err
	}
	id, err := newDetachedJobID()
	if err != nil {
		return commandOutput{}, err
	}
	meta := detachedJobMeta{
		ID:        id,
		Command:   command,
		Shell:     shell,
		Dir:       dir,
		StartedAt: time.Now().UTC(),
		LogPath:   filepath.Join(j.stateDir, id+".log"),
		ExitPath:  filepath.Join(j.stateDir, id+".exit"),
	}
	if err := os.WriteFile(meta.LogPath, nil, 0o600); err != nil {
		return commandOutput{}, err
	}
	meta, err = launchDetachedProcess(meta, extraEnv)
	if err != nil {
		_ = os.Remove(meta.LogPath)
		return commandOutput{}, err
	}
	if err := j.saveDetachedMeta(meta); err != nil {
		_ = stopDetachedProcess(meta)
		return commandOutput{}, err
	}
	return commandOutput{
		Job:           meta.ID,
		Running:       true,
		Detached:      true,
		AttachCommand: detachedAttachHint(meta),
	}, nil
}

func (j *Jobs) readDetached(ctx context.Context, meta detachedJobMeta, in jobInput) (commandOutput, error) {
	if _, done := readDetachedExitCode(meta.ExitPath); !done && in.Stop {
		if err := stopDetachedProcess(meta); err != nil {
			if _, exited := readDetachedExitCode(meta.ExitPath); !exited {
				return commandOutput{}, fmt.Errorf("stop detached job: %w", err)
			}
		}
		deadline := time.Now().Add(2 * time.Second)
		for isDetachedProcessAlive(meta) {
			if time.Now().After(deadline) {
				return commandOutput{}, errors.New("detached job did not stop before the deadline")
			}
			select {
			case <-ctx.Done():
				return commandOutput{}, ctx.Err()
			case <-time.After(30 * time.Millisecond):
			}
		}
		// Preserve a concurrent natural exit. Never synthesize a successful stop
		// when the process identity or the signal could not be confirmed.
		if err := writeStoppedExit(meta.ExitPath); err != nil {
			return commandOutput{}, err
		}
	} else if in.Wait > 0 {
		timer := time.NewTimer(time.Duration(min(in.Wait, 50)) * time.Second)
		defer timer.Stop()
		ticker := time.NewTicker(100 * time.Millisecond)
		defer ticker.Stop()
	waitLoop:
		for {
			if _, done := readDetachedExitCode(meta.ExitPath); done || !isDetachedProcessAlive(meta) {
				break
			}
			select {
			case <-timer.C:
				break waitLoop
			case <-ctx.Done():
				break waitLoop
			case <-ticker.C:
			}
		}
	}
	exitCode, running := detachedStatus(meta)
	output, nextOffset, skipped, truncated := readDetachedLog(meta.LogPath, in.Offset, commandOutputLimit)
	return commandOutput{
		Job:           meta.ID,
		Running:       running,
		Detached:      true,
		ExitCode:      exitCode,
		Output:        output,
		NextOffset:    nextOffset,
		SkippedBytes:  skipped,
		Truncated:     truncated,
		AttachCommand: detachedAttachHint(meta),
	}, nil
}

func detachedStatus(meta detachedJobMeta) (code int, running bool) {
	if code, done := readDetachedExitCode(meta.ExitPath); done {
		return code, false
	}
	if isDetachedProcessAlive(meta) {
		return 0, true
	}
	// It may have exited during the process check. A stale record alone
	// cannot establish successful completion.
	if code, done := readDetachedExitCode(meta.ExitPath); done {
		return code, false
	}
	return -1, false
}

func writeStoppedExit(path string) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if errors.Is(err, os.ErrExist) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = f.WriteString("-1\n")
	return errors.Join(err, f.Close())
}

func (j *Jobs) listAllJobs() commandOutput {
	var summaries []jobSummary
	j.mu.Lock()
	for _, id := range j.order {
		found := j.jobs[id]
		if found == nil {
			continue
		}
		running := true
		exitCode := 0
		select {
		case <-found.done:
			running = false
			exitCode = found.result.ExitCode
		default:
		}
		summaries = append(summaries, jobSummary{
			Job:      id,
			Running:  running,
			Backend:  "memory",
			ExitCode: exitCode,
		})
	}
	j.mu.Unlock()
	for _, meta := range j.listDetachedMetas() {
		exitCode, running := detachedStatus(meta)
		summaries = append(summaries, jobSummary{
			Job:           meta.ID,
			Running:       running,
			Detached:      true,
			Backend:       meta.Backend,
			ExitCode:      exitCode,
			StartedAt:     meta.StartedAt.Format(time.RFC3339),
			AttachCommand: detachedAttachHint(meta),
		})
	}
	if summaries == nil {
		summaries = []jobSummary{}
	}
	return commandOutput{Jobs: summaries}
}
