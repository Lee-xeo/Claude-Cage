package workbench

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/Lee-xeo/Claude-Cage/internal/instances"
)

func TestInstancesHTTPEndpoints(t *testing.T) {
	s := testServer(t)
	var launchedCfg string
	old := launchInstanceFunc
	launchInstanceFunc = func(_, configPath string) error {
		launchedCfg = configPath
		return nil
	}
	t.Cleanup(func() { launchInstanceFunc = old })

	// Create instance.
	created := request(s, http.MethodPost, "/api/instances", s.origin, `{"name":"Client A","description":"dedicated egress"}`, true)
	if created.Code != http.StatusOK {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	var createResp struct {
		Instance      instances.Instance `json:"instance"`
		LaunchCommand string             `json:"launch_command"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &createResp); err != nil {
		t.Fatal(err)
	}
	if createResp.Instance.ID == "" || createResp.LaunchCommand == "" {
		t.Fatalf("unexpected create response: %+v", createResp)
	}

	// List shows default + created.
	listed := request(s, http.MethodGet, "/api/instances", "", "", true)
	if listed.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listed.Code, listed.Body.String())
	}
	var listResp struct {
		Instances []instances.Instance `json:"instances"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Instances) != 2 {
		t.Fatalf("expected 2 instances, got %+v", listResp.Instances)
	}

	// Launch invokes hook with the instance's ConfigPath.
	launched := request(s, http.MethodPost, "/api/instances/"+createResp.Instance.ID+"/launch", s.origin, `{}`, true)
	if launched.Code != http.StatusOK || launchedCfg != createResp.Instance.ConfigPath {
		t.Fatalf("launch status=%d launchedCfg=%q want=%q body=%s", launched.Code, launchedCfg, createResp.Instance.ConfigPath, launched.Body.String())
	}

	// Delete removes it.
	deleted := request(s, http.MethodDelete, "/api/instances/"+createResp.Instance.ID+"?remove_data=1", s.origin, "", true)
	if deleted.Code != http.StatusOK {
		t.Fatalf("delete status=%d body=%s", deleted.Code, deleted.Body.String())
	}
}
