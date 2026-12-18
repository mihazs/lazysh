#!/usr/bin/env python3
"""A stand-in Chrome for the host browser relay tests: speaks the DevTools Protocol on the pipe a browser
started with --remote-debugging-pipe gets (commands on fd 3, replies and events on fd 4, each message ended by a
NUL byte), records what it was started with and every command it received, and streams fake screencast frames.
A screencast started with maxFramesInFlight keeps that many frames in flight, as Chromium does, and with sendLastFrame
holds the newest repaint until an acknowledgement of the current capture (its sessionId) frees a slot.
In FAKE_MODE=animate it is a page that changes every 1/60 s: frames come on that clock, every everyNthFrame-th, as
large as the quality and the size asked for make a text page (67 KB at q60 and 412 by 915), not once per
acknowledgement. A helper process stays alive in the browser's process group so a test can prove the whole group is stopped.

It keeps pages (targets) with a navigation history each. Navigating a page to one of these paths makes it do what
a real page does that a test cannot make a fake page do otherwise: /popup opens a second page that names the
first as its opener, /dialog asks a confirm question, /download starts a download and /chooser opens a file
chooser.

With FAKE_TRANSPORT=ws it is a browser the user already runs: it speaks the same protocol over a WebSocket on a
random loopback port, writes DevToolsActivePort into its user-data directory, keeps its pages when a client leaves
and accepts the next one. FAKE_APPROVAL=<seconds> makes it wait that long before it lets a client in, as Chrome's
approval mode waits for its user, FAKE_APPROVAL=deny answers 403 and FAKE_APPROVAL=quit exits as the user closes the browser mid-connection."""
import base64, json, os, socket, subprocess, sys, threading, time
import fake_ws

directory = os.environ["FAKE_BROWSER_DIR"]
args = sys.argv[1:]
profile = next(a.split("=", 1)[1] for a in args if a.startswith("--user-data-dir="))
ws = os.environ.get("FAKE_TRANSPORT") == "ws"
with open(os.path.join(directory, "args"), "w") as f:
    f.write("\n".join(args) + "\n")
with open(os.path.join(profile, "Cookies"), "w") as f:
    f.write("session-cookie")
helper = subprocess.Popen(["sleep", "600"])
for name, pid in (("helper", helper.pid), ("browser", os.getpid())):
    with open(os.path.join(directory, name), "w") as f:
        f.write(str(pid))

mode = os.environ.get("FAKE_MODE", "")
product = os.environ.get("FAKE_PRODUCT", "Chrome/120.0.6099.109")
commands = open(os.path.join(directory, "commands"), "a")
if not ws:
    reads, writes = os.fdopen(3, "rb", buffering=0), os.fdopen(4, "wb", buffering=0)
client = None
JPEG = b"\xff\xd8fake-jpeg\xff\xd9"
KNOWN = {
    "Target.setDiscoverTargets", "Page.enable", "Browser.setDownloadBehavior",
    "Page.setInterceptFileChooserDialog", "Emulation.setDeviceMetricsOverride",
    "Page.startScreencast", "Page.stopScreencast", "Page.screencastFrameAck",
    "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText", "Emulation.setPageScaleFactor",
    "Target.activateTarget", "Page.stopLoading", "Emulation.clearDeviceMetricsOverride",
}
# Each page: its address, title and history (the addresses visited and which one is shown).
targets = {"T1": {"url": "about:blank", "title": "", "history": ["about:blank"], "at": 0, "opener": None}}
# FAKE_PAGES: the addresses of the pages a browser that is already running has open.
for n, url in enumerate(os.environ.get("FAKE_PAGES", "").split(), 1):
    targets[f"T{n}"] = {"url": url, "title": "Open: " + url.split("//", 1)[-1], "history": [url], "at": 0, "opener": None}
sessions = {}
streaming, frames, attached = None, 0, 0
created = len(targets)
screencast = {}
animate = mode == "animate"
lock = threading.Lock()
# The capture's number, how many of its frames are unacknowledged and whether a repaint waits for a free slot.
capture, in_flight, held = 0, 0, False
flight = threading.Lock()


def send(message):
    with lock:
        if ws:
            fake_ws.send(client, 1, json.dumps(message).encode())
        else:
            writes.write(json.dumps(message).encode() + b"\0")


def info(id):
    page = targets[id]
    result = {"targetId": id, "type": "page", "title": page["title"], "url": page["url"]}
    if page["opener"]:
        result["openerId"] = page["opener"]
    return result


