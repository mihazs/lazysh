#!/usr/bin/env python3
"""Drive the real Claude Code TUI through its rewind restore screens against a scripted model, and keep the frames.

Runs INSIDE the sandbox `record.sh claude-rewind` builds. Only the model's replies are scripted; every screen is Claude Code's own.
Writes /out/claude-<version>-rewind-summary.json: unique rows, and each frame as row indexes from its top rule. Stdlib only.
"""
import json, os, subprocess, threading, time
from http.server import ThreadingHTTPServer

import record
from record import HOME, PROJECT

KEY = "sk-ant-api03-synthetic-owned-fixture-key-000000000000"
CONTEXT = "keep the owned marker"
LONG = "keep the owned marker, the parser tests and the names of every file we touched!!!"


class Model(record.Model):
    """The Messages endpoint of `record.py`, answering one Write for the marked prompt and a slow or failed summary on request."""

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
        if not self.path.split("?")[0].endswith("/messages"):
            return self.send("application/json", b'{"input_tokens":10}')
        content = (body.get("messages") or [{"content": ""}])[-1]["content"]
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content
        last = "\n".join(block.get("text", "") for block in blocks)
        summary, call = "Your task is to create" in last, None
        if summary and "please fail" in last:
            return self.send("application/json", json.dumps({"type": "error", "error": {
                "type": "invalid_request_error", "message": "owned synthetic failure"}}).encode(), 400)
        if summary:
            time.sleep(30 if "take your time" in last else 2)
        elif body.get("tools") and not any(b.get("type") == "tool_result" for b in blocks) and last.endswith("owned write marker"):
            call = {"file_path": PROJECT + "/owned-note.txt", "content": "owned line\n"}
        self.reply(body.get("model"), ("Write", call) if call else None,
                   "<summary>\nOwned synthetic summary marker.\n</summary>" if summary else "owned synthetic reply")


def tmux(*args):
    return subprocess.run(["tmux", "-S", "/tmp/sock", "-f", "/dev/null", *args], check=True, capture_output=True, text=True).stdout


def screen():
    return [row.rstrip() for row in tmux("capture-pane", "-p", "-t", "c").split("\n")]


def wait(text, gone=False):
    for _ in range(100):
        time.sleep(0.2)
        if (text in "\n".join(screen())) != gone:
            time.sleep(0.5)
            return
    raise SystemExit("never saw %r (gone=%s):\n%s" % (text, gone, "\n".join(screen())))


def key(*keys):
    for name in keys:
        tmux("send-keys", "-t", "c", name)
        time.sleep(0.4)


def paste(text):
    """A bracketed paste, as lazysh sends it: a typed digit on another row would choose that option."""
    tmux("set-buffer", "-b", "p", text)
    tmux("paste-buffer", "-p", "-d", "-b", "p", "-t", "c")
    time.sleep(1)


def say(text):
    tmux("send-keys", "-t", "c", "-l", text)
    time.sleep(0.8)
    key("Enter")


def keep(name):
    rows = screen()
    tops = [i for i, row in enumerate(rows) if row and set(row[:20]) <= {"▔"}]
    if not tops:
        raise SystemExit("%s has no dialog rule:\n%s" % (name, "\n".join(rows)))
    top = tops[-1]
    while not rows[-1]:
        rows.pop()
    frames[name] = [rows_seen.setdefault(row, len(rows_seen)) for row in rows[top:]]


def start(width, height):
    if os.path.exists(PROJECT + "/owned-note.txt"):  # each size records a real file change
        os.remove(PROJECT + "/owned-note.txt")
    conf = "%s/%d/conf" % (HOME, width)
    os.makedirs(conf)
    config = {"hasCompletedOnboarding": True, "theme": "dark", "customApiKeyResponses": {"approved": [KEY[-20:]], "rejected": []},
              "projects": {PROJECT: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}
    with open(conf + "/.claude.json", "w") as out:
        json.dump(config, out)
    with open(conf + "/settings.json", "w") as out:
        json.dump({"permissions": {"allow": ["Write"], "defaultMode": "default"}}, out)
    env = ["HOME=" + HOME, "CLAUDE_CONFIG_DIR=" + conf, "ANTHROPIC_BASE_URL=http://127.0.0.1:18080", "ANTHROPIC_API_KEY=" + KEY,
           "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_UPDATES=1", "DISABLE_INSTALLATION_CHECKS=1",
           "TERM=xterm-256color", "LANG=C.UTF-8", "SHELL=/bin/sh", "PATH=/usr/bin"]
    tmux("new-session", "-d", "-s", "c", "-x", str(width), "-y", str(height), "-c", PROJECT,
         "env", "-i", *env, "/opt/claude-code/bin/claude")
    wait("❯")
    for prompt in ("first owned marker", "owned write marker", "third owned marker"):
        say(prompt)
        wait("owned synthetic reply")
        time.sleep(1.5)


def restore(steps_up):
    """/rewind, the prompt `steps_up` above (current), Enter."""
    say("/rewind")
    wait("Restore the code and/or")
    key(*["Up"] * steps_up)
    key("Enter")
    wait("Restore to the point before")


def record():
    start(100, 40)
    restore(2)
    keep("code")
    key("Down", "Down", "Down")
    keep("from")
    paste(CONTEXT)
    keep("from-context")
    key("Down")
    keep("up-to")
    key("Escape")
    wait("Restore the code and/or")
    key("Escape")
    wait("Restore the code and/or", gone=True)
    restore(1)
    keep("nocode")
    key("Down", "Down")
    paste("take your time")
    key("Enter")
    wait("Summarizing")
    keep("summarizing")
    key("Escape")
    wait("Summarizing", gone=True)
    restore(1)
    key("Down")
    paste("please fail")
    key("Enter")
    wait("Couldn't summarize")
    keep("failed")
    tmux("kill-server")

    start(42, 24)
    restore(2)
    keep("narrow-code-clipped")
    key("PageDown")
    keep("narrow-code-scrolled")
    key("Down", "Down", "Down")
    keep("narrow-from")
    paste(CONTEXT)
    keep("narrow-from-context")
    key("Down")
    keep("narrow-up-to")
    key("Escape")
    wait("Restore the code and/or")
    key("Escape")
    wait("Restore the code and/or", gone=True)
    restore(2)
    key("Down", "Down", "Down")
    paste(LONG[:80])
    keep("narrow-from-long-context")


os.makedirs(PROJECT)
os.makedirs(HOME)
server = ThreadingHTTPServer(("127.0.0.1", 18080), Model)
server.handle_error = lambda *a: None  # noqa: E731 - a cancelled summary closes its connection
threading.Thread(target=server.serve_forever, daemon=True).start()
rows_seen, frames = {}, {}
record()
tmux("kill-server")
version = subprocess.run(["/opt/claude-code/bin/claude", "--version"], capture_output=True, text=True,
                         env={"HOME": HOME, "PATH": "/usr/bin"}).stdout.split()[0]
with open("/out/claude-%s-rewind-summary.json" % version, "w") as out:
    json.dump({"rows": list(rows_seen), "frames": frames}, out, ensure_ascii=False, indent=1)
