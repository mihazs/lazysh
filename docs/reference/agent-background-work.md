# Background work and session status

A session is **idle** or **done** only when its foreground turn has ended and it has no work left in the
background: a shell started with `run_in_background`, a monitor, a background sub-agent, a dynamic workflow.
The hooks alone cannot say that: `Stop` ends the turn, not the work. This page lists, per agent and per kind
of work, which signal proves the work is still open, which proves it ended, how stale evidence is bounded,
and what is unavailable. Tracked by [#2956](https://github.com/mihazs/lazysh/issues/2956).

Nothing here is guessed. A claim names where it was observed. "Not established" means no verified record
exists, so the session keeps the state its hooks reported.

## Rules

- The hook state is stored as written. The snapshot overlays `working` on a stored `done` for as long as
  recorded evidence says work is open, so when the evidence goes away the row is what the hooks said.
- Evidence that cannot end by itself is tied to something that dies with the work: the agent process. A
  dead process, a missing registry entry and an unreadable record all mean "no background work".
- Evidence that no record ends (a monitor whose end was never written) is never counted past its bound.
- Only `working`, `needs_attention` and `done` exist in the snapshot; a new value would make an older
  client reject the whole snapshot. Detail is the optional `background` object.

## The snapshot field

`lazysh-agent snapshot` rows carry an optional

```json
"background": {"agents": 2, "workflows": 1, "shells": 1}
```

Counts are positive integers, zero is omitted, and the field is absent when nothing is open.
`agents` are background sub-agents, `workflows` dynamic workflows, `shells` background shell commands and
monitors together (the agent reports their presence, not how many, so it is a lower bound). A row with the
field is `working` with the summary "Working in the background". A companion without the field behaves as
before, and a client that does not know it shows `working`.

## Claude Code (observed on 2.1.326)

| Kind | Open | Ended | Bound | Unavailable |
| --- | --- | --- | --- | --- |
| Background shell (`Bash` with `run_in_background`, or moved to the background by Claude Code at its timeout) | The session registry file `<config>/sessions/<pid>.json` has `status: "shell"` | The status leaves `shell`; also a `<task-notification>` record naming the task | The process: the registry entry counts only while its process lives | Which shell, how many, its output (the transcript has launches and notices, not liveness) |
| Monitor | The same `status: "shell"` (a monitor is a background shell task) | The same | The same | The same |
| Background sub-agent | The last `system/turn_duration` record of the conversation file has `pendingBackgroundAgentCount` above zero | The next turn's `turn_duration` has a lower count | 24 hours after that record, and the process | Titles and progress here; the Agent view reads them from `<task-notification>` and `task_status` records |
| Dynamic workflow | `turn_duration.pendingWorkflowCount` above zero | The next turn's count | The same | The same |

How each signal works:

- **Session registry.** Claude Code writes `<config>/sessions/<pid>.json` for every running session, where
  `<config>` is `CLAUDE_CONFIG_DIR` or `~/.claude`: `pid`, `sessionId`, `procStart`, `kind`
  (`interactive`, `bg`, `daemon`), `status` and `statusUpdatedAt`. `status` is one of `busy` (a turn is
  running), `waiting` (a dialog waits for the person), `idle` and `shell`. In the agent's own code `shell`
  is exactly "idle while at least one background shell or monitor task has not finished", the label its
  own session list shows. The file is rewritten in place, so a reader can see a torn file and must treat
  it as absent for that read. `procStart` is the process start time (on Linux the 22nd field of
  `/proc/<pid>/stat`), which makes a recycled pid detectable. The file is not documented; it is read only
  while its shape matches and ignored otherwise.
- **`turn_duration`.** A `system` record with `subtype: "turn_duration"` is written after the turn's
  `Stop` hooks, so it is not yet there when `Stop` is delivered. It carries `pendingBackgroundAgentCount`
  and `pendingWorkflowCount` (absent when zero), the agent's own count of sub-agents and workflows still
  running when the turn ended. A newer main-thread `user` or `assistant` record after it means a turn is
  running again and the record says nothing. It does not count shells or monitors.
- **Transcript launches and notices.** `work.rs` derives per-task rows from `tool_use`, `tool_result` and
  `<task-notification>` records. It is exact for the tasks it sees end and cannot prove a task is still
  open: a scan of 250 recorded sessions finds hundreds of launches with no recorded end (the person killed
  the shell, the session was resumed, the notice was never written). It feeds the Agent view's panel, not
  the status.
  Two forms matter for the counts. A `<task-notification>` that arrives while a turn runs is written as an
  `attachment` record (`attachment.type: "queued_command"`, `attachment.prompt`), not as a message: all 132 notices in
  the sub-agent files of one checked session and 353 in its main file, so reading messages only left those tasks
  running. And the shells and monitors a sub-agent starts are in its own file, `<session>/subagents/agent-<id>.jsonl`,
  not the main one: the Claude Code footer counts them (one row per sub-agent, `waiting on 1 shell`), also after the
  sub-agent finished, so the parent's `work` lists them (id `subagent:<agent id>:<tool_use id>`) until a notice or
  `TaskStop` ends them ([#3932](https://github.com/mihazs/lazysh/issues/3932)). The client's loaded-window fallback only
  sees the main conversation and cannot count them; it needs a companion that sends `work`.
- **Hooks.** `SubagentStart` and `SubagentStop` exist but the managed profiles do not install them, and no
  hook fires when a shell or a monitor ends. A finished task wakes the agent for a new turn, which sends
  hooks again, but only at its first tool call or `Stop`: the registry's `busy` is the earlier signal.
- **No registry** (an older Claude Code, another `CLAUDE_CONFIG_DIR` than the companion's): only the
  `turn_duration` counts are read, and only for 15 minutes after the record's timestamp, because without
  the process nothing proves the agent is alive.

A `done` row whose summary is "Session ended" (`SessionEnd`) never gets background work: the session's
tasks end with it.

## Other agents

| Agent | Recorded signals | Background work the records can prove | Unavailable |
| --- | --- | --- | --- |
| Codex | `SubagentStart` and `SubagentStop` hooks (parent `session_id`, child `agent_id`); `SubAgentActivity` rollout items (`started`, `completed`); `agent_message` `FINAL_ANSWER` | Sub-agents, counted from the rollout items (see below) | Background terminals: an item is written when the command ends, never while it runs (300 recorded sessions checked); Stop does not wait for children, and the hooks are ignored for the parent's row today |
| OpenCode | A background `task` call (`backgroundTaskId`), its `background_output` result and the `[BACKGROUND TASK COMPLETED]` user message | Background tasks, from `opencode_work.rs` (see below) | Shells and monitors (OpenCode has none); a task whose end was never recorded |
| Grok Build | `subagent_spawned`, `subagent_finished`, `task_backgrounded` and `task_completed` in `updates.jsonl` | Sub-agents and background commands, from `grok_work.rs`, fixture-pinned to the writer source (see below) | No capture of a real session; hook events tagged with a `subagentType` are not the parent's |
| Gemini CLI | `run_shell_command` with `is_background`; `invoke_agent` calls | Sub-agents, from `invoke_agent` calls (see below) | Background shells: a launch has no recorded end under the default `backgroundCompletionBehavior: silent`, so a launch alone is not counted |
| GitHub Copilot CLI | `Notification` types for a background shell, an agent completing and idle | Not established: the hook configuration omits the launch side | Launches, counts, every end |
| Kimi CLI | `SubagentStart`/`SubagentStop`; `agent_id` on permission events; the root's `Stop` arrives before the child's work | Not established: `Stop` is not completion and nothing counts children | Launches, counts, ends |
| Droid, Cursor, Amp, Cline, Aider | None verified | Not established | Everything |

### Codex sub-agents

The snapshot counts a Codex session's open sub-agents (`started` without a later `completed`, `interrupted` or
`FINAL_ANSWER`, read from the last 1 MiB of its rollout under `$CODEX_HOME/sessions`) and overlays `working` with
`background: {"agents": n}` on a `done` row. A row counts only while its `liveProcess` proof holds (the agent process
its hook recorded still revalidates), and a launch older than 24 hours is not believed. An agent that started before
the tail is not seen, so the count is a lower bound. An idle parent records no sub-agent's end until its next turn, so a
sub-agent whose own rollout ends in a completed or aborted turn is not counted. Background terminals stay unavailable.

### Grok Build sub-agents and background commands

The snapshot reads the last 1 MiB of a Grok Build session's `updates.jsonl`
(`$GROK_HOME/sessions/<cwd folder>/<session id>/updates.jsonl`) and counts the `subagent_spawned` records with no
`subagent_finished` as `agents`, and the `task_backgrounded` records with no completed `task_completed` as `shells`
(commands and monitors together). It overlays `working` with that `background` on a `done` row, under the same rules as
Codex: only while the row's `liveProcess` proof holds, and a launch older than 24 hours is not believed. A task that
started before the tail is not seen, so the counts are a lower bound, and a rewind is not applied (the process proof
bounds it). The records are the shapes the pinned writer serializes; no real Grok Build session was captured.

### OpenCode background tasks

The snapshot reads the `task` tool parts of the session's messages created in the last 24 hours from OpenCode's own
database (`$XDG_DATA_HOME/opencode/opencode.db`, read-only, V1 and V2 layouts) and counts the sub-agents launched in that
window with no recorded end (`background_output` reporting a final `Status:`, or a `[BACKGROUND TASK COMPLETED]` reminder)
as `agents`. It overlays `working` with that `background` on a `done` row, under the same rules as Codex: only while the
row's `liveProcess` proof holds, and a launch older than 24 hours is not believed. A database it cannot read or a task that
started before the window leaves the hook state, and a revert is not applied (the process proof bounds it). The part
shapes are those of the existing OpenCode conversation tests; no real OpenCode session was captured for this overlay.

### Gemini CLI sub-agents

The snapshot replays the session file (`$GEMINI_CLI_HOME/.gemini/tmp/<project>/chats/session-<time>-<first 8 characters of the
session id>.jsonl`, found by that suffix and accepted only when its first record names the session) and counts the
`invoke_agent` calls launched in the last 24 hours that are still `validating`, `scheduled` or `executing` as `agents`. It
overlays `working` with that `background` on a `done` row, under the same rules as Codex: only while the row's `liveProcess`
proof holds, and a launch older than 24 hours is not believed. A background shell (`run_shell_command` with `is_background`) is
not counted: Gemini records its launch as a finished call and nothing when it ends, so the launch would keep the row working
for as long as the process lived. The call shapes are those of the existing Gemini conversation tests; no real Gemini CLI
session with a running sub-agent was captured.

Other agents keep the state their hooks reported. Vendors move from "not established" to "provable" only
with a recorded session or a pinned writer source, never by inference.

## What was checked

- Claude Code 2.1.326 on Linux: the registry statuses `busy`, `shell` and `idle` against live processes
  (the `procStart` of each matched `/proc/<pid>/stat`), three idle sessions holding monitors reading
  `shell` while their last `turn_duration` carried no pending agent, and the `turn_duration` counts across
  250 recorded conversations (agents up to 15, workflows up to 26).
- The snapshot behaviour of the Claude Code evidence is [#2958](https://github.com/mihazs/lazysh/issues/2958); the other agents are [#2961](https://github.com/mihazs/lazysh/issues/2961); of those only Codex sub-agents, Grok Build sub-agents and background commands, OpenCode background tasks and Gemini CLI sub-agents are read so far, and the rest report the hook state as before.
- The footer of one live session (`4 shells, 4 monitors`) against its own files: the main file held 1 shell and 1 monitor,
  two sub-agents held 1 shell and 3 monitors that nothing had ended, and the Agent view showed `1 shell`, `1 monitor`;
  with sub-agent tasks and attachment notices read it is 2 shells and 4 monitors. Two more `waiting on 1 shell` rows of
  older sub-agents are not explained by the files.
- Not checked: macOS and Windows registry behaviour, Claude Code versions before 2.1.326, a real Codex,
  OpenCode, Grok or Gemini session with background work.
