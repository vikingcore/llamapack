#!/usr/bin/env python3
"""TTS worker for llamapack: runs one mlx-audio model (Qwen3-TTS) in its own
process so a native mlx/Metal crash can't take down the Node server, and so
unloading is just killing the process (freeing MLX buffers in-process is not
reliable).

Protocol (JSON lines on stdin/stdout):
  Startup:  parent writes {"model": "<hf id>"}; worker replies {"type":"ready","sr":N}
  Speak:    {"type":"speak","text":"...","ref_audio":"/path?","ref_text":"...?","params":{...}}
            → {"type":"audio","data":"<b64 float32 pcm>","sr":N} (repeated, as it streams)
            → {"type":"done","cancelled":bool} or {"type":"error","message":"..."}
  Cancel:   {"type":"cancel"} at any time; stops the current speak at the next streamed piece.
"""

# Imports below the stdout redirection are a protocol requirement.
# ruff: noqa: E402

import sys
import os
import io

# Redirect fd 1 (the JSON protocol pipe) to a private fd BEFORE any imports,
# then point the real fd 1 at stderr, so C extensions (mlx, tqdm, hf-hub)
# can't write into the pipe and corrupt the framing.
_pipe_write_fd = os.dup(1)
os.dup2(2, 1)
sys.stdout = sys.stderr

_proto_out = io.open(_pipe_write_fd, "wb", buffering=0)
_proto_in = sys.stdin.buffer

import json
import base64
import queue
import threading
import numpy as np


def send(obj):
    _proto_out.write((json.dumps(obj) + "\n").encode())
    _proto_out.flush()


def read_msg():
    line = _proto_in.readline()
    if not line:  # parent closed stdin: shut down
        os._exit(0)
    try:
        return json.loads(line.decode().strip() or "null")
    except json.JSONDecodeError:
        return None


config = read_msg() or {}

try:
    from mlx_audio.tts.utils import load_model
    from mlx_audio.utils import load_audio
    model = load_model(config["model"])
except Exception as e:
    send({"type": "error", "message": f"model load failed: {e}"})
    sys.exit(1)

sample_rate = getattr(model, "sample_rate", 24000)
send({"type": "ready", "sr": sample_rate})

# stdin is read on its own thread so a cancel can arrive mid-generation.
requests: "queue.Queue[dict]" = queue.Queue()
cancel = threading.Event()


def reader():
    while True:
        msg = read_msg()
        if not isinstance(msg, dict):
            continue
        if msg.get("type") == "cancel":
            cancel.set()
        else:
            requests.put(msg)


threading.Thread(target=reader, daemon=True).start()

# Decoding the reference clip is the same every chunk; keep the last one.
_ref_cache: tuple = (None, None)


def ref_waveform(path):
    global _ref_cache
    if _ref_cache[0] != path:
        _ref_cache = (path, load_audio(path, sample_rate=sample_rate))
    return _ref_cache[1]


while True:
    req = requests.get()
    if req.get("type") != "speak":
        continue
    cancel.clear()
    try:
        params = req.get("params") or {}
        kwargs = dict(text=req.get("text", ""), verbose=False, stream=True, split_pattern="", **params)
        if req.get("ref_audio"):
            kwargs["ref_audio"] = ref_waveform(req["ref_audio"])
            if req.get("ref_text"):
                kwargs["ref_text"] = req["ref_text"]
        out_sr = sample_rate
        for result in model.generate(**kwargs):
            if cancel.is_set():
                break
            audio = np.array(result.audio, dtype=np.float32)
            if audio.ndim > 1:
                audio = audio.mean(axis=0)
            if not audio.size:
                continue
            out_sr = getattr(result, "sample_rate", out_sr) or out_sr
            send({"type": "audio", "data": base64.b64encode(audio.tobytes()).decode(), "sr": out_sr})
        send({"type": "done", "cancelled": cancel.is_set()})
    except Exception as e:
        send({"type": "error", "message": str(e)})
