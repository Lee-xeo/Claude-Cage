"""Exercise the rendered playback commands against an isolated PulseAudio."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


def wait_for(check, seconds, message):
    end = time.monotonic() + seconds
    while not check():
        if time.monotonic() >= end:
            raise AssertionError(message)
        time.sleep(0.05)


def check_output(directory):
    config, monitor_script, compact, legacy = json.load(sys.stdin)
    helper = directory / "audio-monitor"
    helper.write_text(monitor_script)
    # Only this test user can traverse the temporary directory. Use a private
    # socket and do not require the system-wide pulse-access group.
    def local(value):
        return value.replace("/run/audio-output", str(directory)).replace("/usr/local/libexec/audio-monitor", str(helper))

    socket = directory / "native"
    conf = directory / "test.pa"
    conf.write_text(local(config).replace("auth-group-enable=1 auth-group=pulse-access", "auth-group-enable=0"))
    env = dict(os.environ, HOME=str(directory), PULSE_SERVER="unix:" + str(socket),
               PULSE_RUNTIME_PATH=str(directory / "runtime"), PULSE_STATE_PATH=str(directory / "state"),
               LC_ALL="C")
    server = subprocess.Popen([
        "pulseaudio", "-n", "--daemonize=no", "--exit-idle-time=-1", "--disallow-exit",
        "--disallow-module-loading", "--disable-shm=true", "--realtime=no",
        "--high-priority=no", "--use-pid-file=no", "--file=" + str(conf),
    ], env=env)
    try:
        wait_for(socket.is_socket, 5, "test audio server did not start")

        def sinks_suspended():
            sinks = subprocess.check_output(["pactl", "list", "sinks", "short"], env=env, timeout=3)
            return sinks.strip().endswith(b"SUSPENDED")

        monitor = subprocess.Popen(local(compact), shell=True, env=env, stdout=subprocess.PIPE,
                                   start_new_session=True)
        try:
            pcm = bytearray()
            os.set_blocking(monitor.stdout.fileno(), False)

            def receive():
                data = monitor.stdout.read()
                assert data != b"", "capture closed while the player was listening"
                if data:
                    pcm.extend(data)
                return data

            def suspended():
                receive()
                return sinks_suspended()

            wait_for(receive, 4, "no initial PCM")
            wait_for(suspended, 6, "listening to silence kept the output awake")
            # The first AND last samples of a 5 ms signal must arrive
            # without opening another connection or playing more audio.
            pulse = b"\x01\x00\xff\xff" * 240
            subprocess.run(["paplay", "--raw", "--channels=2", "--rate=48000", "--format=s16le",
                            "--latency-msec=20"], input=pulse, env=env, timeout=4, check=True)
            wait_for(lambda: receive() and pulse in pcm, 2, "lost samples waking the output")
            wait_for(suspended, 6, "output did not return to sleep")
            wait_for(receive, 3, "no idle heartbeat")
            # The pipe must be released even when no further sound is played.
            monitor.stdout.close()
            monitor.wait(timeout=3)
        finally:
            if monitor.poll() is None:
                os.killpg(monitor.pid, signal.SIGTERM)
                monitor.wait(timeout=3)

        # Players that did not request compaction still get continuous silence.
        with (directory / "capture").open("wb") as output:
            player = subprocess.Popen(local(legacy), shell=True, env=env, stdout=output)
            try:
                wait_for(lambda: os.fstat(output.fileno()).st_size >= 48000 * 4, 3, "legacy playback stalled")
            finally:
                player.terminate()
                player.wait(timeout=3)
    finally:
        server.terminate()
        server.wait(timeout=3)


with tempfile.TemporaryDirectory(dir="/tmp") as temp:
    check_output(Path(temp))
