package appupdate

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/version"
)

func rateLimitedResponse(req *http.Request, reset time.Time) *http.Response {
	h := make(http.Header)
	h.Set("X-RateLimit-Remaining", "0")
	h.Set("X-RateLimit-Reset", strconv.FormatInt(reset.Unix(), 10))
	return &http.Response{
		StatusCode:    http.StatusForbidden,
		Header:        h,
		Body:          io.NopCloser(strings.NewReader(`{"message":"API rate limit exceeded"}`)),
		ContentLength: -1,
		Request:       req,
	}
}

func TestStableReleaseFallsBackWhenGitHubAPIRateLimited(t *testing.T) {
	payload := "Cage windows installer binary"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(payload)))
	sums := digest + "  Cage-0.2.9-windows-amd64-setup.exe\n" +
		strings.Repeat("b", 64) + "  Cage-0.2.9-macos-arm64.dmg\n"
	reset := time.Now().Add(20 * time.Minute).UTC().Truncate(time.Second)

	const (
		latestURL = "https://github.com/" + repository + "/releases/latest"
		tagURL    = "https://github.com/" + repository + "/releases/tag/v0.2.9"
		baseDL    = "https://github.com/" + repository + "/releases/download/v0.2.9/"
		assetName = "Cage-0.2.9-windows-amd64-setup.exe"
		cdnURL    = "https://release-assets.githubusercontent.com/github-production-release-asset/0.2.9/setup.exe"
	)

	var sumsCalls atomic.Int32
	client := updateHTTPClient(roundTrip(func(req *http.Request) (*http.Response, error) {
		switch req.URL.String() {
		case releasesURL:
			return rateLimitedResponse(req, reset), nil
		case latestURL:
			h := make(http.Header)
			h.Set("Location", tagURL)
			return &http.Response{StatusCode: http.StatusFound, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		case baseDL + "SHA256SUMS":
			sumsCalls.Add(1)
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(sums)), ContentLength: int64(len(sums)), Request: req}, nil
		case baseDL + assetName:
			h := make(http.Header)
			h.Set("Location", cdnURL)
			return &http.Response{StatusCode: http.StatusFound, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		case cdnURL:
			if req.Method == http.MethodHead {
				return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), ContentLength: int64(len(payload)), Request: req}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(payload)), ContentLength: int64(len(payload)), Request: req}, nil
		default:
			t.Fatalf("unexpected request: %s %s", req.Method, req.URL)
			return nil, nil
		}
	}))

	// Older stable version discovers v0.2.9 and completes verified download without GitHub API.
	c, err := findReleaseFor(context.Background(), client, "0.2.8", "windows", "amd64")
	if err != nil {
		t.Fatalf("expected fallback candidate, got error: %v", err)
	}
	if c == nil || c.Version != "0.2.9" || c.Archive.Name != assetName || c.Archive.Size != int64(len(payload)) {
		t.Fatalf("unexpected candidate: %#v", c)
	}
	configPath := filepath.Join(t.TempDir(), "config.json")
	state, err := fetchArchive(context.Background(), client, configPath, *c, "Cage-setup.exe", State{CurrentVersion: "0.2.8"}, func(State) {})
	if err != nil {
		t.Fatalf("fetchArchive failed: %v", err)
	}
	if state.Phase != "downloaded" || state.SHA256 != digest {
		t.Fatalf("unexpected download state: %+v", state)
	}
	got, err := os.ReadFile(state.ArchivePath)
	if err != nil || string(got) != payload {
		t.Fatalf("downloaded bytes mismatch: %q %v", got, err)
	}

	// Already on latest stable version reports current without downloading SHA256SUMS again.
	before := sumsCalls.Load()
	c, err = findReleaseFor(context.Background(), client, "0.2.9", "windows", "amd64")
	if err != nil || c != nil {
		t.Fatalf("expected current (nil, nil), got %#v, %v", c, err)
	}
	if sumsCalls.Load() != before {
		t.Fatalf("current stable check unexpectedly fetched SHA256SUMS")
	}
}

