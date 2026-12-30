#!/usr/bin/env python3
"""Make one agent CLI edit, create, delete and rename files against a scripted model, and keep the session it records.

Runs INSIDE the network-less sandbox record.sh builds. The CLI and its tools are real; only the model's replies are
scripted. The session file is trimmed of system prompts and request dumps and written to /out. Stdlib only.
"""
import glob, json, os, sqlite3, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

URL = "http://127.0.0.1:18080"
PROJECT = "/tmp/proj"
HOME = "/tmp/home"
PROMPT = "Edit edit.txt, create create.txt, delete delete.txt and rename rename.txt."
DONE = "All four changes are made."
EDIT, CREATE = f"{PROJECT}/edit.txt", f"{PROJECT}/create.txt"
SHELL = [("rm delete.txt",), ("mv rename.txt renamed.txt",)]
PATCH = """*** Begin Patch
*** Update File: edit.txt
@@
 alpha
-beta
+delta
 gamma
*** Add File: create.txt
+new file
*** Delete File: delete.txt
*** Update File: rename.txt
*** Move to: renamed.txt
@@
 keep me
*** End Patch
"""


def files_then_shell(read, edit, write, shell, key):
    """The steps of an agent with its own edit and write tools, which deletes and renames through its shell."""
    return [(read, {key: EDIT}), (edit[0], {key: EDIT, edit[1]: "beta", edit[2]: "delta"}),
            (write, {key: CREATE, "content": "new file\n"}), *[(shell, {"command": c}) for c, in SHELL]]


STEPS = {
    "claude-code": files_then_shell("Read", ("Edit", "old_string", "new_string"), "Write", "Bash", "file_path"),
    "opencode": files_then_shell("read", ("edit", "oldString", "newString"), "write", "shell", "path"),
    "gemini": files_then_shell("read_file", ("replace", "old_string", "new_string"), "write_file", "run_shell_command", "file_path"),
    # A refused edit first, so the recording also holds a failed call.
    "kimi-code": [("Edit", {"path": EDIT, "old_string": "missing", "new_string": "x"}),
                  *files_then_shell("Read", ("Edit", "old_string", "new_string"), "Write", "Bash", "path")],
    # Current Codex models run tools from JavaScript in `exec`; CODEX_MODEL picks one.
    "codex": [("exec", "text(await tools.apply_patch(%s));" % json.dumps(PATCH))],
    "codex-shell": [("exec_command", {"cmd": c}) for c in (
        "sed -i 's/beta/delta/' edit.txt", "printf 'new file\\n' > create.txt", "rm delete.txt", "mv rename.txt renamed.txt")],
}
STEPS |= {
    "grok-build": [("read_file", {"target_file": EDIT}),
                   ("search_replace", {"file_path": EDIT, "old_string": "beta", "new_string": "delta"}),
                   ("write", {"file_path": CREATE, "content": "new file\n"}),
                   *[("run_terminal_command", {"command": c, "description": c}) for c, in SHELL]],
    "pi": [("read", {"path": EDIT}), ("edit", {"path": EDIT, "edits": [{"oldText": "beta", "newText": "delta"}]}),
           ("write", {"path": CREATE, "content": "new file\n"}), *[("bash", {"command": c}) for c, in SHELL]],
    "copilot-cli": [("view", {"path": EDIT}), ("edit", {"path": EDIT, "old_str": "beta", "new_str": "delta"}),
                    ("create", {"path": CREATE, "file_text": "new file\n"}),
                    *[("bash", {"command": c, "description": c}) for c, in SHELL]],
    "kimi-cli": [("ReadFile", {"path": EDIT}), ("StrReplaceFile", {"path": EDIT, "edit": {"old": "beta", "new": "delta"}}),
                 ("WriteFile", {"path": CREATE, "content": "new file\n"}), *[("Shell", {"command": c}) for c, in SHELL]],
}
if "gemini" in sys.argv:
    STEPS["gemini"][1][1]["instruction"] = "change beta"


