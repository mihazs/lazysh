# Confirmed terminal input

The native `tmux_chat` command adds an explicit terminal destination to a supported
recorded Chat view. It does not establish that the recorded file and a running agent
process are the same session. It never launches an agent or uses a provider API.
Without a verified display-owned tmux binding, ordinary terminal input and Stage
remain the fallback. Plain shells remain outside confirmed input. Zellij input is sent only from the Agent view, to the pane the agent's own hook report names ([Zellij input](agent-view.md#zellij-input)). Guarded Herdr input is described below.

The destination comes from the retained control channel on the authenticated
terminal's immutable tmux server. It matches the original displayed client by
both PID and TTY, then its current session, window and pane. The user must confirm
that destination. A filename, pane ID or current-command label is not agent
identity. Read-only and independent `active-pane` clients are unsupported; tmux
3.4 formats can otherwise describe the window's active pane instead of the
independent client's pane.

## Native contract

`snapshot` returns the control generation and exact session/window/pane IDs,
alongside navigation's bounded human-readable session/window labels and a pane
index for confirmation. Labels and the connected host name help users choose;
they never replace internal identity checks. PID, TTY and lease internals do not
belong in the product confirmation.
`bind` requires that destination plus a bounded reader source context (literal
agent/path, Records/conversation view and image option). It replaces any prior receipt
with an ephemeral receipt owned by the original access lease. Nothing is saved
to configuration, restored, or automatically rebound.

The closed reader IDs are `claude`, `codex`, `pi`, `omp`, `hermes`, `opencode`,
`copilot`, `qoder-ide`, `kimi`, `jcode`, `droid`, `cursor`, `omo`, `devin-atif`,
`amp-json`, `grok-acp`, `antigravity-jsonl`, `qwen-code`, `crush` and `openclaw`. This includes explicitly selected
record/export formats; it does not make them verified live-process integrations.
Gemini's hook-only tier and unknown IDs retain the TUI fallback.

Records are supported for every reader. Conversation is supported for Claude, Grok, OpenCode and the qualified recorded Codex formats; recorded images retain the existing Claude Records/conversation and
Grok/Codex Records limits. Other option combinations fail closed. Hermes,
OpenCode, Crush and OpenClaw additionally require their exact database `transcriptSessionId`, bounded
to 256 UTF-8 bytes without control characters. Other readers must omit that field;
explicit null is rejected. The original Claude four-field IPC remains readable.
The literal selector is never trimmed, guessed or replaced on retry. Editing the
selector, including A→B→A in the same database, retires the old confirmation and
late result; choose and confirm again. Continuation reads retain matching
authority, while explicitly opening a source always requires new confirmation.

`input` supplies that same receipt/source and the exact next operation number.
One native input may be pending per binding. Duplicate or regressing operations,
changed source/target, dead panes, copy modes and synchronized panes cannot submit
keys. Navigation retires the receipt. Known local/negative-marker rejections
preserve navigation; interrupted writes, timeout, EOF and malformed framing retire
the retained actor instead of reconnecting to a possibly different server.

