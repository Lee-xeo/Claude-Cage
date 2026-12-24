// Package instances manages multiple hard-isolated Cage configuration profiles
// sharing a single registry file while keeping disks, identities and proxies separate.
package instances

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Lee-xeo/Claude-Cage/internal/cage"
	"github.com/Lee-xeo/Claude-Cage/internal/guestprofile"
	"github.com/Lee-xeo/Claude-Cage/internal/host"
)

const (
	RegistryFilename = "instances.json"
	DefaultID        = "default"
)

var (
	idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,31}$`)
	reserved  = map[string]bool{
		"default":   true,
		"state":     true,
		"logs":      true,
		"cache":     true,
		"plugins":   true,
		"instances": true,
	}
)

type Instance struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description,omitempty"`
	ConfigPath  string    `json:"config_path"`
	ProfileDir  string    `json:"profile_dir"`
	CreatedAt   time.Time `json:"created_at"`
	Default     bool      `json:"default,omitempty"`
	Current     bool      `json:"current,omitempty"`
	Running     bool      `json:"running,omitempty"`
}

type registryFile struct {
	Version   int        `json:"version"`
	Instances []Instance `json:"instances"`
}

func DefaultRootDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude-cage")
}

// RegistryRoot resolves the shared root directory even when running inside
// <root>/instances/<id>, so every instance observes the same registry.
func RegistryRoot(currentProfile string) string {
	clean := filepath.Clean(currentProfile)
	parent := filepath.Dir(clean)
	if filepath.Base(parent) == "instances" {
		return filepath.Dir(parent)
	}
	return clean
}

func registryPath(rootDir string) string {
	return filepath.Join(rootDir, RegistryFilename)
}

func loadRegistry(rootDir string) (registryFile, error) {
	raw, err := os.ReadFile(registryPath(rootDir))
	if err != nil {
		if os.IsNotExist(err) {
			return registryFile{Version: 1, Instances: []Instance{}}, nil
		}
		return registryFile{}, err
	}
	var reg registryFile
	if err := json.Unmarshal(raw, &reg); err != nil {
		return registryFile{}, fmt.Errorf("invalid instances registry: %w", err)
	}
	if reg.Instances == nil {
		reg.Instances = []Instance{}
	}
	return reg, nil
}

func writeJSONAtomic(path string, value any, perm os.FileMode) error {
	if err := host.EnsurePrivateDir(filepath.Dir(path)); err != nil {
		return err
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if err := host.ProtectFile(tmpPath); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return os.Rename(tmpPath, path)
}

func slugFromName(name string) string {
	lower := strings.ToLower(strings.TrimSpace(name))
	var b strings.Builder
	lastDash := false
	for i := 0; i < len(lower); i++ {
		c := lower[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			b.WriteByte(c)
			lastDash = false
		} else if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
		if b.Len() >= 28 {
			break
		}
	}
	slug := strings.Trim(b.String(), "-")
	if len(slug) < 2 || !idPattern.MatchString(slug) || reserved[slug] {
		var raw [3]byte
		_, _ = rand.Read(raw[:])
		return "env-" + hex.EncodeToString(raw[:])
	}
	return slug
}

func samePath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	absA, errA := filepath.Abs(a)
	absB, errB := filepath.Abs(b)
	if errA != nil || errB != nil {
		return filepath.Clean(a) == filepath.Clean(b)
	}
	return filepath.Clean(absA) == filepath.Clean(absB)
}

func profileRunning(profileDir string) bool {
	data, err := os.ReadFile(filepath.Join(profileDir, "control.json"))
	if err != nil || len(data) == 0 {
		return false
	}
	var ctrl struct {
		PID int `json:"pid"`
	}
	if json.Unmarshal(data, &ctrl) != nil || ctrl.PID <= 0 {
		return false
	}
	return processAlive(ctrl.PID)
}

func List(rootDir, currentConfigPath string) ([]Instance, error) {
	reg, err := loadRegistry(rootDir)
	if err != nil {
		return nil, err
	}
	defaultCfg := filepath.Join(rootDir, "config.json")
	out := make([]Instance, 0, len(reg.Instances)+1)
	out = append(out, Instance{
		ID:         DefaultID,
		Name:       "默认环境",
		ConfigPath: defaultCfg,
		ProfileDir: rootDir,
		Default:    true,
		Current:    samePath(defaultCfg, currentConfigPath),
		Running:    profileRunning(rootDir),
	})
	for _, inst := range reg.Instances {
		inst.Current = samePath(inst.ConfigPath, currentConfigPath)
		inst.Running = profileRunning(inst.ProfileDir)
		out = append(out, inst)
	}
	return out, nil
}