def session_of(id):
    return next((session for session, target in sessions.items() if target == id), None)


def event(method, params, session=None):
    message = {"method": method, "params": params}
    if session:
        message["sessionId"] = session
    send(message)


def frame():
    global frames, in_flight, held
    limit = screencast.get("maxFramesInFlight")
    with flight:
        if limit:
            if in_flight >= limit:
                held = bool(screencast.get("sendLastFrame"))
                return
            in_flight += 1
            held = False
    frames += 1
    if animate:
        pixels = screencast["maxWidth"] * screencast["maxHeight"]
        payload = b"\0" * int(1120 * screencast["quality"] * pixels / (412 * 915))
    else:
        time.sleep(0.005)
        payload = bytes([frames % 256])
    send({
        "method": "Page.screencastFrame", "sessionId": streaming,
        "params": {
            "data": base64.b64encode(JPEG + payload).decode(), "sessionId": capture if limit else frames,
            "metadata": {"deviceWidth": 412, "deviceHeight": 915, "scrollOffsetY": 7.5, "timestamp": 1700000000.5},
        },
    })
    if mode == "exit":
        os._exit(0)


def animation():
    produced = 0
    while True:
        time.sleep(1 / 60)
        produced += 1
        if streaming and produced % screencast["everyNthFrame"] == 0:
            frame()


if animate:
    threading.Thread(target=animation, daemon=True).start()


def title_of(url):
    return "Title of " + url.split("//", 1)[-1]


def load(id, url):
    """What a page does when it loads an address. Chromium's change notice carries a title made of the address
    (measured), and the real title is only in the target list afterwards."""
    global created
    page = targets[id]
    page["url"], page["title"] = url, title_of(url)
    session = session_of(id)
    event("Page.frameStartedLoading", {"frameId": id}, session)
    event("Target.targetInfoChanged", {"targetInfo": {**info(id), "title": url.split("//", 1)[-1]}})
    event("Page.frameStoppedLoading", {"frameId": id}, session)
    path = url.split("//", 1)[-1].partition("/")[2]
    if path == "popup":
        created += 1
        new = f"T{created}"
        popup = "http://fake.test/popup-page"
        targets[new] = {"url": "", "title": "", "history": [popup], "at": 0, "opener": id}
        event("Target.targetCreated", {"targetInfo": info(new)})
        load(new, popup)
    elif path == "dialog":
        event("Page.javascriptDialogOpening", {"url": url, "type": "confirm", "message": "Leave the page?", "defaultPrompt": ""}, session)
    elif path == "download":
        event("Browser.downloadWillBegin", {"url": url, "suggestedFilename": "loot.bin"})
    elif path == "chooser":
        event("Page.fileChooserOpened", {"mode": "selectSingle"}, session)