Send accepts nonempty text of at most 4,096 UTF-8 bytes, including LF and TAB.
CR, other C0 controls, DEL/C1, Unicode line/paragraph separators and malformed
Unicode are rejected. Accepted bytes are preserved without newline normalization.
Ordinary single-line text retains literal hexadecimal byte arguments followed
by one carriage-return Enter byte. Request stop still sends fixed Escape. `cycle_mode` (tmux, Claude Code sources only) sends one fixed Shift+Tab (`ESC [ Z`) and the reply carries `mode`, read from the last six lines of the pane after the terminal repainted (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`, or `unconfirmed` when the status line is not the one the `claude-2.1` profile knows or two modes show at once). A guarded Herdr pane refuses the kind.

Long prompt (`send_long`, tmux only, used by the Agent view composer): nonempty text of
4,097 to 65,536 UTF-8 bytes under the same character rules, never split into several
messages. The bytes go to a private tmux paste buffer as ASCII octal escapes over
several bounded commands (4 KiB of payload each, one marked reply per command, every
one guarded by the same original-context condition as `send`). Only when every chunk
was stored does one last guarded command paste the buffer (`paste-buffer -p -r -d`,
bracketed only when the program enabled it, line feeds kept) and press Enter once. A
step that finds the destination changed deletes the buffer and sends nothing; a
partial or lost reply retires the receipt like `send`, so a failed long prompt is never
resent. A prompt of at most 4,096 bytes is still `send`, a longer one is refused by
`send` itself, and a guarded Herdr pane has no paste buffer and refuses the kind.
Unsupported and oversized drafts retain Stage.

For a larger native Agent view prompt to Claude Code or Codex on tmux, `stage_prompt`
carries one nonempty bounded UTF-8 chunk (up to 4 KiB) and marks the first chunk with
`start`; the last chunk seals the stage and returns its SHA-256 before any commit. Each operation must advance the same receipt/source; other input refuses
while staging. No bytes reach the editor before `commit_prompt`. Commit checks
the visible normal empty editor and its exact caret at logical End, then issues one
bracketed paste and one Enter. `cancel_prompt`, release, rebind, known destination
changes and synchronized pre-dispatch abandonment delete the owned buffer.
A lost stream after an uncertain write is never reused to guess cleanup or retry;
its private buffer may remain, as with an interrupted ordinary long paste.
The final reply carries the SHA-256 of the staged UTF-8 chunks. The native composer
keeps the full draft until the current verified conversation adds that exact digest
after its original frontier, or the current queue adds it; host Enter alone is not
agent acceptance. It never automatically replays a possible submission. There is no fixed aggregate app ceiling for this staged path; the
terminal runtime, available storage and agent context window still apply.

After an acknowledged oversized Codex prompt is refused by the agent, the
composer offers **Discard current agent input** separately from Send. The native
draft is retained, and the second confirmation explicitly authorizes discarding
whatever currently occupies the same editor; equal-sized opaque paste tokens do
not identify their hidden text. On tmux and supported managed Linux Herdr
conversations, the guard compares the full fresh viewport and caret with that
confirmation, verifies the styled refusal and idle editor, then moves to End.
It issues one Ctrl+U after reading back the same styled screen and exact End
caret. The managed Herdr guard ties recovery to the staged Send on the same
receipt. It may poll while waiting for terminal output. Only a positive readback
of the faint empty editor removes the accepted transfer receipt. The native
draft and attachments stay in the composer, where the user can edit them before
the next explicit Send. A changed screen, target, stale receipt or uncertain result
keeps the draft held.

A fresh managed Codex pane that has not reported a conversation has one first
Send. When the host supports recovery, its binding stays spent after that commit:
it takes no second stage and no dialog key, only this confirmed discard of the
commit's own rejected editor, and is released once the editor is verified empty.
Clearing never renews the first Send. A reload or reconnect keeps the draft held
without the control; an older host releases the binding on the commit.

Gemini CLI reads a CR that arrives within 30 ms of typed or pasted text as a new
line, so for a Gemini conversation the text is pasted first and the CR follows
60 ms later as its own command under the same guard. A guard that no longer holds
by then leaves the text in the box, sends no CR and retires the actor as
uncertain.

Text containing LF or TAB instead uses native tmux `paste-buffer -p -r -d`,
followed by one fixed CR outside any paste brackets. `-r` preserves LF; this
differs intentionally from ordinary xterm paste's LF/CRLF-to-CR normalization.
`-p` brackets only when the terminal program enables bracketed paste. Otherwise
LF/TAB are ordinary terminal input and may cause intermediate actions. tmux 3.4
exposes no public format guard for that mode. This is not a guaranteed atomic
agent message or provider identity proof. The existing explicit destination
confirmation and visible explanation apply; Stage remains the default.

The Agent view answers a Claude Code `AskUserQuestion` dialog through the same receipt with two more bounded inputs: `select` (`option`, `of`; 1 to 9, option within `of`) sends the option's digit alone, and `submit` (`of`) sends Down for each of the `of` options plus the "Type something" row, then Enter, which is how Claude Code 2.1.318 confirms a multi-select list (checked live; a digit selects at once, no Enter). The review page's "Submit answers" is `select` 1, and a typed answer is `select` of the free-text row then an ordinary `send`. There is no other key path. A managed guarded Herdr takes both through the guard ([Guarded Herdr Chat controls](#guarded-herdr-chat-controls)). On a stock Herdr the Agent view sends a dialog answer (`select`, `submit` and `pick`) through Herdr's own agent input: after the same check as a stock send (the live tree still names this pane, terminal and Claude session), `herdr --session NAME agent send-keys PANE KEY...` with only the named keys a person presses, a digit, `up`, `down` and `enter`, built from the same bounded kinds as tmux; the check and the keys are two host calls, so a pane replaced between them is the one window left open, as for a stock send. The host command `herdr_agent_screen` reads the agent pane's visible screen the same way (`herdr agent read PANE --source visible --format ansi`: the escape sequences are taken out and only which text is faint is kept, for a suggested prompt), bounded to 200 rows of 400 characters with control characters blanked, so the Agent view can lift the dialog that is open and read the highlight back between keys; it grants nothing. A typed free-text answer (`type`, one line of 1 to 1,000 bytes without control characters) is its own kind there: the Agent view picks the free-text row with `select`, then the host writes the line and a carriage return as one literal write (`herdr pane send-text PANE 'LINE\r'`) after the same check, because Herdr's `agent prompt` refuses an agent that waits for an answer; tmux, and a guarded host without a followed-agent target, take the same answer as an ordinary `send`. A third bounded input, `pick` (`rows`, `enter`, `seen`), answers a list dialog the way a person does: `rows` Up or Down arrows (at most 30, negative is up) and, with `enter`, one Enter; it must send at least one key. The Agent view sends the move first, reads the dialog back from the terminal screen, and sends the Enter as a second `pick` only when the chosen option is highlighted ([List dialogs](agent-view.md#list-dialogs)). A `dismiss` input carries `seen` and sends Escape only after the same fresh capture check; the composer's general Stop remains a separate `request_stop`. The capture check is tmux's and the Herdr guard's (the guard reads the runtime's visible rows at the moment of the write); Herdr's own agent input and Zellij take `pick` and `dismiss` (as Escape) after their own destination check and do not compare `seen` with the pane.

A pane whose agent has no transcript yet (a first-run dialog) binds with the dialog-only source `{"agent":"claude"|"codex","path":"","view":"dialog","inlineImages":false}`. Any other agent, a path, inline images or a selector is invalid. The host accepts only `pick` and `dismiss` for it (every other kind is invalid) and, before the capture check below, reads `#{pane_current_command}` of the bound pane: it must be `claude` or `codex` as the source names, else `tmux_chat_screen` and nothing is sent.

A pane that tmux itself started as `claude` or `codex`, whose agent has reported nothing yet, binds with the fresh source `{"agent":"claude"|"codex","path":"","view":"fresh","inlineImages":false,"panePid":<pid>}`. The `snapshot` reply names that pid as `freshPid` only while `#{pane_dead}` is `0`, `#{pane_current_command}` equals the program and `#{pane_start_command}` starts with that program as a bare command (a path is allowed, a shell, a wrapper or a quoted shell line is not). An agent typed at a shell prompt is the one other case: `#{pane_current_command}` equals the program and the foreground process group of the pane's terminal (`tpgid`, from `/proc/<pane_pid>/stat` on Linux and from `ps` on a host without `/proc`, such as macOS) is not the pane's own process, so `freshPid` is that group's id. A control client gets no output from a tmux job, so a `run-shell` job leaves the two ids in a uniquely named pane option that is read and removed at once; a host with neither `/proc` nor a `ps` that answers gives no identity, and a wrapper that shares its shell's process group gives no identity. Such a binding keeps the shell's `#{pane_pid}` in every format guard, and each write to the pane (`C-e`, paste, the typed line and CR) first runs `if-shell` on the tmux host to check that the same group still owns the terminal, so an agent restarted in that shell receives nothing. The check and the write are one tmux command, not one atomic step. Bind refuses with `tmux_chat_stale` when the pane's pid, program or start command differ from the source, on rmux, and on a source without a pid (or a pid on any other view). The only inputs are `stage_prompt`, `commit_prompt` and `cancel_prompt`: every guard of a staged write (paste, `C-e`, commit) also carries `#{pane_pid}` and the program, so a respawned or replaced process receives nothing, and `commit_prompt` still needs the exact empty-editor screen of its agent. The first delivered commit retires the binding; a second prompt needs a new bind, which proves the pid again. Like every staged prompt it needs `bracket_paste_flag`, so tmux 3.4 refuses before staging with `tmux_chat_stream_unavailable`, with one exception: on exactly tmux 3.4 a fresh pane may take one printable ASCII line of at most 128 bytes (no leading or trailing blank, no `[Pasted ` or `[Image ` text) staged as a single chunk. After the same empty-editor proof the host types that line with an unbracketed `paste-buffer -r -d` under the guard (pane pid and program included), then reads the editor back: the complete line, shown once and not wrapped, with the caret at its logical end. Only then it sends one CR. A line that could wrap is refused before any write (`tmux_chat_screen`); a readback that does not match leaves the typed line alone, sends no CR and fails with `tmux_chat_uncertain`, and the binding is spent either way, so nothing is retried. Any other draft keeps the refusal, which on such a pane is `tmux_chat_stream_unavailable_one_line` so the view can say what the pane takes. This proof names a process, not a conversation: a hook-reported Claude startup (see [Agent view](agent-view.md)) is preferred where it exists, and the fresh source covers the panes where it does not.

`seen` is required: the rows of the dialog the card was read from, from its text down to its footer, as the screen drew them (at most 100 rows of 2000 bytes and 64 KiB in all, no control characters, the first and last row with text and at least three rows with text, so a block that could be any dialog is refused as invalid). After the destination checks and before any key, the actor captures the pane (`capture-pane -p`, the visible screen) and compares its rows with `seen` row by row without trailing blanks. The keys go out only when `seen` appears in the capture as one run of rows **exactly once**. A dialog that was answered at the terminal first, another prompt in the same pane (including a pane whose process was replaced), a prompt drawn twice and a dialog that is gone each fail with `tmux_chat_screen`: nothing was sent, the receipt and the operation number stay as they were and the retained connection stays usable, unlike every other refusal that retires the binding. The capture and the keys are two commands on the control channel, so the window between them is one round trip, not zero: the keys still carry the same atomic pane, window, session and client guard as every other input, but a dialog changed inside that window cannot be recalled (a row of the capture that starts a protocol line makes the capture itself fail and retires the binding). Before every key the client re-reads the hook report of the pane and sends nothing unless the same session still needs attention; the dialog is recorded as answered only when the transcript shows its tool result.

Every payload byte is encoded as fixed octal inside a quoted argument in one
generated ASCII control line, capped at 32 KiB before dispatch. The original
context guard precedes creation of a UUID named buffer, then runs again before
paste and before CR because buffer hooks can change context. A context change
after paste withholds CR and retires the actor as uncertain; it cannot recall
text already delivered. Before-paste context rejection deletes only the owned
buffer and delivers no text.

Named paste buffers are server-global, visible to other clients/hooks, and are
not private storage. No clipboard flag, files, buffer-content query or payload
logging is used. Normal paste deletes its buffer; bounded exact-name cleanup is
limited to a demonstrably synchronized original stream. A command error may skip
deletion, and cancellation/EOF/crash may leave a buffer. The actor still retires
on `%error` or uncertain framing instead of resynchronizing for cleanup. Buffer
freeing does not promise zeroization. The UI warns when delivery or cleanup is
unknown, retains the draft and never retries automatically. No stale warning is
published after source/access revocation; the static explanation also describes
possible residue after interruption.

An explicit input intent is frozen when native queue admission accepts it. A
later view/source close or queued `release` retires future authority but does not
withdraw that already-admitted operation. A cancelled admitted waiter that has
not started is discarded and its receipt retired. The actor checks the original
lease and target before dispatch; observed cancellation or loss of ownership
retires work rather than capturing a new proof. Once the SSH write begins,
delivery may be partial or complete and cannot be recalled. No failed or uncertain
operation is retried automatically. Frontend callers must retain the draft and
suppress stale result/error publication using their original source and lease.

The final tmux format guard independently derives the bound session's current
window/pane using a session loop. Its nested client loop matches the original
PID/TTY and that actual client's session. Client loops alone inherit the control
command's context and are insufficient. Labels stay dynamic format values, never
raw syntax. Command acknowledgement means tmux completed the input command; it
does not prove process receipt, provider acceptance, or that an agent stopped. A process can exit or change
after confirmation; this terminal contract cannot guarantee atomic consumption by
a particular process.

## OpenCode recorded conversations

Select an exact session from the host's `opencode.db`, then choose Conversation.
Records remains the default. Conversation reads the current selected projection
from OpenCode 1.19.5 or 2.2.5 schemas; it does not establish a live agent identity.
When migrated tables coexist, a selected V2 session takes precedence over its
legacy copy. Child sessions use their own projected history, without replaying
parent messages.

V2 assistant parts replace older inline content. Queued user messages and the
staged revert tail are hidden as in the host UI. V1 staged reverts hide the target
and tail; a committed partial revert displays its retained prefix. Refresh replaces
the projection so rewinds and tool updates do not append obsolete messages.

The companion opens the selected database read-only and keeps one bounded SQLite
snapshot. Reads stop at 10,000 messages or parts, 16 MiB of serialized source data,
and the existing query budget. Output retains at most 100 messages within the
512 KiB page limit and marks a trimmed page. Unsupported schemas and malformed
records report an error; they do not fall back to another session. Attachments
remain inert host-terminal labels. Provider state, response headers, blob data
and media URLs are not exported or fetched. Recorded token counters are retained
when present; no quota is inferred.

Owned Linux qualification also read actual databases written by the official
1.19.5 and 2.2.5 executables against a local synthetic provider. This does not
establish commercial-provider, native WebView or physical-device acceptance.
Confirmed input keeps the original explicit terminal destination and exact
database-session selector checks.

## Native acceptance

With local OpenSSH `sshd`, tmux 3.4+ and the project's native build prerequisites:

```sh
cargo test --locked -p lazysh --lib tmux_jump::chat::tests::
cargo test --locked -p lazysh --lib \
  ssh::tmux_jump_fixture::real_tmux_chat_original_display_namespace_bytes_and_retirement \
  -- --ignored --exact
cargo test --locked -p lazysh --lib \
  ssh::tmux_jump_fixture::multiline::real_tmux_multiline_modes_hooks_errors_and_lost_ack \
  -- --ignored --exact
cargo test --locked -p lazysh --lib \
  ssh::tmux_jump_fixture::pick_screen::real_tmux_pick_is_delivered_only_to_the_dialog_it_was_read_from \
  -- --ignored --exact
cargo test --locked -p lazysh --lib \
  ssh::tmux_jump_fixture::pane_identity::real_tmux_pane_switch_changes_the_destination_and_a_reused_pane_id_is_a_new_generation \
  -- --ignored --exact
```

The pane identity case selects another pane of the displayed window and reads the destination again: the pane changes while the display connection's generation, session and window stay, which is what `useTerminalPaneIdentity` clears and re-reads on a focus change. After a tmux server restart that reuses `%0`, a new display connection reads the same pane id under a different generation and the old session's destination is rejected, so a reused pane id cannot restore an earlier binding.

For Herdr, `useTerminalPaneIdentity` reads the display's `herdr_chat` observation without the Agent view: the pane, its tab and terminal, and the runtime generation the host observed. It clears while a read is pending, is none when the observation is unreadable or names another Herdr server, and keeps a pane id that Herdr reuses under a new runtime generation distinct. A `herdr_action` lazysh runs, or a `changed` frame of the [Herdr event stream](companion.md#herdr-event-stream) (a switch made inside Herdr), clears and re-reads it at once; without the stream (an older companion, or a Herdr that cannot stream) a change made inside Herdr appears on the next periodic read. RMUX is read through the tmux snapshot of its server. The identity is an observation; a write still needs a fresh guarded receipt.

For Zellij, `zellij_display_pane` reads the session's clients and the host's Zellij server processes in one host call. It names the focused terminal pane only while one client is attached, under the process id and start time of every `zellij --server`. Zellij 0.46 names a server's socket by a random id, so the arguments do not say which server holds the session: a recreated session, which numbers its panes from 0 again, always changes this generation, and another session starting or ending changes it too. It is none on a host without `ps` (Windows). Two sessions that swap names by renaming change no process. An action lazysh runs, or a `changed` frame of the [Zellij event stream](companion.md#zellij-event-stream) (a switch made inside Zellij, or a display attaching or detaching), clears and re-reads it at once; without the stream (an older companion, or Zellij before 0.46.0) a change made inside Zellij appears on the next periodic read. `zellij::tests::real_local_session_lists_zellij_sessions_and_switches_tabs` switches panes and recreates a real session.

The existing owned fixture uses temporary loopback SSH credentials and isolated
tmux namespaces. It exercises overlapping pane IDs, another displayed client,
literal UTF-8/Enter/Escape bytes, retained workload identity, duplicate operations,
source/lease/mode/synchronization/EOF retirement and controlled interleavings
after preflight and before dequeue. Each of the 17 closed reader contexts sends
literal text/Enter and Escape through that same retained client and workload;
changed database selectors are rejected. Its workload is synthetic `cat`, not
any of the 17 agent runtimes.
These checks are not automatically run merely because the ignored case exists.

The pick fixture runs the recorded Codex 0.167.0 approval prompt (`apps/client/src/test/agentDialogs/codex-approval.txt`) through a stand-in program in a real pane, with the control client as large as the window it was recorded in. It covers: a move and then an Enter, each delivered only because the capture matched (the program logs `DOWN 2`, `CHOSE 2`, and a pick of the closed dialog sends nothing); a matching guarded dismiss (Escape delivered); dismiss of a closed or duplicated prompt (nothing sent); the dialog drawn twice (nothing sent, the same receipt then delivers general Stop as operation 1); the pane respawned with another command in the same prompt (nothing sent) and then the pane killed (`tmux_chat_stale`); and the dialog answered through the terminal first (nothing sent). With the capture check disabled the first refusal fails. It is the stand-in program, not Codex, that reads the keys.
Actual provider, native WebView, GUI and physical-device acceptance are separate.

The multiline fixture additionally captures exact LF/TAB and Unicode bytes with
paste mode enabled, disabled and changed at dispatch; it covers the full 4 KiB
boundary, leading-option and parser metacharacters, both hook-driven context
changes, pane exit, buffer error, original-lease revocation and a lost waiter.
It checks unrelated-buffer preservation and no replay. These remain owned
synthetic SSH/tmux tests, not a guarantee that a particular program consumes the
input or that a disconnected server cleans up a buffer.

Historical evidence for the original single-line slice in #256, released with
0.4.0: on owned Linux fixtures, its SSH/tmux case and five existing
retained-navigation cases passed after shared framing/fixture extraction. That
original native library regression passed 274 cases with 17 ignored, including the
nine tmux module cases. Restoring the earlier
inherited-context guard made the held-preflight move case fail; omitting queued
cancellation cleanup made the abandoned-receipt case fail. Restored production
code passed again. A native classifier counterexample also reproduced mixed
success-marker output being misclassified as safe rejection; only an exact
single-row rejection marker now permits that classification. Unknown/mixed
completion rows are protocol uncertainty and retire the actor. The fixture and
shared command/completion helpers remove actual scanner-reported clones.

The first SSH fixture attempts incorrectly omitted normal session adoption and
failed when lock correctly retired their unadopted sessions. Adopting the owned
sessions through the existing public API repaired the fixture; no production
behavior or timeout changed for that failure. These results establish synthetic
terminal delivery and ownership, not actual Claude/provider, Windows/macOS,
mobile WebView or physical-device acceptance.

Separate #253 multiline implementation checkpoint on owned Linux: the native
library suite passed 277 cases with 18 ignored. The 12-scenario multiline SSH
oracle and original single-line SSH oracle were each executed separately and
passed. Frontend checks passed 1,010 tests across 93 files, TypeScript and Vite;
six desktop/phone browser cases used a synthetic native bridge. These results
do not establish actual provider, packaged native WebView or physical-device
behavior, and do not guarantee cleanup after transport loss.

Primary contracts: [tmux 3.4 manual](https://github.com/tmux/tmux/blob/3.4/tmux.1),
[format contexts](https://github.com/tmux/tmux/blob/3.4/format.c),
[literal key injection](https://github.com/tmux/tmux/blob/3.4/cmd-send-keys.c),
[native paste](https://github.com/tmux/tmux/blob/3.4/cmd-paste-buffer.c),
[argument parsing](https://github.com/tmux/tmux/blob/3.4/cmd-parse.y), and
reference client Chat documentation (source URL omitted). The reference client's published
behavior describes same-terminal prompts and an Escape stop request; it does not
provide an atomic foreground-process guarantee.

## Guarded Herdr Chat controls

An attached original guarded Herdr terminal can expose the same explicit Choose,
Confirm, Send and Request stop controls. Stage remains the default. Choosing checks
native availability and prepares the exact opened transcript source under the
original attached child SSH session and access lease. Stock or unsupported Herdr
keeps Stage and ordinary terminal use, and offers the named-pane choice below; the
UI does not upgrade, attach or reconnect automatically.

The confirmation displays public workspace, tab, pane and terminal identifiers
and viewport geometry. These labels do not establish agent or provider identity.
Confirmation reprepares and checks the same destination. Send preserves the same
4,096-byte UTF-8/LF/TAB boundary; Request stop queues Escape. Acknowledgements mean
queue admission, not execution, agent processing or that a process stopped. The
Herdr path does not use tmux server-global paste buffers. A managed guarded host also takes
`insert` (1 to 4,096 bytes, the same text rules as Send) as the same single queued write
without the final carriage return, so the text lands on the input line and is not
submitted. It passes the same live-runtime check as Send, so a pane replaced after the
binding receives nothing, and it is refused on stock Herdr, which has no such check.

A managed Linux Herdr host with the separate positive prompt_stream_capability can stage a normal Claude/Codex conversation prompt in 4 KiB UTF-8 chunks, under the same original source and receipt. Each chunk is only host staging: it writes nothing into the pane. The final sealed SHA-256 is checked by the native adapter against all acknowledged chunks. Commit requires the currently bound runtime and original foreground agent process, the exact empty editor's styled rows and cursor, and bracketed paste enabled. A bare Claude editor with no positive empty hint is ambiguous (trailing spaces can be hidden behind its caret); it stays read-only for large submission instead of guessing. The actor queues one paste and an Enter after the paste boundary. The draft and uncertain receipt remain native until the verified conversation confirms the exact digest; cancellation before commit discards only the staged buffer. Older or stock hosts retain the draft and do not acquire this capability. No Terminal switch is required.

A managed guarded host also takes the Agent view's dialog answers with the same receipt, queue and
live-runtime check as Send: `select` (`option`, `of`; the digit alone), `submit` (`of`; Down for each
option and the extra row, then Enter), `pick` (`rows`, `enter`, `seen`; Up or Down, then Enter) and
`dismiss` (`seen`; Escape), with the bounds of the tmux kinds above. The host writes the keys itself,
encoding the arrows and Enter for the cursor-key mode the pane has at that moment, and for `pick` and
`dismiss` it compares the pane's visible rows with `seen` first: the block must appear exactly once
(rows compared without trailing blanks), otherwise nothing is written and the reply is `guard_stale`.
`cycle_mode`, `clear_input`, `type` and `send_long` have no guarded Herdr form. A source with no
transcript (the dialog view) can only answer the exact fresh folder-trust dialog; prompt staging
requires a conversation source. A typed free-text answer still goes through Herdr's own `pane send-text`.

An unconfirmed preparation candidate is already native-owned authority. Cancel,
Clear, source/selector/view/image changes, transcript refresh, session/backend
changes, access invalidation and unmount retire the matching local candidate or
receipt with the original session and lease. Late replies are discarded and their
known UUIDs are released best-effort. Revocation can prevent cleanup; no fresh
authority is acquired to retry it. Submitted native work can outlive the view.
Missing or malformed acknowledgements retain the draft, retire the confirmation
and require inspection of the terminal; nothing is automatically resent.

Frontend tests use synthetic native replies. They establish UI routing and lifecycle
behavior, separately from the native adapter's owned SSH/guarded-server acceptance.
They do not prove provider identity, physical-device behavior or atomic agent-message
processing.

## Stock Herdr named pane input

Guarded input needs the optional private guard. On an unchanged stock Herdr, Choosing
reports that guarded input is unavailable and, beside that notice, offers **Choose a
named Herdr pane instead**. Nothing is sent, focused, resized or attached before the
user takes each step, and Stage stays the default throughout (#655, #1768).

1. **Choose.** The panes of the attached Herdr server are listed from its tree (a plain
   shell or an agent, with its workspace, tab and directory) as one radio group. The
   list is read-only navigation data; a reported agent may appear in it but cannot
   select a pane or grant input.
2. **Review.** Reviewing a pane asks the host companion (`herdr-pane-input`, see
   [Pane input on a stock Herdr](multiplexers.md#pane-input-on-a-stock-herdr-pinned-to-one-server-process))
   for the pane's **current occupant**: terminal id, agent, working directory, label and
   title. A terminal that differs from the one the list showed retires the review. The
   confirmation says that the destination is that occupant and that stock Herdr cannot
   promise it is the original process, because its public API has no terminal-id or
   revision compare-and-swap: a program that replaces the occupant between the check and
   the write receives the input.
3. **Confirm.** Confirming reads the pane again; another terminal there retires the
   confirmation. Only this confirmation grants authority.
4. **Send and Escape.** **Send to pane** queues the draft's text plus Enter (the same
   4,096-byte UTF-8, line feed and tab boundary as guarded input) and **Send Escape to
   pane** queues Escape. They reuse the draft retention, monotonic operation numbers and
   no-replay handling of guarded input; an acknowledgement means queue admission, not
   that an agent processed it.

A refusal (Herdr said no before anything was written) keeps the confirmation and the
operation number. A changed occupant or missing pane, a replaced or restarted Herdr
server (a retired epoch), a lost acknowledgement, a stale source or access lease, and a
host without the updated companion, Linux 6.5 or newer (one unsupported state) retire
the confirmation with a plain message, keep the draft, and are never retried or resent.
Cancel, Clear, a changed transcript source, the end of the access lease or session
and unmount release the confirmation. The strings exist in English, Brazilian
Portuguese and Spanish; the pane list is a native radio group, each step moves focus to
its heading, and status and problems are announced as live regions.

Browser (desktop and phone widths, three languages) and component tests drive this
screen against synthetic native replies; the native bridge is covered by its own
unit and owned OpenSSH plus stock Herdr tests. The owned API 36 x86_64 Android
instrumentation case `ownedStockHerdrChatThroughRealUi` passed on 2026-12-10 with stock
Herdr 0.9.5: it opens the transcript, explicitly reviews and confirms the named pane,
checks the exact prompt and Escape at its receiver, leaves the other two receivers empty,
and detaches the owned display before ending the parent session. None of this
establishes an original-process identity that stock Herdr cannot offer.

Hosted evidence comes from [main run 51203337290](https://github.com/mihazs/lazysh/actions/runs/51203337290)
(`fa49c0f99`, stock Herdr 0.9.5). Both packaged cases send under a foreign display
focus, replace the server behind the confirmed pane ID, and require a retired
confirmation, a kept draft and no new bytes at either server:

- Linux desktop: the `native-linux`
  [job](https://github.com/mihazs/lazysh/actions/runs/51203337290/job/158173805340) passed.
- Android: `ownedStockHerdrChatThroughRealUi` passed inside the
  [`native-android-herdr-navigation` job](https://github.com/mihazs/lazysh/actions/runs/51203337290/job/158173805331).
  The job itself failed in its separate two-display navigation case
  ([#5199](https://github.com/mihazs/lazysh/issues/5199)), so the xterm.js zero-input
  navigation owner is not passing there. The guarded input owners
  ([job](https://github.com/mihazs/lazysh/actions/runs/51203337290/job/158173805474)) and
  the native-engine navigation owner
  ([job](https://github.com/mihazs/lazysh/actions/runs/51203337290/job/158173805453)) passed.

Not covered: macOS and Windows hosts (the companion command needs Linux 6.5 or newer),
the macOS, Windows and iOS apps, and physical Android devices.

## Plain session PTY proof

In a terminal without a multiplexer, over SSH or as a local session on a Linux host, the Agent view's composer sends Claude
Code and Codex prompts to the agent's own terminal ([#1422](https://github.com/mihazs/lazysh/issues/1422)). That covers a
terminal **New agent** launched, whose report names it by `LAZYSH_TERMINAL`, and an agent typed by hand into a shell. A
typed agent's report names no pane, so the Agent view asks the host to prove each such report's `paneTty` and binds the one
that is the foreground of this session's terminal (of one process's reports, the newest, as after `/clear`). The companion
records `paneTty` for a typed agent only while its terminal is out of line editing, so a one-shot `claude -p` or
`codex exec`, whose terminal would keep the input for the shell, records none. So does a hook that runs before the agent's UI
takes the terminal: Claude Code 2.1.354 binds from its first prompt typed in the terminal, not from its session start.
A plain Mosh or ET shell offers no Send (below). A dialog on the screen or a report that waits for an answer holds Send;
these terminals take prompts only, with no dialog answers or Stop. An agent started through a wrapper that leads its process
group (a script, or a launcher that spawns the agent as a child) is not proven and gets no Send.

A plain SSH shell and a local session have no multiplexer pane, so the session's own PTY is the only place input can go, and
it reaches the agent only while the agent's process group is that PTY's foreground group. The `pty_foreground_proof` command
takes the session id and the `paneTty` the companion recorded for the agent (`device`, `pgrp`, `start`, see
[Companion](companion.md)) and answers `{bound, reason}`. It binds only when all of these hold on the host, read from
`/proc/<pgrp>/stat` of the group leader:

1. The session names its own terminal, and it is the agent's `device`. A local session reads it from its PTY master. A
   terminal **New agent** launched over SSH shares its connection with the terminal it was launched from, so it takes the one
   terminal of that connection whose processes carry its `LAZYSH_TERMINAL` identifier (only the terminals `sshd` itself holds,
   not the ones an agent opens below itself). Any other SSH session takes the one terminal held by the processes of its own connection (the `sshd` process above the command and
   everything below it), so zero or several terminals refuse (`no_session_tty`), as does any other terminal
   (`other_terminal`). A Mosh session takes the one terminal held below the `mosh-server` its own bootstrap reported
   (`[mosh-server detached, pid = N]`), with the same refusals. An ET session takes the one terminal held below the
   `etterminal` its own bootstrap started: the client runs it with a random `LAZYSH_ET_SESSION` value in its environment and
   looks for the one `etterminal` process carrying it, so none, or two, refuse. The value names the process and is not a
   secret. A Mosh session opened straight into a multiplexer reports no server process and always refuses `no_session_tty`.
2. The leader still exists (`gone`), is the group's own pid and has the recorded start time (`replaced`: a reused pid is another process).
3. The leader is still on that terminal and its group is the terminal's foreground group (`not_foreground`): a prompt written
   at a shell would run as a command.

Linux hosts and Linux local sessions only: macOS and Windows (ConPTY) sessions have no `/proc` and refuse. The proof reads and
grants nothing. A writer proves again right before each write, and the check and the write are two calls, so a foreground change
between them (the agent exits and the shell takes the terminal back) is a window no check can close; a write that lands there is
typed at the shell. The Linux experiment behind this is recorded on #1422 (2026-12-03).

### Writers

`pty_agent_input(sessionId, agent, text, submit)` takes the same `paneTty` record. `text` (non-empty, at most 4096 bytes, no
control character but newline and tab) goes in as one bracketed paste, then Enter when `submit`. The answer is
`{delivered, partial, reason}`; a refusal stops the rest (`partial` is true when the paste went in and the Enter did not), a
session that ends first answers `pty_input_uncertain`, and nothing is resent.

A local session's own PTY writer thread (the one that writes to the PTY master) carries the record with the bytes and
re-proves it from `/proc` immediately before every write, so `delivered` means the bytes are in the PTY master. What stays
open is the instant between the last check and the kernel handing the bytes to whatever group is then in the foreground; the
writer narrows it to one `/proc` read and a `write`, it does not close it.

An SSH session has no writer on the host. Each step is proved on the host and then queued for the session's writer with a
500 ms receipt: a writer that cannot take it in that time drops it, and `delivered` means every byte was handed to the SSH
channel. The proof and the bytes cross the network one after the other, so the window is a network round trip: an agent that
exits inside it leaves the paste, or the Enter, to the shell. Mosh and ET sessions answer `pty_input_unsupported`, because
they keep keystrokes and send them after an outage, long after any proof. A terminal **New agent** opens from a Mosh or ET
session is a plain SSH channel and takes input.

## Packaged Android guarded Herdr acceptance

The native Android instrumentation contains a dedicated
`NativeWorkspaceTest#ownedGuardedHerdrChatThroughRealUi` case. Its Bun host fixture
uses the existing explicit owned-emulator/ADB reverse and ephemeral SSH trust
flow. It requires current-source `LAZYSH_TEST_HERDR`, `LAZYSH_TEST_AGENT_BIN`
and `LAZYSH_TEST_RECEIVER_BIN` executables plus `LAZYSH_ANDROID_UI_HERDR=1`; it never downloads or guesses a tool.
CI obtains Herdr from the same run's source-verified build and checks the separately
transmitted SHA256 before use, then builds the actual companion and Linux native Cargo receiver fixture from its checkout. The receiver uses native termios and bounded byte copying; no receiver shell script is installed.

The shipping WebView selects the owned Herdr session, reads a synthetic record
through the real companion/native SSH path, and explicitly chooses/confirms the
terminal before Send and Escape. Native clipboard input preserves a bounded
synthetic UTF-8/LF/TAB draft; it does not inject a native reply or receipt. The host
checks the raw receiver's exact text/CR/Escape bytes and original process start
identity. A source edit retires the controls, and returning to the source does not
restore a confirmation. Only this fixture's host, tabs, clipboard label, ADB
reverse, files and process trees are cleaned up.

Ordinary SSH fixture behavior and its existing deadlines remain unchanged. The
opt-in Herdr variant alone supports remote exec, with private HOME/XDG/tmux and
captured tool binaries; it never uses the operator's session catalogs or services.
This acceptance is not an agent/provider integration or physical-device proof.
Execution results must be recorded separately: preparing or compiling this case is
not a passing packaged-app acceptance receipt.


The separate `LAZYSH_ANDROID_UI_HERDR_NAVIGATION=1` owner runs
`NativeWorkspaceTest#ownedSharedHerdrNavigationThroughRealUi` against the supplied
unchanged stock Herdr binary. It creates two app displays of one owned server,
checks selected connection ownership and only the single visible terminal's
positive/negative markers, and expects public focus to move both clients. Three
raw receivers must remain empty throughout navigation. Stock private Chat input
must remain unavailable, including after reopening the original transcript and
destination; this case does not fabricate a guarded receipt. Its closed fixture
mode uses the existing 600-second outer SSH budget; other ordinary SSH/Herdr
fixtures retain 90 seconds. View controls, command calls and byte checks keep
their existing bounds. Screenshots and exact selected-binary hashes accompany the
case. A compiled test APK or host fixture pass alone is not Android acceptance;
#591 remains open until actual packaged-device evidence and its remaining scope
are qualified.

### Stock Herdr Android CI owner

`bun run test:android-herdr-navigation` builds the emulator APK and runs
`ownedSharedHerdrNavigationThroughRealUi`, `ownedStockHerdrChatThroughRealUi` and the
force-stop restore pair through the existing owned SSH fixture. The client task sets
its own opt-in; it does not run guarded SSH/Mosh owners against stock. Each selected
native case must produce one fresh, bounded JUnit report with
its exact class/method and no failure, error or skip. Existing receiver identity,
zero-input monitoring and native/host cleanup remain required.

The separate `native-android-herdr-navigation` CI job retains the existing 30-minute
job and 600-second fixture limits. It consumes only the same-run stock artifact,
whose official commit/archive and original-file manifest are verified before and
after compilation. The guarded artifact is sealed first and remains separate.
Stock uses a separate Cargo target; compiled crates and guarded outputs are not
copied. Its additional compile cost is unmeasured within the unchanged job cap.
Binary hashes are build-specific; the job verifies its producer's hash and source
receipt, then retains its own runtime results. A configured job or local
contract pass is not Android acceptance: inspect the fresh native case and cleanup
results before claiming parity or merging the acceptance milestone.

The independent F-Droid distribution, QR camera, local Whisper and Parakeet, and final device CLI owners run in
`native-android-auxiliary`, with their own 55-minute job, source checkout, admitted
KVM emulator, diagnostics and result artifact. The guarded runtime job retains its
full official Mosh and SSH owners. Neither job can substitute for the other. This
separates the previous sequential workload without extending any native deadline
or skipping an owner; the auxiliary job's cold build cost still needs hosted CI
qualification.
