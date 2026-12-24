package cage

import _ "embed"

//go:embed video-stream.py
var videoStreamHelper string

func videoStreamScript() string {
	return "sudo install -d -m 0755 /usr/local/libexec\n" +
		"sudo tee /usr/local/libexec/video-stream-bridge >/dev/null <<'VIDEO_STREAM_BRIDGE'\n" + videoStreamHelper + "\nVIDEO_STREAM_BRIDGE\nsudo chmod 0755 /usr/local/libexec/video-stream-bridge\n"
}
