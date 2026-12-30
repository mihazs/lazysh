#!/usr/bin/env python3
"""Record how Grok Build stores prompts it takes back, prompts of several blocks, and the `/goal` prompt.

Usage: GROK_DIR=<directory holding the `grok` binary> ./grok_prompts.py <output directory>
The binary ships Brotli-compressed as `bin/grok.br` in npm `@xai-official/grok-linux-x64`. The script re-runs itself in a
network-less bubblewrap sandbox with an empty HOME and no host environment; only the model's replies are scripted.
"""
import glob, json, os, queue, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOME, PROJECT, PORT = "/tmp/home", "/tmp/proj", 18080
URL = f"http://127.0.0.1:{PORT}/v1"
asked = queue.Queue()


class Model(BaseHTTPRequestHandler):
    log_message = lambda *a: None  # noqa: E731

    def send(self, status, content_type, body):
        self.send_response(status)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send(200, "application/json", b'{"data":[],"models":[]}')

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        last = json.dumps(body["messages"][-1])
        text = "Done."
        if "response_format" in body:  # Grok Build's goal evaluator
            text = json.dumps({"decision": "candidate_complete", "evidence": "Scripted", "next_step": "", "blocker_key": ""})
        elif body.get("tools"):
            asked.put(last)
            if "held" in last:
                time.sleep(8)  # long enough to cancel before any reply
            if "refused" in last:
                return self.send(400, "application/json", b'{"error":{"message":"scripted refusal"}}')
        base = {"id": "mock", "object": "chat.completion.chunk", "created": 1, "model": body["model"]}
        usage = {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13}
        chunks = ({"index": 0, "delta": {"role": "assistant", "content": text}, "finish_reason": None},
                  {"index": 0, "delta": {}, "finish_reason": "stop"})
        data = "".join(f"data: {json.dumps({**base, 'choices': [c], 'usage': usage})}\n\n" for c in chunks)
        try:
            self.send(200, "text/event-stream", (data + "data: [DONE]\n\n").encode())
        except OSError:
            pass  # the cancelled request


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as out:
        out.write(text)


def tmux(*args):
    return subprocess.run(["/usr/bin/tmux", *args], check=True, capture_output=True, text=True).stdout


def prompt(text):
    """Types one prompt and waits for the model request it causes."""
    tmux("send-keys", "-t", "tui", "-l", text)
    time.sleep(0.7)
    tmux("send-keys", "-t", "tui", "Enter")
    asked.get(timeout=30)
    time.sleep(2)


def cancel():
    """Ctrl+C before any reply takes the prompt back into the input box, which is then emptied."""
    for keys, wait in (("C-c", 3), ("C-a", 0.2), ("C-k", 0.5)):
        tmux("send-keys", "-t", "tui", keys)
        time.sleep(wait)


def keep(name, pattern):
    path, = glob.glob(f"{HOME}/.grok/sessions/*/{pattern}/updates.jsonl")
    with open(path) as lines:
        write(f"/out/{name}.jsonl", "".join(line for line in lines if '"hook_execution"' not in line))
    return path


def tui(env):
    tmux("new-session", "-d", "-s", "tui", "-x", "120", "-y", "45", "-c", PROJECT,
         " ".join(["env", "-i", *(f"{k}={v}" for k, v in env.items()), "/opt/grok/grok", "--always-approve"]))
    time.sleep(5)
    prompt("held one")
    cancel()
    prompt("held two")
    cancel()
    prompt("kept three")
    prompt("refused four")
    prompt("kept five")
    prompt("/goal Ship the held fix")
    cancel()
    prompt("/goal resume")
    time.sleep(8)
    print(tmux("capture-pane", "-p", "-t", "tui", "-S", "-200"))
    tmux("kill-session", "-t", "tui")


def acp(env):
    agent = subprocess.Popen(["/opt/grok/grok", "agent", "--always-approve", "stdio"], env=env, cwd=PROJECT, text=True,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    inbox = queue.Queue()
    threading.Thread(target=lambda: [inbox.put(json.loads(l)) for l in agent.stdout if l.startswith("{")],
                     daemon=True).start()

    def send(message):
        agent.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        agent.stdin.flush()

    def call(identity, method, params):
        send({"id": identity, "method": method, "params": params})

    def reply(identity):
        while True:
            message = inbox.get(timeout=60)
            if message.get("id") == identity and "method" not in message:
                return message["result"]

    def blocks(*texts):
        return [{"type": "text", "text": text} for text in texts]

    call(1, "initialize", {"protocolVersion": 1, "clientCapabilities": {}})
    reply(1)
    call(2, "session/new", {"cwd": PROJECT, "mcpServers": []})
    session = reply(2)["sessionId"]
    link = {"type": "resource_link", "uri": f"file://{PROJECT}/note.txt", "name": "note.txt"}
    call(3, "session/prompt", {"sessionId": session, "prompt": [*blocks("block one ", "block two "), link]})
    reply(3)
    while not asked.empty():
        asked.get()
    call(4, "session/prompt", {"sessionId": session, "prompt": blocks("held acp")})
    asked.get(timeout=30)
    time.sleep(1)
    send({"method": "session/cancel", "params": {"sessionId": session}})
    reply(4)
    call(5, "session/prompt", {"sessionId": session, "prompt": blocks("after ", "cancel")})
    reply(5)
    time.sleep(2)
    keep("acp", session)


def record():
    env = {"HOME": HOME, "PATH": "/usr/bin", "TERM": "xterm-256color", "LANG": "C.UTF-8", "GROK_GOAL": "1",
           "GROK_GOAL_PLANNER": "0", "GROK_GOAL_CLASSIFIER": "0", "GROK_GOAL_SUMMARY": "0"}
    write(f"{HOME}/.grok/config.toml", f'[cli]\nauto_update = false\n\n[models]\ndefault = "mock"\nweb_search = "mock"\n\n'
          f'[model.mock]\nmodel = "mock-model"\nbase_url = "{URL}"\nname = "Mock"\napi_key = "synthetic"\n'
          f'context_window = 128000\n\n[endpoints]\nmodels_base_url = "{URL}"\n')
    write(f"{PROJECT}/note.txt", "synthetic\n")
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Model)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    tui(dict(env))
    keep("tui", "*")
    acp(env)


def sandbox(out):
    os.makedirs(out, exist_ok=True)
    links = []
    for directory in ("/bin", "/sbin", "/lib", "/lib64"):  # merged-usr hosts symlink these into /usr
        if os.path.islink(directory):
            links += ["--symlink", os.readlink(directory), directory]
        elif os.path.isdir(directory):
            links += ["--ro-bind", directory, directory]
    os.execvp("bwrap", ["bwrap", "--unshare-all", "--die-with-parent", "--ro-bind", "/usr", "/usr", *links,
                        "--ro-bind", "/etc/passwd", "/etc/passwd", "--ro-bind", os.environ["GROK_DIR"], "/opt/grok",
                        "--ro-bind", os.path.abspath(__file__), "/record.py", "--bind", os.path.abspath(out), "/out",
                        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--clearenv",
                        "--setenv", "PATH", "/usr/bin", "python3", "-B", "/record.py"])


if __name__ == "__main__":
    sandbox(sys.argv[1]) if len(sys.argv) > 1 else record()
