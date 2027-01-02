package workbench

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"

	"github.com/Lee-xeo/Claude-Cage/internal/desktopclient"
	"github.com/Lee-xeo/Claude-Cage/internal/host"
)

// The local launcher has its own opt-in. It cannot be switched on by
// importing a project or by saving a remote workbench's general settings.
type thirdPartySettings struct {
	LocalMCP bool   `json:"local_mcp"`
	Enabled  bool   `json:"enabled"`
	Account  string `json:"account"`
}

func thirdPartyFile(profile string) string {
	return filepath.Join(profile, "third-party.json")
}

func readThirdParty(profile string) (thirdPartySettings, error) {
	var settings thirdPartySettings
	data, err := os.ReadFile(thirdPartyFile(profile))
	if errors.Is(err, os.ErrNotExist) {
		return settings, nil
	}
	if err != nil {
		return settings, err
	}
	err = json.Unmarshal(data, &settings)
	return settings, err
}

func enabledThirdParty(profile string) (thirdPartySettings, error) {
	settings, err := readThirdParty(profile)
	if err == nil && !settings.Enabled {
		err = errors.New("请在 Cage 设置中开启第三方接入")
	}
	return settings, err
}

func (s *Server) thirdParty(w http.ResponseWriter, r *http.Request) {
	if !s.hasTrustedView(r) || s.pairedPhoneRoom(r) != nil || desktopclient.RequestInitiator(r) == desktopclient.JobInitiatorAgent {
		http.Error(w, "请在本机 Cage 窗口中管理第三方接入", http.StatusForbidden)
		return
	}
	path := filepath.Join(filepath.Dir(s.exe), host.ThirdPartyExecutable())
	if r.Method == http.MethodPost {
		var input thirdPartySettings
		if !readJSON(w, r, &input) {
			return
		}
		if input.Enabled {
			if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
				requestError(w, errors.New("找不到 Claude Code 接入程序，请检查安装"))
				return
			}
			if input.Account != "" {
				if _, err := s.thirdPartyAccount(input.Account); err != nil {
					requestError(w, err)
					return
				}
			}
		}
		// Serialize revocation with hostCLIStart's settings check and publication.
		s.op.Lock()
		defer s.op.Unlock()
		if err := writePrivate(thirdPartyFile(s.profile), input); err != nil {
			requestError(w, err)
			return
		}
		if !input.Enabled || !input.LocalMCP {
			s.mu.Lock()
			for use := range s.hostCLIUses {
				if use.mcp != nil {
					use.mcp.revoke()
				}
			}
			s.mu.Unlock()
		}
	}
	settings, err := readThirdParty(s.profile)
	if err != nil {
		requestError(w, err)
		return
	}
	var config string
	if !desktopclient.SameControllerConfig(s.configPath, host.DefaultConfigPath()) {
		config = s.configPath
	}
	jsonReply(w, struct {
		thirdPartySettings
		Path   string `json:"path"`
		Config string `json:"config,omitempty"`
	}{settings, path, config})
}

func (s *Server) thirdPartyAccount(id string) (claudeSelection, error) {
	list, err := s.cliAccountRoster()
	if err != nil {
		return claudeSelection{}, err
	}
	selected, err := list.explicitCodeAccount(id)
	if err != nil {
		return claudeSelection{}, errors.New("第三方接入所选的 Claude 账号不可用，请在 Cage 设置中重新选择")
	}
	return selected, nil
}
