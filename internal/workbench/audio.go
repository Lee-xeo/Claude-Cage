package workbench

import (
	"compress/flate"
	"context"
	_ "embed"
	"fmt"
	"io"
	"net/http"
	"time"

	"al.essio.dev/pkg/shellescape"
	"github.com/gorilla/websocket"
)

//go:embed audio_compact.py
var audioCompact string

const (
	audioServer = "--server=unix:/run/audio-output/native"
	audioSource = audioServer + " --device=null.monitor"

	audioPacketsPerSecond = 50
	audioPacketBytes      = 48000 * 2 * 2 / audioPacketsPerSecond // 20 ms of s16le stereo.
)

// Only idle-aware players can accept gaps between silent packets. The
// monitor ships with the suspend-capable audio service. Older installations
// keep the parec pipeline until the next component update.
func audioCaptureCommand(r *http.Request) string {
	const capture = "exec /usr/bin/parec " + audioSource + " --record --raw --format=s16le --rate=48000 --channels=2 --latency-msec=20"
	if r.URL.Query().Get("silence") != "compact" {
		return capture
	}
	const monitor = "/usr/local/libexec/audio-monitor"
	// A running service may still have the old configuration after a
	// component update. Check it once when connecting, without interrupting it.
	return fmt.Sprintf(`compact() { exec /usr/bin/python3 -IS -c %s %d %d "$@"; }
if [ -r %[4]s ] && /usr/bin/pactl %[5]s list short modules | grep -qw module-suspend-on-idle; then
    compact %[4]s %[6]s
else
    %[7]s | compact
fi`, shellescape.Quote(audioCompact), audioPacketBytes, audioPacketsPerSecond, monitor, audioServer, audioSource, capture)
}

var audioFormat = struct {
	Format     string `json:"format"`
	SampleRate int    `json:"sample_rate"`
	Channels   int    `json:"channels"`
}{"s16le", 48000, 2}

// Audio is a local output stream. It does not grant guest Internet access and
// cannot select a microphone, arbitrary guest command, or host audio source.
func (s *Server) audio(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	available := !s.closing && !s.guestUpdateRequired
	s.mu.Unlock()
	if !available || !s.vmRunning() {
		http.Error(w, "请先启动并更新 Cage 环境", http.StatusConflict)
		return
	}
	if !websocket.IsWebSocketUpgrade(r) {
		jsonReply(w, audioFormat)
		return
	}
	s.mu.Lock()
	if s.audioClients >= 4 {
		s.mu.Unlock()
		http.Error(w, "声音连接过多，请关闭重复的工作台窗口", http.StatusConflict)
		return
	}
	s.audioClients++
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.audioClients--; s.mu.Unlock() }()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	command, renderErr := s.linuxTemplate(audioCaptureCommand(r))
	if renderErr != nil {
		http.Error(w, "音频创建配置无效", http.StatusConflict)
		return
	}
	cmd := s.sshCommand(ctx, "-T", s.sshTarget(), "--", command)
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		http.Error(w, "声音连接未能建立", http.StatusBadGateway)
		return
	}
	if err = cmd.Start(); err != nil {
		http.Error(w, "声音连接未能建立", http.StatusBadGateway)
		return
	}
	defer func() { cancel(); pipe.Close(); _ = cmd.Wait() }()
	s.streamAudio(w, r.WithContext(ctx), pipe)
}

func (s *Server) streamAudio(w http.ResponseWriter, r *http.Request, source io.ReadCloser) {
	defer source.Close()
	ws, err := s.upgradeWithCompression(w, r, true)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(1024)
	if err := ws.SetCompressionLevel(flate.BestSpeed); err != nil {
		return
	}
	ws.EnableWriteCompression(false)
	_ = ws.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if ws.WriteJSON(audioFormat) != nil {
		return
	}
	// Reading is necessary to observe the client disconnect. The client sends
	// no audio or commands; any data message closes this output-only stream.
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer ws.Close()
		_ = sendAudioPCM(ws, source)
	}()
	defer func() { _ = source.Close(); _ = ws.Close(); <-done }()
	// The stream is output-only. Do not read/decompress incoming data: a wire
	// read limit alone does not bound the expanded size of a compressed message.
	_, _, _ = ws.NextReader()
}

func sendAudioPCM(ws *websocket.Conn, source io.Reader) error {
	packet := make([]byte, audioPacketBytes)
	for {
		n, err := io.ReadFull(source, packet)
		n -= n % 4
		if n > 0 {
			ws.EnableWriteCompression(audioPCMSilent(packet[:n]))
			_ = ws.SetWriteDeadline(time.Now().Add(2 * time.Second))
			if writeErr := ws.WriteMessage(websocket.BinaryMessage, packet[:n]); writeErr != nil {
				return writeErr
			}
		}
		if err != nil {
			return err
		}
	}
}

func audioPCMSilent(packet []byte) bool {
	for _, b := range packet {
		if b != 0 {
			return false
		}
	}
	return true
}
