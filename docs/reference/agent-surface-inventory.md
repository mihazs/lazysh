# Agent history surface inventory

This is a source inventory for [#2089](https://github.com/mihazs/lazysh/issues/2089) and [#2090](https://github.com/mihazs/lazysh/issues/2090), checked against main `58ae6d60`. It is not a complete inventory of what each vendor's TUI can display. A named test establishes only the recorded shape it exercises; it does not establish live-provider behavior, all versions, or an input/approval target. See [companion formats](../companion.md#read-transcript-records) for version, paging and privacy limits.

The Agent view's reported-session binding and the manual transcript picker are different paths. The table identifies the path implemented by [`agentConversationSource.ts`](../../apps/client/src/agentConversationSource.ts), not a guarantee that a session has reported or that discovery succeeds. **Partial records** are read-only record streams, not reconstructed conversations. An explicit file reader is not automatically bound to the active Agent view.

| Reported agent | Agent view history on this main | Examples established by source and fixture tests | Known limits and follow-up |
| --- | --- | --- | --- |
| Claude Code | Bound conversation | Main branch, tool calls and results, plan/question and work projections ([tests](../../apps/agent/tests/conversation.rs)) | Sidechains and unsupported provider fields are not a generic TUI fallback; workflow coverage is separately tracked in #2095 and #2096. |
| Codex | Bound conversation | Rollbacks, file changes, subagents and recorded goal events ([tests](../../apps/agent/tests/conversation.rs)) | Public reasoning summaries are distinct from hidden reasoning; exact live mode and further file coverage remain #2086 and #2088. |
| OpenCode | Session-selected conversation | Text, thinking, tools and selected-session projection ([tests](../../apps/agent/tests/opencode_conversation.rs)) | Synthetic parts stay hidden; an unknown part is labelled; subtask descriptions are shown. |
| Gemini CLI | Bound conversation | Recorded message replacements, plans, subagents and background shell work ([tests](../../apps/agent/tests/gemini_conversation.rs)) | The default silent background completion does not record an end; these fixtures do not prove a live provider session. |
| Grok Build | Bound conversation | Streamed chunks, tool updates, plans and rewinds ([tests](../../apps/agent/tests/grok_conversation.rs)) | Unsupported or ambiguous histories fail; the separate records view is a physical stream, not the active branch. |
| GitHub Copilot CLI | Session-selected partial records | Persisted user/assistant text, thinking and executed tools ([tests](../../apps/agent/tests/additional_adapters.rs)) | Hidden sources, ephemeral deltas and subagents are omitted. |
| Kimi CLI | Session-selected partial records | Context text, plaintext thinking and function tools ([tests](../../apps/agent/tests/additional_adapters.rs)) | This is legacy Kimi CLI, not Kimi Code; newer journals are tracked in #3562. |
| Droid | Session-selected partial records | Visible persisted messages and tools ([tests](../../apps/agent/tests/droid_transcript.rs)) | Hidden messages stay hidden; active branches are not reconstructed. |
| Qwen Code | Session-selected partial records | Prompts, replies, reasoning and tool calls ([tests](../../apps/agent/tests/owned_session_transcripts.rs)) | Bookkeeping system records, sidechains and injected user turns are omitted; unmapped records are labelled; rewound turns stay. |

Other transcript readers are available through the picker or explicit path; their presence does not establish a binding to a reported live Agent view session. Their known surfaces also need a vendor-by-vendor TUI audit.

| Reader | Fixture evidence | Known boundary |
| --- | --- | --- |
| Pi / OMP | [records](../../apps/agent/tests/transcript.rs) | Version-3 message/tool records; custom extensions and branch reconstruction remain terminal workflows. |
| Hermes | [database](../../apps/agent/tests/database_transcript.rs) | Selected active, uncompacted rows; compression ancestry is not reconstructed. |
| Qoder IDE | [records](../../apps/agent/tests/additional_adapters.rs) | IDE transcript format only; CLI compatibility is not established. |
| jcode | [snapshot and journal](../../apps/agent/tests/additional_adapters.rs) | Bounded reconstruction; system and display-only background messages are omitted. |
| Cursor IDE | [export](../../apps/agent/tests/cursor_transcript.rs) | The exporter omits tool results and other fields; this is not Cursor CLI storage. |
| OmO Native / Senpi | [records](../../apps/agent/tests/omo_transcript.rs) | Pi-family append records include branches; custom extensions are omitted. |
| Devin ATIF | [export](../../apps/agent/tests/atif_transcript.rs) | Explicit export, not live native session storage. |
| Amp | [export](../../apps/agent/tests/amp_json_transcript.rs) | Explicit JSON export; no automatic native-cache discovery. |
| Antigravity | [step records](../../apps/agent/tests/antigravity_transcript.rs) | Explicit records, not a live conversation; ACP interaction is tracked in #3207. |
| Cline | [Session files](../../apps/agent/tests/cline_conversation.rs), read through the Agent view binding | Recorded from 3.0.77: prompts, replies, thinking, tool calls and results. Text Cline injects itself is hidden. Its [`/model` dialogs](../ux/agent-model-effort-picker.md#why-cline-stays-read-only) and input box screens are recorded; its other TUI surfaces remain unverified. |

## Unknown records and surfaces, per adapter

What each reader does today with what the agent records. A **label** is a muted **Not shown natively** line naming the record's type or role; unless the cell says so, the payload stays private. **Not mapped** means lazysh reads no such record: it does not mean the agent's screen lacks the feature. Every label is covered by [`unknown_records.rs`](../../apps/agent/tests/unknown_records.rs) or the adapter's own test.

| Adapter | A record it does not know | Plug-in and extension messages | Hooks and skills | MCP and background jobs | Notices and recaps |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Label with the record's text | Unknown record types labelled | What the screen draws for hooks, skills and loaded files is shown; the other `attachment` records are [bookkeeping](#hook-skill-and-sub-agent-bookkeeping) | MCP calls as tool cards; background-work panel; a failed or sign-in MCP server shown ([fixtures](../../apps/agent/tests/claude_events.rs)) | Recaps shown |
| Codex | Label; an unknown completed item too | Unknown items and events labelled | Unknown hook events labelled; skill listings hidden | MCP calls as tool cards; no MCP server state recorded; background terminals [#1285](https://github.com/mihazs/lazysh/issues/1285) | Unknown notice events labelled |
| OpenCode | Label for an unknown part or role | Unknown parts labelled; synthetic parts hidden | Unknown parts labelled | Tool cards; running tasks in the work list | Compaction shown |
| Gemini CLI | Label with the text marked for display | Unknown message types labelled | Not mapped | Background shell work listed | `info`, `warning`, `error` shown |
| Grok Build | Label in the conversation; an unknown `_x.ai` update refuses the read; the records view omits it | Unknown updates labelled | Not mapped | Background tasks listed; a failed or sign-in MCP server shown in the conversation ([fixtures](../../apps/agent/tests/grok_conversation.rs)) | Not mapped |
| GitHub Copilot CLI | Label | Unknown types labelled | Background sub-agent results shown; `hook.*`, `skill.*`, `subagent.*` are [bookkeeping](#hook-skill-and-sub-agent-bookkeeping) | Tool cards | `session.info`, `session.warning`, `session.error` labelled |
| Pi, OMP, OmO, Senpi | Label | Messages marked `display` shown with their text; `!` commands, compaction and branch summaries shown; `custom` state hidden | Unknown types labelled | Not mapped | Unknown types labelled |
| Droid, Cursor IDE, Kimi CLI, Qoder IDE, Hermes, jcode | Label | Unknown types or roles labelled | Unknown types or roles labelled | Recorded tool calls only | Unknown types or roles labelled; Droid compaction shown |
| Amp export | Label for an unknown role; a `system` message refuses the export | Unknown roles labelled | Not mapped | Recorded tool calls only | `info` messages hidden |
| Kimi Code | A conversation loop event or part the reader does not know is labelled; the journal's other record types are its own bookkeeping | Not mapped | Not mapped | Recorded tool calls; a failed MCP server shown ([fixtures](../../apps/agent/tests/additional_adapters.rs)) | Not mapped |
| Antigravity | Every record is listed with its source, type and status | Listed as recorded | Listed as recorded | Listed as recorded | Listed as recorded |
| Devin ATIF export | The schema version is checked; an unknown step source refuses the export | Not in the schema | Not in the schema | Recorded tool calls | System steps hidden |
| Cline | Label for an unknown role; an unknown part is labelled | Not mapped | Not mapped | Recorded tool calls only | Not mapped |
| Qwen Code | Label for an unknown record type, `system` subtype or part | Unknown records labelled | Not mapped | Recorded tool calls only | `notification` and `cron` notices with display text, `slash_command` (with the command and what it printed), `at_command`, `goal_state` and `rewind` labelled; compaction shown |

### MCP server state

Which agents save a failed or sign-in MCP server in the history lazysh reads ([#5392](https://github.com/mihazs/lazysh/issues/5392)). "Checked" means a real CLI ran against a local stand-in model with one healthy server, one that exits at start and one that answers 401, and its saved session was searched. "None" means the history lazysh reads (for Cline, Crush and OpenClaw, which have no reader, the saved session) holds no server state. It does not cover other versions or signed-in vendor accounts.

| Agent | Server state in the saved session | Basis |
| --- | --- | --- |
| Claude Code | Recorded (`deferred_tools_delta`: `failedMcpServers`, `needsAuthMcpServers`, `pendingMcpServers`) and shown | Checked: 2.1.354, `-p`, tool search on. With tool search off the lists are not recorded |
| Codex | None; the screen shows it and the rollout does not (`world_state` lists only connected servers) | Checked: 0.180.0, `exec` and the TUI |
| GitHub Copilot CLI | None; the screen and the log show it, `events.jsonl` does not | Checked: 1.0.129, `-p` and the TUI |
| Gemini CLI | None; the screen shows it, the chat file does not | Checked: 0.74.1, `-p` and the TUI |
| Qwen Code | None; the screen shows it, the chat file does not | Checked: 0.33.1, `-p` and the TUI |
| OpenCode | None; the session tables do not name the failing servers | Checked: 2.6.7, `run` |
| Grok Build | Recorded (`events.jsonl`: `mcp_server_failed`, `error_type` `auth_required` for sign-in) and shown | Checked: 1.0.122, `-p` and the TUI, with a custom model and API key |
| Kimi Code | Recorded (`wire.jsonl`: `mcp.server_failed`) and shown in its records; a first start that only needs sign-in records none | Checked: 2.11.1, `-p` |
| Kimi CLI | None in `context.jsonl`; its UI log `wire.jsonl`, which lazysh does not read, holds the status. The CLI is retired: 1.52.0 only points to Kimi Code | Checked: 1.50.0, `--print` |
| Pi | None; a warning on screen. The saved `mcp_servers` prompt section names servers without a state | Checked: 1.12.0, `-p` and RPC mode |
| Oh My Pi | None; screen and log only | Checked: 19.8.16, `-p` |
| Senpi | None; `logs/mcp/` only | Checked: 2026.12.29-3, RPC mode |
| OmO | None; `logs/mcp/` only | Checked: 5.1.164, RPC mode |
| Crush | None; log only | Checked: 1.2.1, `run` |
| Droid | None; log only | Checked: 1.42.0, `exec` with a custom model (the TUI needs a Factory account) |
| Hermes | None; logs only | Checked: 0.19.0, `chat -q` |
| jcode | None; log only | Checked: 1.12.0, `run` |
| OpenClaw | None; screen and log only | Checked: 2026.12.23, `agent --local` |
| Cline | None; `logs/cline.log` only | Checked: 3.0.77, headless and the TUI, with an OpenAI-compatible provider and a placeholder key |
| Cursor IDE, Qoder IDE, Amp, Antigravity, Devin | Unknown; no reader maps one | Not checked: each needs a vendor account or its IDE |

A content part of an unknown type inside a known message shows as the same label inside that message, without its payload, in Claude Code, Codex, the Pi family, Droid, Cursor IDE, Amp, jcode, Kimi CLI, Hermes, Qoder IDE, Cline and Qwen Code ([`unknown_records.rs`](../../apps/agent/tests/unknown_records.rs)). Signatures, encrypted or redacted reasoning and `tool_reference` stay hidden. Kimi Code, Gemini CLI, Grok Build and Devin ATIF read their parts with their own code and are not covered. Status lines around the prompt are covered in [the parity page](agent-view-parity.md#status-area-under-the-prompt-per-agent); a plug-in's own status line or panel that the agent never records cannot appear in the Agent view.

## Hook, skill and sub-agent bookkeeping

Recorded from the real CLIs and not drawn by their default screen, so the Agent view hides them ([the recording and the mapped records](agent-activity-records/README.md)):

- Claude Code `attachment`: `hook_success`, `hook_additional_context`, `hook_cancelled` other than a timed-out `UserPromptSubmit` hook, `async_hook_response` (detail view only), the first `skill_listing`, `command_permissions`, `agent_listing_delta`, `deferred_tools_delta` that lists no failed or sign-in MCP server, `environment`, `model`, `date`, `session_context`, `remote_session_change`, `prompt_snapshot`.
- GitHub Copilot CLI: `hook.*`, `skill.*`, `subagent.*`, and `system.notification` other than a background agent's.

## Remaining inventory work

- [ ] Compare each supported vendor's current documented TUI elements and installed versions with the recorded formats above; link every mapped element to its fixture and UI test. A missing row here means **unknown**, not that the vendor lacks the feature.
- [ ] Check the fallback and the hidden bookkeeping lists against sessions recorded from each real, signed-in agent. The fixtures above are synthetic, shaped after documented or published formats.
- [ ] Qualify physical devices and installed-provider behavior separately from synthetic fixture and browser evidence, and verify published releases for completed slices.
