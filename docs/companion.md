# Agent events over your own SSH connection

For installation and reporting steps, use [configure the companion](how-to/configure-companion.md). This page retains adapter-specific capabilities and record-reading contracts; use the [documentation map](README.md) to choose a task or reference.

In the app, open **Preferences → Agents** to configure the active host's companion, hooks and keep-awake setting. On a phone, return to the terminal to open Preferences from workspace tools.

The terminal works without this optional host component. The companion observes lifecycle events and can read explicitly selected Claude Code, Codex, Pi, OMP, Hermes, OpenCode, Copilot CLI, Qoder IDE, Kimi CLI, Kimi Code, jcode, Qwen Code, Crush, or OpenClaw transcripts. Lifecycle observation does not answer approvals or launch agents. [Opt-in Claude waiting-hook approvals](approvals.md) and explicitly configured [relay publishing](notification-relay.md) are separate actions; ordinary snapshot reads use your SSH connection.

## Install the companion

Follow [install and configure the companion](how-to/configure-companion.md). Installation, lifecycle hook setup, [product skills](product-skills.md) and [host settings](companion-settings.md) are separate explicit actions. Ordinary SSH needs none of them.

## Lifecycle observations

The companion keeps up to 2,000 recent attention and completion observations for seven days in its existing private host state, even when push notifications are off. It stores the agent, session, project, pane and time with a fixed reason; it does not store the hook's prompt, tool arguments, transcript or free-form summary in this journal. Entries are pruned when an observation is written or the journal is read; a host that is not running the companion does not perform background expiry. Existing reports are not backfilled.

`lazysh-agent event-journal --limit 50` returns the oldest retained page in order. With `--all-reasons` the page also uses `failed` (a turn or session that ended in a provider error) and lists the host's own `host_restarted` and `multiplexer_failed` events, recorded when their relay alert is queued, so only while relay delivery is on; without it, for apps that refuse an unknown reason, a failed turn reads as `attention` and host events are left out. A tap on a host alert resolves to a placeholder owner with no pane, which opens a connection of that host. Continue with `--after <nextAfter> --journal-id <journalId>`; the decimal cursors are strings in JSON to preserve their exact value. `hasMore` indicates another page, and `gap` with `prunedThrough` says retention removed at least one observation after the requested cursor. Keep the returned cursor and journal ID together per host; a missing or mismatched ID for a nonzero cursor is refused. A newly initialized state directory has a new journal ID; a restored copy retains the original ID.

The journal records transitions, not every report. Where a hook carries the provider's ID of a question or approval (OpenCode, Kimi Code), that ID is the event's identity: a second request is a new entry even when nothing was reported between the two, and a repeated report of a request the journal still holds adds nothing. For other reports, one that repeats the session's stored state, with no report of another state between (a provider retry of the same question or completion), is not recorded again; a question that comes again after the agent resumed, or a change from one specific wait to another, is a new entry. This is the rule that decides push notifications. Each entry has a stable stored ID of its own, which is not the provider's ID, so two identical questions with no report between them, from a provider whose hooks send none, are one entry. OpenCode's installed plugin sends the ID only after the hooks are set up again with this companion.

The app reads this journal for the Activity inbox. While monitoring is on it asks each connected host for the entries after the stored cursor on every poll, up to 100 per page and 25 pages per poll, and keeps the cursor and journal ID per host with the inbox. Each entry becomes one inbox row whose read identity is `journal:<journalId>:<entryId>`, so a reload, a reconnect or a retried page never adds an entry twice and keeps what was read. Rows are ordered by the time of the entry, and the inbox keeps its newest 100. The row labels the reason: a `question` is a follow-up, `approval`, `plan`, `menu` and `attention` are blockers, `failed` and the two host events also need the person, and `interrupted` and `completion` are done. The first read of a host is a baseline: it raises no system notification, and only the newest entry of each agent session stays unread, as for the snapshot baseline. An entry older than 15 minutes is listed but never notifies. A row opens its agent through the same pane routing as a snapshot row, so a pane the app cannot verify still opens its session. The row carries the agent, directory, pane and time, never a prompt.

A journal entry replaces the snapshot row of the same agent session when it reports attention or a completion; a session the journal did not record, and every working state, still comes from the latest-session snapshot. A companion that predates `event-journal` answers the app's `companion_event_journal` command as unsupported; the app then keeps the snapshot path for that host alone and asks again after 10 minutes. A host whose journal was replaced refuses the stored cursor, and the app reads the new journal from its start as a baseline. Provider event identity is still open: where a hook carries no event ID (Claude Code `PermissionRequest`), a retry cannot be told from an identical question with no report between.