func TestFallbackRespectsPrereleaseChannelAndSecurityGuards(t *testing.T) {
	reset := time.Now().Add(15 * time.Minute).UTC().Truncate(time.Second)
	const latestURL = "https://github.com/" + repository + "/releases/latest"

	for _, tc := range []struct {
		name     string
		current  string
		location string
		sums     string
		headSize int64
	}{
		{
			name:     "prerelease channel does not fall back to stable",
			current:  "0.3.0-rc.1",
			location: "https://github.com/" + repository + "/releases/tag/v0.2.9",
		},
		{
			name:     "redirect to foreign repo is rejected",
			current:  "0.2.8",
			location: "https://github.com/evil/Claude-Cage/releases/tag/v0.2.9",
		},
		{
			name:     "redirect to download CDN host is rejected",
			current:  "0.2.8",
			location: "https://release-assets.githubusercontent.com/" + repository + "/releases/tag/v0.2.9",
		},
		{
			name:     "redirect to objects CDN host is rejected",
			current:  "0.2.8",
			location: "https://objects.githubusercontent.com/" + repository + "/releases/tag/v0.2.9",
		},
		{
			name:     "redirect to prerelease tag is rejected",
			current:  "0.2.8",
			location: "https://github.com/" + repository + "/releases/tag/v0.3.0-rc.1",
		},
		{
			name:     "missing platform asset in SHA256SUMS keeps rate-limit error",
			current:  "0.2.8",
			location: "https://github.com/" + repository + "/releases/tag/v0.2.9",
			sums:     strings.Repeat("a", 64) + "  Cage-0.2.9-macos-arm64.dmg\n",
			headSize: 100,
		},
		{
			name:     "unknown asset size from HEAD keeps rate-limit error",
			current:  "0.2.8",
			location: "https://github.com/" + repository + "/releases/tag/v0.2.9",
			sums:     strings.Repeat("a", 64) + "  Cage-0.2.9-windows-amd64-setup.exe\n",
			headSize: -1,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := updateHTTPClient(roundTrip(func(req *http.Request) (*http.Response, error) {
				switch req.URL.String() {
				case releasesURL:
					return rateLimitedResponse(req, reset), nil
				case latestURL:
					h := make(http.Header)
					h.Set("Location", tc.location)
					return &http.Response{StatusCode: http.StatusFound, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
				case "https://github.com/" + repository + "/releases/download/v0.2.9/SHA256SUMS":
					return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(tc.sums)), ContentLength: int64(len(tc.sums)), Request: req}, nil
				case "https://github.com/" + repository + "/releases/download/v0.2.9/Cage-0.2.9-windows-amd64-setup.exe":
					return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), ContentLength: tc.headSize, Request: req}, nil
				default:
					return &http.Response{StatusCode: http.StatusNotFound, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
				}
			}))
			c, err := findReleaseFor(context.Background(), client, tc.current, "windows", "amd64")
			if c != nil || err == nil {
				t.Fatalf("expected rate-limit error, got candidate=%#v err=%v", c, err)
			}
			var delayed interface{ RetryAt() time.Time }
			if !asRetryAt(err, &delayed) || !delayed.RetryAt().Equal(reset) {
				t.Fatalf("expected original retryAt %s, got %v", reset, err)
			}
		})
	}
}

func asRetryAt(err error, target *interface{ RetryAt() time.Time }) bool {
	if delayed, ok := err.(interface{ RetryAt() time.Time }); ok {
		*target = delayed
		return true
	}
	return false
}

