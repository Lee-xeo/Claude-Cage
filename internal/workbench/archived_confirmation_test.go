package workbench

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
)

func TestArchiveConfirmationTracksSnapshot(t *testing.T) {
	s, id, project := metadataFixture(t)
	snapshot := func(archived bool) mobileSummary {
		t.Helper()
		rows, err := s.mobileCLI.summaries(s.profile, map[string]bool{project: true}, archived)
		if err != nil || len(rows) != 1 || rows[0].ID != id {
			t.Fatalf("unexpected catalog: %d rows, %v", len(rows), err)
		}
		raw, err := json.Marshal(rows[0])
		if err != nil || bytes.Contains(raw, []byte(`"archive_version":`)) != archived {
			t.Fatalf("wrong archive_version visibility for archived=%t: %v", archived, err)
		}
		return rows[0]
	}
	set := func(archived bool) {
		t.Helper()
		if err := s.setSessionArchived(id, archived, nil); err != nil {
			t.Fatal(err)
		}
	}
	snapshot(false)
	set(true)
	first := snapshot(true)
	same := snapshot(true)
	if first.ArchiveVersion == "" || !same.matchesArchiveVersion(&first.ArchiveVersion) || !same.matchesArchiveVersion(nil) {
		t.Fatal("unchanged archive or legacy confirmation was rejected")
	}
	set(false)
	snapshot(false)
	set(true)
	second := snapshot(true)
	if second.matchesArchiveVersion(&first.ArchiveVersion) {
		t.Fatal("re-archiving reused the previous version")
	}
	s.mobileCLI = mobileCLIStore{}
	if snapshot(true).matchesArchiveVersion(&second.ArchiveVersion) {
		t.Fatal("host restart reused the previous version")
	}
	raw, err := os.ReadFile(mobileRecordPath(s.profile, id))
	if err != nil || bytes.Contains(raw, []byte(`"archive_version"`)) {
		t.Fatal("the read-only archive version leaked into storage", err)
	}
}

func TestArchiveConfirmationRejectsStaleVersion(t *testing.T) {
	for name, path := range map[string]string{"desktop": "/api/cli/sessions/", "phone": "/api/mobile/cli/sessions/"} {
		t.Run(name, func(t *testing.T) {
			s, id, project := metadataFixture(t)
			if err := s.setSessionArchived(id, true, nil); err != nil {
				t.Fatal(err)
			}
			read := func() []byte {
				t.Helper()
				raw, err := os.ReadFile(mobileRecordPath(s.profile, id))
				if err != nil {
					t.Fatal(err)
				}
				return raw
			}
			before := read()
			route := path + id + "/purge"
			missing := request(s, "POST", route, s.origin, `{"archive_version":"stale"}`, true)
			if missing.Code != http.StatusBadRequest {
				t.Fatal("expected a missing confirmation error", missing.Code)
			}
			for _, body := range []string{`{"confirm":true,"archive_version":"stale"}`, `{"confirm":true,"archive_version":""}`} {
				w := request(s, "POST", route, s.origin, body, true)
				if w.Code != http.StatusConflict || strings.TrimSpace(w.Body.String()) != "会话已变化，请重新核对后再决定是否删除。" {
					t.Fatalf("expected the archive conflict response: %d %s", w.Code, w.Body.String())
				}
				if !bytes.Equal(before, read()) {
					t.Fatal("stale confirmation modified the saved archive")
				}
				rows, err := s.mobileCLI.summaries(s.profile, map[string]bool{project: true}, true)
				if err != nil || len(rows) != 1 || rows[0].Deleting || rows[0].Purged {
					t.Fatalf("unexpected archive state after rejection: %d rows, %v", len(rows), err)
				}
			}
		})
	}
}
