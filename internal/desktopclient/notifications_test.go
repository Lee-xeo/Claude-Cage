package desktopclient

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func notificationRequest(s *Endpoint, method string, body io.Reader) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "/api/client/notifications", body)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.NotificationPreferences(w, r)
	return w
}

func TestNotificationPatchMergesAfterReadingRequest(t *testing.T) {
	profile := t.TempDir()
	state := &State{}
	first := &Endpoint{State: state, Profile: profile}
	second := &Endpoint{State: state, Profile: profile}

	// Finish the second edit while the first view is still sending its body.
	reader, writer := io.Pipe()
	defer writer.Close()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		defer reader.Close()
		done <- notificationRequest(first, http.MethodPost, reader)
	}()
	if _, err := io.WriteString(writer, `{"sound":`); err != nil {
		t.Fatal(err)
	}
	saved := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		saved <- notificationRequest(second, http.MethodPost, strings.NewReader(`{"approval":"always"}`))
	}()
	select {
	case w := <-saved:
		if w.Code != http.StatusOK {
			t.Fatalf("second edit: %d %s", w.Code, w.Body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("reading an incomplete request blocked another edit")
	}
	if _, err := io.WriteString(writer, `false}`); err != nil {
		t.Fatal(err)
	}
	writer.Close()
	w := <-done
	want := NotificationPreferences{TurnCompletion: "off", Approval: "always", Sound: false}
	var got NotificationPreferences
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || got != want {
		t.Fatalf("merged reply: %d %s, want %+v", w.Code, w.Body, want)
	}
	if got = LoadNotificationPreferences(profile); got != want {
		t.Fatalf("stored %+v, want %+v", got, want)
	}
}

func TestNotificationReadErrorPreservesExistingFile(t *testing.T) {
	profile := t.TempDir()
	s := &Endpoint{State: &State{}, Profile: profile}
	path := filepath.Join(profile, NotificationPreferenceFile)
	const broken = `{"approval":"always","sound":`
	if err := os.WriteFile(path, []byte(broken), 0600); err != nil {
		t.Fatal(err)
	}
	if got := LoadNotificationPreferences(profile); got != defaultNotificationPreferences() {
		t.Fatalf("background defaults: %+v", got)
	}
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		w := notificationRequest(s, method, strings.NewReader(`{"sound":true}`))
		if w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), profile) {
			t.Errorf("%s: %d %s", method, w.Code, w.Body)
		}
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != broken {
		t.Fatalf("changed unreadable preferences: %q, %v", data, err)
	}
}

func TestNotificationPatchKeepsLegacyChoicesAndRejectsBadFields(t *testing.T) {
	profile := t.TempDir()
	s := &Endpoint{State: &State{}, Profile: profile}
	path := filepath.Join(profile, NotificationPreferenceFile)
	if err := os.WriteFile(path, []byte(`{"approval":"unfocused","sound":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	w := notificationRequest(s, http.MethodPost, strings.NewReader(`{"turn_completion":"always"}`))
	want := NotificationPreferences{TurnCompletion: "always", Approval: "unfocused", Sound: false}
	if w.Code != http.StatusOK || LoadNotificationPreferences(profile) != want {
		t.Fatalf("partial edit: %d %s", w.Code, w.Body)
	}
	for _, body := range []string{`{"turn_completion":""}`, `{"approval":"bad"}`, `{"sound":"false"}`, `{"extra":true}`} {
		w = notificationRequest(s, http.MethodPost, strings.NewReader(body))
		if w.Code != http.StatusBadRequest || LoadNotificationPreferences(profile) != want {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
	}
}
