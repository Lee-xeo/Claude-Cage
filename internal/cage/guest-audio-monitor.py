"""Stream PCM from one PulseAudio output monitor until its reader closes."""
import ctypes as c
import time

# Public libpulse enumeration values from def.h and sample.h.
PA_CONTEXT_NOAUTOSPAWN = 1
PA_CONTEXT_READY = 4
PA_STREAM_READY = 2
PA_SAMPLE_S16LE = 3
PA_STREAM_DONT_MOVE = 0x0200
PA_STREAM_ADJUST_LATENCY = 0x2000
PA_STREAM_DONT_INHIBIT_AUTO_SUSPEND = 0x8000


def samples(server, device, size):
    # parec cannot request DONT_INHIBIT_AUTO_SUSPEND. Keep the recording
    # stream attached across suspend so short sounds need no new handshake.
    if not device.endswith(b".monitor"):
        return
    lib = c.CDLL("libpulse.so.0")
    ptr = c.c_void_p

    def api(name, result, *args):
        fn = getattr(lib, "pa_" + name)
        fn.restype, fn.argtypes = result, args
        return fn

    prepare = api("mainloop_prepare", c.c_int, ptr, c.c_int)
    poll = api("mainloop_poll", c.c_int, ptr)
    dispatch = api("mainloop_dispatch", c.c_int, ptr)
    context_state = api("context_get_state", c.c_int, ptr)
    stream_state = api("stream_get_state", c.c_int, ptr)
    source_name = api("stream_get_device_name", c.c_char_p, ptr)
    peek = api("stream_peek", c.c_int, ptr, ptr, ptr)
    drop = api("stream_drop", c.c_int, ptr)

    loop = api("mainloop_new", ptr)()
    if not loop:
        return
    main = api("mainloop_get_api", ptr, ptr)(loop)
    context = api("context_new", ptr, ptr, c.c_char_p)(main, b"Audio")
    connect = api("context_connect", c.c_int, ptr, c.c_char_p, c.c_int, ptr)
    if not context or connect(context, server, PA_CONTEXT_NOAUTOSPAWN, None) < 0:
        return

    # Public libpulse sample_spec and buffer_attr, in native byte order.
    class SampleSpec(c.Structure):
        _fields_ = [("format", c.c_int), ("rate", c.c_uint32), ("channels", c.c_uint8)]

    spec = SampleSpec(PA_SAMPLE_S16LE, 48000, 2)
    attr = (c.c_uint32 * 5)(-1, -1, -1, -1, size)  # only fragsize
    flags = PA_STREAM_DONT_MOVE | PA_STREAM_ADJUST_LATENCY | PA_STREAM_DONT_INHIBIT_AUTO_SUSPEND
    stream = None
    last = time.monotonic()
    # Poll at most one second, including while suspended. A silent heartbeat
    # lets the host notice closure and lets this process exit on a broken pipe.
    while prepare(loop, 1_000_000) >= 0 and poll(loop) >= 0 and dispatch(loop) >= 0:
        state = context_state(context)
        if state > PA_CONTEXT_READY:  # failed or terminated
            return
        if not stream:
            if state != PA_CONTEXT_READY:
                continue
            stream = api("stream_new", ptr, ptr, c.c_char_p, ptr, ptr)(context, b"Output", c.byref(spec), None)
            record = api("stream_connect_record", c.c_int, ptr, c.c_char_p, ptr, c.c_int)
            if not stream or record(stream, device, attr, flags) < 0:
                return
            continue
        state = stream_state(stream)
        if state > PA_STREAM_READY:
            return
        if state != PA_STREAM_READY:
            continue
        if source_name(stream) != device:
            return
        while True:
            data, length = ptr(), c.c_size_t()
            if peek(stream, c.byref(data), c.byref(length)) < 0:
                return
            if not length.value:
                break
            # A hole has a length but no memory. Preserve its duration.
            chunk = c.string_at(data, length.value) if data.value else bytes(length.value)
            if drop(stream) < 0:
                return
            last = time.monotonic()
            yield chunk
        if time.monotonic() - last >= 1:
            yield None
            last = time.monotonic()
