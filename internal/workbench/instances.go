package workbench

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"

	"al.essio.dev/pkg/shellescape"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/Lee-xeo/Claude-Cage/internal/instances"
)

// Package-level hook for testing detached instance launch without spawning GUI windows.
var launchInstanceFunc = func(exe, configPath string) error {
	cmd := exec.Command(exe, "desktop")
	cmd.Env = append(os.Environ(), cage.ConfigEnv+"="+configPath)
	return cmd.Start()
}

func (s *Server) listInstances(w http.ResponseWriter, r *http.Request) {
	root := instances.RegistryRoot(s.profile)
	items, err := instances.List(root, s.configPath)
	if err != nil {
		requestError(w, err)
		return
	}
	jsonReply(w, map[string]any{
		"instances":           items,
		"current_config_path": s.configPath,
		"registry_root":       root,
	})
}

func (s *Server) createInstance(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	root := instances.RegistryRoot(s.profile)
	inst, err := instances.Create(root, body.Name, body.Description)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	jsonReply(w, map[string]any{
		"instance":       inst,
		"launch_command": fmt.Sprintf("%s=%s cage desktop", cage.ConfigEnv, shellescape.Quote(filepath.ToSlash(inst.ConfigPath))),
	})
}

func (s *Server) launchInstance(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	root := instances.RegistryRoot(s.profile)
	inst, ok, err := instances.Get(root, id, s.configPath)
	if err != nil {
		requestError(w, err)
		return
	}
	if !ok {
		http.Error(w, "未找到指定实例", http.StatusNotFound)
		return
	}
	exe := s.exe
	if exe == "" {
		exe, _ = os.Executable()
	}
	if err := launchInstanceFunc(exe, inst.ConfigPath); err != nil {
		http.Error(w, "启动实例失败："+err.Error(), http.StatusInternalServerError)
		return
	}
	jsonReply(w, map[string]any{
		"launched": true,
		"instance": inst,
	})
}

func (s *Server) removeInstance(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	removeData := r.URL.Query().Get("remove_data") == "1"
	root := instances.RegistryRoot(s.profile)
	if err := instances.Remove(root, id, s.configPath, removeData); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	jsonReply(w, map[string]any{"removed": true, "id": id})
}
