#!/usr/bin/env python3
"""A stand-in Firefox for the host browser relay tests: serves WebDriver BiDi over WebSocket on a random loopback
port the way Firefox does (the port is written to WebDriverBiDiServer.json in the profile, a `Host` without the
real port or any `Origin` is refused, and only one session exists at a time), records what it was started with and
every command it received, and answers with fake screenshots. A helper process stays alive in the browser's
process group so that a test can prove the whole group is stopped. Started by a test with `--profile` and
`--remote-debugging-port` it is a Firefox the user already runs: FAKE_PAGES gives the addresses of the pages it has
open, and its pages and its session outlive a client, as a real Firefox's do."""
import base64, json, os, socket, subprocess, sys, threading, time
import fake_ws

OTHER = b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"

directory = os.environ["FAKE_BROWSER_DIR"]
args = sys.argv[1:]
profile = args[args.index("--profile") + 1]
mode = os.environ.get("FAKE_MODE", "")
version = os.environ.get("FAKE_VERSION", "160.0")


def record(name, text, mode="w"):
    with open(os.path.join(directory, name), mode) as f:
        f.write(text)


record("launches", "launch\n", "a")
launches = len(open(os.path.join(directory, "launches")).read().split())
record("args", "\n".join(args) + "\n")
record("env", "\n".join(k for k in os.environ if k.startswith("MOZ_")) + "\n")
open(os.path.join(profile, "cookies.sqlite"), "w").write("session-cookie")
helper = subprocess.Popen(["sleep", "600"])
for name, pid in (("helper", helper.pid), ("browser", os.getpid())):
    record(name, str(pid))
    # Every launch, so that a test can prove that a replaced browser is gone too.
    record("pids", f"{pid}\n", "a")

commands = open(os.path.join(directory, "commands"), "a")
lock = threading.Lock()
# A browser that already holds a session when the relay arrives: the first launch, or every launch.
session_open = mode == "leak-always" or (mode == "leak-first" and launches == 1)
captures = 0
JPEG = b"\xff\xd8fake-jpeg\xff\xd9"
page_url = next((a for a in args if a.startswith(("http://", "https://", "about:"))), "about:blank")
# The top-level contexts, in the order they were made: each has its history (`entries`, the shown one at `index`),
# and the context that opened it. A navigation to an address containing "popup" opens another context from it.
contexts = {"C1": {"entries": [page_url], "index": 0, "opener": None}}
made = 1
for url in os.environ.get("FAKE_PAGES", "").split():
    contexts[f"C{made}"] = {"entries": [url], "index": 0, "opener": None}
    made += 1
made = len(contexts)


def page_closed():
    return mode == "close" and os.path.exists(os.path.join(directory, "close-page"))


def shown(context):
    return context["entries"][context["index"]]


def title_of(context):
    return "Fixture page" if shown(context) in (page_url, os.environ.get("FAKE_START")) else "Title of " + shown(context).split("://", 1)[-1]


# What Firefox 160 answers to a navigation to an address it cannot load, even with `wait: none`: an error that
# names the failure, after the page was committed. It fires no `browsingContext.navigationFailed` (measured).
FAILURES = {"refused.test": "NS_ERROR_CONNECTION_REFUSED", "nohost.test": "NS_ERROR_UNKNOWN_HOST"}


def failure(url, error):
    name = next((name for host, name in FAILURES.items() if host in url), None)
    return error("unknown error", "Error: " + name) if name else None


