#!/usr/bin/env python3
"""Stall-injection CJK input stress testbench for native-ime (--relay) protocol.

Supports two modes:
  --mode mock  Cross-platform threaded mock bridge with synthetic main-thread stalls.
  --mode live  Linux root-only isolated Xvfb + GTK TextView + SIGSTOP/SIGCONT stalls.
"""
from __future__ import annotations

import argparse
from collections import Counter
import difflib
import json
import os
from pathlib import Path
import random
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import uuid


def generate_gb2312_corpus(count: int = 3000, seed: int = 20261224) -> list[str]:
    """Return `count` unique Level-1 GB2312 Hanzi deterministically shuffled."""
    chars: list[str] = []
    for lead in range(0xB0, 0xD8):
        for trail in range(0xA1, 0xFF):
            if lead == 0xD7 and trail >= 0xFA:
                continue
            try:
                ch = bytes([lead, trail]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            if len(ch) == 1:
                chars.append(ch)
    if count > len(chars):
        raise ValueError(f"requested {count} chars, GB2312 level-1 has only {len(chars)}")
    rng = random.Random(seed)
    rng.shuffle(chars)
    selected = chars[:count]
    if len(set(selected)) != count:
        raise AssertionError("corpus contains duplicate characters")
    return selected


def verify_integrity(expected: str, actual: str) -> dict:
    """Compare expected vs committed text with strict 0-drop/0-corrupt/0-reorder semantics."""
    exp_counts = Counter(expected)
    act_counts = Counter(actual)
    missing_counts = exp_counts - act_counts
    extra_counts = act_counts - exp_counts
    missing_total = sum(missing_counts.values())
    extra_total = sum(extra_counts.values())

    duplicated = sum(max(0, act_counts[ch] - exp_counts[ch]) for ch in exp_counts)
    corrupted = max(0, extra_total - duplicated)
    dropped = max(0, missing_total - corrupted)

    # Detect pure reordering when character multisets match but sequence differs.
    reordered = 0
    if missing_total == 0 and extra_total == 0 and expected != actual:
        matcher = difflib.SequenceMatcher(a=expected, b=actual, autojunk=False)
        for tag, i1, i2, j1, j2 in matcher.get_opcodes():
            if tag != "equal":
                reordered += max(i2 - i1, j2 - j1)

    first_diff = None
    first_exp = ""
    first_act = ""
    limit = min(len(expected), len(actual))
    for idx in range(limit):
        if expected[idx] != actual[idx]:
            first_diff = idx
            first_exp = expected[idx : idx + 8]
            first_act = actual[idx : idx + 8]
            break
    if first_diff is None and len(expected) != len(actual):
        first_diff = limit
        first_exp = expected[limit : limit + 8]
        first_act = actual[limit : limit + 8]

    ok = (actual == expected) and dropped == 0 and duplicated == 0 and corrupted == 0 and reordered == 0
    return {
        "ok": ok,
        "expected_len": len(expected),
        "actual_len": len(actual),
        "dropped": dropped,
        "duplicated": duplicated,
        "corrupted": corrupted,
        "reordered": reordered,
        "first_diff_index": first_diff,
        "first_diff_expected": first_exp,
        "first_diff_actual": first_act,
    }


def utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def chunk_corpus(text: str, seed: int = 20261224) -> list[str]:
    rng = random.Random(seed + 1)
    chunks: list[str] = []
    pos = 0
    while pos < len(text):
        size = rng.randint(1, 8)
        chunks.append(text[pos : pos + size])
        pos += size
    return chunks


def percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, int(round((pct / 100.0) * (len(ordered) - 1))))
    return round(ordered[idx], 3)