func TestAboutCheckReleaseFallsBackWhileSourceKeepsRateLimitRetryAt(t *testing.T) {
	reset := time.Now().Add(10 * time.Minute).UTC().Truncate(time.Second)
	var commitCalls atomic.Int32
	client := updateHTTPClient(roundTrip(func(req *http.Request) (*http.Response, error) {
		switch req.URL.String() {
		case repositoryAPI + "/commits/main":
			commitCalls.Add(1)
			return rateLimitedResponse(req, reset), nil
		case releasesURL:
			return rateLimitedResponse(req, reset), nil
		case "https://github.com/" + repository + "/releases/latest":
			h := make(http.Header)
			h.Set("Location", "https://github.com/"+repository+"/releases/tag/v0.2.9")
			return &http.Response{StatusCode: http.StatusFound, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		default:
			t.Fatalf("unexpected request: %s", req.URL)
			return nil, nil
		}
	}))

	var checks AboutChecks
	build := version.Build{Version: "0.2.8", Commit: strings.Repeat("a", 40)}
	first := checks.check(context.Background(), client, build)
	if first.Release.Status != "available" || first.Release.Scope != "stable" || first.Release.Version != "0.2.9" || first.Release.RetryAt != "" {
		t.Fatalf("expected fallback release 0.2.9 with stable scope, got %+v", first.Release)
	}
	if first.Source.Status != "failed" || first.Source.RetryAt != reset.Format(time.RFC3339) {
		t.Fatalf("expected source to keep rate limit retryAt %s, got %+v", reset.Format(time.RFC3339), first.Source)
	}

	// Reopening before reset keeps the source cooldown without hitting commits/main again,
	// while still resolving the stable release via fallback.
	second := checks.check(context.Background(), client, build)
	if commitCalls.Load() != 1 {
		t.Fatalf("expected commits/main to stay cooled down, got %d calls", commitCalls.Load())
	}
	if second.Release.Status != "available" || second.Release.Scope != "stable" || second.Release.Version != "0.2.9" {
		t.Fatalf("expected release to remain available during source cooldown, got %+v", second.Release)
	}
	if second.Source.Status != "failed" || second.Source.RetryAt != reset.Format(time.RFC3339) {
		t.Fatalf("expected source cooldown preserved, got %+v", second.Source)
	}
}

func TestFallbackTimeoutAfterRateLimitDoesNotLockIntoCooldown(t *testing.T) {
	reset := time.Now().Add(30 * time.Minute).UTC().Truncate(time.Second)
	client := updateHTTPClient(roundTrip(func(req *http.Request) (*http.Response, error) {
		switch req.URL.String() {
		case releasesURL:
			return rateLimitedResponse(req, reset), nil
		case "https://github.com/" + repository + "/releases/latest":
			return nil, context.DeadlineExceeded
		default:
			t.Fatalf("unexpected request: %s", req.URL)
			return nil, nil
		}
	}))

	// Check path: first request explicitly rate-limited, second fallback request times out.
	c, err := findReleaseFor(context.Background(), client, "0.2.8", "windows", "amd64")
	if c != nil || err == nil {
		t.Fatalf("expected timeout error, got candidate=%#v err=%v", c, err)
	}
	var delayed interface{ RetryAt() time.Time }
	if asRetryAt(err, &delayed) {
		t.Fatalf("timeout after rate limit must not lock into API cooldown: %v", err)
	}

	// About release check: timeout clears RetryAt so user can retry immediately.
	item := checkPublishedRelease(context.Background(), client, "0.2.8")
	if item.Status != "failed" || item.RetryAt != "" {
		t.Fatalf("expected retryable failure without API cooldown, got %+v", item)
	}
}

func TestFullUpdaterCheckToDownloadUnderAPIRateLimit(t *testing.T) {
	payload := "full-check-to-download-payload"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(payload)))
	sums := digest + "  Cage-0.2.9-macos-arm64.dmg\n" +
		digest + "  Cage-0.2.9-macos-amd64.dmg\n" +
		digest + "  Cage-0.2.9-windows-amd64-setup.exe\n" +
		digest + "  Cage-0.2.9-linux-amd64.deb\n" +
		digest + "  Cage-0.2.9-android-arm64.apk\n"
	reset := time.Now().Add(20 * time.Minute).UTC().Truncate(time.Second)

	const (
		latestURL = "https://github.com/" + repository + "/releases/latest"
		tagURL    = "https://github.com/" + repository + "/releases/tag/v0.2.9"
		baseDL    = "https://github.com/" + repository + "/releases/download/v0.2.9/"
		cdnURL    = "https://release-assets.githubusercontent.com/github-production-release-asset/0.2.9/asset"
	)

	client := updateHTTPClient(roundTrip(func(req *http.Request) (*http.Response, error) {
		switch {
		case req.URL.String() == releasesURL:
			return rateLimitedResponse(req, reset), nil
		case req.URL.String() == latestURL:
			h := make(http.Header)
			h.Set("Location", tagURL)
			return &http.Response{StatusCode: http.StatusFound, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		case req.URL.String() == baseDL+"SHA256SUMS":
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(sums)), ContentLength: int64(len(sums)), Request: req}, nil
		case strings.HasPrefix(req.URL.String(), baseDL+"Cage-0.2.9-"):
			h := make(http.Header)
			h.Set("Location", cdnURL)
			return &http.Response{StatusCode: http.StatusFound, Header: h, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
		case req.URL.String() == cdnURL:
			if req.Method == http.MethodHead {
				return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("")), ContentLength: int64(len(payload)), Request: req}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(payload)), ContentLength: int64(len(payload)), Request: req}, nil
		default:
			t.Fatalf("unexpected request: %s %s", req.Method, req.URL)
			return nil, nil
		}
	}))

	c, err := findRelease(context.Background(), client, "0.2.8")
	if err != nil || c == nil || c.Version != "0.2.9" {
		t.Fatalf("findRelease under rate limit failed: candidate=%#v err=%v", c, err)
	}
	configPath := filepath.Join(t.TempDir(), "config.json")
	var phases []string
	state, err := fetchArchive(context.Background(), client, configPath, *c, c.Archive.Name, State{CurrentVersion: "0.2.8"}, func(st State) {
		phases = append(phases, st.Phase)
	})
	if err != nil || state.Phase != "downloaded" || state.SHA256 != digest {
		t.Fatalf("full download path failed: state=%+v err=%v phases=%v", state, err, phases)
	}
	data, err := os.ReadFile(state.ArchivePath)
	if err != nil || string(data) != payload {
		t.Fatalf("downloaded archive mismatch: %q %v", data, err)
	}
}