func Get(rootDir, id, currentConfigPath string) (Instance, bool, error) {
	items, err := List(rootDir, currentConfigPath)
	if err != nil {
		return Instance{}, false, err
	}
	for _, inst := range items {
		if inst.ID == id {
			return inst, true, nil
		}
	}
	return Instance{}, false, nil
}

func Create(rootDir, name, description string) (Instance, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Instance{}, errors.New("实例名称不能为空")
	}
	if len(name) > 64 {
		return Instance{}, errors.New("实例名称不能超过 64 个字符")
	}
	description = strings.TrimSpace(description)
	if len(description) > 200 {
		return Instance{}, errors.New("实例描述不能超过 200 个字符")
	}
	reg, err := loadRegistry(rootDir)
	if err != nil {
		return Instance{}, err
	}
	baseID := slugFromName(name)
	id := baseID
	exists := func(candidate string) bool {
		if reserved[candidate] {
			return true
		}
		for _, item := range reg.Instances {
			if item.ID == candidate {
				return true
			}
		}
		return false
	}
	for i := 2; exists(id); i++ {
		suffix := fmt.Sprintf("-%d", i)
		trimmed := baseID
		if len(trimmed)+len(suffix) > 32 {
			trimmed = trimmed[:32-len(suffix)]
		}
		id = strings.Trim(trimmed, "-") + suffix
	}
	if !idPattern.MatchString(id) || reserved[id] {
		return Instance{}, errors.New("无法生成有效的实例标识")
	}

	profileDir := filepath.Join(rootDir, "instances", id)
	configPath := filepath.Join(profileDir, "config.json")
	if err := os.MkdirAll(profileDir, 0o700); err != nil {
		return Instance{}, err
	}
	if _, err := os.Stat(configPath); os.IsNotExist(err) {
		if err := writeJSONAtomic(configPath, cage.DefaultConfig(), 0o600); err != nil {
			return Instance{}, err
		}
	}
	profilePath := filepath.Join(profileDir, guestprofile.Filename)
	if _, err := os.Stat(profilePath); os.IsNotExist(err) {
		gp, err := guestprofile.New(guestprofile.Options{})
		if err != nil {
			return Instance{}, err
		}
		if err := writeJSONAtomic(profilePath, gp, 0o600); err != nil {
			return Instance{}, err
		}
	}

	inst := Instance{
		ID:          id,
		Name:        name,
		Description: description,
		ConfigPath:  configPath,
		ProfileDir:  profileDir,
		CreatedAt:   time.Now().UTC(),
	}
	reg.Version = 1
	reg.Instances = append(reg.Instances, inst)
	if err := writeJSONAtomic(registryPath(rootDir), reg, 0o600); err != nil {
		return Instance{}, err
	}
	return inst, nil
}

func Remove(rootDir, id, currentConfigPath string, removeData bool) error {
	if id == DefaultID || reserved[id] {
		return errors.New("不能删除默认环境或保留标识")
	}
	if !idPattern.MatchString(id) {
		return errors.New("无效的实例标识")
	}
	reg, err := loadRegistry(rootDir)
	if err != nil {
		return err
	}
	idx := -1
	var target Instance
	for i, item := range reg.Instances {
		if item.ID == id {
			idx = i
			target = item
			break
		}
	}
	if idx < 0 {
		return errors.New("未找到指定实例")
	}
	if samePath(target.ConfigPath, currentConfigPath) {
		return errors.New("不能删除当前正在使用的实例")
	}
	if profileRunning(target.ProfileDir) {
		return errors.New("实例正在运行，请先停止该实例后再删除")
	}
	reg.Instances = append(reg.Instances[:idx], reg.Instances[idx+1:]...)
	if err := writeJSONAtomic(registryPath(rootDir), reg, 0o600); err != nil {
		return err
	}
	if removeData && target.ProfileDir != "" {
		instancesRoot := filepath.Join(rootDir, "instances")
		rel, relErr := filepath.Rel(instancesRoot, target.ProfileDir)
		if relErr == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return os.RemoveAll(target.ProfileDir)
		}
	}
	return nil
}