def inject_corpus(send_fn, corpus_text: str, seed: int = 20261224, cancel_every: int = 25) -> dict:
    chunks = chunk_corpus(corpus_text, seed=seed)
    latencies_ms: list[float] = []
    cancelled = 0
    status_polls = 0
    commits = 0
    context = ""

    def call(payload: dict) -> dict:
        started = time.perf_counter()
        resp = send_fn(payload)
        latencies_ms.append((time.perf_counter() - started) * 1000.0)
        return resp

    def wait_context() -> str:
        nonlocal status_polls
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            status_polls += 1
            state = call({"mode": "status"})
            if state.get("available") and state.get("context"):
                return state["context"]
            time.sleep(0.02)
        raise RuntimeError("IME bridge never reported an available context")

    context = wait_context()
    for idx, chunk in enumerate(chunks):
        # Periodically inject a cancelled preedit session that must NOT leak into output.
        if cancel_every > 0 and idx > 0 and idx % cancel_every == 0:
            session = uuid.uuid4().hex
            begin = call({"mode": "begin", "context": context, "session": session, "sequence": 0})
            if not begin.get("available") or begin.get("error"):
                raise RuntimeError(f"cancel preedit begin failed at chunk {idx}: {begin}")
            update = call({
                "mode": "update",
                "text": "CANCEL_SENTINEL",
                "selectionStart": 0,
                "selectionEnd": utf16_len("CANCEL_SENTINEL"),
                "session": session,
                "sequence": 1,
            })
            if not update.get("available") or update.get("error"):
                raise RuntimeError(f"cancel preedit update failed at chunk {idx}: {update}")
            reply = call({"mode": "cancel", "session": session, "sequence": 2})
            if reply.get("available") is not False or reply.get("error"):
                raise RuntimeError(f"cancel failed at chunk {idx}: {reply}")
            # The next begin would also clear a stale preedit. Probe the old
            # session before that can mask a silently ignored cancellation.
            probe = call({"mode": "update", "text": "", "session": session, "sequence": 3})
            if probe.get("error") != "Input session expired":
                raise RuntimeError(f"cancel not confirmed at chunk {idx}: {probe}")
            cancelled += 1

        session = uuid.uuid4().hex
        b_resp = call({"mode": "begin", "context": context, "session": session, "sequence": 0})
        if not b_resp.get("available"):
            context = wait_context()
            b_resp = call({"mode": "begin", "context": context, "session": session, "sequence": 0})
        if not b_resp.get("available"):
            raise RuntimeError(f"begin failed at chunk {idx}: {b_resp}")

        u_resp = call({
            "mode": "update",
            "text": chunk,
            "selectionStart": 0,
            "selectionEnd": utf16_len(chunk),
            "session": session,
            "sequence": 1,
        })
        if not u_resp.get("available"):
            raise RuntimeError(f"update failed at chunk {idx}: {u_resp}")

        c_resp = call({"mode": "commit", "text": chunk, "session": session, "sequence": 2})
        if not c_resp.get("available"):
            raise RuntimeError(f"commit failed at chunk {idx}: {c_resp}")
        commits += 1

    return {
        "commits": commits,
        "cancelled_sessions": cancelled,
        "status_polls": status_polls,
        "requests": len(latencies_ms),
        "latency_p50_ms": percentile(latencies_ms, 50),
        "latency_p95_ms": percentile(latencies_ms, 95),
        "latency_max_ms": round(max(latencies_ms), 3) if latencies_ms else 0.0,
    }


