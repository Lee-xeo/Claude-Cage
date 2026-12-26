package hostbridge

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/Lee-xeo/Claude-Cage/shared/processid"
)

func TestDetachedOptionsRejectedBeforeApproval(t *testing.T) {
	c := Command{Approve: func(context.Context, CommandRequest) error {
		t.Fatal("unsupported options reached approval")
		return nil
	}}
	for _, input := range []commandInput{
		{Command: "echo sample", Detached: true, Stdin: "input"},
		{Command: "echo sample", Detached: true, TimeoutSeconds: 30},
	} {
		if _, err := c.run(t.Context(), input); err == nil || !strings.Contains(err.Error(), "detached jobs") {
			t.Fatalf("unsupported combination accepted or misreported: %v", err)
		}
	}
}

func TestDetachedStopHonorsExitAndIdentity(t *testing.T) {
	if os.Getenv("CAGE_DETACHED_TEST_SLEEP") == "1" {
		time.Sleep(30 * time.Second)
		return
	}
	// The only process this test may target is its own temporary helper.
	child := exec.Command(os.Args[0], "-test.run=^TestDetachedStopHonorsExitAndIdentity$")
	child.Env = append(os.Environ(), "CAGE_DETACHED_TEST_SLEEP=1")
	hideWindow(child)
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = child.Process.Kill()
		_ = child.Wait()
	}()
	dir := t.TempDir()
	j := NewJobsInDir(dir)
	defer j.Close()
	meta := detachedJobMeta{Backend: "process", PID: child.Process.Pid, ExitPath: filepath.Join(dir, "job.exit")}
	for _, token := range []string{"", "previous-process"} {
		meta.StartToken = token
		if _, err := j.readDetached(t.Context(), meta, jobInput{Stop: true}); err == nil {
			t.Fatal("stop accepted unverified process identity")
		}
		if _, err := os.Stat(meta.ExitPath); !os.IsNotExist(err) {
			t.Fatalf("failed stop fabricated an exit code: %v", err)
		}
	}
	meta.StartToken = processid.StartToken(meta.PID)
	if !isDetachedProcessAlive(meta) {
		t.Fatal("helper process disappeared after stale stop")
	}
	if err := os.WriteFile(meta.ExitPath, []byte("23\n"), 0600); err != nil {
		t.Fatal(err)
	}
	out, err := j.readDetached(t.Context(), meta, jobInput{Stop: true})
	if err != nil || out.Running || out.ExitCode != 23 || !isDetachedProcessAlive(meta) {
		t.Fatalf("stopping a completed job touched the process or result: %+v, %v", out, err)
	}
}

func TestDetachedJobSurvivesJobsCloseAndListsIncrementally(t *testing.T) {
	dir := t.TempDir()
	workDir := t.TempDir()
	j1 := NewJobsInDir(dir)

	cmd := "printf 'hello-detached\\n'"
	if runtime.GOOS == "windows" {
		cmd = "Write-Output 'hello-detached'"
	}
	started, err := j1.startDetached(cmd, "", workDir, nil)
	if err != nil {
		t.Fatalf("startDetached: %v", err)
	}
	if !started.Detached || started.Job == "" {
		t.Fatalf("unexpected started output: %+v", started)
	}
	// Closing the first manager must NOT kill the detached job.
	j1.Close()

	// Rediscover the detached job from a fresh manager.
	j2 := NewJobsInDir(dir)
	defer j2.Close()

	listed, err := j2.read(context.Background(), jobInput{List: true})
	if err != nil {
		t.Fatalf("list jobs: %v", err)
	}
	found := false
	for _, s := range listed.Jobs {
		if s.Job == started.Job && s.Detached {
			found = true
		}
	}
	if !found {
		t.Fatalf("detached job %q missing from list: %+v", started.Job, listed.Jobs)
	}

	res, err := j2.read(context.Background(), jobInput{Job: started.Job, Wait: 10})
	if err != nil {
		t.Fatalf("read detached job: %v", err)
	}
	if res.Running || res.ExitCode != 0 || !strings.Contains(res.Output, "hello-detached") {
		t.Fatalf("unexpected detached job result: %+v", res)
	}
	if res.NextOffset <= 0 {
		t.Fatalf("expected positive next offset, got %d", res.NextOffset)
	}
	tail, err := j2.read(context.Background(), jobInput{Job: started.Job, Offset: res.NextOffset})
	if err != nil || tail.Output != "" {
		t.Fatalf("expected empty incremental tail read, got %+v err=%v", tail, err)
	}

	// Ensure a long-running detached job stops cleanly before tempdir cleanup.
	longCmd := "sleep 30"
	if runtime.GOOS == "windows" {
		longCmd = "Start-Sleep -Seconds 30"
	}
	longJob, err := j2.startDetached(longCmd, "", workDir, nil)
	if err != nil {
		t.Fatalf("start long detached job: %v", err)
	}
	stopped, err := j2.read(context.Background(), jobInput{Job: longJob.Job, Stop: true})
	if err != nil {
		t.Fatalf("stop detached job: %v", err)
	}
	if stopped.Running {
		// Brief grace retry for OS teardown.
		time.Sleep(200 * time.Millisecond)
		if again, _ := j2.read(context.Background(), jobInput{Job: longJob.Job}); again.Running {
			t.Fatalf("expected stopped detached job not running: %+v", again)
		}
	}
}
