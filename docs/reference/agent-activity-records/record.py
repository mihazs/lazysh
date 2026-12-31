#!/usr/bin/env python3
"""Make one agent CLI run hooks, skills and sub-agents against a scripted model, and keep the session and the screen.

Runs INSIDE the network-less sandbox record.sh builds. The CLI, its hooks and its screen are real; only the model's
replies are scripted. The CLI runs in tmux so /out/<agent>.screen.txt is what it drew. The session file is trimmed of
system prompts and request dumps and written to /out/<agent>.jsonl. Stdlib only.
"""
import glob, json, re, subprocess, sys, time
from scripted_model import URL, ScriptedModel, jsonl, serve, write

PROJECT, HOME, HOOKS = "/tmp/proj", "/tmp/home", "/tmp/h"
AGENT = sys.argv[1]
SUB = "SUB look"
FAIL = "SUB fail"


def task(name, agent_type, description, prompt):
    return ("task", {"name": name, "agent_type": agent_type, "description": description, "prompt": prompt, "mode": "background"})


# The tool calls a prompt asks for with `DO:<key>`.
CALLS = {
    "claude-code": {
        "read": [("Read", {"file_path": f"{PROJECT}/a.txt"})],
        "deep": [("Read", {"file_path": f"{PROJECT}/sub/b.txt"})],
        "shell": [("Bash", {"command": "echo two > o.txt", "description": "Say two"})],
        "refused": [("Bash", {"command": "echo no > no.txt", "description": "Say no"})],
        "write": [("Write", {"file_path": f"{PROJECT}/n.txt", "content": "n"})],
        "edit": [("Edit", {"file_path": f"{PROJECT}/a.txt", "old_string": "alpha", "new_string": "beta"})],
    },
    "copilot-cli": {
        "read": [("view", {"path": f"{PROJECT}/a.txt"})],
        "shell": [("bash", {"command": "echo two", "description": "Say two"})],
        "skill": [("skill", {"skill": "demo-skill"})],
        "agent": [task("later", "explore", "Look later", SUB)],
        "fail": [task("doomed", "general-purpose", "Doomed job", FAIL)],
    },
}[AGENT]
# What is typed, in order.
PROMPTS = {
    "claude-code": ["@a.txt @sub/ look DO:say", "please DO:read", "go DO:deep", "now DO:shell", "then DO:refused", "make DO:write",
                    "change DO:edit", "/demo-skill DO:say", "/compact", "SLOW DO:say", "BLOCKME DO:say"],
    "copilot-cli": ["hello DO:say", "please DO:read", "now DO:shell", "use DO:skill", "go DO:agent", "go DO:fail",
                    "/demo-skill DO:say"],
}[AGENT]


def text_of(content):
    return content if isinstance(content, str) else " ".join(p.get("text", "") for p in content or [] if isinstance(p, dict))


class Model(ScriptedModel):
    def do_POST(self):
        body = self.body()
        messages = body.get("messages", [])
        opening = " ".join(text_of(m.get("content")) for m in messages[:2])
        if FAIL in opening:  # the sub-agent's own request
            return self.send("application/json", b'{"error":{"message":"SUBBOOM","type":"invalid_request_error"}}', 400)
        key, done = None, 0
        for m in messages:
            if m["role"] == "user":
                found = re.findall(r"DO:(\w+)", text_of(m.get("content")))
                if found:
                    key, done = found[-1], 0
                if isinstance(m.get("content"), list):
                    done += sum(p.get("type") == "tool_result" for p in m["content"])
            done += m["role"] == "tool"
        calls = CALLS.get(key, [])
        call = calls[done] if body.get("tools") and SUB not in opening and done < len(calls) else None
        reply = "Sub-agent report." if SUB in opening else f"Done {key}."
        send = self.anthropic if self.path.split("?")[0].endswith("/messages") else self.chat
        send(body, call, reply, time.time_ns())


def hook(name, script):
    """A hook command that reads its payload into $input, then runs `script`."""
    write(f"{HOOKS}/{name}.sh", f"#!/bin/sh\ninput=$(cat)\n{script}\n", 0o755)
    return f"{HOOKS}/{name}.sh"


def reply(**fields):
    return f"printf '%s' '{json.dumps(fields)}'"


def once(flag, script):
    return f"if [ ! -f /tmp/{flag} ]; then touch /tmp/{flag}; {script}; fi"


def skill(name):
    return f"---\nname: {name}\ndescription: A demo skill that says hello.\n---\nSay hello.\n"