class MockIMEState:
    """In-memory model of native-ime.py session/sequence semantics + stall gate."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.stall_event = threading.Event()
        self.stall_event.set()
        self.context = uuid.uuid4().hex
        self.session = ""
        self.sequence = -1
        self.preedit = ""
        self.committed: list[str] = []

    def clear_locked(self) -> None:
        self.preedit = ""
        self.session = ""
        self.sequence = -1

    def apply(self, value: dict) -> dict:
        # Block while a simulated main-thread stall is active.
        self.stall_event.wait(timeout=3.0)
        with self.lock:
            mode = value.get("mode")
            if mode == "status":
                return {"available": True, "context": self.context, "rect": [10, 20, 1, 18]}
            session = value.get("session", "")
            sequence = value.get("sequence")
            if not isinstance(session, str) or len(session) != 32 or not isinstance(sequence, int) or sequence < 0:
                return {"error": "Invalid input session or sequence"}
            if mode == "cancel":
                if self.session == session and sequence > self.sequence:
                    self.clear_locked()
                return {"available": False}
            if mode == "begin":
                if value.get("context") != self.context:
                    return {"error": "Input target changed"}
                self.clear_locked()
                self.session = session
                self.sequence = sequence
                return {"available": True, "context": self.context, "rect": [10, 20, 1, 18]}
            if self.session != session or sequence <= self.sequence:
                return {"error": "Input session expired"}
            text = value.get("text", "")
            if mode == "update":
                self.preedit = text
                self.sequence = sequence
                return {"available": True, "context": self.context, "rect": [10, 20, 1, 18]}
            if mode == "commit":
                self.clear_locked()
                if text:
                    self.committed.append(text)
                return {"available": True, "context": self.context, "rect": [10, 20, 1, 18]}
            return {"error": "Invalid input mode"}


def run_mock_mode(count: int, seed: int, stall_ms: int, stall_interval_ms: int) -> dict:
    state = MockIMEState()

    class RelayHandler(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            while True:
                line = self.rfile.readline(32769)
                if not line:
                    break
                payload = json.loads(line)
                resp = state.apply(payload)
                self.wfile.write((json.dumps(resp, separators=(",", ":")) + "\n").encode("utf-8"))
                self.wfile.flush()

    class ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
        allow_reuse_address = True
        daemon_threads = True

    stop_stalls = threading.Event()
    stalls_injected = 0

    def stall_loop() -> None:
        nonlocal stalls_injected
        if stall_ms <= 0 or stall_interval_ms <= 0:
            return
        while not stop_stalls.wait(stall_interval_ms / 1000.0):
            state.stall_event.clear()
            stalls_injected += 1
            time.sleep(stall_ms / 1000.0)
            state.stall_event.set()

    corpus = "".join(generate_gb2312_corpus(count=count, seed=seed))
    with ThreadedTCPServer(("127.0.0.1", 0), RelayHandler) as server:
        port = server.server_address[1]
        serve_thread = threading.Thread(target=server.serve_forever, daemon=True)
        serve_thread.start()
        stall_thread = threading.Thread(target=stall_loop, daemon=True)
        stall_thread.start()
        started = time.perf_counter()
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=5) as client:
                client.settimeout(5)
                reader = client.makefile("rb")

                def send(payload: dict) -> dict:
                    client.sendall((json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8"))
                    raw = reader.readline(32769)
                    if not raw:
                        raise RuntimeError("mock relay closed unexpectedly")
                    return json.loads(raw)

                stats = inject_corpus(send, corpus, seed=seed)
        finally:
            stop_stalls.set()
            state.stall_event.set()
            stall_thread.join(timeout=2)
            server.shutdown()

    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    actual = "".join(state.committed)
    integrity = verify_integrity(corpus, actual)
    return {
        "mode": "mock",
        "elapsed_ms": elapsed_ms,
        "stalls_injected": stalls_injected,
        "stall_ms": stall_ms,
        "stall_interval_ms": stall_interval_ms,
        **stats,
        **integrity,
    }


def run_live_mode(count: int, seed: int, stall_ms: int, stall_interval_ms: int, user: str) -> dict:
    """Linux root-only isolated GTK/IBus stress run with SIGSTOP/SIGCONT stalls."""
    import pwd

    if os.name != "posix" or os.geteuid() != 0:
        raise RuntimeError("--mode live requires Linux root inside an isolated guest environment")
    account = pwd.getpwnam(user)
    unit = "ime-stress-" + uuid.uuid4().hex[:12]
    corpus = "".join(generate_gb2312_corpus(count=count, seed=seed))
    cache_dir = Path(account.pw_dir) / ".cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=unit, dir=str(cache_dir)) as directory:
        root = Path(directory)
        os.chown(root, account.pw_uid, account.pw_gid)
        app = root / "target.py"
        app.write_text(
            """import gi, json, os
from pathlib import Path
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk
(Path.home() / 'target.pid').write_text(str(os.getpid()))
window = Gtk.Window(title='IME Stress Target')
view = Gtk.TextView()
buf = view.get_buffer()
window.add(view)
window.set_default_size(640, 240)
def save(_buf):
    start, end = buf.get_bounds()
    (Path.home() / 'result.json').write_text(json.dumps(buf.get_text(start, end, False)))