def answer(message):
    """The reply to one command, or None to say nothing."""
    global session_open, captures, made
    method, id = message["method"], message["id"]
    ok = lambda result: {"type": "success", "id": id, "result": result}
    error = lambda name, text: {"type": "error", "id": id, "error": name, "message": text}
    with lock:
        if method == "session.new":
            if session_open:
                return error("session not created", "Maximum number of active sessions")
            session_open = True
            return ok({"sessionId": "S1", "capabilities": {"browserName": "firefox", "browserVersion": version}})
        if method == "session.end":
            session_open = False
            return ok({})
        if not session_open:
            return error("invalid session id", "no session")
        params = message.get("params", {})
        context = contexts.get(params.get("context"))
        if method == "browsingContext.getTree":
            gone = page_closed()
            return ok({"contexts": [] if gone else [
                {"context": name, "parent": None, "url": shown(c), "children": [],
                 **({"originalOpener": c["opener"]} if c["opener"] else {})}
                for name, c in contexts.items()]})
        if method == "browsingContext.create":
            made += 1
            contexts[f"C{made}"] = {"entries": ["about:blank"], "index": 0, "opener": None}
            return ok({"context": f"C{made}", "userContext": "default"})
        if method in ("browsingContext.navigate", "browsingContext.reload", "browsingContext.traverseHistory",
                      "browsingContext.close", "browsingContext.activate", "browsingContext.setViewport",
                      "browsingContext.captureScreenshot", "script.evaluate") and context is None:
            context = contexts.get(params.get("target", {}).get("context"))
            if context is None:
                return error("no such frame", "no such context")
        if method == "browsingContext.navigate":
            context["entries"][context["index"] + 1:] = [params["url"]]
            context["index"] += 1
            # "popup" opens one page from this one, "popups" a page that opens windows without end.
            for _ in range(20 if "popups" in params["url"] else "popup" in params["url"]):
                made += 1
                contexts[f"C{made}"] = {"entries": ["http://127.0.0.1:3000/popped"], "index": 0, "opener": params["context"]}
            return failure(params["url"], error) or ok({"navigation": "N1", "url": params["url"]})
        if method == "browsingContext.reload":
            return failure(shown(context), error) or ok({"navigation": "N2", "url": shown(context)})
        if method == "browsingContext.traverseHistory":
            at = context["index"] + params["delta"]
            if not 0 <= at < len(context["entries"]):
                return error("no such history entry", "no such history entry")
            context["index"] = at
            return ok({})
        if method == "browsingContext.close":
            del contexts[params["context"]]
            return ok({})
        if method in ("browsingContext.activate", "browsingContext.setViewport"):
            return ok({})
        if method == "browsingContext.captureScreenshot":
            captures += 1
            if mode == "exit" and captures > 1:
                os._exit(0)
            if page_closed():
                return error("no such frame", "gone")
            time.sleep(0.005)
            same = mode in ("same", "same-held-first-capture")
            # The context is in the picture, so that a test can tell which page streams.
            tag = params["context"].encode()
            # A sharp capture (JPEG quality above 0.8) is a different picture of the same page.
            sharp = b"sharp" if params.get("format", {}).get("quality", 0) > 0.8 else b""
            if mode == "reordered-sharp":
                change = b"new" if captures > 9 and not sharp else b""
            else:
                change = b"" if same else bytes([captures % 256])
            return ok({"data": base64.b64encode(JPEG + tag + sharp + change).decode()})
        if method == "input.performActions":
            if mode == "input-error":
                return error("invalid argument", "bad sequence")
            return ok({})
        if method == "input.releaseActions":
            return ok({})
        if method == "script.evaluate":
            return ok({"type": "success", "realm": "R1", "result": {"type": "string", "value": title_of(context)}})
    return error("unknown command", method)


def serve(conn, port):
    held = None
    try:
        if not fake_ws.upgrade(conn, port, refuse=lambda path: None if path == "/session" else OTHER):
            return
        for text in fake_ws.messages(conn):
            message = json.loads(text)
            if mode == "same-held-first-capture" and captures == 0 and message["method"] == "browsingContext.captureScreenshot":
                # The command has arrived but the stand-in has not recorded or answered it.
                record("capture-held", "")
                deadline = time.monotonic() + 20
                while not os.path.exists(os.path.join(directory, "capture-release")):
                    if time.monotonic() >= deadline:
                        raise TimeoutError("held capture not released")
                    time.sleep(0.01)
            with lock:
                commands.write(text + "\n")
                commands.flush()
            reply = answer(message)
            if mode == "reordered-sharp" and message["method"] == "browsingContext.captureScreenshot":
                if message["params"]["format"]["quality"] > 0.8 and held is None:
                    held = reply
                    continue
                if held is not None:
                    fake_ws.send(conn, 1, json.dumps(reply).encode())
                    fake_ws.send(conn, 1, json.dumps(held).encode())
                    held = None
                    continue
            if reply is not None:
                fake_ws.send(conn, 1, json.dumps(reply).encode())
    except (EOFError, OSError):
        pass
    finally:
        conn.close()


server = socket.socket()
server.bind(("127.0.0.1", 0))
server.listen(8)
port = server.getsockname()[1]
if mode == "slow-start":
    time.sleep(35)  # longer than the 30 s the relay once allowed, as a cold browser on a loaded CI runner can take
with open(os.path.join(profile, "WebDriverBiDiServer.json"), "w") as f:
    json.dump({"ws_host": "127.0.0.1", "ws_port": port}, f)
while True:
    conn, _ = server.accept()
    threading.Thread(target=serve, args=(conn, port), daemon=True).start()
