package vm

import "testing"

func TestParseQEMUGraphicsSupport(t *testing.T) {
	cases := []struct {
		name           string
		goos           string
		displayHelp    string
		deviceHelp     string
		gpuHelp        string
		wantSupported  bool
		wantBackend    string
		wantDisplay    string
		wantVulkan     bool
	}{
		{
			name:          "linux virgl egl-headless",
			goos:          "linux",
			displayHelp:   "egl-headless\nnone\n",
			deviceHelp:    "name \"virtio-vga-gl\"\n",
			gpuHelp:       "virgl=bool\n",
			wantSupported: true,
			wantBackend:   "virgl",
			wantDisplay:   "egl-headless",
			wantVulkan:    false,
		},
		{
			name:          "linux venus host-gpu",
			goos:          "linux",
			displayHelp:   "egl-headless\nnone\n",
			deviceHelp:    "name \"virtio-gpu-gl-pci\"\n",
			gpuHelp:       "venus=bool\n",
			wantSupported: true,
			wantBackend:   "host-gpu",
			wantDisplay:   "egl-headless",
			wantVulkan:    true,
		},
		{
			name:          "darwin cocoa gl=es",
			goos:          "darwin",
			displayHelp:   "cocoa\nnone\n",
			deviceHelp:    "name \"virtio-gpu-gl-pci\"\n",
			gpuHelp:       "venus=bool\n",
			wantSupported: true,
			wantBackend:   "host-gpu",
			wantDisplay:   "cocoa,gl=es",
			wantVulkan:    true,
		},
		{
			name:          "windows sdl gl=on",
			goos:          "windows",
			displayHelp:   "sdl\nnone\n",
			deviceHelp:    "name \"virtio-vga-gl\"\n",
			gpuHelp:       "virgl=bool\n",
			wantSupported: true,
			wantBackend:   "virgl",
			wantDisplay:   "sdl,gl=on",
			wantVulkan:    false,
		},
		{
			name:          "missing gl device",
			goos:          "linux",
			displayHelp:   "egl-headless\n",
			deviceHelp:    "name \"virtio-vga\"\n",
			wantSupported: false,
		},
		{
			name:          "missing display backend",
			goos:          "linux",
			displayHelp:   "curses\nnone\n",
			deviceHelp:    "name \"virtio-vga-gl\"\n",
			wantSupported: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := parseQEMUGraphicsSupport(tc.goos, tc.displayHelp, tc.deviceHelp, tc.gpuHelp)
			if got.Supported != tc.wantSupported || got.Backend != tc.wantBackend || got.Display != tc.wantDisplay || got.VulkanSupported != tc.wantVulkan {
				t.Fatalf("got %+v, want supported=%v backend=%q display=%q vulkan=%v", got, tc.wantSupported, tc.wantBackend, tc.wantDisplay, tc.wantVulkan)
			}
		})
	}
}
