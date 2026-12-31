# Recorded hook, skill and sub-agent activity

What the Claude Code and GitHub Copilot CLI screens draw for hooks, skills, loaded files and sub-agents, and which records
they leave ([#5391](https://github.com/mihazs/lazysh/issues/5391)). Each was one interactive session of the real CLI in tmux,
on 2026-12-28 (Claude Code again on 2026-12-31, to add a refused `PermissionRequest`), inside a network-less sandbox with an empty home: the model behind it was a scripted stand-in, so no account
was used. [`record.py`](record.py) is the whole session (hooks, skills and prompts) and [`record.sh`](record.sh) runs it, with what [`../agent-recording/`](../agent-recording/) shares with the other recorder.
`claude-code.screen.txt` and `copilot-cli.screen.txt` are what the screens showed at the end. The trimmed sessions and the
event lines the companion writes for them are in
[`apps/agent/tests/fixtures/agent-activity/`](../../../apps/agent/tests/fixtures/agent-activity/), read by
[`agent_activity.rs`](../../../apps/agent/tests/agent_activity.rs) and rendered by the Agent view's
[`ChatPanel.test.tsx`](../../../apps/client/src/ChatPanel.test.tsx).

The lists cover what these sessions recorded in the default screen, not the `ctrl+o` detail view.

## Claude Code 2.1.354

| Drawn on the screen | Record | Agent view line (`event.kind`) |
| --- | --- | --- |
| `<hook> says: …` | `hook_system_message` | `hookMessage` |
| `<hook> hook failed` | `hook_non_blocking_error` | `hookFailed` |
| `<hook> hook reported a problem` | `hook_blocking_error` | `hookProblem` |
| `<hook> hook stopped Claude` | `hook_stopped_continuation` | `hookStopped` |
| `UserPromptSubmit hook … timed out` | `hook_cancelled` with `timedOut` | `hookTimedOut` |
| `Allowed by PermissionRequest hook` | `hook_permission_decision` with `allow` | `hookAllowed` |
| `Denied by PermissionRequest hook` | `hook_permission_decision` with `deny` | `hookDenied`; the hook's reason is the refused call's result |
| `Ran N stop hooks` with a failure, problem or stop | `system/stop_hook_summary` | one `hookFailed`, `hookProblem` or `hookStopped`; the `Stop` hooks' own records add no second line |
| `UserPromptSubmit operation blocked by hook` | `system/informational` | `hookProblem` |
| `Loaded N skills from <folder>` | `dynamic_skill` | `skillsLoaded` |
| `N skill available` | `skill_listing` with `isInitial: false` | `skillsAvailable` |
| `Skills restored (…)` after a compaction | `invoked_skills` | `skillsRestored` |
| `Loaded <folder>/CLAUDE.md` | `nested_memory` | `memoryLoaded` |
| `Read <file>` for an `@` mention | `file` | `fileRead` |
| `Listed directory <folder>` | `directory` | `folderListed` |
| `Referenced file <file>` after a compaction | `compact_file_reference` | `fileReferenced` |

Bookkeeping (recorded, not drawn): `hook_success`, `hook_additional_context`, `hook_cancelled` other than a timed-out prompt
hook, the session's first `skill_listing`, `command_permissions` (the "N tools allowed" on a skill card comes from the tool
result), `agent_listing_delta`, `deferred_tools_delta`, `environment`, `model`, `date`, `session_context`,
`remote_session_change` and `prompt_snapshot`. An `async_hook_response` was seen only in the `ctrl+o` view. A blocking
`PreToolUse` hook is drawn and shown as the refused call's result.

## GitHub Copilot CLI 1.0.129

| Drawn on the screen | Record | Agent view line |
| --- | --- | --- |
| `Background agent "…" completed` | `system.notification` of kind `agent_idle` or `agent_completed` | `subAgentCompleted` |
| `Background agent "…" failed` | `system.notification` of kind `agent_completed`, `status: failed` | `subAgentFailed` |
| `! <text>` from a hook that exits 2 after a tool | `session.warning` | labelled line, unchanged |
| The `skill` and `task` calls | `tool.execution_start` | tool cards, unchanged |

Bookkeeping (recorded, not drawn): `hook.start`, `hook.end` (also for a hook that fails or times out), `skill.invoked`,
`skill.invoked_ref`, `skill.context_delivered_ref`, `subagent.started`, `subagent.configured`, `subagent.selected`,
`subagent.completed`, `subagent.failed` and the other `system.notification` kinds. A `preToolUse` denial is drawn and shown
as the failed call's result.
