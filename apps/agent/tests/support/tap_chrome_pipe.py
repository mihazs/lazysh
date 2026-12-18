#!/usr/bin/env python3
"""A real Chromium behind a tap on its DevTools pipe, for measuring what the browser sends the relay: the relay
talks to this process as it does to a browser started with --remote-debugging-pipe (commands on fd 3, replies and
events on fd 4, each message ended by a NUL byte), and this process passes everything to the real browser given
in TAP_BROWSER unchanged. Each `Page.screencastFrame` that comes back is recorded as a line with its size in the
file `frames` of TAP_DIR. With TAP_PRODUCT set the answer to `Browser.getVersion` names that product, so that the
relay treats the same Chromium as another version."""
import json, os, subprocess, sys, threading

directory = os.environ["TAP_DIR"]
relay_in, relay_out = os.fdopen(3, "rb", buffering=0), os.fdopen(4, "wb", buffering=0)
to_browser, from_browser = os.pipe(), os.pipe()


def browser_fds():
    os.dup2(to_browser[0], 3, inheritable=True)
    os.dup2(from_browser[1], 4, inheritable=True)


browser = subprocess.Popen([os.environ["TAP_BROWSER"], *sys.argv[1:]], preexec_fn=browser_fds, close_fds=False)
os.close(to_browser[0])
os.close(from_browser[1])
version_calls = set()
lock = threading.Lock()
frames = open(os.path.join(directory, "frames"), "a")


def messages(source):
    buffer = b""
    while True:
        chunk = os.read(source, 1 << 20)
        if not chunk:
            return
        buffer += chunk
        while b"\0" in buffer:
            raw, buffer = buffer.split(b"\0", 1)
            yield raw


def commands():
    for raw in messages(relay_in.fileno()):
        message = json.loads(raw)
        if message.get("method") == "Browser.getVersion":
            version_calls.add(message["id"])
        os.write(to_browser[1], raw + b"\0")
    os.close(to_browser[1])


def events():
    for raw in messages(from_browser[0]):
        message = json.loads(raw)
        if message.get("method") == "Page.screencastFrame":
            frames.write(f"{len(raw)}\n")
            frames.flush()
        elif message.get("id") in version_calls and os.environ.get("TAP_PRODUCT"):
            message["result"]["product"] = os.environ["TAP_PRODUCT"]
            raw = json.dumps(message).encode()
        relay_out.write(raw + b"\0")


threading.Thread(target=commands, daemon=True).start()
threading.Thread(target=events, daemon=True).start()
sys.exit(browser.wait())
