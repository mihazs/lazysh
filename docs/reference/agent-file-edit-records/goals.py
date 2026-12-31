#!/usr/bin/env python3
"""Drive the `/goal` of Claude Code, Codex, OpenCode, Kimi Code or Grok Build against a scripted model and keep what each stores.

Runs INSIDE the network-less sandbox record.sh builds. The server, its goal plugin and its database are real; only the
model's replies, the goal reviewer's verdicts among them, are scripted. Stdlib only.
"""
import base64, glob, json, queue, re, sqlite3, subprocess, sys, threading, time, urllib.request
from http.server import ThreadingHTTPServer

import record
from record import HOME, PROJECT, URL, write
from scripted_model import jsonl

SERVER = "http://127.0.0.1:4096"
USAGE = {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13}
# The reviewer asks while the goal is still active, so holding its reply holds that state.
asked, verdicts = queue.Queue(), queue.Queue()


class Reviewed(record.Model):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        reply = "Working on it."
        if '"verdict"' in json.dumps(body["messages"][-1]).replace("\\", ""):
            asked.put(None)
            reply = json.dumps(verdicts.get(timeout=60))
        self.chunk(body["model"], {"role": "assistant", "content": reply}, "stop")


def api(path, body=None):
    request = urllib.request.Request(SERVER + path, None if body is None else json.dumps(body).encode(), {
        "content-type": "application/json", "authorization": "Basic " + base64.b64encode(b"opencode:synthetic").decode()})
    with urllib.request.urlopen(request, timeout=60) as reply:
        return json.loads(reply.read() or b"null")


def stored():
    """The session's goal row, exactly as the plugin wrote it, or None once there is none."""
    db = sqlite3.connect(f"{HOME}/.local/share/opencode/opencode.db")
    rows = db.execute("SELECT key,value FROM kv WHERE key LIKE 'plugin:%:session:%'").fetchall()
    assert len(rows) < 2, rows
    return rows[0] if rows else None


def until(ready, what):
    for _ in range(300):
        found = ready()
        if found:
            return found
        time.sleep(0.1)
    raise SystemExit(f"timed out waiting for {what}")


class Held(record.Model):
    """Kimi Code's goal loop asks for the next turn while the goal is active, so each reply waits for the driver."""

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        delta = {"role": "assistant", "content": "Working on it."}
        if "response_format" in body:
            # Grok Build's own completion evaluator, which reads the transcript after each turn of a goal.
            done = "The release is out." in json.dumps(body["messages"])
            delta["content"] = json.dumps({"decision": "candidate_complete" if done else "continue",
                                           "evidence": "Scripted", "next_step": "Finish", "blocker_key": ""})
        last = json.dumps(body["messages"][-1]["content"])
        if len(body.get("tools") or []) > 1 and any("adversarial verifier" in json.dumps(m) for m in body["messages"]):
            # The verifier sub-agent writes its verdict to the file its prompt names, then says so.
            path = re.search(r"/tmp/grok-goal-[0-9a-f]+/goal-verdict-[0-9a-f-]+\.json", json.dumps(body["messages"]))[0]
            if any(m["role"] == "tool" for m in body["messages"]):
                return self.chunk(body["model"], {"role": "assistant", "content": "Not Refuted"}, "stop", usage=USAGE)
            wanted, = [t["function"]["parameters"]["required"] for t in body["tools"] if t["function"]["name"] == "write"]
            verdict = json.dumps({"refuted": False, "findings": [], "evidence": "Scripted", "confidence": "high"})
            arguments = json.dumps(dict(zip(wanted, (path, verdict))))
            return self.chunk(body["model"], {"role": "assistant", "tool_calls": [{"index": 0, "id": "call_verdict", "type": "function",
                             "function": {"name": "write", "arguments": arguments}}]}, "tool_calls", usage=USAGE)
        if body.get("tools"):
            asked.put(None)
            delta = verdicts.get(timeout=60)
        try:
            # Grok Build's goal evaluator refuses a reply that does not say what it cost.
            self.chunk(body["model"], delta, "tool_calls" if "tool_calls" in delta else "stop",
                      usage=USAGE)
        except OSError:
            pass  # a pause or replacement had already given up on this turn


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", int(URL.rsplit(":", 1)[1])), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()


def tmux(*args):
    return subprocess.run(["/usr/bin/tmux", *args], check=True, capture_output=True, text=True).stdout


