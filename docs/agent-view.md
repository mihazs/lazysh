# Agent view

Status: specification. Tracked by the Agent view epic
[#1119](https://github.com/mihazs/lazysh/issues/1119) and its slice issues #1120–#1125
on the [GitHub Project](https://github.com/users/mihazs/projects/2). It extends the native
Chat umbrella ([#5](https://github.com/mihazs/lazysh/issues/5)); nothing here is
released until the slice that implements it ships.

The Agent view is a second way to look at a terminal session that runs a coding
agent (Claude Code, Codex, OpenCode, Grok Build and others). Instead of the agent's
text UI, it shows the same conversation as native components: messages, thinking,
tool calls, diffs, plans, questions, approvals, sub-agents, state, usage and a
composer. It improves reading and answering on a phone and a desktop. It does not
replace the terminal.

The first part of slice 1 ([#1120](https://github.com/mihazs/lazysh/issues/1120))
ships the **Terminal | Agent | Both** switch, hook-report binding for Claude Code and
Codex on native tmux, the turn timeline, the header strip and the fallbacks; see
[Agent view in the companion guide](companion.md#agent-view). The later sections
describe the remaining slices.

The [history surface inventory](reference/agent-surface-inventory.md) records
which reported agents and explicit readers have fixture evidence, and which
vendor surfaces still need investigation.

## Co-existence contract

This is the governing rule. Every slice must keep it and prove it in tests.

1. **One session, two views.** The agent keeps running in its real PTY or
   multiplexer pane, unchanged. The Agent view is another view of that same live
   session. Switching views never starts a second agent, a headless re-run, an SDK/ACP
   subprocess or a replacement process.
2. **The user chooses.** Each session has a **Terminal | Agent** switch. Terminal is
   the default. That switch is independent navigation, never a recovery requirement
   from Agent view. Native controls retain their unconfirmed state and draft; an
   unsupported recorded item has a native read-only explanation without a Terminal
   handoff. The remaining interactive surfaces are tracked as native parity work.
3. **Instant, lossless and reversible.** Switching never reconnects, never detaches
   the PTY, never clears or trims terminal scrollback and never drops, replays or
   duplicates input. `TerminalPane` stays mounted while the Agent view is shown, and
   the Agent view stays mounted (with scroll, draft and follow state) while the
   terminal is shown.
4. **Remembered per session.** The chosen view is stored per device under the
   session's stable key (saved host plus multiplexer target) and restored when the
   session is reopened or reconnects. It is a per-device convenience, not synced.
   A session with no choice of its own opens in the view set in **Preferences >
   Appearance and fonts > Open sessions in** (Terminal by default, or Agent). That
   setting syncs with the other preferences. Choosing Terminal, Agent or Both for a
   session is stored and wins over it, so a session put back on Terminal stays there
   when the default is Agent. Disconnected sessions always show the terminal. A local terminal with companion support
   or the Linux native Codex launch gets the same switch, **Both** layout and
   remembered choice. Its reports are the
   companion's on this device, and a report of a local tmux terminal counts only when it
   names the live server this terminal is attached to: two tmux servers can share a
   label and a pane id, so the report's recorded server instance (Linux) must equal the
   one the terminal's control connection reports. A report without a matching instance
   is not shown, so on a platform that records none the Agent view of a local tmux
   terminal stays empty.
5. **Phone and desktop.** Both platforms get the switch. On wide desktop layouts
   (at least 1100 px of session width) a third choice, **Both**, shows the terminal
   and the Agent view side by side over the same session.
6. **One writer, two inputs.** Input from either view reaches the same PTY through
   one ordered path. Keys typed in the terminal and actions taken in the Agent view
   are reflected in the other view: what the Agent view sends is visible in the
   terminal, and turns started from the terminal appear in the Agent view. The text
   in the agent's own input box is mirrored into the composer draft (see
   [Input box mirroring](#input-box-mirroring)).

## Starting a read-only Codex Plan conversation

On Linux, open a local terminal with the companion, then choose
**Native Codex in Plan mode** from the Agent view options.
Review the working folder, then start the conversation. This option explicitly opens
a separate conversation with Codex 0.175.0 using a read-only sandbox. The existing
session switch continues to show the conversation in its own terminal pane.

Codex questions appear in the conversation. Pick an answer, or enter text when
Codex allows it. If there are several questions, review each one before submitting
all the answers. The message draft remains available after the question closes.
**Stop** interrupts the running reply, including one waiting on a question; the
conversation stays open for the next message.
Use **Load earlier messages** to expand the transcript.

## Input box mirroring

Text typed in the agent's own input box (Claude Code, Codex, OpenCode, Gemini CLI, Grok Build) is taken into the Agent
view composer, so a message started in the terminal can be continued from the Agent
view. This is the "input-box draft" the terminal screen is allowed to supply.

**When it reads.** While the Agent view is shown, the pane screen is read when the view
appears (the switch from the terminal; a Herdr or Zellij screen is read from the host
again first) and again about 150 ms after output. It uses the same screen source as the
dialog card: the xterm buffer on tmux, `herdr_agent_screen` on Herdr and
`zellij_agent_screen` on Zellij.

**Rules.**

- Mirroring is silent: no status line. When a read or write fails, the draft in the composer is
  left as typed and nothing is shown; **Send** still checks the box before anything is submitted.
- A screen reading never deletes or replaces what is being typed. It fills an empty composer.
  A draft unchanged since the last sync also takes other box text, but not while the composer
  is focused, not an empty box, and not a part of the draft (a partial reading) unless the
  Agent view just appeared.
- **Clipped Claude drafts** (tmux only). When the Agent view appears with an empty composer and
  the first box it reads has outgrown its rows, the host reads the whole draft: guarded caret
  moves only (`Up`/`Down` over every row, `Ctrl+E`/`Ctrl+A` to find where each line starts and
  again to prove it, `Left`/`Right` over each wrap), then the caret goes back to where it was.
  Nothing is typed, cleared or submitted. It runs once per appearance, so the caret never moves
  later under someone typing in the terminal, and a composer that already holds a draft is not
  touched. Anything that cannot be proved (changed rows, non-ASCII text, blank lines, double
  spaces at a wrap, a word broken across rows, more than 4 KiB, or a walk over 25 s on a slow
  link) is left as it is: no text is guessed and no key is repeated. **Send** verifies the draft
  again the same way; editing it in the composer does not write into the clipped box.
- The caret lands where the terminal cursor is in the box (Claude Code, Codex and OpenCode
  park the cursor on their caret; measured on 2.1.326, 0.174.0 and 2.3.2, on OpenCode's
  start screen box and its session box) when the screen is the live
  terminal buffer, which is tmux; on Herdr and Zellij, whose screen is read from the host
  without a cursor, and when the cursor is not on a row of the box, it lands at the end of
  the text taken. The text is ordinary editable text, and a draft with attachment tokens
  is not replaced.
- A mirrored draft entered in the terminal is cleared from the composer once the box is empty and the
  conversation shows that exact text as its newest prompt. A draft changed after the composer last
  held it is kept.
- An IME composition pauses the mirror, and a dialog or a send in flight reads nothing. A failed
  write that the composition keeps from being tried again does not hold **Send** off; the write is
  tried again when the composition ends ([#1840](https://github.com/mihazs/lazysh/issues/1840)).
- While Codex shows one of its sub-agents (the box says `Viewing sub-agent`, or the status row
  ends in the sub-agent's `/root/…` path), the box is that thread's: nothing is read from it or
  written to it, **Send** and **Stop** are held, and the composer says why. Codex 0.180.0 takes no
  input for a MultiAgentV2 sub-agent. A MultiAgentV1 sub-agent (only `gpt-5.6-luna` and hidden
  models on 0.180.0) does take input, and its view looks like the main one once its box is empty,
  so it is not detected ([#4583](https://github.com/mihazs/lazysh/issues/4583)).
- A send from the composer remembers the sent text, so the box that still shows it for
  a moment is not taken back.

**Fail closed.** The box is read only as the one whole box between two rules (or, for Codex without rules, see below) with the
agent's prompt mark (Claude Code's top rule may carry `History 2/2` while an earlier prompt is
recalled with Up, and its status row under the box may carry `ctrl+g to edit in <editor>`), and the draft is left alone when a dialog is open, the box shows
its placeholder or a faint suggestion (read as empty, see [Prompt suggestions](#prompt-suggestions)), a paste or an image appears as a token such as
`[Pasted text #1 +20 lines]`, a wrapped box has wide characters, or the screen is
unknown. A wrapped row is joined with one space when the next word would not have fitted
on it, and a row that would have fitted is a typed new line. Trailing spaces are not on
the screen, so a caret past the last character is placed on it.

**A wrapped Codex status line.** Codex 0.180.0 wraps the status line under the box onto rows indented by two
spaces when it does not fit the pane, a thread title included, and a warning count (`⚠ 1 warning · f2 to view`)
shares the hint row or takes the place of the shortcuts. The empty editor that a staged send and a fresh pane's
first prompt need is recognised with up to four such rows, and a wrapped status line only when the hint row ends it.

**Codex without rules.** Codex 0.174.0 draws the box between two rules only on a terminal that has
color. With `NO_COLOR` set, or a `TERM` without 256 colors (`xterm`, no `COLORTERM`), it draws no rules:
the `› ` row (and the rows that follow it, indented by two spaces), one blank row, the model row
(`GPT-6.2-Sol medium · ~/work`, which also names the task and wraps when long) and the footer row
(`← for agents · ? for shortcuts`, or only the warnings while text is typed). There is no Codex
setting for it: `/config` has no option for the rules, and a Vim mode, the terminal
(`xterm-256color`, `screen`, `tmux-256color`) and a pane of 100x30 or 100x40 do not change them (checked
on 0.174.0 in tmux). That layout is read as the `› ` rows above the last model row that follows a
blank row, with at most three rows under the blank row; a dialog, a row that is not part of a box
or a screen without a model row is unknown. A wrapped row needs the pane width, which tmux gives the
terminal buffer; on Herdr and Zellij, whose screens carry no size, a rule-less box of one row is
read and a box of several rows is not. Recorded screens:
`apps/client/src/test/agentDialogs/codex-input-ruleless-*.txt`.

| Backend | TUI to Agent view | Agent view to TUI |
| --- | --- | --- |
| tmux | Yes | Yes, after the text settles for 600 ms (Claude Code, Codex, OpenCode, Grok Build) |
| Herdr | Yes | Yes, after the text settles for 600 ms (Claude Code, Codex), through Herdr's own commands for the pane the conversation is linked to, on a host whose Unix shell is known |
| Zellij | Yes | Yes, after the text settles for 600 ms (Claude Code, Codex), through Zellij's own commands for the pane the agent's report names |

**Agent view to TUI.** Text typed in the composer is written into the agent's input
box without Enter once it has settled for about 600 ms while the Agent view is shown (the
terminal pane beside it in the Both layout, or the terminal after a switch). The write is
guarded steps through the same receipt as Send, so a pane that moved gets nothing:

1. The box is read again. A box that cannot be lifted, that shows a recalled history entry
   (`History 2/2`), or that holds text typed in the terminal since the last sync, is left as
   it is, and text typed in the terminal while a write runs is never deleted. Nothing is written
   into a Claude Code box that has outgrown its rows (`─── ↑ 2 more ───`); see
   **Clipped Claude drafts** below.
2. **Append fast path.** When the composer text is the box text plus more, and the box caret
   is at the end (or unknown), only the added text goes in as one guarded bracketed paste
   (`insert`), then the box is read back. A box that does not show the whole text after about
   1.2 s is cleared and pasted whole as below, unless it shows something that is not a part
   of the text (typed in the terminal): then nothing more is written.
3. Any other change (text deleted or edited) empties the box with `clear_input`: Ctrl+E (the caret to the end of its line, so the text after it is not left), then Ctrl+U once
   for each line's text and once for each break (checked on Claude Code 2.1.326 and Codex 0.174.0). The box is read back after each round and **a round that leaves text is
   repeated** for what is left, up to 4 rounds, and the screen must show it empty before anything is pasted. Text that two rounds do not move, or that comes back whole after a round, is
   the agent's own suggestion drawn back into the emptied box (Claude Code draws its suggested next prompt again after every Ctrl+U; only the tmux terminal reads it as faint, so the
   native engine, Herdr and Zellij read it as text, [#4371](https://github.com/mihazs/lazysh/issues/4371)): it is typed over by the paste of step 4, which is read back, and an emptied draft
   leaves it in the box and is not given it back as a draft. A box that still holds other text after 4 rounds, or whose paste does not read back, is not written to further. The record of the last sync follows what each round left in the box, so a stuck write does not turn the next one into "other text".
4. The text goes in as one guarded bracketed paste (`insert`), so a new line stays a new
   line and nothing is submitted, with the caret at its end. tmux older than 3.5 cannot prove that the pane takes bracketed paste: there a single printable line is still written, and a draft with a line
   break or a tab is not; its `clear_input` asks for the same proof, so the box is not emptied for it.

OpenCode 2.6.7 shows one paste of more than 150 characters or of three or more lines as `[Pasted ~N lines]`, and Codex 0.180.0 one of more than 1000 characters as `[Pasted Content N chars]`. Such a paste is not made: the text mirrored before is taken back out of the box, the draft stays in the composer and **Send** sends it as an unmirrored one. Codex wraps a row that would fill its last column, so a draft is read back from a wrapped box with that margin.

A write that the host failed is tried again twice, 1.5 s apart; one that was refused (other text in the box, a box that did not empty) is not repeated until the draft changes. Writes run one at a time: text typed while one runs is written
after it, as one write of the latest draft. The clear rounds of #4371 were run against a real Claude Code 2.1.326 in tmux (a suggestion drawn back after Ctrl+U, a wrapped one-line box, a two-line box, a box while a turn runs): Ctrl+E then Ctrl+U
empties them, and the suggestion is typed over by a paste. The Codex, OpenCode, Zellij and stock Herdr runs are under [Checked against real agents](#input-box-mirroring) below. The guarded keys are covered by `cargo test` and the flow by Vitest and
Playwright with a recorded pane. Claude Code shows a paste of more than 3 lines or 800 characters as a `[Pasted text #1 +N lines]` token, which the reader does not read (fails closed): such a draft is written but not read back (follow-up).

Claude Code 2.1.326 collapses a paste above 800 characters or 3 lines into a token that the plain screen cannot read. For a long full-visible draft (#4372), the mirror splits the value into at most 650 characters and three lines per literal paste, with each split inside text (not before a newline or after a trailing space), then waits for the exact current prefix and a visible end caret before the next chunk. It uses the measured soft-wrap margin of Claude's ruled box. A draft that cannot be verified within the current visible editor (Claude clips at 20 rows), an ambiguous hard-wrapped word, or a changed prefix keeps the native draft without guessed input. At 100 columns the owned ten-line fixture reads exactly; at 140 columns the 2,000-character prose draft reads exactly. At 100 columns that prose would clip, so no partial write is started; complete clipped-editor readback is separately tracked in #4529. The Send action is held while the mirror is in progress.

Herdr and Zellij take the same three steps, each as a separate host call that first checks
the pane again, so a pane that is gone, exited, or no longer running the agent (Zellij), or
no longer showing the conversation's agent session (Herdr), gets nothing:

| Step | Zellij | Herdr |
| --- | --- | --- |
| `clear_input` | `action write --pane-id terminal_N 21 …` (Ctrl+U, once per line, once per break, once more) | `agent send-keys <pane> ctrl+u …` |
| `insert` | `action paste` (bracketed paste, no Enter), in the same host call that re-reads the pane list and checks the pane | `pane send-text` of the text between the bracketed-paste markers, which the host's `printf` writes |

The Herdr write works with or without the managed guard: the guard has no key to empty a
box, so a guarded Herdr terminal uses the same pane-checked commands as a stock one, and
needs the pane the conversation is linked to. It is not written to a host that is not
positively known to run a Unix shell, because the paste markers come from `printf`. A
draft longer than 4096 bytes stays in the composer on Herdr and Zellij (the tmux mirror takes up to 64 KiB; sending is separate).
The Agent composer itself no longer cuts off pasted or typed text at a fixed length,
including drafts with attachment tokens. A transport limit keeps the draft in the
composer and explains the current byte limit. Drafts stay across a reload when local
storage has space; when a write fails, recent edits remain in the current app page
with a storage warning until persistence succeeds.

When an unsent draft cannot move onto a conversation because that conversation already has one, both are kept, and the Agent
composer of that conversation shows the one it is not editing, also after the app was closed. **Open** swaps the two; **Discard**,
confirmed by a second press, deletes it. Neither is sent without **Send**. Held drafts expire after 30 days like any other.

In a tmux pane that runs one reported agent, the Terminal composer shares this draft: it opens with the conversation's saved text and attachments, edits there are saved under the same key, and the Agent composer shows them when the view is shown again. A Terminal send that the pane accepted clears the saved draft once (and only while it still holds the text sent); a failed send keeps it. The owner is the verified pane of the terminal, so after a pane change the old draft is neither shown nor sent, and the Terminal composer cannot send until the pane has been read again. A Herdr pane shares the draft of the one Claude Code or Codex conversation Herdr reports for it, the same conversation the Agent view links. A pane switch made inside Herdr or Zellij (0.46.0 or later) is read at once while the host companion streams its events, and otherwise on the next periodic read. A Zellij pane shares the draft of the one agent report that names it, only while this terminal is the one client attached to the session (with more, Zellij does not say which pane is this terminal's). An RMUX pane shares it as a tmux pane does, and so does a terminal New agent launched without a multiplexer, through the report that names it. Outside Herdr, a report whose session ended, or whose process is gone (`processGone`), shares nothing, so a shell in a reused pane does not get the earlier conversation's draft. A Terminal send of a shared draft reads the pane again first: a pane that moved on sends nothing, keeps the draft and is read again. The preview of an attached image follows the draft between the two composers until the app is closed; it is never stored. A terminal without a linked agent, and a stock Herdr host whose pane cannot be verified, keep a Terminal draft of their own.

For a streamed prompt, the saved draft also carries bounded unresolved transfer
metadata before the final host commit (the staged SHA-256, exact source/runtime,
newest known transcript frontier and matching queue count, when the queue is fully
digested and below its clipping limit). There is no second
stored copy of the prompt. If this cannot be persisted, the staged input is cancelled
before commit. A lost acknowledgement remains uncertain across reconnect or reload;
Send and draft mirroring stay held until a new exact digest is observed in the
verified latest conversation window. Claude Code does not record every byte, so a streamed Claude prompt
is staged as it records it: accents composed, each tab as four spaces and no trailing whitespace. Zero-width
characters, which it also removes, are not covered and leave the draft held. A new display binding also needs the same
known stable server identity to settle; otherwise the held draft is retained.
Verified settlement clears only unchanged text, retaining later edits. The same
draft retention and storage policy applies, and no transfer is automatically replayed.

Nothing is written for a draft with attachments, while an IME composition or a dialog is
open, or while a prompt is queued. The write starts after the settle delay. Leaving the Agent view
does not drop it: a draft still settling is written at once, and a write already running is finished,
with the pane's guarded input held only until then ([#2536](https://github.com/mihazs/lazysh/issues/2536)).

**OpenCode.** Its box is the last run of `┃` rows above the `╹▀▀▀` row: a blank row, the
text rows, a blank row and the agent and model row (`Build · Big Pickle OpenCode`). The
rows of the slash list above it also end in `┃` and are not text, the placeholder
(`Ask anything…`, start screen only) is read as empty, a `[Pasted ~3 lines]` token is not
read, and a screen whose last row is not the agent and model row (a permission prompt) is
not read. OpenCode is also written over guarded tmux using the same clear and bracketed paste, after reading its box. Other multiplexer writes remain disabled. Captured from OpenCode 2.3.2 on
the start screen and in a session; other versions, and a permission prompt drawn over the
box, were not captured.

Gemini CLI's box is read, and on tmux, Zellij and Herdr it is only ever emptied, never written: a paste into it can fold into a
`[Pasted Text: N lines]` token or open the slash or `@` list, after which the box cannot be read back. **Send**
on a draft taken from the box (the prompt a rewind returns, edited or not) empties the box while it still holds
that text, then sends the draft; text typed in the terminal since holds the Send. Ctrl+U stops at the start of a
line there, so each line takes Ctrl+U and Backspace, and Ctrl+K twice takes what is under the caret (checked on
0.72.0, one line and several, with the caret at the end and in the middle). Zellij and Herdr send the same keys
(checked on 0.74.1 with a three-line box, caret at the end, on Zellij 0.46.1 and Herdr 0.9.5). It is
read in the normal, auto-accept and YOLO modes, between its `▄` and `▀` rows with the
`workspace` footer directly below (a narrow pane drops some of its columns). The slash and `@` lists, shell mode, a
`[Pasted Text: N lines]` token, a wrapped row filled to the last column and a hidden footer are not
read. The box shows ten rows of a longer draft and scrolls, so ten rows are not read either and hold the Send.
Captured from Gemini CLI 0.72.0 in a private tmux with a scratch `HOME` and a stand-in key and
endpoint (#4108); other versions were not captured.

Grok Build is read, and written on tmux ([#2536](https://github.com/mihazs/lazysh/issues/2536)). Its
box is the rounded frame with `❯` and the model on the bottom border. The placeholder and the
suggested next prompt (`Tab/→:accept suggestion`) are read as empty; the suggestion is not offered in
the composer. Shell mode, a `[Pasted: N lines]` token, a box that scrolls, a wrapped row filled to
the last column, a dialog over the frame and a slash command whose caret is not at its end (its
argument hint and completion are drawn like typed text) are not read. Writing it differs from the
steps above:

- The whole draft is cleared and pasted each time; there is no append of the added text.
- A box without `Enter:send` or `Enter:queue` under it (a recalled history entry, or the scrollback
  has the focus, where Ctrl+E and Ctrl+U act on the scrollback) is read and never written over.
- A draft of four or more lines (Grok Build makes it a `[Pasted: 4 lines]` token) or with a tab (drawn
  as spaces) is not pasted, and a paste that draws a box that is not read (a long draft that scrolls,
  `/model ` with its argument hint) is taken back out. The draft stays in the composer for **Send**.
- Zellij, Herdr and RMUX write nothing into it: the keys were checked on tmux only.

Checked with Grok Build 1.0.116 in a private tmux 3.8a, in a sandbox with no network but loopback, a
scratch `HOME`, a stand-in key and a local stand-in model: the app's box reader and mirror write ran
against the live box with the keys the host sends, also during a running turn, and nothing was
submitted. No account took part.

Cline CLI is read only as well: nothing is written into its box, although Ctrl+E and Ctrl+U emptied it for one,
two and three lines. Text typed in the box
(between two rules, above the `Plan`/`Act` row) shows in the composer of a followed Cline
conversation, which cannot send. An overlay above the box, a pasted-text token and a box of five
rows (Cline scrolls it with no mark) are not read. Captured from Cline CLI 3.0.77. Both were run in a private tmux with a scratch `HOME`, a stand-in key and a local stand-in
model on a loopback-only network (#4108); no account took part.

**Checked against real agents.** The runs below were made on 2026-12-08 in a private tmux server
(`tmux -L`, 100x30, `-f /dev/null`) with a scratch `HOME` that held only the agent's sign-in
file and the trust of an empty work folder. The box was read by the app's own `readInputBox`
from `capture-pane` and the terminal cursor, and written with the keys the host sends: Ctrl+U
`2 * lines + 1` times (the first runs of this table did not start with Ctrl+E), and one bracketed paste (`paste-buffer -p -r`). Nothing was submitted
except one short turn (`reply with the single word ok`) to see the box after a turn.

| Agent and version | TUI to Agent view (read) | Agent view to TUI (clear, then paste) |
| --- | --- | --- |
| Claude Code 2.1.326 | Read: the empty box (the bare `❯` mark, at start and after a turn, [#4250](https://github.com/mihazs/lazysh/issues/4250)), `hello wor` with the caret at 9, `hello world`, and the two lines `line one` / `line two`. | Works: 3 Ctrl+U empty a one-line box and 5 a two-line box (read back as empty), and a bracketed paste of one line and of two lines puts the text in the box with nothing sent. |
| Codex 0.174.0 | Not read: this Codex draws the box without the two rules, so the reader returns `unknown` and nothing is mirrored (fails closed, [#4251](https://github.com/mihazs/lazysh/issues/4251)). | The keys work (3 Ctrl+U and a paste left `› final text` in the box), but the app writes only after reading the box, so it would not write here. |
| OpenCode 2.3.2 (`--standalone`) | Read: the empty box, `hello wor`, `hello world`, and two lines. | Works on guarded tmux: a bracketed paste of one or two lines fills the box; 3 or 5 Ctrl+U presses empty it. On 2026-12-09, Ctrl+E before the clear also emptied the one-line box with its caret in the middle; no prompt was submitted ([#4252](https://github.com/mihazs/lazysh/issues/4252)). |

**Mirror, take back and send (2026-12-28).** Codex 0.180.0 and OpenCode 2.6.7 against a
loopback stand-in model (no sign-in, no network), and Claude Code 2.1.354 the same way, in tmux
3.8a, Zellij 0.46.1 and Herdr 0.9.5. The app's own box reader, mirror write and take-back ran
with the keys each host sends, and the stand-in recorded what arrived. A one-line, a wrapped and
a multi-line draft each arrived once (Claude Code: one-line and two-line, on Zellij and Herdr;
OpenCode: tmux only, the one host that writes it), and a box edited in the terminal was left alone
with nothing sent. The runs found that Codex keeps the Enter typed together with a line as a new
line: its prompts now go in as a bracketed paste followed by Enter on tmux and Zellij. Not run:
the packaged app, and rmux.

The Agent view side of both directions runs in Playwright on the phone and desktop projects
(`apps/client/e2e/agent-input-mirror.spec.ts`, over fixtures that behave as Claude Code's
and OpenCode's boxes): the terminal text reaches the composer, composer text reaches the box without Enter and
keeps up with more typing, text typed in the terminal while a write is pending is kept, and nothing is written while an IME composition runs or a dialog
is open (the draft goes in after both end). It also covers a switch to the Terminal view and back (the box and the composer stay in step, nothing more is written, and text typed in the terminal meanwhile is taken in on return) leaving within the settle delay or in the middle of a write, and the Both layout (the composer text reaches the box shown beside it, without Enter). On Linux the native app runs the switch in both directions against an owned SSH server and a real tmux pane whose stand-in agent draws Claude Code's box (`apps/client/native-e2e/agentViewMirror.spec.ts`). Not run: Android, iOS and macOS devices.

**Layout.** Mirroring draws nothing, moves nothing and takes no focus.

## Prompt suggestions

Claude Code (2.1.x) can draw a suggested next prompt, faint, in its empty input box after a turn (the **Prompt suggestions** toggle in `/config`, `promptSuggestionEnabled`, `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION`). Checked in real Claude Code 2.1.326 in tmux: it is only on the screen (no transcript record, no hook), it is drawn with SGR 2 (faint) where typed text has no style, **Tab** or **Right Arrow** turn it into real typed text in the box, **Enter** on a suggestion does nothing, typing a character replaces it, and it is gone while a turn runs. With the setting off nothing is drawn. The `Try "..."` hint on a new session is a different, inert placeholder: Tab does not take it.

The Agent view shows it as the composer's placeholder, in the same words, and a **Use suggestion** chip under it for a touch keyboard that has no Tab:

- **Detected from the screen**, the same read as the input box mirror (`readScreenBox`, `agentInputLift.ts`): the box row after the prompt mark is a suggestion only when every cell of its text is faint (`TerminalAdapter.readFaintRows`). Every backend reports it ([#4121](https://github.com/mihazs/lazysh/issues/4121)): the xterm.js backend from the cells' attributes; the native core as a per-row `ink` string in its row window (`f` faint text, `t` other text, a space a blank, one character per column, only for the rows the viewport shows; `TerminalRuntime::read_ink`, pinned on real Claude Code panes by `packages/terminal-runtime/tests/read_ink.rs`); Herdr and Zellij from the styled screen their CLIs print (`herdr agent read --format ansi`, `zellij action dump-screen --ansi`), of which the host keeps only the faint state of each character (`herdr_agent_screen` and `zellij_agent_screen` answer `{rows, ink}`). Nothing else of a style leaves the backend. A Zellij whose `dump-screen` refuses `--ansi` is read without styles: the rows are the same, nothing is faint, and a suggestion there is read as typed text by the mirror, as it was before.
- **Never typed text.** A suggestion is read as an empty box: it is not mirrored into the draft, it is not a draft, and a draft typed in the Agent view is never replaced by it.
- **Accepted** with Tab or Right Arrow in the empty field, or the chip: the words become the draft, caret at the end, as editable text, and Enter or Send sends them. The terminal's box keeps showing the faint suggestion until the draft is written into it (Agent view to TUI) or sent; nothing is sent to the terminal by accepting.
- **Cleared** when the agent starts a turn (its box is drawn without the suggestion), when a dialog is open or a send is in flight, and as soon as the draft is not empty.
- **Agents.** Claude Code only; Codex and other agents have no suggestion. There is no Agent view setting: Claude Code's own setting decides whether it draws one.

## What exists today

The Agent view is built on these; it is not a parallel implementation.

| Piece | Where | Today |
| --- | --- | --- |
| Recorded conversation reader | `ChatPanel.tsx`, `ChatInteraction.tsx`, `ChatMarkdown`, `transcriptSources.ts` | A **chat** tool view. The user picks agent, transcript and Records/Conversation; follow polls every 2 s and replaces the page. |
| Transcript adapters | `apps/agent/src/transcript.rs`, `transcript/*.rs` | `TranscriptPage` schema 1: typed blocks (text, thinking, tool_use, tool_result, image), cards (plan, proposed plan, question), recorded activity. Conversation views for Claude, Codex, OpenCode, Gemini CLI and Grok; other agents are records-only. |
| Confirmed terminal input | `ChatTerminalInput.tsx`, `src-tauri/tmux_chat.rs`, `herdr_guard.rs`, [Confirmed terminal input](chat-terminal-input.md) | After an explicit bind: `send` (text plus CR, at most 4096 bytes), `send_long` (tmux only, 4097 to 65,536 bytes as one bounded paste plus CR) and `request_stop` (Escape). Larger native prompts use the staged stream on supported tmux and managed Linux Herdr; see below. tmux and guarded Herdr on native builds only. |
| Stage | `lazysh-prompt-draft` event, `TerminalComposer` | Puts a draft, with `[Image #n]`/`[File #n]` tokens, into the terminal composer sheet. |
| Hooks and board | `apps/agent/src/hooks.rs`, `AgentPanel.tsx`, `AgentStatus.tsx`, `HerdrAgentsPanel` | Hook-reported state (needs attention, working, done) and Herdr live status (idle, working, blocked, done). |
| Approvals | `ApprovalPanel.tsx`, `apps/agent/src/approvals.rs`, [Remote decisions](approvals.md) | Hash-bound allow/deny for the Claude Code and Codex `PermissionRequest` hooks and the Copilot CLI `permissionRequest` hook, plus the permission updates Claude suggests (each behind a confirmation showing the exact rule) and deny with a message. |
| Mounting | `App.tsx` `View` union, `keptChat` | Every `TerminalPane` stays mounted; ChatPanel is kept alive behind other views. |

Codex web-search history shows the recorded query as a tool card (up to 2,000
characters). Search results and private model-context records are not included.

## Architecture

```text
 agent TUI in PTY/pane  ──writes──▶ transcript files / DB ─┐
        ▲      │                                          │
        │      └── hooks ─▶ lazysh-agent (host companion) ◀┘ ◀── live protocol
        │                        │ watch stream (cursor + upserts)   (Codex daemon,
        │                        ▼                                    OpenCode service)
   one ordered input path ◀── client: AgentSession model ──▶ Terminal view (xterm)
   (guarded tmux/Herdr,          │                          Agent view (native)
    protocol answer, hook        └── xterm buffer (read-only dialog lift, fail-closed)
    decision)
```

### Session binding

The Agent view needs to know which agent and which conversation run in the pane.
Binding is automatic only on evidence, in this order:

1. A hook report that carries the pane identity (tmux pane, Herdr pane) and the
   agent's session id (`agent_reported_history` already does this for Claude).
2. Herdr `agent_session` reported for the pane (`pane.report_agent_session`).
3. A live protocol that lists the thread for the pane's working directory
   (Codex daemon, OpenCode service).

The companion resolves the session id to a transcript inside the agent's own data
roots and returns an opaque reference. Paths stay on the host. When no evidence
exists, the Agent view shows the existing manual picker. A manual choice is labelled
as not proven to be this pane's agent, as Chat does today.

### Sources and authority

Each item in the model records its source. Higher authority wins when the same turn,
tool call or dialog arrives from two sources.

| Rank | Source | Supplies |
| --- | --- | --- |
| 4 | Live protocol attached to the same running session (Codex app-server daemon via `thread/resume`, OpenCode background service via SSE) | Streaming deltas, items, plan/diff updates, status, pending approvals and questions with ids, model and mode. |
| 3 | Agent transcript (existing adapters) | Durable turns, tool calls and results, plans, questions, usage, sub-agent records. |
| 2 | Hooks (existing `hooks.rs`, approval hook) | Working/waiting/idle edges, pending permission with exact input, session identity. Hints only: a hook never causes input. |
| 1 | Terminal screen (xterm.js buffer of the same pane) | Only what nothing above shows: an open TUI menu or dialog, the input-box draft. Never history. |

Live protocols are used only when they attach to the session the TUI already uses.
Their APIs are experimental, so features are gated on the schema the installed
agent reports, never on its version string.

### Live updates

The companion gains a `transcript watch` command on one long-lived SSH exec channel.
It emits upserts keyed by entry id, each with a monotonic `rev`; a `gen` change
means the window was rebuilt and the client replaces it. A tool result or plan update
that lands on an older turn patches that card in place, without moving the reader's
scroll. The window is bounded (500 entries, as today). When the channel cannot be
opened, the client falls back to the existing 2 s page polling.

The first client slice (Claude Code and Codex, [#1124](https://github.com/mihazs/lazysh/issues/1124)) follows this design with the companion's `transcript-watch` command: see [Live conversation stream](companion.md#live-conversation-stream) for the frames. It patches cards in place, shows the delayed, stale and old-companion states, and leaves model, mode and context usage to [#1224](https://github.com/mihazs/lazysh/issues/1224) and takes from the Codex daemon only the items under way, a running command's output and file-change diffs included ([#1611](https://github.com/mihazs/lazysh/issues/1611), see [Live conversation stream](companion.md#live-conversation-stream)); its aggregated turn diff is not used, and its approvals, questions and interrupt go through the [Codex daemon card](#codex-daemon-card). OpenCode uses the same command on its database session (`--database-session`), watching the write-ahead log where the newest rows sit. Recorded OpenCode response failures appear as a native status in the conversation, including a provider authentication failure when the database names it. A failed tool with opaque details uses the existing native failed-tool card and unavailable-content note. Older companion placeholders are translated to the same native state without a Terminal handoff or an automatic retry.

### Data model

`TranscriptPage` schema 2 adds, without changing schema 1 readers:

- **Entry** `{id, rev, role: user|assistant|summary|note, parts[], partial?, source}`.
- **Part** `text | thinking | image | tool`. A tool part has `name`, a one-line
  `summary`, a status (`running|ok|error|denied`, denied is not error) and an optional
  typed `call` from a closed set: `edit{path, added, removed, hunks, created}`,
  `execute{command, exitCode, background}`, `read{path, range}`,
  `search{query, hits}`, `fetch{url}`, `task{agent, agentId, ongoing}`,
  `plan{items[{text, state: pending|in_progress|done|cancelled}]}`,
  `question{questions[{header, text, multiple, options[]}], answers?}`, `other`.
  Kinds come from a per-agent tool-name table in the companion; unknown tools are
  `other` and still render name, input and result.
- **Session state** beside the thread: `activity` (working, waiting, idle, stopped,
  unknown, with its source), `model`, `effort` (reasoning level, when the agent
  records it), `mode` (permission or plan mode), `usage`
  (tokens and context remaining when recorded), `subagents[]`, `lastPrompt`,
  `queued[]` and `pending[]`. `model` and `effort` are optional labels of at most 64
  characters; an older client ignores a field it does not know.

  Where the companion reads the current model and effort (observed on Claude Code
  2.1.326; a value is absent when the agent records none, never taken from another
  session):

  | Agent | Model | Effort | Freshness |
  | --- | --- | --- | --- |
  | Claude Code | `message.model` of the newest non-synthetic assistant record; after `/model`, the name in its `Set model to` output | `effort` field of the newest assistant record (absent for a model without one); after `/effort` or `/model ... with <level> effort`, the level in the command output | A change made in the TUI shows from its `<local-command-stdout>` record, before the next reply. `Kept model` and `Auto-compact` outputs change nothing. The model picker shortcut (Alt+P) writes no record: its change shows with the next reply (observed 2.1.326), and the status line, which has the model at once, is not the companion's to read. A model-only change keeps the effort of the last reply until the next one |
  | Codex | `model` of the newest `turn_context` or `thread_settings_applied` event, whichever is later in the rollout | `effort` of the `turn_context` (0.174; older versions `collaboration_mode.settings.reasoning_effort`), `reasoning_effort` of the `thread_settings_applied` event | A change from `/model` is recorded as `thread_settings_applied` at once (observed 0.174.0), so it shows before the next turn; versions that do not write it show it from the next `turn_context` |
  | Gemini CLI | newest message's model; on tmux, the one its footer names under `/model` | not reported | The chat file: next message. A `/model` pick on tmux: at once, from the footer (below) |
  | OpenCode | `model.id` (V2) or `modelID` (V1) of the newest assistant message | `model.variant` of that same message (V2; absent when the reply ran with the model's default settings, never an older reply's) | The database: next message. A `/models` pick on tmux, rmux or with no multiplexer: at once, from the row under the box (below) |
  | Antigravity | `modelName` of the newest hook report (a plain identifier, else none), or on tmux the one its footer names; shown as a badge in the state-only view of a tmux, Zellij or Herdr terminal (in Herdr, from the one report that names the focused pane, as for the agents that cannot switch) | From 1.6.4 the id names it (`gemini-3.8-flash-high`); the badge splits it once the host's list is read | Next hook report. A `/model` pick on tmux: at once, from the footer (below) |
  | Grok Build | `current_model_id` of the session's `summary.json`, beside `updates.jsonl` (observed 1.0.116) | `reasoning_effort` of that file (absent for a model without one) | Grok rewrites the file as soon as `/model` or `/effort` changes it; the view reads it with the next conversation page, and before the first message there is no conversation yet |
  | Kimi Code | `modelAlias` of the newest main-agent `profile.bind` or `config.update` journal record (`agents/main/wire.jsonl`, Kimi Code 2.6.3; `config.update` from a `/model` switch observed on 2.11.0), shown as a header pill of the read-only records view; the alias as configured, not the provider's model id | `thinkingEffort` of the newest of those records that has one (`off` shown as recorded) | A later `profile.bind` or `config.update` record |
  | Cline | `modelInfo.id` of the newest recorded message in the conversation; the badge also asks for the model its provider settings name (`providers.json`, the last used provider), as configured | `reasoning.effort` of that provider (`none` when reasoning is off) | Read when the pane's list is asked for; the running session can differ (`-m`, `--thinking`, `/model`) |
  | GitHub Copilot CLI | `data.model` of the newest main-agent `assistant.message`, or `data.newModel` of the newest `session.model_change` (Copilot CLI 1.0.129) | not reported | A `/model` switch writes `session.model_change` at once |
  | Droid, Cursor CLI, Amp | not reported | not reported | Not observable here: Droid 1.41.0 and Amp stop at their sign-in, Cursor CLI needs an account ([picker specification](ux/agent-model-effort-picker.md#per-agent-capability-table)) |
  | Pi | not reported | not reported | Pi 1.12.0 appends `model_change` and `thinking_level_change` to its session file at once (stand-in model, after one reply); the Agent view has no Pi conversation to show them in |
| Kimi CLI, OMP, Hermes, Qwen Code and every other agent | not reported | not reported | n/a |

  The chip shows what the agent reported most recently. After the app itself switches the model the chip shows the host's
  read-back, and the first later report that differs from the one before the switch (a change in the TUI included, also
  back to the value the session had before the app switched) replaces it for good. Cline was not
  observed live for this ([#4137](https://github.com/mihazs/lazysh/issues/4137)): its cells above stay as recorded.

  Kimi Code 2.11.0 (loopback stand-in model): `/model` then `Alt+S` writes `config.update` records to the session's
  `wire.jsonl` at once, before any message, with `modelAlias`, `thinkingEffort` or both; the records view follows them.

  Gemini CLI 0.74.1 (loopback stand-in model, one reply, then `/model`, "Remember model" off): the pick writes nothing
  to the chat file, and the footer names it at once under `/model` (an id, or `Auto`). Where the Agent view reads that
  pane (tmux), the chip and header show what the footer names, `Auto` included, instead of the last reply's model. A
  narrow pane that cuts the footer (44 columns) names none, and what it last named is kept.

  Antigravity (`agy`) 1.6.4 (loopback stand-in model): the footer under the prompt box names the pick at once
  (`auto · Gemini 3.8 Flash · low`), by the list's name or by the suffixed id (`auto · claude-sonnet-5-5-max · max`).
  Where the Agent view reads that pane (tmux) and the host listed the models, the badge shows what the footer names.
  Below about 50 columns the footer drops the model, and while the `/model` picker is open it is not read: the badge
  then shows the hook report again.

  Recorded with the same stand-in, for agents whose model the Agent view does not show (a pick then `/model`, nothing
  else sent):

  - Kimi CLI 1.45.0: `/model` rewrites `default_model` in `config.toml`, one value for the whole user, and the status
    line names it. 1.52.0 cannot be observed: every entry point is a stub that installs Kimi Code.
  - Qwen Code 0.34.0: `/model` rewrites `model.name` in `settings.json`, appends a `slash_command` record
    ("Using model: ...") to the session's chat file, and the footer names it.
  - OMP 19.8.16: a pick for the `default` role appends `model_change` to the session file and writes `modelRoles` in
    `config.yml`.
  - Hermes 0.19.0: `/model` is for the session only and says so on screen; `config.yaml` and the session row in
    `state.db` keep the previous model, so the screen is the only signal before the next message.

  OpenCode 2.6.7 (standalone TUI, free models, one reply, then `/models` and another pick, nothing sent): the pick
  was written only to `state/opencode/model.json` (`recent`, newest first). The session row (`session_v2.model`) and
  its messages kept the previous model. That file holds one list for the whole user and names no session, so it is not
  read. The row under the prompt box names the pick at once (`Build · Beta Model Stand In · high`; provider name
  dimmed, the variant only when one is set; `Beta Model · low` in a narrow pane). Where the app's terminal shows that pane
  (tmux, rmux, no multiplexer), the client takes the model and variant from the row when the name matches a model of the host's list. Seen
  with the background service and a stand-in model: the row also follows a switch made through the service, except one
  to the model the session row already held, which leaves a TUI pick in place. Of two providers' models with one name,
  only the one the session already reports is taken.

  Recorded runs behind the table, each the real CLI, with the redacted recording in
  `apps/agent/tests/fixtures/`. The model was a loopback stand-in except for Claude Code and Codex.

  - Claude Code 2.1.326 and Codex 0.174.0: `model-change/claude-2.1.326.jsonl`, `model-change/codex-0.174.0.jsonl`.
  - Gemini CLI 0.74.1: `model-change/gemini-0.74.1.jsonl`. A `/model` pick wrote nothing to the chat file or
    `settings.json` ("Remember model for future sessions" off); the next reply named the new model. No record
    carries an effort.
  - OpenCode 2.6.7: `model-change/opencode-2.6.7.json`. A run without a variant records `"variant":"default"`,
    which is reported as no effort; `#high` records `high`.
  - Antigravity (`agy`) 1.4.7: `model-change/antigravity-1.4.7-hooks.jsonl`. Every hook payload carries
    `modelName`, none carries an effort, and none names its event or a `cwd`. A `/model` pick ran no hook: the
    next prompt's `PreInvocation` had the new name.
  - Cline 3.0.77: `model-change/cline-3.0.77-providers.json`. A model picked under `/settings` is written to
    `providers.json` at once, and so is the model of a `-m` run; `--thinking high` was not written.
  - Kimi Code 2.6.3: `kimi-code-undo.jsonl` holds its `profile.bind`.
  - GitHub Copilot CLI 1.0.129: `model-change/copilot-1.0.129.jsonl`.
  - Grok Build 1.0.116: `grok-model/summary-switched.json`.
  - The other agents: the companion reads no model or effort for them.

  The `/model` output names the model as the agent displays it (`Opus 5.5`), while a reply
  records its id (`claude-opus-5-5`); the client shows either.
- **Pending interaction** `{id, revision, kind: approval|question|menu, options[],
  source, answerPath}`. `answerPath` is the one way it can be answered (see below).

The client validates every field strictly, as ChatPanel does for schema 1.

## UX

### Phone

- The session header shows a two-segment **Terminal | Agent** switch. The terminal
  toolbar and gestures belong to the terminal view only.
- The Agent view is full screen: a header strip (agent, model, mode, state dot and
  word, elapsed time, and one 44 px **Agent view options** button), the timeline, a dock for the pending
  interaction, a pinned plan chip, and the composer.
- The **Agent view options** menu holds everything else, one 44 px row per entry with an icon beside its label:
  **Search conversation**, **New agent** (when the session can launch), **Terminal**, the companion rows (an
  **Update available: x.y.z** row that opens the companion installation, and a **Companion x.y.z** status row), then the
  entries and notes of the open conversation (earlier sessions, the choice of conversation, **Conversation only**, session
  details and token use). Choosing a row closes the menu; Escape closes it and returns focus to the options button.
- A turn that ended is not a finished session. When the companion's report says the session still runs
  background work (`background` on its snapshot row: sub-agents, workflows, shell commands and monitors), the
  header and the row below the composer read **Working in the background** with what runs ("2 sub-agents, 1
  shell or monitor"), the board row lists the same under its summary, and a Herdr pane status of idle or done
  does not outrank it. A companion that sends no `background` changes nothing.
  Every dynamic workflow is collapsed into **one badge** in the status chip row, next to the shell and monitor counters
  and not beside the sub-agent toggle: **2 workflows** (**1 workflow**), a pulsing dot while one runs, and the elapsed time
  of the workflow that has run longest. Tapping the badge opens the list **under the chip row**, outside its sideways scroll, so
  nothing is clipped; tapping it again, or the last active workflow ending, closes it. A row per workflow shows its name (a
  script-file launch is titled by the file name until the run reports its own), its state, the running phase ("Review 2 of 4"),
  agents finished of known, the time since that workflow's own start (counting up while it runs, frozen at its end once it is done,
  failed or stopped) and a bar with one segment per phase, each filled by the share of that phase's agents that finished.
  Running workflows come first, then the ones not confirmed, then the ended ones newest end first, three of them and **N more**.
  A launch whose run files the companion has not read yet (only its launch is known) shows a moving bar and **Started; details are not
  available yet**, and cannot be opened. The sub-agent toggle (**N running**) counts and lists what is not a workflow.
  The badge is there as long as a workflow runs, also when the Agent view was opened while it already ran: the companion
  reads the work from the whole conversation, not only the part the page shows, including a conversation over 16 MiB that is
  read from its newest part.

  **Explore a workflow.** Tapping a workflow row opens it in place of the
  conversation (no dialog, and the composer is hidden, so the keyboard is closed): header with state, elapsed time,
  bar and totals; an **All / Running / Failed** filter (Failed includes stopped agents); the phases, with only the
  running one open; and each agent's state, tool calls, tokens, duration, last line and **Open conversation**. A phase
  lists its first 20 agents, always including failed and stopped ones, and **Show N more agents** for the rest. It
  updates while the run goes and freezes when it ends. **Back to the conversation** returns to the timeline where it
  was, with the badge's list still open; an agent opened from the explorer returns to the explorer with its place kept. The
  row opens on a tap without taking focus from the terminal input.
  **Read a Codex sub-agent.** A thread appears as a native work row. Only a positively linked
  child rollout opens as its own native recorded conversation; an unlinked row reports that the
  conversation is not available yet. While a child or workflow is open, parent input, question
  and Stop authority is held, and the child is explicitly read-only. Back restores the parent
  draft and work list without sending a TUI thread switch or opening Terminal. Live input bound
  to an active child thread remains tracked in #4583.

  Each agent also shows its model and attempt, and its prompt, result or error; the run shows its script name, arguments, return value
  and error, each bounded by the companion and cut with **Show more**. Stopping a workflow is not here yet.
  The shell and monitor counters count the tasks that still run (a launch that is not confirmed is not counted, and a
  kind with nothing running has no counter). Their list shows running tasks first, then the unconfirmed ones, then the
  ended ones newest first; the ended ones beyond three fold behind **N more**. A monitor ends as done at the notice
  Claude Code writes at its deadline, not at an event it reported ([#3666](https://github.com/mihazs/lazysh/issues/3666)).
  In path-selected and reported-history Claude conversations, workflows in uniquely bound sub-agents' active transcripts,
  including nested agents, also appear there; ambiguous bindings are omitted. Session-ID reads on Linux and macOS also
  include uniquely bound sub-agent workflows and live progress without exposing child paths. Child reads share a
  16 MiB budget and the work list is limited to 100 entries; larger child transcripts may be omitted.
- Each turn is one block: the user prompt, then a folded activity row
  ("Ran 3 commands, edited 2 files, 1m 12s") that expands to tool cards, then the
  answer. A finished turn collapses to its answer. Long prompts collapse.
- Tool cards show input and result; edit cards show `+N −M` per file and expand to a
  diff; execute cards show command, exit code and output. An edit is read from the call's own input: the replaced
  and new text (`Edit`, `MultiEdit`, `Write`, `NotebookEdit`), an `*** Begin Patch` patch, or a unified diff
  (`--- a/x`, `+++ b/x`, `@@` hunks, in `patch`, `patchText`, `diff` or `unified_diff`), each file with its own
  created, edited, deleted or renamed label. Completed Anthropic text-editor `create` and `insert` calls show their
  recorded added text; pending or failed calls remain tool cards. The same cards are drawn for the tools Cursor
  (`StrReplace`, `Write`, `Delete`), Amp (`edit_file`, `create_file`), Droid (`Edit`, `Create`) and Kimi (`WriteFile`,
  `StrReplaceFile`) record, from the texts in their input; a `Delete` shows a deleted card without lines. So are Pi's
  `edit` (`edits` of `oldText` and `newText`) and GitHub Copilot CLI's `create` (`file_text`). These names and inputs are
  read from each tool's documented shape, not yet checked against a recorded session of every agent.
  Codex's own file changes include renames, a Codex shell call recorded as `bash -lc <script>` is shown and read as the
  script, and the Kimi Code records view shows its tool calls with the same cards. Sessions recorded by Claude Code, Codex,
  OpenCode, Gemini CLI, Kimi Code, Kimi CLI, Pi, GitHub Copilot CLI and Grok Build against a scripted model, each editing,
  creating, deleting and renaming a file, are
  checked from the companion's projection to the cards ([recorder](reference/agent-file-edit-records/README.md)). Kimi
  CLI and Pi record nothing that says a written file is new, so their new file is labelled as an edit. Kimi Code's write
  result says nothing either, but its `file_history.tracked` record does: a `Write` of a file that record found missing
  is a created card (`create`).
  In a Grok Build conversation, a write that Grok reports as creating the file is a created card, and a command that
  exited 0 is a shell card (`run_terminal_command`) that lists the files it changed.
  A completed Grok Build edit that records no diff, but whose input has `file_path` with `old_string` and `new_string` (or `content`), is
  drawn the same way and keeps its recorded output; without that input it stays a tool card.
  A file card whose path is absolute (or relative to the agent's absolute working folder, which the view takes from the
  conversation's folder, with `.` and `..` resolved) and not deleted has an
  **Open … in Files** button: it switches to the Files view, lists the file's folder and shows the file. Every card
  whose path resolves also has **Open … in Diff**: it switches to the Diff view, opens the file's repository and
  shows the file's unstaged change (the staged change when only that exists, the file's text when it is untracked).
  A file with no uncommitted change just lists the repository's changes. A relative path is
  not offered either button when the working folder is unknown or not absolute (for example a Windows path), or when the
  path climbs out of the filesystem root.
- The dock above the composer answers a live menu or approval, with large option
  buttons and, for approvals, the full tool input. A question the agent asks is
  answered on its own timeline card; see [Questions](#questions).
- New dock buttons ignore taps for 400 ms after they appear.
- Android back from the Agent view returns to the terminal view of the same session.
  The keyboard, IME composition and attachments follow the existing composer rules.
  A touch keyboard can keep the last word as an open composition with no `compositionend`
  (seen on an Android 13 WebView, #1840): Send and Stop stay enabled and
  first leave the field, which ends the composition, then act once on the committed draft.
  Enter on a hardware keyboard is still ignored while composing.
- The composer is always under a followed conversation (`AgentComposer`). On tmux it
  binds itself to the pane a hook report names: the destination returned by the guarded
  `snapshot` must carry that exact pane ID before the guarded `bind` is sent, so no
  Choose or Confirm step is shown. A mismatch is never confirmed; the composer says the
  agent does not run in this pane and offers native **Reconnect input** without replay or draft mirroring. Under a guarded Herdr terminal the
  same rule applies to the conversation Herdr links to the focused pane: the prepared
  destination must carry that pane and terminal. A conversation picked by hand keeps
  the explicit confirmation (tmux) or has no composer (Herdr). Enter sends on a hardware keyboard, Shift+Enter inserts a
  line, a coarse-pointer keyboard keeps Enter as a line break and sends with the button,
  and Enter is ignored during IME composition. Once a draft is taller than the field's height limit, an **Expand editor** button joins the button row
  (attach, terminal, mode, Stop). It lifts the same composer into a full-viewport layer: the one text field fills it and scrolls
  inside itself, and Send, Stop, attach and the mode switch stay in its button row, above the on-screen keyboard (on WebKit, which
  only shrinks the visual viewport, the layer reserves the covered part). It is the same field, so the draft, caret, scroll,
  per-conversation draft and prompt history are untouched. **Collapse editor**, Escape (a slash or file menu takes the first one) or
  the Android Back returns to the composer with the focus on its field; a send from the editor closes it too. While it is open the
  page behind it is inert. Drafts are kept on this device per
  host and conversation (the agent's own session, not the connection), so a reload, an app restart or
  a reconnect brings the text back and switching to another conversation and back recovers each one.
  The app uses IndexedDB when available and migrates earlier local drafts after the database commits.
  A storage failure appears in the Agent view so you can retry opening the saved draft.
  Drafts have no application-level text size ceiling. They are written shortly after typing and when
  the app goes to the background, and a paste is staged at once so a reload right after it keeps the
  text. Actual device quota or a sudden app termination before an asynchronous write completes can
  still prevent persistence; a write failure keeps the latest in-page text and shows a native warning.
  The final streamed submit waits for the durable receipt transaction and rechecks the draft and
  binding afterwards. Drafts never focus the field or open the keyboard on restore. Text and
  attachments are retained for 30 days and at most the 50 most recent drafts, are not shared between
  devices, and are removed when the message is confirmed or the field is emptied. Expiry or eviction
  of the text does not resolve an uncertain transfer: only its bounded receipt (no prompt text or
  attachment paths) remains until verified settlement or deliberate native recovery. Any newly typed
  text remains held without being cleared by that earlier transfer's settlement. An
  uploaded file keeps its `[Image #n]` token with its host path; a host that cleans `/tmp` may no
  longer have the file. A prompt recalled with Up or Down is not stored until it is edited.
  Send is a 44 px disc outside the message field, to its trailing side, as in WhatsApp; attach, the terminal, the mode switch and,
  while the agent works, Stop stay inside the field, on a row below the text, with Stop at its trailing end, away from Send, so a tap
  meant for Send can never land on Stop and Stop never takes width from the text. A long draft grows the
  field upward to 40% of the screen or 14 rem (30% on a window under 620 px tall); the text scrolls inside its own box while the button row
  stays inside the field under it and Send at its bottom corner, also with the on-screen keyboard open.
- **Stop shows only while a turn runs.** Request stop is rendered on positive evidence that the agent is running a turn it can
  interrupt, and in no other state. The evidence is the one state behind the status row ("Working · 0:13"), the same for every agent:
  Herdr's live status, else a hook report under 10 minutes old, else the transcript's recorded turn state. Only `working` counts. Idle,
  done, waiting for an answer, blocked on a dialog (the dock replaces the message box then, and Send is held), and an unknown state (no
  hook, a stale report, no recorded activity) show no Stop, and neither does work that outlived its turn (background shells or
  sub-agents with the turn over), because Escape does not stop it. Stop appears the moment work starts and stays 600 ms after the last
  working signal, so a state that blinks between two reports does not flicker it. When it goes, a half-made "Tap again" confirmation is
  dropped, and focus moves to the message box if Stop had it. Stop sits in the row below the text, so Send keeps its place and the
  field keeps its width; Stop is 44 px, named **Request stop**, when it shows. It sends Escape (twice for OpenCode). Grok Build ignores Escape, so its Stop sends Ctrl+C, on tmux only
  ([what the host checks first](companion.md#grok-build-in-the-agent-view)). Checked against a real Gemini CLI 0.74.1: Escape cancels a
  running turn and keeps the text in its box ([recorded run](../apps/agent/tests/fixtures/gemini-turns/README.md)).
- The composer helps without adding a way to send anything the guarded input would refuse.
  Typing `/` as the first word opens a palette of the agent's common slash commands
  (`agentSlashCommands.ts`; the agent's own `/help` stays the authority). Choosing one
  inserts its text and does not send it; a command that opens a dialog in the terminal UI
  (for example `/model`) says so, and its dialog is answered in the dialog card above the
  composer when the screen lift can read it exactly, otherwise in the terminal. For Claude Code
  the palette also lists the session's skills (the roster the Info sheet shows) and the custom
  commands and skills found in `<agent folder>/.claude` and `~/.claude` (`commands/*.md`,
  `skills/<name>/`, read once per open conversation when a draft first starts with `/`), marked
  **Skill** or **Custom command**. Names that start with the typed text come first, then names
  that contain it, at most 50, each name once (the agent's own commands win). A folder that cannot
  be read adds nothing. Not read: nested command folders (`ns:name`), Gemini's and Codex's custom
  commands and Claude's `@agent-` subagent mentions, because their exact syntax is not verified
  here. A leading `!`
  or `#` shows a **Shell command** or **Memory note** chip; the text is sent unchanged.
  Earlier prompts come from the conversation's transcript (so prompts typed in the terminal
  and before a reload count) plus the ones sent from this page, each once, newest last, at
  most 50 (`agentComposerHistory.ts`; the page-sent ones are kept for the page's lifetime only,
  because a prompt can hold a secret). With a hardware keyboard Up and Down recall them, only
  from an empty field or while the text is still exactly the recalled prompt, so the caret
  never loses its arrow keys. On touch, where the keyboard has no arrows, the strip above the
  field (shown while the field has focus and there is something to recall) has a **History**
  chip that opens the prompts newest first as a list above the field, and **Older** and
  **Newer** buttons that step through them in place. Picking a prompt only fills the field
  with the caret at the end; it never sends, and the field keeps focus so the keyboard stays
  up. The first **Older** stashes what was typed and stepping **Newer** past the newest
  prompt puts it back. Each sent message has a receipt
  that settles from the conversation itself: **Sending**, then nothing once the transcript
  holds one more identical prompt than before the send (no "Sent" line), **Not in the conversation yet**
  after 8 s, **Not sent** with **Retry** (bind again, send once) when nothing was written,
  and **Delivery is unknown** with no Retry once writing began. The draft remains native; reconnect does not submit or mirror it, and an unchanged uncertain draft cannot be resent. **Request stop** needs a
  second press within 4 s, because Escape interrupts a running turn.
- The status block (model chip, background counters, the workflow badge and the **Working** row)
  sits below the message field, so the field stays next to the timeline.
  The model chip, the background counters and the workflow badge share one row, however many there are: what does not
  fit scrolls sideways (touch momentum, no scrollbar, a soft fade at the clipped edge, nothing passed on
  to the page), so the block does not grow taller. A chip is never squeezed or wrapped, a focused chip is
  scrolled into view, and a horizontal swipe on a row that overflows scrolls it instead of switching
  between the terminal and the Agent view. The lists the counters and the workflow badge open sit below the row, outside the scroll.
- `@` in the composer opens a picker of the files and folders of the folder the agent works
  in (the project the hook report names, listed over the same SFTP read the Files explorer
  uses, at most 150 ms after the last key, one listing per folder per conversation). A
  mention may only name a path below that folder: an absolute path, `..`, `.`, a backslash or
  a control character in it is refused before any listing is requested. Dot files appear only
  when the typed name starts with a dot, and names with whitespace cannot be mentioned. Picking
  a file inserts `@path ` and picking a folder goes one level deeper; nothing is sent by it.
  A conversation without a known folder, or a listing that fails, offers no picker and the
  text is still sent as typed.
- The paperclip opens a context menu anchored to the button, not a panel above the field: a popover with an arrow,
  above the button (below it when there is no room), kept inside the visible screen and scrolling inside itself when
  short of height. It is drawn over the page, so the composer never changes height and nothing moves. Its 44 px rows
  carry an icon: **Choose file**, **Photo or camera**, **Paste clipboard image** and **Upload options** (the crop,
  draw and destination panel, which opens above the field only when asked for). The arrow keys, Home and End move
  through the rows; Escape closes the menu and gives the focus back to the button, as does a choice; Tab leaves it; a
  press outside, or a wheel or touch drag elsewhere, closes it. The button is named **Add attachment** and reports
  `aria-haspopup="menu"` and `aria-expanded`.
- Files join a message as the terminal composer does. The paperclip, a paste of a file or
  image from the clipboard, or a drop on the composer uploads it through the existing
  attachment path (a private copy under the host's `/tmp`, at most 10 MiB) and inserts a
  numbered `[Image #n]` or `[File #n]` token at the caret, with one chip per file to remove
  it. A token is never split: an edit that touches part of it removes the whole token and
  the file, and numbering restarts with each draft. On send each token becomes the
  shell-quoted host path the upload returned, so the agent reads the file by its path (typed
  text, not an attachment drop: the agent decides whether to open it). The expanded text is
  what is sent; Send is disabled while an upload runs. Pasting
  text is unchanged. On desktop builds the webview must deliver HTML drops: where the shell
  swallows file drops, use the paperclip.
- A **Terminal** button beside the paperclip runs one command in a new terminal tab (see
  [Run a command in a new terminal tab](#run-a-command-in-a-new-terminal-tab)). Its panel takes
  the upload options panel's slot, so opening one closes the other, and opening it closes the paperclip menu, and it never reads or writes the draft.
- A message may be longer than a screen. A prompt up to 65,536 bytes on tmux uses the
  existing bounded send. To send a larger Claude Code or Codex draft, the Agent view
  must prove the agent's empty normal editor: it stages UTF-8 chunks under the original
  receipt, then rechecks the editor at logical End and pastes once with one Enter.
  Cancel prompt transfer is available until the final paste. The draft stays in the
  composer until the current conversation or queue confirms the exact staged digest.
  The normal Build editor of a recorded OpenCode session on tmux also supports
  streaming single-line and multiline drafts without outer whitespace. OpenCode 2.3.2
  adds a separator after its opaque paste marker. The host proves the exact marker
  and caret, removes the one separator, proves the resulting caret again, and sends
  one Enter. The selected database session supplies the exact prompt digest before
  display clipping. The start screen does not yet have a verified large-paste path. OpenCode
  removes both leading and trailing whitespace from its large paste token, so
  such drafts remain intact and the native composer explains how to trim them.
  Gemini CLI 0.74.1 and Grok Build 1.0.116 on tmux stream the same way into their
  one-row empty editor. Gemini CLI shows a paste token, so the host presses Enter only
  after that exact token is on screen; it trims outer whitespace. Grok Build records a
  tab as four spaces. Drafts that either agent would rewrite stay in the composer.
  Gemini CLI replaces an `@` path that exists with the file's content, so such a
  prompt has no matching digest and the draft is kept. A very large prompt is recorded
  in full by both; Grok Build may hand its model an excerpt and a file to read.
  Both were checked on 2026-12-28 with the real CLIs, a scratch `HOME`, no network and a
  local stand-in model, up to about 1.1 MB. Ordinary Send to Gemini CLI pastes the text
  and presses Enter separately, because Gemini reads a fast Enter as a newline.
  If Codex reports a length refusal, the native status names its limit and notes that
  longer text can go to the agent as an attached file. A separately
  confirmed **Discard current agent input** removes whatever occupies the verified
  Codex editor (an equal character count does not establish its hidden contents).
  The composer keeps the draft and attachments. Only a fresh, positively verified
  empty editor clears its matching accepted transfer receipt; no automatic Send follows.
  An unverified or already
  partially mirrored editor keeps the draft natively; no blind resend occurs. For a visible normal Claude Code editor whose exact text cannot be verified, explicitly confirm discarding the current editor. The native draft and attachments remain; each clear step proves progress and Send is restored only after a verified empty editor. A separate Send is always required.
  Streaming requires an observable bracketed-paste mode (verified on tmux 3.8;
  tmux 3.4 cannot report it). If the pane cannot prove that mode, the native draft
  stays intact and no staging or editor input occurs; the one exception is a fresh
  pane's first printable single line of at most 128 bytes on tmux 3.4, which is typed,
  read back exactly and submitted once. Managed Linux Herdr has a separate,
  positive running-server capability for Claude Code and Codex: prompts over 4,096 bytes
  use the same staged digest and native receipt under its exact runtime and foreground process.
  Its final proof requires a known positively empty editor (Claude's empty navigation hint or
  faint ghost, Codex's faint placeholder), not a bare caret with potentially hidden whitespace.
  The PTY actor queues one bracketed paste plus Enter. Older managed/stock Herdr, Zellij and
  other unsupported runtimes retain their existing delivery limits.

  **Stock Herdr 0.9.5 qualification ([#4603](https://github.com/mihazs/lazysh/issues/4603)).** The
  stock server's request framing was measured on the installed binary (SHA-256
  `14d9e8bc8b4a9e0118d77c32266f76d461f09b40342eb23752960bd89f59929d`) with an isolated private
  `HOME`, config, runtime directory and session, the caller proved by Linux `SO_PEERCRED` PID and
  UID, and only `agent.prompt` requests for a nonexistent agent (so no pane was written). Requests
  of 71,798 and 921,718 bytes reached the agent lookup and answered `agent_not_found`; a
  1,049,206-byte request was closed before any lookup. That matches the pinned source
  (`packages/herdr-upstream/src/api/server.rs`, `MAX_INITIAL_REQUEST_BYTES` of 1 MiB): the bound is the
  vendor wire frame, not an application cap. `AgentPromptParams` carries one `text` string, and the
  stock server has no staged transaction method and no expected-terminal-revision check, so a
  larger prompt cannot be split without independent writes to a foreground process that may have
  been replaced. Herdr's own `agent prompt` and `pane send-text` take the whole text as one argv
  argument, which the host's argument limit bounds far below 1 MiB. So a stock Herdr pane keeps
  the 4,096-byte send limit: a longer draft stays in the native composer with its recovery, and
  nothing is written.

  PTY receipt and identity are checked against owned servers in CI
  (`apps/agent/tests/herdr_pane_input_stock.rs`): a `pane.send_input` line of exactly 1,048,576
  bytes before its newline reaches the pane's PTY once, byte for byte, and a line one byte longer is
  closed with nothing written. When the foreground program ends and another takes over, the pane keeps
  its `pane_id` and `terminal_id`, and the next request is accepted and reaches the new program. A
  one-request adapter below the bound is therefore not offered: it could not refuse a changed
  destination. Longer stock prompts need an upstream staged write with an expected-revision check,
  which neither 0.9.5 nor the 2026-12-05 preview has; managed Herdr already streams them.

### HTML in messages

Agent output and pasted text are Markdown that may carry HTML (`ChatRich.tsx`, `chatHtml.ts`).

**Why HTML showed as text.** The reader used `react-markdown` alone. It parses an HTML tag
in Markdown into a raw node and, with no HTML plugin, draws that node as escaped text, so
`<table>` or `<details>` appeared as typed (an unlisted `<script>` was never run, which
is why this was safe but unhelpful). Rendering it takes `rehype-raw` to parse the markup
and `rehype-sanitize` to keep only what is safe.

**What renders.** The pipeline is `literalTags` → `rehype-raw` → `rehype-sanitize` (own
allow-list, not the GitHub default) → depth and count caps:

- Elements: headings, `p`, `br`, `hr`, `div`, `span`, lists and definition lists,
  `blockquote`, `pre`, `code`, emphasis (`em`, `strong`, `b`, `i`, `u`, `s`, `del`, `ins`,
  `mark`, `small`, `sub`, `sup`, `kbd`, `samp`, `abbr`, `cite`, `q`), `details` and
  `summary`, `figure`, tables, `a` and `img`.
- Attributes: `href` and `title` on a link, `src`, `alt` and `title` on an image,
  `colspan` and `rowspan`, `start`, `open`, and a `language-*` class on `code`. No `id`,
  `class`, `style`, `srcset`, `target`, event handler or `data-*`, so a message cannot
  restyle, overlay or script the app.
- Never: `script`, `style`, `iframe`, `object`, `embed`, `form` and its controls, `meta`,
  `link`, `base`, `svg`, `math`. A tag outside the list is shown as typed (`Vec<String>`,
  `<file>`, a harness tag), not dropped.
- Code fences and inline code are never interpreted. Text past 512,000 characters is
  Markdown without HTML. Elements nest 32 deep and number 4,000 per message at most; what
  exceeds that is kept as text.
- Links: http(s) only, no credentials, no control characters. A tap asks first and then
  opens the system browser (a new tab on the web) with `noopener`. Other links are text. Links in the terminal differ: see [Links printed in the terminal](shortcuts.md#links-printed-in-the-terminal).
- Images: an embedded PNG, JPEG, GIF or WebP up to 256 KiB shows. A remote image is never
  requested (the request would tell its host when the message was read, and the app's
  content security policy does not allow it): a placeholder with the alt text and an
  **Open image in browser** button, which asks like a link. Everything else is a placeholder.
- A table sits in a focusable scroll region, so a wide table scrolls inside the message.
- A message that contains rendered HTML has **Show source** and **Show rendered**.
- Harness records (`<system-reminder>`, `<task-notification>`, command echoes) are
  classified by `chatInjected.ts` before a message reaches this pipeline, so they keep
  their event rows and are not treated as the person's HTML.

Markdown follows GitHub's flavour (`remark-gfm`), so pipe tables, strikethrough and task
lists render; a fenced block is a code block with its language, **Copy code** and syntax
colours (see [Agent view design](reference/agent-view-design.md)). Files and repository
previews keep the inert renderer (`ChatMarkdown`) because they show untrusted file contents.

### Desktop

- Same switch plus **Both** on wide layouts, with the terminal on one side and the
  Agent view on the other, splitting the session area. Focus decides which view
  receives keystrokes; both stay live.
- Keyboard: a shortcut toggles the view, digits 1–9 pick dock options, Enter
  confirms, Esc closes the dock card without answering.

### State and fallbacks

| Situation | Agent view shows |
| --- | --- |
| No agent detected in the pane (tmux, Zellij or a plain shell) | "No agent conversation for this terminal", **New agent** uses reviewed native launch under tmux, Zellij or in a new child session (see [New agent](#new-agent)); the last-reported list when other panes have agents. |
| Herdr: the focused pane runs an agent with one reported conversation | That conversation, opened by itself and re-linked when focus or the agent changes. |
| A newly started Claude Code pane on a Linux tmux host reports `SessionStart` before the transcript exists | Agent view opens the empty conversation and keeps the draft editable. Send becomes available when the companion verifies the same Claude process in the foreground with an empty editor. The first recorded turn appears in the same view. |
| A tmux pane that tmux started as `claude` or `codex` itself, or a pane on a Linux or macOS tmux host where one was typed at a shell prompt, with no hook report and no transcript yet | The empty card and a native editor. Send is available while the pane still shows that agent's exact empty prompt: the prompt goes in as one staged paste and one commit, once, to the process the view saw (its `freshPid`); a replaced process (also an agent restarted in the same shell), an agent run through a wrapper script, and an editor that holds text refuse and write nothing. A first-run dialog keeps its own dialog-only card and holds Send. When the agent reports, the same field, focus, caret and draft carry over to the conversation; another process of the pane gets an empty editor and never the earlier draft. A report that arrives while the app is closed moves the draft the same way when the app next shows that process's conversation. The sent prompt is held until the conversation shows it, across a reload too. The host records the spent prompt on the pane (`@lazysh_first_prompt`, the process id) inside the paste itself, so no later binding, display or device sends a second first prompt to that process; it says so and keeps the draft. On tmux 3.4, which cannot prove bracketed paste, only a printable single line of at most 128 bytes is typed, read back exactly and submitted (see [Chat terminal input](chat-terminal-input.md)); any longer or multiline draft stays native. A hook-reported Claude startup, where it exists, is used instead. |
| A managed Herdr pane (the app's own running guard) whose Claude Code or Codex has not reported yet | The empty card and a native editor of that exact pane and terminal Herdr reported. Send needs the running guard to advertise prompt streaming (`prompt_stream_capability`) and to prove the foreground process of that runtime: the prompt goes in as chunked staging and one commit into the exact empty editor, once, and the guard binding is released at the commit, so nothing more is staged through it. A guard that cannot stream, a replaced runtime, an editor that holds text and a dialog refuse and write nothing; without streaming the editor says so and keeps the whole draft (no Terminal button is offered). The committed prompt's receipt is stored on this device under the runtime before the commit and survives a reload, a reconnect and a competing display. When the first report of exactly that pane and terminal arrives, the same field, focus, caret and draft move to its conversation. A committed receipt moves too (its source becomes that conversation) only if that conversation's binding proves the process the prompt was committed to, so a replaced process takes neither the receipt nor its block, and never over a draft the conversation already has; only that conversation's own new exact prompt settles it. Both also move when the report arrived while the app was closed and the app next shows that conversation. The running guard records each process it admitted a prompt to and, when it advertises `first_prompt_capability`, refuses a later fresh binding of that process (reload, another display or device) before anything is staged; the editor says so and keeps the draft. The record lasts as long as the Herdr server process. A background read that finds the guard busy with a staged send keeps the proof and the editor. |
| A tmux or Zellij pane whose agent has reported its session but has written no message yet (just started) | The normal chat: header with the state, the empty card ("No messages yet"), and the composer at the bottom. The first message appears in place when the agent writes its transcript. The list of last-reported sessions is not shown instead of the chat for a pane with a known agent; it stays under **Last-reported agent sessions** in the options. With the keyboard up the card shrinks to its title. The companion answers a read of a reported transcript that does not exist yet with an empty conversation; a companion that predates this shows the read error until the first message. |
| Herdr: the focused pane runs Claude Code or Codex that has not reported a session yet | The same empty card with "Waiting for {agent} to start its live session", no list of agents and no composer (Herdr's guarded input needs the reported session as proof). The next 3 s read opens the linked conversation; **Choose another agent** in the options lists the live agents. |
| Herdr: the focused pane runs Gemini CLI, and the companion's hook report names that pane (`herdr:SESSION:PANE`) | That conversation, with the composer and Stop. Herdr has no Gemini CLI integration, and on Node 24 or newer lists no agent for its pane at all, so the report is what names it: the newest one for the pane, not ended, its process not gone. See [Gemini CLI on Herdr](#gemini-cli-on-herdr). |
| Herdr: the focused pane runs no agent, others do | The live agents of the server, with the reason; a pick is marked **Not this pane** and dropped when focus moves. |
| Herdr: no agent runs | "No agent is running in this session", **Start an agent** (the workspace launcher), **Start in a new worktree**. Without the workspace launcher, **New agent** uses a reviewed child session where supported; otherwise **Start in a folder** is review-only. |
| Agent detected, a records-only adapter whose records name the reported session (GitHub Copilot CLI, Kimi CLI, Droid, Qwen Code), or Antigravity with [opted-in reported history](agent-hooks.md#antigravity-cli) | The records of that session, read-only in the timeline under a partial label ("Partial: these are the records Kimi CLI wrote for this pane, read-only, so they can lag behind the terminal and leave out what it does not record. Native actions require a verified live conversation."), with the agent's last reported hook state in the header. No composer and no dialog answers (Kimi Code is the one exception, below); the records are read again every 5 seconds, straight away while pages remain. The adapter's discovery has to name the session id the hook reported, exactly once: when it names none, or two files claim it, the row below applies. Antigravity has no discovery: its hook reports the file, and the model badge stays beside the records. Tmux and Zellij panes only: under Herdr the view follows Herdr's own agent list, which has no records-only conversations. Kimi Code's records alone take, on tmux, [its tool approval](#kimi-code-tool-approval) and [its rewind and the draft it puts back](#rewinding-kimi-code-from-the-app). |
| Agent detected, no reader in this view (every records-only adapter not named above, hook-only agents) | The agent's name and last reported hook state, labelled as state only ("This view shows only the last reported state of Pi. Its native conversation is not available yet."), with no composer and no transcript read. An agent the view can read whose history is not reported says to turn on reported history in the companion instead. Records of an adapter not named above stay in the Chat tool view. |
| A freshly started agent (tmux; no hook report and no transcript yet) shows a first-run dialog: Claude Code's text style page, the API key and Bypass Permissions approvals, Codex's sign-in pages and folder trust | The dialog card fills the view in place of "No agent conversation for this terminal", with the options as large full-width buttons that answer through a dialog-only binding (only `pick` and `dismiss`, only while the pane still runs the agent and shows the dialog) with native reconnect when a binding is lost, scrolling inside the card, so none sits under a keyboard. A recognized secret field (other than the masked one below, under **A secret has a masked field**) or unknown list remains a native read-only card: the former does not collect a credential, the latter shows its current bounded rows. The text returns when no dialog is open. Herdr and Zellij show no card here yet. See **First-run dialogs** below. |
| A TUI dialog is open that no source can lift | A native read-only dialog shows the bounded recognized screen context, an explicit unrecognized status and reconnect when available. It never asks the user to switch views. |
| A previously bound direct tmux conversation's reports are temporarily unavailable | The existing editor stays available with its draft and focus while Agent view rechecks the conversation. Send is disabled during the recheck. A confirmed change of pane or conversation retires the editor and preserves its draft under the original conversation. |
| Session cannot accept confirmed input (a Zellij other than 0.45.1, 0.46.1 or 0.46.2, a plain shell on a host other than Linux, a plain Mosh or ET shell, web build; local sessions follow the same rules, see [Local workspace](local-workspace.md)) | The composer keeps the native draft and disables Send with an explicit unsupported status until input can be proven. |
| rmux without a live verified 0.11 remote display | Native input is unavailable; no stage or terminal-directed recovery is offered by Agent view. |
| rmux 0.11.0 (wire 9) SSH/Mosh display with a live control binding, one exact labelled Claude/Codex report and matching pane program | Ordinary confirmed native prompts use the same display/pane receipt actor, including bounded 64 KiB paste; multiline requires active bracketed paste. The Codex asynchronous follow-up card (below) is answered through the same receipt. Stop, every other dialog, draft mirror, rewind and first-run controls remain unqualified on rmux. A waiting request holds Send rather than offering a terminal handoff. rmux 0.10 and local rmux attachments do not gain confirmed input. |
| Zellij 0.45.1, 0.46.1 or 0.46.2, the agent's pane named by its own hook report | One report of the attached session binds by itself; with several, the list asks which, and the pick takes input to its own pane. See [Zellij input](#zellij-input). |
| A session longer than the page the view holds | Scrolling reads it: an invisible sentinel at each end of the loaded messages starts the next page when it comes within about a screen and a half (an `IntersectionObserver` with a `150%` margin), so a page lands before its edge is reached. At most one page is read at a time; a small spinner shows at the end being read, **Start of the session** marks the first message and **End of the session so far** the newest one after reading down to it. A failed page stops that end with the error and **Retry** instead of trying again, and nothing is read while text in the list is selected. The loaded window stays at 400 messages: reading on at one end releases the other, and the page above the first loaded message is exact by message id, so the line being read stays put (to the pixel) when a page arrives above or below it, also while live updates land. **Jump to start** and **Jump to latest** stay beside each other while the reader is away from the newest message. **Load earlier messages** and **Load later messages** are only the fallback: visible where the web view has no `IntersectionObserver`, and otherwise reachable by screen readers and the keyboard (visible while focused), not drawn. |
| Watch stream unavailable | Polling, with a "delayed" hint. |
| Transcript lags (Claude writes asynchronously) | State comes from hooks or protocol, not from transcript recency. |

### Session names

Two sessions in one folder, or of one vendor, used to look the same. A session the companion has named shows that **name first** on the Agents board, the all-hosts board, the selected report and the Agent view header; its latest summary, folder and agent stay beside it as secondary detail. Search matches the name. A session with no name shows the row as before: summary, folder and agent.

**Where the name comes from.** The companion cuts it from the first prompt of the session, with no model call. It reads the prompt from the hook the agent already runs:

| Agent | Hook field | Name |
| --- | --- | --- |
| Claude Code, Codex, Droid, Kimi CLI, Copilot CLI | `UserPromptSubmit`, `prompt` | First usable prompt |
| Grok Build | `UserPromptSubmit`, `prompt` | First usable prompt |
| Gemini CLI | `BeforeAgent`, `prompt` | First usable prompt |
| Cursor CLI | `beforeSubmitPrompt`, `prompt` | First usable prompt |
| Any agent that reports through the generic event | `title` | The title it reports, which replaces a prompt name |
| OpenCode, Amp, Cline, Aider, Kimi Code | none: their hooks carry no prompt | No name; the row is unchanged |

The first usable prompt names the session once; later prompts never replace it. A prompt that is a bare slash command (`/clear`) says nothing about the session, so it is skipped and the next prompt is used. A name is one line: whitespace collapsed, control characters removed, at most 80 characters, ending in `…` when cut. When a vendor already named the session, that name replaces the prompt name: Claude Code's `custom-title` (a rename) before its `ai-title`, read from the last 128 KiB of the transcript the hook names, and Codex's `thread_name` from `session_index.jsonl` in `CODEX_HOME` (default `~/.codex`). It is read only through the hook installed with `--reported-history` and only while the host's transcript discovery setting is on; otherwise nothing is read and the prompt name stays. It is cleaned and bounded like every name. OpenCode's plugin reports its own session title when it changes, and the companion applies the same cleaning and bound without changing the session's activity state.

**Rename.** **Rename** in the selected report gives a session your own name. It is kept on this device under the saved host, like **Archive**, and is not synced or written to the host. It wins over any reported name, survives restarts and every new report, and saving it empty brings the reported name back. A device that never renamed a session shows the companion's name.

**What is stored and sent.** The companion keeps only the bounded name, in its private state beside the session's report, and sends it to the app in the snapshot over the authenticated session channel that already carries the report. The rest of a prompt, tool arguments and transcript paths are still discarded, and the push notification relay still carries no text. A companion that predates names omits the field and an app that predates them ignores it, so either side can be updated first.

Not covered: names for the notification inbox rows (they come from their own journal), a rename that follows the session across devices, and model-generated names.

### Starting an agent from the empty state

- **Start in a new worktree** (Herdr, when no agent runs and a workspace reported a pane directory):
  opens the Herdr **New worktree from …** dialog for the focused workspace (the first workspace that
  reported a directory when the focused one has none) with **Start an agent in it?** already set to
  yes. It shows the exact commands for review before anything runs; once created, the Agent view
  focuses the new workspace and links to its agent as soon as Herdr reports the session. See
  [Herdr spaces](multiplexers.md#create-workspaces-worktrees-and-agents) for the dialog's branch, base and path rules.
- **Start in a folder** (only when there is no supported native launch path; otherwise [New agent](#new-agent)): choose Claude
  Code, Codex or Antigravity and a host folder (typed, a known folder, or browsed over SFTP). The review step shows
  the exact command, `cd '<folder>' && claude`, `… && codex` or `… && agy` with the folder shell-quoted, and
  the review is read-only with **Native launch unavailable**. Nothing is staged or executed; no current-pane input is sent.

  The dialog also takes **Arguments** (optional) and offers **YOLO** for Claude Code and Codex. Spaces separate arguments, quotes
  group one that holds spaces and a backslash escapes the next character; at most 32 arguments of 512
  bytes, without line breaks or control characters. Every argument is quoted again in the reviewed
  command, so `;`, `&&`, `$(…)` and `*` reach the agent as text and never run. **YOLO** starts off, unless you
  ticked **Remember for this agent** next to it (see below); ticking it adds the agent's own flag that turns its approval prompts off, in
  front of your arguments, and the review step shows it in the command and says what it does. It is
  offered only for an agent whose flag was read from that agent's `--help`:

  - Claude Code: `--dangerously-skip-permissions` (Claude Code 2.1.326).
  - Codex: `--dangerously-bypass-approvals-and-sandbox`, which also turns off Codex's sandbox
    (codex-cli 0.172.0, which has no `--yolo` alias).
  - OpenCode: `--auto`, "Auto-approve permissions that are not explicitly denied" (OpenCode 2.3.2; the
    1.x releases do not list it). Offered in [New agent](#new-agent) only.
  - Gemini CLI: `--yolo`, automatically accepting actions (Gemini CLI 0.72.0). Offered in [New agent](#new-agent) only.
  - Qwen Code: `--yolo`, automatically approving all tools (Qwen Code 0.29.2). Offered in [New agent](#new-agent) only.
  - Kimi Code CLI: `--yolo`, running routine edits and commands automatically while risky actions, questions and plans still ask (Kimi Code CLI 2.8.1; older Kimi CLI 1.51.0 instead says it automatically approves all actions). Offered in [New agent](#new-agent) only.
  - Cursor Agent: `--yolo`, an alias for `--force`, allowing commands unless explicitly denied (Cursor Agent 2026.12.02-5c6ebdc; behavior may differ across versions). Offered in [New agent](#new-agent) only.

  **Remember for this agent** appears while YOLO is ticked and is off by default, so nothing is stored
  until you tick it. Once ticked, the next dialog for that agent starts with YOLO ticked (the review
  step still shows the flag and what it does); another agent is unaffected. Unticking **Remember for
  this agent**, or unticking YOLO, clears it. It is kept in this app's settings on this device only,
  for **Start in a folder** and [New agent](#new-agent) alike.
  **Preferences → YOLO at agent start** shows the same choice for every agent with a YOLO flag and
  changes it without starting one.

### New agent

**New agent** starts a coding agent without typing a command. It is a row of the Agent
view's options menu (always there when the session can launch: a multiplexer, or a plain terminal over SSH) and a button in the empty
states, on phone and desktop. It opens a dialog that follows the session's multiplexer:

| Session | Under the hood |
| --- | --- |
| tmux | a new window of the attached session, running the agent (`tmux new-window -c <folder> -- <agent> [<prompt>]`), which becomes the session's current window |
| rmux | a new window of the attached session on its server, the same words with `rmux` (`rmux -u -L <server> new-window …`). The view follows the new agent only on a bound rmux 0.11 display; on 0.10 the terminal shows the new window |
| Zellij | a new pane of the attached session, running the agent (`zellij run --cwd <folder> -- <agent> [<prompt>]`) |
| Herdr (host companion with the launcher) | a new workspace (the default) or a new tab of an existing workspace, plus `herdr agent start` in its first pane, as in [Herdr spaces](multiplexers.md#create-workspaces-worktrees-and-agents), then the Agent view focuses that workspace |
| No multiplexer | a new terminal session on the same host and SSH connection that runs the agent in the folder (`cd <folder> && exec <agent> [<prompt>]`, every word a literal argument), opened as its own session tab and shown in its Agent view |

A local POSIX terminal uses the same dialog and plans. The agent check, `mkdir -p`, `test -d` and `git worktree add` run on this device as host commands of the session. With tmux, the window goes to the attached server. A plain local POSIX terminal opens a new PTY and runs the agent in the selected directory using the login `PATH`.

For a native Windows terminal, **New agent** accepts absolute drive paths and opens the selected agent in a new ConPTY. It finds installed agents using Windows `PATH` and `PATHEXT`. Native executables receive the reviewed arguments directly. A supported `.cmd` shim starts with zero arguments, and its initial prompt stays visible as an unsent draft in Agent view until a unique conversation can claim it. Shim paths with CMD metacharacters are refused. WSL launch is tracked in [#1746](https://github.com/mihazs/lazysh/issues/1746).

The dialog asks for, in this order:

0. **Herdr placement** (Herdr sessions only; tmux and Zellij do not show it). **New workspace** (the
   default) starts the agent in the first pane of a new workspace, which is named by **Workspace name
   (optional)** and falls back to the folder's name. **New tab in an existing workspace** lists the
   session's workspaces in a **Workspace** picker (the focused one first, each with the folder it
   reports); the agent starts in the first pane of a new tab of that workspace, named by **Tab label
   (optional)**. Choosing a workspace fills the folder with that workspace's folder, which you can
   change. The option is unavailable while the session reports no workspace. A request without a
   placement is the default, so older clients are unaffected.
1. **Agent.** Every supported agent is listed, with the ones whose executable `command -v` finds on the
   host selectable and the others marked "not installed". An optional initial prompt appears for
   Claude Code and Codex, the agents that take one; under tmux and Zellij it may span lines.
   The initial launch argument is bounded to 2,000 UTF-8 bytes by the native plan.
   The editor never clips longer text. On a tmux this view can type into, a Claude Code or Codex
   prompt beyond that limit is not an argument at all: review shows the launch without it, and
   confirming first commits the complete text to this device's draft storage (a refusal starts
   nothing), then starts the agent as the pane's own process with no prompt. The reply names the
   new pane, and the text is kept for that pane alone. When the view sees that pane as the exact
   fresh process of `claude` or `codex` (the pane's own pid, see the fresh native composer above),
   the text moves once into that process's empty editor, never over a draft it already has. When
   the agent reported before the view could see it unreported (Claude Code's startup report), the
   same process's conversation takes it into its draft instead; that first Send carries at most
   64 KiB, so a longer text stays whole with Send off. It is never typed or sent by the launch:
   the first Send of a fresh pane uses the same guarded streaming path as any other long prompt,
   after any trust or login dialog is answered. A launch whose reply is lost
   is never repeated from the same review, and any text not yet claimed is listed in New agent to
   start again. A managed Herdr that this view can type into does the same for Claude Code and
   Codex, and also for a prompt over several lines, which a Herdr argument cannot take. The launch
   reply names the pane it made and the terminal Herdr reported there, and the text is kept for
   that pair alone. The first report (hook-reported session) of exactly that pane, terminal and
   agent moves the text once into that conversation's own draft, never over one it has; until
   then the pane says the first prompt is saved. A launch whose reply names no terminal leaves
   the text unclaimed in New agent. Stock Herdr, Zellij, new terminals and rmux keep the review
   message, because they have no verified claim yet (remaining under #4632).
   A blank Claude Code or Codex launch on Herdr whose new agent waits at a startup choice
   (folder trust, login) is not a failed launch: `herdr agent start` answers `agent_not_ready`, and
   the app then asks the same server once for that exact agent. When it is the same kind in the
   pane the launch made, New agent closes and the pane's native dialog card answers the choice
   (nothing is typed before you confirm it). Launches with a prompt, arguments or a resume id keep
   the failure (#4655).
2. **Where it runs.** **An existing folder** (typed, a known folder, or browsed over SFTP; a folder that
   does not exist stops the launch before anything starts), **A new folder** (created with its
   parents by `mkdir -p`; the path must be absolute without `.` or `..`) or **A new Git worktree**
   (a folder inside the repository, read with **Read the repository**; the branch, base revision
   and worktree path are suggested the way the Herdr dialog suggests them and stay editable).
3. **Label (optional)** for a folder: the window, pane or workspace name; the folder's name by default. On Herdr it reads **Workspace name (optional)** or **Tab label (optional)**.

The agent step also takes **Arguments** (optional) and offers **YOLO**, the same field and toggle as
**Start in a folder** (same splitting, quoting and limits, and the same YOLO flags, listed there).
The words reach the host as separate argv entries after the agent's name and before the prompt,
never through a shell, and a word that is empty or holds a backslash is refused before anything
is planned (the launcher counts the YOLO flag among the 32 words). OpenCode 2.x also has a YOLO
flag here, `--auto`. **YOLO** starts off, resets when you pick another
agent and follows the same **Remember for this agent** choice; the review step shows the exact words and says what it turns off. An older client sends no
arguments, so its launches are unchanged.

**Review commands** then shows the exact commands, in order, as the host will run them, and nothing
runs until **Create and start agent** is confirmed. Every path, label and prompt reaches the host as
one literal argument, never through a shell, and the prompt is never run as a command. A failure
before anything was created is reported as such; a later one says what was kept (the folder,
worktree or workspace) and that nothing was removed.

After a launch the Agent view stays where it is and follows the new agent as soon as it reports
(under tmux and Zellij through its hook report for the new pane, within the view's polling
interval; under Herdr the new workspace is focused and linked). The terminal keeps running and is
one tap away; the launcher never types into an existing pane.

The flow shows its progress. While the plan is prepared (and the repository or the installed agents
are read) and while the confirmed commands run, a spinner sits beside the status text, which is a live
region, and **Create and start agent** shows a spinner and "Starting…" and stays disabled; the dialog
cannot be dismissed until the commands finish. The spinner row is part of the dialog's scrolling body,
above its buttons, so the phone keyboard does not cover it. When the launch succeeds the dialog closes
and one row under the header says "Starting <agent>…" with a spinner and the folder, above the
conversation, so the header and the composer keep their place and the row never takes focus. It goes
away as soon as the view follows an agent in another pane than before the launch (the new agent's
report under tmux and Zellij, the focused new workspace under Herdr), when you pick another agent, or
after 45 seconds. Then it reads "<agent> has not reported yet" with **Dismiss**; native startup dialogs and session detection remain active. A launch
that fails shows the failure in the dialog as before and no row.

The Linux native GUI acceptance `native-e2e/agentLaunch.spec.ts` launches a stand-in Codex into a real tmux window over owned SSH. It checks the reviewed command, literal prompt, original pane, and the launched pane, process, client and scrollback across the Terminal and Agent switch. The local run passed; hosted and physical-device coverage are separate.

The Android Appium journey checks this flow over owned SSH and tmux with a reporting stand-in: it reviews and creates a
folder and a worktree, checks the exact host-side prompt and location, follows each report in the Agent view, and returns to
the terminal. It has passed on an API 36 x86_64 emulator; it does not exercise a real provider or a physical device.

### Resume in a new pane

The **Earlier sessions** list of a folder opens a session read-only. Its options menu then offers
**Resume in a new pane** whenever the session's multiplexer has the launcher (tmux, Zellij, or a
Herdr with the launcher) and the folder is a valid host path. It opens the same review dialog with the
agent's own resume command already chosen and the folder of the earlier session as the working
directory, so nothing is typed or chosen again:

| Multiplexer | What runs after the review is confirmed |
| --- | --- |
| tmux | `tmux new-window` starts the command in a background window and returns its pane identity. The window stays after the command ends. **View output** verifies that original pane before and after reading it. |
| Zellij | `zellij run --cwd <folder> -- claude --resume <id>` (or `-- codex resume <id>`) |
| Herdr (host companion with the launcher) | a new workspace in the folder plus `herdr agent start … -- --resume <id>` (or `-- resume <id>`) |

The host checks the agent and the folder first, so a missing agent or a folder that no longer exists
stops the launch before a window, pane or workspace is created. After the launch the view leaves the
read-only session and follows the new agent like any other (see above); the pane the user was in is
never touched, so Resume is also offered over a pane that already runs an agent. When a multiplexer launcher is not available but a native child terminal can open (plain SSH/local, or an older Herdr host), **Resume in a new session** shows the validated command, starts a new child with a fresh hook correlation ID, and opens its Agent view after explicit confirmation. The original session is untouched. Without a supported native launcher, resume remains read-only.

### Run a command in a new terminal tab

The **Terminal** button beside the paperclip opens a panel above the field with one **Command** line, the
**Folder** it starts in (the agent's folder; the editable path is behind a collapsed disclosure so only the
field and one full-width **Run in new tab** button show while the keyboard is open) and the button. The
button shows a spinner and is disabled while the host works, so a second tap cannot start the command twice.
Success closes the panel and shows **Started in tab _name_**. On tmux over SSH, and on Herdr (below), choose **View output** to read recent
text from the new pane in Agent view and **Refresh** to read it again. The view shows up to about 200 lines
and 16 KiB of recent plain text. Reading leaves the focused pane and message draft in place. The latest completed
launch in the connection owns the output receipt. On Herdr and Zellij, **Show terminal** selects the tab and
opens the terminal.

A launch failure stays in the panel. It says whether the tab was not created or whether the tab was created
and the command did not start. The tab is named after the command's first word (at most 40 characters), or
the folder if there is no first word. Escape closes the panel. The message draft and caret stay in place.

The host creates the tab in the multiplexer session the terminal is attached to, in the folder, in the
background, and never types into the agent's pane. The command is the only user-typed shell text and
reaches the host as one literal argument:

| Multiplexer | What runs |
| --- | --- |
| tmux | `tmux new-window -d -P -F '#{window_id}' -c <folder> -n <name> -- sh -c 'eval "$1"; exec "${SHELL:-sh}"' sh <command>`; the window stays after the command ends, and **Show terminal** runs `select-window` |
| Herdr | `herdr tab create --no-focus --workspace <workspace of the followed pane> --cwd <folder> --label <name>`, then `herdr pane run <root pane of the new tab> <command>`; **Show terminal** runs `tab focus`. Where the companion can pin the server, its `herdr-pane-input` actor creates the tab so **View output** can read it back |
| Zellij | `zellij action new-tab --name <name> --cwd <folder> -- sh -c 'eval "$1"; exec "${SHELL:-sh}"' sh <command>` (verified against the `new-tab` help of Zellij 0.46.0). Zellij focuses a new tab itself |

tmux and Zellij start the command as the first process of the tab rather than typing it, because keys typed
before a slow shell has started are lost. The command therefore does not appear in the shell's history.
Herdr has no such start, so its `pane run` is the one step that can fail after the tab exists.

**View output** on Herdr needs Linux with kernel 6.5 or newer where Herdr runs, and a companion that has the
actor's `create` request: the host's companion over SSH, or this device's own for a local terminal. Over SSH it
works with the host's own Herdr and with the managed one, each through the connection's chosen backend. The actor
pins the Herdr server before it creates the tab and returns the text only while that server still holds the
launched terminal in the pane. Without it the tab is created as in the table and the view says output is
unavailable. An unconfirmed creation is reported and never repeated. Local terminals on macOS and Windows have no
such server proof, and WSL sessions are not qualified.

The button is not offered without a multiplexer (a plain shell), for a conversation ineligible for a live composer, or while access is locked, and a Herdr view without a workspace for the followed or focused
pane has none either. The host refuses before anything runs: an empty command, one with a line break or any
other control character (NUL included), one over 4,096 bytes, one starting with `-`, a folder that is not an
absolute path without `.` or `..`, and a name with a backslash. Not covered: plain shell sessions, command
history, multi-line scripts, live output streaming, and a real Zellij and Herdr
acceptance run on a device (the host steps are unit-tested against a scripted host; tmux and Herdr were also
run by hand against real servers).

Not covered yet: opening a plain terminal session in the folder when no multiplexer runs, rmux ([#1679](https://github.com/mihazs/lazysh/issues/1679)) and an Android runtime case.

#### With no multiplexer

A session that is not attached to tmux, rmux, Zellij or Herdr has no window to open, so **New agent**
opens a new terminal session instead. The dialog is the same, and the review lists the same checks
(the agent with `command -v`, then `mkdir -p`, `test -d` or `git worktree add`) followed by one last
step, **Open a terminal session in the folder running the agent**: the exact command the host's
login shell will read, `sh -c 'cd "$1" && shift && exec "$@"' sh <folder> env LAZYSH_TERMINAL=<id> <agent> [<prompt>]`, with
the folder, the identifier, the agent and the prompt each one quoted word, so none is parsed as shell syntax. A
prompt may hold line breaks. Nothing runs, and no session opens, until **Create and start agent** is
confirmed; the checks run first and a failure stops before the terminal opens, naming what was kept.

The new terminal is a second terminal channel on the connection of the session you were in (no
second login), named `<host> / <label>`; it opens as its own session tab, the active one, in its
**Agent view**, and the terminal of the session you started from is untouched and receives no input.
The agent is the new session's only process, so the session closes when the agent exits. The agent
is found through the same login shell as the `command -v` check, unlike tmux and Zellij, which start it
with their server's environment.
This was verified over plain SSH against an owned OpenSSH server; a session reached through Mosh or
Eternal Terminal, Android and Apple builds have not been tried.

The launch chooses one random identifier, exports it to the agent as `LAZYSH_TERMINAL` (it is in the reviewed
command) and tells the new session's Agent view the same value. The companion's hook reports it as the pane
identity `lazysh:<id>` ([Terminals lazysh starts](#terminals-lazysh-starts)), and the Agent view opens the
conversation of the one report that names it as soon as the agent's first hook arrives. A report with another
identity is ignored, and so is every report when two share it. On a host whose companion predates the identity,
nothing binds and the new session's Agent view lists the agent's report for you to pick, as before.

Not covered yet: rmux
([#1679](https://github.com/mihazs/lazysh/issues/1679)) and an Android runtime case
([#1683](https://github.com/mihazs/lazysh/issues/1683)).

## Per-agent capabilities

Git rename-only extended headers produce a rename card even when there are no
changed lines; malformed or non-UTF-8 quoted paths are not guessed.

Gemini CLI conversation history shows recorded info, warning and error notices
as labelled text, with display text limited to 2,000 characters.

A Cline CLI pane with the managed hook opens its conversation, read from
`~/.cline/data/sessions/<id>/<id>.messages.json` (`CLINE_SESSION_DATA_DIR`,
`CLINE_DATA_DIR` and `CLINE_DIR` are honored on the host). The hook cannot name Cline's
session, so it reports the id of the run's first message and the companion finds the file
that starts with it, among the 50 newest sessions. Two sessions that start with the same
message (a copy) open neither. The view's message box shows the text typed in Cline's box
and cannot send it: the keys that edit that box are unchecked, so nothing is written to it
(#5473). Recorded from Cline
3.0.77 with a stand-in key and a local stand-in model; a hook installed by an earlier
companion has to be installed again.

Target capability once the slices ship. "Keys" means a send through the guarded
input path, using the agent's profile, with read-back verification.

| Agent | Timeline | Live | State | Questions and menus | Approvals | Interrupt | Model / mode / usage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | Transcript | Watch | Hooks | Keys (AskUserQuestion, plan approval) from hook or screen lift | Existing `PermissionRequest` hook decision | Keys (Esc) | Transcript (model, usage); mode from screen lift |
| Codex | Transcript; daemon when attachable | Daemon deltas, else watch | Hooks, daemon status | Daemon `requestUserInput` answer, else keys | Daemon approval answer, else keys | Daemon `turn/interrupt`, else keys | Transcript, daemon settings |
| OpenCode | Database transcript; service when attachable | Service SSE, else watch | Plugin, service status | Service form reply, else keys | Service permission reply, else keys | Service abort, else keys | Service, transcript |
| Grok Build | ACP session log | Watch | Hooks | Keys with screen lift | Keys | Keys | Transcript |
| Gemini CLI | New transcript reader | Watch | Hooks | Keys with screen lift | Keys | Keys | Transcript |
| GitHub Copilot CLI, Kimi CLI, Droid, Qwen Code | Records, read-only, partial | Poll from the cursor | Hooks | Not yet native | Not yet native | Not yet native | — |
| Other records-only adapters (Pi, OMP, Hermes, Cursor, Amp, others) | Records stay in the Chat tool view until their records name the reported session | Watch | Hooks where installed | Not yet native | Not yet native | Keys | — |

A capability ships for an agent only with the fixtures and runtime test listed under
Test strategy. Until then the capability remains explicitly unavailable in Agent view and tracked for a native implementation.

### What is shipped per agent

Status on 2026-11-14, `main` at `744e3bbb`. The table above is the target; this one says what a person gets today, and the
evidence. [Agent view parity](reference/agent-view-parity.md) has the element-by-element status.

| Agent | In the Agent view today | Falls back to the terminal for |
| --- | --- | --- |
| Claude Code | The whole table: timeline, live stream, hook state, questions, menus and approvals (docks), interrupt, header pills (model, mode, context, branch), work panel with sub-agents and workflows, send, queue, attachments, slash palette, copy, search and history ([#1293](https://github.com/mihazs/lazysh/pull/1293), [#1276](https://github.com/mihazs/lazysh/pull/1276), [#1351](https://github.com/mihazs/lazysh/pull/1351), [#1356](https://github.com/mihazs/lazysh/pull/1356), [#1377](https://github.com/mihazs/lazysh/pull/1377), [#1431](https://github.com/mihazs/lazysh/pull/1431)) | A dialog with a text field |
| Codex | Timeline, live stream (the reply, proposed plan and reasoning summary as they grow and a command from its start with its output as it runs and a file change with its diff before it is applied, when the terminal uses the app-server daemon, Linux and macOS hosts), with that daemon also its command and file-change approvals and its `request_user_input` questions answered by request id and its waiting turn stopped ([Codex daemon card](#codex-daemon-card)), hook state, header from the transcript, send and Stop, the approval prompt and list dialogs answered through keys read back from the screen ([#1490](https://github.com/mihazs/lazysh/pull/1490)), permission requests answered through the `PermissionRequest` hook decision in the dock on tmux ([#1796](https://github.com/mihazs/lazysh/issues/1796)), sub-agents in the work panel ([#1480](https://github.com/mihazs/lazysh/pull/1480)) and their start, messages, follow-ups, readable answers, waits with their result, status listings, completion and interrupt as lines of the turn in the conversation, named by nickname and role when the sub-agent's rollout is found ([#4155](https://github.com/mihazs/lazysh/issues/4155), [#4358](https://github.com/mihazs/lazysh/issues/4358)), sub-agent rows with nickname and role, an interrupted one as Stopped, and **Open conversation** on a row whose own rollout the companion found, read-only with **Back to the conversation**. An unlinked row reports that the conversation is unavailable and keeps the reader in Agent view ([#4585](https://github.com/mihazs/lazysh/pull/4585)); live child input is tracked in [#4583](https://github.com/mihazs/lazysh/issues/4583), a question Codex asks answered from its conversation card by the option's digit, which Codex takes as select and submit, one question after the other (checked on Codex 0.172.0 in a real tmux pane; not yet run end to end against the app) | The notes box of a Codex question (free text) without the app-server daemon; with it, secret questions, permission-profile requests, MCP elicitations, decisions that write a lasting rule and the aggregated turn diff |
| OpenCode | Timeline from its database, header (model, context in use, cost), send and Stop on tmux ([#1491](https://github.com/mihazs/lazysh/pull/1491)), sub-agents ([#1480](https://github.com/mihazs/lazysh/pull/1480)), and, when the OpenCode 2.x background service runs on the host, its permission requests (allow once, always allow behind a confirmation, reject with a message), question forms and Stop answered through that service ([#1656](https://github.com/mihazs/lazysh/issues/1656), [the contract and its limits](opencode-service.md)) | Every dialog the service does not hold: OpenCode marks the highlighted choice by colour only, which a read of the screen's text cannot see, so `/models` and the other lists are read from the cell colours on tmux ([OpenCode modals](#opencode-modals)) and stay in the terminal elsewhere; a permission request or question form with a field the app cannot show; every prompt when no OpenCode 2.x service is usable (OpenCode 1.x has none); Herdr and Zellij panes (Herdr's session reference is not a transcript the view can read) |
| Gemini CLI | Timeline, hook state, header model and tokens, plan, sub-agent and background-shell cards, send on tmux ([#1568](https://github.com/mihazs/lazysh/pull/1568)) | Questions, approvals and answering dialogs (some are [shown read-only](#list-dialogs)) |
| Grok Build | Timeline from its session log (turns, tool calls with their output, thinking), the plan card, sub-agents and background commands in the work panel, hook state, send on tmux, rewind from the app on tmux ([above](#rewinding-grok-build-from-the-app)). The pane is bound by a hook report that names it, so it needs the opted-in hook file (installed from the Agents hook setup, or printed by `lazysh-agent grok-config --reported-history`), or the Claude Code hooks (Grok Build runs those too) | Questions other than the single-select panel read on tmux ([Grok Build question panel](#grok-build-question-panel)) and approvals (the view says the agent waits, shows the dialog read-only and holds the draft), other dialogs, Stop outside tmux, header pills (model and usage) |
| GitHub Copilot CLI, Kimi CLI, Droid, Qwen Code | The records of the reported session, read-only in the timeline under a partial label, with the hook state in the header, native read-only status and no composer ([#1658](https://github.com/mihazs/lazysh/issues/1658)). Kimi Code on tmux also takes its [tool approval](#kimi-code-tool-approval). Copilot CLI also shows its `/autopilot` objective and status ([#2087](https://github.com/mihazs/lazysh/issues/2087)). Found by the session id the adapter's discovery names: Copilot's and Kimi's session directory, Droid's and Qwen Code's UUID file name. Kimi Code's records alone take [its rewind](#rewinding-kimi-code-from-the-app) | Everything else: sending, other dialogs, approvals (but Kimi Code's) and Stop. Not run against a real Copilot CLI, Kimi CLI or Droid: the format cases use records written to each adapter's documented layout, so that each agent's hook `session_id` equals the id in its record path is documented behaviour, not observed here |
| The other records-only adapters (Pi, OMP, Hermes, Cursor, Amp and others) | The agent's name and last reported hook state, labelled as state only, with native read-only status and no composer (Pi, OMP and Hermes have no hook setup, Cursor's records are the IDE's export and Amp's an explicit JSON export, and neither names the CLI's reported session). Their records stay in the Chat tool view | Everything else |

Each claimed adapter is held by a companion discovery case (`apps/agent/tests/additional_adapters.rs`: the id is named exactly where the path carries it and nowhere
else) and, per adapter, by recorded companion output in `src/test/recordsOnlyRecorded.ts` driving a Vitest case (`AgentView.test.tsx`: the turn, the hook state, the
partial label, no Terminal handoff, no composer, growth read from the cursor, an id that matches nothing or two files, and records that disappear) and a Playwright case
(`e2e/agent-view.spec.ts`, phone 390×844 and desktop 1280×850). The state-only label is held by a Vitest case per unclaimed adapter (Pi, Cursor CLI, Amp: the label,
no Terminal handoff, no composer, and no transcript, history or discovery read) and by `e2e/agent-view.spec.ts` ("an agent the view cannot read yet").

Gemini CLI and Grok Build each have a mocked Playwright case (`e2e/agent-view.spec.ts`, phone and desktop) in which Terminal, Agent and Terminal
keep the conversation, the unsent draft and the terminal's scrollback, the one confirmed send is the only input, and the view writes no byte of its own.
Native Linux runs the same switch for both (`native-e2e/agentViewGeminiAgent.spec.ts`, `agentViewGrokAgent.spec.ts`): a stand-in in a real
tmux pane writes Gemini's chat file or Grok Build's `updates.jsonl` and reports its hooks to the real companion, and the view shows the working
state, the turns and their tool cards while the pane, its one client and its key log stay as they were. Stop runs for Gemini CLI only: the stand-in draws no Grok Build screen, which Grok's Stop
reads first.

Grok Build is bound to its pane by evidence it reports itself: its hooks pass the session id and the path of the session's
`updates.jsonl`, and the companion records them with the pane the hook ran in (`TMUX_PANE`). A report without a path
(a session whose file is not written yet) binds nothing, and a sub-agent's own events are ignored. Nothing is guessed from a
process or from the newest file of a folder. The record format follows the pinned source snapshot, and was checked on 2026-12-23
by running Grok Build 1.0.116 and Gemini CLI 0.74.1 in a private tmux with a scratch `HOME`, no network and a local stand-in model
endpoint: each fired the companion's hooks, bound its pane, and its turns, shell tool call, state and (in a second run) rewind read
back. A signed-in account and the vendor's own models were not part of that run ([#1842](https://github.com/mihazs/lazysh/issues/1842)).

The model badge of a Grok Build session opens the same picker as the other agents, with each model's own effort levels
([#3930](https://github.com/mihazs/lazysh/issues/3930), per-agent row in
[the picker spec](ux/agent-model-effort-picker.md#per-agent-capability-table)). Grok Build has no session-only switch: the
choice also becomes its default for new sessions, and the picker says so. This was run on Grok Build 1.0.116 under tmux,
Zellij and Herdr with a local stand-in model; no signed-in account or xAI model took part.


### Codex daemon card

When the terminal of a Codex session uses the app-server daemon (Linux and macOS hosts, a companion with [`codex-service`](companion.md#codex-daemon-answers-and-stop)), the dock shows what the running turn waits on, read from the daemon every 4 s, on tmux, in a followed Herdr pane and in Zellij:

- A command or file-change approval, with the whole command or diff, and only the decisions Codex offers for it: **Allow once**, **Reject**, **Allow for this session** and **Reject and stop the turn**. A decision that writes a lasting rule stays in the terminal. An accepted one is added to the approval history.
- A `request_user_input` question, with its choices and, where Codex allows another answer, a text field. A secret question stays in the terminal.
- **Request stop**, pressed twice, interrupts exactly the waiting turn (`turn/interrupt`). The message box's Stop keeps sending its guarded key.

A card names one request by its id and a hash of everything the daemon sent with it, and the pane and session are checked again before anything is sent: a request answered in the terminal or on another device, or one that changed, is refused. Nothing is typed into the terminal; the daemon closes the terminal's prompt. While the card shows, it replaces the card read from the screen and the answer buttons of the conversation's question card. Without a daemon, with an older companion, or for a request the card cannot show whole, those answer as before. Codex gives no conditional resolve, so an answer typed in the terminal within the same moment as a tap can win while the view reports the tap as accepted.

### Long titles and chips in the header

The session title and the row of chips under it (folder, state, mode, approval and sandbox, context, branch) never end in an ellipsis. Each stays on one line and the rest is reached by scrolling it sideways, so the header is 44 px for any text, in a tall window and in a short one (under 620 px tall, which is what the on-screen keyboard leaves, the chips row is hidden as before). The two regions scroll independently and never pass a scroll on to the page, the conversation, the side-menu gesture or each other. A chip is never squeezed or split across lines. In a right-to-left language the title starts at the right and the chips come in reading order. A reported or chosen name is cut at 80 characters, so a wide window shows most titles whole.

A region that overflows scrolls by itself: it rests 5 seconds at the start, advances one visible width every 5 seconds, rests 5 seconds at the end, and starts again. A touch, wheel, key press, focus or (with a mouse) hover hands the region to you; it resumes from where it is after 10 seconds without input. Under the system's reduced-motion setting it never moves by itself. **Preferences > Appearance and fonts > Auto-scroll long titles in the Agent view** turns the loop off on this device (on by default; it never overrides reduced motion). The timings are the constants of `apps/client/src/agentAutoScroll.ts`. A screen reader reads the full text without scrolling, and an overflowing region takes keyboard focus (named in English, Portuguese and Spanish) so the arrow keys scroll it.

### Header mode chips

The header always shows the mode, and the approval policy and sandbox, that the agent last reported in the `session` object of its
conversation page; the view re-reads it with each transcript poll, so a change made in the terminal appears at the next read. A field the agent
does not report is not drawn, never guessed from the last message.

| Agent | Chips | Source | Changed by |
| --- | --- | --- | --- |
| Claude Code | Mode: Default, Plan mode, Accept edits, Auto, Bypass permissions | The status line under the prompt box, where the view reads the pane's screen (tmux; idle Herdr and Zellij agents), so Shift+Tab shows at once; else the newest of the `permission-mode` record and the `permissionMode` of the last prompt, which records a change with the next prompt (2.1.354 can leave the `permission-mode` record behind) | Shift+Tab in the terminal, or **Permission mode** in the options, whose read-back the header shows until the next prompt (no mode when the status line was not recognised) |
| Codex | Mode (collaboration mode), then approval policy and sandbox, such as `never · danger-full-access` | `turn_context`, and `thread_settings_applied`, written at the change | Shift+Tab for Plan mode, `/permissions` |
| OpenCode | Agent name as the mode (`build`, `plan`) | `agent` of the newest assistant message; on tmux, `Build` or `Plan` in the model row under the box, so a switch between them shows at once (any other agent, or a narrow pane without the name, shows with the next reply) | OpenCode's agent switch (Shift+Tab) |
| Grok Build | Mode: `default`, `plan`, `ask`; approval: `always-approve` | ACP `current_mode_update` records in `updates.jsonl` (no mode before the first); `yolo_toggled` and `turn_started` in the session's `events.jsonl`. Nothing is shown when tools still ask | Shift+Tab, `/yolo` |
| Kimi Code | Mode: `manual`, `auto`, `yolo` (shown as recorded), Plan mode | The main agent's `permission.set_mode` and `plan_mode.enter`, `cancel` and `exit` records in `agents/main/wire.jsonl`; nothing before the first. Shown in the header of the read-only records view | Shift+Tab, `/yolo`, `/auto`, `/permissions` |
| GitHub Copilot CLI | Mode: `interactive`, Plan mode, `autopilot`; approval: `manual`, `assisted`, `allow-all` | `session.mode_changed`, `session.permissions_changed` and each prompt's `agentMode` in `events.jsonl`; the approval shows from its first change. Read-only records view | Shift+Tab, `/allow-all` |
| Qwen Code | Mode: Default, Plan mode, `auto-edit`, Auto, `yolo` (shown as recorded) | `executionContext.approvalMode` of each prompt and the permission snapshot record in the session's chat file, which also records a change inside a turn (an approved plan). Shown in the header of the read-only records view | Shift+Tab and `/approval-mode`, which record the change with the next prompt (0.35.1) |
| Gemini CLI, Kimi CLI, Droid | None | Their records carry no mode (Gemini CLI's chat file records the model and tokens only). Droid's records have not been observed: it needs a Factory sign-in | Not shown |

Each row but the last is held by a recording of the real CLI driven through the change
(`apps/agent/tests/fixtures/agent-modes/README.md`), read step by step by `agent_modes.rs` and drawn as chips by
`AgentModeChips.test.tsx`.

## Input and control mapping

All input goes through one ordered path per session. The Agent view never writes to
the PTY directly.

| Action | Answer path, first available |
| --- | --- |
| Send prompt | Guarded `send` (exists), held while the agent has a dialog open (the report says it waits for an approval, a question, a plan or a menu, or the screen lift shows a dialog): the text and its Enter would go into the dialog, so the draft waits. Without confirmed input, the native draft stays unsent. |
| Send while the agent works | Per-agent profile: queue (shown as a queued card until the transcript shows it) or steer. |
| Interrupt | Live protocol interrupt. Else guarded `request_stop`. Two taps on phone. |
| Approval | Agent's own decision channel (Claude hook decision, Codex/OpenCode protocol reply). Else keys. |
| Question or menu option | Live protocol answer. Else a new guarded `select` input that sends the profile's keys for that option. |
| Slash command | Guarded `send` of the command text, picked from a palette built from the agent's documented commands. A command that opens a TUI list dialog is answered through the dialog card (see **List dialogs** below). |
| Attachment | Existing upload; numbered `[Image #n]`/`[File #n]` tokens stay in the composer and expand to the shell-quoted uploaded host path when sent. |
| Permission mode | Guarded `cycle_mode` (tmux, Claude Code only): one Shift+Tab, `1b 5b 5a`, then a read of the pane's last six lines for the status line (`⏸ manual mode on`, `⏵⏵ accept edits on`, `⏸ plan mode on`, `⏵⏵ auto mode on`, `⏵⏵ bypass permissions on`; profile `claude-2.1`, verified on 2.1.318). The reply names the mode or `unconfirmed`. The transcript records the mode only at the next prompt, so it cannot be the read-back. Herdr and every other agent refuse the kind. |
| Model | Tapping the model badge opens the agent's own list of models, each with the efforts that model supports, as a bottom sheet on a phone and a dialog on a desktop. One tap on a model or a level applies one change for that session only; the sheet closes when the companion answers `applied` (after reading the value back) or `queued`, and stays open with the reason and **Retry** when it refuses. The badge shows what the agent confirmed (the companion's read-back, then the transcript), never only what was asked; a change asked mid-turn is held and shown muted until the turn ends. The companion lists and switches through `lazysh-agent models` and `set-model` ([Companion](companion.md#models-an-agent-can-use)). **Shipped per agent:** Claude Code on tmux, Zellij and Herdr (list from its model catalog, switch through the `/model` dialog with `s`, never `/model <id>`, which overwrites the saved default; the companion types into the Zellij or Herdr pane with that multiplexer's own `send-keys` and reads its screen back, so a pane the multiplexer cannot find and rmux stay read-only), Codex 0.174 on tmux (list from `models_cache.json`; the `/model` dialogs driven to the model and its level, Max and Ultra through "More reasoning…", then `s`; Enter would write `config.toml`), Gemini CLI on tmux (Auto or a model of its Manual list, through its `/model` dialog for this session only; it has no reasoning-effort setting, so the picker has no Effort section and says so; its list exists only on its screen, so it is read when the picker opens and only while the agent is idle) Antigravity 1.6.4 or later (the list of `agy models`, its effort-suffixed ids grouped into one model with those levels; a switch types `/model <id>` into an idle prompt and reads the answer back; `agy` also saves the pick as its default, which the picker says; the badge and picker are shown in a tmux terminal, while `set-model` itself also drives Zellij and Herdr panes), Kimi Code and Pi on tmux, Zellij and Herdr (an idle one reports nothing, so the chip appears for the pane that tmux says runs `kimi-code` or `pi`, for the only such pane of a Zellij session, or for the focused Herdr pane in which Herdr detects one; the list is read from the agent's own `/model` dialog when the picker opens, and the switch is for that session only) and OpenCode 2.x, on tmux and everywhere else, because nothing is typed into a terminal: the models are listed under their provider, each with the variants (its effort) that model has, and a switch is one call to the OpenCode background service for that session, so it works in Zellij, Herdr and a plain terminal too and a change asked mid-turn is taken at once and applies from the next turn (`queued`; the turn that runs finishes on its old model). OpenCode 1.x and a host with no running service keep the badge read-only. Every other agent, and Claude Code in a terminal with no multiplexer, keep the badge read-only with the specific reason: the agent cannot switch from here, no input path, version not checked, no catalog, or a companion too old (which keeps **Switch model (/model)** in the options for Claude Code). Measured on Claude Code 2.1.318 and 2.1.326: `/model` opens a "Switch model?" dialog whose Enter saves the choice as the default for new sessions and whose `s` uses it for the session only. The full picker design is in [Agent view model and effort picker](ux/agent-model-effort-picker.md). |

Per-agent keys (option selection, submit, queue, steer, interrupt, cancel) live in a
versioned data profile per agent, not in code. Each send gets a receipt shown on the
message: **Sending**, nothing once delivered, **Still in the input box**, **Not sent** with a
reason, and **Retry** only when nothing was delivered. A receipt is settled by the
transcript, the protocol or a read-back of the input box, never assumed.

Every answer carries the pending item's `id` and `revision`. A stale revision, an
item answered in the terminal first, an expired approval or a closed dialog fails
closed and shows a note ("Answered in the terminal", "Expired"). The terminal stays
usable for the same answer at all times; the first answer wins.

### Questions

Codex 0.175 records completed asynchronous message items with structured question titles and options. These appear in the conversation as **Recorded follow-up questions**, with no answer or Terminal action: history cannot prove whether the client-local question is still pending. This historical card is separate from the live guarded question dock, and older clients display the original assistant text.

A question the agent asks (Claude Code `AskUserQuestion`, Codex `request_user_input`, OpenCode `question`) is one card in the
timeline, and the card is where it is answered:

- **One set of choices.** Each option is one full-width button (at least 44 px high) with its label and, under it, its
  description. The options are not listed a second time as text. A multi-select question draws the same rows as checkboxes
  with one **Send answer** button. Claude Code also gets a **Or type your own answer** field and **Send typed answer**,
  which picks its free-text row and types the line; it never takes focus by itself, so the terminal input keeps it.
- **One page at a time.** A call with several questions shows `2 of 3` (Claude Code counts its review page as the last one) and only the current question's choices.
  A page already sent stays above as one line. Claude Code's review page is confirmed after the last page, and Codex takes
  each digit as select and submit. The card reads which page the terminal shows (Claude Code: the question under its tab row,
  or its review page; Codex: `Question n/m` with that question under it), so a page moved in the terminal moves the card, and a terminal on the
  review page shows **Submit answers**. Before each option digit and Submit key the screen is read again: a terminal that is no longer on the
  card's page gets nothing, and the card moves to the page it shows. A screen that does not show the card's question
  (another dialog, or one the card cannot read, such as a question scrolled out of a short pane) gets nothing either, and the
  card says so. After a page's keys the card waits for the next page to
  appear. If the live screen stays on the same page or cannot be read, the card keeps the last confirmed page, shows a
  message, and sends no further input. It follows the live screen again when a recognizable page appears. Tapping
  **Submit answers** on the review card requires a fresh read that still shows the review page.
- **Back, Next and Cancel.** Once the screen shows Claude Code's tabbed dialog, the card draws **Back** (from the second page and
  from the review page), **Next** (over a page already answered) and **Cancel the question**. The single-question layout, too, offers Cancel
  once its exact checkbox header, question and Escape footer are read. They send the TUI's own keys: the
  left arrow, the right arrow and Escape, as the guarded `back`, `next` and `dismiss` inputs. Each carries the rows of the page
  block the screen showed (from the tab or single-question header down to the footer) and is delivered only while the pane still shows that block exactly
  once: tmux reads the pane again right before the key, Herdr and Zellij have the card read the screen right before it. A terminal
  on another page gets nothing, and the card moves to the page it shows and says so. After an arrow the card waits for the page to
  change, and stops with a message when it did not. The review page lists the answers it reads from the screen (`question → answer`),
  so an answer given or changed in the terminal shows too. Cancel on a proved single Claude question sends one guarded Escape, disables all answer controls and never sends Stop.
  Codex has no tabs and no review page, so it shows none of the three. Gemini CLI has no recorded question dialog yet, and Grok Build's
  question is answered from its screen (**Grok Build question panel**); no unverified navigation keys are offered (tracked in #4119). Claude Code 2.1.326 was run in a private real tmux with local fixture responses:
  the three-question Color/Size/Finish review listed Red/Large/Matte, Left returned to the earlier page, and Escape declined the questions.
  The one-question Escape was also verified at 100 and 42 columns, where its exact footer wraps. The three-page and review captures are under `src/test/agentDialogs/claude-2.1.326-question-3-*`.
  The host refuses `back` and `next` for a pane with no transcript (a first-run dialog), as it does
  `select` and `submit`.
- **The answer the agent recorded.** When the call has its result, the card shows each question with its answer, marks an
  answer that is not one of the options as `your answer`. A Claude Code question you declined says so (with the reply you gave),
  one you answered with **Chat about this** (older Claude Code dialogs) says that,
  and one that timed out says no answer came in time; any other result text is shown as it is. The answers are read from the result text (Claude Code `"Q"="A"`, Codex `{"answers":{id:{answers}}}`).
  Codex receipts match the result IDs to those in the original call and keep the original question order.
- **Codex blocking notes and custom answer (tmux and managed Herdr).** For a `request_user_input` question whose current complete live screen is recognized (and whose title and choices match a pending record when one exists), **Add notes or custom answer** changes the intent of the native choices. Choose a named option to attach a note or **None of the above** for a custom answer. The guarded keys move to that option, read it back, and open the editor with Tab. Type the note in the native field; Enter is sent only after the exact echoed text is verified. Existing visible notes can be submitted or cleared with Tab. On multiple pages, **Previous question** and **Next question** use only the advertised navigation; a stored note is focused and read back before it can be submitted or cleared. The final page offers **Submit answers** and, if Codex opens an unanswered-question review, the native card requires an explicit **Proceed** or **Go back** choice. The live picker also provides the same native controls when the companion has not recorded a pending question. The separate closed key profile works even while the exact companion report says Working; it never grants ordinary prompt/digit authority. Changed, ambiguous, wrapped or unsupported notes are read-only in place. On managed Herdr the running guard must positively advertise the separate blocking-question capability; older guards keep ordinary input and show unsupported blocking actions read-only. Multi-page controls also require the separate running pages capability; earlier notes-capable guards still support single questions. Stock Herdr and Zellij remain tracked separately; no Terminal handoff is needed by the supported card.
- **Native controls through connection loss.** For a single supported pending question, the same choice buttons, checkboxes and custom field stay mounted while the binding is unavailable or busy. They are disabled until the live input guard is ready, retaining unsent choices and text. Reconnect does not submit anything. A question with more than 8 options, an unsupported Codex multi-select, or several pending calls without verified call identity remains read-only with an in-place explanation; no card asks the user to switch to Terminal. Binding several calls needs exact generation proof (#4457/#3050).
- **Zellij question pages.** A recorded Claude question follows the live page of its pane while the report still says Working. Sending an answer requires a fresh report that says the pane is waiting.

The Chat panel's question card is unchanged: options as text, and the note and **Open terminal** button to answer in the
terminal.

### The dialog dock

A dialog the agent has open **takes the place of the message box**, as it does in every CLI agent. While a dialog is pending, with
every page of a multi-page question, its review page, a list dialog, a permission request and the native unknown-dialog status
included, the Agent view shows no text field, attach, mode or Send button: the dialog is drawn in the dock under the conversation, in
the spot where the box was. The conversation keeps a short record of what was asked (`Answer it below, where the message box was.`).

- **Layout.** A title and, for a multi-page dialog, the page as `2 of 3` in the top corner; the explanation (scrolls inside the dock);
  the options as full-width rows (48 px) with their number drawn at the start (keys 1 to 9 choose a row on a keyboard; the number is
  not part of the row's text); checkboxes for a multi-select with one **Send answer**; for Claude Code an **Other…** field and **Send
  typed answer**; notes, the sent/failed status; then the actions and **Request stop**. Everything is at least 44 px, scrolls inside
  the dock when the screen is short (a phone with its keyboard open) and never makes the page scroll sideways.
- **Native checklists.** On managed Herdr, checkbox changes require the running guard to advertise Space support. Each toggle checks the exact current dialog and reads the resulting tick back before confirmation. With an older guard or an unavailable binding, the checklist stays visible with unavailable controls and an in-place explanation instead of a Terminal button.
- **Stop stays.** A turn can keep running behind a dialog, so **Request stop** (two taps, as on the message box) stays in the dock.
- **Hidden, not removed.** The message box keeps its draft and its bound terminal input, which the dialog answers through. When the
  last dialog is gone (answered here, answered or cancelled with Esc in the terminal, or closed by the agent) the box returns with its
  unsent draft, and with the focus if the person was typing in it. When a dialog opens while the box has the focus, the focus moves to
  the dialog (so a soft keyboard closes and a hardware keyboard keeps working).
- **Several things waiting.** A permission request and a question wait together in the same dock, stacked, and scroll together.
- **No dock, no change.** A conversation shown without an Agent view (the Chat panel) draws the same dialogs where they are.

**Extension point.** The dock is data-driven. `AgentDialogDock.tsx` exports `DialogDock`, which takes a typed `DockDialog`
(`id`, `title`, `progress`, `body`, `options` with `onSelect`, `multiple`, `other`, `hints`/`note`/`status`/`alert`, `actions`,
`children`, `fresh`), and `DockPortal`, which puts a card that has its own markup (the permission cards) in the same place and hides the
box while it is `pending`. A new kind of dialog, such as the update-available, allow-hooks or bypass-permissions pages of a TUI,
builds a `DockDialog` from what it reads and renders `<DialogDock sessionId={sessionId} dialog={...}/>`; it keeps its own answering
and does not touch the view or the message box. Dialogs that share an `id` replace each other; the box returns when none is mounted.

| Dialog | Claude Code | Codex | OpenCode | Gemini CLI | Grok Build |
| --- | --- | --- | --- | --- | --- |
| Question (`AskUserQuestion`, `request_user_input`), all pages and the review page | In the dock; free text; checked on recorded screens | In the dock; digits select and submit, no free text | In the dock (OpenCode service, or without it the [question prompt](#opencode-question-prompt) on tmux: one choice per question, no free text) | No dialog recorded: the terminal | In the dock, single-select, from the screen on tmux ([Grok Build question panel](#grok-build-question-panel)) |
| Permission request (Allow once, Always, Deny) | In the dock (hook decision) | In the dock (hook decision) | In the dock (OpenCode service) | The terminal | The terminal |
| List dialogs (`/model`, trust, plan approval, resume) | In the dock | In the dock | The terminal | Read-only card for the numbered boxed lists (trust, sign-in, `/model` recorded) | The terminal |

### Herdr panes

For the Claude Code agent of the focused Herdr pane (the conversation Herdr links to it) the view answers what waits for the user without a tmux pane:

- **Permission requests** through the approval hook, exactly as on tmux, matched by the session id the request names.
- **The open `AskUserQuestion`** with the keys a person presses (an option's digit; the Submit row for a multi-select; the review page's **Submit answers**), sent after the live tree is read again and the agent's report still says it needs the user. A pane of a managed guarded Herdr takes them as the guarded `select`, `submit`, `pick` and `dismiss` inputs (see **Authority** below); a stock host takes them through Herdr's own `agent send-keys`. A typed free-text answer picks the free-text row and then goes to the pane as one literal line and its Enter (`herdr pane send-text`, checked the same way), because Herdr's `agent prompt` refuses an agent that waits for an answer.

- **List dialogs** (see below) of Claude Code and Codex, a question Codex asks included. The xterm buffer of a Herdr terminal is Herdr's own screen with its sidebar and borders, not the agent's, so the dialog card reads the agent pane's visible rows from the host instead (`herdr agent read PANE --source visible`, display only, at most 200 rows of 400 characters), every 3 seconds while the view is shown and Herdr does not report the agent working, and again before and between the keys of an answer. A single exact working Codex report allows only its asynchronous follow-up or blocking question to be read; an ambiguous or mismatched report still reads nothing. The same lift, the same read-back and the same `pick` keys apply, sent through the guard on a managed guarded Herdr and through Herdr's own `agent send-keys` on a stock host; the agent's own profile reads its own screen, and a dialog it cannot read exactly stays native read-only without any Terminal handoff.

A conversation picked by hand from the list has no input authority and no dialog card. The companion's report of the followed session names what it waits for (Herdr's own status has the wait but not its kind), so a permission request or a question keeps its own card and the dialog card adds no second one, and the header of a blocked agent names the wait and how long it has lasted (**Waiting for your approval · 5 min. ago**) instead of Herdr's **Needs attention**.

### List dialogs

A TUI list dialog the agent opens (Claude Code's `/model`, `/resume`, `/rewind` lists, the folder trust prompt, the plan decision) is
shown in the dialog dock, where the message box was, as a **dialog card**: its title, the text that explains it, each option and the footer that says what Enter does,
with the highlighted option marked. It is read from the rows of the session's own terminal screen (`agentDialogLift.ts`), not from the
transcript, so it works for dialogs no hook or transcript record describes.

- **Fail closed.** The lift returns a dialog only for one whole, simple list that has a full-width frame row above it (a `─` rule, or the row of `▔` that Claude Code 2.1.326 draws, also when a tip is drawn over it), exactly one highlighted
  row, a footer that says Enter takes the highlighted row and how to leave, and no check boxes, second list or tabs. Anything else (a tabbed
  dialog whose footer this profile does not know) remains a native read-only card and sends nothing. The view never directs the user to Terminal. The card carries the dialog's own rows as read-only
  text (`agentDialogScreen.ts`: from the frame Claude Code draws above a dialog, or from the text above Codex's options or the first row of its
  full-screen table, down to the footer; at most 40 rows of 200 characters), so the user sees what the agent asks even where the card cannot
  answer (`/permissions`, `/config`, `/login`, Codex's `/resume`). Nothing is inferred from those rows and nothing is sent from them; a screen
  without a footer that says how to leave (an idle prompt, a working agent's `esc to interrupt` row) shows nothing. Claude Code's `Esc to clear`
  footer (`/config`'s search box) counts as a dialog footer, so the composer is held while that dialog is open.
- **Choosing is what a person presses.** The card reads the screen again, checks the bound pane is still the one the agent's report names,
  then sends the guarded `pick` input: arrow keys that move the highlight to the chosen option. It reads the screen back and presses Enter
  (a second `pick`) only once the dialog shows the chosen option highlighted. Nothing is sent when the screen no longer shows the dialog
  that was tapped, and a dialog that does not move gets no Enter. A read-back whose text above the options changed (another command or
  folder) gets no Enter either, though a scrolling list may show other options. A replacement that looks identical cannot be told apart from
  the screen ([#3050](https://github.com/mihazs/lazysh/issues/3050)). **Cancel the dialog** sends Escape. On a desktop keyboard the digits 1 to 9 choose.
- **The host captures the pane again before each key.** Reading the app's copy of the screen is not enough for a key that cannot be recalled,
  so each `pick` carries the rows of the dialog it was read from (the tap's read for the move, the read-back for the Enter) and the tmux
  connection captures the pane right before pressing it ([Confirmed terminal input](chat-terminal-input.md)). It sends nothing unless those rows
  appear exactly once: a dialog answered at the terminal first, another prompt in the same pane, a pane whose process was replaced, a
  prompt drawn twice and a dialog that is gone all get no key. The card then says "The dialog changed. Nothing was sent." (or "The answer was
  not sent" while this screen still shows the dialog), and the connection stays bound. The request this answers is the dialog on the pane, so
  there is no listed record to expire: a card is read again at each tap, and the Enter is sent to a read-back that is at most the 3 second
  read-back window old. The result is the card's note and the pane itself; nothing is stored.
  The capture is tmux's check: a pane followed through Herdr or Zellij gets the same keys after that backend's own destination check, without it.
- **Which agents.** Exactly those with a recorded profile below: Claude Code, Codex and, for the question prompt and the modals listed under **OpenCode**, OpenCode, for its question panel Grok Build, and for its tool approval and `/undo` picker Kimi Code. An agent with no profile has no reader,
  so its prompt is not answered from here and stays in the terminal: Gemini CLI and the other records-only agents wait for a captured corpus from a real session. OpenCode's permission
  requests and question forms keep their own channel ([#1656](https://github.com/mihazs/lazysh/issues/1656)).
- **Authority.** Terminal output never grants authority: `pick` has no key path other than Up, Down and Enter (Left and Right for options side by side, `across`, which only tmux sends: the Herdr guard and Zellij refuse it), at most 30 rows, on tmux and on a
  guarded Herdr pane. The Herdr guard takes `select`, `submit`, `pick` and `dismiss` as a closed set: the host writes the digit, the arrows and Enter
  itself (the arrows as the pane's cursor-key mode encodes them), and for `pick` and `dismiss` only while the pane's visible screen still shows the
  `seen` dialog block exactly once, else nothing is written, the reply is `guard_stale` and the binding ends like any failed guarded input. Another kind
  (`cycle_mode`, `clear_input`, `type`, `send_long`), a dialog view without a transcript, and a guard without these kinds (an older managed Herdr: `guard_invalid`, nothing written) get no key; a stock host
  answers through Herdr's own `agent send-keys` as before (see **Herdr panes** below). A dialog an approval or question card
  already answers shows no second card (Claude's permission request and every agent's question the conversation shows as a card; a question with no native answerer yet keeps its read-only screen in Agent view); Codex has no approval hook here, so its
  approval prompt is answered by this card.
- **Profile and corpus.** Each agent reads its own screen, and no agent's dialog is guessed from another's layout. The Claude Code 2.1.x
  footers and layout are data in `agentDialogLift.ts`, verified against screens captured from Claude Code 2.1.318 and 2.1.326 in a real tmux
  pane and, for `/model` on 2.1.326, a Herdr pane (`apps/client/src/test/agentDialogs`). Claude Code 2.1.326 redrew its dialogs: a row of `▔`
  instead of the `─` rule above them, digits followed by two spaces (`4.  Sonnet 5.5`), a `▸  More models` row (an option whose Enter opens the
  next list, which is read again) and footers wrapped at the pane width (`Esc to` and `cancel` on two rows, read as one footer); both layouts
  are read. A list of one item under its heading (a project with one saved session in `/resume`) is one choice, not a list, and shows the banner. The Codex profile (`agentDialogLiftCodex.ts`) reads the dialogs Codex 0.167.0 draws inline: a
  title, numbered options with `›` before the highlighted one, and one of the three footers captured (`enter select · esc back`,
  `enter default · s session · esc back`, `Press enter to confirm or esc to cancel`). That covers `/model` and its reasoning page,
  `/permissions`, `/review`, the rate-limit prompt and **the approval prompt** (Yes, proceed; Yes and don't ask again; No and tell Codex),
  checked live with Down, Up and Enter on a real Codex in tmux. Codex 0.172.0 draws a list of more than eight rows (`/model` lists ten models) as a
  window of eight rows, with a `↑` or `↓` row where rows are hidden and a number only on the first nine rows: the card reads the window it sees
  (screens recorded in a tmux pane). For **Select Model and Effort**, **More models above** and **More models below** reveal the next hidden row
  on the verified live screen without selecting it. Choosing a model still reads back the highlighted label before sending Enter. **A question Codex asks** (`request_user_input`, drawn as `Question 1/2`, the
  question and its options, footer `tab to add notes | enter to submit answer | esc to interrupt`, wrapped by a narrow terminal) is read the same
  way, so it is answered from the card with the arrows and Enter whatever the transcript or hook says: Enter takes the highlighted option and Codex
  goes on to the next question, which is its own card. Esc interrupts Codex's turn there, so that card offers no **Cancel the dialog**. The notes box
  (Tab) is a text field that no guarded input opens, so a question that has its notes open and any other footer fall
  back to the banner. **Codex's `/resume` table** (`agentDialogLiftCodexResume.ts`, recorded with 0.180.0 at 100, 40 and 32 columns) is a list of the sessions it shows, each with its
  age: tapping one moves the highlight, reads it back and sends Enter, **More sessions above** and **More sessions below** page the table, and **Close the session list** sends Esc
  (**Clear the search** while a search is typed in the terminal). The app does not type into that search box or change its filters, and the comfortable layout (Ctrl+O), an expanded
  session (Ctrl+E) and an empty result stay read-only (#4114). Gemini CLI 0.72.0's numbered boxed lists (folder trust, sign-in, `/model`; `agentDialogLiftGemini.ts`) are listed read-only, with nothing sent ([#4119](https://github.com/mihazs/lazysh/issues/4119)); only its two `/rewind` pages are answered. An option that keeps a permission
  rule (Codex's **Yes, and don't ask again for commands that start with …**) is never one tap: the card first shows the option's exact text
  and what it keeps, and **Back** sends nothing.
- **Codex asynchronous follow-ups** (`request_user_input_async`, Codex 0.175): while the agent works, the separate queued-question card shows the count and leaves the main composer available. **Answer questions** opens the live queue with Shift+Left, without sending a new prompt. Codex counts a new question down on the queue row (`? 2 questions · 17s`, seen on 0.180.0); the card is offered during the countdown too. The expanded screen can answer choices and a short empty text field on tmux, on a bound rmux 0.11 display (checked with Codex 0.180.0 in rmux 0.11.0; everything this item says about tmux holds there), Zellij and the updated managed Herdr; text is read back before Enter. The question stays in Agent View, even if the companion still reports the agent working or the input binding is busy: its native Answer questions, choice and text controls remain mounted, disabled until the exact guarded connection is ready. A lost binding can be reconnected without sending any draft or key. Expanded questions also expose **Previous question**, **Next question** (when advertised), **Back to main prompt**, and **Skip question** as native actions verified against the exact live screen. A blank **Other** choice also offers a custom answer field: it moves the highlight, verifies the faint placeholder and raw caret, types a bounded single-line value, and submits only after the exact normal-style echoed value and caret are verified. A follow-up answer, free text or **Other**, that would not stay with its caret on one row of the pane is not typed at all: the card keeps the draft and asks for a shorter answer. The literal answer Other is distinguished from the identical-looking but faint placeholder even at the start of the line. A previously typed, single-line free-text answer can be submitted as-is or cleared in place before writing its replacement. A free-text draft drawn over several rows is shown read-only, with **Previous question** or **Back to main prompt**, **Next question** and **Skip question**. On tmux, Zellij and an updated managed Herdr guard, a complete, unambiguous single-line ASCII **Other** draft is also native: the bound host checks the visible editor caret on the selected final row, moves to the exact end if necessary, reads it back, and only then clears or submits. The same guarded dispatch additionally checks the live caret and viewport. Unknown caret or styling and wrapped/truncated values remain read-only; stock Herdr remains tracked in #4499 (with remaining value shapes in #4501). Zellij has no guard on the host: before each async key it lists the panes again, reads the agent's own pane and sends nothing unless the pane runs Codex and still shows the rows the card was read from, once; the empty and the edited **Other** also need the caret Zellij lists and the faint style. The read and the key are separate host calls, so a screen replaced between them by one with the same text is not told apart ([#3050](https://github.com/mihazs/lazysh/issues/3050)). A pane with a soft-wrapped line on screen is dumped with too few rows for the caret proof, so **Other** stays read-only there. Checked on Codex 0.175.0 in Zellij 0.45.1. No terminal switch is required by this card. On managed Herdr the running guard must positively advertise the question actions; older guards retain their ordinary input without receiving unsupported modified keys. Custom-choice editing requires the new style-proof capability; older guards keep ordinary choices and free-text questions. The queue is read from the live screen rather than treating the asynchronous tool result as a blocking question. After a focused typed answer, the composer gets keyboard focus back when the last question closes. Focus stays on another control if you moved it while waiting.
- **Vendor redraws.** Claude Code and Codex update themselves and redraw their dialogs without notice, and a redraw turns a card into the banner.
  `bun run --cwd apps/client agent-dialogs:check` (`apps/client/src/test/agentDialogDrift.ts`) runs each installed agent in a private tmux pane in a
  throwaway directory, opens the dialogs of `/model`, `/theme`, `/permissions`, `/review`, `/resume` and others, reads the pane
  with the same lifts as the card and prints the agent's version and one line per dialog, `ok` or `FAIL /model unliftable (expected dialog)`. It
  exits 1 when a dialog that must lift does not, or when the card sees a dialog not at all (`none`). `--agent claude|codex` limits it and
  `--record DIR` writes each screen, sanitized (working directory, home directory, user name and e-mail addresses replaced), as
  `AGENT-VERSION-COMMAND.txt`: review one, then add it to `apps/client/src/test/agentDialogs` with the change to the profile. An unrecognized
  screen, a missing Escape footer or an Escape footer still visible after three attempts stops the check before another command. A screen
  after Escape is not proof that the prompt is ready, and the initial command is sent before the resulting screen can be checked. The checker
  therefore does not yet prove that a changed CLI cannot treat a command as a model prompt. It starts the
  real agents, so it runs on a development host and not in CI. By default each agent gets an empty temporary home directory and only `PATH`,
  `TERM`, locale and `TMPDIR` from the environment, so no credential, API key or provider setting of the operator reaches it and it cannot
  spend an account (the folder trust prompt is answered in that empty home). `--authenticated` is the operator's explicit opt-in to the ambient
  home and environment, for a check that needs a signed-in profile; a scheduled service must not pass it unless that profile is meant to be used; its own test drives a fake agent in a real tmux pane (skipped
  where tmux is not installed).
- **Update prompts.** Recorded Codex and OpenCode update cards put Skip first and focus it once answerable without moving the TUI highlight. The installer is never marked as chosen; its explicit confirmation names the agent's updater that will run (Codex's option label also carries the command; OpenCode's prompt shows none). Repeated taps on any risky option do not confirm it. A changed or unrecognized update screen stays in the terminal.
- **Read-only list panes.** `/hooks` and `/release-notes` (footer `Enter to view · Esc to close`) are read by the same file as a second profile: a title under the rule, text, options of which exactly one has `❯`, and
  rows that are not options (the event heading over a hook) kept as the detail of the options under them. In `/release-notes`, **More versions above** and **More versions below** move to the next unseen version using the displayed direction markers. Opening a version takes its own selection. On a tall list, each group of up to 30 arrow keys is guarded against the exact screen and the next group waits for the expected highlight. `/hooks` with no configured hooks opens **All events** in Agent view. Browse the list with **More hook events above** or **More hook events below**, open a visible event, and use **Back** to return. `/memory` shows both the Auto-memory value and file list. The footer distinguishes `Enter to select` from `Space to toggle`, despite the two visible pointers. Native focus actions move one verified row at a time, comparing the same group identity and highlighted file after each arrow. The focused switch sends a single guarded Space when its value and footer are readable, including at narrow widths. A selected file requires complete file details and a verified Enter. Clipped files and unverified backends remain native read-only. Unrecognized tabbed panes retain bounded read-only context pending native support.
- **Claude permission tabs.** `/permissions` (recorded from Claude Code 2.1.326 and 2.1.354, `claudePermissionsScreen.ts`) shows the Recently blocked, Allow, Ask, Deny, Auto mode and Workspace tabs with the open tab's rows. In a tmux session, choosing a tab sends one Left or Right per step, each from a pane read again and only while the pane still ends with the card, and **Close permissions** sends Esc. Managed Herdr, Zellij and rmux keep the card read-only. On the Allow, Ask and Deny tabs each listed rule has a **Remove** button: one Up or Down at a time, read back, moves to the rule and Enter opens Claude Code's own delete page. That page is a card too, with **Yes** behind a second tap and **No** preselected as Claude Code draws it. Rules the pane's window leaves out are counted, not listed. Adding a rule, adding or removing a directory is not offered yet, and a tab with a drawing that was not recorded (such as a list of recent blocks) is shown as terminal text ([#4118](https://github.com/mihazs/lazysh/issues/4118)).
- **Claude Settings tabs.** On a guarded tmux session or in a managed Herdr pane whose guard advertises `lazysh.guard.claude_settings_tabs_capability` (an older guard and stock Herdr keep the tabs read-only), `/status`, `/usage`, and `/config` show native Status, Config, Usage, and Stats controls with **Close settings**. Each arrow requires the previous tab's verified live screen. Config on/off rows are switches, a row with several values (`←/→ to adjust` on Claude Code 2.1.354) has **Previous value** and **Next value** buttons that send one Left or Right, and a row that opens a list (`›`) is a button: the list shows as its own card, whose **Back** returns to Config. **Search** clears Claude Code's Config search box and types the query into it, and **Stats** offers **Overview**, **Models** and the **All time**, **Last 7 days** and **Last 30 days** ranges. Search and the ranges type text, so they need tmux; managed Herdr offers switches and lists, and the Stats controls need the styled text it does not send. A change to a switch or a multi-value row is saved by Claude Code at once; searching, opening a list and Stats only read, until a value is chosen in the opened list. Incomplete screens keep their context in Agent view. Each key waits for the pane to show where the previous one left the keyboard.

  Recorded on Claude Code 2.1.354 (`apps/client/src/test/agentDialogs/claude-settings/`): wide (100×40), narrow (40×40, wrapped labels and truncated or missing footers) and short (100×16, a scrolled Config list; Stats without a footer or dates, so its ranges are disabled). Limits: the list of a row is read only while its footer is on screen (a tall one such as **Theme** on a short pane stays in the terminal), rows that only explain (auto-updates set by the environment) stay in the terminal, multi-value rows stay read-only on 2.1.326 (its `←/→` was never recorded), a clipped Status pane keeps the tabs disabled unless the keyboard is on them, and a clipped Config list that is read keeps its switches, lists and search while its tabs stay disabled, and narrow 2.1.326 panes and its populated Stats have no controls. Managed Herdr writes one Left or Right per step, only while the pane still ends with the complete card the step was read from. Managed Herdr reads the pane as plain text, so the tabs and rows are offered only while the pane holds the whole tab, down to its footer. At 40 columns Claude Code 2.1.354 needs about 100 rows for its Config tab, whose rows are not offered there; in a shorter pane the card is clipped (next item). `native-e2e/agentViewClaudeSettings.spec.ts` runs the installed Claude Code (signed in nowhere, against a local stand-in model) in a managed Herdr pane at 100 and 40 columns; it needs `LAZYSH_TEST_CLAUDE_BIN` and `LAZYSH_TEST_HERDR_MANAGED` besides the native GUI variables, so hosted CI skips it. The owned guard tests run a stand-in card, not a live Claude Code session ([#4788](https://github.com/mihazs/lazysh/issues/4788)); Zellij and rmux stay under [#4118](https://github.com/mihazs/lazysh/issues/4118).
- **Clipped Claude Settings.** In a short, narrow pane Claude Code 2.1.354 cuts the Settings card off before its footer (at 40x40: Status, and the Config list). The card keeps **Close settings** on tmux and managed Herdr. The tabs stay enabled only when the tmux pane's tab highlight shows the keyboard on the tab strip; a managed Herdr pane is read as plain text, so its clipped card offers Close alone. If the first Esc only moves the keyboard from the search box into the list, a second Esc closes the card. No arrow key is sent to a clipped card outside the tab strip.
- **Not covered.** `/rewind`'s confirmation page has no footer line, so it is not provable as a list dialog: after the choice that opens it
  the card stays native read-only. Secrets (login codes, API keys) are never collected in the ordinary composer; secure native entry and other unsupported fields remain tracked. A check list and a plain text box are in **Check lists and text boxes** below. The first-run dialogs of an agent with no conversation yet are in **First-run dialogs** below.

### Rewind and edit a previous prompt

Every agent below can rewind a conversation to an earlier prompt in its TUI and put that prompt back for editing. The conversation the Agent view shows
is the one the TUI shows after that: the abandoned turns leave the view and the edited prompt and its answer take their place. Rewinding itself writes
nothing in Claude Code, and the view cannot know about it until the prompt is sent again (the terminal shows the rewound screen meanwhile).
Starting a rewind from the app ("Rewind to an earlier message" in the options, "Edit and resend from here" on a message) is the second slice
([#4138](https://github.com/mihazs/lazysh/issues/4138)): Codex ([#4141](https://github.com/mihazs/lazysh/issues/4141)) drives its complete conversation rewind; Claude Code ([#4140](https://github.com/mihazs/lazysh/issues/4140)) opens and highlights its picker, leaving the restore decision to the terminal; OpenCode ([#4142](https://github.com/mihazs/lazysh/issues/4142), tmux) opens `/timeline` and leaves Revert to the person (see below). Gemini CLI ([#4143](https://github.com/mihazs/lazysh/issues/4143), Zellij and Herdr in [#5486](https://github.com/mihazs/lazysh/issues/5486)) opens its list and leaves every choice to the card (see below). Kimi Code ([#4146](https://github.com/mihazs/lazysh/issues/4146)) opens its `/undo` picker (see below). Grok Build ([#4144](https://github.com/mihazs/lazysh/issues/4144), tmux) opens its `/rewind` list and leaves every choice to the card (see below). Other agents do not yet have this app action.

| Agent | TUI gesture | What it writes | How the Agent view reads it | Evidence |
| --- | --- | --- | --- | --- |
| Claude Code | `/rewind` or Esc Esc, pick a prompt, then Restore code and conversation, Restore conversation, Restore code, Summarize from here, Summarize up to here | Nothing until the prompt is sent again; then a `user` record whose `parentUuid` is the record before the rewound prompt, in the same file, and a `last-prompt` marker. The old turns stay as a dead branch. No hook fires | The active branch: the chain from the newest main leaf back through `parentUuid`. The stream sends a new generation, so dropped turns leave; tool calls stay paired with their results | Recorded on 2.1.326 with tool calls and a code restore (`tests/fixtures/claude-rewind.jsonl`, `watch.rs`); the app picker plan was verified independently against a real 2.1.326 conversation without code changes |
| Codex 0.174.0 | Esc Esc, Left or Right to a prompt, Enter. **From the app** (tmux, Zellij, Herdr): "Rewind to an earlier message" opens a native chooser of recent verified prompts; selecting and confirming one runs the same guarded sequence as "Edit and resend from here" on a message and puts the result in the composer (see below) | A new rollout file for the same thread, `rollout-<time>-<thread>_<segment>.jsonl`, with `session_meta.history_base` (the file it continues, the cut ordinal and byte offset); the first rollout is untouched. Hooks send `SessionEnd` for the old file, then `SessionStart` with `source: "resume"` and the new `transcript_path`, same `session_id`. It restores the conversation only | The reported path may change to a later `_<segment>` rollout of the same session id: the companion issues a new reference and the old one stops reading. Any other change of path stays ambiguous. A rollout continuing a `_<segment>` file reads through its base. Herdr's lookup by thread id takes the newest rollout. Older `thread_rolled_back` events are still read | Recorded on 0.174.0, two chained rewinds (`tests/fixtures/codex-rewind`, `tests/codex_rewind.rs`, Vitest "moves to the conversation a rewind in the TUI started") |
| OpenCode | `/undo`, `/redo`, or `/timeline`, pick a prompt, then Revert. **From the app:** `/undo` and `/redo` are suggestions in the composer, sent like a prompt with no space after them (with one, 2.6.7 sends the text to the model); `/undo` also restores the files changed since that prompt, which the composer says. On tmux, "Rewind to an earlier message" goes through `/timeline` | `revert` (`messageID`) on the session row of its database; the messages stay | The reader cuts the conversation at the revert boundary | Screens recorded on 2.6.7 in a real tmux pane (private scratch `HOME`, a local stand-in model): `/undo` put the prompt back in the input box and restored the file it had changed, `/redo` brought both back. The reader is covered by `tests/opencode_conversation.rs` and was checked once against a real 2.6.7 session reverted through `/timeline` from its second of three prompts (the page held only the first turn) |
| Gemini CLI | `/rewind` or Esc Esc on an empty prompt (`/restore` is a separate checkpoint feature) | A `{"$rewindTo":"<messageId>"}` line appended to the session file | `$rewindTo` drops the message and all after it | Dialog and app action recorded on 0.72.0 (`gemini-0.72.0-rewind*.txt`, see below); storage recorded on 0.74.1 against a local stand-in model, `/rewind` (conversation only) and a new prompt (`tests/fixtures/gemini-rewind.jsonl`, `tests/gemini_conversation.rs`) |
| Grok Build | `/rewind` (alias `/undo`) or Esc Esc | A `rewind_marker` with `target_prompt_index` in `updates.jsonl` | The page names the branch `grok-rewind-<position>` and drops the abandoned actions | Recorded on 1.0.116 against a local stand-in model, `/rewind` and a new prompt (`tests/fixtures/grok-rewind.jsonl`, `tests/grok_conversation.rs`). The conversation is all it rewinds: files stay as they are. On tmux the list is opened and answered from the Agent view ([below](#rewinding-grok-build-from-the-app)) |
| Kimi Code | `/undo [count]` or Esc Esc | `agent.switched` (reason `undo`), `context.undo`, `context.undone` in `wire.jsonl`: a tree, not a truncation | The records-only reader drops each turn from the `fromTurnId` of a `context.undone` record on and reads the records again from the start, so undone turns leave the view. A journal over 64 MiB still shows them. **From the app** (tmux): the returned prompt is edited and sent in the view; the picker as a card (see below) | Recorded on 2.6.3 against a mock model, `/undo <count>`, the picker and the app's key plan (`tests/fixtures/kimi-code-undo.jsonl`, `additional_adapters.rs`, Vitest "drops the turns an undo in the terminal removed") |
| Antigravity (`agy`) | `/rewind` (alias `/undo`), or double Esc for a chat-only rewind picker | Unknown: the on-disk record is not documented (closed binary) | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| Cline | Checkpoints restore files, the task or both; the CLI's `/undo` or Esc Esc restores to a checkpoint | A new session id, and the messages after the checkpoint are trimmed | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| GitHub Copilot CLI | Esc Esc, `/undo` or `/rewind`, conversation only or with files | Later history is removed; the exact effect on `events.jsonl` is not documented | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| omp | Esc Esc or `/branch` (alias `/rewind`) | A new session file whose header has `parentSession` and `forkTrigger` | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| Pi | `/tree` to edit inside the file; `/fork` for a new file | `/tree` branches inside the JSONL tree (`id`, `parentId`); `/fork` writes a new file with `parentSession` | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| Amp | Tab to select a message, then `e` edit, `r` restore or `f` fork | Unknown: storage not documented | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| Cursor CLI | A `/rewind` command exists | Unknown: no storage detail found | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |
| Factory Droid | A `/rewind` command exists | Unknown: no storage detail found | Read-only records or state only; no conversation to go stale | Unverified: public docs and source only ([#4147](https://github.com/mihazs/lazysh/issues/4147)) |

A rewind that was started and not confirmed changes nothing on disk, so the view keeps the conversation until the agent writes.

#### Rewinding Grok Build from the app

On tmux, **Rewind to an earlier message** and **Edit and resend from here** open Grok Build's own list. The agent must be idle with an empty input box that has the focus, and the composer must hold no draft. The app sends `/rewind` and Enter as one guarded input, so the command never rests in the box, and reads the screen until the list is there. **Edit and resend from here** then moves the highlight to the one visible turn that shows that prompt (a row may be cut short); a repeated or scrolled-out turn is left to the card and the view says so. Nothing is chosen: the turn and the confirmation are the card's buttons.

With the list open, also after `/rewind` or `/undo` typed in the terminal, the Agent view shows Grok Build's list of turns and then its confirmation as buttons, sent through the guarded dialog path (arrows and Enter, the panel read before each key; Cancel is Esc). **Yes, and don't ask again** turns Grok Build's confirmation off for later rewinds, so it takes a second tap; with it off, choosing a turn rewinds at once, as in the terminal. Grok Build 1.0.116 rewinds the conversation only and leaves files as they are, so there is no code restore to choose. After **Yes** it puts the chosen prompt back in its own message box, which the composer takes over ([input box mirroring](#input-box-mirroring)): edit it there and **Send**.

Real-session check (Grok Build 1.0.116 in a private tmux at 100 and 60 columns, in a sandbox with no network but loopback, a scratch `HOME`, a stand-in key and a local stand-in model; the app's plan ran against the live pane with the keys the host sends): from three prompts, the plan sent `/rewind` and one Down to highlight the second; Enter and **Yes** put that prompt in the box, where the app's box reader read it. The app around the plan is covered by `agent-grok-rewind.spec.ts` on phone and desktop with a stand-in. No account took part.

Only the turns on screen are listed (Grok Build draws no mark for the ones scrolled out). The list marks its highlighted row by colour alone, so a screen read without styles shows it read-only. The rewind list and confirmation are the only Grok Build dialogs read here. Screens: `src/test/agentDialogs/grok-1.0.116-rewind*`, recorded from the real CLI in tmux with a scratch `HOME`, a throwaway key and a local stand-in model on a loopback-only network.

#### Rewinding OpenCode from the app

OpenCode 2.6.7 has its own rewind dialog: `/timeline` lists the prompts, newest first, and Enter on one opens **Message Actions** (Jump to, Revert, Copy, Fork). On tmux, with an idle agent, an empty input box and an empty draft:

1. **Rewind to an earlier message** sends `/timeline` through the guarded input. The list is a native card and the person picks the message.
2. **Edit and resend from here** also presses Down once for each prompt after the chosen one, reading the list after each key, and presses Enter only when the highlighted row is the chosen prompt. Otherwise nothing more is pressed and the list stays for the person.
3. The app stops at **Message Actions**. Revert takes one more tap that says it restores files: OpenCode reverts the conversation and the files together, with no question of its own and no conversation-only choice.
4. OpenCode puts the reverted prompt in its input box and the composer takes it from there. `/redo` brings the messages and files back.

The list shows as many prompts as the terminal is tall (six at 24 rows); older ones are reached from the message itself. The screens are recorded at 100 and 46 columns from a real session in a scratch `HOME` with a local stand-in model (`src/test/agentDialogs/opencode-2.6.7-{timeline,message-actions}*.txt`). The plan is covered by `agentRewind.test.ts`, the composer by `agent-opencode-rewind.spec.ts`. Zellij and Herdr are not offered: OpenCode takes input only through tmux.

#### Opening and preselecting Claude Code's rewind

Claude Code 2.1.326 opens its picker after two guarded Escapes on a positively idle, empty editor. **Rewind to an earlier message** opens the native picker; **Edit and resend from here** preselects the matching unique visible prompt. The user chooses an earlier prompt, and the guarded tmux host reads the highlighted row before every navigation or Enter. The first Enter opens only the agent's separate restore chooser. A second explicit native confirmation is required for conversation, code, or combined restore; code restore requires the complete visible file effect and warning. No restore is selected automatically, and the returned prompt is read back into the still-native Agent composer.

The same two confirmations work on tmux and in a managed Herdr pane whose running guard advertises `lazysh.guard.claude_rewind_capability`. The host writes a key only while the rewind block ends the pane's live screen under Claude's frame line, the pane still runs `claude`, and Claude's hidden caret is on the chosen row. The screens come from private Claude Code 2.1.326 and 2.1.354 sessions at widths 100 and 42, an owned real SSH/tmux fixture and an owned real Herdr guard fixture; on 2.1.354 a real session was also restored through the managed guard against a local mock model. Stock Herdr, older managed guards and Zellij show the same screens natively read-only: Zellij draws identical rows, but has no host command that compares the screen and writes the key together. Clipped effects and unrecognized selection remain native read-only. The summaries and the clipped-warning navigation below are tmux only: a managed Herdr pane keeps those native read-only (#4568). No user project files are modified by the fixtures.

On tmux the restore page also offers Claude's two summaries, read from 2.1.354 screens recorded by `docs/reference/agent-file-edit-records/rewind.py` (real Claude Code, scripted model, no sign-in):

- **Summarize from here** and **Summarize up to here** need their own confirmation, and the card shows what each does to the conversation. An optional context of up to 80 characters is pasted into the highlighted row and read back from the pane before Enter; if it does not read back as typed, nothing is submitted. The context needs tmux 3.5 or later on the host, which can report that the pane takes a bracketed paste; an older tmux writes nothing and the view says so.
- While Claude summarizes, and when it could not, the card has one action: Cancel (Esc). Nothing is compacted by a cancelled or failed summary. No key is sent twice.
- A page taller than the pane cuts the code warning. **Show the full warning** presses PageDown; code restore is offered only once the whole warning is on screen.
- **Cancel** on the restore page is Esc, which goes back to the list and drops a typed context. It appears when the page's footer is visible.

#### Rewinding Gemini CLI from the app

On tmux, Zellij and Herdr, **Rewind to an earlier message** and **Edit and resend from here** open Gemini's own list. The agent must be idle with an empty input box and no spinner, and the composer must hold no draft. The keys are a closed set: the app pastes `/rewind` into the box, reads the screen until the command list shows it, presses Enter as a key of its own (Gemini reads a CR that arrives with the text as a new line), and reads the screen until the list of prompts is there. Esc Esc is not used: its 500 ms window is too short for a slow link. **Edit and resend from here** then moves the highlight to the one visible prompt with exactly that text; a clipped, repeated or scrolled-out prompt is left to the card and the view says so. Nothing is selected: the prompt and what to restore are the card's buttons, and reverting code takes a second tap.

Gemini puts the chosen prompt back in its input box, and the composer takes it from there. **Send** empties that box while it still holds the prompt, then sends the edited text ([Input box mirroring](#input-box-mirroring)). The box is only read when the terminal reports true colour (`COLORTERM=truecolor`): without it Gemini draws no box edges, and the app presses nothing.

Real-session check (Gemini CLI 0.72.0 in a private 40-column tmux pane, a scratch `HOME`, a stand-in key and a local fake model endpoint; the app in Chromium at phone and desktop sizes, its guarded inputs run on the pane with the host's own "pane still shows these rows" rule): from three prompts, **Edit and resend from here** on the second sent `/rewind`, Enter and Up twice; choosing that prompt and then **Rewind conversation** on the card put it in the composer, and the file that turn had written stayed. The check found that a narrow pane drops columns of the footer under the box, which the reader now accepts.

On Zellij and Herdr, checked with Gemini CLI 0.74.1 (Zellij 0.46.1 in a 50-column pane, Herdr 0.9.5 with the companion's hooks, a scratch `HOME`, a stand-in key and a local fake model endpoint): the app's host code ran every read and input over an owned sshd, and `rewindGemini` drove them outside the app's screens. **Edit and resend** on the second of three prompts, then **Rewind conversation**, left that prompt in the box; emptying the box and sending an edited prompt reached the model once. No phone or signed-in account took part.

#### Rewinding Kimi Code from the app

Kimi Code's records stay read-only and have no message composer of their own. In a tmux pane that runs `kimi` or `kimi-code` (the process name from 2.11.0 on), **Rewind to an earlier message** types `/undo` and Enter into an empty input box, only while the hook report says the agent is neither working nor waiting. `/undo` is used because the two-Escape gesture closes after 600 ms, less than two guarded keys can take over a slow link. Kimi Code's own picker then shows as a card. It lists five prompts around the highlight; **Older prompts** and **Newer prompts** scroll it without choosing. Choosing one asks for a second tap, then presses the arrows and Enter: that prompt and every later turn leave the conversation, and Kimi Code puts the prompt back in **its** input box. No files are restored. **Edit and resend from here** on a message opens the same card with that prompt highlighted and presses no Enter; it needs the newest records to be loaded. A draft in the input box refuses the action. Not offered under Herdr, Zellij or rmux, or when tmux names the pane's program anything else. The picker and the plan were recorded and run against Kimi Code 2.6.3 (standalone build) with a mock model at 42 and 100 columns.

While that input box holds a draft (the prompt a rewind returns, or one typed in the terminal), the view shows it in a field to edit and **Send to terminal**. Nothing is written while typing. Send presses Enter on the box only while the pane, read again, still runs Kimi Code and shows those rows; an edited draft first empties the box (Ctrl+E, then Ctrl+U), pastes the text and reads it back without comparing spaces and line breaks, which the box wraps. Text typed in the terminal since the edit began stops the Send, and a second Send replaces it. A draft Kimi Code would not take as typed is left to the terminal: one starting with `!` (shell mode), or over 10 lines or 1000 characters (folded into a paste token). A box scrolled past its rows or holding such a token is not read, so no field shows. A row one word fills exactly reads as a split word, which the field shows before anything is written. tmux older than 3.5 cannot prove bracketed paste, so an edit with a line break or a tab is not written there.

#### Rewinding Codex from the app

The options menu opens a native chooser without pressing keys. It lists only the recent prompt suffix of the current verified conversation window. Select a prompt, then explicitly confirm Edit and resend from here; Cancel before confirmation closes the chooser without input. A retained local draft refuses the rewind, and a changed source or verified message frontier stops further keys. No action submits the returned prompt automatically. Unverified state remains held in Agent view rather than requesting a Terminal switch. Tmux additionally requires positive selected-prompt ink before confirming; full generation identity and equivalent proof on other backends remain tracked in [#3050](https://github.com/mihazs/lazysh/issues/3050).

If the guarded operation stops after opening the transcript, Cancel holds the native chooser until the current screen proves the editor returned. On tmux only, one exact transcript with the footer ending in `esc back` permits a deliberate Escape; the host rechecks the rows and original Codex pane, including the current program in the atomic dispatch guard. A lost acknowledgement is not retried from the same chooser. Other backends can close only on positive idle readback; their qualified dismissal remains open (#4598).

The keys are a closed set (Escape, Left, Enter), planned in `agentRewind.ts` and sent as `rewind` inputs through the same guarded answer path as a dialog choice (tmux checks the pane again before each key; Zellij and Herdr check that the pane still runs Codex). Each key carries the rows of the screen it was chosen from, and the plan reads the screen before and after each one:

1. The agent must be idle (its report or Herdr's status is neither working nor waiting), the screen must be its input box with no turn running (`esc to interrupt`) and no text in it. Otherwise nothing is pressed and the view says why.
2. Esc, then the screen must show `esc again to edit previous message`; Esc again, then the screen must show the transcript (`Browsing transcript · … ↵ rewind`), with the last prompt selected.
3. Left once for each prompt after the chosen one, the transcript still showing after each. The transcript marks the selected prompt by colour only, which the terminal rows do not carry, so the count comes from the conversation.
4. On tmux, the host reads the current ANSI capture before Enter: the selected prompt body must match the chosen single-line message exactly, with reverse ink over the entire unique visible body and no other reverse selection. Unstyled, duplicate, truncated, wrapped, or otherwise unproven bodies stay held. The 0.175.0 fixture `codex-0.175.0-rewind-selected.json` records the same plain transcript with two distinct selected prompts. After Enter, the prompt Codex put in its input box is read back and compared with the chosen message: it goes in the composer, with a note when it differs. A box that cannot be read (a pasted block) is reported, never guessed.

The Enter makes Codex start a new rollout segment of the same thread; the view follows it as it follows a rewind made in the terminal (see the table above), so the prompts that later steps count are those of the conversation the terminal shows.

Codex 0.174.0 says `Conversation reverted to this point. File changes are unchanged.`: it has no code restore, so no key of the plan could confirm one. A future version that asks for the choice has to be recorded and planned before the app offers it. Real-session check (Codex 0.174.0 in a real tmux pane, a private scratch `CODEX_HOME`, the plan driven with the host's own "pane still shows these rows once" rule): from three prompts, one step back put the second prompt in the box with the plan's keys `open, open, back, confirm` and the prompt compared equal; with the conversation then holding one prompt, no step back put the first prompt there with `open, open, confirm`. The check found that a short transcript leaves blank rows above its footer, which the plan now takes as part of the block (`codex-0.174.0-rewind-transcript-short.txt`). The recorded screens are in `src/test/agentDialogs/codex-0.174.0-rewind-*.txt`, cut to the rows the readers use; the plan is covered by `agentRewind.test.ts` and `AgentView.rewind.test.tsx`, the keys by `tmux_chat.rs`, `zellij_input.rs` and `herdr_stock_input.rs`.

Unrecognized dialogs, partial conversations and late startup remain visible in Agent view without any **Show terminal** fallback; explicit user-initiated view switching is unchanged. Secure entry, uncovered dialog types and unsupported native composer/launch paths remain feature-specific work (#4111, #4113, #4114, #1422).

Recognized list menus retain their native choice buttons across input busy and disconnected states. Recognized non-secret text forms preserve the same draft and disabled field, and reconnecting does not submit that draft. An unavailable binding is explained in the card rather than directing the user to Terminal. Only verified and currently visible choices are actionable; unrecognized screens and secure first-run text entry are still native-parity gaps.

### Check lists and text boxes

The typed dialog model (`agentDialogModel.ts`, #4111) reads two more shapes, which the dialog dock (`AgentFormDock.tsx`) answers in place of the message box.

- **Claude Code's project MCP checklist** shows each server's checkbox and offers **Enable selected** and **Cancel the dialog**.
  A checkbox tap moves to that row, sends Space, and reads the new state. **Enable selected** opens a native confirmation showing the checked servers
  and explaining that they may execute code or access system resources. The confirmation opens and closes without sending keys.
  Once confirmed, Agent view verifies the same selection while moving to the submit row, then sends one Enter. A selection change requires fresh confirmation.
  Each guarded input compares the current terminal rows with the rows the app just read.
- **The GitHub App wizard** (`/install-github-app`, `agentDialogLiftGithubApp.ts`, recorded from Claude Code 2.1.326 and 2.1.354). Its notice pages offer **Continue**, its two-row lists and the last
  check before writing to the repository are lists (**Yes, make these changes** asks once more), the repository field sends one line while it is empty, and the workflow list ticks boxes and
  confirms with Enter from any box, with **Back** where the footer says so. Claude Code 2.1.326 writes to the repository when the workflow list is confirmed, so that confirmation asks once more.
  A page of the wizard that was not recorded (one that needs a signed-in GitHub CLI, such as progress and results), or a repository field that already holds text, stays read-only terminal text.
- **A plain text box** (`/add-dir`: a heading, a framed box, `Enter to add · Esc to cancel`) shows a field and **Send**. The line is typed only when **Send** is tapped, as one
  guarded line and its Enter (the same input path as a typed answer), and the card goes when the dialog closes; one still open says so. It needs a bound conversation: a first-run
  pane has only `pick` and `dismiss`, so the native text field stays disabled there until an appropriate binding exists.
- **Codex's usage settings.** A Session status card whose footer offers `u usage` has **Open usage settings**. It opens `https://chatgpt.com/settings/usage` (the address Codex's own `u` opens) in this device's browser and sends the pane no key: `u` would open a browser on the host, which this device cannot see.
- **Claude Code 2.1.354's `/add-dir`** draws no box: `Directory path` over a `>` row and `enter to add · esc to cancel`. Its placeholder (`../other-project`) reads like typed text,
  so the field is offered only while the row holds it. With anything else there (a typed path, the suggestions, `Path … was not found`), a sent line would be appended, so the card
  shows those rows and **Cancel**. Enter adds the typed path, not the highlighted suggestion (checked on 2.1.354 in tmux). The next page asks whether you trust the directory;
  **Yes, add it** takes a second tap. The page that opens a version of `/release-notes` moves a `❯` over its notes, so **More notes above** and **More notes below** page through it
  and **Back** returns to the versions. Searching the notes (the box above the versions) is not offered.
- **A secret has a masked field only where it is guarded.** A box whose heading, text or label names an API key, a token, a secret, a password or a pasted code is read-only with a note that secure native entry is not supported yet, except on a tmux host for Claude Code, whether in a conversation or on a first-run page, and for Codex's first-run sign-in (the **API key** box) on a tmux host or a managed Herdr. There it is a masked field and **Send**. The value is sent once as the guarded `type_secret` input (the line and its Enter), only while the pane still shows that heading and box, and only to a pane that runs that agent. The field is emptied when it is sent. The value is never put in the draft, the transcript, the composer history, storage or an error, and the next screen is read again: a page that did not move on says so. A Codex conversation, stock Herdr, Zellij and rmux stay read-only. On a managed Herdr the guard also answers Codex's two first-run sign-in method lists (a move or Enter on the list it names, **Esc** where the page offers it), only for the Codex process that showed the page; a guard without that proof keeps the pages read-only, and Claude Code's sign-in pages are not answered there yet. The Codex API key box was checked on Codex 0.179.0 in tmux: the typed line and Enter save the key. No Claude Code secret page has been recorded yet; its guard is tested on the Codex box and on synthetic rows.
- Not covered: a list of more than 12 rows or a footer that was not recorded stays read-only in Agent view. Zellij and Herdr take the Space key as `space` (checked on Herdr
  against a real server, not on a real Zellij pane); an Appium run of these cards on a device was not done.

### First-run dialogs

A freshly started agent has no hook report and no transcript until its first dialog is answered (Claude Code's theme page, login, folder trust,
the approval of a custom API key or of Bypass Permissions, the approval of a project's MCP servers; Codex's sign-in pages and folder trust), so no
conversation binds and the view used to say only "No agent conversation for this terminal" while the dialog waited in the terminal.

- **Which pane.** Under tmux, the host names the program the pane runs (`paneCommand` in the destination snapshot, tmux's `#{pane_current_command}`: `claude` or `codex`)
  and the card reads the terminal screen for that agent's profile. A pane running another program, or a host that predates the field, shows the
  text as before. A report that names an agent but no conversation reads the same way.
- **Layout.** The card is the content of the conversation area: the title, the text under it in a scroll area of at most 40% of the height, the options as
  stacked full-width rows of at least 48 px (the highlighted one marked), and **Cancel the dialog** where supported. Binding loss keeps the choices disabled in place with a native reconnect action. A native dialog does not require a Terminal switch. When the
  keyboard is open the card is at most as tall as the view and scrolls inside itself; it is not part of the terminal, so the terminal's top edge and focus do not
  change. The view has no composer in this state and never opens the keyboard.
- **Cancel only where Esc leaves.** A page where Esc has nowhere to go (Claude Code's theme page, Codex's first sign-in list, which end in Enter only) lifts with
  `noCancel` and shows no **Cancel the dialog**, as a question of Codex does. A page that says how to go back (`Press esc to go back`) does.
- **First-run shapes.** Claude Code's theme page has no rule and no footer: its title (which a narrow terminal wraps), the rows under it and a list of unnumbered rows
  (`❯` before the highlighted one, `✔` before the saved one) are data in `agentDialogLift.ts`. Codex's sign-in pages (`Welcome to Codex ...`, options drawn as `> 1. Sign in with ChatGPT` with a
  description row and a blank row between them, footer `Press enter to continue`) are data in `agentDialogLiftCodex.ts`. Claude Code's sign-in method and sign-in code pages are recorded at 32 columns too, where their titles wrap. At 32 and 40 columns, the recorded sign-in and alternate-provider pages join wrapped headings, labels and descriptions for display. The input guard receives the original rows.
  Both agents’ folder trust prompts have their own bounded profiles in `agentDialogLiftTrust.ts`: the exact title, complete safety context, two visible choices and known footer must fit in the pane.
  All warning rows (including Claude Code's pre-approved project permissions and Codex's enclosing Git repository root at 40 columns) stay visible and are carried to the host unchanged.
  Trust always requires a separate confirmation that names its effect; a clipped warning, changed layout or ambiguous highlight stays native read-only. The dedicated limits do not change generic dialog parsing.
  Captured from Claude Code 2.1.326 and Codex 0.174.0 in a throwaway home (`src/test/agentDialogs/*firstrun*`, `codex-0.174.0-*`). The Claude login list has no footer, the project MCP approval is
  a multi-select, and Codex's browser link and API key pages take text: unsupported ones stay native read-only; secure entry and uncovered startup types remain tracked. Codex's update prompt of an npm install (`Update available · 0.174.0 → 0.175.0`, recorded with
  `CODEX_MANAGED_BY_NPM=1` and a `version.json` that names a newer release in a throwaway `CODEX_HOME`, also at 40 columns, where the command wraps and still reads as one label) is a list
  whose first option names the command it runs (`Update now (runs `npm install -g @openai/codex`)`; Codex 0.180.0 names `bun`, `pnpm` or the standalone installer's `sh -c` line instead, as recorded at 100 and 40 columns, and a macOS `brew` install names `brew upgrade --cask codex`, read from its source) with **Skip** and **Skip until next version**; Update now is a `caution`, is never preselected
  by the card and runs nothing until it is tapped, and Esc skips. Codex's `/theme` list (`Select Syntax Theme`) offers **More themes above** and **More themes below** when the picker shows those directions.
  Browsing moves the highlight to reveal new themes, and a separate choice confirms a theme. The card handles both the side-by-side and narrow diff previews.
  Native filter input is tracked in #4114. Codex's new-model page (`Meet GPT-6 Sol`, recorded with 0.180.0 at 100 and 40 columns) lists **Try new model** and **Use existing model**
  with no **Cancel the dialog**: its footer is `enter/esc confirm`, so Esc would take the highlighted row. A Herdr pane with no report shows it read-only. Codex's hook review (`Hooks need review`, recorded with 0.179.0 at 100 and 40 columns) is a list of **Review hooks**, **Trust all and continue** (`dangerous`: it takes a second tap) and
  **Continue without trusting**, and Esc skips. **Review hooks** (and `/hooks`) opens the hook table, which has its own card (recorded with 0.180.0 at 100 and 40 columns): each hook event with its counts, a tap opens it, and **Trust all hooks** where the table offers `t`. An event's
  list names each hook with its box (`[!]` waiting for review, `[x]` on, `[ ]` off) and shows the highlighted hook's source, command and timeout as the terminal draws them (Codex itself cuts a very long command with `…`). Tapping another hook only moves the highlight, so its command can be read first; **Trust this hook** types `t`, and a trusted hook has **Turn this hook off** or
  **on** (Space). Trusting and turning off take a second tap. `t` is typed on tmux only (`trust_hook`, accepted only while the pane shows a block whose footer offers it); Herdr and Zellij show the trust buttons disabled. Claude Code and Gemini CLI
  have no update prompt, only notices: see [Update notices](#update-notices).
- **Answering a fresh pane (tmux).** The Agent view binds `tmux_chat` to the pane with a dialog-only source (`{agent, path: '', view: 'dialog', inlineImages: false}`, agent `claude` or `codex`),
  which has no transcript. The host takes only `pick`, `dismiss`, the secret line and `trust_hook` for it and refuses `send`, `send_long`, `insert`, `type`, `select`, `submit`, `back`, `next`, `cycle_mode` and `request_stop` as invalid. Before every key the host reads the
  program the pane runs (`#{pane_current_command}`, `claude` or `codex` for that agent) and captures the pane, and sends nothing (`tmux_chat_screen`, the binding stays) unless the pane still runs that agent and shows the tapped
  dialog exactly once. The view re-reads the pane's program and id before each key as well. A page the agent closes in the terminal first, or a pane that now runs a shell, gets no key. The next first-run dialog replaces
  the card, and the view follows the agent's conversation once it reports. The options carry the same 400 ms arming delay as every other card.
- **A second tap for a risky choice.** A row the typed model ([Dialog model and registry](#dialog-model-and-registry)) rates `caution` or `dangerous` (Bypass Permissions
  `Yes, I accept`, folder trust that loads hooks and MCP servers, `Use this and all future MCP servers`, a custom API key, Codex Full Access and trust) is never answered by one tap: the first tap
  opens **Confirm a choice with consequences**, a note that names what the choice does and the row's own text, with **Back** and **Yes, choose it**, and sends no key. The card never moves the TUI's
  highlight before the second tap and never preselects the safe row: the highlight shown is the one the TUI draws. The answer is read back from the screen as for any other row. English, Portuguese and Spanish.
  The project MCP multi-select is not lifted yet and stays native read-only.
- **Folder trust before a Herdr session report.** The focused unlinked Claude Code or Codex pane is read through its exact workspace/tab/pane/terminal identity, with no invented session ID. Updated managed Unix Herdr guards prepare a dialog-only receipt whose destination also names the live foreground agent process and its start token. The guard rechecks the same process, terminal generation and complete current trust block before each movement or activation; a dialog belonging to an old process, changed rows, other pane, or another agent gets no key. A trust choice always needs the explicit second confirmation. After answering, the view waits for the real session report and follows that conversation.
- **Claude's first-run theme in managed Herdr.** With the complete theme list visible, choose a style from Agent view before the conversation reports. A compatible guard rechecks the startup screen and process before moving the highlight or confirming it. A clipped list stays visible with selection unavailable.
- **Still read-only.** Stock and older managed Herdr guards can render the known first-run dialog but cannot answer without that positive process proof; Windows cached foreground observations are not sufficient. Other first-run dialog types on Herdr and unlinked Zellij remain tracked by [#3670](https://github.com/mihazs/lazysh/issues/3670). Pages with unsupported input stay native read-only, not a request to change views.

### OpenCode question prompt

Without the OpenCode background service (`opencode --standalone`), a question the agent asks is answered on tmux from the dialog card. It is a panel in the composer's place, headed `Questions` (`agentDialogLiftOpenCodeQuestion.ts`).

- **Reading.** The highlighted row is told by the text colour of its number: every other number has the colour of the footer words (the styled read asks for text colours, for OpenCode only). The `Type your own answer` row is left to the terminal.
- **Answering.** Arrows to the chosen row, the highlight read back, then Enter, the host checking the pane's text before each key. A question that changes while the highlight moves gets no Enter. With several questions, Enter confirms one and shows the next; the last tab lists the answers over **Submit**. **Cancel the dialog** dismisses the question.
- **Read-only.** A multiple-choice question (Enter toggles), a typed answer, the highlight on the text field row, a panel the terminal is too short to show whole, a backend with no styles (the native core, Herdr, Zellij).
- When the service holds the question form, its card ([opencode-service.md](opencode-service.md)) is the only one shown.
- **Recorded.** `opencode-2.6.7-question*.ansi.txt`, from the real OpenCode 2.6.7 in tmux with an offline stand-in model (100 and 44 columns). Other versions are not recorded.

### OpenCode modals

OpenCode 2.3.2 draws its dialogs as modals (Update available, Select model, Connect an integration, Sessions, Themes, Select agent, MCP servers, Help) whose highlighted row, or highlighted button,
is a background colour and nothing else: the text of the screen is the same wherever the highlight is. The xterm.js backend therefore reads the rows twice, as text and as runs of cells that share
one background colour and weight (`TerminalAdapter.readStyledRows`, next to `readFaintRows`; no other style leaves the backend), and `liftOpenCodeDialog(rows, styled)` finds the modal from both.

- **Reading.** The modal is the rows under the title row (`Title ... esc`, or `esc/enter`); its panel is the background of the title's run. The highlight is the one run of another background that sits between
  two panel runs of its row (the composer drawn behind the modal has backgrounds too, never inside the panel). A wide highlight is a list row, a narrow one is a button. A list is a search box in a group of its own,
  then groups of rows a blank row apart; a bold row that opens a group (`Popular`, `Today`) is a heading, not an option; a last group of key hints (`ctrl+a`, `space`) is the footer. The current
  model (`●`) is left out of the label. A window of 12 rows or more is taken to scroll, so the card says only visible options can be selected.
- **Unstyled is unknown.** A backend with no styles (the native core, Herdr, Zellij) or a modal with no highlighted row (`No items available`) is `unliftable`: the native card shows an explicit unrecognized status, and nothing is sent. The highlight is never guessed from the text.
- **Answering.** The same guarded path as the other agents, tmux only: arrows to the chosen row (`pick` with `enter: false`), the highlight read back from the colours, then Enter, the host checking the
  pane's text against the dialog block before each key. Update available is two buttons: `pick` carries `across: true`, which sends Left or Right where a list takes Up or Down. An older host does not know the field
  and refuses the pick; Herdr and Zellij refuse it. Esc is **Cancel the dialog**.
- **Update available.** The card offers **Skip** and **Update**, never draws the TUI's highlight (OpenCode starts on Update) as a choice, says that Update installs a new version of the agent and asks for a
  restart, and sends nothing for Update until the person confirms (**Install the update**). The model marks Update `caution`.
- **Recorded.** `opencode-2.3.2-*.ansi.txt` (tmux `capture-pane -e`, 100 columns) are replayed into xterm.js by the tests, with the highlight on the first row and moved, and the plain `.txt` screens are the
  unstyled read. Not recorded: a Select model list with several providers and the other versions of OpenCode (1.x has none of these modals). The MCP servers list is recorded with two configured servers (a row each, `Disabled ○` as its detail) and empty.

### OpenCode permission prompt

Without the OpenCode background service (`opencode --standalone`), a permission request is answered on tmux from the same dialog card. It is a panel in the composer's place with **Allow once**, **Always allow** and **Reject** side by side, highlighted by colour alone, so it needs the styled read above.

- **Allow once** and **Reject** are answered with Left and Right, the highlight read back, then Enter. There is no **Cancel the dialog**.
- **Always allow** is shown and cannot be chosen: OpenCode keeps the rule on one Enter, and the card does not show which rule. With it highlighted in the terminal the prompt is read-only.
- A command panel of 8 rows or more is read-only: OpenCode 2.6.7 clips a longer command without a mark.
- When the service holds the request, its card ([opencode-service.md](opencode-service.md)) is the only one shown.
- **Recorded.** `opencode-2.6.7-permission*.ansi.txt`, from the real OpenCode 2.6.7 in tmux with an offline stand-in model (100 and 44 columns). Not recorded: an edit permission with a diff.

### Grok Build question panel

Grok Build 1.0.116 draws `ask_user_question` as a panel behind a `┃` gutter: the question, the numbered rows, **Type your answer here** and a footer that says what Enter does
(`Enter:submit`, or `Enter:select` before the last of several questions). The row the arrows are on has another background and the same text, so `liftGrokDialog(rows, styled)` reads
both, like the OpenCode modals.

- **Answering.** tmux only: Up and Down to the chosen row, the highlight read back from the colors, then Enter. The host compares the pane's text with the panel before each key. The text does not say which row is highlighted, so that part rests on the read-back alone.
- **Read-only.** Check boxes, an option preview, a focused typed answer, a clipped question, a list taller than its window (a scrollbar), a panel without keyboard focus and a backend without cell styles are `unliftable`.
- **Not offered.** The typed answer row, moving between several questions with Left and Right, and dismissing (Shift+X). Esc only moves the keyboard to the scrollback, so the card has no Cancel.
- **Permission prompt.** Not read: its footer (`1/5:select | Tab:next option | ...`) does not say what Enter does.
- **Recorded.** `grok-1.0.116-*.ansi.txt` (tmux `capture-pane -e`) and the plain `grok-1.0.116-question.txt` for the host fixture, from the real CLI in a network-isolated tmux with an empty home and a stand-in model endpoint. No xAI account or model was used.

### Kimi Code tool approval

Kimi Code asks before a command or a file change with **Run this command?**, **Write this file?** or **Apply these edits?** and four numbered rows. On tmux, in the same pane that takes [its rewind](#rewinding-kimi-code-from-the-app), the Agent view shows it as the dialog card (`agentDialogLiftKimi.ts`), once the pane's hook report names the session.

- **Answering.** Up and Down to the chosen row, the highlight read back, then Enter. The host sends a key only while the pane runs Kimi Code and still shows the panel exactly once. **Approve for this session** takes a second tap.
- **Not offered.** **Reject with feedback** opens a text field, so it is shown and chosen in the terminal. Esc rejects the call, so the card has no Cancel: **Reject** is the way to say no.
- **Read-only.** A command or diff the panel scrolls, a file line cut with `...`, the feedback field, and a pane too narrow to draw the key hint whole.
- **Not read.** Kimi Code's question, plan and folder trust dialogs stay in the terminal.
- **Recorded.** `apps/agent/tests/fixtures/kimi-2.11.0-approval.txt` (command) and `kimi-code-2.12.0-approval*.txt` (file edit; a scrolled command at 44 columns), from the real CLI in tmux with a scratch `HOME`, a throwaway key and a local stand-in model on a network-isolated sandbox. No Moonshot account or model was used.

### Dialog model and registry

Every reader returns one typed `AgentDialog` (`agentDialogModel.ts`, `readDialog(agent, screen)`): `kind` (`choice`, `multi`, `input` or `unknown`), `id` (`folder-trust`,
`bypass-permissions`, `permissions`, ...), title, body, options (label, detail, `danger`, `checked`), the row the TUI highlights, the confirming row of a check list, the text box of an
`input` dialog (`secret` for an API key, token or code), whether Esc leaves, the highest `danger`, the footer and the dialog's own rows as the terminal draws them. It draws
nothing: a container (the dialog card now, the dock that replaces the composer next) renders it. `keysFor(dialog, index)` is the exact keys that choose an option (the arrows that
move the highlight, then Enter), `toggleKeys` ticks a check box (move, then Space) and `submitKeys` confirms the set; a dialog of any other kind has no keys.

- **Danger is data** (`rules` in `agentDialogModel.ts`): `dangerous` for Bypass Permissions "Yes, I accept", Codex Full Access, "Use this and all future MCP servers" and trusting a folder whose
  text says it loads `.claude/settings.json` hooks or MCP servers; `caution` for trusting a folder, using a custom API key, one MCP server, Codex's "Approve for me" and any option that keeps a
  rule ("don't ask again"). A container must ask one more tap that names the consequence for either level ([#4113](https://github.com/mihazs/lazysh/issues/4113); today's card does it only for an option that keeps a rule) and must never draw the TUI's highlight as its own default: Codex highlights "Trust and continue"
  by default, and the registry test fails if a vendor ever highlights a `dangerous` row.
- **Nothing is hidden.** A dialog no reader takes exactly (tabs, a search box, a table, a footer that was not recorded, a login code) is `unknown` and keeps the terminal's own text (or the last
  rows of the screen) for a native read-only state without a Terminal handoff; it has no keys and no rows to answer from.
- **Registry and drift guard.** `src/test/agentDialogFixtures.ts` lists every recorded screen in `src/test/agentDialogs` with the agent and version that drew it and the model the reader must return
  (`unregistered` and `missing` fail the test for a screen without an entry or an entry without a screen), so a vendor redraw or a new recorded screen fails a test before a card disappears.
  Redact a recorded screen (no tokens, e-mails or home paths) before it is committed.

| Agent (version) | Dialog | Model | Danger | Native card |
| --- | --- | --- | --- | --- |
| Claude Code 2.1.326 | Text style (theme), `/theme` | choice | none | yes |
| Claude Code 2.1.326 | Login method (first run, `/login`) | unknown (no Enter footer) | none | terminal text |
| Claude Code 2.1.326 | Folder trust (with the hooks and MCP wording) | choice `folder-trust` | dangerous | yes |
| Claude Code 2.1.326 | Project MCP approval, one server | choice `mcp-approval` | dangerous (all future) | yes |
| Claude Code 2.1.326 | Project MCP approval, several servers | multi `mcp-approval` | caution | model only, terminal |
| Claude Code 2.1.326 | Custom API key approval | choice `api-key` | caution | yes |
| Claude Code 2.1.326 | Bypass Permissions warning | choice `bypass-permissions` | dangerous | yes |
| Claude Code 2.1.326 | `/model`, `/resume`, `/rewind`, `/export` | choice | none | yes |
| Claude Code 2.1.326 | `/add-dir` | input (path) | none | model only, terminal |
| Claude Code 2.1.326 | `/hooks` (the hooks and `All events`; the event is the detail of each hook), `/release-notes` (`Show all` and the versions of the window) | choice `hooks`, `release-notes` | none | yes: arrows and Enter open the row's read-only view |
| Claude Code 2.1.326 and 2.1.354 | `/install-github-app` (warnings, repository, app installation, workflows, last check) | choice, input and multi `github-app` | `caution` on the choice that writes to the repository | yes |
| Claude Code 2.1.326 | `/memory` (file list) | choice `memory` | none | yes: arrows and Enter open the selected file; the focused Auto-memory toggle has its own guarded Space action |
| Claude Code 2.1.326 | `/config`, `/status` | unknown | none | terminal text |
| Claude Code 2.1.354 (lower-case key names in footers, wide and narrow) | Folder trust (`Trust this folder?`), project MCP approval, custom API key, Bypass Permissions, `/model`, `/theme`, `/export`, `/memory`, empty `/hooks` | same kinds as 2.1.326 | folder trust dangerous (the page says its files can run code without asking); others as 2.1.326 | yes, as 2.1.326; managed Herdr needs the updated build for the trust page |
| Claude Code 2.1.354 | `/add-dir` (a `>` path field without a box, 100 and 44 columns), and the page that asks to trust the directory | input `add-directory`; choice `add-directory-trust` | adding it dangerous | yes: **Send** while the field is empty; with text in it, its rows and Cancel |
| Claude Code 2.1.354 | `/release-notes` (now a searchable `Changelog`: the versions, and one version's notes), 100 and 44 columns | choice `release-notes`, `claude-release-notes-version` | none | yes: arrows, Enter, paging and **Back**; a search stays terminal text |
| Claude Code 2.1.326, 2.1.354 | `/permissions` | tabs `claude-permissions` | none | yes: tabs and close in tmux, rules listed, removal from the list in tmux |
| Claude Code 2.1.326, 2.1.354 | Delete allow, ask or deny rule | choice `claude-permission-delete` | caution | yes |
| Codex 0.174.0 | Sign-in pages | choice `sign-in` / unknown (link) / input (API key, secret) | none | choice yes |
| Codex 0.174.0 | Folder trust | choice `folder-trust` | caution | yes |
| Codex 0.179.0 | Hooks need review (`enter confirm · esc skip`), 100 and 40 columns | choice `hooks-review` | dangerous on Trust all | yes |
| Codex 0.180.0 | Hook table and one event's hooks (**Review hooks**, `/hooks`), 100 and 40 columns | choice `codex-hook-events`, `codex-hook-list` | dangerous on trust, caution on off | yes (`t` on tmux only) |
| Codex 0.180.0 | New-model page (`Meet GPT-6 Sol`; `enter/esc confirm · ^c quit`), 100 and 40 columns | choice `list` | none | yes, no Cancel |
| Codex (unrecorded version) | `/permissions` (Full Access) | choice `permissions` | dangerous | yes |
| Codex 0.172.0 and 0.174.0 | `/model`, reasoning level, `/review`, `/skills`, approvals | choice | none or caution | yes |
| Codex 0.174.0 and 0.175.0 | `/theme` (Select Syntax Theme, `↑` and `↓` rows, current marker, wide and narrow previews) | choice `theme` | none | yes, including browsing hidden rows |
| Codex 0.174.0 | Update available (`Update now (runs ...)`, `Skip`, `Skip until next version`; `enter continue · esc skip`), 100 and 40 columns | choice `update` | caution on Update now | yes |
| Codex 0.174.0, 0.175.0 and 0.180.0 | `/status` (Overview, Configuration, Session) | tabs `codex-status` | none | yes: arrows change the observed tab and Escape closes. On stock Herdr and Zellij the pane is read again right before the arrows and nothing is sent unless it still shows the same panel once; Zellij opens `/status` with a paste. On tmux, **Copy all** presses `c` once on the panel still on screen; Codex's copy reaches the app's terminal as an OSC 52 write, which asks **Allow this copy** in Agent view. Because tmux would hand that copy to the app's own control connection, which drops it, the host sends the new buffer on to the attached terminal. Stock Herdr and Zellij take the same **Copy all**: the pane is read again right before the `c`, and they hand Codex's OSC 52 write to the attached terminal themselves (Codex 0.180.0 on Herdr 0.9.5 at 100 and 39 columns and on Zellij 0.46.1; Zellij drops it while the Codex pane's tab is not the one on screen). Managed Herdr and rmux offer no Copy all yet ([#4783](https://github.com/mihazs/lazysh/issues/4783)). Run through the desktop app with a real Codex 0.175.0 (dummy key, no provider) at 100 and 39 columns on stock Herdr 0.9.5 and Zellij 0.45.1; The same run passed on Zellij 0.46.2 ([versions](multiplexers.md)). A custom `model_provider` (captured on 0.175.0) has no usage action in the footer and no Account on the Session tab; both are read. |
| Codex 0.174.0 | `/resume` | unknown or none | none | terminal text |
| OpenCode 2.6.7 | Permission request (Allow once, Always allow, Reject) | choice `permission`, buttons (`across`), styled read | none | yes, tmux; Always allow and a command panel of 8 rows or more stay in the terminal |
| OpenCode 2.3.2 | Update available (Skip, Update) | choice `update`, buttons (`across`), styled read | caution (Update) | yes, tmux; terminal without styles |
| OpenCode 2.3.2 | Select model, Connect an integration, Sessions, Themes, Select agent, MCP servers, Help | choice, styled read | none | yes, tmux; terminal without styles |
| OpenCode 2.3.2 | MCP servers with none configured (`No items available`) | unknown | none | terminal text |
| OpenCode 2.6.7 | Question (one choice; several questions and their review tab) | choice `question`, styled read | none | yes, tmux; multiple choice, typed answers and backends without styles stay in the terminal |
| Gemini CLI 0.72.0 | folder trust, sign-in, `/model` | choice, read-only | none | yes |
| Gemini CLI 0.72.0 | `/rewind` (the list of prompts and the restore choice) | choice `rewind`, `rewind-confirm` | caution on revert | yes |
| Cline CLI 3.0.77 | folder trust, sign-in (**Welcome to Cline**), tool approval, question (`agentDialogLiftCline.ts`) | choice, read-only | caution on Yes, I trust this folder | no |
| Grok Build 1.0.116 | `ask_user_question`, single-select (one or several questions) | choice, styled read | none | yes, tmux; terminal without styles |
| Grok Build 1.0.116 | Question with check boxes, preview, typed answer or a scrolled list | unknown | none | terminal text |
| Other Grok Build dialogs | not recorded | none | none | terminal |
| Kimi Code 2.11.0 and 2.12.0 | Tool approval (command, file write, file edit) | choice `approval` | caution on Approve for this session | yes, tmux; feedback, a scrolled or cut panel and other dialogs stay in the terminal |

### Update notices

Claude Code 2.1.354 and Gemini CLI 0.74.1 ask nothing about updates: they print a notice beside a composer that keeps working, so there is no option to
tap and no card. Recorded in a private tmux with a scratch `HOME`, a stand-in key and a local registry that announces `9.9.9` (Claude Code at 100 and 40 columns):
Claude Code's **Update available** footer (a package-manager install), its **Auto-update failed** footer (an npm install) and Gemini CLI's boxed
**update available** message with the command to run by hand. The `*-update-*` screens in `src/test/agentDialogs` keep both readers at no dialog.

Not seen in a real session: Codex's update prompt of a brew install
(macOS only; its command comes from the source of 0.180.0), any
permission dialog that needs a model call (the 401 of a throwaway key stops them), every other dialog of Gemini CLI, Grok Build's dialogs other than its question panel, and Cline's update notice. Cline's
screens were recorded from the real CLI offline against a local stand-in model with no account ([#4119](https://github.com/mihazs/lazysh/issues/4119)). They are listed on tmux, for a pane Cline's hooks
have named, so a first run that has not reported yet shows no card (an npm install runs as `node`, which does not name the pane). Nothing is sent to Cline. Cline 3.0.77 draws a
`run_commands` call with two commands over each other, and the card repeats what the screen shows. The epic is
[#4111](https://github.com/mihazs/lazysh/issues/4111).

## Recorded Grok Build run

2026-12-24 (UTC), on Linux: Grok Build 1.0.116 (`d45bc0d81417`, npm `@xai-official/grok`) in a tmux 3.8a pane, inside a container
with no network, with a scratch `HOME`, a throwaway API key and a local chat-completions stand-in for the model. No account and
no xAI service took part, so this shows what the program does and not what its service or models do
([#1842](https://github.com/mihazs/lazysh/issues/1842) stays open for that run).

Steps: save `lazysh-agent grok-config --reported-history` as `~/.grok/hooks/lazysh.json`, set `[ui] permission_mode = "ask"` and a
`[model.*]` entry for the stand-in, start `grok`, trust the folder, then run turns that plan and run a command, ask a question,
need approval, hit a failed request, `/recap`, get cancelled, start a sub-agent, `/rewind`, `/compact`, enter and leave plan mode
and run a background command.

| Observed | Result |
| --- | --- |
| Binding | The hooks ran with `TMUX_PANE`. `SessionStart` had no `transcript_path`; the first prompt did, and the pane bound |
| Conversation | Turns, thinking, tool cards with output, the plan card and the sub-agent row read back. Before this check the reader refused the file after a retried or failed request, a hook message or a recap, and at any hook run |
| State | Working, done, "Turn interrupted" (Ctrl+C) and "Turn failed" (HTTP 400) as documented; approval on `permission_prompt`. A question reported `elicitation_dialog`, which the companion ignored: now it waits for an answer |
| Send | A bracketed paste and Enter delivered one-line, multi-line and 30-line prompts byte for byte; a prompt sent during a turn was queued |
| Stop, questions, approvals | No key profile: they stay terminal-only ([why](companion.md#grok-build-in-the-agent-view)). The single-select question got one later ([Grok Build question panel](#grok-build-question-panel)), and Stop on tmux ([Stop](companion.md#grok-build-in-the-agent-view)) |
| Sub-agents | Every event of the sub-agent's own session carried `subagentType`; its permission prompt was reported for the parent |
| Length | 75 records and 45 KB for eight prompts, far inside the reader's 100,000 records and 16 MiB |

The real hook input and session log of one such run are the fixtures in
[`apps/agent/tests/fixtures/grok-real`](../apps/agent/tests/fixtures/grok-real/README.md), replayed by `apps/agent/tests/grok_hooks.rs`.

2026-12-29 (UTC), same Grok Build, companion built from 2.64.0: a second run in a `bwrap` sandbox with no network, a scratch
`HOME`, a throwaway key and a model endpoint on a closed port, so no turn ever finished.

- Managed setup: `lazysh-agent hooks status --agent grok`, then `hooks install` with its plan, wrote `~/.grok/hooks/lazysh.json`.
  Grok Build loaded it in a tmux pane, and the first prompt reported the pane (`%0`) as working.
- Zellij 0.46.1, with `TMUX` and `TMUX_PANE` unset: the same hooks reported pane `zellij:zj:0` as working, and `reported-history`
  returned that session's `updates.jsonl`.

## Schedule the dialog drift check on a development host

Use a systemd user timer on a Linux development host with a dedicated checkout
(`bun install` once). The service below runs in the default isolated mode: each agent gets a
temporary home seeded past onboarding, a throwaway key and a model endpoint on a closed
port, and `unshare --net` leaves the whole run without a network. A slash command that lands in
the composer therefore reaches no model. A dialog that depends on a signed-in account can still
differ; to exercise your own profiles, drop `unshare --map-current-user --net` and add
`-- --authenticated` to `ExecStart`, which can spend your account. Verify the manual check first.
If a dialog is already open when the agent starts, the check types nothing and reports
`FAIL start`.

Save this service as `~/.config/systemd/user/lazysh-agent-dialog-drift.service`. Set
`WorkingDirectory` to the dedicated checkout. Set `PATH` to the directories containing
Bun, tmux, Claude Code and Codex. Environment settings of the user manager do not reach the agents unless
you pass `--authenticated`.

```ini
[Unit]
Description=Check lazysh agent dialogs for drift

[Service]
Type=oneshot
WorkingDirectory=%h/dev/lazysh-dialog-check
Environment=PATH=%h/.local/bin:%h/.bun/bin:/usr/local/bin:/usr/bin
ExecStartPre=/bin/sh -ec 'command -v bun >/dev/null; command -v tmux >/dev/null; claude --version >/dev/null; codex --version >/dev/null'
ExecStart=/usr/bin/unshare --map-current-user --net /usr/bin/env bun run --cwd apps/client agent-dialogs:check
```

Save this timer as `~/.config/systemd/user/lazysh-agent-dialog-drift.timer`.

```ini
[Unit]
Description=Check lazysh agent dialogs daily

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
```

Run the service once and read its version and dialog summary in the user journal.
Keep the service in check-only mode to avoid writing screen captures. A nonzero
exit is recorded as a failed service and has no effect on PR checks.

```sh
systemctl --user daemon-reload
systemctl --user start lazysh-agent-dialog-drift.service
journalctl --user -u lazysh-agent-dialog-drift.service -n 30
systemctl --user enable --now lazysh-agent-dialog-drift.timer
```

## Security and privacy

- Terminal output never grants authority. A screen lift is display-only until its
  agent profile reaches the interactive tier: a fixture corpus, a keystroke recipe,
  read-back checks and a maintainer's live verification. Detectors return nothing
  unless certain.
- The guarded input contract stays closed. New inputs (`select`, `interrupt`) are
  bounded, reviewed kinds; there is still no arbitrary key sequence.
- Hook and protocol data identify sessions and set state. They never trigger input.
- Approvals keep the existing guarantees: exact id, hash, session and pane, expiry,
  one winner, full tool input displayed before a decision. Protocol-based approvals
  carry the same checks.
- Transcript and session paths reported by agents are resolved on the companion and
  confined to the agent's data roots. The client receives opaque references.
- Protocol endpoints (Codex daemon socket, OpenCode service) are reached on the host
  over the existing SSH connection, loopback only, with the service's own
  credentials read on the host. lazysh never exposes them publicly or stores them on
  the client.
- No third-party relay, provider account or API key is used. Notifications never
  contain command text or tool input.

## Test strategy

Tests assert behaviour, not source text.

- **Companion**: format fixtures per agent for schema 2 entries, tool kinds and
  pending items; watch-stream ordering, upserts and `gen` rebuilds; path containment.
- **Client Vitest**: model reducers (upserts, folding, source ranking, receipts,
  stale revisions) and rendering of every part and card.
  `AgentParity.test.tsx` is the card checklist: every kind of the `Card` schema needs a
  row, a card in the companion-generated fixtures and a component that draws it with its
  title, so a new kind fails the type check and then the tests until all three exist.
- **Playwright, phone (390×844) and desktop (1280×800)**: switch, remember, Both
  layout, timeline, dock, composer and fallbacks against a mocked companion.
- **Native Linux** (`native-e2e`, real OpenSSH, tmux and guarded Herdr): a fixture
  agent that draws a TUI in a real pane and writes a real transcript.
  `ssh::tmux_jump_fixture::agent_session` (CI step "Run a scripted agent session",
  tmux 3.4) is the first part: a bash stand-in TUI
  (`apps/client/src-tauri/src/tmux_agent_session_agent.sh`) runs in a real tmux pane
  behind an owned OpenSSH server and writes Claude Code format records. The test
  sends only the guarded inputs the Agent view sends (`send`, `select`, `cycle_mode`,
  `send_long`, `request_stop`) and asserts that the pane's process received each
  exactly once and in order (a replayed operation reaches the pane nowhere), that the
  mode read-back names the mode the pane drew, and that the real `lazysh-agent
  transcript` reads the same records back as messages, a question card and a
  background command that goes from `running` to `done`. The agent also runs its
  real `PermissionRequest` hook through `lazysh-agent approval-request`; the client lists
  the request over the same SSH session, a decision naming another pane is refused, the
  exact one releases the agent once and a second decision fails. A background sub-agent and a
  dynamic workflow are written the way Claude Code 2.1 does (`subagents/agent-*.jsonl` with its meta
  file, `workflows/wf_*.json` and its journal): the companion lists each as running with the child
  file or the agent tree, the child opens as a conversation of its own, and both end by
  themselves. The WebView-level run is `apps/client/native-e2e/agentViewReportingAgent.spec.ts`
  (`bun run test:native-gui`, Xvfb and `tauri-driver`): the same stand-in, started with a fifth
  argument, also runs the real companion's `ingest --reported-history` hook with its pane's
  `TMUX_PANE` on each lifecycle event, shows each submitted prompt in its pane and logs every key it
  reads, in an owned OpenSSH server that also holds the companion and a real tmux (the pinned 3.4 in
  CI). It covers co-existence cases 1 to 3 below on tmux: the view binds from the hook report; a
  Terminal, Agent, Terminal round trip while a `hold ...` turn runs keeps the terminal node, the
  pane (id, PID, tty, scrollback, cursor), the one tmux client and the agent's key log; a prompt
  sent from the composer reaches the pane once (one submission, its bytes and one Enter) and becomes
  a turn; a prompt typed in the terminal becomes a turn within 5 s while **Both** shows the two
  views (the window is 1500 px wide because the sessions list takes 300 px of the 1100 px Both
  needs). The same three cases run in `agentViewHerdrAgent.spec.ts` against a real guarded Herdr
  (`LAZYSH_TEST_HERDR`): the stand-in runs in the focused pane under a process named `claude`
  (Herdr detects an agent by that name), prints enough output first for the pane to have scrollback,
  and draws `esc to interrupt` on its mode line while a `hold ...` turn runs, which Herdr's own
  Claude detection reads as working. The fixture reports the session with
  `herdr pane report-agent-session --source herdr:claude` once Herdr detects the process, and the
  transcript sits where `lazysh-agent herdr-conversation` resolves that id
  (`$HOME/.claude/projects/<folder>/<id>.jsonl`), so the Agent view links the focused pane's
  conversation by itself and its composer binds to the guarded pane with no confirmation step. The
  round trip keeps the terminal node, the pane (id, terminal, tab, scrollback length), the one SSH
  connection (the sshd side's socket, to the inode), the agent's key log and the fixture's original
  receiver pane, which stays empty; the prompt sent from the composer reaches the pane once (one
  submission, its bytes and one Enter) and shows once in it; the prompt typed in the terminal
  becomes a turn in **Both** within 5 s (about 0.2 s measured). `agentViewOpenCodeAgent.spec.ts`
  runs the same three cases for OpenCode in a real tmux pane. The stand-in, started with the value
  `opencode`, writes what OpenCode 2.2 writes instead of a transcript file (its database under
  `$XDG_DATA_HOME/opencode`: a `session_v2` row, a `session_message` row per message with the
  assistant's parts inline, and `session_inbox`, written with `sqlite3`, which `native-linux`
  installs) and reports only `session.status` (busy while a turn runs, idle before and after)
  through the real companion's `ingest --agent opencode` with its pane's `TMUX_PANE`. The view
  binds the way it does for a real OpenCode pane: the pane's report names a session, the
  companion's discovery of the database finds it, and the conversation is read from the database.
  The round trip keeps the terminal node, the pane, the one tmux client and the key log, as above. A
  prompt sent from the composer reaches the pane once in the form OpenCode takes (the key log is
  Escape, the prompt's bytes, Escape, Enter: one bracketed paste and Enter, not a burst of keys),
  shows once in the pane and becomes a turn; a prompt typed in the terminal becomes a turn in
  **Both** within 5 s over the 2 s polling OpenCode has today (no live stream yet; 1.7 s measured). The three
  specs share their cases (`agentViewScenarios.ts`) and differ only in the multiplexer and the
  agent (`reportingAgent.ts`). The agents are stand-ins, not Claude Code or OpenCode (no real
  OpenCode runs in CI, which does not have the binary; its own screen, dialogs and database writes
  are not reproduced), and Herdr's state for the Herdr one comes from the drawn hint, not from
  Claude's own hooks: provider behaviour, macOS, Windows and Android are not covered by these
  specs. The Android instrumentation cases are below.
- **Android** (`NativeWorkspaceTest`): the same fixture over the real UI whenever
  native input, back navigation, IME or attachments are involved. `ownedTmuxAgentViewThroughRealUi`
  (`native-android-tmux`, host test `actual Android Agent view follows a reporting agent pane ...`)
  runs the stand-in in window `alpha` of the owned pinned tmux server, with the real companion beside
  it, and drives only the packaged UI on a phone-sized window: a prompt typed through the terminal's
  soft-keyboard input starts a `hold ...` turn; Terminal, Agent, Terminal and Agent again keep the one
  xterm node (marked in the DOM) and its scroll height while the view shows the running turn and
  **Working**; a prompt sent from the Agent view composer becomes a turn and ends the held one;
  Android Back from the bound Agent view shows the same node and the prompt once; a second typed
  prompt becomes a turn within 5 s of showing the Agent view (a phone has no **Both**, so the view is
  shown after typing, not beside it). Last, the Claude-style stand-in gets a picture picked in the
  system file picker from **Add attachment**. The host then reads the stand-in's own log and key log: each
  of the prompts (the fourth naming the uploaded file, whose bytes must match) logged once and in order, no key other than the prompts (so none from any
  view switch), the pane showing each prompt once, one display client attached and detached, and
  the original server and pane processes alive throughout. The pane identity, scrollback length and
  cursor are not sampled at the moment of the switch on Android, as the native Linux case does.
  `ownedTmuxAgentSessionThroughRealUi` answers, approves and stops from the view, then switches to
  Terminal and back: the pane shows the stopped turn and receives one Escape. It then sends
  `change notes` and reads the turn's diff counts, the command's exit code and the plan chip.
  `ownedTmuxOpenCodeAgentViewThroughRealUi` uses the same packaged flow (without the picture) with the OpenCode
  stand-in and its SQLite database. The host requires a single bracketed paste and Enter from
  the composer and plain keys for both typed prompts. Both stand-ins passed the host readback
  on tmux 3.8. The packaged OpenCode case also passed on a private API 36 x86_64 emulator
  with a real OpenSSH host and tmux 3.8 (2026-12-10); hosted main and physical-device acceptance remain pending.
- **Co-existence cases, required in every slice**:
  1. Switch Terminal → Agent → Terminal while a turn is running; the connection id,
     PTY and scrollback length are unchanged and no bytes were written by the switch.
  2. Send a prompt or answer from the Agent view; the terminal shows exactly that
     input once and the TUI state that results (dialog closed, turn running).
  3. Type or answer in the terminal; the Agent view shows the new turn or marks the
     pending item as answered in the terminal.
  4. Reopen the session; the remembered view is restored, and a new session opens
     in Terminal.
  5. On desktop **Both**, the two views update together during a turn.
- Every new row lands in the [parity matrix](reference/parity-matrix.md) "Native
  chat" section with its evidence.

## Out of scope

- Launching agents in headless, SDK, stream-json or ACP mode to drive the Agent
  view. These run a separate process and would break the co-existence contract.
- Claude Code channels and peer-message sockets as an input path.
- Rewind, fork and resume-into-a-new-session logic of lazysh. The agent's own `/rewind` and `/resume` lists are shown and answered as list dialogs; lazysh adds no fork or resume of its own.
- Line-comment review of diffs sent back as prompts.
- Pixel-level re-rendering of arbitrary TUI screens. Anything the model cannot
  represent stays in the terminal.
- Syncing the chosen view between devices.

## References

[Agent view parity](reference/agent-view-parity.md) lists every screen element of Claude Code and
Codex against the reference apps and the open gaps.

Interaction patterns were studied from public projects and documentation (Collie,
Warp, herdr-app, Orca, and the Claude Code, Codex, OpenCode and Agent Client Protocol
docs). lazysh re-implements behaviour only; it copies no code, assets, names or UI
copy from them.

## Gemini CLI on Herdr

A Gemini CLI pane has no session Herdr can name, and the managed guard proves a pane by that session, so stock and managed
Herdr take the same path. Before every key the host checks three things: the pane is still the same terminal, a foreground
process of it is Gemini CLI (`herdr pane process-info`), and the newest companion report naming the pane is this session's,
has not ended and its process is not known to be gone (`processGone`, Linux hosts only). Keys go through `herdr pane`
commands. A message is one bracketed paste, then Enter as a second call, because Gemini CLI reads an Enter that arrives with
the text as a new line. While the report says a dialog waits, no message or draft is written; dialogs other than the two `/rewind` pages are answered in the
terminal. The screen read is `herdr pane read`.

Limits:

- Gemini CLI reports from its first prompt, so a session with no prompt yet is not followed.
- Gemini CLI 0.72.0 runs no hook on `/resume`: until the next prompt the view keeps the session from before it, and a
  message sent then reaches the resumed one. A rewind asked then opens the resumed session's list, which the card shows
  as it is (checked with Gemini CLI 0.74.1 on Herdr 0.9.5).
- On a macOS host a Gemini CLI that was killed and started again in the same pane keeps the old report until its first
  prompt.

## Zellij input

Zellij has no guard on the host and no "destination of this terminal" to confirm, so the Agent view does
not bind to what the terminal shows. The evidence is the agent's own hook report: with the updated
companion, a hook that runs in a Zellij pane reports `zellij:<session>:<pane>` (from `ZELLIJ_SESSION_NAME`
and `ZELLIJ_PANE_ID`; `TMUX_PANE` still wins when both exist). The Agent view of a terminal attached to
that Zellij session follows the one report that names one of its panes, or lists them when several do, and
a conversation another report also claims, or one of another session, gets no input.

Claude Code, Codex and Gemini CLI panes take input. Gemini CLI's message is a bracketed `paste` and then, after a
pause, Enter: it reads an Enter that arrives with the text as a new line.

Send and Stop go through `zellij_agent_input`, one host call each, with the pane and the agent as typed
fields (no key path and no free text besides the prompt). The host lists the session's panes as JSON and
refuses (`stale`, nothing sent) unless the pane is a live terminal pane whose foreground command is the
agent, so a prompt is never typed at a shell. A line is typed with `write-chars --pane-id terminal_N` and
Enter is the byte 13; text with a line break or tab goes in as one bracketed `paste`; Stop is the byte 27.
The first write failing is a plain refusal; a failure after it, or a lost connection, reads as unconfirmed
and is never resent. The listing and the write are separate host calls, so a pane replaced between them is
the one window left open, as for stock Herdr; Zellij's CLI has no atomic check. Zellij also accepts a write
to a pane that was closed in that window, with exit 0, so the panes are listed once more after the last
write: a pane that is no longer listed live reads as unconfirmed and the draft stays. That includes a
message that itself closes the agent's pane, such as `/exit` in a pane that closes with its command.

A dialog the followed agent has open (Claude Code's or Codex's list dialogs, an AskUserQuestion, a Codex question) is answered from the
Agent view like on tmux and Herdr. The host reads the agent's own pane with `zellij action dump-screen --ansi --pane-id` (`zellij_agent_screen`, which keeps the rows and which text is faint, and reads again without `--ansi` when Zellij refuses it;
the terminal shows Zellij's composite screen, so its buffer is not what the dialog card reads), only while the report names the agent as not
working (or, for Claude Code, a `working` report has not moved for 10 seconds, when only a question
is shown, as drawn and without input, because the report may be stale), and the answer is the keys a person presses sent with `zellij action send-keys --pane-id`: a digit, Up, Down and Enter, which Zellij
encodes for the cursor-key mode of that pane, or one typed line and its Enter. The pane is listed and proven to run the agent before every
call, the card reads the screen again between the arrows and Enter, and the report must still name the same session in the same pane.

Limits: a prompt is at most 4,096 bytes (no long paste), the mode key stays in the terminal, a permission request is answered in the dock
only when its pane is named exactly (see [approvals](approvals.md#in-the-agent-view)), and the pane test reads only the first two words
of the pane's command line. A
stale report of an agent that has since exited leaves a shell in its pane, which the foreground check
refuses. rmux (Limited until its confirmed input is verified, #1675) and a plain shell or local session other than a
terminal **New agent** launched on a Linux host (see [Plain session proof](chat-terminal-input.md#plain-session-pty-proof))
keep the native draft without enabling Send until foreground identity can be proven.

**Prompts above 4,096 bytes ([#4604](https://github.com/mihazs/lazysh/issues/4604)).** Measured on Linux x86_64 with the
pinned 0.45.1 release and with 0.46.1, each on its own server (private `HOME`, config, runtime and socket directories) and a
raw-mode fixture pane with bracketed paste on:

- `action paste` takes its text only as one argument, with no stdin or file form. 131,071 bytes arrive byte-exact; 131,072 fail
  with `E2BIG` before Zellij runs.
- One `PasteAction` message on the session socket (client-server contract 1, length-prefixed protobuf) delivered 70,008,
  1,200,024 and 4,000,008 bytes of multiline Unicode once and byte-exact inside one pair of paste markers. For the 4 MB paste
  0.46.1 answered that the action did not complete within 1 s although every byte arrived, so the reply is no receipt.
- A closed or unknown pane id is accepted without an error (`paste` and `write` exit 0) and no other pane receives anything.
  Success from Zellij does not prove delivery, so lazysh lists the panes again after the last write
  ([#5506](https://github.com/mihazs/lazysh/issues/5506)).
- Neither the CLI nor that message compares the pane's state and writes in one step.

So the socket can carry a large prompt, but it is Zellij's internal protocol rather than its CLI, and it leaves the gap
between the editor check and the write open. Not measured: a real Claude Code or Codex taking such a paste and the Enter after
it. Zellij keeps the 4,096 byte send, and a longer draft stays in the composer.

## Terminals lazysh starts

A terminal with no multiplexer has no pane to name, so a hook report from it carries no pane identity. For a
terminal that lazysh starts itself, the companion reads one more variable: when `LAZYSH_TERMINAL` holds exactly 32
lowercase hexadecimal characters, `lazysh-agent hook` reports `lazysh:<id>` as the pane identity. A value of any
other shape is ignored and the report carries no identity; the hook never fails over it. The identity comes last:
`TMUX_PANE` wins, then Zellij's session and pane, so a multiplexer started inside such a terminal still names its own
panes. The id is a random launch identifier, not a secret and not input authority.

**New agent** in a session with no multiplexer exports it ([#1684](https://github.com/mihazs/lazysh/issues/1684)) and the
Agent view of the new terminal binds the one report whose pane identity is `lazysh:<id>` for the identifier it
launched (the same ambiguity rule as tmux: two reports on one identity bind nothing, and a different identifier is never
this terminal's). A plain shell that lazysh did not launch is matched by its terminal instead
([Plain session proof](chat-terminal-input.md#plain-session-pty-proof)). A companion that predates the identity reports none for these terminals, and a client that predates
the binding reads `lazysh:<id>` like any other identity it does not know (neither tmux nor Zellij) and binds nothing by
it, so the manual picker stays. The Agent view of that terminal never matches by folder or agent name: two agents can
run in one folder.
