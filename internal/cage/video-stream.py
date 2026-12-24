#!/usr/bin/python3
"""Optional x264 4:4:4 H.264 Annex-B video stream bridge for WebCodecs viewers.

Encodes only while at least one viewer is connected (zero idle encoding CPU).
"""
from __future__ import annotations

import argparse
import json
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time

FRAME_HEADER = struct.Struct(">BQI")  # flags:1, timestamp_us:8, payload_len:4
FLAG_KEYFRAME = 0x01
CODEC_HIGH_444 = "avc1.f40032"
START_CODE_4 = b"\x00\x00\x00\x01"
START_CODE_3 = b"\x00\x00\x01"


def probe_capabilities() -> dict:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return {"available": False, "reason": "ffmpeg_missing", "codec": CODEC_HIGH_444, "chroma": "4:4:4", "fps": 60}
    try:
        out = subprocess.check_output([ffmpeg, "-hide_banner", "-encoders"], text=True, stderr=subprocess.DEVNULL, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return {"available": False, "reason": "ffmpeg_probe_failed", "codec": CODEC_HIGH_444, "chroma": "4:4:4", "fps": 60}
    has_x264 = "libx264" in out
    return {
        "available": has_x264,
        "encoder": "libx264" if has_x264 else "",
        "codec": CODEC_HIGH_444,
        "chroma": "4:4:4",
        "fps": 60,
        "reason": "" if has_x264 else "libx264_missing",
    }


def pack_video_frame(payload: bytes, timestamp_us: int, keyframe: bool) -> bytes:
    flags = FLAG_KEYFRAME if keyframe else 0
    return FRAME_HEADER.pack(flags, max(0, int(timestamp_us)), len(payload)) + payload


def unpack_video_frame(data: bytes) -> tuple[bool, int, bytes]:
    if len(data) < FRAME_HEADER.size:
        raise ValueError("truncated frame header")
    flags, ts_us, length = FRAME_HEADER.unpack_from(data, 0)
    if len(data) != FRAME_HEADER.size + length:
        raise ValueError("frame payload length mismatch")
    return bool(flags & FLAG_KEYFRAME), ts_us, data[FRAME_HEADER.size :]


def _find_nal_units(data: bytes) -> list[tuple[int, int, int]]:
    """Return (start_pos, nal_header_pos, end_pos) tuples for Annex-B NAL units."""
    positions: list[tuple[int, int]] = []
    i = 0
    n = len(data)
    while i < n - 3:
        if data[i : i + 4] == START_CODE_4:
            positions.append((i, i + 4))
            i += 4
        elif data[i : i + 3] == START_CODE_3:
            positions.append((i, i + 3))
            i += 3
        else:
            i += 1
    units: list[tuple[int, int, int]] = []
    for idx, (start, hdr) in enumerate(positions):
        end = positions[idx + 1][0] if idx + 1 < len(positions) else n
        if hdr < end:
            units.append((start, hdr, end))
    return units


def split_access_units(stream: bytes) -> list[tuple[bytes, bool]]:
    """Group Annex-B H.264 bytes into (access_unit_bytes, is_keyframe) tuples.

    SPS (7), PPS (8), and IDR (5) are grouped into a single keyframe access unit
    suitable for direct submission to WebCodecs VideoDecoder.
    """
    units = _find_nal_units(stream)
    if not units:
        return []
    out: list[tuple[bytes, bool]] = []
    pending = bytearray()
    pending_key = False
    has_vcl = False
    for start, hdr, end in units:
        nal_type = stream[hdr] & 0x1F
        raw = stream[start:end]
        if nal_type in (7, 8):
            if has_vcl and pending:
                out.append((bytes(pending), pending_key))
                pending.clear()
                pending_key = False
                has_vcl = False
            pending.extend(raw)
        elif nal_type == 5:
            pending.extend(raw)
            pending_key = True
            has_vcl = True
        elif nal_type == 1:
            if has_vcl and pending:
                out.append((bytes(pending), pending_key))
                pending.clear()
                pending_key = False
                has_vcl = False
            pending.extend(raw)
            has_vcl = True
        else:
            pending.extend(raw)
    if pending:
        out.append((bytes(pending), pending_key))
    return out


def build_ffmpeg_command(display: str, width: int, height: int, fps: int = 60, crf: int = 20) -> list[str]:
    return [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-f", "x11grab", "-framerate", str(fps),
        "-video_size", f"{width}x{height}",
        "-i", display,
        "-c:v", "libx264",
        "-profile:v", "high444",
        "-pix_fmt", "yuv444p",
        "-preset", "ultrafast",
        "-tune", "zerolatency",
        "-crf", str(crf),
        "-g", str(fps),
        "-threads", "0",
        "-f", "h264", "pipe:1",
    ]


def serve_tcp(display: str, port: int, width: int, height: int, fps: int = 60) -> int:
    caps = probe_capabilities()
    if not caps.get("available"):
        print(json.dumps(caps), file=sys.stderr)
        return 1
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", port))
    srv.listen(4)
    try:
        while True:
            conn, _ = srv.accept()
            proc = subprocess.Popen(
                build_ffmpeg_command(display, width, height, fps=fps),
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            )
            stop = threading.Event()
            try:
                assert proc.stdout is not None
                buf = bytearray()
                started = time.monotonic()
                while not stop.is_set():
                    chunk = proc.stdout.read(65536)
                    if not chunk:
                        break
                    buf.extend(chunk)
                    units = split_access_units(bytes(buf))
                    if len(units) > 1:
                        for payload, key in units[:-1]:
                            ts_us = int((time.monotonic() - started) * 1_000_000)
                            conn.sendall(pack_video_frame(payload, ts_us, key))
                        buf = bytearray(units[-1][0])
            except OSError:
                pass
            finally:
                stop.set()
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                conn.close()
    finally:
        srv.close()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Optional x264 4:4:4 H.264 stream bridge")
    parser.add_argument("--capabilities", action="store_true")
    parser.add_argument("--serve", action="store_true")
    parser.add_argument("--display", default=":77")
    parser.add_argument("--port", type=int, default=15910)
    parser.add_argument("--width", type=int, default=1920)
    parser.add_argument("--height", type=int, default=1080)
    parser.add_argument("--fps", type=int, default=60)
    args = parser.parse_args(argv)

    if args.capabilities:
        print(json.dumps(probe_capabilities()))
        return 0
    if args.serve:
        return serve_tcp(args.display, args.port, args.width, args.height, args.fps)
    parser.print_help()
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