**Update companion runs on the host.** The app verifies the small release metadata, sends the host a pin (version, size and SHA-256), and the host downloads, verifies and replaces the managed executable itself, keeping the previous one ([how it works](how-to/configure-companion.md#install-on-the-remote-host), design in [ADR 0003](architecture/adr-0003-host-side-companion-update.md)). The device downloads nothing, except through the separate, labelled **Install through this device** fallback for a host that cannot reach GitHub. A companion that predates the `lazysh-agent update` command (1.28.0 onwards) answers it with a usage error (exit status 2) and is updated by a short fixed script that the app runs over SSH; the command itself is described [below](#update-the-companion). **Planned, not released** ([#1446](https://github.com/mihazs/lazysh/issues/1446), [#1495](https://github.com/mihazs/lazysh/issues/1495)): `lazysh-agent auto-update` (policy `off`, `notify` or `install`, default `install` since 2026-11-13, so that a companion also updates itself when a newer app connects; optional user-level timer).

## Update the companion

On the host, `lazysh-agent update --check` reports whether a newer release is published for this platform and exits 10 when there is one (0 when up to date). `lazysh-agent update` installs it: the host downloads the release over its own network, checks size and SHA-256 against the verified release metadata, runs the new binary once in an empty environment to prove it answers its version and the hook protocol, and only then replaces the managed copy atomically. The replaced companion is kept, so `lazysh-agent update --rollback` restores it, and `--dry-run` rehearses everything but the replace. `lazysh-agent update --status` shows the installed and previous copy offline. Settings, hooks and event state are never touched, and nothing runs `sudo`. A terminal asks before it installs; scripts pass `--yes`. It works the same on Linux, macOS and Windows; on Windows the running `lazysh-agent.exe` is renamed aside rather than overwritten. Flags, exit codes, the JSON result and what is verified: [Companion update](reference/companion-update.md).

### The companion updates itself when a newer app connects

A lazysh app puts its own version in the environment variable `LAZYSH_APP_VERSION` of every command it runs on the host (the app side ships separately from the companion side, so an app from before that release does not); a companion that does not know the variable ignores it. A companion older than that app, with the policy `install` (the default), starts one background `lazysh-agent update --yes --version <the app's version>` and answers the request it was asked as usual. The target is exactly the app's version, so a downgrade, a prerelease or a release the app does not carry cannot happen. `snapshot` reports it in an `update` field, `{"state":"started|running|done|failed|skipped","from":"1.55.0","to":"1.56.0","reason":"..."}`, and the app shows a non-blocking row and checks the companion again when it is `done`. Before starting, it defers if a session reported `working` in the last ten minutes or session state cannot be read. A turn that starts after this check can overlap the update, and reports evicted by older companions cannot be recovered. Only one runs at a time however many apps connect, a failure is retried after an hour (doubling to a day), and a release that failed verification, self-test or restore is not tried again until a newer app connects. The policy is `off` (no change, no network), `notify` (no change) or `install`: [change it on the host or in the app](companion-settings.md#companion-updates).

### The companion checks for updates by itself

Without any app, the managed companion also looks for a newer release. When the app reads `snapshot` and a check is due (never checked, or the interval has passed; a failed check waits an hour, doubling to a day), the companion starts one detached `lazysh-agent auto-update run` after it has built the reply, so the reply is not delayed, and holds one check at a time however many snapshots ask. It does this only as the managed copy (a development build or a copy on `PATH` does not update itself) and never from a hook: hooks run inside agent turns, never touch the network and never start anything. The check asks GitHub's release metadata over HTTPS (four small requests the first time, then one conditional request while the release listing has not changed: it is sent with the ETag of the last answer, GitHub replies `304 Not Modified` without the listing, and nothing is verified again until a release changes; all of them with the user agent `lazysh-agent/<version>`, nothing that names the host), records the answer for `lazysh-agent update --status` and `lazysh-agent auto-update status` and, under policy `install`, installs a newer release with the same guards as above plus the optional update window. Under `notify` it only records; under `off` it does nothing. Channel, interval and window: [change them on the host](companion-settings.md#companion-updates). For a host nobody opens the app on, `lazysh-agent auto-update enable` adds an operating system timer (a systemd user timer, a launchd agent or a Scheduled Task) that wakes the same check hourly: [the timer](reference/companion-settings.md#the-operating-system-timer).

## Claude Code

The companion also packages optional [installable product skills](product-skills.md)
for host setup and lifecycle reporting. Previewing or installing this guidance
does not install the lifecycle hooks described below.

Run `lazysh-agent claude-config` and merge the printed `hooks` entries into your Claude settings, preserving existing entries. This command only prints JSON. Run Claude in tmux to include its `TMUX_PANE` identity, and the tmux or rmux server it belongs to (`paneServer`, for example `tmux:work` for `tmux -L work`). The [official hook reference](https://code.claude.com/docs/en/hooks) defines the inputs this adapter handles. Lifecycle summaries include tool names but omit prompts, tool arguments, transcripts, and credentials. An informational notification does not imply a pending approval.

On Linux and macOS, a tmux hook can also record `paneServerInstance`, an opaque digest of the live server process generation and socket identity. It contains no socket path or PID, and is omitted when the evidence is unavailable or on other platforms. An older companion writing the same session clears this value, so it is never inherited from an earlier report. It records what the hook observed; a consumer must compare it with the currently bound server before acting. It does not authenticate a hook or identify the agent process. Existing clients may ignore the field.

On Linux, a hook outside a multiplexer also records `paneTty` (in a terminal lazysh launched, `LAZYSH_TERMINAL`, pane `lazysh:<id>`, always; in a shell the agent was typed into, which names no pane, only while the terminal is out of line editing, as an interactive UI holds it): the `device` (`pts/<n>` or `tty<n>`), the process group `pgrp` and the start time `start` in clock ticks of the nearest ancestor that has a controlling terminal. It is the first piece of confirmed input for a plain SSH, Mosh, ET or local session (#1422), which has no multiplexer pane: the Agent view's composer sends to such a terminal through `pty_agent_input`, which proves before each write that this process group is the terminal's foreground group (see [Plain session proof](chat-terminal-input.md#plain-session-pty-proof)). It is dropped for a multiplexer pane, a payload cannot supply it, and a later report that cannot read the terminal clears the earlier one. It does not authenticate a hook, and the check and a later write are not atomic.

The snapshot's `liveAgents` lists same-user processes recognized by exact executable name, or for `node` and `bun` by the script they run, with each process's id and start time (the pair tells a reused id from the process before it). Linux reads `/proc`, macOS reads libproc and Windows reads a Toolhelp snapshot opened per process. macOS and Windows read the command line of `node` and `bun` processes only, and no response carries arguments or environment. `status` is `available`, `truncated` (the scan or the 100-process list hit its bound), `unavailable` (the process table could not be read) or `unsupported` (any other OS). The Agents page says so for `unavailable` and `unsupported`, naming the host on All hosts; reports are listed either way.

The recognized names are those of Claude Code, Codex, Gemini CLI, GitHub Copilot CLI, OpenCode, Qwen Code, Grok Build, Antigravity CLI, Senpi, Crush, Hermes Agent, Oh My Pi, Pi, Cursor CLI (`cursor-agent`, and its `agent` alias on Linux by the script it runs), Droid, Amp, Cline CLI, Kimi Code, Devin CLI, OpenClaw (its gateway included, Linux) and OpenCode v2 (`opencode2`; its background service is not listed, and it never matches an OpenCode report). On Linux, a `node` or `bun` package loader that started the native binary of the same agent (the npm Codex and Copilot CLI installs) is listed once, as the binary. Limits:

- Zed is not listed: its agent runs inside the editor process, so a running editor is no evidence of an agent session.
- The retired Python `kimi-cli` is not listed; its current release only installs Kimi Code.
- A script is matched by the name it was started by (an npm link such as `bin/gemini`) or by its published package path (a Windows or pnpm shim). On Windows, a shim for a package without a listed path, such as Cursor CLI's bundled `node`, is not seen.

### Optional Claude reported-history shortcut

Run `lazysh-agent claude-config --reported-history` to print an explicitly opted-in
hook fragment, then merge it into your Claude settings without replacing other
hooks. If the ordinary lazysh ingest command is already installed, replace that
command with the flagged form rather than installing both; keep unrelated hooks.
The fragment adds `SessionStart` and passes `--reported-history` to Claude
ingest commands. Neither printing the fragment nor ordinary `claude-config` or
ingest enables capture automatically; the default remains off.

For supported top-level `SessionStart` and `UserPromptSubmit` hooks, the companion
retains the exact `session_id` and absolute `transcript_path` supplied together
by Claude, with optional reported pane metadata and report time. No filename,
UUID or working-directory relationship is inferred. This is the official
[common hook input](https://code.claude.com/docs/en/hooks#common-input-fields)
association, not evidence that the process is still running; transcript writes
may also lag the hook event. Subagent metadata is not used for this shortcut.
Ingest does not open a transcript, store prompts/tool arguments/content or send
the path through lifecycle snapshots, notifications or relay publishing.

On a Linux tmux host, a top-level Claude Code startup report can open an empty
Agent view before the first prompt. The companion checks the attached tmux
server and pane against the live foreground Claude process. This scoped report
lets Agent view read the empty conversation while keeping startup out of the
ordinary lifecycle snapshot. The first Send requires fresh evidence and uses
one startup claim.

Metadata lives in a separate additive table in the existing private SQLite store,
under the existing bootstrap, transaction and filesystem admission mechanisms.
The frozen lifecycle table and older positional writers remain compatible. At
most 100 associations are retained for seven days after their last report.
Conflicting or malformed path reports stay unavailable while the association is
retained, rather than selecting a first/latest file. Invalid metadata does not
discard an otherwise valid lifecycle event. Capture preserves the host's exact
absolute spelling, including spaces and Unicode; it does not expand `~` or
normalize paths. Actual file admission still occurs when the user opens it.

In Agents, select **Use reported history** on the intended Claude row. The app
looks up that exact opaque Claude session on the row's existing authenticated SSH
connection and prefills Chat with Claude, Records, images off and Follow off.
Press **Open transcript** to read the file through the existing guarded reader.
The notice states that the history may be old and its running agent is
unverified. Ordinary manual path entry remains available, including when the
host has an older companion or no usable association. Raw host diagnostics are
preserved rather than matching English error text or guessing versions.

Codex uses the same opt-in: run `lazysh-agent codex-config --reported-history` and
merge the printed hooks into your Codex `hooks.json` in place of the ordinary lazysh
ingest commands. Codex reports `session_id` and `transcript_path` together in its
common hook input, and the companion keeps them under the same limits as Claude's.

### Agent view

Claude Code's suggested next prompt is read from the terminal screen by the Agent view, in faint text in the input box (see [Prompt suggestions](agent-view.md#prompt-suggestions)). The companion has nothing to supply: Claude Code writes it to neither the transcript nor a hook payload, so an older companion and a host with no companion behave the same.


Every remote session has a **Terminal | Agent** switch in the header; on desktop,
**Both** appears when the session area is at least 1100 px wide. The terminal keeps
running unchanged and stays mounted, so switching never reconnects, writes to it or
trims its scrollback. The choice is remembered on this device per saved host and
multiplexer target; a plain shell without a multiplexer keeps it only while it is
open. New sessions open in Terminal.

For a native tmux terminal, the Agent view reads the pane's `TMUX_PANE` identity,
finds the newest Claude Code or Codex report from that pane, and looks up its
reported history. When the history is available, it opens that conversation,
follows it every 2 seconds and groups it by turn. The companion answers that
lookup with an opaque reference to the conversation, never its host path, and the
app reads and watches the conversation through that reference alone (see
[the reference lookup](#opaque-conversation-reference)). A history that is missing is
asked for again on the next check, every 5 seconds while the Agent view is shown. Input still goes through the
[confirmed terminal input](chat-terminal-input.md) or **Stage in terminal**. Without
a report from the pane, or without reported history for it, the Agent view says so
and offers **Show terminal** and **Choose transcript**, the manual picker. A pane ID
is server-scoped; the binding is a display convenience, not proof that the agent is
still running, and it grants no input authority.

A pane follows one session. When a session of an agent reports from a pane (a lifecycle
report, or a `SessionStart` or prompt hook installed with `--reported-history`), the
finished sessions of that agent and multiplexer server still recorded for the pane stop
naming it, so `/new` and `/clear` (a new session id, a new transcript) move the Agent
view to the new conversation instead of leaving it on the old one or on no binding at all
(#4097). The earlier sessions stay listed, without a pane. Between `/new` and the first
prompt the new session has no lifecycle report, so the pane names no session and the view
shows no agent for it. A session that is working or waiting keeps its pane, so two live
agents in one pane stay ambiguous and unbound. A companion that predates this keeps the
old row on the pane and shows the old conversation, or none, until it is updated.

In a session attached to Herdr there is no `TMUX_PANE`, so the Agent view follows the
pane Herdr reports as focused on the attached server (`panes[].focused`, read from the
same cheap `herdr api snapshot` the Live agents list uses, every 3 seconds while the view
is shown). When that pane runs a Claude Code or Codex agent for which Herdr reports exactly
one session ID, the view opens that conversation by itself, resolved on the host by
`lazysh-agent herdr-conversation` and re-checked against the live Herdr tree before and
after the read, and re-links when focus moves to another pane, tab or workspace or the
agent in the pane changes. The header names the agent, its folder and its state; the
options button names the workspace and tab. If the focused pane runs no agent while others
run, the view lists the attached server's live agents (agent kind, status, folder,
workspace and tab) and never the last-reported sessions; a row you pick is labelled
**Not this pane** and is dropped as soon as focus moves. If no agent runs on the server,
the view offers **Start Claude Code**, **Start Codex** (each stages `claude` or `codex` in
the terminal composer for you to review and send; nothing is sent from the Agent view)
and, on hosts with full Herdr support, **Start an agent**, the Herdr workspace launcher
with "start an agent" already chosen. A row with no single reported Claude Code or Codex
conversation says so, and **Enter session** opens the exact pane. A linked conversation can
**Stage in terminal** but never sends input by itself. A host companion without
`herdr-conversation` makes the view ask you to update it from Agents.

While a bound Claude Code or Codex conversation is followed, the Agent view opens one
`lazysh-agent transcript-watch` channel instead of polling (see
[Live conversation stream](#live-conversation-stream)): each frame patches the cards in
place, so a reply that grows, or a tool result that lands on an older turn, changes that card
without replacing the page or moving the reading position, and **Jump to latest** and position
hold behave as before. The channel is closed when the Agent view is hidden, the session ends
or the app locks, and a Herdr-selected conversation is checked against the live Herdr tree
every 10 seconds while it streams. When the channel cannot open, or is lost, the view polls
every 2 seconds as before and says "Live updates are unavailable" (never opened) or
"Connection lost. Showing the last update" (was live), and tries again after 1, 2, 5, 10 and
then 30 seconds. A host companion that predates `transcript-watch` makes the view say that
live updates need a newer companion and offer **Host companion installation**; it is asked
again after a minute, or at once when that host's companion has just updated itself to this app's version. A row at the end of the thread shows **Agent is working** or **Agent is
waiting for your answer** from the recorded turn state.

The view keeps its chrome to one row: the agent kind and folder, its state, an
options button and a **Terminal** shortcut. **Back to sessions**, **Enter session**,
the caveat that a conversation grants no terminal input, and the token counters of
the latest response sit behind the options button, not in the message flow. The
conversation shows only what you typed as a bubble. Records the agent harness wrote
into the transcript appear as one muted line: a background-task notification
(`<task-notification>`), command output (`<local-command-stdout>`, `<bash-stdout>`),
an interruption, a context compaction or an answered question. Slash commands and
`!` shell input read as the words typed. Context written for the model
(`<system-reminder>`, `<local-command-caveat>`, environment and instruction
wrappers) and redacted, empty thinking are not shown. The client does this
itself, so it also works against a companion that predates it, except for the slash
commands and output Claude Code records as `system` `local_command`, which the
companion has to pass on. A conversation that cannot stage or send input has no
composer.

The companion's metadata lookup is
`lazysh-agent reported-history --session-id=OPAQUE_ID`; use the exact reported
session identifier, not an inferred filename. It obeys the host's transcript
discovery setting and returns schema-v1 `available`, `missing` or `ambiguous`.
Only `available` includes the path, report time and nullable reported pane.
The hook opt-in controls collection independently of this lookup setting.

#### Opaque conversation reference

`lazysh-agent reported-history --reference --session-id=OPAQUE_ID` answers the same
lookup with a `reference` in place of the `path`: a UUID the companion issued for that
report and keeps in its state directory (table `reported_history_references`). A report
keeps its reference until the path it names changes, then gets a new one; a reference
ages out and is deleted with its report. The Agent view uses only this lookup for a
bound Claude Code, Codex, Gemini CLI or Grok Build conversation and for Antigravity's records, so the app never receives or sends the host
transcript path for it (OpenCode and the records-only adapters are read from their own discovery). The manual **Choose transcript** picker and the Agents
**Use reported history** shortcut keep their explicit paths.

A session that reports another path is ambiguous for as long as the report is kept, with one exception: a Codex rewind.
When the Codex TUI rewinds a conversation it starts a new rollout file for the same thread, and its hooks report the new
`transcript_path` under the same `session_id`. A path named `rollout-<time>-<session id>_<segment>.jsonl`, not older than the
one reported before and naming the same session id, replaces the report, keeps the pane and gets a new reference. The decision
reads the two names only, never the disk, and every other change stays ambiguous. See
[Rewind and edit a previous prompt](agent-view.md#rewind-and-edit-a-previous-prompt).

`lazysh-agent transcript --agent claude|codex|gemini|grok-acp --reference UUID --view conversation` and
`lazysh-agent transcript-watch --agent claude|codex --reference UUID` (Gemini CLI and Grok Build have no stream) read the conversation a
reference names. The companion resolves it on the host under the reported-history setting
and refuses, with a usage or invalid-argument error and no output, a reference it never
issued, one altered in any way, one issued for another agent, one whose report now names
another file, has become ambiguous or has aged out, and any reference sent together with
`--path`, `--session-id`, a non-zero offset, a checkpoint or any view but `conversation`. A
refused reference reads no file. Antigravity has no conversation view: its reference is read with
`--agent antigravity-jsonl` as records, paged by `--offset` and `--checkpoint` as
[explicit step records](#antigravity-explicit-step-records) are.

Compatibility: this needs the updated host companion. A companion without
`reported-history --reference` rejects it as a usage error; the Agent view then shows
the pane's agent as detected but its conversation as unavailable, and asks to update
the companion. The Agent view does not fall back to forwarding the host path.

The user action selects a destination terminal for the existing draft staging
workflow. It is not a live transcript/process binding, direct prompt/Stop action
or approval grant. A pane ID is server-scoped and may be stale; the shortcut does
not infer a tmux server or running agent from it. Lookup/read publication retains
the original app-access lease; lock, source/session changes and unmount retire
stale callbacks without automatic replay.

This shortcut itself still grants no input authority. Claude Chat on an existing
native tmux attachment offers a separate [confirmed terminal input](chat-terminal-input.md)
flow; the user must choose and confirm its destination explicitly.

On windows at least 1100 pixels wide, reported activity opens over the workspace in Attention, Working and Done columns. Return to the terminal from the navigation header; the connected terminal remains mounted. Narrower windows retain the stacked navigation layout.

The Activity section starts with the agent inbox, the same events as **Settings > Notifications**: unread events first, a **Show read** switch for the rest, and **Open connected session** on a row marks the event read and opens its session and pane (disabled while that host is disconnected). It stays hidden until the inbox holds an event, and the reported-session board follows it.

The displayed status is the last reported event, not proof that a process is still running. The visible Agents board refreshes every five seconds while the app is in the foreground; hidden boards and background windows do not start automatic reads. A pending snapshot is never duplicated. To read again at once, pull the Agents list down with a finger when it is scrolled to the top, or choose **Refresh** in Settings, Agents; the Agents page itself has no Refresh button. Automatic refresh does not scan transcripts, load history or reload host settings. Respond to prompts in the live terminal until race-safe approvals are implemented.

### Session title

A report can carry `title`, a short name for the session so two sessions of one folder are easy to tell apart. The companion cuts it from the first prompt of the session: the `prompt` of the Claude Code, Codex, Droid, Kimi, Grok Build and Copilot `UserPromptSubmit` hook, Gemini CLI's `BeforeAgent` and Cursor's `beforeSubmitPrompt`. Whitespace is collapsed to single spaces, control characters are dropped, the result is cut to 80 characters (ending in `…`), and a bare slash command such as `/clear` gives no title. The first usable prompt names the session once; later prompts never replace it. An agent that reports through the generic event can set `title` itself: that title is cleaned the same way and replaces a prompt title. A Claude Code or Codex session the vendor already named takes that name instead (see [Agent view](agent-view.md)), when the hook was installed with `--reported-history` and transcript discovery is on. Nothing else of a prompt is kept, and the push relay still carries no text. A report can also carry `model`, the `modelName` of the newest Antigravity hook payload (a plain identifier of at most 64 characters; anything else is ignored and the last good value stays). A session whose agent reports none omits it. `lazysh-agent models --agent antigravity` answers read-only with `unsupported_version` until a real `agy` run is recorded. A session with no title omits the field, which is what a companion that predates it sends, and an app that does not know the field ignores it.

### What a needs-attention agent waits for

A report in the needs-attention state also says what the agent waits for: `waiting` is `approval`, `question`, `plan`, `menu` or `unknown`, and `waitingSince` is when that wait began. The companion decides it from the hook payload: a `PermissionRequest` names the tool, so `AskUserQuestion` and `request_user_input` are questions and `ExitPlanMode` is a plan decision, any other tool is an approval; an `elicitation_dialog` notification is a question; a generic notification (an idle prompt) is `unknown`. A generic notification never replaces a more specific wait that is still open and never restarts its clock. Any later event that is not needs-attention clears the wait. A failed turn is needs-attention without a `waiting`. The Agent view shows the kind and how long it waited in its header and session list, lists waiting sessions first (longest first), and a needs-you notification tap opens the Agent view of its session. An older companion sends neither field; the Agent view then derives the kind from the report summary, and cannot tell how long a wait lasted beyond the last report. The values are stored in a separate additive table, so an older companion still opens the same state directory.

### Background work after a turn

`Stop` ends a turn, not the work it started: a background shell, a monitor, a sub-agent and a dynamic workflow keep running ([#2956](https://github.com/mihazs/lazysh/issues/2956)). `lazysh-agent snapshot` therefore overlays `state: "working"`, summary "Working in the background" and an optional `background: {agents?, workflows?, shells?}` (positive counts, zero omitted; `shells` counts shell commands and monitors together and is a lower bound) on a Claude Code row the hooks left `done`, while Claude Code's own records say work is open: its session registry (`<CLAUDE_CONFIG_DIR or ~/.claude>/sessions/<pid>.json`, `status` `shell` while a background shell or monitor runs, believed only while that process lives) and the last `turn_duration` record of the conversation (`pendingBackgroundAgentCount` and `pendingWorkflowCount`, up to 24 hours old). A registry `busy` newer than the row's last report reads `working` with the summary "Turn resumed": a finished task woke the agent before any hook said so. A row of another agent, a `Session ended` row and a row whose process is gone keep the state the hooks reported; with no registry at all only a `turn_duration` under 15 minutes old counts. The stored state is not rewritten, so the evidence going away leaves the row exactly as the hooks said. The field is optional: a client that does not know it shows `working`, and an older companion never sends it. The relay holds a `done` push the same way, for Claude Code and for the Codex, OpenCode, Grok Build and Gemini CLI rows the snapshot keeps `working` on their agent's own record (launched at most 24 hours ago, by a process that still lives): while the session still has such work (or, for Claude Code, a turn the hooks have not reported), the push is looked at again every 20 seconds and is sent once nothing is open, dropped when the session reports another state, and sent anyway after an hour, because a monitor or a dev server can run for days. A push with no such evidence goes at once, as before. [Background work and session status](reference/agent-background-work.md) lists what each agent proves.

A session the companion has named (it reports a `title`) shows its name first, with its summary, folder and agent beside it, and **Rename** in the selected report gives it a name of your own; see [Session names](agent-view.md#session-names). Within each state, the board groups reports by project on the connected host, most recently reported project first. **Archive** hides a report on this device only; **Archived N** lists archived reports with **Restore**. An archived report returns when its agent reports a newer event, and the archive forgets it once the companion ages the report out. Archives are stored per saved host on the device and are not synced or written to the host.

#### Board of all connected hosts

With two or more saved hosts connected, a **This host / All hosts** switch appears above the board. **This host** is the default and is the per-connection board described above. **All hosts** is opt-in: it reads `agent_snapshot` of every connected host and groups the reports by state, then host, then project, with the same search and status filters. Each host is read through its own connection, so a report, its access lease and its archive stay bound to that host; the merged view only renders what each connection returns.

- **Poll budget.** While the board is shown, every connected host is read every five seconds, at most four reads at once and at most 32 hosts (the same budget as the [inbox](reference/inbox.md)); it was measured with 32 emulated hosts, up to 50 reports each and a 300 ms round trip, where changed rows appeared in about 6 s (at times 10 s); phones were not measured ([measurements](reference/agent-view-performance.md#all-hosts-polling-on-loopback)); a note says how many hosts are left out. A host whose read is still running is not read again, and nothing is read while the board is hidden or the app is in the background. The host you are on is read by its own board as well, so it is read twice while **All hosts** is shown.
- **One host, several sessions.** Two sessions of one saved host reach the same companion and count once. Two saved hosts that point at the same machine are two hosts: lazysh has no host identity to merge them on.
- **A host that fails.** It shows its own error row (its name and the reason) and none of its rows; the other hosts stay. It recovers on the next read.
- **Archive.** Archive and Restore keep their per-host keys and live on each host's own board. The merged board hides what that board archived, returns a report when its agent reports a newer event, and says how many archived reports it hides.
- **Opening a report.** A row opens that host's connection, the way an inbox notification does: the Agent view for a needs-attention Claude Code or Codex report with a pane, the host's Agents list otherwise. The panel then shows that host's own board.

Nothing changes on the host: no companion command, schema or on-disk format is added.

### Live conversation stream

`lazysh-agent transcript-watch --agent claude|codex (--path FILE | --reference UUID | --session-id UUID)
[--limit 1..100] [--interval-ms 50..5000] [--protocol 1]`, or `--agent opencode --path DATABASE
--database-session ID`, keeps one command channel open
and prints one JSON frame per line. `--path` reads a transcript file the way
`transcript --view conversation` does; `--session-id` resolves a Claude Code or Codex
session inside the agent's own data root the way `herdr-conversation` does, so no host
path is supplied; `--reference` follows the conversation a
[`reported-history --reference`](#opaque-conversation-reference) lookup named, and needs the reported-history setting. It ends when its standard input closes (an SSH channel going away), on
SIGINT or SIGTERM, or when its output breaks; it keeps no state on the host and obeys no
host setting beyond what the two readers above already check. Other agents have no stream
and stay on paged reads.

OpenCode keeps every session in one SQLite database, so its source is the database that
`--path` names and the session `--database-session` picks, read the way `transcript --agent
opencode --view conversation --session-id` reads it (read-only, bounded). The database runs in
write-ahead-log mode: a committed row sits in `opencode.db-wal` until a checkpoint moves it into
the file, and the file's length and modification time may not change for minutes. The check
therefore also compares the length and modification time of the `-wal` file next to the database
(a missing log counts as none), so a message OpenCode writes reaches the stream within one
interval. `--database-session` takes no `--session-id` and no `--inline-images`, and the other
two agents take none: a mismatch is a usage error. The frames are the ones above; a V1 database
(which records its turn state) also streams `activity`.

OpenCode V1 user and V1/V2 assistant subtask parts show their agent and description
in conversation history. The prompt and command are not included; synthetic parts remain hidden.

A Claude Code or Codex active-branch user message can carry an optional
`promptSha256`: 64 lowercase hexadecimal digits for the SHA-256 of the complete
persisted UTF-8 prompt before display clipping, without trimming, whitespace
normalization or reordering. A Claude Code record that is exactly one `pasted_content` wrapper (2.1.354
writes one for a paste over 800 characters or three lines) is digested as the text inside it. A Claude queued prompt can carry the same field before
its text is cut to 4096 bytes. Unknown or transformed content, incomplete Codex items,
and prompts whose source has multiple or non-text parts have no exact receipt.
The field follows the message's existing stable ID in bounded pages and stream
snapshots/deltas; it does not change schema version or page/display bounds.
An older companion may omit it. The client admits only valid metadata in the
corresponding user-message/queue context and keeps receipt evidence from the newest
verified window separate from cached or older display pages.

On Linux and macOS a Codex stream also shows what the running turn is doing, when the terminal that
runs the thread uses the Codex app-server daemon (the terminal UI does when the daemon is already
running and it was not started with `--no-daemon`): the reply, a proposed plan and the reasoning
summary as they grow, a command from the moment it starts, without a result until it ends, and a file
change with its diff, also while Codex waits for its approval. A running command's `tool_use` block
carries `output`, the newest 32 KiB of what the daemon has sent since the stream joined it; an app
that does not know the field shows the command without it. The `tool_result` of the ended command
holds what Codex reports for all of it. A file change is the `apply_patch` block the rollout records,
its diffs cut at 32 KiB together. `turn/diff/updated` is not read: it repeats the changes of these
blocks as one diff that the rollout never records. While
the rollout records a running turn, the companion connects to
`app-server-control/app-server-control.sock` in the Codex home that holds the rollout, only when this
user owns that socket, and adds these items as the last entries, each under the id the rollout later
records it with, so the record takes its place. A preview is at most the four newest items, each text
at most 32 KiB; a longer one stops growing there until Codex records it. An item that Codex does not
record leaves with a new snapshot.

The connection only reads. It never answers an approval or a question, and it leaves when the turn
ends. It joins a thread only when `thread/loaded/list` names it, and resumes it with a model provider
no configuration has: a thread that is running ignores the override, and one that is not fails to
load, so no thread is ever started from disk. It identifies itself as
`codex_app_server_daemon`, the name the daemon keeps out of the client identity it sends with model
requests. Without a daemon, with a thread the daemon does not run, with a rollout that is not in
`paginated` history mode or with any answer it does not expect, the stream is the one the rollout
gives. Checked with Codex 0.180.0 (terminal UI, daemon and a local mock model provider).
Command output and file changes were checked against a 0.180.0 app server without a terminal UI.

Every 250 ms (`--interval-ms`) it opens the file and compares identity, length and
modification time. Only a change re-projects the conversation with the same bounded readers
as the paged commands (the last `--limit` messages of the recorded branch, at most 512 KiB, a
partial last line ignored until its newline arrives), so an idle conversation costs one
`open` and `fstat` per interval. After a projection that took *t*, the next check waits at
least 3*t*, which keeps a very large transcript below about a quarter of one core.
Heartbeats are still sent during that wait. With `--agent codex --allow-large-history`,
the read also sends heartbeats while captured source bytes advance during projection. The
owner can close stdin to cancel a scan before it publishes a snapshot or delta.


For Codex, add `--allow-large-history --once-page` to stream one verified page.
The same source selector and optional `--before`, `--after` or `--from-start` use the
ordinary message IDs and page shape. Keep stdin open until the command returns.
The first frame is `hello` with `mode:"page"`, protocol 1, the agent, limit and
companion version. As bytes advance, optional `progress` frames carry an increasing
`scannedBytes` count across the validation passes. One `page` frame wraps the normal
conversation page under `page` and is followed by clean command exit. An `end` frame
reports a fixed error class and carries no conversation data. A canceled read yields
no page. The streamed Codex path keeps the record, lineage, metadata and page bounds
while dropping the fixed aggregate source size limit. Source identity and captured
contents are checked before publication.


| Frame | Fields | Meaning |
| --- | --- | --- |
| `hello` | `protocol`, `agent`, `intervalMs`, `limit`, `companion` | First line. A client that does not know `protocol` stops. |
| `snapshot` | `gen`, `seq`, `entries[{id,rev,message}]`, `activity`, `queued`, `session`, `branchId`, `truncated`, `work` | The whole window. Replace everything held. Sent first, and again with `gen + 1` when the file was replaced, shortened, or its recorded branch no longer continues the previous window. |
| `delta` | `gen`, `seq`, `upserts[{id,rev,message}]`, `drops[id]`, `activity?`, `queued?`, `session?`, `work?` | Patch the window of the same `gen`: replace or append each upsert by `id` (a changed entry keeps its position), remove each dropped id from the head. `activity`, `session` and `work` appear only when they changed; `null` means unknown or none. `queued` appears only when the queue changed and replaces the held list (see below). |
| `heartbeat` | none | Sent after 5 s without another frame so a client can tell a quiet conversation from a dead channel. |
| `end` | `reason` | The source failed 20 checks in a row (about 5 s), or could not be read at all; the exit status is 1. |

`seq` rises by one with every `snapshot` and `delta`; `rev` is 1 for a new entry and rises by
one each time the entry's content changes, so a client discards a frame whose `seq` it has
seen and an upsert whose `rev` it already holds. `message` is the schema 1 message of the
paged conversation view, so one renderer serves both. A tool result that lands on an older
turn arrives as an upsert of that turn's entry, not as a new row. A frame is at most 1 MiB.
Later protocol versions only add frame types and fields; a client ignores frame types it
does not know.

`queued` is the list of prompts typed while Claude Code works and not yet taken, oldest first
(`[{text, timestamp?}]`, at most 20 entries of at most 4096 bytes). The companion replays the
`queue-operation` records of the session file: `enqueue` appends, `dequeue` takes the oldest,
`remove` drops the entry with that text and `popAll` empties the queue. Text the harness
injects (it starts with `<`, such as `<task-notification>`) is not a typed prompt and is not
listed. The same `queued` array is part of the paged `transcript --view conversation` page for
Claude and is omitted when empty, so an older companion or client sees the page it always saw.
Codex records no queue, so Codex pages carry none.

An older companion rejects the subcommand as a usage error (exit status 2), which a client
treats as "update the host companion" and answers by polling `transcript` as before.

### Codex daemon answers and Stop

```sh
lazysh-agent codex-service list      --session-id THREAD
lazysh-agent codex-service reply     --session-id THREAD --id N --expected-hash HASH --decision accept|acceptForSession|decline|cancel
lazysh-agent codex-service reply     --session-id THREAD --id N --expected-hash HASH --answer '{"question-id":"answer"}'
lazysh-agent codex-service interrupt --session-id THREAD --turn-id TURN
```

Each command joins the Codex app-server daemon the same way the live stream does (the socket of the Codex home that holds the thread's rollout, only a thread the daemon already runs, never a cold resume), for one exchange. `list` prints `{"schemaVersion":1,"service":{"available":true},"turnId":…,"requests":[…]}` with the command and file-change approvals and questions the daemon replays to a joining client, or `"available":false` without a daemon or a running turn. `reply` answers one of them only while the daemon still replays it unchanged, and reports `{"accepted":true}` after the daemon announces it resolved; otherwise `{"accepted":false,"reason":…}` (`gone`, `changed`, `unsupported`, `invalid`, `unavailable`). `interrupt` sends `turn/interrupt` only while the named turn is the running one (`idle` otherwise). An answer typed in place of the choices is sent as Codex's terminal sends it (`None of the above`, `user_note: …`). Checked with Codex 0.180.0 (terminal UI, daemon and a local mock model provider): a command approval, a file-change approval, a question with a typed answer and an interrupt each closed the terminal's prompt. See [the Agent view card](agent-view.md#codex-daemon-card).

### Herdr event stream

`lazysh-agent herdr-events --session NAME [--protocol 1]` keeps one command channel open
and prints one JSON frame per line while a Herdr view is shown, so a pane's status change
reaches the app when it happens instead of at the next 5-second read of the tree. It finds
the running session `NAME` the way `herdr-focus-pane` does (`herdr session list --json`,
one exact match), reads `session.snapshot`, subscribes to Herdr's `events.subscribe` for
the status of every pane and for the lifecycle events a view of the tree follows, and reads
the snapshot again so a change between the two reads is a difference, not a gap. It ends when
its standard input closes (an SSH channel going away) or its output breaks. It starts no
server, sends no key, changes no Herdr state and writes nothing on the host.

| Frame | Fields | Meaning |
| --- | --- | --- |
| `hello` | `protocol`, `session` | First line, sent once the subscription runs: everything that happens after it is reported. A client that does not know `protocol` stops. |
| `status` | `paneId`, `workspaceId`, `status`, `agent`, `cwd` | A pane's agent status changed to `idle`, `working`, `blocked`, `done` or `unknown`. `agent` is the kind Herdr detects (`claude`, `codex`, ...) or `null`; `cwd` is the pane's directory or `null`. A repeated status sends nothing. |
| `changed` | none | Something the tree shows changed (a workspace, tab or pane was created, closed, moved, renamed or focused): read the tree once. At most four a second. |
| `heartbeat` | none | Sent after 5 s without another frame so a client can tell a quiet server from a dead channel. |
| `end` | `reason` | `disconnected` (Herdr closed the subscription) or `busy` (more than 20 resubscriptions in 10 s). The exit status is 0. |
| `unsupported` | `reason` | The only frame when this Herdr cannot stream: `events_subscribe` (it refuses `session.snapshot` or `events.subscribe`) or `too_many_panes` (more than 256 panes). The exit status is 0; the client keeps polling and asks again later. |

A frame never carries a pane title, the command running in the pane, a label, a token or any
screen text: it is built from the fields above only, so a title such as `rm -rf /` that
Herdr reports never leaves the host. A new, closed or moved pane resubscribes (Herdr takes one
subscription per pane); a pane that appeared while the stream was resubscribing is caught by
the second snapshot. Pane and workspace ids are checked against Herdr's exact public id
format. Only Herdr 0.9.5 has been run against it; a Herdr that does not know one of the requests answers
with an error, which is `unsupported`. A companion that predates the subcommand rejects it as a usage
error (exit status 2), which a client treats as "update the host companion" and answers by
polling the tree as before.

### Zellij event stream

`lazysh-agent zellij-events --session NAME` follows one Zellij session while a Terminal composer
reads it, so a pane switched inside Zellij is read again at once instead of at the next 5-second
read. It runs `zellij --session=NAME events --type pane_focused client_attached client_detached
session_renamed` and ends when its standard input closes. It reads only the line breaks of that
output and forwards nothing from it. Its frames are those of the
[Herdr event stream](#herdr-event-stream) without pane data: `hello` (the subscription runs),
`changed` (at most four a second), `heartbeat` (after 5 s without another frame), `end` (Zellij
ended the stream, for example when the session ended) and `unsupported` (Zellij ended before its
first event: before 0.46.0, which has no `events`, or no such session). A companion that predates
the subcommand rejects it as a usage error, and the client keeps its periodic read. Run against
Zellij 0.46.1.

## Other agents and scripts

Use the [generic lifecycle event protocol and storage reference](reference/companion-events.md) for schema, retention, WAL backups, filesystem admission and bounded syscall-observation evidence. For a reporting task, follow [configure the companion](how-to/configure-companion.md). Only configure hosts and agents you control.

## Read transcript records

Select a transcript file on the host and request a page:

```sh
lazysh-agent transcript --agent claude --path /absolute/path/session.jsonl --limit 50
lazysh-agent transcript --agent codex --path /absolute/path/rollout.jsonl --offset 0 --limit 50
```

The JSON response has `schemaVersion: 1`, `view: "record_stream"`, `agent`, `messages`, `nextOffset`, `hasMore`, and `truncated: false`. Pass `nextOffset` as the next request's `--offset`; it is a byte cursor at a complete JSONL boundary. A partial trailing record remains unread until its newline arrives, with `hasMore: false` so a client does not spin on an unchanged cursor. Refresh at the last cursor to see appended records. A truncated or replaced transcript should be reopened from offset zero; the cursor does not authenticate file identity or detect same-length rewrites.

Each message has an `id`, `role`, `blocks`, and optional `timestamp`, `parentId`, and `usage`. Block types are `text`, `thinking`, `tool_use`, `tool_result`, and `image`; tool IDs/names and plain text arguments/results are preserved. Markdown/code remain plain source for the client renderer. Images are placeholders, without following file paths or fetching URLs. Claude usage includes only recorded input/output/cache token counts, without fabricated remaining context or provider quotas. Codex includes public reasoning summaries, without hidden reasoning or encrypted content. A record type or role a reader does not know shows as an `unmapped` event labelled with that type alone, never its payload; a Pi, OMP, OmO or Senpi extension message marked `display` also carries its text. Unknown block types inside a known message are omitted rather than guessed, and known bookkeeping records are hidden. Transcript content can include prompts, commands, and secrets that the agent recorded; request only files you intend to expose to your authenticated SSH client.

An OpenCode active-branch assistant response failure can carry the optional `responseFailure` on a `text` block (`authentication`, `provider`, or `unknown`). The accompanying plain text remains a neutral fallback for older clients. Only recognized recorded error discriminators are classified; raw provider error objects, response bodies and headers are not emitted. A failed tool with unavailable structured details retains its `isError` result and a neutral placeholder.

The default view is an append-record browser. Claude sidechain, team, and meta records are omitted, but old branches/compaction records can still occur in file order. Pi and OMP use `--agent pi` or `--agent omp` with the same paging contract; their version-3 message/tool records are normalized, extension messages marked `display`, `!` shell commands, compaction and branch summaries show, and other state entries stay hidden. Custom extension entries, external blobs, branch navigation, and context compaction reconstruction for these agents remain terminal workflows. Prompts and stop/approval actions must use the original live terminal. Additional agent formats and live lifecycle verification remain tracked by [issue #5](https://github.com/mihazs/lazysh/issues/5).

The app's transcript view includes an editable **Draft for this terminal** composer. **Stage in terminal** (or Ctrl/Command-Enter after IME composition ends) moves the draft into the composer for that existing SSH terminal. Review the intended live agent pane there before using **Send** (or **Insert**, which puts the text on the input line without pressing Enter). Staging does not send a prompt, launch an agent, or establish that the manually selected transcript belongs to the current pane. Permissions, plans, questions and stop requests remain live-terminal actions until their exact runtime mapping is verified. **Open terminal** returns to that terminal without staging text.

Supported Chat views on an existing native tmux attachment also offer explicit
**Send to terminal** and **Request stop** after confirming the connected host,
tmux session/window and pane. Send accepts UTF-8 text up to 4 KiB plus Enter;
multiline text and tabs use the existing bounded tmux paste path. Request stop sends Escape. The running agent remains unverified, and a tmux
acknowledgement does not prove provider receipt or that a process stopped. Stage
remains the default and the fallback for other drafts, unsupported agents and multiplexers.
Already admitted input cannot be recalled by closing the view, and uncertainty
never causes an automatic resend. See the [destination and lifetime contract](chat-terminal-input.md). The closed 17-reader extension includes Hermes/OpenCode database-session selectors in confirmation authority; it does not establish a live agent or provider association.

### Claude recorded tool errors

Claude `tool_result` blocks preserve an explicit boolean `is_error` as optional
`isError` metadata in the existing schema-v1 response. The client labels `true`
as **Recorded tool error**, retaining the original output and tool ID. Explicit
`false` is preserved without inventing a completion badge; missing, null and
non-boolean flags remain unknown. Optional missing content produces an empty
result, not fabricated output. This applies to record paging and current-branch
snapshots/following, and does not establish a current failure, approval or retry
action. Other adapters do not gain this metadata from similarly named fields.

Primary provenance: Anthropic's Agent SDK Python commit
[`0e89b298e771259378a6cd3734e00d323dff5703`](https://github.com/anthropics/claude-agent-sdk-python/tree/0e89b298e771259378a6cd3734e00d323dff5703),
[`types.py:1218–1223`](https://github.com/anthropics/claude-agent-sdk-python/blob/0e89b298e771259378a6cd3734e00d323dff5703/src/claude_agent_sdk/types.py#L1218)
defines optional result content and error flag;
[`message_parser.py:115–120`](https://github.com/anthropics/claude-agent-sdk-python/blob/0e89b298e771259378a6cd3734e00d323dff5703/src/claude_agent_sdk/_internal/message_parser.py#L115)
reads them from Claude CLI user-message content. The official
[tool-result error contract](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)
defines `true` as an execution error. Native and browser fixtures are synthetic;
no Claude CLI, private transcript, provider account or physical mobile WebView
was used to verify this slice.

### Snapshot file identity

Claude and Grok conversation captures, bounded JSON exports, jcode snapshots and
journals, Antigravity step reads, and Codex usage windows retain a handle to the
initially opened file until their pathname checks finish. Unix compares device
and inode. Windows compares the volume serial number and 128-bit file ID from
[`GetFileInformationByHandleEx(FileIdInfo)`](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getfileinformationbyhandleex),
as specified by Microsoft's
[`FILE_ID_INFO` contract](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info).
These identity checks reject replacement even when content, size and modification
time match. A Windows identity API/filesystem error fails the read without a
metadata-only fallback; platforms other than Unix and Windows return
`TranscriptIdentityUnsupported` for these readers. Existing owner/no-follow
admission and each reader's length, time and output bounds still apply.

This is a per-read check, not a lock, an atomic content snapshot, a persistent
source receipt or a live-terminal binding. Same-file rewrites that restore all
observed bytes/metadata, and changes after the last observation, remain outside
its guarantee. Legacy append Records and the separate Unix-only Grok `g1`
checkpoint contract are unchanged.

### Pi recorded tool errors

Pi Records preserve an explicit boolean `message.isError` on `toolResult`
messages as optional `isError` metadata on the normalized tool-result block.
Only `true` adds the existing **Recorded tool error** label; explicit `false`
does not invent a success/completion badge. Missing, null and non-boolean flags
remain unknown. Original output, tool ID/name, parent links, usage and record
cursor semantics are retained, including empty recorded results. This is a
recorded outcome, not current working state, an approval, or a retry action.
OMP and OmO remain unchanged despite sharing the message normalizer.

Primary pinned evidence: Pi commit
[`85c2ee3e761e4fc4f901ff0ed584fb2465aa552e`](https://github.com/badlogic/pi-mono/tree/85c2ee3e761e4fc4f901ff0ed584fb2465aa552e),
[`ToolResultMessage`](https://github.com/badlogic/pi-mono/blob/85c2ee3e761e4fc4f901ff0ed584fb2465aa552e/packages/ai/src/types.ts#L605)
defines `isError: boolean`; the
[`message` entry writer](https://github.com/badlogic/pi-mono/blob/85c2ee3e761e4fc4f901ff0ed584fb2465aa552e/packages/coding-agent/src/core/session-manager.ts#L1130)
retains that message, and
[`_persist`](https://github.com/badlogic/pi-mono/blob/85c2ee3e761e4fc4f901ff0ed584fb2465aa552e/packages/coding-agent/src/core/session-manager.ts#L1090)
serializes the full entry. Native/component fixtures are synthetic; installed
Pi compatibility, provider execution and physical WebView behavior are not
established by these tests.

### Plan and question cards and turn state

Recognized tool calls carry an optional display-only `card` on the normalized `tool_use` block. The raw tool text is unchanged:

- `{"kind":"plan","entries":[{"text","status"}],"explanation"?}`. Sources are Claude `TodoWrite`, Codex `update_plan` and OpenCode `todowrite`. Status is `pending`, `in_progress` or `completed`, and OpenCode can also report `cancelled`.
- `{"kind":"proposed_plan","text"}`, from Claude `ExitPlanMode`. A Codex plan-mode `Plan` item keeps its text block and carries `{"kind":"proposed_plan"}` with no text.
- `{"kind":"question","questions":[{"question","header"?,"options":[{"label","description"?}],"multiple"}]}`. Sources are Claude `AskUserQuestion`, Codex `request_user_input` and OpenCode `question`.

Inputs that do not match these shapes exactly get no card. Cards never contain answers. The client shows a question as answered only when the loaded transcript holds its tool result. It never selects an option: the user answers in the terminal.

Conversation (`active_branch`) responses for Claude, Codex and OpenCode V1 can include `activity`. Its value is `working`, `waiting` (an unanswered question or plan approval), `idle` or `stopped`, derived from recorded records:

- Claude: `system/turn_duration` under the leaf, the leaf record's type and `stop_reason`.
- Codex: `task_started`, `task_complete` and `turn_aborted`, plus `request_user_input` calls that have no output yet.
- OpenCode V1: the latest message's `time.completed`, `finish` and `MessageAbortedError`, plus a running `question` part.

When `activity` is absent, the state is unknown. Records pages never carry it. A crashed agent can leave a recorded turn reading `working`. Provenance and sample shapes are in `apps/agent/tests/fixtures/interaction-cards/README.md`.

Claude conversation responses can also include `work`: the sub-agents, background commands and monitors the conversation recorded, read from the whole active branch and not only from the returned messages. Each item is `{id, kind, title, state, events[], subtitle?, command?, taskId?, startedAt?, endedAt?, last?, summary?, timeoutMs?, tokens?, durationMs?, childPath?}` with `kind` `agent`, `shell`, `monitor` or `workflow` and `state` `running`, `done`, `failed`, `stopped` or `unknown`. `id` is the `tool_use` id of the launching call (an `Agent` or `Task` call, a `Bash` call with `run_in_background` or one moved to the background, a `Monitor`, a `Workflow`), so a client can show the task where its call is. When the session directory holds the sub-agent's own files, `<session>/subagents/agent-<id>.jsonl` and `agent-<id>.meta.json` (`toolUseId`, `finished`), the item also carries `childPath`, the absolute path of that conversation, which `transcript --view conversation --path` reads like any other (its records are all sidechain records, and a file made only of them is read as its own main branch); `taskId` is the `<id>`, `last` the last line the sub-agent said, and `finished: true` with no recorded end reads as `done`. Ids that are not plain identifiers, oversized or non-JSON meta files and files not owned by the user are skipped. The state comes only from records:

- a `Bash` call without `run_in_background` is not background work, unless its result says Claude Code moved it to the background itself (`Command did not complete within its 600s timeout and was moved to the background (ID: …)`, `… (ID: …) after running for 180s` in a sub-agent, or `… (ID: …) so that a message that arrived while it was running can reach you`): that call is then a `shell` that is `running` from the call, with the `ID` as its `taskId`, like an explicit background shell (the TUI counts it too);
- a task is `running` from its launch; a launch result such as `Async agent launched`, `Command running in background with ID: …` or `Monitor started (task …)` gives its `taskId` and does not end it; a monitor's `expires in 1h 5m 3s` in that result sets its `timeoutMs` (it wins over the call's `timeout_ms`; a persistent monitor has none);
- a synchronous call ends with its result (`done`, or `failed` when the result is an error);
- a `<task-notification>` record (a `user` message, or an `attachment` record of type `queued_command` whose `prompt` is the notice, which is how Claude Code writes one that arrives while a turn runs and every one in a sub-agent's file) ends the task it names by `tool-use-id` or `task-id` (`completed` is `done`, `failed`, `killed`/`stopped`/`cancelled` is `stopped`, any other status is `unknown`); a notice with an `<event>` and no status only adds to `events` (a monitor line), except a monitor's `[Monitor expired …]` event, which ends it as `done` (Claude Code writes it at the monitor's deadline);
- a notice's `<usage>` gives a finished sub-agent's `tokens` (`subagent_tokens`) and `durationMs`; a `Workflow` call never ends at its launch result, only at its notice;
- a successful `TaskStop` result ends the task whose id it names as `stopped`.
- a `shell` or `monitor` that a bound sub-agent started, read from its own file, with no recorded end is `running` in the parent's list too, as `subagent:<agent id>:<tool_use id>`, also after the sub-agent finished (Claude Code keeps counting such a task, for example a `pgrep -f` wait loop that matches itself); its ended tasks are not listed there ([#3932](https://github.com/mihazs/lazysh/issues/3932)).

The companion never decides that an old launch is dead: a task with no recorded end stays `running` and carries `startedAt` and `timeoutMs`, and the client shows it as not confirmed once it is older than it could run. A turn that ended while `turn_duration.pendingBackgroundAgentCount` is above zero reads `working` in `activity`. OpenCode conversations report the sub-agents of their `task` tool calls as `kind` `agent` items: `title` is the call's `description`, `subtitle` its `subagent_type`, `taskId` the background task id (`metadata.backgroundTaskId`) or else the child session id, and the state comes from the call (`pending` and `running` are `running`, `completed` is `done`, `error` is `failed`). A background `task` (one that carries `backgroundTaskId` or `run_in_background`) completes at its launch and stays `running` until a `background_output` call for it reports `Status: completed` (or `error`, `failed`, `cancelled`) or a user message with the `[BACKGROUND TASK COMPLETED]` marker lists it under `**Completed:**`. OpenCode records no shell or monitor tasks, so it has no other kinds; the child session is not opened. Codex conversations report the sub-agents of `SubAgentActivity` items as `agent` items (`id` is the sub-agent's thread id): `started` launches one, `completed` or the `FINAL_ANSWER` `agent_message` the sub-agent sends its parent ends it (`last` is the first line of that answer), `interrupted` stops a running one (`stopped`; a finished one stays as it ended) and `interacted` changes nothing. A row also carries `subtitle` (the nickname and role, `Bacon (reviewer)`) and `childPath` when the sub-agent's own rollout is found: Codex writes it as `rollout-<time>-<thread>.jsonl` beside the parent's, so the companion lists the `sessions/YYYY/MM/DD` directories from the parent's day on (at most 50,000 entries), and takes a file only when its name ends in the sub-agent's thread id, it is a plain file the user owns (no symlink), exactly one such file exists, and its `session_meta` has that `id` and `source.subagent.thread_spawn.parent_thread_id` equal to the conversation's thread (or the thread it was forked from, or its `session_id`); the nickname and role come from that `thread_spawn`. `childPath` is read like any other Codex rollout (`transcript --agent codex --view conversation --path`), which skips the parent's history the sub-agent forked from (`subagent_history_start_ordinal`) and shows only its own messages, and the Codex home must be the one the parent is in. Rollouts under `archived_sessions` are not searched, and a rollout that appears after the parent was last read is found on the parent's next change. The same items are event lines in the Codex conversation ([#4358](https://github.com/mihazs/lazysh/issues/4358); they were tool cards folded into the turn's activity row before). A line is a `role: "event"` message `{kind, text, detail?}` of one of eight kinds, in the exact and the indexed projections, and the client keeps it in the turn it came in instead of starting a turn or folding it. `text` is the sub-agent's path (`/root/auth_review`) and `detail` what it said or reported:

| Kind | Record | `text` and `detail` |
| --- | --- | --- |
| `subAgentStarted` | `SubAgentActivity` `started`; `spawn_agent` call; `CollabAgentToolCall` `spawnAgent` | path (or the `task_name` the call gave when no item was written; 52 of 204 recorded calls have an item); `detail` is the model and effort |
| `subAgentAsked` | `SubAgentActivity` `interacted`; `send_message` and `followup_task` calls (a `followup_task` has no item in the recorded rollouts); `CollabAgentToolCall` `sendInput`, `sendMessage`, `resumeAgent` | path or the call's `target` |
| `subAgentAnswered` | `agent_message` `response_item` with `Message Type: FINAL_ANSWER` | author path; `detail` is its payload when it is readable text (1,061 of the recorded ones are; the rest are ciphertext and have none) |
| `subAgentSaid` | any other `agent_message` from a sub-agent to its parent or a sibling (`MESSAGE`, `NEW_TASK`; the recorded ones carry only ciphertext) | author path, no detail |
| `subAgentCompleted` | `SubAgentActivity` `completed` | path |
| `subAgentStopped` | `SubAgentActivity` `interrupted`; `interrupt_agent` and `close_agent` calls; `CollabAgentToolCall` `closeAgent` | path or `target` |
| `subAgentWaited` | `wait_agent` call, `CollabAgentToolCall` `wait`, and the call's `function_call_output` (`{"message":"Wait completed.","timed_out":false}`) | `text` is the message Codex gave (`Wait timed out.`); the per-agent states of an app-server item are in `detail` |
| `subAgentStatus` | `list_agents` call and its `function_call_output` `{"agents":[{"agent_name","agent_status"}]}` | `detail` has one `name: status` line per agent, and the first line of what a finished one answered, at most 32 |

A call and the item or output of the same call id are one line (the id is the call id; the later record replaces the earlier one in its place). An output is read only when its call is already a line of the turn, so no other tool's output is taken for a wait. Mail an agent sends to one below it (the parent's `NEW_TASK` or `MESSAGE` to a sub-agent) adds nothing, because its call is the line. `function_call` records count only in the `collaboration` namespace. When the sub-agent's own rollout is found (the rule of `childPath` above), `text` is `<nickname> (<role>) · <path>`, the thread being known from the line's item or from another line of the page with the same path; otherwise it stays the path. Codex encrypts the text of every `spawn_agent`, `send_message` and `followup_task` call and of every non-final sub-agent message on disk (every one of 4,000 recorded calls and 4,640 recorded mails), so a line never shows what was asked; text that begins with `gAAAA` is never shown. Shapes checked on 305 recorded Codex 0.149 to 0.174 rollouts (December 2026): 6,089 `agent_message`, 5,193 `SubAgentActivity` (4,259 `interacted`, 881 `completed`, 52 `started`, none `interrupted`), 1,801 `CollabAgentToolCall`, all `wait` with empty `receiver_thread_ids`, `receiver_agents` and `agents_states`, so the per-agent lines of that item are read from the app-server shape and not yet seen on disk; 3,737 `send_message`, 1,086 `followup_task`, 2,182 `wait_agent`, 204 `spawn_agent` and 204 `list_agents` calls; no `interrupt_agent`, `close_agent`, `subagent_notification` or `collab_*` event was recorded, so those are read as documented by Codex and unverified. The fixture is `apps/agent/tests/fixtures/codex-sub-agents.jsonl` (redacted, synthetic ids and text). Gemini CLI reports `agent` and `shell` items from its own calls (see Gemini CLI conversations). Codex background terminals are not listed: a Codex `CommandExecution` item is written when the command ends and never while it runs (checked on 300 recorded sessions: every item is `unified_exec_startup` with status `completed` or `failed`), so a terminal still running leaves no record and nothing is guessed. Grok Build reports `agent` rows from its `subagent_spawned` and `subagent_finished` records (checked against a recorded 1.0.116 run) and rows for background commands from `task_backgrounded` and `task_completed`. Items are capped at 100 and `events` at 50 lines. Test fixtures are synthetic: `apps/agent/tests/work_tasks.rs` and, for OpenCode, `apps/agent/tests/opencode_conversation.rs`.

A `Workflow` call (a Claude Code dynamic workflow: a script that runs many sub-agents in phases) is an item of `kind` `workflow`: `title` is the `name` of the script's `export const meta`, `taskId` the task id and `runId` the `wf_…` id read from the launch result. Claude Code records the run outside the conversation, in `<session>/workflows/<runId>.json` (`workflowName`, `status`, `phases[{title}]`, `workflowProgress` with one `workflow_agent` per agent, `totalTokens`, `totalToolCalls`) and `<session>/subagents/workflows/<runId>/journal.jsonl` (`launched`, `started{agentId,label,phase}`, `result{agentId}`, `failed{agentId}`) next to one `agent-<id>.jsonl` per agent. From them the item carries `workflow: {name?, phases[{title,state}], agents[{agentId,label,state,phase?,tokens?,toolCalls?,durationMs?,last?,childPath?}], totals{agents,tokens,toolCalls}}`. An agent is `running` from its journal `started` until its `result` or `failed`; once the summary file records the workflow as finished (`completed`, `killed`, `failed`), an agent with no recorded end is `unknown`, and the item itself takes the workflow's end state (`done`, `stopped`, `failed`) when the conversation has not recorded one. Claude Code writes the summary file only when a run ends, so an agent it does not cover takes `tokens` (the context and output tokens of its latest response) and `toolCalls` from its own `agent-<id>.jsonl`, read within 16 MiB per run, running agents first. A phase is `running` while one of its agents is, `failed`/`unknown` when one is, `pending` while it has no agents and `done` otherwise. Ids that are not plain identifiers are skipped, and the files are read with a size cap (4 MiB summary, 2 MiB journal) and at most 200 agents. This is Claude Code's own, not a public, format: unknown fields are ignored, and nothing is shown for a run whose files are absent or unreadable. Fixtures are synthetic (`apps/agent/tests/work_tasks.rs`); the shapes were checked against real runs.

Claude conversation messages can also have `role` `event`: a harness record the view shows as one muted line, `{id, role:"event", blocks:[], event:{kind, text, detail?}, timestamp?}`. The kinds, with the record each comes from, are `goal` (`goal_status` with `sentinel`, text is the condition), `goalMet` (`goal_status` with `met`, detail is the reason), `planMode` (`plan_mode` of the main agent, `plan_mode_reentry`), `planModeExit`, `recap` (`system/away_summary`), the hook, skill and loaded-file lines `hookMessage`, `hookFailed`, `hookProblem`, `hookStopped`, `hookTimedOut`, `hookAllowed`, `hookDenied`, `skillsLoaded`, `skillsAvailable`, `skillsRestored`, `memoryLoaded`, `fileRead`, `folderListed` and `fileReferenced` (text is the hook, skills or file, detail the hook's words; [the record behind each](reference/agent-activity-records/README.md); the client keeps them in the turn they came in, and one that follows the answer stays below it), `mcpFailed` and `mcpSignIn` (`deferred_tools_delta` whose `failedMcpServers` or `needsAuthMcpServers` lists a server: text is the server names, and a record with both is one `mcpFailed` whose optional `signIn` names the servers waiting for sign-in; only names leave the host, never the recorded error, and `pendingMcpServers` adds nothing, so a healthy startup is quiet. Claude Code restates the lists, for example after a compaction, and each statement is a line. The client keeps these lines in their turn. A session that records no `deferred_tools_delta`, such as one with tool search off, gets none. Grok Build conversation pages carry the same two kinds, one line per server, from the `mcp_server_failed` records of the sibling `events.jsonl` (`error_type` `auth_required` is `mcpSignIn`), placed before the first reply that follows that start; Kimi Code records pages carry `mcpFailed` from `mcp.server_failed`), and `unmapped` (a record of a type or `system` subtype the adapter does not map and that is not known housekeeping: text is its label, `type` or `system/subtype`, and detail is its own text from `content`, `text`, `message`, `summary` or `title`, clipped; Claude conversation pages, and Gemini CLI pages for a recorded message of a `type` other than `user`, `gemini`, `info`, `warning` and `error`, where the text is that type and the detail is only its `displayContent`, never its raw `content`; Codex conversation pages, for a top-level record or `event_msg` of a type that is neither mapped nor housekeeping (`token_count`, `turn_context`, streaming deltas and the like), where the text is that type and there is no detail; Grok Build conversation pages, for a standard `session/update` tag the reader does not map, where the text is that tag and there is no detail (an unknown `_x.ai/session/update` event still fails the conversation, since it could rewind the timeline); and OpenCode pages, conversation and records, for a part type or V2 message role the adapter does not map, where the text is that type or role and there is no detail, so its prompt and private fields never leave the host; and GitHub Copilot CLI records pages, for a non-ephemeral record of a type that is neither mapped nor bookkeeping (`session.*` other than `session.error`, `session.warning` and `session.info`, `hook.*`, `subagent.*`, `system.*`, `skill.*`, `assistant.turn_*`, `assistant.usage`, `assistant.intent` and `tool.*`), where the text is that type and there is no detail). Hook successes, the first skill listing, tool listings, environment wrappers, repeated unmet `goal_status` checks and a sub-agent's plan-mode reminders produce no message. Codex conversation pages carry `goal` and `goalMet` from `thread_goal_updated` (status `active` and `complete`; a repeat of the same objective and status is one line) and `compacted` from `compacted` records, and OpenCode pages carry `compacted` from a V1 `compaction` part (a user message holding only that part) or a V2 `compaction` message. OpenCode's step markers and `patch` parts (a list of file names) produce no message. Records view pages carry only `unmapped` lines and, for Copilot CLI, the `subAgentCompleted` and `subAgentFailed` lines of a background sub-agent's `system.notification`. Codex conversation pages also carry the eight `subAgent*` kinds of the sub-agent lines (see the `SubAgentActivity` paragraph above); unlike the others they do not start a turn in the client. Provenance: `apps/agent/tests/fixtures/claude-events.jsonl` (synthetic, in the recorded shapes) and `apps/agent/tests/claude_events.rs`.

### Reading the whole session

`transcript --view conversation` and `herdr-conversation` read the newest `--limit` messages of the recorded branch by default. They also accept one of `--before MESSAGE_ID`, `--after MESSAGE_ID` or `--from-start` (mutually exclusive, and only with the conversation view), which cut the same branch at a message `id` instead: the messages just before or after it, or the first ones. A page is still at most `--limit` messages and 512 KiB, in order, oldest first. `truncated: true` says older messages exist before the page and `hasNewer: true` (absent when false) says newer ones exist after it, so a reader walks to either end by passing the first or last `id` it holds back in. An `id` that is not on the branch is an error, not a different page. The projection runs on every request, bounded by the same snapshot limits as before (16 MiB; up to 100,000 records for Claude, Codex and OpenCode rows, which used to stop at 10,000), so no cursor lives on the host. A Claude Code or Codex conversation record, and an OpenCode part, may be as long as the snapshot (a whole command, a tool result or a compaction's replaced history is one line or one value); a block's text longer than 256 KiB, or one that would take its message past the page budget, is cut at a character boundary with a note of how many bytes are left out, never refused. A compaction boundary whose `logicalParentUuid` names a record after it, which Claude Code has written, starts the chain instead of making the session a loop; a loop through `parentUuid` still fails. A Claude Code file over 16 MiB, read by `--path` or selected by a session id (`herdr-conversation`, `transcript-watch --session-id`), is not projected whole: the newest page is read from a bounded suffix of the file, together with the queue, permission-mode, cost and worktree records before it and the records before it that start, end or stop background work (sub-agents, shells, monitors and workflows), so `work` still lists a task launched before the suffix (it does not follow `parentUuid` there, so work of an abandoned branch stays listed), and an older or newer page reads the suffix it needs. Any other conversation over the size or record bound, and a Claude file whose records or index exceed theirs, still fails with the class `TooLarge`, and the Agent view says it is too large to open there and leaves it to the terminal. It works for Claude Code (across compactions), Codex and OpenCode; the Agent view holds at most 400 messages at a time and reads the rest back on demand. A companion that predates these flags rejects them with an unexpected-argument error, and the Agent view then keeps what it has loaded and asks you to update the companion.

For Codex, `--allow-large-history` on `transcript --view conversation`, `herdr-conversation`, or `transcript-watch` opts into a bounded index of the full recorded lineage. The index preserves turn order, rollbacks and normal before/after paging; its message index retains record locations and identifiers rather than conversation text, separately derives bounded session and work metadata, and verifies captured sources and each reread record. The indexed reader can page through more than 100,000 raw records. Its bounds are 1 GiB of source files in total, 16 sources, 16 MiB per record, 32 MiB of index metadata and 16 MiB of derived-state metadata. Exceeding a bound reports `TooLarge`. Each refresh may reread the captured sources. Without the flag the existing 16 MiB source limit remains; the app retries without the flag when it detects an older companion.

### Session facts

Conversation (`active_branch`) responses for Claude Code and Codex can also include a `session` object (additive to schema 1; older clients ignore it, and a client that gets none draws nothing). Every field is optional and absent means unknown, never zero:

| Field | Claude Code | Codex |
| --- | --- | --- |
| `model` | `message.model` of the newest main-chain assistant record, or the model a later `/model` printed | `model` of the newest `turn_context` or `thread_settings_applied.thread_settings` (a `/model` change, recorded at once) |
| `mode` | latest `permission-mode` record or prompt `permissionMode` (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`) | `collaboration_mode.mode` of the latest `turn_context` or `thread_settings_applied` (`default`, `plan`) |
| `effort` | `effort` of the newest assistant record, or the level a later `/effort` or `/model` printed | `effort` of the latest `turn_context` (`collaboration_mode.settings.reasoning_effort` before 0.174) or `thread_settings.reasoning_effort` of a later `thread_settings_applied` |
| `approval`, `sandbox` | not recorded | `approval_policy` of the latest `turn_context` or `thread_settings_applied`, with `sandbox_policy.type` or `active_permission_profile.id` |
| `folder` | last component of `cwd` of the newest main-chain record that has one | last component of `turn_context.cwd`, else of `session_meta.cwd` |
| `branch` | `gitBranch` of the newest main-chain record that has one | `session_meta.git.branch` |
| `worktree` | `worktreeSession.worktreeName` of the latest `worktree-state` record (absent outside a Claude Code worktree) | not recorded |
| `usage.usedTokens` | input, cache-read, cache-write and output tokens of the newest assistant record | `last_token_usage.total_tokens` of the latest `token_count` event |
| `usage.limitTokens` | not recorded, so context left is not computed | `model_context_window` |
| `cost.usd` | `totalCostUSD` of the latest `cost-state` record | not recorded |
| `rateLimits[]` | not recorded | `primary` and `secondary` `used_percent`, `window_minutes`, `resets_at` of the latest `token_count` event |

Only bounded identifiers, names and numbers are copied; the folder is the last path component, never the full path. The values are what the agent last wrote, not a live reading. The `session` object carries no per-field timestamp; the Agent view treats it as current as of the page it arrived with.

### Session info

Claude Code conversation responses can also carry `session.info`, what the session has loaded, for the Agent view's **Session info** sheet. It is read from the attachment records in file order, so a later record replaces or extends an earlier one; a sidechain's records are ignored. Every list is omitted when nothing was recorded, and only bounded names are copied (never instruction text, skill descriptions, error messages or full paths):

| Field | Source |
| --- | --- |
| `mcp[{name,state,toolCount?}]` | server names from `mcp_instructions_delta` (`addedNames`, `removedNames`); `state` is `failed` or `pending` while the latest `deferred_tools_delta` lists the server in `failedMcpServers` or `pendingMcpServers`, else `connected`; `toolCount` counts the server's `mcp__<server>__*` names in `deferred_tools_delta` and `deferred_tools_record`, and is absent when none were recorded or the server is not connected |
| `skills[]` | `skill_listing.names` (an `isInitial` listing replaces the earlier ones) and `invoked_skills` |
| `agents[]` | `agent_listing_delta` (`addedTypes`, `removedTypes`; `isInitial` resets) |
| `instructionFiles[{name,kind?}]` | the latest `instructions` record and any `nested_memory` records: the folder and file name (`app/CLAUDE.md`) and the kind (`User`, `Project`) |

Codex rollouts record no equivalent, so Codex pages have no `info`. `session.info` rides in the same `session` object as the other facts (and in the same watch frames), so a client or companion that does not know it ignores it.

### Models an agent can use

`lazysh-agent models --agent KIND [--pane-id PANE] [--server tmux:LABEL] [--session-id ID]` prints the models an agent offers on this host and whether this pane can switch one; `lazysh-agent set-model --agent KIND --pane-id PANE [--server tmux:LABEL] [--session-id ID] --model ID [--effort ID]` switches one session ([#2236](https://github.com/mihazs/lazysh/issues/2236), [#3925](https://github.com/mihazs/lazysh/issues/3925)). `PANE` is the pane as the agent's hook report names it: a tmux pane id such as `%7` (with `--server tmux:LABEL` for a named tmux server), `zellij:SESSION:N` or `herdr:SESSION:PANE` (these two name their own session and take no `--server`). `KIND` is `claude`, `codex`, `opencode`, `antigravity`, `gemini`, `grok`, `cline`, `copilot`, `kimi`, `droid`, `cursor`, `amp` or `pi`; one with no verified mechanism answers an empty list with `capability.readOnly: "agent_cannot_switch"`, so a client degrades instead of failing. The list is `{schemaVersion: 1, agent, source, fetchedAt?, models: [{id, name, description, section: "main"|"more", defaultEffort, efforts: [{id, name?, description}]}], capability: {version, canModel, canEffort, midTurn, mechanism, readOnly?}, reason?, actions: {listModels, setModel, setEffort}}`. Effort is always per model. `current: {model, effort?}` is what an agent's own settings name when it reports no session (Cline: `providers.json` of the last used provider, found the way the CLI finds it; `reason` is `ProviderSettingsMissing` or `NoConfiguredModel` without it); it is configured, not proof of the running session, and never carries a credential. `capability.readOnly` is one of `agent_cannot_switch`, `no_input_path` (no pane id, an rmux server, a Zellij pane that is gone or is not a terminal pane, or a pane the companion cannot type into), `unsupported_version` and `catalog_missing`; a client adds `companion_too_old` when the subcommand is unknown. `set-model` answers `{schemaVersion: 1, result: "applied"|"queued"|"refused", reason?, observed?: {model, effort?}}` and exits 0 for every answer; it takes only ids from the list, never keys or text, checks them against a fresh list first (`unknown_model`, `unsupported_effort`) and says `applied` only after reading the value back (`not_confirmed`, `dialog_closed`, `pane_busy`, `timeout` otherwise). `--effort` needs `--model`. Gemini CLI (tmux only) has no list on disk: `models --agent gemini` opens its `/model` dialog in the pane, reads Auto and the Manual ids, and closes it again, so it needs an idle pane and otherwise exits with `PaneBusy` (or `ModelDialogUnreadable` when the screen is not the observed 0.72.0 layout); its models have no efforts, `capability.canEffort` is false and `set-model --effort` is refused with `unsupported_effort`. `auto` is the model id of its Auto row.

Antigravity's list is `agy models` (`agy` from the host's `PATH`, else `~/.local/bin`, at most 20 seconds and 64 KiB). Ids that differ only in an effort suffix (`-none`, `-low`, `-medium`, `-high`, `-xhigh`, `-max`) are one model with those `efforts`; the `id<TAB>name` lines are the only thing read. `agy --version` must be 1.6.4 or a later 1.x (`unsupported_version` otherwise), and a missing `agy` or an empty list is `catalog_missing`. `set-model` needs a pane whose last line is `? for shortcuts` (an empty prompt; a draft, a turn or an open dialog is `pane_busy`), types `/model <id>` with the listed id of the model and level (the weakest level when `--effort` is absent), presses Enter and says `applied` only when `Model set to <name>` or `Model already set to <name>` is printed under the command ([#3928](https://github.com/mihazs/lazysh/issues/3928)). `agy` saves the pick in `antigravity-cli/settings.json`, so it is also the default of new sessions.

Kimi Code and Pi ([#5398](https://github.com/mihazs/lazysh/issues/5398)) have no hook report while idle, so the app names the pane itself (tmux, Zellij or Herdr) and the companion proves it by the screen: nothing is typed unless the pane shows that agent's own prompt box, empty, with no turn running and no dialog open. Any other screen, another program included, is `pane_busy` (`PaneBusy` for `models`). `models` opens the agent's own `/model` dialog, reads it and closes it; an id is `provider/name` with spaces and `%` percent-encoded, `current` is what the dialog marks, and at most 64 models are listed. **Kimi Code** (observed on 2.11.0): every model carries the thinking levels its row shows (none when there is only one choice), a switch moves with Up, Down, Left and Right and presses `Alt+S` (session only; Enter, which saves the default, is never pressed inside the dialog) and is `applied` when the footer names the model and level. A pane too narrow to draw every level offers only the ones on screen. Zellij gets `Alt+S` as the kitty keyboard protocol's bytes, because `send-keys "Alt s"` did not reach Kimi Code there. **Pi** (observed on 1.11.0): only the current model carries levels, read from `/thinking`, because Pi shows no other model's; open the picker again after a switch to see the new model's. Enter is pressed in `/model` and `/thinking` only while the dialog offers `Ctrl+S` to save the default, which is never pressed, and the answer is read from the `Model:` or `Thinking level:` line or the footer. Neither switch writes `config.toml` or `settings.json`.

Codex's list comes from the agent's own `models_cache.json` (under `CODEX_HOME`, default `~/.codex`): the entries it marks `list`, in its priority order, each with its name, one-line description, default effort and the effort levels it supports. Hidden entries are left out. The file must be at most 4 MiB, with at most 64 listed models, 16 levels each and text without control characters; anything else is an error, not a partial list. A host where Codex never ran answers an empty list with reason `ModelCacheMissing` and `capability.readOnly: "catalog_missing"`. A switch drives the `/model` dialogs of a tmux pane ([#3926](https://github.com/mihazs/lazysh/issues/3926)) through the same closed key set as Claude Code (the fixed text `/model`, Enter, Down, Escape, `s` and Ctrl-U): it needs the prompt box empty and no turn running (`pane_busy` otherwise), types `/model`, waits for the slash menu and a moment more (an Enter right behind the typed text is taken for a paste), moves the highlight down, wrapping, to the model by its name and presses Enter, moves to the level by its name (`xhigh` is "Extra high"; Max and Ultra are behind the "More reasoning…" row, whose Enter opens them), and presses `s` only on a footer that offers `s session`. It never presses Enter on a level: that writes the default into `config.toml` (observed on 0.174.0). It says `applied` only when the screen shows `Model changed to <id> <effort> for this session only` with the id and level asked for; a line without those words, or another id, is `not_confirmed`. A change always names a level (the model's default when `--effort` is absent), because the dialog asks for one after every model, and a model with fewer than two levels is `unsupported_effort`. Escape is only sent into an open dialog. The running version is the `cli_version` of the first record of the session's `sessions/YYYY/MM/DD/rollout-*-<--session-id>.jsonl`; Codex 0.174 is the line the dialogs were observed on, so another line is `unsupported_version` and a session whose rollout is not found is tried anyway, failing closed on the dialog. Zellij, Herdr and a terminal with no multiplexer have no input path yet (`no_input_path`).

Claude Code's list comes from its own model catalog, the newest `cache/model-catalog/*-cc.json` under `CLAUDE_CONFIG_DIR` (default `~/.claude`) with `version: 2`: each model's id, name, description, section (`main`, or the overflow "More models" as `more`), the effort levels of its `thinking.effort_options` (none for a model without them) and its default effort. A file over 1 MiB, a damaged one or one of another version is not used (`catalog_missing`, or `unsupported_version` when every file has another version), a model whose text has a control character is dropped, and a model whose `min_claude_code_version` is above the running version is left out. The running version is read from the `sessions/<pid>.json` record whose `sessionId` is `--session-id`; Claude Code 2.1 is the line the dialog was observed on, so another line is `unsupported_version` until it is checked. A switch drives the `/model` dialog of a tmux, Zellij or Herdr pane the way a person does and only through a closed key set (the fixed text `/model` and Enter, Down, Left, Right, Escape, `s`, and Ctrl-U to clear the line when the dialog did not open): it needs the prompt box empty and no turn running (`pane_busy` otherwise, so a draft is never typed into), moves the highlight to the model by its name (opening "More models" in place when it is there), moves the effort with Left and Right, presses `s` ("use this session only") and reads the answer, `Set model to ... for this session only` or `Kept model as ...`, and the effort from it or from the effort indicator, off the screen. It never types `/model <id>` or `/effort <level>` and never presses Enter inside the dialog: both write the saved default in `~/.claude/settings.json` (observed on 2.1.326). `midTurn` is `refuse`; the client holds a change asked mid-turn until the turn ends. The keys and the screen go through the multiplexer's own tool on the host (`mechanism` stays `tmuxModelDialog`, a name from before the others): tmux `send-keys` and `capture-pane`; Zellij `zellij --session=NAME action send-keys`, `write-chars` and `dump-screen --pane-id terminal_N` (Zellij answers success for a pane that is gone or a plugin pane, so the pane list, `list-panes --json`, must show a live terminal pane first); Herdr `herdr --session=NAME pane send-keys`, `send-text` and `read --source visible`. Every key is one of the closed set, whatever the multiplexer. rmux and a terminal with no multiplexer (lazysh's own terminal, whose bytes only the app can write) have no input path (`no_input_path`).

`lazysh-agent open-codex-thread --pane-id PANE [--server tmux:LABEL] [--session-id ID] --thread THREAD` shows one sub-agent of a Codex session in that pane's terminal ([#4157](https://github.com/mihazs/lazysh/issues/4157)), the way a person does it in the TUI: Codex 0.174.0 opens the list of the session's threads with `/subagents` (`/agent` is not that: it opens the agent command center, so it is never typed), prints one row per thread (`Main [default]`, and each sub-agent by its path) with the thread's id, and shows the highlighted thread on Enter, after which its prompt reads "Viewing sub-agent - direct input is disabled". `THREAD` is the id of a work row of the conversation (the `id` of an `agent` item) and must be a lowercase hyphenated UUID; it is matched against the ids the list prints, never by position or name, so a thread the list does not name is `unknown_thread` and nothing is chosen. The keys are a closed set (the literal `/subagents`, Enter, Up, Down, Escape and Ctrl-U, the last only to clear the typed command when the slash menu never offered it), typed through tmux, Zellij or Herdr with the pane named as for `set-model`. Only a pane that is at rest is driven: an empty prompt box, its placeholder, or a sub-agent view; a typed draft, an open list or dialog, an approval or a question is `pane_busy` and gets no key, and a turn that is running does not stop it (the list is a view, not a prompt: checked on 0.174.0). The highlight is moved with Down or Up until it is on the thread, then Enter; the answer is `opened` only after the list is opened again and marks that thread `(current)`, and the list is then closed with Escape. The answer is `{schemaVersion: 1, result: "opened"|"refused", reason?}` (`no_input_path`, `unsupported_version` for a session whose rollout names a Codex other than the 0.174 line, `pane_busy`, `dialog_closed`, `unknown_thread`, `not_confirmed`) and exits 0 for each. Verified on a real Codex 0.174.0 in a private tmux (two sub-agents, a switch down and up, an unknown id, a turn running) and, with a stand-in that prints the recorded screens, through real tmux, Zellij and Herdr servers (`apps/agent/tests/codex_threads.rs`); the recorded screens are `apps/client/src/test/agentDialogs/codex-0.174.0-subagents*.txt` (the Agent view's dialog registry, which the companion tests read too).

Grok Build ([#3930](https://github.com/mihazs/lazysh/issues/3930), observed on 1.0.116) lists the models of `models_cache.json` (the list it fetched, at most 4 MiB) and of the `[model.*]` tables of `config.toml` under `GROK_HOME` (default `~/.grok`), a table winning field by field; hidden models and keys that cannot be typed as one argument are left out, at most 64. `id` is the catalog key `/model` takes and `reportedAs` the model name when it differs; efforts are the model's `reasoning_efforts`. `current` and the conversation page's `session.model`/`session.effort` come from the session's `summary.json`. A cache written by a version older than 1.0.116 or outside 1.0 is `unsupported_version`; neither file naming a model is `catalog_missing`; without a pane and a `--session-id` with a record the list is `no_input_path`. A switch types one `/model ID [EFFORT]` line (tmux, Zellij or Herdr) into an empty prompt with no turn running (`pane_busy` otherwise: a draft, a question card, the focused scrollback; Grok's italic suggestion is not a draft), waits for the text to show, presses Enter only while the highlighted menu row is the one asked for (`/model bet` highlighted "Fixture Beta" and Enter switched to it), and says `applied` only when `summary.json` records that model and effort. A model with efforts asked for without one keeps the current level, else takes its default, because `/model ID` alone opens a second menu. **Grok saves every switch as its default** (`[models] default` and `default_reasoning_effort`); it has no session-only switch.

OpenCode 2.x lists and switches through its loopback background service, the same discovery and credentials as [`opencode-service`](opencode-service.md), and needs `--session-id` (the `ses_…` id of the hook report) but no pane. `models` reads `GET /api/model` and projects only each model's provider, id, name, status and variant ids: the listing's keys, base URLs, headers and request bodies are never copied. A model is named `provider/id` (the same model from two providers is two rows), listed under its provider as `group`, with its transcript name as `reportedAs` and its variants as `efforts` (none for a model without variants); a deprecated model is `more` and a disabled one is left out. At most 300 models and 12 variants a model, ids of printable text. `current` is what the session selects now (`GET /api/session/{id}`, else the service default `GET /api/model/default`). `capability.midTurn` is `queue`. `set-model` re-lists, refuses an id or variant the list does not hold (`unknown_model`, `unsupported_effort`, because the service itself accepts any variant string), sends one `POST /api/session/{id}/model` with exactly those ids (no `variant` when `--effort` is absent), reads the session again and answers `applied`, or `queued` while a turn runs, with `observed`; a session that holds anything else afterwards is `refused` with `not_confirmed` and what it holds. A `--pane-id` that no longer shows the session is `not_confirmed`; none is required. An OpenCode 1.x service is `unsupported_version`, and a service that is stopped, unreachable or refuses the credentials is `catalog_missing`. Child sessions are not changed.

### Claude current branch

Use `lazysh-agent transcript --agent claude --view conversation --path /absolute/path/session.jsonl --limit 100` to reconstruct the current main conversation branch. This reads a bounded complete snapshot, picks the latest main user/assistant leaf, follows `parentUuid`, and recovers sibling tool calls and results belonging to responses on that branch. A compaction boundary (`compact_boundary`) restarts the parent chain; the conversation before it stays reachable through `logicalParentUuid`, so a reader that pages back reaches the session's first message across compactions, and the summary record that follows the boundary marks where the model's context was cut. Duplicate UUIDs use their latest record; cycles fail closed.

The response uses `view: "active_branch"`, optional `branchId`, `hasMore: false`, and `truncated: true` when older selected messages exceed the requested limit or output budget. Refresh replaces the whole conversation snapshot, including when the selected branch changes. `--offset` must be zero in this mode. It accepts at most 16 MiB and 10,000 linked records; larger files return an error and remain available through record paging/the terminal. Conversation mode is supported only for Claude.

Claude captures exactly the initially observed prefix into an owned buffer of at
most 16 MiB before parsing. Short reads, observed truncation and file identity
replacement on Unix or Windows fail without publishing a shorter or detached branch. If observed
size or modification time changes, one bounded, chunked comparison checks that
the selected file still contains the exact captured prefix. Matching append-only
growth remains useful during Follow: this read returns the original prefix and
the next read can include the appended messages. An incomplete final line,
including split UTF-8 or JSON awaiting its newline, stays unconsumed.

There is no capture retry or new deadline. The changed-metadata path reads at most
one additional original-length prefix, using an 8 KiB comparison buffer rather
than another full snapshot allocation. The captured buffer is released after
parsing, before branch reconstruction. This is observational consistency, not a
file lock. The single comparison observes chunks sequentially: a later change
to an already-compared chunk during verification can escape detection, so it
cannot certify that all captured bytes coexist at one instant. Unseen changes
restored before checks, metadata-preserving rewrites, and mutations after the
final observation also remain outside the guarantee. The shared
[snapshot identity checks](#snapshot-file-identity) apply, including fail-closed
identity errors. Raw record readers, Grok capture policy, Follow polling and error
handling are unchanged.

After opening a Claude transcript in **Latest conversation branch**, optionally
enable **Follow selected Claude branch**. Following is off by default, is not
saved, and applies only to that explicitly opened source. Each read requests a
fresh branch snapshot at offset zero; abandoned messages are replaced rather
than appended. Existing companion input/output limits and the latest-50-message
client request remain unchanged. This is bounded polling over the existing SSH
companion command, not a new gateway stream or proof that the selected transcript
belongs to the live agent pane.

Only one transcript/discovery request runs in the view at a time. The next
automatic read is scheduled two seconds after the previous request completes;
there is no catch-up burst. Errors stop following and require explicitly enabling
it again. Hidden pages and `pagehide` pause automatic reads and discard an
automatic result that arrives after the pause. Returning to the visible page
resumes only if the original access lease and source remain valid. Explicit
manual reads/discovery retain their existing completion behavior on visibility
changes. Already-dispatched reads are not cancelled by hiding or unchecking the
control; their stale automatic results are ignored.

Changing the agent/path/view/session, losing app access, or leaving the view
stops following. A new mount or unlock starts with following off and cannot reuse
the previous mount's continuation to acquire a fresh nonce. Results and errors
check the original lease, request token and mounted view before publication.
No discovery, agent CLI, exporter, prompt, approval or stop operation is launched
by following. Other agents and record/export views retain manual refresh because
their branch/rewrite semantics are not expanded here.

While following, the bounded conversation region stays at the newest message.
Scrolling up preserves the reader's position as new snapshots arrive and reveals
**Jump to latest**; selecting it returns to the bottom and resumes automatic
scrolling. This follows the documented Chat View reading behavior (source URL omitted)
within the supported Claude snapshot scope, without claiming full native chat or
physical mobile WebView parity. Vitest checks polling/lifecycle/access races;
Playwright desktop and phone profiles check real scrolling and late results with
synthetic snapshots and a mocked native bridge, not actual account transcripts.

### Find session files

### Earlier sessions of a folder

`lazysh-agent history --agent claude|codex --folder /absolute/path [--limit 30]` lists the earlier sessions of one folder, newest first, for the Agent view's **Earlier sessions** list (it is gated by the same *transcript discovery* setting as `discover`). Each row is `{agent, sessionId, path, title?, modifiedAt, bytes}`; the reply is `{schemaVersion: 1, agent, sessions}`. Claude Code sessions come from the folder's own directory under `~/.claude/projects` (the folder path with every character outside letters and digits replaced by `-`), and a file whose first recorded `cwd` names another folder is skipped; the title is the last `ai-title` (else the last `last-prompt`) of the final 128 KiB of the file. Codex sessions are found by comparing the `session_meta` `cwd` of the 300 newest rollouts; the title is the first user message of the first 256 KiB. Titles are one line of at most 120 characters. Symlinks and files owned by another user are never listed, and no message text beyond that title leaves the host. The Agent view opens a row read-only through the usual conversation command; it never replays history. A companion that predates the command rejects it, and the view says to update it.

Run `lazysh-agent discover --agent claude --limit 50` (or `codex`, `pi`, `omp`) to list recent transcript paths, filenames, modification times and sizes. Discovery reads filesystem metadata, without parsing prompts or transcript content. Defaults are Claude's `~/.claude/projects`, Codex's `~/.codex/sessions`, Pi's `~/.pi/agent/sessions`, and OMP's `~/.omp/agent/sessions`. It honors `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and `PI_CODING_AGENT_DIR` respectively. Supply `--root /explicit/session/directory` for alternate layouts, OMP named profiles, XDG storage, or custom agent directories.

The response has `schemaVersion: 1`, `agent`, `sessions: [{path, name, modifiedAt, bytes}]`, and `truncated`. At most 100 paths are returned, sorted newest first. Traversal is limited to the documented project/date directory depths and 10,000 entries; `truncated: true` means additional or unexamined paths may exist. Symlink entries are ignored. A missing default directory returns an empty list. Discovery does not attach a transcript to a live pane; the selected file is a read-only view until its runtime identity is independently established.

### Hermes and OpenCode databases

Current Hermes sessions use SQLite rather than the legacy per-session JSONL files. Current OpenCode v2 uses `session_v2` and `session_message` projections. Select a session ID from discovery and request records explicitly:

```sh
lazysh-agent discover --agent hermes --limit 50
lazysh-agent transcript --agent hermes --path /absolute/path/state.db --session-id selected-session --limit 50
lazysh-agent discover --agent opencode --root /absolute/path/opencode.db
lazysh-agent transcript --agent opencode --path /absolute/path/opencode.db --session-id ses_selected --limit 50
```

Discovery adds `sessionId` to each result and reads session metadata, without reading message content. Hermes resolves `$HERMES_HOME/state.db` (otherwise `~/.hermes/state.db`, or local app data `hermes/state.db` on Windows); OpenCode resolves `$XDG_DATA_HOME/opencode/opencode.db` (otherwise `~/.local/share/opencode/opencode.db`). `--root` accepts an explicit database path or its containing directory. Select the profile's actual database for isolated Hermes profiles. Missing databases return an empty discovery list; incompatible schemas return an error without running migrations.

SQLite `--offset` is an opaque numeric row cursor rather than a byte position; always reuse the returned `nextOffset`. Hermes reads only rows for the selected session with `active = 1` and `compacted = 0`; OpenCode reads the selected session's ordered v2 projection. Reopen from offset zero to see rewritten, rewound, or updated earlier rows. Hermes compression ancestry and OpenCode v1/event-log reconstruction are not implemented. These readers do not grant access to a live process or a pending approval.

Database connections use SQLite read-only/no-follow flags, `query_only`, and disabled trusted schema. Source rows and schema remain unchanged. Reads include committed WAL content through SQLite's normal locking/sidecar handling. Requests examine at most 200 rows, cap SQLite row size at 512 KiB, retain the normal 512 KiB output budget, and interrupt after approximately 10 million VM steps or two seconds. Busy waits have a two-second timeout. A single oversized record fails instead of returning a nonadvancing page. Hermes text, structured content, tools/results and OpenCode v2 text, thinking, tools/results, attachments and recorded token counts are supported; unknown provider/native fields remain omitted. There is no fabricated Hermes per-message usage or provider quota.

The reader accepts regular files only, refuses leaf symlinks, and checks current-user ownership on Unix. Unix opens are nonblocking so a named pipe cannot hang the companion. Requests scan at most 4 MiB, accept records up to 256 KiB, and return at most 100 messages and 512 KiB of serialized message data plus envelope overhead. If ignored records exhaust the scan budget, an empty page can still have `hasMore: true` with an advanced cursor. Oversized or malformed complete records fail without echoing the payload; the terminal remains available. Reading a transcript never writes the companion database or the transcript.

Format evidence: [Anthropic's session browser cookbook](https://platform.claude.com/cookbook/claude-agent-sdk-05-building-a-session-browser) and [official SDK transcript reconstruction](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py); [Codex rollout envelope](https://github.com/openai/codex/blob/main/codex-rs/history/src/lib.rs) and [response item models](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/models.rs); [Pi session entry source](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/src/core/session-manager.ts) and [message types](https://github.com/badlogic/pi-mono/blob/main/packages/ai/src/types.ts); [OMP entry types](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/session/session-entries.ts) and [session discovery documentation](https://github.com/can1357/oh-my-pi/blob/main/docs/session-switching-and-recent-listing.md), inspected 2026-10-24. These formats are version-sensitive; fixtures verify the supported shapes, not every installed agent version.

Database format evidence: [Hermes session storage](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/developer-guide/session-storage.md), [schema](https://github.com/NousResearch/hermes-agent/blob/main/hermes_state_common.py), and [content encoding](https://github.com/NousResearch/hermes-agent/blob/main/hermes_state_messages.py); [OpenCode v2 schema](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/sql.ts), [message models](https://github.com/anomalyco/opencode/blob/dev/packages/schema/src/session-message.ts), and [global path roots](https://github.com/anomalyco/opencode/blob/dev/packages/util/src/global-roots.ts), inspected 2026-10-24. Validation uses synthetic native fixtures in temporary directories; no developer's actual session database was read.

### Qwen Code, Crush and OpenClaw

```sh
lazysh-agent discover --agent qwen-code
lazysh-agent transcript --agent qwen-code --path /home/user/.qwen/projects/<project>/chats/<session>.jsonl
lazysh-agent discover --agent crush
lazysh-agent transcript --agent crush --path /project/.crush/crush.db --session-id <session>
lazysh-agent discover --agent openclaw
lazysh-agent transcript --agent openclaw --path /home/user/.openclaw/agents/main/agent/openclaw-agent.sqlite --session-id <session>
```

| Agent | Checked release | Where discovery looks | What is read |
| --- | --- | --- | --- |
| Qwen Code | 0.31.0 | `projects/*/chats/*.jsonl` under `QWEN_RUNTIME_DIR`, else `QWEN_HOME`, else `~/.qwen` | Prompts, replies, reasoning, tool calls and results, token counts. System records, sidechains and injected user turns are omitted. It is the append stream, including rewound turns. |
| Crush | 1.1.0 | `projects.json` in `CRUSH_GLOBAL_DATA`, else `$XDG_DATA_HOME/crush`, else `~/.local/share/crush` (local app data on Windows), then each project's `crush.db` | Sessions without a parent: prompts, replies, reasoning, tool calls and results. A reply still being written is returned once it finishes. Crush records no per-message token counts. |
| OpenClaw | 2026.12.19 | `agents/*/agent/openclaw-agent.sqlite` under `OPENCLAW_STATE_DIR`, else `~/.openclaw` | Prompts, replies, reasoning, tool calls and results, token counts, including compressed events. An event over 256 KiB or moved to cold archive shows as **Not shown**. |

The database readers use the same read-only connection and row cursor as Hermes and OpenCode above; reopen
from offset zero to see rows rewritten in place. All three are recorded history opened from Chat. Qwen Code names each session file by the id its
[hooks](agent-hooks.md) report, so the Agent view also shows that session's records, read-only and partial, for its tmux
or Zellij pane. None has a conversation view or input, Crush and OpenClaw have no live session binding, and Zed, whose
agent runs inside the editor, has no reader. Fixtures and how they were recorded:
[owned sessions](../apps/agent/tests/fixtures/owned-sessions/README.md).

### Copilot CLI, Qoder IDE and Kimi CLI

These formats use the normal byte-cursor record paging contract:

| Agent argument | Default discovery root | Selected transcript |
| --- | --- | --- |
| `copilot` | `~/.copilot/session-state` | `<session-id>/events.jsonl` |
| `qoder-ide` | `~/.qoder/projects` | `<project>/transcript/<session-id>.jsonl` |
| `kimi` | `$KIMI_SHARE_DIR/sessions`, otherwise `~/.kimi/sessions` | `<workdir-key>/<session-id>/context.jsonl` |
| `kimi-code` | `$KIMI_CODE_HOME/sessions`, otherwise `~/.kimi-code/sessions` | `<workspace>/<session-id>/agents/main/wire.jsonl` |

`discover` names the session (`sessionId`) for `copilot`, `kimi`, `kimi-code`, `droid` and `qwen-code`, whose paths carry the id the agent's hooks report; the Agent view uses it to tie a hook-reported session to its records and shows them read-only. Other file-based adapters leave `sessionId` out, because nothing in their path names the session. This needs an updated companion; an older one shows the last reported state only.

Copilot support follows the official generated event schema associated with CLI `1.0.104-3`. It reads persisted user/assistant messages, completed thinking, executed tool calls and results. Ephemeral streaming deltas, subagent events carrying a parent tool-call identity, and hidden skill/inter-agent user-message sources are omitted. Tool requests embedded in assistant messages are not duplicated as additional executed tools. Only explicitly stored output-token counts are shown; the full usage event is ephemeral and is not guaranteed in the persisted log. Alternate configuration directories require an explicit discovery root.

The page that reaches the end of a Copilot CLI session's records also carries `session.goal`, the `/autopilot <objective>` of that session, read from `autopilot-objective.json` beside `events.jsonl` ([#2087](https://github.com/mihazs/lazysh/issues/2087)): `objective`, `status` (`active`, `paused`, `completed`, or `budget_limited` for a pause at the AI-credit limit and the legacy `cap_reached`), `updatedAt` and `tokensUsed`. A cleared objective deletes the file, and a missing or unreadable one gives no goal. The autopilot continuation messages, which have no text, are omitted. The states in `apps/agent/tests/fixtures/copilot-goal-states.json` were written by Copilot CLI 1.0.129 answering from a local scripted model; no run with a GitHub account was made, and the two budget states come from the CLI's source, not from a recording.

Qoder support is specifically the **IDE transcript format** published in its hook documentation: user/assistant messages, text, tool calls and tool results. Its record adapter does not establish Qoder CLI storage compatibility, native chat resumption, provider quotas, or safe approval targeting.

Kimi support follows open-source **Kimi CLI 1.52.0** (`MoonshotAI/kimi-cli`), using its `context.jsonl` format. User/assistant/tool messages, plaintext `think` content and function tools/results are normalized. System prompts, checkpoints, context-count metadata, encrypted thinking fields and partial messages are omitted; any other role shows by name. This is separate from newer `kimi-code` distributions documented under `~/.kimi-code` with `agents/main/wire.jsonl`; those formats are not claimed by this adapter. Context rewind/compaction can replace the file, so reopen at offset zero after such changes.

The separate `kimi-code` adapter follows the [Kimi Code 2.6.3 released fixture](https://github.com/MoonshotAI/kimi-code/tree/af185099019e8995adaf286ec0dfcc67fbba70c5/tests/scenarios/fixtures/released-2.6.3). Discovery requires a matching version-2 session state, a matching main-agent directory and wire protocol 1.5; other versions, unsafe or symlinked paths, and subagent journals are excluded. It displays explicitly user-originated text and the recorded main-agent text parts, thinking parts (as thinking), tool calls and tool results (as tool cards). Any other main-agent loop event or part shows by name only, without its content. Injected reminders, system prompts, attachments and the journal's bookkeeping records are omitted, so the view is partial and read-only. The page that reaches the end of the journal also carries `session.goal` (objective, status of active, paused, blocked or complete, `updatedAt`, tokens used and budget, time used), folded from the main agent's `goal.create`, `goal.update`, `goal.clear` and `forked` records the way Kimi's own [replay fold](https://github.com/MoonshotAI/kimi-code/blob/af185099019e8995adaf286ec0dfcc67fbba70c5/packages/agent-core-v2/src/agent/replayBuilder/fold.ts) does; a journal over 64 MiB reports no goal. The evidence is an upstream fixture, not a locally executed provider session. Older companions do not recognize this separate adapter and show the reported state instead. Reopen after a journal rewrite. Turns removed with `/undo` (the `context.undone` record) are left out, and a page of a journal with one carries `branchId`, so the client reads it again from the start.

Primary format evidence: [Copilot persisted path and event loop](https://github.com/github/copilot-sdk/blob/main/docs/features/agent-loop.md), [Copilot event types at inspected commit](https://github.com/github/copilot-sdk/blob/c57638f4a7ce2255a34192d5035932d0e109bbdd/nodejs/src/generated/session-events.ts), [Qoder IDE transcript specification](https://docs.qoder.com/zh/extensions/hooks), [Kimi 1.52 context writer](https://github.com/MoonshotAI/kimi-cli/blob/9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82/src/kimi_cli/soul/context.py), and [Kimi message types](https://github.com/MoonshotAI/kimi-cli/blob/9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82/packages/kosong/src/kosong/message.py), inspected 2026-10-24. Native tests exercise synthetic records only; installed runtime behavior remains unverified.

### jcode snapshot and journal

Use `--agent jcode` to read a jcode `0.99.1` snapshot together with its append journal. Discovery lists `*.json` snapshots under `$JCODE_HOME/sessions` (otherwise `~/.jcode/sessions`); reading `session.json` also reads its sibling `session.journal.jsonl` if present. Messages already contained in the snapshot are deduplicated by their IDs, preserving the first authoritative copy, matching jcode's idempotent replay behavior. Text, history thinking traces, signed Anthropic thinking text, tool calls/results and recorded token usage are supported. Signatures, hidden replay reasoning, opaque provider state, system prompts and display-only system/background messages are omitted. Other unsupported content remains a terminal workflow.

The opaque numeric `nextOffset` is a message index for this format. Each request reconstructs the bounded snapshot/journal before paging. Snapshots and journals are each limited to 16 MiB, journal lines to 256 KiB, and reconstructed messages and journal entries to 10,000 each. Partial trailing journal entries are retried on refresh; malformed complete entries fail instead of attempting jcode's recovery/migration writes. File sizes and modification times are checked again after reading, plus the shared Unix/Windows file identity check; a detected concurrent checkpoint or append fails for a fresh retry. This is not a lock on the running agent or protection against all same-size metadata-preserving rewrites. Reopen from offset zero after an agent rewind or snapshot rewrite.

Primary evidence: [jcode snapshot model](https://github.com/1jehuang/jcode/blob/022e13f88c1b55319f3f4aa9cfb63039246a51da/crates/jcode-base/src/session.rs), [message types](https://github.com/1jehuang/jcode/blob/022e13f88c1b55319f3f4aa9cfb63039246a51da/crates/jcode-message-types/src/lib.rs), [journal entry shape](https://github.com/1jehuang/jcode/blob/022e13f88c1b55319f3f4aa9cfb63039246a51da/crates/jcode-base/src/session/journal.rs), and [snapshot/journal replay](https://github.com/1jehuang/jcode/blob/022e13f88c1b55319f3f4aa9cfb63039246a51da/crates/jcode-base/src/session/persistence.rs), inspected 2026-10-24.

### Factory Droid

`--agent droid` reads the persisted JSONL message envelope shipped in Factory Droid **0.249.0**. Discovery lists UUID-named JSONL files at most one directory below `~/.factory/sessions`; an explicit root supports other installations. It uses the same bounded byte-cursor record stream as the other JSONL adapters. Text, plaintext thinking, tool calls/results, timestamps and parent IDs are normalized. Messages marked `llm_only`, `hiddenFromUserViews`, or `isUserVisible: false` are omitted. Opaque reasoning, signatures, system/session metadata and unverified token metadata are omitted. This adapter does not reconstruct active branches or assert provider quota, current context, cloud sync or compaction behavior. Restart paging from zero after transcript replacement.

Evidence is the [official installer](https://app.factory.ai/cli) and its [Linux x64 0.249.0 artifact](https://downloads.factory.ai/factory-cli/releases/0.249.0/linux/x64/droid), inspected without execution on 2026-10-24. The binary's SHA-256 is `ef63246cbdd93cd1f97e6d058e31d27fb135bf46b258a4ce179434f0c62e2455`, matching the publisher checksum. Static analysis observed the native `appendMessageToSessionUnlocked` writer and its content sanitizer. The `.bun` section starts at ELF file offset `0x06804000`; selected section-relative source spans are `[96566150,97077586)` (storage, SHA-256 `0da735067bbf0a5ec621db4b5a50a2259980186c677e7349f819f210a6c78129`) and `[96166944,96212246)` (sanitizer, SHA-256 `ddd6f9daaac1e29057b10572c2add840cd4c26da089beedccf542f9056d4b5c3`). REA parsed the selected JavaScript as inert text with zero parse failures; its relationship graph was partial. Native disassembly providers were unavailable. No proprietary source or assets were copied into the application; fixtures independently exercise the observed format. Installed Droid behavior and real account transcripts were not tested.

### Cursor IDE

`--agent cursor` supports the JSONL transcript export shipped in **Cursor IDE 3.27.12**, commit `df132ffba90dfc15a12e6b8f020ba4e5d026c4be`. Discovery lists `~/.cursor/projects/<workspace>/agent-transcripts/<id>.jsonl` and the current `<id>/<id>.jsonl` layout. Subagent files are excluded from discovery and remain available by explicit selection. Text and tool names/inputs are supported. The native exporter combines reasoning with text and omits tool results, IDs, timestamps and token counters; lazysh preserves these limitations. Byte offsets provide record identity within the selected file. Refresh from offset zero after the IDE rewrites it. This does not claim compatibility with Cursor CLI session databases, full tool outputs, active branch reconstruction or provider quotas.

Evidence: [official Linux download metadata](https://www.cursor.com/api/download?platform=linux-x64&releaseTrack=stable) and the [versioned official Debian package](https://downloads.cursor.com/production/df132ffba90dfc15a12e6b8f020ba4e5d026c4be/linux/x64/deb/amd64/deb/cursor_3.27.12_amd64.deb), inspected without executing it on 2026-10-24. Package SHA-256: `d4ef921445ace628a9cb2b41b5d82d734d370a672e2d22ddef728a951655a036`; `resources/app/out/vs/workbench/workbench.desktop.main.js` SHA-256: `456c522f94070571946de2e2b2fe980d4f5806467805a7c28d04afcc2bef9d90`. The statically observed JSONL serializer and message projection occupy byte range `[18923762,18931618)` of that bundle (derived span SHA-256 `117c21aacae9b61b31644b18c89739f06c58c12725a4dcb5a5dae44c4ddfc2a8`). REA parsed the selected inert JavaScript with zero parse failures; analysis was partial and did not execute the application. Fixtures contain independently created messages, and no private account transcripts or installed runtime behavior were inspected.

### OmO Native

`--agent omo` supports OmO Native **`omo-ai` 5.1.46** with its pinned **`@code-yeongyu/senpi` 2026.10.23-1** engine. This engine persists version 3 Pi-family message envelopes, so the adapter shares Pi's text/thinking/tools/results and recorded billing counter normalization. It returns the append record stream, including branches; it does not infer the current conversation branch. Context-specific measurements, costs, system messages and `custom` state records are omitted. Billing counters remain billing counters and are not relabeled current context usage.

Discovery uses `~/.omo/agent/sessions/<encoded-cwd>/*.jsonl`, honoring `OMO_CODING_AGENT_DIR`, `SENPI_CODING_AGENT_DIR`, then `PI_CODING_AGENT_DIR` overrides. Legacy/profile/XDG stores can be selected with an explicit root. This adapter targets the standalone native edition. The older oh-my-opencode OpenCode plugin uses its host's storage and requires the appropriate OpenCode reader instead.

Primary evidence at commit `784d7f9197eac084340331c1612f939728c6ad57`: [native package and pinned engine](https://github.com/code-yeongyu/oh-my-openagent/blob/784d7f9197eac084340331c1612f939728c6ad57/packages/omo-native/package.json), [canonical agent directory precedence](https://github.com/code-yeongyu/oh-my-openagent/blob/784d7f9197eac084340331c1612f939728c6ad57/packages/omo-native/bin/lib/agent-dir.js), [first-party session format reference](https://github.com/code-yeongyu/oh-my-openagent/blob/784d7f9197eac084340331c1612f939728c6ad57/packages/shared-skills/skills/coding-agent-sessions/references/senpi.md), and the [published pinned engine](https://registry.npmjs.org/@code-yeongyu/senpi/-/senpi-2026.10.23-1.tgz) (`dist/core/session-manager.js` and `.d.ts`) plus [message/usage types](https://registry.npmjs.org/@code-yeongyu/senpi-ai/-/senpi-ai-2026.10.23-1.tgz) (`dist/types.d.ts`), inspected without executing either package. Tests use synthetic native records and isolated environment overrides.

### Devin ATIF export

`--agent devin-atif` reads a selected **ATIF-v1.7** export file. Devin CLI documents `--export [PATH]` as writing the conversation after turns; lazysh does not run that command or start/resume an agent. This is exported-history support, not a reader for Devin's native `sessions.db`, a live hook integration, or an automatic export.

`discover --agent devin-atif` lists existing export candidates immediately inside `$XDG_DATA_HOME/devin/cli/transcripts`, falling back to `~/.local/share/devin/cli/transcripts` when that variable is unset, empty, or relative. The documented per-session filename is `<id>.json`; IDs remain opaque and lazysh does not assume a UUID or parse them from file contents. An explicit `--root <export-directory>` selects another flat directory. Discovery reads metadata only, examines at most 10,000 entries, returns at most 100 candidates, skips symlink/nonregular files, refuses a symlink root, and creates no missing directory. A listed JSON file is a candidate, not confirmed ATIF: the reader validates its schema and bounds when selected. Existing rewrites require reopening from offset zero. Linux fixture tests verify default/XDG resolution; live provider exports and other operating systems remain unverified.

Discovery evidence: the official reference client companion v0.4.37 Linux archive (source URL omitted), SHA-256 `c401ba0adeaa46d38558ff862a584c824d32e64dc8d79d44daa53e81a6aab4af` matching the publisher checksums and Homebrew formula. Its shipped `docs/api.md` transcript section and `docs/hooks.md` Devin section describe the XDG directory, `<id>.json` mapping, and ATIF step conversion. This documents the target app's export integration; the Devin CLI/export-format evidence below independently pins the supported ATIF version. Relative/empty XDG handling follows the [XDG Base Directory Specification](https://specifications.freedesktop.org/basedir/latest/).

Each request reads at most 16 MiB and 10,000 sequential steps, then returns up to 100 normalized messages under the existing 512 KiB message-output budget. `nextOffset` is an opaque **step index**, including skipped system steps. Unsupported versions, malformed snapshots, duplicate/nonsequential step IDs, unknown sources/content kinds, more than 1,000 parts/calls/results per step, or a text block above 256 KiB fail explicitly. The reader uses the existing regular-file, no-follow, Unix-owner checks and detects size/mtime changes plus the shared snapshot identity changes during reading on Unix and Windows. This detects common concurrent rewrites rather than locking the source. Reopen at zero after replacement or truncation.

User/agent text, image placeholders, explicit plaintext reasoning, tool names/arguments and observation content are supported. System prompts, root/final rollups, provider-specific `extra`, costs and referenced subagent trajectories are omitted. Images and subagent references are never opened or fetched. Per-step `prompt_tokens` maps to recorded input tokens (including cached input), `completion_tokens` to output, and `cached_tokens` to cache reads; no cache-write count or context/quota value is inferred. Copied-context steps are retained as exported, so this is an ordered export record stream and should not be summed as fresh billing.

Evidence: [Devin's documented export flag](https://docs.devin.ai/cli/reference/commands) and the [official 3000.11.205 Linux archive](https://static.devin.ai/cli/3000.11.205/devin-3000.11.205-x86_64-unknown-linux.tar.gz), obtained through its official installer/manifest and matching the published SHA-256 `2e65c8b93682258fc91f5e4cead92e3698338cebf1b31dbc32a3201cb63705c4`. Its `bin/devin` SHA-256 is `642c82e32cb3dec90cf5ab01975520b425307872c7a650c9fb5b0653f37681f4`; static x86-64 disassembly at VA `0x5b36e16` through `0x5b36e27` constructs `ATIF-v1.7`. This is a static format anchor, not execution of its exporter. Canonical ATIF field evidence is pinned to Harbor commit `6099b8cf2bfbbb3e7ff1eb2163bfc4524dbd9ba5`: [step](https://github.com/harbor-framework/harbor/blob/6099b8cf2bfbbb3e7ff1eb2163bfc4524dbd9ba5/src/harbor/models/trajectories/step.py), [tool call](https://github.com/harbor-framework/harbor/blob/6099b8cf2bfbbb3e7ff1eb2163bfc4524dbd9ba5/src/harbor/models/trajectories/tool_call.py), [observation result](https://github.com/harbor-framework/harbor/blob/6099b8cf2bfbbb3e7ff1eb2163bfc4524dbd9ba5/src/harbor/models/trajectories/observation_result.py), and [metrics](https://github.com/harbor-framework/harbor/blob/6099b8cf2bfbbb3e7ff1eb2163bfc4524dbd9ba5/src/harbor/models/trajectories/metrics.py). Independently constructed fixtures exercise this contract. No private transcripts or Devin runtime were accessed; real exported-file compatibility remains untested.

### Amp JSON export

`--agent amp-json` reads an explicitly selected full thread JSON export using the format observed in official **`@sourcegraph/amp` 0.0.1778732631-gc5875c**. Amp documents `amp threads export T-...` for creating full JSON exports, but lazysh never invokes Amp, starts an agent, loads plugins, or fetches the thread. This adapter does not discover a native Amp cache. Latest CLI exports remain unverified; the pinned distribution is historical evidence for the supported shape, not a claim that all versions use it. Top-level `v` is a thread revision counter, not a schema version.

The bounded snapshot reader shares Devin export's 16 MiB input, 10,000 records, 100 messages/page, 1,000 blocks/message, 256 KiB text/block and 512 KiB message-output limits, regular-file/owner/no-follow checks and concurrent replacement detection. `nextOffset` is a message index. Duplicate IDs fail; numeric and string IDs are preserved distinctly. Restart at zero after rewrites. No default discovery path is assumed; an explicit export-directory root lists JSON files at depth zero.

The reader supports main-thread user/assistant text, plaintext thinking, tool calls, image placeholders and completed tool results. Structured tool results are rendered as JSON; progress/error/cancelled runs are omitted rather than presented as completed output. Info records, delegated-agent messages (`parentToolUseId`), root debug/system/provider state, unknown content, file mentions and referenced media are omitted. Recorded per-message input/output/cache-read/cache-write counters are preserved; total/max context values and timestamps are not inferred. A role Amp adds later shows by name; a `system` role still refuses the export.

Primary evidence: [official thread export documentation](https://ampcode.com/docs/threads) and the [versioned official npm artifact](https://registry.npmjs.org/@sourcegraph/amp/-/amp-0.0.1778732631-gc5875c.tgz), inspected as inert JavaScript on 2026-10-24. Archive SHA-256 `c64e86edecde79e659914df30dad4060c8d7dd2d91a884e2b94b4262d0f8c911`; `dist/main.js` SHA-256 `458435712c9c4e222822847fc9e70080cdf023ffb3c820e959a30425a22a5836`. The full-thread JSON export function occupies bundle byte range `[8692546,8692830)` (selected-span SHA-256 `46f08280586103e38944b2a4cfefb09b10e026002b9265ab2b9cb06b9a167470`); its message projection occupies `[2355907,2356741)` (SHA-256 `69cf3797d4147e3603ae5ce8290abb57a30a9e2b1d17b70b6fdd9327d86c5b5e`). REA parsed both selected spans with zero parse failures; relationship analysis remained partial. No Amp code was executed or copied into lazysh, and no private account data was read. Native Cargo fixtures independently recreate the observed envelope and content shapes; real exported files remain untested.

### Gemini CLI conversations

`lazysh-agent transcript --agent gemini --view conversation --path /absolute/path/session-....jsonl` reads a Gemini CLI
session file and replays it the way the CLI does: the file is an append-only log, a message line whose `id` is known replaces
that message in place, `$patch` lines set tool results and edit, remove or reorder messages, `$rewindTo` drops a message and
everything after it, and the metadata lines (`sessionId`, `$set`) show nothing. A legacy single-object `.json` session reads
the same way. There is no Records view: `--view records` is refused. Only complete lines count, so a line still being written
is ignored. Messages of type `info`, `warning` and `error` are not mapped: Gemini CLI writes an `info` message only for binary
tool output (an image a tool returned), never for a compression, so there is no compression notice to show.

`discover --agent gemini` lists `chats/session-*.jsonl` under `$GEMINI_CLI_HOME/.gemini/tmp/<project>/` (the user's home when
the variable is unset). A sub-agent's own file, one folder deeper under the parent session id, is not listed and not read.

A hook-reported path: `lazysh-agent gemini-config --reported-history` prints the Gemini hook fragment with each ingest command
opted in, and the prompt event (`BeforeAgent`) then reports the `transcript_path` Gemini passes to its hooks, so the Agent
view follows the session of the pane. Without that opt-in the Agent view cannot find the file by itself.

What a message becomes: `thoughts` are `thinking` blocks, `content` a text block (for a prompt, the `displayContent` the user
typed, never the file text `@path` expanded into it), each `toolCalls` entry a `tool_use` block (status `executing` and the
like carry no result yet) and, once the call is `success`, `error` or `cancelled`, a `tool_result` block in a `tool` message
with `isError` set for `error`. The shared cards come from this table, and a tool name or argument shape not in it stays an
ordinary tool block:

| Gemini record | Shared kind |
| --- | --- |
| `write_todos` (`todos[].description`, `status` of `pending`, `in_progress`, `completed`, `cancelled` or `blocked`) | plan card |
| `invoke_agent` (`agent_name`, `prompt`) | `agent` work item; running until its call is `success`, `error` or `cancelled` |
| `run_shell_command` with `is_background: true` | `shell` work item; it ends at no recorded event, so it stays `running` |

The end of a background shell is not recorded under Gemini's default `backgroundCompletionBehavior` of `silent`; `inject` and
`notify` put a `[Background command completed ...]` text into the next turn, in a shape that was never captured, so nothing
reads an end from it (checked against the released 0.68.0 package and the current source, 2026-11-16).

`activity` is `waiting` while a call awaits approval, `working` while a call runs or after the user's prompt or a finished
call that the model has not answered, `stopped` after a cancelled call and `idle` after an answer. `session` carries the last
recorded `model` and the prompt size (`tokens.input`) as `usage.usedTokens`; the context window is not recorded. The Agent
view's tool cards know Gemini's tool names: `run_shell_command` is a command, `read_file` and `read_many_files` reads,
`grep_search`, `glob` and `list_directory` searches, `web_fetch` and `google_web_search` fetches, and `replace` and
`write_file` are edits shown as diff cards. Sending from the Agent view works
on tmux, Zellij and Herdr. Fixtures are synthetic, built from the upstream
`chatRecordingTypes.ts`; no real session was read: `apps/agent/tests/gemini_conversation.rs`.

### Grok ACP records

`--agent grok-acp` reads an explicitly selected modern `updates.jsonl` file:

```sh
lazysh-agent transcript --agent grok-acp --path /absolute/path/updates.jsonl --limit 50
```

This is a **record stream**, not reconstructed Grok Chat View. Every normalized row has a byte-offset record ID, so chunks sharing a provider `messageId` remain distinct. Standard ACP user/assistant text, plaintext thinking, attachment placeholders, tool calls and recorded output/diffs are supported. Tool updates remain separate snapshots; their optional collections replace upstream state rather than representing append deltas. Complete ACP plan snapshots and xAI `plan_kept` content render as labeled text. Media, resource URIs, terminal references, diff paths and plan URIs are never opened or fetched. Metadata/status-only updates do not fabricate tool output.

Explicit tool statuses `pending`, `in_progress`, `completed` and `failed` are
preserved as optional `status` metadata on existing tool-linked `tool_use`,
`tool_result` and attachment-placeholder `image` blocks. The UI labels these
**Recorded status** with the tool ID, not current live activity or an approval
request. A recognized status-only update produces a **Tool status** card with
generated descriptive text such as `Recorded tool status: failed`; this text is
metadata, not output produced by the tool. Tool calls without output do not gain
a fake result. Actual arguments, output, diffs and attachment placeholders remain
unchanged. Repeated updates remain separate physical records, even for the same
tool ID; no latest-state replay or replacement is inferred.

Missing, null and unknown statuses remain unassigned; protocol default `pending`
is not materialized in this explicit-record reader. An unknown/missing-status
update with real output still preserves that output, while one with neither
recognized status nor output remains omitted. The optional field keeps schema
version 1 and existing block types, cursors, ID limits and output bounds. Older
clients ignore optional status metadata; status-only cards remain readable through
their ordinary name/text fields.

Status evidence is the existing pinned ACP schema **0.11.4** `tool_call.rs`
`ToolCallStatus` enum (lines 420–433), `ToolCallUpdateFields.status` (line 217)
and the pinned Grok disk/writer contract below; fixture provenance remains in
the Grok fixture README. Native fixtures cover all four explicit states,
status-only paging, unassigned values, unchanged outputs, linked inert media and
maximum block counts. UI and desktop/phone browser fixtures verify labels,
tool IDs, input/output preservation and absence of live controls or media fetches.
No actual provider CLI, account transcript, credential or installed-release
runtime was exercised. These statuses do not establish a current working/stop
state, pending permission, or prompt-target identity.

The modern disk envelope is `{timestamp, method, params: {sessionId, update}}`. `timestamp` is a provider-recorded unsigned UNIX-second value, converted to RFC 3339; missing/invalid/out-of-range values are skipped without substituting local time. Only `session/update` and `_x.ai/session/update` are accepted. Legacy raw notifications, unknown event types, usage/quota fields, turn-completion summaries and rewind markers are omitted while advancing the cursor. Malformed complete JSON fails. The existing regular-file, Unix owner/no-follow/nonblocking checks, 256 KiB record, 4 MiB scan, 100 messages/page and 512 KiB output budgets apply. An incomplete final line remains retryable from the returned cursor. Grok tool IDs are limited to 256 UTF-8 bytes and tool content to 999 blocks for a call or 1,000 for an update, checked before cloning identifiers; oversized records fail without truncating identity. A single normalized record exceeding the page budget fails explicitly instead of returning a non-progressing cursor.

`discover --agent grok-acp` now lists metadata-only candidates at exactly `$GROK_HOME/sessions/<cwd-folder>/<session-folder>/updates.jsonl`, using the home directory's `.grok` when `GROK_HOME` is unset or empty. Nonempty overrides are literal, including relative paths and leading/trailing whitespace; relative values use the companion process working directory. An explicit `--root` is the sessions search root itself. Only this filename at depth two is listed; custom explicit session directories outside that layout still require manual selection. Missing roots return an empty list without creation or fallback writes.

The existing depth/10,000-entry/100-result/path/regular-file/observed-symlink/Unix-owner guards and modification-time ordering apply. Discovery does not read transcript contents, `.cwd`, session metadata or sidecars; it reports file path/size/time and the parent folder as an opaque display label. It never interprets a folder ID as a live agent session ID. Results are candidates, not parsed transcripts or proven live-terminal bindings. Select a result and explicitly open it to use the existing guarded record reader; malformed or replaced files are still validated on open. No new whole-file size ceiling is implied by metadata listing.

`--view conversation` is now an explicit opt-in recorded-display reducer (see below). The UI labels it **Grok ACP records**, enables explicit metadata discovery and retains manual path entry. Grok's append-only rewind records create timeline branches; this record view can contain abandoned history and does not merge chunks, replace tool cards in place, reconstruct turns or remove rewound messages. It does not launch a Grok CLI/exporter, access account APIs, install hooks or establish that the selected file belongs to the live terminal. Records remain the default view; live terminal controls are unchanged. In the conversation view a `plan` update (`entries[{content,status,priority}]`, each update replacing the whole plan) is one `plan` call carrying the shared plan card, so the card and, once the Agent view follows a Grok session, the plan chip above the composer read it like a Claude Code `TodoWrite`; a plan with an entry whose `status` is not `pending`, `in_progress` or `completed` is refused, as it was before, so the conversation view fails and the Records view stays available. The sub-agents, background commands and monitors of the session fill `work` (see below) and an edit is the shared diff card; no
other Grok record is mapped to a card.

#### Grok Build work records

In the conversation view the xAI records of four kinds make the `work` items the Agent view's background-work panel shows, and
none of them adds a message: `subagent_spawned` (`subagent_id`, `description`, `subagent_type`, `child_session_id`) launches an
`agent` item and the `subagent_finished` naming it (`status` `completed`, `failed` or `cancelled`, plus `error`, `output`,
`tokens_used` and `duration_ms`) ends it as `done`, `failed` or `stopped`; `task_backgrounded` (`task_id`, `command`,
`description` or, for a monitor, `monitor_description`) launches a `shell` or `monitor` item and the `task_completed` whose
`task_snapshot.task_id` names it ends it (`explicitly_killed` is `stopped`, a non-zero `exit_code` or a `signal` is `failed`,
the `session_restart` signal Grok writes for a task it lost is `unknown`, a snapshot with `completed` false ends nothing). The
last line of the snapshot's `output`, or a sub-agent's `error` or first output line, is the item's `last`. A launch with no
recorded end stays `running`; a record of one of these kinds with other field types, an end naming no launch and a rewound
turn's records change nothing and never fail the conversation. `background_tasks` snapshots and `monitor_event` lines are
accepted and show nothing, since the launch and end records carry what the panel shows.

An edit is the shared diff card when its call is `kind: edit`, its last status is `completed` and its output is exactly one ACP
`diff` part (`path`, `newText` and `oldText`, absent for a new file): the call is then an `edit` call whose input is
`{file_path, old_string, new_string}`, which the client already draws as a diff card, and the diff is not repeated as output.
Any other shape (a failed or unfinished edit, several diffs, another kind) stays an ordinary tool block with its recorded
title, input and output.

These shapes were checked against what Grok Build 1.0.116 itself wrote, in a terminal session with a local stand-in model
endpoint and no xAI account: the sub-agents, background commands, monitor and edits above read as described
(`tests/fixtures/grok-acp/session-1.0.116.jsonl`, `apps/agent/tests/grok_work.rs`; the fixture README records the capture).
`tests/fixtures/grok-acp/work.jsonl` keeps the source-pinned shapes of the official writer. The `_x.ai` tags of that
session, none of them refused:

| Tag | Conversation view |
| --- | --- |
| `subagent_spawned`, `subagent_finished`, `task_backgrounded`, `task_completed` | Work items |
| `background_tasks`, `hook_execution`, `turn_completed` | Barrier: ends the current message and shows nothing |

Any other `_x.ai` tag that this section and the rewind, goal, plan and compaction records above do not name is still refused.
Grok Build's own models, a signed-in account and other releases were not part of the check.

#### Optional inline recorded images

In Claude Records/current branch, Codex Records or Grok **Recorded messages**, enable
**Include recorded images** before opening or starting supported Follow. This
option defaults off. The Grok companion CLI equivalent is
`lazysh-agent transcript --agent grok-acp --path /absolute/path/updates.jsonl --inline-images`;
it also composes with `--checkpointed` and its existing continuation receipt.
Claude accepts the same flag with `--agent claude --view records` or
`--agent claude --view conversation`; Codex accepts `--agent codex --view records` and
`--agent codex --view conversation`.
Checkpointed mode remains Grok Records only. The native `inlineImages` argument
defaults false. Other agents, Grok
conversation and transcript session selectors reject image opt-in before SSH
execution; Claude conversation also retains its zero-offset/no-checkpoint rule.
Existing manual output without the option remains unchanged.

Only top-level recorded Grok user/assistant image chunks and Claude user
`content[]` images with a `source.type=base64` PNG/JPEG payload, plus top-level
Codex user `input_image` blocks with exact PNG/JPEG base64 data-URL prefixes
(and, in the Codex conversation view, the `image` parts of a user message and the
`images` data URLs of a legacy `user_message` event; a `local_images` path only yields
the placeholder and is never read),
can gain a **View recorded image** action. Tool media, audio, resource/terminal
references and external URIs stay inert; no referenced file or URL is fetched.
The original base64 and on-disk transcript bytes are preserved. Invalid,
animated PNG, unsupported or oversized images retain their attachment metadata
without admitted preview bytes, so valid neighboring text remains readable.
Existing raw record limits still apply to the whole JSONL line.

Admission requires canonical standard base64 of a static PNG or JPEG of at most
8 MiB, 8192 pixels on either axis and 16,777,216 total pixels; APNG is rejected
before raster decoding. A preview carries at most 48 KiB (64 KiB of base64),
2048 pixels on either axis and 1,048,576 total pixels. An image within those
bounds is sent as recorded. A larger one is sent as a reduced JPEG copy, made
smaller until it fits, with the EXIF rotation applied to its pixels and
transparency shown on white. A watch process makes each copy once. The decoder
allocation budget (128 MiB) is advisory, not an enforced peak-memory cap: JPEG
progressive coefficient buffers and other decoder allocations may exceed it.
Encoded byte, decoded byte, axis and pixel limits above are enforced. Existing
line, scan, page, checkpoint and IPC budgets still apply; page charging includes
admitted base64. Returned preview fields are
validated again by the client before display. These checks are resource limits,
not a promise that every decoder accepts every PNG/JPEG variant.

**View recorded image** explicitly decodes one image with the browser bitmap
decoder into a canvas. JPEG EXIF orientation is respected while independently
checking raw encoded dimensions and actual oriented bitmap dimensions. No
object URL, image cache, auto decode or persistent media store is created.
Closing the preview, changing its source, losing access, evicting its row or
unmounting clears its canvas; a late bitmap is closed without painting. Only
one decode may be in flight across Chat panel remounts and source/session
changes, with no queue or automatic retry. Devices without the
required bitmap/canvas support report that preview is unavailable.

Owned native fixtures cover static PNG, ordinary/progressive JPEG admission,
placeholders, legacy output, paging and checkpoint composition. The small
progressive fixture is acceptance evidence, not a peak-memory measurement.
Chromium desktop/phone tests decode original PNG and
rectangular EXIF-rotated JPEG pixels and exercise cleanup and stale completions.
These are recorded-file tests, not provider/account execution, native Android/iOS
WebView acceptance or proof of live terminal binding. Other recorded formats,
including assistant/tool/generated media, remain separate work under issue #5.

The explicitly selected Linux owned-OpenSSH fixture executes the built companion
through product `agent_transcript` for synthetic Grok, Claude and Codex Records.
It checks exact original PNG/JPEG base64 and decoded bytes over multi-frame JSON
responses, default-off page equivalence, pagination and unchanged source files.
The temporary daemon and protected source session are cleaned up. A separate
custom-peer fixture holds channel confirmation, revokes the original lease and
verifies no command dispatch after reauthorization, late channel closure and
recovered channel capacity. That deterministic cancellation check is not proof
of cancelling an already-running remote image decoder.

The same explicitly selected SSH case also reads a synthetic Claude fork with
`view=conversation` and image opt-in. It checks the existing latest eligible
branch's exact IDs, text and original PNG/JPEG bytes, excludes the abandoned
branch's distinct image and text, and recovers the default-off page exactly after
removing preview fields. The original lease, protected SSH source session and
disk bytes are retained. There is no caller-supplied branch selector or inferred
UUID grammar. This verifies recorded reconstruction/transport composition, not
live provider branching or GUI/WebView behavior.

To reproduce the real transport case, build `cargo build -p lazysh-agent --locked`
in the same checkout, set `LAZYSH_TEST_AGENT_BIN` to the absolute path of that
checkout's private `target/debug/lazysh-agent`, then run
`cargo test -p lazysh --lib ssh::tests::openssh_recorded_images_preserve_bytes_and_default_off --locked -- --ignored --exact`.
Verify the binary's current build/dependency paths rather than using an unrelated
installed companion. This requires local OpenSSH; it creates only synthetic
files and does not start a provider or read private transcripts. Other host OSes,
native WebViews, live provider recordings and physical devices remain unverified.

Codex Records admits only `response_item` → `payload.type=message` → `role=user`
→ `content[].type=input_image` with `image_url` beginning exactly
`data:image/png;base64,` or `data:image/jpeg;base64,`. The suffix remains subject
to canonical base64 and all existing image limits. No percent-decoding,
alternate MIME parameters or image-type aliases are inferred. `file_id`, local
paths, HTTP URLs and all unknown variants remain inert; no reference is resolved.
Selecting Codex from Claude conversation establishes Records and clears image
opt-in. This does not enable Codex conversation reconstruction or Follow.

The source contract is official Codex **0.164.0**, tag `rust-v0.164.0`, pinned at
[`6aaac694803004a63c6f393d153c96d22521a6b9`](https://github.com/openai/codex/tree/6aaac694803004a63c6f393d153c96d22521a6b9).
This is selected source inspection, not execution of a provider or private
rollout. [User conversion](https://github.com/openai/codex/blob/6aaac694803004a63c6f393d153c96d22521a6b9/codex-rs/protocol/src/models.rs#L2155)
and [preparation before persistence](https://github.com/openai/codex/blob/6aaac694803004a63c6f393d153c96d22521a6b9/codex-rs/core/src/session/mod.rs#L3652)
establish this beyond generic API types. Image storage can retain processed data
URLs or replace them with file references; upload failure can retain inline
bytes. Retention is conditional on the originating store/configuration, not
guaranteed for every rollout. The [durable policy](https://github.com/openai/codex/blob/6aaac694803004a63c6f393d153c96d22521a6b9/codex-rs/rollout/src/policy.rs#L22)
preserves message content and the [JSONL writer](https://github.com/openai/codex/blob/6aaac694803004a63c6f393d153c96d22521a6b9/codex-rs/rollout/src/recorder.rs#L2112)
serializes it without an image scrub on that path. The inspected text-based
compaction path omits images from replacement model context and appends a
compaction checkpoint. Records can therefore contain historical images no
longer in active context; this reader does not reconstruct compaction/rollback
history or inspect nested checkpoints. Other versions/variants, live provider
recordings, provider compatibility and native WebView acceptance remain unverified;
the Linux synthetic-file SSH transport check above is a separate bounded proof.

Claude's source contract here is the **shipped npm Claude Code 2.1.81 artifact**,
not an inference from generic Anthropic API types. Its input processing creates
base64 user image blocks (possibly resized/re-encoded); its retained-record
writer serializes message content to session JSONL without an image-redaction
step on the inspected path. This does not promise images exist in every session
or survive every retention setting. Tool-result media is a separate nested
shape and remains inert. Conversation image admission occurs only during final
normalization of the existing selected chain, without changing capture, branch
selection or parallel-tool recovery. When that exact row/image disappears, its
preview selection is retired; a later branch returning it needs a new View.

The [official package](https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-2.1.81.tgz)
matches its registry SHA-512 integrity. SHA-256: tarball
`875acc67241a94a6220b559712aff0b2c226458507648c308c73c9788bc45b2f`;
`cli.js` `66d05774a73a5abea90ee27cc42f1f9c0f28302bd59c90b5bbb352cd7dff0a4e`.
Bounded REA analysis parsed 14,560 bytes of exact selected functions/classes;
parent evidence `ev_4e2e06dfb4d7e0a48d9fb9e74cbb3c9164a965490217c02319bf876df694dd42`
retains partial graph coverage and 881 explicit unknowns. Original `cli.js`
UTF-8 byte ranges supporting input/constructor/record filtering/writer/serializer
are respectively `[11674187,11676420)`, `[10998218,10998820)`,
`[10934292,10934571)`, `[10900382,10909787)` and `[54034,54176)`.
These are static observations, not provider execution, full-path runtime or
current-version compatibility proof. Current 2.1.310 persistence is uninspected.
Owned fixtures model this schema without copying vendor implementation or
accessing private transcripts.

#### Opt-in checkpointed Grok Records

Legacy Grok Records paging/output stays unchanged. Unix companions also accept
an explicit consistency mode (the client offers explicit recorded-file Follow in Records view):

```sh
lazysh-agent transcript --agent grok-acp --path /absolute/path/updates.jsonl --checkpointed --offset 0
lazysh-agent transcript --agent grok-acp --path /absolute/path/updates.jsonl --checkpointed --offset NEXT_OFFSET --checkpoint TOKEN
```

Start at zero without a token. Resume with the returned token and its exact
`nextOffset`, including zero when a file is empty or has only an unfinished
record. The canonical receipt is
`g1:SOURCE_SHA256:NEXT_OFFSET:OBSERVED_LENGTH:PREFIX_SHA256`, at most 150 ASCII
bytes with lowercase hashes and canonical decimal byte counts. It binds the
exact selected pathname bytes, Unix device/inode and the entire observed file
prefix, including unread records and any incomplete final line. It is a
consistency receipt, not an authorization credential or a live-agent identity.

A request reads at most a 16 MiB snapshot, with the existing 256 KiB line,
4 MiB scan, 512 KiB output and 100-record bounds (native requests use 50).
The selected pathname is checked against the opened file before and after
capture. Observed replacement, truncation or changed observed prefix stops with
`TranscriptChanged`; concurrent modification during capture stops with
`TranscriptBusy`. Each request makes one attempt and returns no partial page or
new receipt on failure. There is no automatic retry/reset. An explicit busy
retry must keep the original receipt; reopening from zero is a separate choice.

An unterminated final line is not parsed or consumed, even if it is valid JSON;
split UTF-8 waits for its newline. It returns `hasMore: false` and a receipt so
later appends can complete it. A malformed tail later terminated by the writer's
recovery newline fails rather than being skipped. Rewind controls retain the
existing raw-reader treatment: their bytes advance the cursor, while displayed
older records are not removed or reconstructed into an active branch.

Checkpointed mode rejects conversation view, recorded session IDs, other agents,
missing/invalid receipts and mismatched/non-boundary offsets. The optional native
`checkpointed` argument defaults false; native validation occurs before SSH
execution and keeps the original SSH session/access lease. Hosts without supported
Unix file identity return `TranscriptIdentityUnsupported`; manual Records remains
available. Antigravity `v1` receipts and Claude conversation semantics do not change.

No stateless receipt can detect an unseen truncate/regrow restoring identical
bytes/identity, or eventual inode reuse. This does not establish journal continuity,
Grok release compatibility, model replay, live prompt targeting or provider access.

#### Follow Grok recorded files

Select Grok and Recorded messages, then choose **Start following recorded file**.
The client explicitly requests a verified first page from zero. Existing manual
pages remain visible until that request succeeds with a supported receipt; only
then does the verified page replace them and following begin. An older companion
or unsupported host pauses the attempt and preserves existing pages with its raw
diagnostic. There is no version guessing, legacy fallback or automatic restart.

**Follow recorded file** pauses/resumes the original verified view. Each read uses
its exact SSH session, selected source, original access lease and receipt. Reads
start two seconds after the previous request completes, one at a time; EOF and
incomplete tails are polled even when no more complete records are reported.
Cursor/source regressions, changed same-length prefix or rows without cursor
progress stop reads without mixing records. Verified pages must also use canonical,
strictly increasing physical record IDs within the newly consumed byte range;
a forward cursor cannot replay an earlier ID and overwrite its verified text. Errors keep the last verified view
and receipt. Resume retries that receipt; **Start following recorded file** is a
separate explicit action that verifies a new view before replacing it and starting
following. Manual Next/Refresh on a paused verified view also uses its receipt and
stays paused. Explicit Open returns to manual Records only after a successful read.

Hidden pages pause automatic reads, and a response invalidated while hidden cannot
reappear after showing the page. Source/view/session changes stop following;
original-lease loss and unmount suppress late results/errors without acquiring new
authority. The display keeps at most 500 rows. Scrolling into history preserves
reader position until **Jump to latest**. Controls/status/errors are localized in
English, Brazilian Portuguese and Spanish; remote diagnostics remain verbatim.

This reads raw recorded-file appends, not reconstructed model context or a proven
live agent pane. Rewinds do not remove older displayed records. Following does not
stage/send prompts, write terminal input, execute approvals or fetch recorded media.
Browser fixtures establish UI/IPC scheduling, not actual provider or OS WebView
acceptance. The native consistency limits documented above still apply.

#### Optional Grok recorded conversation

```sh
lazysh-agent transcript --agent grok-acp --view conversation --path /absolute/path/updates.jsonl --limit 50
```

Records remain the default. Selecting Grok in the client resets its view to Records; choosing Latest conversation branch is explicit. Refresh replaces the displayed branch. Claude Follow is unchanged. Grok Follow is available only for Records, never this reconstructed conversation view. Rejected reconstruction leaves the Records selector available and displays the original diagnostic alongside an explanation; it does not silently fall back and pretend the records form a conversation.

Grok conversation reads retain bounded streaming parsing. The selected path is
checked against the opened file's original metadata before reading and again
after the read loop, before reducing/publishing the owned parsed actions.
Observed rename, truncate, rewrite or append during capture fails with
`InvalidEvent`; no partial view, retry or reset is returned. A stable incomplete
final line is still ignored without consuming it, including valid JSON without a
newline and split UTF-8. Appending before a later explicit read can complete it.
The client keeps the previous displayed view when a requested refresh fails.

Manual conversation uses the shared [snapshot identity checks](#snapshot-file-identity)
on Unix and Windows alongside its length/modification-time checks. Unavailable
identity fails closed. These per-read guards do not establish cross-request file
identity or live-agent binding. Same-file rewrites restoring all observed bytes
and metadata remain unobservable. Claude,
raw Records, recorded-file Follow, CLI combinations and existing limits do not
change; no whole-file buffer or platform-only receipt is added.


This view scans the selected file from byte zero on every request: at most 16 MiB, 100,000 records and 256 KiB per line. Grok logs one record per streamed chunk, so the chunks of one message are joined as they are read and count as one record (a log of 50,000 chunk records is a few hundred messages); every other complete nonempty record counts once, including a tool update or a control record that a rewind later discards. It retains only normalized message actions and selected normalized tool patches, with a cumulative 16 MiB reconstruction budget: a message is charged once and each chunk joined to it adds its own blocks, and subsequently abandoned actions stay charged.

The cost of a request grows with the file, about 13 ms per MB measured on the development host (an optimized build without link-time optimization, one thread). A synthetic log of 8,320 records (2.1 MB) took about 27 ms, one of 52,000 records (13.3 MB: 500 turns of 100 streamed chunks, a tool call and a turn end each) about 170 ms, and one of 62,400 records (15.9 MB, just under the file bound) about 200 ms; before the change a log of more than 10,000 records was refused. At the Agent view's poll of about two seconds that is at most a tenth of one core. A file past 16 MiB, or past 100,000 records, is still refused, and the Agent view shows the reader's error while the Records view stays available. All tool IDs retain the existing 256-byte limit; final cards allow at most 1,000 blocks and assembled text at most 256 KiB. Output is the latest 1–100 messages within 512 KiB, using schema v1 `active_branch`, `hasMore:false` and truthful `truncated`. An incomplete final line is left unconsumed for a later refresh. Bounds fail explicitly rather than returning an incorrectly reconstructed suffix.

Adjacent chunks with the same explicit UUID `messageId` combine without losing text/thinking/media ordering; repeated nonadjacent keyed messages reject reconstruction. User blocks with the same explicit `promptIndex` combine. Identifier-free adjacent chunks combine only within an uninterrupted same-role run; this is a bounded display grouping, not proof of provider message identity. Tool/response/turn/control boundaries stop that grouping. Explicit `hideFromScrollback:true` user chunks still establish prompt boundaries but are not displayed.

Tool updates apply optional fields independently. Missing/null fields leave prior values unchanged; supplied content collections replace rather than append, including empty collections. An unknown explicit status clears a previous known status rather than presenting it as current. Orphan updates and duplicate initial tool IDs reject reconstruction. Rewinds are resolved before tool reduction so discarded updates cannot contaminate retained cards.

Only contiguous explicit zero-based `promptIndex` boundaries prove a rewind target. A marker removes the target prompt and all later actions; repeated rewinds can reuse those removed indexes/tool IDs. Missing/gapped/conflicting boundaries, unclassified user prompts before a rewind, out-of-range rewinds, mixed session IDs and unknown update tags fail visibly. Supported non-display snapshots, known response/turn/compaction signals and Grok Build's own notes about a turn (hook runs and messages, retried model requests, recaps) are explicit grouping barriers. This deliberately rejects unsupported files instead of guessing legacy prompt counting.

Compaction references do not replace visible transcript history with a summary. Prompt indexes continue across these markers, so a proven display rewind can cross a compaction boundary. Exact compacted **model context** lives in separate checkpoint files and is not reconstructed. Those files and every media/terminal/plan URI remain unopened. Selecting a file does not establish which agent is running in the terminal, authorize a live reply or supply a live status.

Evidence is official `xai-org/grok-build` commit `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8` (`SOURCE_REV` `559751fdcec02d413e4c57c8832ab275e4f44980`), inspected 2026-10-25: the [disk envelope and fixtures](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/storage/mod.rs#L721), [actual JSONL writer](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/storage/jsonl/mod.rs#L634), and [xAI extension definitions](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/notification.rs#L517). Its lockfile pins ACP 0.10.4 with schema 0.11.4. [Synthetic fixture provenance](../apps/agent/tests/fixtures/grok-acp/README.md) records checksums and type anchors. These source contracts do not prove equivalence to the previously inspected Grok 1.0.70 artifact or every installed release. No provider CLI, account data or real user transcript was executed/accessed. Full Grok conversation/runtime compatibility remains [issue #5](https://github.com/mihazs/lazysh/issues/5) work.

#### Grok Build in the Agent view

The Agent view follows the Grok Build session of a tmux pane when a hook of that session names the pane. Grok Build runs
hooks from `~/.grok/hooks/*.json` (and, unless disabled, from `~/.claude/settings.json`) with the event as JSON on stdin; its
input carries `session_id`, `cwd`, Claude's PascalCase `hook_event_name` and, once the file exists, `transcript_path`, the
session's `updates.jsonl`. Install the hooks from **Agents → Agent hook setup** (explicit version-5 discovery,
`lazysh-agent hooks install --agent grok`; see [Agent lifecycle hooks](agent-hooks.md#grok-build)), which owns
`~/.grok/hooks/lazysh.json` and binds it to the inspected companion. Or print the fragment yourself, review it and save it
under that name (the print-only command never writes Grok's configuration; a hand-saved file is a conflict for managed setup):

```sh
lazysh-agent grok-config --reported-history
```

The fragment runs `lazysh-agent ingest --agent grok --reported-history` on `UserPromptSubmit`, `PostToolUse`,
`PostToolUseFailure`, `Notification`, `Stop`, `StopFailure`, `StopCancelled`, `SessionEnd` and, with the opt-in, `SessionStart`.
`PreToolUse`, the one event that can deny a tool call, is deliberately not installed. Without `--reported-history` the same
events report only the state, and the Agent view shows the agent by name with **Show terminal**. The reported-history
database keeps the session id, the file path and the pane for seven days, as for Claude Code, and none of the prompt, the
tool input or the tool result.

What the companion accepts, so that the binding is evidence and not a guess:

- The pane is `TMUX_PANE` (or Zellij's pane identity) of the process the hook ran in. Nothing is inferred from the newest file
  of a folder or from the processes of the pane.
- Any top-level event that names an absolute `transcript_path` reports it, because the file may not exist when `SessionStart`
  fires. An event without one reports nothing; it does not mark the session ambiguous. Two different paths for one session
  id still make it ambiguous until the retention ends, as for every agent.
- An event that carries `subagentType` belongs to a sub-agent and is ignored, so a child never becomes a session of the pane.
  A sub-agent has its own session id and sets it on every event of that session; a permission prompt its command raises is
  reported for the parent session, without `subagentType`, so the pane still waits.
- States: a prompt or a tool event is **working**, `Stop` and `StopCancelled` are **done** ("Turn finished", "Turn
  interrupted"), `StopFailure` is **needs attention** ("Turn failed"), `SessionEnd` is **done**. A `permission_prompt`
  notification (a tool call, a sub-agent start or a finished plan) is **needs attention** waiting for an approval, and an
  `elicitation_dialog` notification (the `ask_user_question` card) is **needs attention** waiting for an answer; both
  hold the draft and leave the answer to the terminal. `idle_prompt` (the prompt box sitting idle) and `agent_error` (the
  `StopFailure` beside it says more) are ignored.
- Of Grok Build's dialogs the Agent view answers only the single-select question panel, on tmux ([Grok Build question panel](agent-view.md#grok-build-question-panel)), so approvals and other questions are terminal-only.
- **Stop** is offered on tmux only. Grok Build 1.0.122 ignores Escape while a turn runs, so the host sends one Ctrl+C, and
  only after reading the pane: its footer must offer `Ctrl+c:cancel` and its prompt box must be empty. With text in the box
  the key only clears the text, and on an idle screen a second Ctrl+C within about a second quits Grok Build. Otherwise
  nothing is sent and the view says **Stop not sent**. A queued follow-up is sent once the running turn is cancelled
  ([recorded screens](../apps/agent/tests/fixtures/grok-stop/README.md)).
  A question card submits on a single digit. The numbered rows differ between dialogs (a command prompt numbers its
  answers 1, 3, 4, 5 and a sub-agent start 2, 3). Ctrl+C cancels a running turn only with an empty prompt box: with a
  draft in it, the first press clears the draft and the turn goes on, and Grok Build's guide says further presses lead
  to quitting. It offers no `@` or `/` suggestions either.
- The guarded send is a bracketed paste and Enter. Grok Build took a one-line, a multi-line and a 30-line prompt byte for
  byte, replaced the grey suggestion its empty box shows, and queued a prompt sent while a turn ran. After `/rewind` the
  box holds the rewound prompt, and a send from the app is added to it.
- Grok Build also runs the Claude Code hook file. Its input is the only one with the camelCase `hookEventName`, so an
  `ingest --agent claude` call carrying it is reported as **Grok Build**, never as a Claude Code session whose transcript
  would be read as Claude's.

The Agent view reads the reported file with `--view conversation` and polls it about every two seconds: turns, thinking,
tool calls with their output and status (the ACP tool title is the card's name, so every tool is an ordinary tool card) and
the plan card. Sub-agents and background commands fill the work panel. Each prompt record names its model, which the
header does not show yet ([#3930](https://github.com/mihazs/lazysh/issues/3930)), and no usage record was seen. The
reconstruction limits above apply: a session past 100,000 records or 16 MiB shows the error and leaves the terminal
([#1844](https://github.com/mihazs/lazysh/issues/1844)). An ordinary turn wrote about 8 KB, so 16 MiB is about two
thousand turns.

The binding, states and conversation were checked on a real Grok Build 1.0.116 without an account, and so were the managed
hook setup and Zellij's pane identity ([recorded run](agent-view.md#recorded-grok-build-run)). Not covered: a signed-in account
and xAI's service and models ([#1842](https://github.com/mihazs/lazysh/issues/1842)).

Run the native Rust unit and CLI integration tests with `cargo test --package lazysh-agent --locked`, or `bunx moon run agent:test-rust agent:test-hooks`. Tests spawn the compiled executable with isolated state directories; there is no Python runtime or test script dependency.

Companion distribution checks reuse the existing CLI, settings and WAL owners with
`LAZYSH_TEST_COMPANION_BINARY` pointing only at an explicitly prepared absolute
executable. When unset, tests retain their usual Cargo-built executable. The host
test harness uses its native ABI; on Linux its subprocesses execute the actual
static musl companion, including reads of WAL retained by the host-side library.
Prepared bytes are hashed before those owners and revalidated afterward. Candidate
checks create no publication receipt; trusted-main staging uses the existing
release manifest and publication gates. This test-only override does not change
the installed companion's configuration or behavior.

`bun run test:storage` runs the agent library and `storage_wal` integration cases through an uncached moon task. The existing macOS/Windows native CI matrix executes this task, including each platform's actual temporary-volume admission, migration and crash/recovery checks. The separate Linux agent job retains the full package gate. Configuration of these jobs does not itself prove a native platform pass; inspect their actual results before merging a storage change.


## Diagnose companion write contention

The CI `agent` job runs a separate native timing probe after the normal package checks, including when those checks fail. Its result never changes the preceding checks' failure status. The probe has a two-minute CI step limit and prints only fixed phase names, worker indices, durations and commit counts for a temporary synthetic database. It does not print SQL, event values, database paths or account data.

Run the same probe locally with:

```sh
cargo test --locked --package lazysh-agent --lib storage_diagnostics::profile_storage_commit_phases -- --ignored --exact --nocapture
```

SQLite's statement profile records `BEGIN`, insert, retention and commit duration. The existing busy callback is wrapped only in this fixture to measure its elapsed waiting separately; `other_wall` includes all remaining work and scheduling, not a direct measurement of filesystem synchronization. SQLite profile durations have millisecond resolution. The hosted probe injects no delay and keeps the production journal, synchronization and three-second per-locking-episode budget unchanged. This follow-up probe runs after the normal checks, so it does not reproduce all concurrent load present in an earlier failure.

A second ignored native probe, `storage_diagnostics::profile_storage_with_known_commit_hold`, deliberately holds each transaction for 250 ms in a test-only commit hook. It demonstrates that serialized write-held time can exhaust some wait budgets, while checking that every acknowledged commit remains in storage. It is not run by CI and is not evidence that hosted failures are caused by `fsync`. Neither probe replaces the strict concurrent-write acceptance tests or fixes [issue #36](https://github.com/mihazs/lazysh/issues/36).

Issue #36 now includes an actual failing subprocess trace from run `40195936923`: successful rollback-journal writers occupy the write lock for 3.174 seconds across a 3.194-second interval; five competing writers fail before acquiring it. All 48 sync calls succeed and consume 2.235 seconds elapsed under tracing. This supports lock/sync serialization in that capture, while disk versus scheduler/tracer contributions and the earlier untraced failures remain unresolved.

A bounded local baseline/WAL comparison uses the unchanged sixteen-process CLI case, separate Cargo target directories and strace 7.2. Both preserve sixteen events. The rollback baseline records 68 sync calls, 206.764 ms elapsed sync time and 249.509 ms aggregate RESERVED-lock occupancy. The FULL/WAL candidate records 43 sync calls, 86.619 ms elapsed sync time and 86.574 ms aggregate write-lock occupancy (WAL's write-lock byte plus the one-time rollback-to-WAL conversion). Last-close checkpoints/reopens mean this is not simply one sync per event. It is one local observation with an observer effect, not a statistical benchmark, CI acceptance result, power-loss test or promise that a finite wait budget handles arbitrarily slow storage.

Each sixteen-writer contention case (`concurrent_hooks_preserve_every_event`, `simultaneous_initialization_and_ingest_preserve_every_event`, `concurrent_ingest_recovers_after_a_transient_database_lock` and `near_deadline_contention_counts_every_success_and_fails_explicitly`) times one burst against one otherwise idle store. Every commit holds the WAL write lock across one FULL flush, so a burst needs sixteen serialized flushes inside the three-second budget. Durable flushes on one volume slow each other, and on NTFS `FlushFileBuffers` also commits the shared volume log, so other cases in the same test process stretch every commit of a burst. In the release-tag Windows failure (run `42154258979`) the successful commits of one round were 0.04 to 1.5 seconds apart, while the same sixteen-writer probe run alone in that job committed in 2 to 8 ms. The cases, and `bootstrap_observation_tracks_real_store_per_thread` (two concurrent initializations under one bootstrap budget), take an exclusive test gate for the whole burst; every other companion run in the CLI test process, and the 120 in-process commits of `snapshot_caps_rows_and_uses_private_local_storage`, hold it shared. The gate is a lock in the test process plus a lock file in the shared temporary directory, so it also orders other test processes of the same user, such as another checkout's suite. Production storage, FULL durability and the three-second budget are unchanged.

The gate alone did not stop the Windows owner step from failing. In release-tag run `42235738142` all four gated cases failed with SQLite code 5 while other owner cases ran beside them, right after the same step compiled every test dependency into a cold target directory: an initializer's WAL switch took 1.67 s and its schema commit 1.75 s, and the two-thread bootstrap case missed its three-second deadline. The uninstrumented initialization case passed in 0.68 s later in the same job. Cargo runs the four owner binaries one after another, so no second test binary was running; the slow flushes came from other I/O on the runner at that time. The Windows step therefore compiles the owners first, runs every other owner case in parallel, and then runs the five burst cases alone with one test thread.

Issue [#2114](https://github.com/mihazs/lazysh/issues/2114) is the same family in the uninstrumented Windows step, which runs after the probe: with nothing else running, one of sixteen writers failed in its `ingest` stage with SQLite code 5 after waiting its three seconds, in release-tag run `44304249602` (two attempts) and in `44232262629`. Every worker had opened after 0.5 to 1.3 s (the one initializer; the other fifteen adopted its result under the shared bootstrap lock), and the successful ingests then finished 0.03 to 3.1 s after their open, about 190 ms apart on average. The second failed attempt passed its first two rounds and failed the third, so the slowdown began inside the step. The same step, binaries and compiles passed in the third attempt and in earlier runs, where the probe of sixteen commits finished in 0.2 to 0.3 s; in the failed attempts it took 5.4 s. The runner's flush latency varies about twentyfold from one moment to the next, and sixteen serialized FULL commits cannot fit three seconds once a commit takes more than about 190 ms. That is the documented capacity limit of one writer, not a lost wakeup, a second initializer or an early failure, so production storage, FULL durability and the three-second budget are unchanged. The burst gate now also checks that premise: after taking the exclusive gate (and at the start of each round of the initialization case), a burst times eight durable commits on the temporary volume and starts only once their median is at most 62 ms (a third of the budget's share per writer). It re-measures every 250 ms for at most two minutes and then fails explicitly, naming the measured latency, rather than racing a slowdown or passing vacuously. On Linux a slow-flush episode can be modelled with an `LD_PRELOAD` shim that delays every regular-file `fsync` behind one global queue for a few seconds; the initialization case then reproduces this exact failure signature without the wait.

The ignored Linux case `contention_cases_keep_their_budget_beside_slow_shared_flushes` runs two copies of the whole CLI test binary at once, each with four test threads, beside a simulated slow volume: an `LD_PRELOAD` shim delays every `fsync` by 50 ms and queues it behind all other flushes from every thread and process. With only the in-process gate, `concurrent_ingest_recovers_after_a_transient_database_lock` and `simultaneous_initialization_and_ingest_preserve_every_event` fail in both copies; with the cross-process gate every case passes. The CI `agent` job runs it with:

```sh
cargo test --locked --package lazysh-agent --test cli contention_cases_keep_their_budget_beside_slow_shared_flushes -- --ignored --exact
```

Every test that opens a store or runs the companion holds the gate (shared), not only the bursts: an ungated cold `Store::open` is about seven durable flushes, about 0.33 s of the shared volume at 50 ms each, and it queues in front of a running sixteen-writer burst. With the real companion, a sixteen-writer burst took 2.1 s alone, 2.7 s beside two such opens, 3.5 s beside six and failed writers (`sqlite_code=5` after the three-second wait) beside twelve or more (issue [#2976](https://github.com/mihazs/lazysh/issues/2976)). When the meta case fails, its message now carries the inner failure details, not only the summary lines.

Before the two parallel copies start, the same meta case runs every other CLI case alone, without the delay, and the shim ends the process at the first flush made while no test holds the gate. A case that forgets the gate therefore fails by name instead of starving a burst at random.

Issue [#3267](https://github.com/mihazs/lazysh/issues/3267) was that starvation. In the hosted runs for #4637 and #4864 the successful writers finished about 102 ms apart (one commit, two delayed flushes), then none finished for about 1.9 s, and the writers still waiting reached the three-second budget. A flush audit of the tested `main` commit (`be7234a12`) found 17 flushes per copy outside the gate, from the two writer-lock fixtures and the storage trace fixture, so 34 across both copies, about 1.7 s of the shared queue. Running `concurrent_ingest_recovers_after_a_transient_database_lock` under the shim beside a process that issues 34 such flushes during the burst reproduced `sqlite_code=5` in the `ingest` stage three times out of three; with 0 or 17 it passed three times out of three. The hosted runs recorded writer timings, not flushes, so the attribution rests on that match. #4927 gated those fixtures, and production storage and its budget are unchanged.

The shim models a queue of flushes, not NTFS itself. Windows coverage is the companion candidate job, which runs the same gated cases natively.

## Antigravity explicit step records

`--agent antigravity-jsonl` reads only an explicitly selected JSONL file:

```sh
lazysh-agent transcript --agent antigravity-jsonl --path /absolute/path/transcript.jsonl --limit 50
```

Native SSH Chat offers **Antigravity step records (explicit file)**; the Agent view reads the
log an [opted-in hook](agent-hooks.md#antigravity-cli) reported, by reference. Discovery and
conversation mode are rejected. Nothing launches Antigravity, reads sibling full
transcripts, executes tool arguments or follows media URIs. Existing adapter
choices/defaults and cursors remain unchanged.

The contract is pinned to the official **Antigravity CLI 1.4.7**, build
**5900205422411776**, extracted binary SHA-256
`40349135371a8ed1f1af1e9f8b741de99174ae9fce6380b96c2d1f543480af7a`.
Read-only runtime struct descriptors/JSON tags and writer callsites establish the
step record shape and both append and full-rewrite operations. [Independent
fixture provenance](../apps/agent/tests/fixtures/antigravity-jsonl/README.md) records
field types, artifact checks and the separate REA build-metadata evidence boundary.

Each record displays its literal `source`, `type`, `status`, optional `step_index`,
exit/error codes and producer `truncated_fields` flags. Available `content` and
`thinking` use existing text/thinking blocks. Tool summaries have no invented
invocation/result identifiers, and media become inert attachment placeholders.
All records use the neutral `record` role; repeated indices/status updates remain
separate physical records. Optional zero values are retained. Token counters are
exact decimal strings, including uint64 values that JavaScript numbers cannot
represent. Unknown string enums are retained without guessing roles. Known fields
with invalid types/ranges fail the read; unknown extra fields are ignored.

The response retains numeric byte `nextOffset` and adds an Antigravity-only
`checkpoint`: `v1:<observed file length>:<SHA-256 of those observed bytes>`.
Every request after the initial open must supply the returned checkpoint, even
when `hasMore` is false and refreshing. For example, pass both
`--offset <nextOffset> --checkpoint <checkpoint>`. Appends can continue only when
the entire previously observed prefix still matches. Truncation, changed bytes
(including same-size in-place or replacement rewrites), or a cursor beyond the
previous snapshot fail with `TranscriptChanged`; reopen at offset zero without a
checkpoint to replace the visible records. Byte-identical replacements are
content-equivalent and accepted between requests. Incomplete final lines wait
without advancing, and may be completed by a later append.

The reader bounds the observed file/hash to **16 MiB**, each physical line to
**256 KiB**, page scanning to **4 MiB**, output to **512 KiB** and page records to
**100**. Arrays/block amplification and label lengths are bounded. It reuses
regular-file, owner and no-follow admission checks, then compares size/mtime and
the shared Unix/Windows source identity after reading to detect ordinary
concurrent writer changes. Identity errors fail the read.
This is not a lock or atomic snapshot of a hostile metadata-preserving concurrent
rewrite. On such read errors, retry by reopening rather than mixing generations.
Producer compact truncation flags do not mean lazysh fetched a full transcript.

Focused checks:

```sh
cargo test --locked -p lazysh-agent --test antigravity_transcript
bun run --cwd apps/client test src/ChatPanel.test.tsx
```

Synthetic fixtures and controlled rewrite tests establish this bounded contract;
no actual Antigravity conversation/account file or provider CLI was used. Full
enum normalization, branch/update reconstruction, tool-result associations,
producer truncation thresholds, crash consistency, cross-version behavior and
real-file/device acceptance remain open integration work.

### Same-invocation storage failure diagnostics

Set `LAZYSH_STORAGE_DIAGNOSTICS=1` explicitly to add one bounded stderr record when a Store constructor or ingest operation fails. Only the exact value `1` enables it. Successful storage operations and default stderr remain unchanged. The original error, exit status and numeric SQLite code are preserved; failure to write the extra diagnostic does not replace the original error.

The `lazysh-storage-diagnostic ` prefix is followed by a finite JSON record containing `phase`, `result` and optional numeric `sqliteCode` (null when unavailable). Phases distinguish non-SQL preparation, native bootstrap locking, SQLite open/configuration and individual constructor/ingest boundaries, including commit. Extensible error strings are classified as `OtherError`; no error text, SQL, paths, descriptors, timestamps, command arguments or lifecycle content enters this record. A phase names the call that returned the error, not an asserted underlying cause. Errors outside the instrumented Store constructor/ingest boundaries have no phase record; there is no retained last-phase state.

The existing Linux concurrent-hooks syscall fixture opts in only its traced child processes. Its bounded manifest retains at most one validated finite record per worker alongside the existing worker/PID trace association, never arbitrary child stderr. This observes the same CLI invocation; the separate ignored fresh-store profiler remains a different experiment. Diagnostics do not add retries, alter validation, increase deadlines or weaken FULL synchronization. Syscall observation can itself affect scheduling, and a new phase record does not establish the cause of earlier unobserved failures.

## Explicit local installation prerequisite

Companion binaries expose `lazysh-agent installation inspect` and
`lazysh-agent installation install --expected-plan <planSha256>` on Linux and
macOS. The app's **Install through this device** fallback (a host that cannot reach
GitHub) uses them after it uploads a companion; the default **Install companion**
and **Update companion** actions do not: the host downloads the pinned release
itself with a fixed script (`apps/client/src-tauri/src/companion/install/bootstrap.sh`,
reviewed like code and embedded in the app) that checks the exact size and SHA-256,
tests the file in a cleared environment, keeps the previous companion as
`lazysh-agent.previous` and renames the new one over the managed executable. That
script reports newline-delimited JSON progress and one result and exits with the
documented update codes (20 network, 22 verification, 23 newer installed, 24 self
test, 25 rolled back, 26 busy, 27 unsafe location, 30 missing host tool). Historical
v0.23.0 binaries and release assets remain unchanged.

Inspect does not create directories, locks, settings or event state. Its schema-v1
JSON includes `supported`, the actual running executable's `source`
(`version`, lowercase `sha256`, `bytes`), absolute `destination`, `existing`
(`state: "missing"`, or `state: "present"` with `sha256` and `bytes`), and opaque
`planSha256`. The caller must compare source identity to its trusted release
receipt and show the destination/version before explicit confirmation. The plan
hash binds all source fields, the derived destination and existing identity; a
changed user-data location or intervening installation invalidates it.

The only destination is `lazysh/companion/lazysh-agent` below the operating
system's user-local data directory (Linux uses an absolute `XDG_DATA_HOME` or
`~/.local/share`; macOS uses `~/Library/Application Support`). There is no arbitrary
destination flag and `LAZYSH_STATE_DIR` does not redirect installation. Custom
symlink routes, shared/private-file violations, nonlocal or unknown filesystems,
nonregular files, and executables larger than 64 MiB are refused. An existing
managed executable must be owned, single-linked and mode 0700.

Install rechecks the plan under a kernel file lock, copies the retained actual
executable into a private same-directory temporary file, verifies its exact hash
and size, synchronizes it, and renames within the retained directory descriptor.
Schema-v1 result JSON contains `status`, `committed` and the resulting `plan`.
`installed` means replacement and directory synchronization succeeded; `reused`
means the exact executable already existed without replacement. Ordinary
rejections exit nonzero with a redacted finite error class and no success JSON.
`committedDurabilityUnknown` with `committed: true` means the rename happened but
its subsequent directory synchronization or identity readback was inconclusive:
inspect again before retrying, and never assume rollback. A killed process can
leave an operation-owned `.install-*` temporary file; cancellation must never
remove the installed destination. Installation does not update PATH, hooks,
settings, database contents or running agents.

Windows inspect returns `supported: false` and
`reason: "windowsInstallerUnsupported"`, plus the `destination`
(`%LOCALAPPDATA%\lazysh\companion\lazysh-agent.exe`) and the `existing`
executable (`{"state":"missing"}`, or `state: "present"` with its `sha256` and
`bytes`, as on Linux and macOS) once the managed namespace is admitted (below).
Install admits the namespace first, then answers `windowsInstallerUnsupported`;
neither creates anything. Windows binary downloads and normal CLI/storage checks
remain supported. The installer fixture and app slices of issue #490 and the
complete in-app installer (issue #476) are still open, so Windows stays
unsupported. The Windows OpenSSH probe and command adapter are described under
[Windows OpenSSH hosts](#windows-openssh-hosts).

### Windows namespace admission

`lazysh_common::windows_acl` decides from an object's owner SID and DACL whether
it is private to the current user. The owner must be that user, the
administrators group or the system. A file or directory is admitted as **no
foreign change** when no other account holds an allowed right that writes data,
appends, writes attributes or extended attributes, deletes the object or a child,
or changes its DACL or owner (an executable others may still read and run), and
as **private** when no other account holds any allowed right. A directory
that only leads to private data, such as a drive root or a shared parent, is
admitted as **no foreign replace**: others may read it and add entries beside the
existing ones, but none may delete or rename it or its entries, or change its
DACL or owner. `admit_chain` applies it to every directory from the volume root
(which is not read: it cannot be replaced) down to a leaf, and the leaf's own
requirement to the leaf; the Windows Parakeet model storage uses it (see
[Parakeet dictation](voice-parakeet.md)). Deny entries and
inherit-only entries are ignored, a NULL DACL is refused, and the system,
administrators and `OWNER RIGHTS` entries never count as foreign. Reading a path
first refuses symbolic links, junctions and every other reparse point. The
decision is a pure function over the owner and the entries, tested on every
platform; the Windows reader and the decisions on real files and `icacls` grants
run in the hosted Windows desktop job.

`lazysh-agent installation inspect`, `installation install` and `update` use it
on the managed namespace before they report, run, create or replace anything:

| Component, from the top | Admitted when |
| --- | --- |
| The local application data folder, `lazysh` and `companion` | each one that exists is a real directory (no link, junction or other reparse point) and is **no foreign change** |
| `lazysh-agent.exe` | it exists as a regular file (no link or reparse point) and is **private** |

A component that does not exist yet admits as absent, and nothing below it is
read. A path that cannot be read is refused, never taken for absent. `update`
refuses an unadmitted namespace with exit 27 (`unsafeInstallLocation`) and
`installation` with `InstallUnsafeNamespace` (a directory) or `InstallUnsafeFile`
(the executable), in each case before anything changes. `update --check` and
`--status` run a managed `lazysh-agent.exe` for its version only when that file
and its directory are **no foreign change**; otherwise its version is reported as
unknown and `update` itself refuses.

Not verified: the check and the later use are separate steps on paths, so an
administrator or the current user itself can still change the namespace between
them (another account cannot, which is what admission establishes); folders above
the local application data folder are checked for reparse points only, not for
owner or DACL; hard links to the executable, alternate data streams, integrity
labels and the ACLs of the lock file and the kept previous copy are not
inspected; the filesystem is required to be local but not NTFS. The decision on
real owners, grants, junctions and non-regular executables runs natively with the
prepared `lazysh-agent.exe` in the hosted Windows job of `companion-artifacts`
(`apps/agent/tests/windows_admission.rs`); no developer machine with Windows was
available to the author.

## Windows OpenSSH hosts

Companion commands carry the app's compiled version on Windows as on Unix. An older companion that does not recognize this environment variable ignores it. The app installs the companion on an x64 Windows host through the host route described below.

The app can run a `lazysh-agent.exe` that is on the `PATH` of a Windows host reached over OpenSSH (#1725, part of #490). The host's default shell is `cmd.exe`, Windows PowerShell or something else, and each unquotes differently, so the app never relies on it.

**Identification.** The POSIX probe runs first, as before. Only when it exits non-zero (a Windows host has no `sh`; the shell's message is localized and is not matched) does the app run one more probe, `powershell.exe -NoProfile -NonInteractive -InputFormat None -OutputFormat Text -EncodedCommand <base64 of the UTF-16LE script>`. A line made only of fixed words and base64 reaches the script unchanged through `cmd.exe`, PowerShell and POSIX quoting alike. Every encoded script silences PowerShell's progress and asks for text output, so a command's error is plain text and not a CLIXML stream. The script prints a fixed marker, the architecture (`AMD64` or `ARM64`, read from `PROCESSOR_ARCHITEW6432` first so an emulated shell does not hide it), the user's SID and `%LOCALAPPDATA%` as base64 of UTF-8, so a profile path with non-ASCII characters survives the console code page. Any other answer (no marker, `x86`, a malformed SID, a relative or UNC path, a banner or extra lines) leaves the host unidentified. A positive or negative answer is remembered for the SSH connection, like the Unix one; a probe that failed or timed out is asked again. A host that answers the POSIX probe never sees the second one. Changed default: a host that exits non-zero for the POSIX probe and for this one (a restricted exec-only shell) now costs one more failing exec each time it is asked.

**Commands.** Every `lazysh-agent ...` command the app builds (POSIX-quoted text, as for a Unix host) is turned into the same encoded form: one PowerShell script that finds the program to run (the admitted managed executable, below, else the first `lazysh-agent` program on the `PATH`; PowerShell never runs one from the current directory, which `cmd.exe` would), calls it with each argument as a single-quoted literal and exits with its status. A missing companion exits 127 with `lazysh-agent: command not found` (a server whose default shell is Windows PowerShell, which runs `powershell.exe -Command <line>`, reports every non-zero status of the command as 1; the app treats any non-zero status as a failure and the required marker is printed with status 0 either way); a command the app asks for as *required* (`account-usage`, `transcript-watch`, the Herdr conversation) answers its marker instead where a POSIX host exits 2, 126 or 127, and drops the companion's stderr as the POSIX form does. Windows PowerShell 5.1 builds a native command's line itself, so an argument it cannot pass as written is refused with `companion_command` instead of guessed: an empty one, one with a double quote (also the typographic ones), one with a control character, and one that contains a blank and ends in a backslash. A command whose encoded line passes about 8,090 characters is refused as well, which keeps it inside the 8,191 characters `cmd.exe` accepts for the whole line with the server's own prefix; a path of about 2,600 characters still fits. Output is relayed by PowerShell, so every line ends with CR LF and the companion's stderr may be wrapped in PowerShell's error text; the app's readers ignore the carriage return.

**Managed companion.** After the probe identifies the host, the app reads the managed namespace in one more exec per connection, as the Unix helper does before it runs `<data>/lazysh/companion/lazysh-agent`. A second encoded PowerShell script looks at `%LOCALAPPDATA%` (the folder the probe reported), `lazysh`, `companion` and `lazysh-agent.exe` from the top and prints, for each, that it is absent, a reparse point (never followed), unreadable, or a directory or file with its security descriptor as base64 of the self-relative bytes `GetSecurityDescriptorBinaryForm` gives. It stops at the first component that is absent, a link or not a directory, so nothing under it is read. The app reads the descriptors and decides with the same `lazysh_common::windows_acl` rules as the companion's own [namespace admission](#windows-namespace-admission), for the SID the probe reported: each directory is a real directory and **no foreign change**, the executable is a regular file and **private**. A descriptor that cannot be read faithfully (an entry type other than allow and deny, malformed bytes) refuses, as an unreadable component does.

| What the read shows | What the app runs |
| --- | --- |
| The executable, admitted | `lazysh-agent.exe` by its absolute path, falling back to the `PATH` lookup if the file is gone at run time |
| Nothing there yet (the folder, a directory or the file is absent) | the first `lazysh-agent` on the `PATH`, as before |
| A refused namespace (a link or junction, a file where a directory belongs, a directory where the executable belongs, a directory or file another account owns, a directory another account can change, an executable another account can read) | the `PATH` lookup; the refusal and its class (directory or executable) are written to the app's standard error, never used |
| An exec that fails, times out or prints something else | the `PATH` lookup |

The decision is made once per SSH connection, with the probe, so a change to the namespace is noticed when the connection is made again. Between the decision and each run the namespace can change: another account cannot (that is what admission establishes), but the user and the administrators can, and PowerShell cannot evaluate the Rust rules inside every exec, as the Unix helper re-checks inside every exec; the script only keeps the run inside the admitted path while the file exists. A DACL so large that the read passes about 8 KiB is not understood and keeps the `PATH` lookup. #1445 C3 (the PowerShell bootstrap) can use the same facts and decision rather than its own script.

**Installing on a Windows host.** An x64 Windows OpenSSH host, identified by the probe above, is installed through the **host route** only (#1727): the host downloads and the phone sends the pin it verified from the release metadata (version, size, SHA-256). The offline device route (download on the phone, upload over SFTP) is not offered for Windows: the panel says so, and the route answers `companion_install_unsupported`, as do x86 and ARM64 hosts, for which no Windows companion is published. The route runs one of two encoded PowerShell lines, whichever applies:

| What the host has | What the app runs |
| --- | --- |
| A companion (the managed one, else the `PATH`'s) | `lazysh-agent update --json --yes --ensure-managed --version V --expect-sha256 H --expect-bytes N`. On Windows the running executable stands in for a missing managed copy, so without `--ensure-managed` a `PATH` copy at the pinned version would answer `upToDate` and place nothing. The managed copy counts as already installed (`reused`, nothing asked of the host) only when it has the pinned version **and** the pinned bytes. |
| No companion, or one older than `update` (exit 2 and a complete `lazysh-agent.exe --help` without it) | One encoded PowerShell line (`install/bootstrap.ps1`, within the 8,091 characters of the `cmd.exe` line): it downloads `https://github.com/mihazs/lazysh/releases/download/vV/lazysh-V-windows-agent-x64.exe` over TLS 1.2 (HTTPS only, at most 3 redirects, never more bytes than the pin) to a staging file in the user's temporary folder, checks its size and SHA-256 against the pin, then runs that file as the `update` above, so the rename-then-place replace, the kept `lazysh-agent.exe.previous` and the rollback are the one tested updater, not a second PowerShell implementation. The staging file is deleted on every outcome. |

The bootstrap prints the same progress and result lines as the Unix script and ends with the updater's own exit status (20 network, 22 verification, 26 busy and so on), so the panel reports a Windows install exactly as it reports a Unix one. A running `lazysh-agent.exe` is renamed aside, not overwritten, and keeps running. After either line the app runs `lazysh-agent.exe --version` by the managed path (never the `PATH`) and requires the pinned version. A connection that had chosen the `PATH` copy before the managed one existed identifies the host again, so its next command runs the new copy. **Roll back** and **Check for updates** work on a Windows host through the same `update --rollback` and `update --status`. `installation` (the agent command the device route would use) still reports `windowsInstallerUnsupported`, because that route is not offered.

**What stays Unix-only.** The device route above, hook setup and the Herdr user-install lookup.

**What is verified.** The probe parser, the encoding, the argument rules and the length limit run on every platform (`companion::powershell`). The fixture SSH server answers the POSIX probe as `cmd.exe` does and the probe and commands as PowerShell would, which verifies the order, the single probe per connection and that no POSIX text is sent. The hosted Windows desktop job runs the probe and the adapter through real `cmd.exe /c` and `powershell.exe -Command`, with a stdin that stays open as an SSH exec channel's does, against the SID and local application data of the runner and the prepared `lazysh-agent.exe`: the version, an argument with spaces, quotes, shell syntax and non-ASCII text echoed by `reported-history`, the exit status 2 of an unknown command, the required marker and the missing companion. The namespace read is verified by `companion::powershell` on every platform (the script's shape, the rows, the decision for an absent, admitted, foreign-owned, changeable, linked and misplaced component, and which program the command runs) and by `lazysh_common::windows_acl` (the descriptor reader over every truncation and unknown entry, and the walk over facts). The hosted Windows job also runs the reader through real `cmd.exe /c` and `powershell.exe -Command` against a stand-in profile with real files, a junction and `icacls` grants, compares the rows with what the native reader reports for the same files, compares the decision with the native admission, and runs the managed executable ahead of a different `lazysh-agent.exe` on the `PATH` (and the `PATH` one once the namespace is refused or the file is absent). The same job then runs the app's own SSH client against a real Windows `sshd.exe` (#1726): the build the image carries, started as an ordinary process of the job user on a fresh loopback port with throwaway host and user keys, once with `cmd.exe` and once with Windows PowerShell as the server's `DefaultShell` (`HKLM:\SOFTWARE\OpenSSH`). The server builds a session's `PATH` from the registry (a `PATH` set for `sshd.exe` itself, or by `SetEnv`, did not reach the session on the hosted image), so the case puts the prepared `lazysh-agent.exe` first on the user's `PATH` and gives the user a state directory of its own, as an installed companion would have. Each case reads the registry back and then asks the server to run `echo %OS% $PSVersionTable.PSVersion.Major` (only `cmd.exe` expands the first word, only PowerShell the second), so a runner that ignores `DefaultShell` fails naming the shell instead of passing under the other one. It requires the probe to identify the host, `lazysh-agent --version` and an argument with spaces, quotes, shell syntax and non-ASCII text (echoed back by `reported-history`) to arrive as written, and the status (2 under `cmd.exe`, 1 under PowerShell), stdout and stderr of a failing companion to be the shell's own. Then it replaces the companion on the `PATH` with the test binary and runs it through the server under the same shell, which fails unless the `LAZYSH_APP_VERSION` it finds in its environment is the version this build carries (a PATH-resolved companion receives the handshake). Next it puts `whoami.exe` there as a companion older than the handshake, which knows nothing of the variable, and requires the command to run and answer for the session's account. Last, it installs the test binary as the managed companion in the real `%LOCALAPPDATA%\lazysh\companion` of the job user (only the directories it creates, restricted to that user and the system; it refuses to run over an existing `lazysh-agent.exe` and removes what it placed, also when it fails), requires the app's own admission of that namespace, opens a second connection to the same server (the host is identified once per connection) and runs the probe case through it: the `PATH` one, which fails on that command line, never runs, so the answer shows that the managed executable ran first and received the version too. Afterwards the port must refuse and every registry value it set must be what it was; the registry guard also restores them when a case panics (its own case runs it against a scratch key). The hosted image has Git for Windows' `sh.exe` on its `PATH`, and the host is identified as Windows all the same. The install cases (#1727) run on the same server (`windows_openssh_install_fixture`): the release comes from the owned fake release server of `packages/companion-release` (the fixture adds its `releases/download/vV/<file>` URL), whose certificate is added to the machine's trusted roots for the case and removed again, and the host's sessions get its endpoint, a state directory and a temporary folder of their own through the registry. Under each shell it requires, in order: a tampered file refused with a digest mismatch and a cut download refused as a network failure, each leaving no managed copy and no staged file; an install on a host with no companion (the managed file equals the published bytes, no previous copy, the phone downloaded nothing); a reuse that sends the host no request at all; **Check for updates** reporting `upToDate`; an update of a same-version copy with other bytes while that copy is running (the running file refuses a write, is renamed aside and kept as `lazysh-agent.exe.previous`, and keeps running); and the rollback that restores the kept copy. Last, a newer app updates that companion (#1951). The case claims a later app version and publishes a stub companion of that version: with the **Companion updates** switch off, saved through the Host settings commands, a connection is told `policyOff` and the release server receives no request; with it back on, four connections that ask at once are each answered while the download is still held, with `started` or `running`, the release is downloaded once, and the managed copy becomes the published file with the old one kept as `.previous`. The panel's rendering of those states is covered by the client tests, not on Windows, and a `done` reply from a really newer companion by `apps/agent/tests/app_update.rs`. x86 and ARM64 hosts are refused by the unit tests of the target choice, since the hosted runner is x64. Not verified: PowerShell 7 or another shell as the default, Windows on ARM and 32-bit hosts, a Windows PTY or interactive session, a managed executable that changes between the decision and a run, and the output fidelity of very large or long-lived streams under a non-UTF-8 console code page.

## Listening ports for sign-in callbacks

`lazysh-agent listeners` prints the TCP sockets that are listening on a loopback or a wildcard address, so the app can confirm that the `http://localhost:PORT` a sign-in command printed is really being served by the host's own process (detection tier 1 of ADR 0004, `docs/architecture/adr-0004-sso-localhost-tunnel-and-guest-browser.md`; nothing is tunnelled by this command). It reads no argument vector or environment and starts nothing.

```sh
lazysh-agent listeners [--port N]... [--json] [--watch [--interval-ms 250..5000]]
```

One JSON object per line, `"schemaVersion": 1`; the app ignores fields it does not know.

```json
{"schemaVersion":1,"event":"snapshot","listeners":[
  {"family":"tcp4","address":"0.0.0.0","bind":"wildcard","port":36871,"uid":1000,"ownedBySessionUser":true,"pid":4029144,"comm":"aws","startedAt":"2026-11-13T10:00:01Z","ageSeconds":2}
]}
```

| Field | Meaning |
| --- | --- |
| `family`, `address`, `bind` | `tcp4` or `tcp6`; the bound address; `loopback` (`127.0.0.1`, `::1`, an IPv4-mapped loopback) or `wildcard` (`0.0.0.0`, `::`). A socket on any other address, including `127.0.0.2` and an interface address, is not listed. |
| `port` | 1 to 65535. `--port` may be repeated to report only those ports. |
| `uid`, `ownedBySessionUser` | The socket's user id (Unix) and whether it is the user running the command. Windows reports no user id; `ownedBySessionUser` there means the owning process runs in the same logon session. |
| `pid`, `comm` | The owning process id and its kernel name (`comm`, at most 15 bytes on Linux). Absent when the owner cannot be read, which is the case for another user's process (the NetBird daemon, for example); `ownedBySessionUser` is then false. |
| `startedAt`, `ageSeconds` | UTC start time of the owning process, not of the socket (a long-lived process that opens a new port looks old), and how long that process had run at the read. `ageSeconds` is measured on the host's own clock, so it does not depend on the clocks of the host and the device agreeing. Linux and macOS (through `ps`); Windows omits them, and the app then relies on seeing the listener appear. |

At most 256 entries are printed, sorted by port; when more exist the snapshot carries `"truncated": true`. Linux reads `/proc/net/tcp`, `/proc/net/tcp6` and `/proc/PID/fd`; macOS and other Unix systems parse `lsof -F`; Windows parses `Get-NetTCPConnection` through PowerShell. A host where that tool is missing or too slow fails with exit status 1 and a fixed `ListenersUnavailable` message.

With `--watch` the command prints the snapshot, then one `{"event":"listen","listener":{...}}` or `"close"` line each time a listener appears or disappears (polled every `--interval-ms`, default 1000), and `{"event":"heartbeat"}` after 5 seconds without another line. It ends when its standard input closes. A companion that predates the command answers with exit status 2; the app then falls back to the `ss` or `lsof` discovery that Previews uses.

## Host setup commands in the app (`companion_setup`)

Tracking: [#3939](https://github.com/mihazs/lazysh/issues/3939), part of the built-in host setup ([epic #3945](https://github.com/mihazs/lazysh/issues/3945)). This is the native layer the setup card ([#3940](https://github.com/mihazs/lazysh/issues/3940)) builds on; it has no interface of its own yet. One closed command, `companion_setup`, takes a session (an SSH host or a `local:` terminal) and one of three requests and runs the companion's `setup` command on that host's companion, or on this device's:

| Request | Companion command line | Changes |
| --- | --- | --- |
| `{action: "check"}` | `lazysh-agent setup --check --json` | nothing |
| `{action: "apply", shim?, hooks?}` | `lazysh-agent setup --apply --json [--shim] [--hooks AGENT...]` | the named items; name at least one |
| `{action: "repair"}` | `lazysh-agent setup --repair --json` | only recorded items that went stale |

Agents are the names of [hook setup](agent-hooks.md) (`claude`, `codex`, `kimi-code`, and so on); they are sorted and de-duplicated before they reach the command line, and anything outside that list is refused before a command runs. A local session runs the companion from the lasting managed path (the same rule as hook setup), because the shim wrappers and hooks point at the executable.

The answer is `{status: "report", ...}` or `{status: "companionTooOld"}`. A report carries `schemaVersion` (1), `action`, the companion `version`, `complete`, `recorded` (`shim`, `hooks`) and `items` (`shim` or `null`, `hooks[]` with `agent`, `state` and `profileRoot`); the states are those of the companion's `setup` command ([#3938](https://github.com/mihazs/lazysh/issues/3938)). The companion's `detail`, which names paths in your home, is dropped. A run that did not finish ends with a non-zero exit after printing its report; the app still receives that report with `complete: false`. `companionTooOld` means the host's companion answered the unknown command with exit status 2 (or 126, 127) and printed nothing: nothing was changed and the companion needs updating first. Any other failure without a report is an error, and output that is not exactly a report (an unknown field, state, agent or action, another schema version, more than 128 KiB) is `invalid_output`. The renderer parses the answer a second time (`parseHostSetup` in `apps/client/src/hostSetup.ts`) and refuses the same things.

## Review a repository from the host terminal

`lazysh-agent review status DIRECTORY` and `lazysh-agent review diff DIRECTORY FILE` print the changed files of a Git repository and the patch of one file, as plain text or with `--json` as one line, read-only and under the app's review bounds. Details, output formats, exit classes and the languages of the help are in [Repository review](repository-review.md#review-from-the-hosts-terminal). The command is not part of what the app calls, so it needs no companion update to use the Diff view and no settings switch.

## The Set up this host card

Tracking: [#3940](https://github.com/mihazs/lazysh/issues/3940), part of the built-in host setup ([epic #3945](https://github.com/mihazs/lazysh/issues/3945)). On a connected SSH session whose terminal is showing, the app reads the host with `companion_setup` `{action: "check"}` (read-only, [above](#host-setup-commands-in-the-app-companion_setup)). It offers the card when the host's companion is absent or has no `setup`, when the report says the browser shim is `absent`, `partial` or `failed`, or when it lists a detected agent whose hooks are `absent` or `prepared`. It stays silent when the shim is `installed` or `unsupported` and no agent has hooks to offer, when only `conflict` rows are left, and when the host cannot answer.

| Row | What it writes | When it is listed |
| --- | --- | --- |
| The companion | `lazysh/companion/lazysh-agent` in the user data folder, installed through the host (the host downloads and verifies it), or through this device when the host has no route to GitHub and you choose **Install through this device** | the host has no companion, or one without `setup` |
| The browser shim | The wrapper links and the marked block in the shell startup files described [below](#what-install-writes), through `companion_setup` `{action: "apply", shim: true}` | the shim is not enabled |
| Hooks for one detected agent | The agent's lifecycle hooks in its existing profile directory, through `companion_setup` `{action: "apply", hooks: [agent]}`; the companion reads the agent's status and installs against the plan it reports, so a profile that changed in between is refused, not overwritten | the companion's check lists the agent with a profile directory and its hooks are `absent` or `prepared` |

Nothing is written before an answer. **Always** runs the rows above in order (hooks only for the agents whose box is still ticked, each box default on) and ends with a note to restart the shell on the host (running shells keep their old `PATH`); **Not now** hides the card for this connection and stores nothing; **Never** stores the choice for the host. The choice is kept on this device only (`lazysh.host-setup-consent.v1` in the app's storage, one entry per host, the same shape as the update choice) and can be taken back under **Agents → Setup**. With Always given, later connections run the same check and set up the companion and the shim that are missing without a card, once per connection; a failure is shown with **Try again**. A host without the companion cannot name its agents yet, so the card has one box, ticked by default, for **every agent found on this host**: the one **Always** then asks the new companion what it sees and sets up the shim and those agents' hooks together; unticked, the agents are offered one by one once the companion is there. Claude Code and Codex get the two [product skills](product-skills.md) with their hooks, and their rows say so. Hooks are never written without a tick: a host whose agents have none shows **Set up agent hooks on <host>** with one box per agent and **Set up hooks** or **Not now**. A `conflict` row (the agent already has hooks of its own that lazysh does not own) is listed with no box and left as it is, and profile directories are never created, so an agent without one is not listed (the companion reports `missingProfile` if asked for it anyway). Kimi and Aider keep the manual cards under **Agents → Setup → Agent hook setup**.

A companion too old to have `setup` is replaced by this install, so the question [Update the host companion to match this app?](how-to/configure-companion.md#keep-the-companion-current) waits while the card may still install it and is not shown for the same host in the same connection. **Preferences → Sign-in on hosts** offers the same actions for the open session's host (**Set up this host**, **Enable**, **Repair**). Repair after an update and removal are described in [Repair and remove from the app](#repair-and-remove-from-the-app).

### Managed Herdr in the card

Tracking: [#3943](https://github.com/mihazs/lazysh/issues/3943). When the card is shown, the app also asks the closed native command `managed_herdr_offer` (session only, reads only). The card then adds one box, **Also install Herdr for lazysh and open it when you connect**, **unchecked** every time. The box appears only when all of these hold; any doubt (no answer, no release, a network failure) shows no box:

- the host is a positively identified Linux or macOS SSH shell, and the verified release lists the managed Herdr file for its system and CPU (see [Managed Herdr install and removal](herdr-managed-install.md));
- the host has no Herdr: none on the `PATH` or in the official installer's directory, and no managed one already installed;
- the saved host has no default multiplexer, so nothing you chose is replaced.

Not now and Never ignore the box, and a host that already said Always is never given a Herdr on its own. **Always** with the box ticked installs the managed Herdr after the companion and the shim, with the same verified install as the **Managed Herdr on this host** section (which still installs and removes it by hand), then saves the host's default multiplexer as Herdr, backend **Managed Herdr**, session `main`. It opens the next time you connect; the system Herdr, its servers and its sessions are never touched. An unconfirmed install is shown as an error. If the saved multiplexer changes during installation, the card preserves that choice and reports that Herdr was installed. The box is only offered while the card is, so a host with the companion and the shim already set up shows no card and no box.

## Set up the host with one command (`setup`)

Tracking: [#3938](https://github.com/mihazs/lazysh/issues/3938), part of the built-in host setup ([epic #3945](https://github.com/mihazs/lazysh/issues/3945), design: [ADR 0004](architecture/adr-0004-sso-localhost-tunnel-and-guest-browser.md#amendment-built-in-host-setup)). The app drives this command after the per-host consent; you can also run it yourself or from a script. Linux and macOS hosts; a host without the browser shim support reports the item as `unsupported`. Nothing needs root and nothing leaves your home directory.

```sh
lazysh-agent setup --check [--json]                    # report every item and the record; changes nothing
lazysh-agent setup --apply [--shim] [--hooks AGENT... [--skills]] # apply the selected items and record them
lazysh-agent setup --repair [--json]                   # re-apply only what the record names and went stale
lazysh-agent uninstall [--purge] [--json]              # remove exactly what the record names; --purge then deletes the companion
```

- `--apply` with no item flag applies the browser shim. `--hooks claude codex` applies lifecycle hooks for those detected agents (the same inspected plan and installer as [`hooks install`](agent-hooks.md), bound to the running companion's path, which is the managed copy when the app runs it). Each item is applied on its own and reports its own state; one that cannot be applied never blocks another.
- `--skills` also installs the [product skills](product-skills.md) into the Claude Code and Codex profiles that get hooks (the app passes it, because its card lists them). `--repair` updates them and `uninstall` removes them, with the lock file and a `skills` folder that only setup created. A skill or `skills` folder that lazysh does not own, or that you edited, stays as it is. A companion without `--skills` gets the same request without it.
- The **record** is `setup.json` in the companion state directory (`LAZYSH_STATE_DIR`, owner-only). It holds which items you opted into (`shim`, `hooks` as agent names; the skills are listed beside it in `setup-skills.json`) and the companion version that last repaired. `--check` never creates it. `--repair` does nothing on a host with an empty record, so a host that never opted in is never touched.
- **Repair** re-links a dangling or stale shim wrapper and rewrites a stale startup block (your own `BROWSER` stays preserved in `LAZYSH_ORIGINAL_BROWSER`), and re-binds a recorded hook whose companion path moved. It also runs once, automatically, on the first `snapshot` after the companion updates to a new version; a failure there is not retried until `setup --repair` or the next version.
- **Uninstall** removes the recorded items: each startup file returns to its previous bytes, a file `setup` created and left empty is deleted, the wrapper links and their empty directories go, and recorded hooks are removed with the same plan check. An item that fails stays recorded, so running it again finishes the job. A shim installed by hand with `browser-shim install` is not in the record and is left alone. The shim is inert with no device attached. `--purge` then deletes the files lazysh itself put in the managed directory (`<user data>/lazysh/companion`: the companion, its kept previous copy, update leftovers and the lock) and the directory when nothing else is in it; it runs only after a removal that ended complete, it never follows a link, and a file you put there stays. The JSON report then carries `purged` (true or false); the app reads it to tell a deleted companion from a kept one.

`--json` prints one object: `schemaVersion` (1), `version` (the companion), `action`, `complete`, `recorded` (`shim`, `hooks`) and `items.shim` and `items.hooks[]`, each with a `state` and, where there is more to say, a `reason` or `detail` (the `browser-shim` report, a hook's `installPlan` or outcome). Item states: shim `installed`, `partial`, `absent`, `failed` (with the fixed `reason`, such as `BrowserNoHome` or `BrowserOutsideHome`) or `unsupported`; hook `absent`, `configured`, `installed`, `conflict`, `unsupported`, `missingProfile` (agent not detected or its profile directory is missing) or `failed`. A startup file that is read-only, over 1 MiB, outside the home or has an unterminated block is left unchanged and shown in the shim `detail`. Without `--check`, the command exits non-zero when `complete` is false, after printing the report.

Limits: shells that are already open, `ssh host command`, cron and a cleaned `PATH` do not read the startup block; agents that are already running keep the hooks they started with. Windows hosts get nothing.

### Repair and remove from the app

Tracking: [#3942](https://github.com/mihazs/lazysh/issues/3942). Settings, General, Sign-in on hosts, shows an "On this host" group for the connected host once it has something lazysh set up (the record names the shim or a hook). Nothing shows for a host that was never set up, whose companion has no `setup` yet, or that does not answer.

- **Repair after an update.** Whenever a host's companion is updated (installed from the app, or updated by the host itself), the app runs `setup --repair` on that host once, so the shim wrappers, the startup block and the hook bindings work again without a click. It is a no-op on a host with an empty record, and a failure stays visible as "needs repair" with a Repair button that runs the same command. The companion also repairs itself on its first `snapshot` of a new version, so a host the app is not connected to is repaired too.
- **Remove lazysh from this host.** The button asks first. Remove runs `uninstall`: startup files return byte for byte, the wrapper links go, and only the hook entries lazysh owns are removed. The consent record on the host is deleted with it, so a later update repairs nothing. "Also delete the companion from this host" is unticked and sends `--purge` only when ticked; the app then no longer has a companion on that host until you install one again.
- The answers are states, never a command to type: an incomplete removal says which part failed and keeps the offer, so running it again finishes it.

## Acceptance of the built-in host setup over owned SSH

Tracking: [#3944](https://github.com/mihazs/lazysh/issues/3944). The case `ssh::tests::openssh_host_setup_installs_the_shim_and_hooks_once_and_uninstall_restores_the_host` (`apps/client/src-tauri/src/ssh/tests/host_setup_fixture.rs`) runs the whole flow against a private OpenSSH server with its own `HOME`, a fixture Claude profile and startup files with awkward bytes (no trailing newline, blank lines). It runs in the `checks` workflow with the current-source release companion (`LAZYSH_TEST_AGENT_BIN`) and is ignored by a plain `cargo test`. It proves, through the app's own commands and real SSH exec channels:

- **Install and consent.** The app installs the companion on a host that has none, `companion_setup` checks (nothing is written), then applies the shim and the Claude hooks in one run and records both.
- **Wrappers resolve.** A new interactive login shell resolves `xdg-open` to a wrapper that leads to the managed companion. A plain `ssh host command` does not, which is the documented limit.
- **A link reaches the app.** `xdg-open https://...` run in that shell arrives as an `open` event of `browser-watch`.
- **The product skills come with the hooks** and leave with them.
- **A hook event arrives.** The command `setup` wrote into the profile reports a session that appears on the board, bound to the managed companion's path.
- **Re-running changes nothing.** A second consent and a repair leave every startup file and the profile byte for byte as they were.
- **Removal gives the host back.** `uninstall` returns every shell startup file byte for byte and deletes the ones `setup` created. The Claude profile returns byte for byte too: the hook installer removes the event lists and the `hooks` object it added.

Limits: Linux only (the same owned sshd and hook fixture as the agent board), no real device and no Windows host; the app-side card and the remove button are not driven here, because the case calls the same closed commands they use.

## Open host browser requests on your device (browser shim)

Tracking: [#1512](https://github.com/mihazs/lazysh/issues/1512), part of the sign-in tunnel work in [#1504](https://github.com/mihazs/lazysh/issues/1504) (design: ADR 0004, `docs/architecture/adr-0004-sso-localhost-tunnel-and-guest-browser.md`). This is the host half. A program on the host that wants a browser (`aws sso login`, `gcloud auth login`, `az login`, `codex login`, `claude`, Python's `webbrowser`, a script calling `xdg-open`) asks a launcher; the shim makes that launcher hand the link to the app so it can open it on your phone or desktop. The app reads these requests while a session is open and asks you before it opens anything ([#1514](https://github.com/mihazs/lazysh/issues/1514); Settings, General, Sign-in on hosts): see [Open pages the host asks for](how-to/sign-in-on-a-host-from-your-device.md#open-pages-the-host-asks-for). Without a lazysh session attached, an installed shim behaves as described under "With no device attached".

Linux and macOS hosts. It is off until you install it, installs only under your home directory and never needs root.

```sh
lazysh-agent browser-shim install     # create the wrappers and the shell startup blocks
lazysh-agent browser-shim status      # what is installed, and whether a device is attached
lazysh-agent browser-shim uninstall   # remove exactly what install wrote
```

Add `--json` for the report the app reads (`schemaVersion`, `action`, `complete`, `shims`, `startup`, and for `status` `installed` and `watcher.attached`). A partial result exits non-zero and says which file failed and why.

### What install writes

- **Wrappers**: symbolic links to the companion binary in `lazysh/companion/shims/` below the user data directory (`~/.local/share` on Linux): `lazysh-open`, `xdg-open`, `sensible-browser`, `x-www-browser` and, on macOS only, `open`. The binary behaves as the launcher whose name it was started under. A wrapper is a link, so removing or replacing the companion binary never breaks a host: a dangling link is skipped by the shell and the next opener on `PATH` runs. An existing file with a wrapper's name is never replaced (reported as `conflict`).
- **One marked block** (between `# >>> lazysh browser shim >>>` and `# <<< lazysh browser shim <<<`) in `~/.profile` (created if missing), and in `~/.bashrc`, `~/.bash_profile`, `~/.zshrc` (or `$ZDOTDIR/.zshrc`) and fish's `conf.d/lazysh-browser.fish` when they exist. For interactive shells only, the block puts the wrapper directory first on `PATH`, remembers your own `BROWSER` in `LAZYSH_ORIGINAL_BROWSER` and sets `BROWSER=lazysh-open`. `BROWSER` alone is not enough (`npm` ignores it) and `PATH` alone is not enough (Python's `webbrowser`, `claude` and `codex` consult `BROWSER`), so both are set.
- Install is idempotent. A startup file that is a link (a dotfiles repository) is edited through the link only when the target is inside your home; otherwise it is skipped (`outsideHome`). Read-only files, files over 1 MiB and files with an unterminated block are left alone and reported. Files are replaced atomically with their mode kept.
- Uninstall removes the blocks byte for byte (each file returns to its previous bytes), deletes a file that only install created and that is empty afterwards, removes the wrapper links, and removes the directories it created when they are empty. Anything it did not write stays.

Behaviour change to expect with the shim installed: a tool that falls back to a device code when the host has no browser launcher now finds one and starts its browser flow. `az login` is the measured example; it then listens on a localhost port for the redirect. Pair it with the tunnel work in #1504 or uninstall the shim.

A page request can also open in the app's Host browser instead of on the device: see [Open in host browser](host-browser.md#first-page-load-failures-and-open-in-host-browser).

### What a launcher does

The wrapper takes the last `http` or `https` argument (launchers receive more, such as `--new-window URL`; macOS `open` only counts a lone URL, because it also opens files and applications). The URL must be at most 4096 bytes of printable ASCII, with no credentials, spaces, control characters or backslashes, the same rule as the app's own link opener. Anything else (a file, `mailto:`, an app scheme, an invalid URL) goes to the real opener unchanged.

| Situation | Result |
| --- | --- |
| A device is attached and takes the link | Exit status 0, nothing printed. The answer comes within 100 ms or the launcher stops waiting. On a host too loaded for that, `LAZYSH_BROWSER_ANSWER_MS` in the launcher's environment raises the wait (to at most 5000; a smaller value is ignored). |
| A device is attached and refuses the link (rate limit, queue full) | Exit status 1 and `lazysh: the device did not take the link (REASON)` on stderr. The host's own desktop is not used instead. |
| No device attached, or it did not answer | The next real opener runs with the original arguments: the real tool of the same name, then your own `BROWSER` (entries separated by `:`, `%s` is the URL), then `xdg-open`, `sensible-browser`, `x-www-browser`, `wslview` (macOS: `open`). It runs with the wrapper directory removed from `PATH` and your own `BROWSER` restored, so an opener that calls `$BROWSER` or `xdg-open` itself cannot come back into the shim. |
| Nothing can open the URL | `lazysh: open this on your device: URL` on stderr and exit status 0, so the terminal's link detection offers a tap target. With no URL, exit status 3 (the status `xdg-open` uses for a missing tool). |

### The `browser-watch` channel

`lazysh-agent browser-watch --protocol 1` is what the app starts after it connects (only when its per-host policy for host browser requests is not Never and the companion advertises it; exit status 2 from an older companion means update it). Like the other channel commands it runs until its stdin closes and prints one JSON object per line:

| Frame | Fields |
| --- | --- |
| `hello` | `protocol`, `version`, `pid` |
| `open` | `id`, `url`, `launcher` (which wrapper ran), `pid` (the launcher's), `chain` (process names from the launcher's parent upward, never arguments), `listeners` (unprivileged loopback or wildcard TCP ports opened by those processes: `port`, `address`, `process`; Linux only, empty on macOS), `at` |
| `heartbeat` | `at`, every 15 seconds |
| `end` | `reason`: `stdin-closed`, `terminated` (SIGTERM, SIGINT or SIGHUP), `replaced` (another watcher attached later: one device at a time, the last to attach wins) or `failed` |

Limits: 6 opens per minute, an identical URL is delivered once per 10 seconds, a queue of 8, entries older than 2 minutes are dropped, requests are read up to 8 KiB, and 128 launcher connections are served at a time. The URL is never logged; it appears only on this channel and, in the last row above, on your own terminal.

The launcher reaches the watcher over a Unix socket in `$XDG_RUNTIME_DIR/lazysh/` when that variable is set, else `/run/user/UID/lazysh/` (the session directory the system makes, so a tmux pane that lost the variable still finds the watcher), else `/tmp/lazysh-UID/`: a directory owned by you with mode 0700, never a link; the socket is mode 0600 and both sides refuse a peer whose uid is not yours. Nothing is written to disk and no network port is opened on the host.

### Multiplexers and Mosh

The request does not travel through the terminal. tmux 3.8 (with the default `allow-passthrough off`), Zellij 0.46.0 and Herdr 0.9.5 drop unknown OSC and DCS sequences and `mosh-server` 1.4.0 keeps only OSC 0, 1, 2 and 52 (measured and read from source in the design research), so an escape sequence would be lost exactly where lazysh is used. The launcher talks to the watcher, a separate exec channel of the same SSH connection, and the wrapper is chosen at run time from `PATH`, so a tmux, Zellij or Herdr pane (which keeps its server's environment, not your SSH session's) works as long as its shell read the startup block.

### Limits

- No Windows hosts, and no `gio` or `wslview` wrapper (`gio` has many unrelated subcommands). A program that runs with a cleaned `PATH` or `BROWSER`, or a shell that skips the startup files (a non-interactive `ssh host command`), reaches the real opener.
- `gcloud auth login` launches a browser only when it sees `DISPLAY`, `WAYLAND_DISPLAY` or `MIR_SOCKET`; the shim does not fake one.
- The last device to attach receives every request; there is no per-device routing.
- A connection that drops without closing leaves the watcher running until the SSH server notices (`ServerAliveInterval`); links asked for in that time are accepted and expire after 2 minutes without reaching a device.
- A request nobody answers within the deadline is also given to the real opener, so on a host with a desktop a very slow device can mean the link opens in both places.

## Live Herdr discovery

The Agents view also reads live agent metadata directly from Herdr through the
connected SSH session. This does not need companion lifecycle hooks and can show
Codex panes even when the companion report list is empty or unavailable. A single
running Herdr server is selected automatically. If several are running, choose a
server; only the selected server is queried, not every server in the list.

Herdr statuses retain their meaning, including Idle and Unknown, and always take
precedence. Herdr 0.9.3 reports an idle Codex prompt as Unknown: it has no screen
rule for that state, and its Codex integration reports only the session ID. Herdr
0.9.4 and later report the same prompt as Idle, and 0.9.5 no longer installs Codex
turn hooks, so this replacement applies less often there. When
Herdr reports Unknown for a pane, its Herdr-reported Codex, Claude Code or OpenCode
session ID is unique among the live panes, and exactly one companion report from
this connection has that agent and session ID, the pane shows that report's
lifecycle state instead: Working, Needs attention (a permission request or
attention notification) or Done. Workspace and tab summaries stay Herdr's own.
Without that exact match the pane stays Unknown. Live states do not establish
approval, input or transcript authority. Live agents are grouped by status with a count on each group heading. The
heading is a button that expands or collapses its group; Done starts collapsed so
finished agents do not crowd out ongoing work, and every other group, including
Unknown, starts expanded. Your choice for a group is kept while the list refreshes
and while you move between sessions. Searching reveals every matching group and
pauses the group buttons until the search is cleared.
Search the live Herdr section by agent, project or pane. Discovery stops
while the Agents view is hidden. Failed reads remove the previous live results;
check the terminal when a status cannot be read.

A pane with a supported Codex, Claude Code or OpenCode ID reference offers collapsed
**Reported session** details. These show an exact matching companion report from
this SSH connection, its project and recorded time. References may be stale and
shared by several panes in the selected server; they do not establish ownership.
Failed or unavailable companion reads are distinct from a missing matching report.
Path references and unsupported/private metadata are discarded. These details never
select a transcript, change hook attribution or enable Chat/input actions.

### Spaces and live pane navigation

Open Spaces for the workspace/tab/pane hierarchy or live Agents for grouped agent
panes. Both views share one reader for the selected Herdr server. Opening a target
reuses the active matching terminal or explicitly attaches that exact server.
Herdr workspace and tab focus use the stock CLI. Exact shell and agent pane focus
requires the companion's `herdr-focus-pane` command, which sends only `pane.focus`
to the selected running server's Unix socket, or on a Windows host to the named pipe
Herdr (0.8.2 or newer) listens on, `\\.\pipe\<session socket path>`. The companion
refuses a session whose reported path is not a drive path or a `\\.\pipe\` name, or
that has an empty, `.` or `..` component, so the request can only reach a Herdr pipe.
Herdr grants that pipe to the user who runs the server only. Install/update the companion
from Agents when the app offers setup. No Herdr replacement or configuration change is
required for view navigation.

Focus is shared: other connections to that server may move too. The app labels
this behavior and does not infer this client's selection from global snapshot
focus fields. Navigation retires prior guarded Chat confirmation; sending input
still requires a fresh, separately validated confirmation. Pane navigation is
bounded and never falls back to terminal input or another pane after a failure.

The companion's `herdr-pane-input` command is the separate transport for typing into
one named pane of a stock Herdr, pinned to one server process
([details](multiplexers.md#pane-input-on-a-stock-herdr-pinned-to-one-server-process)).
The app calls it only through its explicit pane input command, and navigation never does.

### Recorded Codex Conversation

Choose Codex → Latest branch to reconstruct recorded display history, or run
`lazysh-agent transcript --agent codex --path /owned/rollout.jsonl --view conversation`.
This does not establish a running agent, provider acceptance or an actionable request.
Records remains the default and retains its independent model-record view.
Conversation refresh replaces the previous projection; Follow is explicitly enabled,
pauses while hidden, and never starts Codex or submits a draft automatically.

The reducer is qualified against official Codex tag `rust-v0.166.0`, commit
[`6ff1e1ca`](https://github.com/openai/codex/tree/6ff1e1ca3b30fc8b914720681fcf5fe62e95f856).
Its [persisted event policy](https://github.com/openai/codex/blob/6ff1e1ca3b30fc8b914720681fcf5fe62e95f856/codex-rs/rollout/src/policy.rs)
and [UI history projection](https://github.com/openai/codex/blob/6ff1e1ca3b30fc8b914720681fcf5fe62e95f856/codex-rs/app-server-protocol/src/protocol/thread_history.rs)
distinguish legacy display events from paginated canonical completed items. The
reader applies recorded turn rollback, preserves interrupted turns, upserts item
IDs within their turn, and retains visible history across model-context compaction.
It never renders replacement model history, raw reasoning or encrypted reasoning.
Visible text, public reasoning summaries, plans, command and function results,
and dynamic/MCP tool text use existing message and tool cards. Unsupported item
families (including hook prompts and interactive question/approval controls) are
omitted; recorded tool metadata never authorizes an action. Codex inline image
previews of the user's own attachments are available in Records and, with
`--inline-images`, in Conversation. The Agent view asks for them for the conversation it
follows (on for Claude Code, a switch in its options for Codex) and shows each admitted
image as a control in the user's bubble that opens the same bounded canvas viewer. The
`transcript-watch` stream carries them with `--inline-images` (which needs `--path`: a
provider session id, used for Herdr conversations, has no named file to read previews from,
so a Herdr conversation shows the placeholder and no switch).

Paginated forks/reverts may reference immutable earlier rollout prefixes. The
[official lineage contract](https://github.com/openai/codex/blob/6ff1e1ca3b30fc8b914720681fcf5fe62e95f856/codex-rs/thread-store/src/local/rollout_lineage.rs)
uses a physical rollout ID and exclusive ordinal/byte cutoffs; that ID can differ
from the stable thread ID after revert. Lazysh follows only exact UUID-named plain
JSONL files in the selected owned `sessions` / `archived_sessions` tree, using a
normalized absolute selection for reference-bearing files. It checks
source and directory identity again before publication and rejects missing,
ambiguous, cyclic, replaced or rewritten prefixes. Standalone exports must be
self-contained. Aggregate capture is capped at 16 MiB, 10,000 records/directory
entries per lookup, 16 rollout sources and three date-directory levels. The latest
100 messages and existing page-size limit apply; truncation is explicit.

Unknown history modes and compressed-only dependencies are unsupported and fail
closed. A declared subagent history boundary excludes inherited model context from
that child's conversation. A `/side` chat (`attached_thread`, Codex 0.174.0) shows
only its own turns, from `forked_from_ordinal_exclusive` on, without reading its
parent; an attached thread that records no such boundary fails closed. `/review`
runs on its own thread but records into the parent rollout (Codex 0.180.0): between
the `EnteredReviewMode` and `ExitedReviewMode` items those records are shown, except
the review prompt, and a foreign thread's record outside them still fails closed. An incomplete trailing
JSONL record waits for its newline; append-only growth does not silently splice a
new source into the captured page. These are offline reader checks, not proof of
an actual Codex/provider lifecycle or native Android/desktop acceptance.

### Antigravity conversations over SSH

Install Antigravity CLI on the SSH host and [sign in there](https://antigravity.google/docs/ide/extensions/acp#before-you-begin). Use the opt-in [Antigravity lifecycle hooks](agent-hooks.md#antigravity-cli) so lazysh can identify the reported session and its project. In that session's Agent view, select **Start Antigravity conversation**. This opens a separate conversation in the reported project on the same host. Antigravity keeps its credentials on that host.

After the conversation opens, enter a message and select **Send**. lazysh sends a message over 32 KB to the companion in parts, and Antigravity receives it as one. Antigravity cuts a user message near 192,000 bytes without saying so (measured with `agy` 1.6.4 without an account), so **Send** is off above 191,000 bytes and the message stays in the box. A host with an older companion keeps the message in the box and asks you to update the companion. After sending such a message, **Reload conversation history** and **Restore previous Antigravity conversation** are not offered for that conversation. Use **Cancel turn** to stop a running turn. When Antigravity requests permission, review the request and choose an available **Allow once** or **Reject once** option. When Antigravity asks a structured question (`ask_question`), a form appears: pick the offered answers or type your own, review them, then send, decline or cancel. An unanswered form is cancelled after 60 seconds and Antigravity treats the question as skipped. A companion or CLI without question forms asks in chat instead. [Antigravity question forms](reference/antigravity-acp-questions.md) records the observed contract. If startup fails, check that `agy` is on the companion's host PATH and that Antigravity is signed in, then select **Try again**.

### Antigravity ACP capability probe

Run `lazysh-agent antigravity-acp-probe` on the host to check whether its `agy acp` command accepts ACP protocol version 1. The command returns a JSON summary of the advertised session load, resume, list and close capabilities and image and embedded-context prompt capabilities. It sends only an initialization request, accepts at most 64 KiB of output within five seconds, then terminates the provider process. It suppresses provider output on failure.

For an open Antigravity conversation, **Reconnect conversation** keeps the in-memory transcript. **Reload conversation history** requests provider replay for the same bound session if the provider advertises load support. The app replaces the transcript only after a complete replay within the companion's frame and size limits. Replay displays text from user and agent messages. If the replay is not available, the current conversation stays open and Agent view says the history could not be reloaded. Reload requires a live lazysh handle for that conversation. After leaving an idle conversation, **Restore previous Antigravity conversation** can reopen it from the same connected host and project for up to five minutes. The app closes the old process and retains a single-use receipt in memory. Locking or restarting lazysh clears the receipt.

The probe starts the `agy` executable on the host's PATH, so Antigravity can read its own configuration and credentials. It creates no session and does not test whether authentication, prompting or permission handling works. Those capabilities remain tracked in [#3207](https://github.com/mihazs/lazysh/issues/3207).

CI drives the companion's ACP stream against Antigravity CLI 1.6.4 on Linux (and on macOS in the desktop job, which pull requests do not run), without an account and against a loopback stand-in for the model gateway. The CLI and its ACP server are real; the model is not. The run refuses and allows a command, cancels a turn with a permission open, holds two conversations at once, reconnects, reloads history, and restores a conversation after its client disappeared with a request open. A turn signed in with a Google account has not been observed, and neither has a Windows host. One upstream behaviour to expect: after a reconnect or reload, the next turn tells the model that its subagents and background tasks were stopped by a server restart.