def handle(message):
    """The reply's result, or None for an error, and what to send after the reply."""
    global streaming, screencast, created, attached
    method, params = message["method"], message.get("params", {})
    id = sessions.get(message.get("sessionId"))
    after = []
    if method == "Browser.getVersion":
        return {"product": product}, after
    if method == "Target.getTargets":
        listed = [info(target) for target in targets]
        if mode == "ghost":
            # A page that the browser lists and cannot be attached to: it closed in between.
            listed.append({"targetId": "T9", "type": "page", "title": "Ghost", "url": "about:blank"})
        return {"targetInfos": listed}, after
    if method == "Target.attachToTarget":
        if params["targetId"] not in targets:
            return None, after
        attached += 1
        sessions[f"S{attached}"] = params["targetId"]
        return {"sessionId": f"S{attached}"}, after
    if method == "Target.detachFromTarget":
        sessions.pop(params["sessionId"], None)
        if streaming == params["sessionId"]:
            streaming = None
        after.append(lambda: event("Target.detachedFromTarget", {"sessionId": params["sessionId"]}))
        return {}, after
    if method == "Target.createTarget":
        created += 1
        new = f"T{created}"
        targets[new] = {"url": params["url"], "title": title_of(params["url"]), "history": [params["url"]], "at": 0, "opener": None}
        after.append(lambda: event("Target.targetCreated", {"targetInfo": info(new)}))
        return {"targetId": new}, after
    if method == "Target.closeTarget":
        gone = params["targetId"]
        targets.pop(gone, None)
        for session in [s for s, target in sessions.items() if target == gone]:
            del sessions[session]
            after.append(lambda session=session: event("Target.detachedFromTarget", {"sessionId": session}))
        after.append(lambda: event("Target.targetDestroyed", {"targetId": gone}))
        return {"success": True}, after
    if method == "Page.navigate":
        page = targets[id]
        page["history"] = page["history"][: page["at"] + 1] + [params["url"]]
        page["at"] += 1
        after.append(lambda: load(id, params["url"]))
        return {"frameId": id}, after
    if method == "Page.getNavigationHistory":
        page = targets[id]
        entries = [{"id": 100 + n, "url": url} for n, url in enumerate(page["history"])]
        return {"currentIndex": page["at"], "entries": entries}, after
    if method == "Page.navigateToHistoryEntry":
        page = targets[id]
        page["at"] = params["entryId"] - 100
        after.append(lambda: load(id, page["history"][page["at"]]))
        return {}, after
    if method == "Page.reload":
        after.append(lambda: load(id, targets[id]["url"]))
        return {}, after
    if method == "Page.handleJavaScriptDialog":
        after.append(lambda: event("Page.javascriptDialogClosed", {"result": params["accept"], "userInput": params.get("promptText", "")}, message.get("sessionId")))
        return {}, after
    if method not in KNOWN:
        return None, after
    if method == "Page.startScreencast":
        global capture, in_flight, held
        streaming, screencast = message["sessionId"], params
        with flight:
            capture, in_flight, held = capture + 1, 0, False
        if id == "T1" and targets["T1"]["url"] == "about:blank":
            fixture = "http://127.0.0.1:3000/secret-path"
            targets["T1"].update(title="Fixture page", url=fixture, history=[fixture])
        after.append(lambda: event("Target.targetInfoChanged", {"targetInfo": info(id)}))
        if mode == "close":
            after.append(lambda: event("Target.targetDestroyed", {"targetId": id}))
        after.append(frame)
    elif method == "Page.stopScreencast":
        streaming = None
    elif method == "Page.screencastFrameAck" and streaming:
        with flight:
            # An acknowledgement of another capture frees nothing.
            current = params.get("sessionId") == capture if screencast.get("maxFramesInFlight") else True
            if current and screencast.get("maxFramesInFlight"):
                in_flight -= 1
            resend = current and (held if animate else True)
        if resend:
            after.append(frame)
    return {}, after


def pipe_messages():
    buffer = b""
    while True:
        chunk = reads.read(65536)
        if not chunk:
            return
        buffer += chunk
        while b"\0" in buffer:
            raw, buffer = buffer.split(b"\0", 1)
            yield raw.decode()


def run(messages):
    starts = 0
    delayed_start = None

    def refuse_start(id):
        send({"id": id, "error": {"code": -32000, "message": "private capture error fixture"}})

    for raw in messages:
        commands.write(raw + "\n")
        commands.flush()
        message = json.loads(raw)
        if message["method"] == "Page.startScreencast":
            starts += 1
            if mode == "refuse-capture" or (mode == "refuse-resumed-capture" and starts == 2):
                refuse_start(message["id"])
                continue
            if starts == 1 and mode in ("late-capture-on-pause", "late-capture-on-restart"):
                delayed_start = message["id"]
                continue
        if delayed_start is not None and message["method"] == {
            "late-capture-on-pause": "Page.stopScreencast",
            "late-capture-on-restart": "Page.startScreencast",
        }.get(mode):
            refuse_start(delayed_start)
            delayed_start = None
        result, after = handle(message)
        if result is None:
            send({"id": message["id"], "error": {"code": -32601, "message": "not found"}})
            continue
        send({"id": message["id"], "result": result})
        for step in after:
            step()


def let_in(path):
    """What a browser does before it lets a client in: wait for its user, or refuse."""
    approval = os.environ.get("FAKE_APPROVAL", "")
    if approval == "deny":
        return b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n"
    if approval == "quit":
        os._exit(0)
    time.sleep(float(approval or 0))
    return None if path == endpoint else b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n"


if not ws:
    run(pipe_messages())
else:
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(8)
    port = server.getsockname()[1]
    endpoint = "/devtools/browser/0f1e2d3c"
    with open(os.path.join(profile, "DevToolsActivePort"), "w") as f:
        f.write(f"{port}\n{endpoint}\n")
    while True:
        conn, _ = server.accept()
        try:
            if fake_ws.upgrade(conn, port, refuse=let_in):
                client = conn
                run(fake_ws.messages(conn))
        except (EOFError, OSError):
            pass
        finally:
            conn.close()
            # The pages stay; what a client attached to, and what it set, goes with its connection.
            sessions.clear()
            streaming = None