buf.connect('changed', save)
window.show_all()
view.grab_focus()
Gtk.main()
""",
            encoding="utf-8",
        )
        command = (
            'export HOME="$1" DISPLAY=:197; '
            'Xvfb :197 -screen 0 800x600x24 -nolisten tcp -ac & sleep .3; '
            'exec dbus-run-session -- /usr/local/libexec/input-session python3 "$1/target.py"'
        )
        stop_stalls = threading.Event()
        stalls_injected = 0
        try:
            subprocess.run(
                [
                    "systemd-run", "--quiet", "--collect", "--unit=" + unit,
                    "--property=User=" + user, "--property=PrivateTmp=yes",
                    "/bin/bash", "-c", command, "--", str(root),
                ],
                check=True,
            )
            ready = root / ".cache/input-method/ready"
            pid_file = root / "target.pid"
            for _ in range(100):
                if ready.exists() and pid_file.exists():
                    break
                time.sleep(0.1)
            if not ready.exists() or not pid_file.exists():
                raise RuntimeError("isolated IBus session or GTK target did not become ready")
            target_pid = int(pid_file.read_text().strip())
            unit_pid = subprocess.check_output(
                ["systemctl", "show", unit, "--property=MainPID", "--value"], text=True
            ).strip()
            subprocess.run(
                [
                    "nsenter", "--target", unit_pid, "--mount", "--net",
                    "runuser", "-u", user, "--",
                    "env", "DISPLAY=:197", "xdotool", "search", "--sync",
                    "--name", "IME Stress Target", "windowfocus", "--sync",
                ],
                check=True,
                timeout=5,
            )

            def stall_loop() -> None:
                nonlocal stalls_injected
                if stall_ms <= 0 or stall_interval_ms <= 0:
                    return
                while not stop_stalls.wait(stall_interval_ms / 1000.0):
                    try:
                        os.kill(target_pid, signal.SIGSTOP)
                        stalls_injected += 1
                        time.sleep(stall_ms / 1000.0)
                    except ProcessLookupError:
                        break
                    finally:
                        try:
                            os.kill(target_pid, signal.SIGCONT)
                        except ProcessLookupError:
                            pass

            stall_thread = threading.Thread(target=stall_loop, daemon=True)
            stall_thread.start()
            relay = subprocess.Popen(
                ["runuser", "-u", user, "--", "env", "HOME=" + str(root), "/usr/local/libexec/native-input", "--relay"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                text=True,
                bufsize=1,
            )
            started = time.perf_counter()
            try:
                assert relay.stdin is not None and relay.stdout is not None

                def send(payload: dict) -> dict:
                    relay.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
                    relay.stdin.flush()
                    line = relay.stdout.readline()
                    if not line:
                        raise RuntimeError("native-input --relay closed unexpectedly")
                    return json.loads(line)

                stats = inject_corpus(send, corpus, seed=seed)
            finally:
                stop_stalls.set()
                try:
                    os.kill(target_pid, signal.SIGCONT)
                except ProcessLookupError:
                    pass
                stall_thread.join(timeout=2)
                if relay.stdin:
                    relay.stdin.close()
                relay.wait(timeout=5)

            result_path = root / "result.json"
            actual = ""
            for _ in range(50):
                if result_path.exists():
                    actual = json.loads(result_path.read_text(encoding="utf-8"))
                    if len(actual) >= len(corpus):
                        break
                time.sleep(0.1)
            elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
            integrity = verify_integrity(corpus, actual)
            return {
                "mode": "live",
                "elapsed_ms": elapsed_ms,
                "stalls_injected": stalls_injected,
                "stall_ms": stall_ms,
                "stall_interval_ms": stall_interval_ms,
                **stats,
                **integrity,
            }
        finally:
            stop_stalls.set()
            subprocess.run(["systemctl", "stop", unit], check=False)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CJK stall-injection stress testbench for native-ime")
    parser.add_argument("--mode", choices=("mock", "live"), default="mock")
    parser.add_argument("--count", type=int, default=3000)
    parser.add_argument("--seed", type=int, default=20261224)
    parser.add_argument("--stall-ms", type=int, default=40)
    parser.add_argument("--stall-interval-ms", type=int, default=120)
    parser.add_argument("--user", default="cage")
    args = parser.parse_args(argv)

    if args.mode == "mock":
        summary = run_mock_mode(args.count, args.seed, args.stall_ms, args.stall_interval_ms)
    else:
        summary = run_live_mode(args.count, args.seed, args.stall_ms, args.stall_interval_ms, args.user)
    print(json.dumps(summary, ensure_ascii=False))
    return 0 if summary.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
