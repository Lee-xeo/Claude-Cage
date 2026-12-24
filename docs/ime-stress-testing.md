# CJK Input Stall Stress Testing

This guide documents the stall-injection CJK input stress testbench (`scripts/desktop-ime-stress.py`) for Claude-Cage's virtual desktop input bridge (`internal/cage/native-ime.py` and `internal/cage/native-input.mjs`).

## Architecture

1. The viewer / browser sends JSON requests (`status`, `begin`, `update`, `commit`, `cancel`) over a line-delimited Unix socket relay (`--relay`).
2. `internal/cage/native-ime.py` dispatches each request onto the GLib main loop (`GLib.PRIORITY_DEFAULT`), runs an optional `F24` caret reachability probe (`probe_wait = 0.3s`), updates preedit attributes using UTF-16 offsets, and commits text via `IBus.Engine.commit_text`.
3. Every session uses a random 32-hex `session` token and strictly increasing `sequence` integer so stale updates or cancelled preedits cannot overwrite newer text.

## Running the Testbench

### Cross-platform protocol stress (`--mode mock`)

Validates the full 3,000-character GB2312 Level-1 Hanzi corpus, chunked `begin -> update -> commit` flow, interleaved `cancel` preedit isolation, and synthetic stall handling on Windows, macOS, or Linux:

```bash
python3 scripts/desktop-ime-stress.py --mode mock --count 3000 --stall-ms 40 --stall-interval-ms 120
python3 -m unittest scripts/desktop-ime-stress.test.py
```

### Linux isolated GTK/IBus live stress (`--mode live`)

Runs as `root` inside an isolated `systemd-run` + `Xvfb` + `dbus-run-session` + `Gtk.TextView` sandbox (never touching an existing user desktop) while injecting `SIGSTOP`/`SIGCONT` freezes into the GTK target process:

```bash
sudo python3 scripts/desktop-ime-stress.py --mode live --count 3000 --stall-ms 80 --stall-interval-ms 200 --user <guest-user>
```

## Regression Gate

A stress run passes (`exit 0`) **only** when `verify_integrity` reports:

- `ok: true`
- `expected_len == actual_len` (3,000 chars)
- `dropped == 0`
- `duplicated == 0`
- `corrupted == 0`
- `reordered == 0`

## Known Stall Failure Modes

- **F24 probe timeout (`probe_wait = 0.3s`)**: If the target application main thread is frozen longer than 300 ms during `status` or `begin`, `native-ime.py` reports `{"available": false}` so the caller must re-poll `status` before retrying `begin`.
- **Bridge dispatch timeout (`done.wait(2)`)**: Heavy main-loop starvation lasting more than 2 s produces `{"error": "Input bridge timed out"}`.
- **Relay disconnect**: `native-input.mjs` closes the `--relay` child if any response exceeds 3,500 ms or 32 KiB, preventing hung queues from wedging subsequent commits.
