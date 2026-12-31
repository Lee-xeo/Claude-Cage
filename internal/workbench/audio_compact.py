"""Preserve short gaps in s16le stereo and send one heartbeat per idle second."""
import sys


def packets(chunks, size):
    # PulseAudio may return partial packets, or go idle with a tail pending.
    pending = bytearray()
    for chunk in chunks:
        if chunk is None:
            yield pending.ljust(size, b"\0") if pending else None
            pending.clear()
        elif not pending and len(chunk) == size:
            yield chunk
        else:
            pending.extend(chunk)
            while len(pending) >= size:
                yield pending[:size]
                del pending[:size]
    if pending:
        yield pending


def relay(chunks, size, rate):
    zero = bytes(size)
    quiet = 0
    for packet in chunks:
        if packet is None:
            packet = zero  # one heartbeat, already spaced by the monitor
        elif packet == zero:
            quiet += 1
            if quiet > rate and (quiet - 1) % rate:
                continue
        else:
            quiet = 0
        sys.stdout.buffer.write(packet)
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    size, rate = map(int, sys.argv[1:3])
    if len(sys.argv) == 3:
        relay(iter(lambda: sys.stdin.buffer.read(size), b""), size, rate)
    else:
        import runpy
        import signal
        # A disconnected reader can close the pipe while the device sleeps.
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)
        monitor, server, device = sys.argv[3:]
        samples = runpy.run_path(monitor)["samples"]
        address = server.removeprefix("--server=").encode()
        source = device.removeprefix("--device=").encode()
        relay(packets(samples(address, source, size), size), size, rate)
