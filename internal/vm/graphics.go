package vm

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/lima-vm/lima/v2/pkg/driver/qemu"
	"github.com/lima-vm/lima/v2/pkg/limatype"
)

// HostGPUCapability describes whether the current host QEMU installation can
// provide hardware-accelerated virtual GPU rendering to a Linux guest.
type HostGPUCapability struct {
	Supported       bool   `json:"supported"`
	Backend         string `json:"backend,omitempty"`
	Display         string `json:"display,omitempty"`
	VulkanSupported bool   `json:"vulkan_supported,omitempty"`
	Reason          string `json:"reason,omitempty"`
}

func parseQEMUGraphicsSupport(goos, displayHelp, deviceHelp, gpuDeviceHelp string) HostGPUCapability {
	hasGLDevice := strings.Contains(deviceHelp, "virtio-vga-gl") || strings.Contains(deviceHelp, "virtio-gpu-gl-pci")
	if !hasGLDevice {
		return HostGPUCapability{Reason: "当前 QEMU 未编译 VirGL 3D 设备（virtio-vga-gl / virtio-gpu-gl-pci）"}
	}
	venus := strings.Contains(gpuDeviceHelp, "venus")
	var display string
	switch goos {
	case "linux":
		if strings.Contains(displayHelp, "egl-headless") {
			display = "egl-headless"
		}
	case "darwin":
		switch {
		case strings.Contains(displayHelp, "egl-headless"):
			display = "egl-headless"
		case strings.Contains(displayHelp, "cocoa"):
			display = "cocoa,gl=es"
		case strings.Contains(displayHelp, "sdl"):
			display = "sdl,gl=on"
		}
	case "windows":
		switch {
		case strings.Contains(displayHelp, "egl-headless"):
			display = "egl-headless"
		case strings.Contains(displayHelp, "sdl"):
			display = "sdl,gl=on"
		}
	default:
		if strings.Contains(displayHelp, "egl-headless") {
			display = "egl-headless"
		}
	}
	if display == "" {
		return HostGPUCapability{Reason: "当前 QEMU 未提供可用的 OpenGL/EGL 加速显示后端"}
	}
	backend := "virgl"
	if venus {
		backend = "host-gpu"
	}
	return HostGPUCapability{
		Supported:       true,
		Backend:         backend,
		Display:         display,
		VulkanSupported: venus,
	}
}

func qemuOutput(ctx context.Context, exe string, args ...string) string {
	var out bytes.Buffer
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Stdout = &out
	cmd.Stderr = &out
	_ = cmd.Run()
	return out.String()
}

// DetectHostGPU probes the host QEMU binary and (on Linux) DRM render nodes
// to determine whether hardware-accelerated virtio-gpu can be enabled.
func DetectHostGPU(ctx context.Context) HostGPUCapability {
	if runtime.GOOS == "linux" {
		paths, _ := filepath.Glob("/dev/dri/renderD*")
		accessible := false
		for _, path := range paths {
			info, err := os.Stat(path)
			if err != nil || info.Mode()&os.ModeCharDevice == 0 {
				continue
			}
			f, err := os.OpenFile(path, os.O_RDWR, 0)
			if err == nil {
				_ = f.Close()
				accessible = true
				break
			}
		}
		if !accessible {
			return HostGPUCapability{Reason: "VirGL 需要当前用户可访问的 DRM render 节点及支持 OpenGL 的 QEMU；未修改宿主驱动或设备权限"}
		}
	}
	arch := "x86_64"
	if runtime.GOARCH == "arm64" {
		arch = "aarch64"
	}
	exe, err := exec.LookPath("qemu-system-" + arch)
	if err != nil {
		return HostGPUCapability{Reason: "未找到可用的 qemu-system-" + arch + "，无法启用宿主 GPU 加速"}
	}
	probeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	displayHelp := qemuOutput(probeCtx, exe, "-display", "help")
	deviceHelp := qemuOutput(probeCtx, exe, "-device", "help")
	gpuHelp := qemuOutput(probeCtx, exe, "-device", "virtio-gpu-gl-pci,help")
	return parseQEMUGraphicsSupport(runtime.GOOS, displayHelp, deviceHelp, gpuHelp)
}

// An explicit VirGL request must not silently become a CPU renderer. The
// driver also checks host/guest support; browser diagnostics measure fallback.
func CheckVirGLHost() error {
	cap := DetectHostGPU(context.Background())
	if !cap.Supported {
		return errors.New(cap.Reason)
	}
	return nil
}

func CheckVenusHost(ctx context.Context) error {
	return qemu.CheckVenusHost(ctx, limatype.X8664)
}
