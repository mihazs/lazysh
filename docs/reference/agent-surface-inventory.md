# Agent history surface inventory

This is a source inventory for [#2089](https://github.com/mihazs/lazysh/issues/2089) and [#2090](https://github.com/mihazs/lazysh/issues/2090), checked against main `58ae6d60`. It is not a complete inventory of what each vendor's TUI can display. A named test establishes only the recorded shape it exercises; it does not establish live-provider behavior, all versions, or an input/approval target. See [companion formats](../companion.md#read-transcript-records) for version, paging and privacy limits.

The Agent view's reported-session binding and the manual transcript picker are different paths. The table identifies the path implemented by [`agentConversationSource.ts`](../../apps/client/src/agentConversationSource.ts), not a guarantee that a session has reported or that discovery succeeds. **Partial records** are read-only record streams, not reconstructed conversations. An explicit file reader is not automatically bound to the active Agent view.

| Reported agent | Agent view history on this main | Examples established by source and fixture tests | Known limits and follow-up |
| --- | --- | --- | --- |
| Claude Code | Bound conversation | Main branch, tool calls and results, plan/question and work projections ([tests](../../apps/agent/tests/conversation.rs)) | Sidechains and unsupported provider fields are not a generic TUI fallback; workflow coverage is separately tracked in #2095 and #2096. |
| Codex | Bound conversation | Rollbacks, file changes, subagents and recorded goal events ([tests](../../apps/agent/tests/conversation.rs)) | Public reasoning summaries are distinct from hidden reasoning; exact live mode and further file coverage remain #2086 and #2088. |
| OpenCode | Session-selected conversation | Text, thinking, tools and selected-session projection ([tests](../../apps/agent/tests/opencode_conversation.rs)) | Synthetic parts and unknown content are excluded; subtask descriptions are pending in #3560. |
| Gemini CLI | Bound conversation | Recorded message replacements, plans, subagents and background shell work ([tests](../../apps/agent/tests/gemini_conversation.rs)) | The default silent background completion does not record an end; these fixtures do not prove a live provider session. |
| Grok Build | Bound conversation | Streamed chunks, tool updates, plans and rewinds ([tests](../../apps/agent/tests/grok_conversation.rs)) | Unsupported or ambiguous histories fail; the separate records view is a physical stream, not the active branch. |
| GitHub Copilot CLI | Session-selected partial records | Persisted user/assistant text, thinking and executed tools ([tests](../../apps/agent/tests/additional_adapters.rs)) | Hidden sources, ephemeral deltas and subagents are omitted. |
| Kimi CLI | Session-selected partial records | Context text, plaintext thinking and function tools ([tests](../../apps/agent/tests/additional_adapters.rs)) | This is legacy Kimi CLI, not Kimi Code; newer journals are tracked in #3562. |
| Droid | Session-selected partial records | Visible persisted messages and tools ([tests](../../apps/agent/tests/droid_transcript.rs)) | Hidden messages and unverified metadata are omitted; active branches are not reconstructed. |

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
| Cline | No transcript reader in the current [reader list](../../apps/client/src/transcriptSources.ts) | Account-usage support does not establish Agent-view history. Its TUI surfaces remain unverified. |

## Remaining inventory and fallback work

- [ ] Compare each supported vendor's current documented TUI elements and installed versions with the recorded formats above; link every mapped element to its fixture and UI test. A missing row here means **unknown**, not that the vendor lacks the feature.
- [ ] Record plug-in status, slash-command output, hooks, skills, MCP state, background jobs, notices and recaps per agent. Map each verified gap and track it in #2089.
- [ ] Design and implement the requested visible unknown-record fallback. Current adapters deliberately omit unknown or hidden data, including synthetic OpenCode parts ([test](../../apps/agent/tests/opencode_conversation.rs)) and hidden Droid messages ([test](../../apps/agent/tests/droid_transcript.rs)). A fallback must distinguish user-visible content from system context and secrets and preserve the existing bounds; an arbitrary JSON dump would expose data the current readers intentionally exclude. The desired visibility and safe classification are not yet established for unknown provider shapes.
- [ ] Qualify physical devices and installed-provider behavior separately from synthetic fixture and browser evidence, and verify published releases for completed slices.