def claude_code():
    def on(command, matcher=None, **more):
        entry = {"hooks": [{"type": "command", "command": command, **more}]}
        return entry if matcher is None else {**entry, "matcher": matcher}

    context = {"hookEventName": "PostToolUse", "additionalContext": "HOOKCONTEXT"}
    permit = {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}
    refuse = {"hookEventName": "PermissionRequest", "decision": {"behavior": "deny", "message": "HOOKDENY"}}
    write(f"{HOME}/.claude/settings.json", json.dumps({"hooks": {
        "SessionStart": [on(hook("startmsg", reply(systemMessage="HOOKSTARTMSG"))), on(hook("startfail", "echo HOOKSTARTFAIL >&2; exit 1"))],
        "UserPromptSubmit": [on(hook("gate", "case $input in *SLOW*) sleep 5;; *BLOCKME*) echo HOOKPROMPTBLOCK >&2; exit 2;; esac"), timeout=1)],
        "PermissionRequest": [on(hook(
            "permit", f"case $input in *no.txt*) {reply(hookSpecificOutput=refuse)};; *) {reply(hookSpecificOutput=permit)};; esac"))],
        "PostToolUse": [
            on(hook("stdout", "echo HOOKSTDOUT"), "Read"), on(hook("context", reply(hookSpecificOutput=context)), "Read"),
            on(hook("sysmsg", reply(systemMessage="HOOKSYSMSG")), "Read"), on(hook("softfail", "echo HOOKSOFTFAIL >&2; exit 1"), "Read"),
            on(hook("problem", "echo HOOKBLOCK >&2; exit 2"), "Write"),
            on(hook("halt", reply(**{"continue": False, "stopReason": "HOOKHALT"})), "Edit")],
        "Stop": [on(hook("feedback", once("fed", reply(decision="block", reason="HOOKFEEDBACK"))))],
    }}))
    write(f"{HOME}/.claude/skills/demo-skill/SKILL.md", skill("demo-skill"))
    write(f"{PROJECT}/sub/b.txt", "bravo\n")
    write(f"{PROJECT}/sub/CLAUDE.md", "Sub rules.\n")
    write(f"{PROJECT}/sub/.claude/skills/deep-skill/SKILL.md", skill("deep-skill"))
    write(f"{HOME}/.claude.json", json.dumps({"hasCompletedOnboarding": True, "theme": "dark",
          "customApiKeyResponses": {"approved": ["sk-ant-synthetic"[-20:]], "rejected": []},
          "projects": {PROJECT: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}))
    env = dict(ANTHROPIC_BASE_URL=URL, ANTHROPIC_API_KEY="sk-ant-synthetic", DISABLE_UPDATES="1",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1")
    command = "/opt/claude-code/bin/claude --permission-mode default --allowedTools Read,Skill,Write,Edit"
    return env, command, f"{HOME}/.claude/projects/*/*.jsonl"


def copilot_cli():
    def on(name, script):
        return {"type": "command", "bash": hook(name, script)}

    deny = reply(permissionDecision="deny", permissionDecisionReason="HOOKDENY")
    write(f"{HOME}/.copilot/hooks/demo.json", json.dumps({"version": 1, "hooks": {
        "sessionStart": [on("quiet", "exit 0")],
        "userPromptSubmitted": [on("softfail", "echo HOOKSOFTFAIL >&2; exit 1")],
        "preToolUse": [on("deny", f"""case $input in *'"bash"'*) {deny};; esac""")],
        "postToolUse": [on("warn", """case $input in *'"view"'*) echo HOOKWARN >&2; exit 2;; esac""")],
    }}))
    write(f"{HOME}/.copilot/skills/demo-skill/SKILL.md", skill("demo-skill"))
    write(f"{HOME}/.copilot/config.json", json.dumps({"trustedFolders": [PROJECT], "trusted_folders": [PROJECT]}))
    env = dict(COPILOT_OFFLINE="true", COPILOT_PROVIDER_TYPE="openai", COPILOT_PROVIDER_BASE_URL=f"{URL}/v1",
               COPILOT_MODEL="mock", COPILOT_HOME=f"{HOME}/.copilot")
    return env, "/opt/copilot/copilot --no-auto-update --allow-all-tools", f"{HOME}/.copilot/session-state/*/events.jsonl"


def tmux(*args):
    return subprocess.run(["tmux", *args], capture_output=True, text=True).stdout


def screen():
    """The whole screen once it has stayed the same for three seconds."""
    last, same, end = None, 0, time.time() + 60
    while same < 3 and time.time() < end:
        time.sleep(1)
        now = tmux("capture-pane", "-p", "-S", "-", "-t", "s")
        same, last = same + 1 if now == last else 0, now
    return re.sub(r"\n{3,}", "\n\n", last).rstrip() + "\n"


# Attachment types kept whole; every other one sits in the parent chain, so it stays, emptied.
DRAWN_OR_HOOK = re.compile(r"hook_|skill|nested_memory|^file$|^directory$|compact_file_reference")


def trim(record):
    if AGENT == "claude-code":
        record.pop("rendered", None)  # the model's view of an attachment: agent listings and host details
        if record["type"] == "attachment":
            attachment = record["attachment"]
            if not DRAWN_OR_HOOK.search(attachment["type"]):
                record = {**record, "attachment": {"type": attachment["type"]}}
            elif attachment["type"] == "skill_listing":
                record = {**record, "attachment": {**attachment, "content": attachment["content"][:200]}}
        return record if record["type"] in ("user", "assistant", "system", "attachment") else None
    if record["type"] == "system.message" or record["type"].startswith("session.") and record["type"] not in (
            "session.start", "session.info", "session.warning", "session.error"):
        return None
    record["data"].pop("input", None)  # a hook's whole payload
    record["data"].pop("transformedContent", None)
    return record


def main():
    write(f"{PROJECT}/a.txt", "alpha\n")
    env, command, sessions = {"claude-code": claude_code, "copilot-cli": copilot_cli}[AGENT]()
    env.update(HOME=HOME, PATH="/usr/bin:/opt/bin", TERM="xterm-256color", LANG="C.UTF-8")
    serve(Model)
    launch = " ".join(f"{k}='{v}'" for k, v in env.items())
    subprocess.run(["tmux", "new-session", "-d", "-s", "s", "-x", "110", "-y", "400", "-c", PROJECT,
                    f"env -i {launch} {command}; sleep 600"], env=env, check=True)
    screen()
    for prompt in PROMPTS:
        tmux("send-keys", "-t", "s", "-l", prompt)
        time.sleep(1)
        tmux("send-keys", "-t", "s", "Enter")
        drawn = screen()
    path, = glob.glob(sessions)
    with open(path) as lines:
        records = [trim(json.loads(line)) for line in lines]
    jsonl(f"/out/{AGENT}.jsonl", [r for r in records if r])
    write(f"/out/{AGENT}.screen.txt", drawn)
    tmux("kill-server")


if __name__ == "__main__":
    main()
