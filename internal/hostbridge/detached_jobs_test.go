package hostbridge

import (
	"context"
	"runtime"
	"strings"
	"testing"
	"time"
)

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