class Tui:
    """One agent TUI in tmux, and the records it has appended to its session file so far."""

    def __init__(self, env, command, records, counted):
        self.records, self.counted, self.steps = records, counted, []
        tmux("new-session", "-d", "-s", "tui", "-x", "160", "-y", "50", "-c", PROJECT,
             " ".join(["env", "-i", *(f"{k}={v}" for k, v in env.items()), *command]))

    def screen(self):
        return tmux("capture-pane", "-p", "-t", "tui")

    def shows(self, text):
        until(lambda: text in self.screen(), text)

    def key(self, *keys):
        tmux("send-keys", "-t", "tui", *keys)

    def type(self, text):
        self.key("-l", text)
        time.sleep(0.5)
        self.key("Enter")

    def goals(self):
        """What each goal record says the goal now is, leaving out the usage counters."""
        return [state for state in map(self.counted, self.records()) if state]

    def reach(self, *state):
        until(lambda: self.goals()[-1:] == [state], f"{state}, got {self.goals()[-3:]}")

    def keep(self, step, typed, *state):
        """Marks how far the session file reached when its newest goal record says `state`."""
        def reached():
            records = self.records()
            return self.goals()[-1:] == [state] and records
        self.steps.append({"step": step, "typed": typed, "records": len(until(reached, f"{step}: {state}"))})

    def run(self, script):
        try:
            script()
        except BaseException:
            print(self.screen(), self.goals()[-6:], sep="\n", file=sys.stderr)
            raise

    def save(self, name, wanted):
        """The records the fixtures hold; each step then counts those, not the whole file."""
        everything = self.records()
        records = [r for r in everything if wanted(r)]
        for step in self.steps:
            step["records"] = sum(wanted(r) for r in everything[:step["records"]])
        write(f"/out/{name}.jsonl", "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in records))
        write(f"/out/{name}-steps.json", json.dumps(self.steps, indent=1) + "\n")


def call(tool, arguments):
    """Releases the held turn with one tool call."""
    verdicts.put({"role": "assistant", "tool_calls": [{"index": 0, "id": f"call_{tool}", "type": "function",
                                                       "function": {"name": tool, "arguments": json.dumps(arguments)}}]})


def say(text):
    """Releases the held turn with a reply."""
    verdicts.put({"role": "assistant", "content": text})


def session_file(pattern):
    # Grok Build gives its verifier sub-agents their own files; session ids sort by age, so the first is the user's.
    found = sorted(glob.glob(f"{HOME}/{pattern}"))
    if not found:
        return []
    with open(found[0]) as lines:
        # The last line may still be half written.
        return [json.loads(line) for line in lines if line.endswith("\n")]


def kimi():
    env, _ = record.run("kimi-code")
    config = f"{HOME}/.kimi-code/config.toml"
    with open(config) as lines:
        text = lines.read()
    # `auto` starts a goal without asking which permission mode to run it in.
    write(config, text.replace('"yolo"', '"auto"'))
    write(f"{PROJECT}/note.txt", "synthetic\n")
    serve(Held)

    def state(r):
        if r["type"].startswith("goal.") and (r["type"] != "goal.update" or "status" in r):
            return r["type"], r.get("status")

    tui = Tui(env, ["node", "/opt/kimi/node_modules/.bin/kimi"],
              lambda: session_file(".kimi-code/sessions/*/*/agents/main/wire.jsonl"), state)

    def script():
        tui.shows("Trust and continue")
        tui.key("Enter")
        tui.shows("context:")
        tui.type("/goal Ship the fix")
        asked.get(timeout=60)
        tui.keep("set", "/goal Ship the fix", "goal.create", None)
        tui.type("/goal pause")
        tui.keep("pause", "/goal pause", "goal.update", "paused")
        say("Ignored: the goal is paused.")
        tui.type("/goal resume")
        asked.get(timeout=60)
        tui.keep("resume", "/goal resume", "goal.update", "active")
        # The TUI refuses `/goal replace` while a turn streams, and pausing ends the turn.
        tui.type("/goal pause")
        tui.reach("goal.update", "paused")
        say("Ignored: the goal is paused.")
        time.sleep(1)
        tui.type("/goal replace Ship the release")
        tui.keep("update", "/goal replace Ship the release", "goal.create", None)
        asked.get(timeout=60)
        call("UpdateGoal", {"status": "complete"})
        tui.keep("achieve", None, "goal.clear", None)
        asked.get(timeout=60)
        say("The release is out.")
        time.sleep(2)
        tui.type("/goal Keep it green")
        asked.get(timeout=60)
        tui.keep("set-again", "/goal Keep it green", "goal.create", None)
        tui.type("/goal cancel")
        tui.keep("clear", "/goal cancel", "goal.clear", None)

    tui.run(script)
    tui.save("kimi-code-goal", lambda r: r["type"] == "metadata" or r["type"].startswith(("goal.", "context.", "permission.")))


def grok():
    env, _ = {"HOME": HOME, "PATH": "/usr/bin", "TERM": "xterm-256color", "LANG": "C.UTF-8", "GROK_GOAL": "1",
              "GROK_GOAL_PLANNER": "0", "GROK_GOAL_CLASSIFIER": "1", "GROK_GOAL_VERIFIER_N": "1", "GROK_GOAL_SUMMARY": "0"}, None
    write(f"{HOME}/.grok/config.toml", f'[cli]\nauto_update = false\n\n[models]\ndefault = "mock"\nweb_search = "mock"\n\n'
          f'[model.mock]\nmodel = "mock-model"\nbase_url = "{URL}/v1"\nname = "Mock"\napi_key = "synthetic"\n'
          f'context_window = 128000\n\n[endpoints]\nmodels_base_url = "{URL}/v1"\n')
    write(f"{PROJECT}/note.txt", "synthetic\n")
    serve(Held)

    def state(r):
        update = r.get("params", {}).get("update", {})
        if update.get("sessionUpdate") == "goal_updated":
            return update.get("objective"), update.get("status")

    tui = Tui(env, ["/opt/grok/grok", "--always-approve"], lambda: session_file(".grok/sessions/*/*/updates.jsonl"), state)

    def cancel():
        """Grok Build queues what is typed while a turn streams; cancelling pauses the goal and gives the prompt back."""
        tui.key("C-c")
        time.sleep(2)
        tui.key("C-a")
        tui.key("C-k")

    def script():
        tui.shows("Mock")
        tui.type("/goal Ship the fix")
        asked.get(timeout=60)
        tui.keep("set", "/goal Ship the fix", "Ship the fix", "active")
        cancel()
        tui.keep("pause", "Ctrl+C", "Ship the fix", "user_paused")
        say("Ignored: the turn was cancelled.")
        tui.type("/goal resume")
        asked.get(timeout=60)
        tui.keep("resume", "/goal resume", "Ship the fix", "active")
        cancel()
        tui.reach("Ship the fix", "user_paused")
        say("Ignored: the turn was cancelled.")
        tui.type("/goal clear")
        tui.keep("clear", "/goal clear", "", "cleared")
        time.sleep(2)
        tui.type("/goal Ship the release")
        asked.get(timeout=60)
        tui.keep("update", "/goal Ship the release", "Ship the release", "active")
        say("The release is out.")
        tui.keep("achieve", None, "Ship the release", "complete")

    tui.run(script)
    tui.save("grok-goal", lambda r: True)


class Messages(record.Model):
    """Claude Code's replies wait for the driver; the evaluator of its goal, which has no tools, is answered at once."""

    def do_POST(self):
        body = self.body()
        if not self.path.split("?")[0].endswith("/messages"):
            return self.send("application/json", b'{"input_tokens":10}')
        if body.get("tools"):
            asked.put(None)
            text = verdicts.get(timeout=60)["content"]
        else:
            done = "The release is out." in json.dumps(body["messages"])
            text = json.dumps({"ok": done, "reason": "Scripted"})
        try:
            self.anthropic(body, None, text, 0)
        except OSError:
            pass  # an interrupt had already given up on this turn


def claude():
    env, _ = record.run("claude-code")
    key = "sk-ant-api03-synthetic-owned-fixture-key-000000000000"
    write(f"{HOME}/.claude.json", json.dumps({"hasCompletedOnboarding": True, "theme": "dark",
          "customApiKeyResponses": {"approved": [key[-20:]], "rejected": []},
          "projects": {PROJECT: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}))
    env.update(ANTHROPIC_API_KEY=key, DISABLE_INSTALLATION_CHECKS="1", SHELL="/bin/sh")
    write(f"{PROJECT}/note.txt", "synthetic\n")
    serve(Messages)

    def records():
        # An attachment sits in the parent chain, so it stays; only the goal's keeps its content.
        return [{**r, "attachment": {"type": r["attachment"]["type"]}}
                if r["type"] == "attachment" and r["attachment"]["type"] != "goal_status" else r
                for r in session_file(".claude/projects/*/*.jsonl")
                if "uuid" in r and not r["type"].startswith("api-request")]

    def state(r):
        goal = r.get("attachment", {})
        if goal.get("type") == "goal_status":
            return goal["condition"], goal["met"], goal.get("sentinel", False)

    tui = Tui(env, ["/opt/claude-code/bin/claude"], records, state)

    def interrupt():
        """Claude Code has no goal pause: Esc ends the turn and the goal stays."""
        tui.key("Escape")
        time.sleep(2)
        say("Ignored: the turn was interrupted.")

    def script():
        tui.shows("❯")
        tui.type("/goal Ship the fix")
        asked.get(timeout=60)
        tui.keep("set", "/goal Ship the fix", "Ship the fix", False, True)
        say("Working on it.")
        asked.get(timeout=60)
        tui.keep("progress", None, "Ship the fix", False, False)
        interrupt()
        tui.type("/goal Ship the release")
        asked.get(timeout=60)
        tui.keep("update", "/goal Ship the release", "Ship the release", False, True)
        say("The release is out.")
        tui.keep("achieve", None, "Ship the release", True, False)
        time.sleep(2)
        tui.type("/goal Keep it green")
        asked.get(timeout=60)
        tui.keep("set-again", "/goal Keep it green", "Keep it green", False, True)
        interrupt()
        tui.type("/goal clear")
        tui.keep("clear", "/goal clear", "Keep it green", True, True)

    tui.run(script)
    tui.save("claude-code-goal", lambda r: True)


class Responses(record.Model):
    """Codex's model calls wait for the driver; the result of its goal tool is answered at once."""

    def do_POST(self):
        items = self.body()["input"]
        # Codex may add a note about the goal after the result, so the result is not always the last item.
        if any(item["type"] == "custom_tool_call_output" for item in items[-2:]):
            reply = {"content": "The release is out."}
        else:
            asked.put(None)
            reply = verdicts.get(timeout=60)
        id = f"resp_{time.time_ns()}"
        self.openai_reply(reply if "type" in reply else {"type": "message", "id": f"msg_{id}", "role": "assistant",
                          "content": [{"type": "output_text", "text": reply["content"]}]}, id)


def codex():
    """Over `codex app-server`, with the requests a client makes for `/goal`: the 0.180.0 TUI sent `/goal <objective>` to
    this scripted model as a message and recorded no goal. Codex keeps the goal in `goals_1.sqlite`; its session file says
    less, so each step holds both."""
    env, _ = record.run("codex")
    write(f"{PROJECT}/note.txt", "synthetic\n")
    serve(Responses)

    def records():
        kept = []
        for r in session_file(".codex/sessions/*/*/*/*.jsonl"):
            payload = r["payload"]
            if r["type"] == "session_meta":
                payload.pop("base_instructions", None)
            elif not (r["type"] == "event_msg" and payload["type"] in (
                    "task_started", "task_complete", "item_completed", "thread_goal_updated")
                    or r["type"] == "response_item"
                    and payload.get("internal_chat_message_metadata_passthrough", {}).get("content_item_kinds") == ["user.goal"]):
                continue
            # The reader refuses a gap in the ordinals, so the records that stay are numbered again.
            kept.append({**r, "ordinal": len(kept)})
        return kept

    def database():
        return sqlite3.connect(f"{HOME}/.codex/goals_1.sqlite")

    def stored():
        """The thread's goal row, or None once there is none."""
        rows = database().execute("SELECT * FROM thread_goals")
        row = rows.fetchone()
        return row and dict(zip((column[0] for column in rows.description), row))

    server = subprocess.Popen(["/opt/bin/codex", "app-server"], cwd=PROJECT, env=env, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    replies = queue.Queue()
    threading.Thread(target=lambda: [replies.put(json.loads(line)) for line in server.stdout], daemon=True).start()

    def send(message):
        server.stdin.write(json.dumps(message) + "\n")
        server.stdin.flush()

    def request(method, params):
        send({"id": method, "method": method, "params": params})
        while True:
            reply = replies.get(timeout=60)
            if reply.get("id") == method and "method" not in reply:
                return reply["result"]

    steps = []

    def keep(step, typed, status):
        until(lambda: (stored() or {}).get("status") == status, f"{step}: {status}")
        time.sleep(3)  # the session file follows the database
        steps.append({"step": step, "typed": typed, "records": len(records()), "row": stored()})

    try:
        request("initialize", {"clientInfo": {"name": "lazysh-recorder", "version": "1"},
                               "capabilities": {"experimentalApi": True}})
        send({"method": "initialized"})
        thread = request("thread/start", {})["thread"]["id"]

        def goal(action, **change):
            # `user` is what makes Codex write down that a person, not the agent, changed the goal.
            request(f"thread/goal/{action}", {"threadId": thread, "origin": "user", **change})

        request("turn/start", {"threadId": thread, "input": [{"type": "text", "text": "hello"}]})
        asked.get(timeout=60)
        say("Hello.")
        time.sleep(2)
        goal("set", objective="Ship the fix")
        asked.get(timeout=60)
        keep("set", "/goal Ship the fix", "active")
        goal("set", status="paused")
        keep("pause", "/goal pause", "paused")
        say("Ignored: the goal is paused.")
        time.sleep(2)
        goal("set", status="active")
        asked.get(timeout=60)
        keep("resume", "/goal resume", "active")
        goal("set", objective="Ship the release")
        keep("update", "/goal edit", "active")
        # The agent reaches the goal the only way it can, with its own tool.
        verdicts.put({"type": "custom_tool_call", "id": "ctc_goal", "call_id": "call_goal", "name": "exec",
                      "input": 'text(await tools.goals__update_goal({status: "complete"}));'})
        keep("achieve", None, "complete")
        goal("set", objective="Keep it green", status="active")
        asked.get(timeout=60)
        keep("set-again", "/goal Keep it green", "active")
        goal("set", status="paused")
        say("Ignored: the goal is paused.")
        time.sleep(2)
        goal("clear")
        keep("clear", "/goal clear", None)
        schema, = database().execute("SELECT sql FROM sqlite_master WHERE name='thread_goals'").fetchone()
        jsonl("/out/codex-goal.jsonl", records())
        write("/out/codex-goal.json", json.dumps({"schema": schema, "steps": steps}, indent=1) + "\n")
    finally:
        server.kill()


def main():
    agent = sys.argv[1].removesuffix("-goal")
    if agent != "opencode":
        return {"claude-code": claude, "codex": codex, "kimi-code": kimi, "grok": grok}[agent]()
    env, _ = record.run("opencode")
    env["OPENCODE_PASSWORD"] = env["OPENCODE_SERVER_PASSWORD"] = "synthetic"
    write(f"{PROJECT}/note.txt", "synthetic\n")
    serve(Reviewed)
    server = subprocess.Popen(["/usr/bin/opencode", "serve", "--hostname", "127.0.0.1", "--port", "4096"],
                              cwd=PROJECT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        record_goal()
    finally:
        server.kill()


def record_goal():
    def up():
        try:
            return api("/api/session")
        except OSError:
            return None

    until(up, "the server")
    created = api("/api/session", {"title": "goal", "model": {"providerID": "mock", "id": "mock-model"}})
    session = created.get("data", created)["id"]
    steps, key = [], None

    def command(text):
        api(f"/api/session/{session}/command", {"name": "goal", "text": text})

    def keep(step, typed, status):
        nonlocal key
        row = until(lambda: (row := stored()) and json.loads(row[1])["status"] == status and row, status)
        key = row[0]
        steps.append({"step": step, "typed": typed, "value": row[1]})

    def review(verdict, reason):
        verdicts.put({"verdict": verdict, "reason": reason})

    command("Ship the fix")
    asked.get(timeout=60)
    keep("set", "/goal Ship the fix", "active")
    review("continue", "The tests are not written yet")
    asked.get(timeout=60)
    keep("progress", None, "active")
    command("pause")
    keep("pause", "/goal pause", "paused")
    review("done", "Ignored: the goal is paused")
    command("resume")
    asked.get(timeout=60)
    keep("resume", "/goal resume", "active")
    command("Ship the release")
    review("done", "Ignored: the objective was replaced")
    asked.get(timeout=60)
    keep("update", "/goal Ship the release", "active")
    review("done", "The release is out")
    keep("achieve", None, "complete")
    api(f"/api/experimental/session/{session}/wait", {})
    command("clear")
    until(lambda: stored() is None, "the cleared goal")
    steps.append({"step": "clear", "typed": "/goal clear", "value": None})

    messages = record.session("opencode")
    write("/out/opencode-goal.json", json.dumps(
        {"key": key, "session": session, "steps": steps, "messages": messages}, separators=(",", ":"), ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