class Model(BaseHTTPRequestHandler):
    """The Anthropic, OpenAI Responses, OpenAI Chat Completions and Gemini endpoints, as far as one tool loop needs."""
    protocol_version = "HTTP/1.1"
    log_message = lambda *a: None  # noqa: E731

    def send(self, content_type, body):
        self.send_response(200)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def events(self, *events):
        self.send("text/event-stream", "".join(
            (f"event: {name}\n" if name else "") + f"data: {data if isinstance(data, str) else json.dumps(data)}\n\n"
            for name, data in events).encode())

    def do_GET(self):
        self.send("application/json", b'{"data":[],"models":[]}')

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")
        path = self.path.split("?")[0]
        steps = STEPS[sys.argv[1]]

        def step(tools, done):
            """The next call, or None for a text reply: every step is made, or this is a side request without tools."""
            return steps[done] if tools and done < len(steps) else None

        if path.endswith("/messages"):
            done = sum(c.get("type") == "tool_result" for m in body.get("messages", [])
                       if isinstance(m["content"], list) for c in m["content"])
            call = step(body.get("tools"), done)
            start, delta = (({"type": "tool_use", "id": f"toolu_{done}", "name": call[0], "input": {}},
                             {"type": "input_json_delta", "partial_json": json.dumps(call[1])}) if call
                            else ({"type": "text", "text": ""}, {"type": "text_delta", "text": DONE}))
            message = {"id": f"msg_{time.time_ns()}", "type": "message", "role": "assistant", "model": body.get("model"),
                       "content": [], "stop_reason": None, "usage": {"input_tokens": 10, "output_tokens": 1}}
            self.events(*[(e["type"], e) for e in (
                {"type": "message_start", "message": message},
                {"type": "content_block_start", "index": 0, "content_block": start},
                {"type": "content_block_delta", "index": 0, "delta": delta},
                {"type": "content_block_stop", "index": 0},
                {"type": "message_delta", "delta": {"stop_reason": "tool_use" if call else "end_turn"}, "usage": {"output_tokens": 3}},
                {"type": "message_stop"})])
        elif path.endswith("/responses"):
            items = body.get("input", [])
            done = sum(i.get("type", "").endswith("_call_output") for i in items)
            call = step(True, done)
            if not call:
                item = {"type": "message", "id": f"msg_{done}", "role": "assistant", "content": [{"type": "output_text", "text": DONE}]}
            elif isinstance(call[1], str):
                item = {"type": "custom_tool_call", "id": f"ctc_{done}", "call_id": f"call_{done}", "name": call[0], "input": call[1]}
            else:
                item = {"type": "function_call", "id": f"fc_{done}", "call_id": f"call_{done}", "name": call[0], "arguments": json.dumps(call[1])}
            response = {"id": f"resp_{done}", "usage": {"input_tokens": 10, "output_tokens": 3, "total_tokens": 13}}
            self.events(*[(e["type"], e) for e in (
                {"type": "response.created", "response": {"id": response["id"]}},
                {"type": "response.output_item.done", "output_index": 0, "item": item},
                {"type": "response.completed", "response": response})])
        elif path.endswith("/chat/completions"):
            done = sum(m.get("role") == "tool" for m in body.get("messages", []))
            call = step(body.get("tools"), done)
            delta = {"role": "assistant", "content": DONE} if not call else {"role": "assistant", "tool_calls": [
                {"index": 0, "id": f"call_{done}", "type": "function", "function": {"name": call[0], "arguments": json.dumps(call[1])}}]}
            base = {"id": "mock", "object": "chat.completion.chunk", "created": int(time.time()), "model": body.get("model")}
            self.events(("", {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}),
                        ("", {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls" if call else "stop"}]}),
                        ("", "[DONE]"))
        else:  # Gemini: streamGenerateContent, and generateContent for its side questions
            done = sum("functionResponse" in p for c in body.get("contents", []) for p in c.get("parts", []))
            stream = "streamGenerate" in path
            call = step(body.get("tools"), done) if stream else None
            part = {"functionCall": {"name": call[0], "args": call[1]}} if call else {
                "text": DONE if stream else json.dumps({"next_speaker": "user", "reasoning": "done"})}
            reply = {"candidates": [{"content": {"role": "model", "parts": [part]}, "finishReason": "STOP", "index": 0}],
                     "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 3, "totalTokenCount": 13}}
            self.events(("", reply)) if stream else self.send("application/json", json.dumps(reply).encode())


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as out:
        out.write(text)


def run(agent):
    """The CLI's command line and the environment it needs to talk to the scripted model and nothing else."""
    env = {"HOME": HOME, "PATH": "/usr/bin:/opt/bin", "TERM": "xterm-256color", "LANG": "C.UTF-8"}
    if agent == "claude-code":
        env.update(ANTHROPIC_BASE_URL=URL, ANTHROPIC_API_KEY="sk-ant-synthetic", DISABLE_UPDATES="1",
                   CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")
        return env, ["/opt/claude-code/bin/claude", "-p", PROMPT, "--permission-mode", "acceptEdits", "--allowedTools", "Bash,Read,Edit,Write"]
    if agent.startswith("codex"):
        model = os.environ.get("CODEX_MODEL") or ("gpt-6.3-astra" if agent == "codex" else "gpt-5.5")
        write(f"{HOME}/.codex/config.toml", f'model = "{model}"\nmodel_provider = "mock"\napproval_policy = "never"\n'
              f'sandbox_mode = "danger-full-access"\n\n[model_providers.mock]\nname = "mock"\nbase_url = "{URL}/v1"\nwire_api = "responses"\n')
        return env, ["/opt/bin/codex", "exec", "--skip-git-repo-check", PROMPT]
    if agent == "opencode":
        write(f"{HOME}/.config/opencode/opencode.json", json.dumps({"model": "mock/mock-model", "providers": {"mock": {
            "name": "mock", "package": "@ai-sdk/openai-compatible", "settings": {"baseURL": f"{URL}/v1", "apiKey": "synthetic"},
            "models": {"mock-model": {"name": "mock-model", "capabilities": {"tools": True, "input": ["text"], "output": ["text"]}}}}}}))
        return env, ["/usr/bin/opencode", "run", "--standalone", "--auto", PROMPT]
    if agent == "gemini":
        write(f"{HOME}/.gemini/settings.json", json.dumps({"security": {"auth": {"selectedType": "gemini-api-key"}},
              "privacy": {"usageStatisticsEnabled": False}, "general": {"enableAutoUpdate": False}}))
        env.update(GEMINI_API_KEY="synthetic", GOOGLE_GEMINI_BASE_URL=URL, GEMINI_CLI_NO_RELAUNCH="true")
        return env, ["node", "/opt/gemini/node_modules/.bin/gemini", "-m", "gemini-2.5-flash", "--approval-mode", "yolo", "--skip-trust", "-p", PROMPT]
    if agent == "grok-build":
        write(f"{HOME}/.grok/config.toml", '[cli]\nauto_update = false\n\n[marketplace]\ndefault_skills_installs_purged = true\n\n'
              '[models]\ndefault = "mock"\nweb_search = "mock"\n\n[model.mock]\nmodel = "mock-model"\nname = "mock"\n'
              f'base_url = "{URL}/v1"\napi_key = "synthetic"\ncontext_window = 128000\n\n[endpoints]\nmodels_base_url = "{URL}/v1"\n')
        return env, ["/opt/grok/grok", "--always-approve", "-p", PROMPT]
    if agent == "pi":
        write(f"{HOME}/.pi/agent/models.json", json.dumps({"providers": {"mock": {"baseUrl": f"{URL}/v1",
              "api": "openai-completions", "apiKey": "synthetic", "models": [{"id": "mock-model"}]}}}))
        env.update(PI_OFFLINE="1")
        return env, ["node", "/opt/pi/node_modules/.bin/pi", "--model", "mock/mock-model", "-p", PROMPT]
    if agent == "copilot-cli":
        env.update(COPILOT_OFFLINE="true", COPILOT_PROVIDER_TYPE="openai", COPILOT_PROVIDER_BASE_URL=f"{URL}/v1",
                   COPILOT_MODEL="mock", COPILOT_HOME=f"{HOME}/.copilot")
        return env, ["/opt/copilot/copilot", "--no-auto-update", "--allow-all-tools", "-p", PROMPT]
    if agent == "kimi-cli":
        write(f"{HOME}/.kimi/config.toml", 'default_model = "mock"\ntelemetry = false\n\n'
              f'[providers.mock]\ntype = "openai_legacy"\nbase_url = "{URL}/v1"\napi_key = "sk-synthetic"\n\n'
              '[models.mock]\nprovider = "mock"\nmodel = "mock-model"\nmax_context_size = 128000\n')
        return env, [f"{os.environ['KIMI_CLI_DIR']}/venv/bin/kimi", "--print", "--yolo", "-p", PROMPT]
    env["KIMI_CODE_HOME"] = f"{HOME}/.kimi-code"
    write(f"{HOME}/.kimi-code/config.toml", 'default_model = "mock"\ndefault_permission_mode = "yolo"\ntelemetry = false\n\n'
          f'[providers.mock]\ntype = "openai"\nbase_url = "{URL}/v1"\napi_key = "sk-synthetic"\n\n'
          '[models.mock]\nprovider = "mock"\nmodel = "mock-model"\nmax_context_size = 128000\n')
    return env, ["/opt/kimi/kimi", "-p", PROMPT]


def records(pattern):
    path, = glob.glob(f"{HOME}/{pattern}")
    with open(path) as lines:
        return [json.loads(line) for line in lines]


def session(agent):
    """The recorded session, without system prompts, request dumps and other bulk no reader shows."""
    if agent == "claude-code":
        # An attachment sits in the parent chain, so it stays, emptied.
        return [{**r, "attachment": {"type": r["attachment"]["type"]}} if r["type"] == "attachment" else r
                for r in records(".claude/projects/*/*.jsonl") if not r["type"].startswith("api-request") and r["type"] != "call-started"]
    if agent.startswith("codex"):
        kept = []
        for r in records(".codex/sessions/*/*/*/*.jsonl"):
            if r["type"] == "session_meta":
                r["payload"].pop("base_instructions", None)
            elif r["type"] == "world_state":
                r["payload"]["state"] = {}  # instructions and tool lists; the record itself stays
            elif not (r["type"] in ("event_msg", "token_usage_record")
                      or r["type"] == "response_item" and "_call" in r["payload"]["type"]):
                continue
            kept.append(r)
        # The reader refuses a gap in the ordinals, so the records that stay are numbered again.
        return [{**r, "ordinal": n} for n, r in enumerate(kept)]
    if agent == "grok-build":
        return records(".grok/sessions/*/*/updates.jsonl")
    if agent == "gemini":
        return records(".gemini/tmp/*/chats/*.jsonl")
    if agent == "pi":
        return [r for r in records(".pi/agent/sessions/*/*.jsonl") if r.get("message", {}).get("role") != "system"]
    if agent == "copilot-cli":
        # The hook, system prompt and bookkeeping events carry nothing a card shows.
        return [r for r in records(".copilot/session-state/*/events.jsonl") if r["type"] not in (
            "system.message", "instruction.update", "session.tool_baseline", "session.usage_record",
            "session.usage_checkpoint", "session.shutdown")]
    if agent == "kimi-cli":
        return [r for r in records(".kimi/sessions/*/*/context.jsonl") if r["role"] != "_system_prompt"]
    if agent == "kimi-code":
        return [r for r in records(".kimi-code/sessions/*/*/agents/main/wire.jsonl")
                if r["type"] in ("metadata", "permission.set_mode", "context.append_loop_event")
                or r["type"] == "context.append_message" and r["message"].get("origin", {}).get("kind") == "user"]
    db = sqlite3.connect(f"{HOME}/.local/share/opencode/opencode.db")
    # A message's text and tool calls are in `session_part`; each row carries its own.
    parts = "SELECT data FROM session_part WHERE message_id=? ORDER BY ordinal"
    return [{"seq": seq, "id": id, "type": kind, "data": json.loads(data), "time_created": at,
             "parts": [json.loads(part) for part, in db.execute(parts, (id,))]} for seq, id, kind, data, at in
            db.execute("SELECT seq,id,type,data,time_created FROM session_message ORDER BY seq")]


def main():
    agent = sys.argv[1]
    for name, text in (("edit.txt", "alpha\nbeta\ngamma\n"), ("delete.txt", "obsolete\n"), ("rename.txt", "keep me\n")):
        write(f"{PROJECT}/{name}", text)
    server = ThreadingHTTPServer(("127.0.0.1", 18080), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    env, command = run(agent)
    done = subprocess.run(command, cwd=PROJECT, env=env, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
    left = sorted(os.listdir(PROJECT))
    if done.returncode or left != ["create.txt", "edit.txt", "renamed.txt"]:
        raise SystemExit(f"{agent} did not make the four changes: exit {done.returncode}, files {left}\n{done.stderr[-3000:]}")
    write(f"/out/{agent}.jsonl", "".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) + "\n" for r in session(agent)))


if __name__ == "__main__":
    main()
