# @lazysh/client

## 2.74.0

### Minor Changes

- feat(agents): rewind a Grok Build conversation from the Agent view on tmux

  <details><summary>Details</summary>

  **Rewind to an earlier message** and **Edit and resend from here** open Grok Build's own `/rewind` list on an idle agent with an empty box, and highlight the chosen prompt when the list shows it. Choosing and confirming stay your taps; the returned prompt appears in the composer to edit and send. Files are not restored.

  </details>
- feat(agents): answer Codex's new-model page from the Agent view when an agent starts

  <details><summary>Details</summary>

  The page was read-only. It offers no Cancel, because Esc there takes the highlighted choice.

  </details>
- feat(agents): send from the Agent view to an agent typed into a plain shell

  <details><summary>Details</summary>

  With no tmux, Zellij or Herdr, type Claude Code or Codex into an SSH or local shell on a Linux host and the Agent view
  opens its conversation and sends your message to that terminal, after the host proves the agent is in its foreground. Needs
  the new companion. Claude Code appears after its first message typed in the terminal; `claude -p` and `codex exec` runs
  get no input. Plain Mosh and ET shells are not covered.

  </details>
- feat(agents): step through multi-value Claude Config settings in the Agent view

  <details><summary>Details</summary>

  On Claude Code 2.1.354, settings such as **Default permission mode** or **Editor mode** have **Previous value** and
  **Next value** buttons in the Claude Settings card; they were read-only before. Claude Code saves the change at once. A
  narrow managed Herdr pane also keeps the card while the keyboard is on such a setting.

  </details>

### Patch Changes

- fix(agents): confirm long, multi-line and tabbed prompts that Claude Code records rewritten

  <details><summary>Details</summary>

  A first prompt for a new Claude Code, or a long prompt, could be delivered and still stay in the composer as not confirmed. Claude Code wraps a long paste, turns tabs into four spaces and drops trailing whitespace; the app now sends the text the way Claude Code records it and recognizes the wrapper. Needs the updated companion on the host.

  </details>
- fix(agents): keep a long paste whole in the dictation draft and preview comment

  <details><summary>Details</summary>

  Both boxes cut a longer paste without saying so, so the cut text could be staged into the prompt. The whole text now stays. A dictation draft over 65,536 characters says why and cannot be staged, and a preview comment over 4,000 characters is refused when you stage it.

  </details>
- fix(notifications): say in the system notification whether a turn failed or waits for you

  <details><summary>Details</summary>

  A system notification raised from a host's event journal showed only the agent and project, so a failed turn, an approval and a question looked the same. It now names the reason before the project. A plain attention report is unchanged.

  </details>
- fix(agents): keep a new agent's message box while another program holds its pane

  <details><summary>Details</summary>

  In a freshly started Claude Code or Codex pane on tmux, the Agent view's message box kept losing focus and caret after the agent's first report if another program, such as an external editor, took the pane for a moment.

  </details>
- fix(windows): show a Windows host's command errors as plain text, without PowerShell CLIXML

  <details><summary>Details</summary>

  A missing companion on a Windows SSH host now reads `lazysh-agent: command not found` instead of
  the `#< CLIXML` stream with its "Preparing modules for first use" records.

  </details>
- fix(terminal): keep an ended agent's draft out of the shell that reuses its pane

  <details><summary>Details</summary>

  The Terminal composer shares the Agent draft only while the reported session still runs: a report that
  ended, or whose process is gone, leaves the terminal with its own draft. The draft stays stored with its
  conversation.

  </details>
- fix(ui): let the theme QR scan open the camera in the Linux desktop app

  <details><summary>Details</summary>

  **Scan QR with camera** failed with a camera error on Linux. The app's own window now gets the camera when you start a scan; preview pages shown from a host still cannot ask for it.

  </details>
- fix(agents): send the first prompt to an agent typed into a shell on a macOS tmux host

  <details><summary>Details</summary>

  Claude Code or Codex typed at a shell prompt in a tmux pane of a Mac, with nothing reported yet, now gets the message box and its
  one first prompt, as it already did on Linux hosts. No setting changes.

  </details>

## 2.73.0

### Minor Changes

- feat(agents): edit and send the prompt a Kimi Code rewind puts back from the Agent view

  <details><summary>Details</summary>

  In a tmux pane, a draft in Kimi Code's input box shows in a field with Send to terminal. Drafts starting with `!`, or over 10 lines or 1000 characters, stay in the terminal.

  </details>
- feat(agents): approve or reject a Kimi Code tool call from the Agent view on tmux

  <details><summary>Details</summary>

  A Kimi Code approval (run a command, write or edit a file) is now a card with Approve once, Approve for this session (second
  tap) and Reject. Reject with feedback, a panel that scrolls or cuts a line, and Kimi Code's other dialogs stay in the
  terminal. Also fixes **Rewind to an earlier message** not being offered for Kimi Code 2.11.0 and later, whose process is
  named `kimi-code`.

  </details>
- feat(agents): copy Codex Session status from the Agent view on Herdr and Zellij

  <details><summary>Details</summary>

  **Copy all** on the Session status card now also works on stock Herdr and Zellij, behind the same clipboard permission as on tmux. On Zellij the Codex pane's tab must be the one on screen. Managed Herdr and rmux do not offer it yet.

  </details>
- feat(agents): show Qwen Code's approval mode in the Agent view header

  <details><summary>Details</summary>

  The read-only Qwen Code view shows the mode the session records (Default, Plan mode, auto-edit, Auto or yolo). A change made with Shift+Tab or `/approval-mode` shows with the next prompt. Needs the updated companion on the host; an older one shows no chip.

  </details>
- feat(agents): rewind a Gemini CLI conversation on Zellij and Herdr from the Agent view

  <details><summary>Details</summary>

  **Rewind to an earlier message** and **Edit and resend from here** now work there, and the returned prompt can be edited and sent. A Gemini CLI pane on Zellij also takes messages and Stop from the Agent view.

  </details>
- feat(agents): resume a session from Codex's /resume list in the Agent view

  <details><summary>Details</summary>

  The table `/resume` opens is now a card of sessions: tap one to resume it, page with **More sessions above** and **below**, or close the list. Before, it was shown read-only.

  </details>
- feat(agents): remove Claude Code permission rules from the Agent view

  <details><summary>Details</summary>

  On tmux, the `/permissions` card lists the rules of its Allow, Ask and Deny tabs
  with a Remove button each. It opens Claude Code's own delete page, which is now a
  card on Claude Code 2.1.326 and 2.1.354; confirming it takes a second tap.

  </details>

### Patch Changes

- fix(agents): keep the agent's input box in step after a pause at a space or new line

  <details><summary>Details</summary>

  A draft paused on a trailing space or line break is no longer refused as other text in the box, and Send is not held for it.

  </details>
- fix(agents): label a file Kimi Code creates as created in the Agent view

  <details><summary>Details</summary>

  The Agent view showed a new file written by Kimi Code as edited. Update the companion on the host to get the fix.

  </details>
- fix(devices): refuse an Android screenshot touch after the device rotated or changed its screen size

  <details><summary>Details</summary>

  A tap or swipe on a captured screen now carries that screen's size. When the display changed since the
  capture, nothing is touched and input waits for a new capture. Each gesture reads the display size
  first, so it takes a little longer. A host with an older companion keeps the previous behavior.

  </details>
- fix(voice): let dictation open the microphone in the Linux desktop app

  <details><summary>Details</summary>

  **Record speech** failed with a permission error on Linux, so no dictation engine could record there. The app's own window now gets the microphone when you start a recording; preview pages shown from a host still cannot ask for it.

  </details>
- fix(accessibility): scroll the downloadable font licence with the keyboard

  <details><summary>Details</summary>

  The licence text under Preferences, Appearance now takes keyboard focus, so it can be read without a pointer.

  </details>
- fix(agents): keep Send usable when the agent in a managed Herdr pane is replaced before its first report

  <details><summary>Details</summary>

  If the agent process was replaced while the app stayed open on the new-agent message box, the earlier first prompt no longer moves to the new conversation and no longer blocks Send there.

  </details>
- fix(agents): show a failed Grok Build command as failed in the conversation

  <details><summary>Details</summary>

  A command that exited non-zero now draws a failed card with its exit code, as does any other call Grok Build records as failed. Update both the app and the companion.

  </details>

## 2.72.0

### Minor Changes

- feat(agents): list running Copilot CLI sessions that have no hook reports

  <details><summary>Details</summary>

  On Linux hosts, a GitHub Copilot CLI session started in a terminal now appears on the Agents page without hooks, shows
  when it waits for an approval or an answer, and goes away when its process exits. These rows are listed unless
  Transcript discovery is off and offer no terminal input.

  </details>
- feat(agents): answer Codex approvals and questions from the Agent view through its app-server daemon

  <details><summary>Details</summary>

  When the Codex terminal uses the Codex app-server daemon, the Agent view shows the command or file change it wants approved, or the question it asks, and answers that exact request without typing into the terminal, on tmux, Herdr and Zellij. A request already answered or changed is refused, and Stop on the card interrupts that turn. It needs a host companion from this release on Linux or macOS. Without the daemon nothing changes.

  </details>

### Patch Changes

- fix(gestures): move between all Herdr panes with the two-finger up and down swipes

  <details><summary>Details</summary>

  In Herdr, next and previous pane now send the prefix with Tab and Shift+Tab (Herdr's pane cycling) instead of l and h. They used to move only right and left, so a top and bottom split could not be crossed.

  </details>
- fix(agents): say that adding context to a Claude summary needs tmux 3.5 or later

  <details><summary>Details</summary>

  On an older host the refusal asked you to confirm the terminal destination again. Nothing is written there, as before.

  </details>
- fix(agents): Copy all on the Codex status card asks for the clipboard once on tmux 3.4 and later
- fix(agents): show a long first prompt kept by New agent when the new agent has already reported

  <details><summary>Details</summary>

  On tmux, the kept text now reaches the message box when Claude Code or Codex reports before the Agent view sees the new
  pane. It was only listed under New agent before. Nothing is sent until you press Send.

  </details>

## 2.71.1

### Patch Changes

- fix(desktop): local terminals show large output without stalling ([#5777](https://github.com/mihazs/lazysh/pull/5777))

  <details><summary>Details</summary>

  Output from a local terminal was handed on about one small read every 10 ms when it arrived faster than it was drawn,
  most visibly on macOS.

  </details>
- fix(android): drop a letter from the native keyboard editor after an armed Ctrl or Alt rewrites it

  <details><summary>Details</summary>

  On the native terminal engine the keyboard no longer keeps the typed letter, so a later Backspace or correction cannot erase text that the shell never received from it.

  </details>
- fix(tmux): keep tab navigation working when one tmux read waits behind a slow one

  <details><summary>Details</summary>

  On a slow link a tmux read that waited its turn could end the control connection, leaving the tab strip stale and Jump To unavailable until the terminal was attached again.

  </details>

## 2.71.0

### Minor Changes

- feat(agents): copy Codex Session status from the Agent view on tmux ([#5525](https://github.com/mihazs/lazysh/pull/5525))

  <details><summary>Details</summary>

  The Session status card has a new **Copy all** button. The copy asks for your permission in Agent view before it reaches this device's clipboard, as any clipboard request from a terminal program now does. The card is also recognized for Codex signed in with an API key. Herdr, Zellij and rmux do not offer Copy all yet.

  </details>
- feat(agents): send from the Agent view to an agent New agent started without a multiplexer ([#5353](https://github.com/mihazs/lazysh/pull/5353))

  <details><summary>Details</summary>

  Over SSH and in local sessions on a Linux host, Claude Code and Codex prompts now go to the agent's own terminal once the
  host proves the agent is in its foreground. Otherwise nothing is sent and the draft is kept. Agents typed into a shell by
  hand still have no Send.

  </details>
- feat(approvals): the host also records the approval dialogs you answer from the Agent view ([#5767](https://github.com/mihazs/lazysh/pull/5767))

  <details><summary>Details</summary>

  `lazysh-agent approval-history` now lists the Codex, OpenCode permission and Claude Code plan approvals answered from the dialog card (allow or deny), without the prompt's text. Update the companion on the host to get these entries.

  </details>
- feat(agents): search Claude Config, open its lists and switch Stats views in Agent view ([#5541](https://github.com/mihazs/lazysh/pull/5541))

  <details><summary>Details</summary>

  On tmux, the Claude Settings card types a query into Claude Code's own Config search box and cycles the Stats date range. Config rows that open a list have a button, with Back to return, and Stats offers Overview and Models. Narrow and short panes of Claude Code 2.1.354 keep their controls, where they were read-only or disabled before. Managed Herdr gets the switches and lists on wide panes, but not the Stats views or typing.

  </details>
- feat(agents): send prompts over 64 KiB to Gemini CLI and Grok Build on tmux ([#5523](https://github.com/mihazs/lazysh/pull/5523))

  <details><summary>Details</summary>

  As with Claude Code and Codex, the draft is staged, pasted once into the agent's empty input box and kept in the app until the conversation shows the exact text. It needs tmux 3.8 or later and an updated host companion. Gemini CLI drafts with whitespace at the start or end, and Grok Build drafts with tabs, stay in the app with an explanation, because those agents would change them.

  </details>
- feat(rex): bind agent reports and approvals on a Linux host to the exact Rex block they come from ([#5750](https://github.com/mihazs/lazysh/pull/5750))

  <details><summary>Details</summary>

  A permission request from an agent in a Rex block now names that block, and a notification tap goes to the tab attached to it. A hook in a block no longer reports the Herdr pane or launched terminal that the Rex server was started from. Update the app and the host companion together. The Agent view does not follow an agent on a Rex tab yet, and there is no agent input there.

  </details>
- feat(agents): switch model and effort of an idle Kimi Code or Pi session from the Agent view ([#5580](https://github.com/mihazs/lazysh/pull/5580))

  <details><summary>Details</summary>

  In a tmux, Zellij or Herdr pane, the model chip now appears for an idle Kimi Code or Pi session with no hook setup.
  The choice applies to that session only and leaves the saved default alone. A running turn, an approval or a draft
  refuses the change. Update the companion on the host to use it.

  </details>
- feat(rmux): answer Codex follow-up questions in the Agent view on rmux ([#5520](https://github.com/mihazs/lazysh/pull/5520))

  <details><summary>Details</summary>

  On a bound rmux 0.11 display you can open Codex's queued question, pick a choice, type your own answer, move between questions or skip one without leaving the Agent view. Other Codex and Claude dialogs stay held there, with your draft kept.

  </details>
- feat(agents): rewind a Gemini CLI conversation from the Agent view ([#5254](https://github.com/mihazs/lazysh/pull/5254))

  <details><summary>Details</summary>

  On tmux, **Rewind to an earlier message** and **Edit and resend from here** open Gemini's own list; you pick the prompt and what to restore there, and a choice that reverts code takes a second tap. The picked prompt comes back to the composer. A `/rewind` opened in the terminal is answered the same way, and Gemini's input box is now read in phone-wide panes.

  </details>
- feat(agents): show a Claude Code or OpenCode mode change made in the terminal at once ([#5657](https://github.com/mihazs/lazysh/pull/5657))

  <details><summary>Details</summary>

  The Agent view header now reads Claude Code's status line and OpenCode's model row from the pane, so Shift+Tab no longer
  waits for the next prompt to show.

  </details>
- feat(agents): show a failed MCP server in Grok Build conversations and Kimi Code records ([#5681](https://github.com/mihazs/lazysh/pull/5681))

  <details><summary>Details</summary>

  The Agent view names the MCP servers Grok Build recorded as failed to connect or waiting for sign-in, and the ones Kimi Code recorded as failed. A healthy startup adds nothing, and only server names leave the host. Update the app together with the host companion: an app without this change refuses a page that carries these lines. Pi, Oh My Pi, Senpi, OmO, Crush, Droid, Hermes, jcode and OpenClaw save no server state in the checked versions.

  </details>
- feat(agents): answer Claude Code 2.1.354's /add-dir and /release-notes in the Agent view ([#5734](https://github.com/mihazs/lazysh/pull/5734))

  <details><summary>Details</summary>

  The redrawn directory field takes a path while it is empty, and adding the directory asks once more before trusting it. The changelog lists versions and pages through one version's notes. Searching the notes stays read-only terminal text.

  </details>
- feat(agents): rewind a Kimi Code conversation from the Agent view ([#5488](https://github.com/mihazs/lazysh/pull/5488))

  <details><summary>Details</summary>

  In a tmux pane, Rewind to an earlier message and Edit and resend from here open Kimi Code's own `/undo` picker as a card. Choosing a prompt asks for a second tap, removes it and every later turn, and leaves it in Kimi Code's input box in the terminal to edit and send. No files are restored.

  </details>
- feat(agents): answer Grok Build's rewind panels from the Agent view ([#5481](https://github.com/mihazs/lazysh/pull/5481))

  <details><summary>Details</summary>

  With `/rewind` open in a tmux pane, the Agent view shows Grok Build's list of turns and its confirmation as buttons. "Yes, and don't ask again" takes a second tap. Grok Build rewinds the conversation only, and puts the chosen prompt back in its own message box in the terminal.

  </details>
- feat(agents): show a Qwen Code session's records in the Agent view ([#5665](https://github.com/mihazs/lazysh/pull/5665))

  <details><summary>Details</summary>

  A tmux or Zellij pane whose Qwen Code hooks report a session now shows that session's recorded prompts, replies and tool calls, read-only and labelled partial. It needs the printed `lazysh-agent qwen-config` hooks and a companion with the Qwen Code reader.

  </details>
- feat(agents): send from the Agent view on Zellij 0.46.1 and 0.46.2 ([#5600](https://github.com/mihazs/lazysh/pull/5600))

  <details><summary>Details</summary>

  The composer, Stop, agent dialogs and Codex Session status now work on these releases, not only on 0.45.1. A message is no longer reported as sent when its Zellij session has gone while two or more other sessions run.

  </details>
- feat(agents): write the Agent view draft into the Grok Build input box on tmux ([#5746](https://github.com/mihazs/lazysh/pull/5746))

  <details><summary>Details</summary>

  Text typed in the Agent view now shows in Grok Build's own box without being submitted. A draft of four or more lines or with a tab, a box that would not be read back, a recalled prompt and a box behind the focused scrollback are left to Send or the terminal.

  </details>
- feat(agents): summarize a Claude Code conversation from the Agent view's rewind ([#5515](https://github.com/mihazs/lazysh/pull/5515))

  <details><summary>Details</summary>

  On tmux, **Summarize from here** and **Summarize up to here** can now be confirmed in the Agent view, with an optional context of up to 80 characters that is read back before it is submitted, and a running or failed summary can be cancelled. On a short pane, **Show the full warning** scrolls Claude's restore page so a code restore can be confirmed. A managed Herdr pane still offers only the restores.

  </details>
- feat(agents): sign Codex in from the Agent view on managed Herdr and open its usage settings ([#5631](https://github.com/mihazs/lazysh/pull/5631))

  <details><summary>Details</summary>

  - On a managed Herdr, Codex's first-run sign-in lists can be answered and the OpenAI API key is entered in a masked field that is never kept in a draft or transcript.
  - The Codex Session status card has **Open usage settings**, which opens the ChatGPT usage page on this device.

  </details>
- feat(agents): rewind and edit an earlier OpenCode prompt from the Agent view ([#5482](https://github.com/mihazs/lazysh/pull/5482))

  <details><summary>Details</summary>

  On tmux, **Rewind to an earlier message** and **Edit and resend from here** open OpenCode's own `/timeline` and Message Actions as native cards. The app never chooses Revert: it takes one more tap that says OpenCode also restores the files changed since that message. The reverted prompt appears in the composer.

  </details>
- feat(agents): stop a running Grok Build turn from the Agent view on tmux ([#5706](https://github.com/mihazs/lazysh/pull/5706))

  <details><summary>Details</summary>

  The Agent view now shows **Request stop** while Grok Build runs a turn in tmux. It sends Ctrl+C, only while the terminal shows the
  running turn and an empty prompt box; otherwise nothing is sent and the view says so. No default changed.

  </details>
- feat(agents): show Cline approval and question dialogs in the Agent view ([#5478](https://github.com/mihazs/lazysh/pull/5478))

  <details><summary>Details</summary>

  On tmux, a Cline CLI pane that its hooks have named now lists the tool approval and question it has open, and the folder trust and sign-in screens, as read-only cards. Nothing is sent to Cline; no default changed.

  </details>

### Patch Changes

- fix(agents): say when a new managed Herdr agent already took its first prompt, and keep it after a reload ([#5588](https://github.com/mihazs/lazysh/pull/5588))

  <details><summary>Details</summary>

  A second first prompt for a new Claude Code or Codex in a managed Herdr pane is now refused before anything is staged, with a message that says why and keeps the draft. The unconfirmed prompt also follows the conversation when the agent reported while the app was closed. Both need the updated managed Herdr; an older one behaves as before.

  </details>
- fix(agents): change a Codex model from the chip while a terminal is attached, without leaving /model in the draft ([#5757](https://github.com/mihazs/lazysh/pull/5757))

  <details><summary>Details</summary>

  A Codex model or effort change was refused as if the agent were answering a prompt whenever the terminal reports its colours, and the Agent view could take the typed `/model` into the message draft. The host's companion needs this version for the first part.

  </details>
- fix(agents): show new files and shell deletes and renames in Grok Build conversations ([#5740](https://github.com/mihazs/lazysh/pull/5740))

  <details><summary>Details</summary>

  A file Grok Build created was labelled as edited, and files it deleted or renamed with a command drew no file list. The card now says created, and a command that succeeded lists the files it changed. Update both the app and the companion.

  </details>
- fix(agents): keep your unsent agent message after a reload when another window saved one first ([#5533](https://github.com/mihazs/lazysh/pull/5533))

  <details><summary>Details</summary>

  If another window already has text for the conversation your agent reports, the message box now keeps your own text, also after you reload that tab. The other draft stays under the message box, where you can open or discard it.

  </details>
- fix(agents): check an OpenCode model switch against its screen over rmux and in a plain terminal ([#5677](https://github.com/mihazs/lazysh/pull/5677))

  <details><summary>Details</summary>

  The Agent view now reads the model row under OpenCode's prompt box in these terminals too. It shows the model picked with `/models` in the TUI, and reports a switch from the app as not confirmed while the row still names another model or effort.

  </details>
- fix(agents): open a Grok Build conversation that holds a Not shown natively line ([#5678](https://github.com/mihazs/lazysh/pull/5678))

  <details><summary>Details</summary>

  The app refused the whole conversation with "Invalid transcript message." when Grok Build had recorded an update lazysh does not know.

  </details>
- fix(agents): edit and send a prompt taken from Gemini CLI's input box over tmux ([#5582](https://github.com/mihazs/lazysh/pull/5582))

  <details><summary>Details</summary>

  A prompt the composer took from that box, such as one a rewind returns, can now be edited and sent: **Send** empties the box first. A box showing ten rows of a longer draft is no longer read as the whole draft.

  </details>
- fix(agents): show an Antigravity /model pick before the next hook report ([#5762](https://github.com/mihazs/lazysh/pull/5762))

  <details><summary>Details</summary>

  On tmux, the Antigravity model badge now takes the model and effort from the footer under `agy`'s prompt box.
  A pane under about 50 columns drops them from the footer, and the badge then shows the last hook report.

  </details>
- fix(agents): offer Skip and Back on a long Codex follow-up draft ([#5628](https://github.com/mihazs/lazysh/pull/5628))

  <details><summary>Details</summary>

  A follow-up question whose draft answer takes more than one line in Codex showed only "not recognized yet". The Agent view now shows the question and the draft, with Skip and the other navigation. It still does not submit or clear that draft.

  </details>
- fix(agents): do not refuse the next Herdr request as busy right after a reply ([#5760](https://github.com/mihazs/lazysh/pull/5760))

  <details><summary>Details</summary>

  Sending to an agent in Herdr could fail as "already in progress" when the app asked again the moment the previous request answered.

  </details>
- fix(agents): send the first prompt to a Claude Code or Codex you typed into a tmux shell ([#5636](https://github.com/mihazs/lazysh/pull/5636))

  <details><summary>Details</summary>

  An agent started at a shell prompt in tmux, with nothing reported yet, now shows the message box in the
  Agent view and takes its first prompt, on Linux hosts. If that agent exits or is restarted in the same
  shell, nothing is written to the new one.

  </details>
- fix(terminal): follow a pane switch made inside Zellij in the composer at once ([#5764](https://github.com/mihazs/lazysh/pull/5764))

  <details><summary>Details</summary>

  The Terminal composer draft now moves to the new pane as soon as you switch inside Zellij, instead of up to five seconds later. This needs Zellij 0.46.0 or later and an updated host companion.

  </details>
- fix(agents): keep Send enabled when a keyboard composition holds back a draft write retry ([#5692](https://github.com/mihazs/lazysh/pull/5692))

  <details><summary>Details</summary>

  On Zellij and stock Herdr panes, a failed write of the draft into the terminal followed by typing on a touch keyboard could leave Send disabled until you tapped elsewhere.

  </details>
- fix(agents): answer Claude Code's folder trust page in a pane 32 columns wide ([#5766](https://github.com/mihazs/lazysh/pull/5766))

  <details><summary>Details</summary>

  The page's footer wraps onto a second row in a pane that narrow, so the Agent view read it as unhandled and sent
  nothing. It is now a card with the usual second tap. On managed Herdr this needs the updated guard too.

  </details>
- fix(agents): submit Gemini CLI messages sent from the Agent view on tmux ([#5523](https://github.com/mihazs/lazysh/pull/5523))

  <details><summary>Details</summary>

  On tmux, Send left the message unsubmitted in Gemini CLI's input box; Enter is now pressed on its own.

  </details>

## 2.70.0

### Minor Changes

- feat(agents): read Claude Code's permission rules and switch its tabs in the Agent view ([#5479](https://github.com/mihazs/lazysh/pull/5479))

  <details><summary>Details</summary>

  `/permissions` now opens as a card with the Recently blocked, Allow, Ask, Deny, Auto mode and Workspace tabs, instead of terminal text. Switching tabs and closing work in tmux sessions; elsewhere the card is read-only. Adding and removing rules is not available in the card yet.

  </details>
- feat(agents): answer Grok Build's question from the Agent view ([#5380](https://github.com/mihazs/lazysh/pull/5380))

  <details><summary>Details</summary>

  A question Grok Build asks stayed in the terminal. On tmux the Agent view now shows it as a dialog card: the choice is made with arrows, the highlight read back from the cell colors, then Enter. Several questions are answered one by one. Check boxes, previews, typed answers, a list taller than its window and backends without cell styles stay read-only, and Grok Build's permission prompt stays in the terminal.

  </details>

### Patch Changes

- fix(desktop): find agents on the login PATH in WSL tmux, Zellij and Herdr sessions ([#5737](https://github.com/mihazs/lazysh/pull/5737))

  <details><summary>Details</summary>

  **New agent** in a multiplexer session of a WSL target now lists and starts an agent installed in `~/.local/bin`, such
  as Claude Code from its native installer. Changed default: these sessions' agent panes, and every Herdr workspace or
  tab lazysh creates in a distribution, now start with the `PATH` of the login shell (`/etc/profile` and `~/.profile`).

  </details>
- fix(desktop): show the account usage of the distribution in a WSL terminal ([#5728](https://github.com/mihazs/lazysh/pull/5728))

  <details><summary>Details</summary>

  A WSL terminal showed the accounts signed in on Windows. Its usage is now read by the lazysh companion inside the distribution, so it needs a companion there; without one the app asks you to install it.

  </details>

## 2.69.0

### Minor Changes

- feat(approvals): the host also records the OpenCode requests you answered from lazysh ([#5754](https://github.com/mihazs/lazysh/pull/5754))

  <details><summary>Details</summary>

  `lazysh-agent approval-history` now lists the permission and question replies the OpenCode service accepted (allow, deny or answer), without the resources, the reason or your answers.

  </details>
- feat(agents): show a running Codex command's output and pending file changes in the Agent view ([#5741](https://github.com/mihazs/lazysh/pull/5741))

  <details><summary>Details</summary>

  When the Codex terminal uses the Codex app-server daemon, a command's card now shows its output while it runs, and a file change shows its diff as soon as Codex proposes it, also while it waits for approval in the terminal. It needs a host companion from this release on Linux or macOS. Without the daemon nothing changes.

  </details>
- feat(agents): show the text typed in the Cline CLI box in the Agent view ([#5730](https://github.com/mihazs/lazysh/pull/5730))

  <details><summary>Details</summary>

  A followed Cline CLI conversation now has a message box that takes what you typed in the terminal. It is read only: it cannot send, and nothing is written into Cline's box.

  </details>
- feat(agents): list running Codex sessions that have no hook reports ([#5672](https://github.com/mihazs/lazysh/pull/5672))

  <details><summary>Details</summary>

  On Linux hosts, a Codex session started in a terminal now appears on the Agents page without hooks, and goes away when
  its process exits. Claude Code sessions started with another `CLAUDE_CONFIG_DIR` are now listed too. These rows are
  listed unless Transcript discovery is off and offer no terminal input.

  </details>
- feat(herdr): install the managed Herdr in a WSL distribution from Sessions ([#5682](https://github.com/mihazs/lazysh/pull/5682))

  <details><summary>Details</summary>

  A WSL session now offers **Managed Herdr on this device** in Sessions, with install and removal inside the distribution.
  Changed default: in a WSL session `herdr` is also found in the distribution's `~/.local/bin`, and the managed Herdr
  answers when the distribution has none. macOS and native Windows shells have no managed Herdr to install.

  </details>

### Patch Changes

- fix(onboarding): say which setting brings back the session action buttons ([#5382](https://github.com/mihazs/lazysh/pull/5382))

  <details><summary>Details</summary>

  The gesture tour and the gesture style hint referred to visible action buttons that are off by default. Both now name Show the action bar on phones.

  </details>
- fix(android): keep the word being typed when a toolbar key or touch takes focus on the native terminal ([#5710](https://github.com/mihazs/lazysh/pull/5710))

  <details><summary>Details</summary>

  With the native terminal engine, a word the keyboard was still composing was lost when you tapped a toolbar key or
  scrolled. It is now typed first, then the key is sent.

  </details>
- fix(terminal): keep input typed just before switching to xterm.js ([#5742](https://github.com/mihazs/lazysh/pull/5742))

  <details><summary>Details</summary>

  Input still on its way to the native terminal now reaches the program before the session switches, and the switch no longer shows "The session has no native core to draw". If the native terminal has stopped answering, the switch goes ahead after 5 seconds.

  </details>
- fix(agents): stop Antigravity from silently cutting a very long message ([#5732](https://github.com/mihazs/lazysh/pull/5732))

  <details><summary>Details</summary>

  Antigravity cuts off a user message near 192,000 bytes and answers as if it had read all of it. The Antigravity
  conversation in the Agent view now holds Send off above 191 KB and keeps the whole message in the box.

  </details>
- fix(agents): ask for a second tap on risky first-run choices in a phone-width pane ([#5675](https://github.com/mihazs/lazysh/pull/5675))

  <details><summary>Details</summary>

  A pane narrow enough to wrap Claude Code's warning sent "Yes" on the API key approval, and "Enable selected" on the project MCP list, with one tap. The Bypass Permissions warning, wrapped the same way, was read-only text; it is a card with its confirm row again.

  </details>

## 2.68.0

### Minor Changes

- feat(agents): show hook, skill, loaded-file and sub-agent lines in the Agent view ([#5575](https://github.com/mihazs/lazysh/pull/5575))

  <details><summary>Details</summary>

  A Claude Code conversation now shows what its screen draws for hooks (a message, a failure, a problem, a stop, a timeout, a permission decision), for skills (loaded, available, restored) and for files it loads (read, listed, referenced, instructions loaded). A GitHub Copilot CLI session shows when a background sub-agent finishes or fails. What Claude Code says after its last answer now shows at once instead of at the next prompt.

  Update the app and the host companion together: an app without this change refuses a conversation that holds one of the new lines.

  </details>
- feat(agents): suggest /undo and /redo for OpenCode in the composer ([#5251](https://github.com/mihazs/lazysh/pull/5251))

  <details><summary>Details</summary>

  Picking `/undo` or `/redo` sends it with no space after it, so OpenCode runs it instead of sending it to the model. The composer says that `/undo` also restores the files changed since that prompt.

  </details>
- feat(agents): switch Antigravity's model and effort from the Agent view's model badge ([#5468](https://github.com/mihazs/lazysh/pull/5468))

  <details><summary>Details</summary>

  In a tmux, Zellij or Herdr terminal, the badge of an `agy` 1.6.4 or later session lists `agy models`, one row per model with its effort
  levels, and applies the choice with `/model`. `agy` saves that choice as its default for new sessions.

  </details>
- feat(agents): answer Codex follow-up questions on Zellij in the Agent view ([#5493](https://github.com/mihazs/lazysh/pull/5493))

  <details><summary>Details</summary>

  The queued questions of a Codex followed in a Zellij pane can now be opened and answered in the Agent view: choices, free text, a custom or edited Other, next and previous question, skip and back to the main prompt. Before each key the pane is read again, and nothing is sent unless it still runs Codex and shows the question the card was read from.

  </details>
- feat(agents): show a reported Antigravity session's step records in the Agent view ([#5445](https://github.com/mihazs/lazysh/pull/5445))

  <details><summary>Details</summary>

  Opt in by merging the block from `lazysh-agent antigravity-config --reported-history` (`agy` 1.6 or later). Sub-agent reports no longer add their own session rows or take over the pane. Update the host companion to get it.

  </details>
- feat(agents): answer Claude Code's /install-github-app wizard in the Agent view ([#5676](https://github.com/mihazs/lazysh/pull/5676))

  <details><summary>Details</summary>

  Its notice pages, lists, repository field and workflow check list are native cards in Claude Code 2.1.326 and 2.1.354; the step that writes to the repository asks once more. Pages that need a signed-in GitHub CLI and were not recorded stay as read-only terminal text.

  </details>
- feat(agents): bring a long, partly hidden Claude draft into the Agent view ([#5496](https://github.com/mihazs/lazysh/pull/5496))

  <details><summary>Details</summary>

  When the Agent view opens with an empty composer and Claude Code's own editor holds more rows than it shows, lazysh now reads the whole draft over tmux by moving only the caret, puts the caret back and fills the composer. Nothing is typed or sent. A draft it cannot prove stays in the terminal as before. Sending a clipped draft also works on slower links and with lines that exactly fill a row.

  </details>

### Patch Changes

- fix(agents): show a Gemini CLI model switch before the next reply ([#5629](https://github.com/mihazs/lazysh/pull/5629))

  <details><summary>Details</summary>

  A model picked with `/model` in the Gemini CLI terminal showed in the Agent view only after the next reply. On tmux the
  model chip and header now follow Gemini CLI's footer. Changed default: while Gemini CLI is on automatic selection they
  read `Auto`, as its footer does, instead of the model that wrote the last reply.

  </details>
- fix(agents): keep Codex's sub-agent view out of your message box in the Agent view ([#5503](https://github.com/mihazs/lazysh/pull/5503))

  <details><summary>Details</summary>

  While Codex showed one of its sub-agents in the terminal, the Agent view took "Viewing sub-agent — direct input is disabled" into the message box as your draft. It now says that Codex is showing a sub-agent, keeps your draft, hides Stop, and sends nothing until Codex shows the main agent again.

  </details>
- fix(terminal): return a hidden or closed native terminal pane's memory to the system ([#5593](https://github.com/mihazs/lazysh/pull/5593))

  <details><summary>Details</summary>

  With the Native engine on Linux, the memory a pane's renderer freed stayed with the allocator. It now goes back to the system when the renderer stops.

  </details>
- fix(agents): never send a second first prompt to the same new tmux agent ([#5504](https://github.com/mihazs/lazysh/pull/5504))

  <details><summary>Details</summary>

  A tmux pane's new Claude Code or Codex process now takes one first prompt from any display or device. The unconfirmed prompt also follows the conversation when the agent reported while the app was closed. On tmux 3.4, reconnecting after the one-line refusal works again.

  </details>
- feat(agents): show Gemini CLI trust, sign-in and model dialogs in the Agent view ([#5250](https://github.com/mihazs/lazysh/pull/5250))

  <details><summary>Details</summary>

  These Gemini CLI 0.72.0 dialogs were invisible in the Agent view. They are now listed with their rows and the highlighted one. The card is read-only: nothing is sent to Gemini CLI from it.

  </details>
- refactor(terminal): identify the focused Zellij and RMUX pane without the Agent view ([#5441](https://github.com/mihazs/lazysh/pull/5441))

  <details><summary>Details</summary>

  Adds the `zellij_display_pane` command, which names the focused pane only while one client is attached. No default changes.

  </details>
- feat(agents): name the updater that runs before confirming an agent update ([#5477](https://github.com/mihazs/lazysh/pull/5477))

  <details><summary>Details</summary>

  The confirmation of an update prompt in the Agent view now says which agent's updater runs (Codex or OpenCode), also when the terminal prompt shows no command.

  </details>

## 2.67.0

### Minor Changes

- feat(desktop): start New agent without a multiplexer in a WSL terminal ([#5703](https://github.com/mihazs/lazysh/pull/5703))

  <details><summary>Details</summary>

  The agent opens in a new terminal of the same distribution instead of being refused. It is looked up on the login
  `PATH` of the distribution, so an agent in `~/.local/bin` is found.

  </details>

### Patch Changes

- fix(terminal): clear leftover rows below the native terminal when its grid shrinks ([#5712](https://github.com/mihazs/lazysh/pull/5712))

  <details><summary>Details</summary>

  With the native terminal engine, part of an older screen could stay visible below or beside the terminal after its grid got smaller.

  </details>

## 2.66.0

### Minor Changes

- feat(settings): set each agent's remembered YOLO choice in Preferences without a session ([#5662](https://github.com/mihazs/lazysh/pull/5662))

  <details><summary>Details</summary>

  Preferences → YOLO at agent start shows and changes the same per-agent choice as **Remember for this agent** in the launch dialogs. It stays off by default.

  </details>
- feat(agents): mark where a Grok Build conversation was compacted in the Agent view ([#5661](https://github.com/mihazs/lazysh/pull/5661))

  <details><summary>Details</summary>

  A Grok Build conversation now shows the muted **Conversation compacted** line where its history was
  summarized, manually or automatically, as Claude Code, Codex and OpenCode conversations already do.
  Update the companion on the host to get it.

  </details>
- feat(notifications): show host restarts, lost multiplexers and failed turns as their own alerts ([#5439](https://github.com/mihazs/lazysh/pull/5439))

  <details><summary>Details</summary>

  The Android app now displays the relay's host-restart and multiplexer-failure pushes, which it silently dropped, and a tap opens a connection to that host. The Activity inbox lists both host events and labels a turn that ended in a provider error as failed instead of blocked. A lost tmux server is now also reported from a Mosh display, and after the tab that opened the connection is closed. Update the host companion to get the new inbox entries.

  </details>
- feat(hooks): install Codex, Droid and Cursor CLI hooks on Windows hosts ([#5371](https://github.com/mihazs/lazysh/pull/5371))

  <details><summary>Details</summary>

  `lazysh-agent hooks status`, `install` and `remove` now manage Codex, Droid and Cursor CLI on a Windows host, and
  the Hooks panel offers them there. This changes a default: these three were print-only on Windows. Codex still
  asks you to review and trust the new hooks.

  </details>
- feat(agents): restore a Claude Code rewind natively in a managed Herdr pane ([#5512](https://github.com/mihazs/lazysh/pull/5512))

  <details><summary>Details</summary>

  A managed Herdr pane whose guard advertises it now opens Claude Code's rewind and confirms a conversation, code or combined restore from the Agent view. Each key is written only while the pane still runs Claude and its screen and caret show the chosen row. Stock Herdr, older managed guards and Zellij show the same screens read-only.

  </details>
- feat(agents): show a part of a message that lazysh cannot read as a Not shown natively line ([#5574](https://github.com/mihazs/lazysh/pull/5574))

  <details><summary>Details</summary>

  A new kind of content inside a known message, such as a server-side tool use, was dropped without a trace. The line names the part's type only; its content stays on the host. Signatures, encrypted or redacted reasoning and Claude Code's loaded-tool references stay hidden.

  </details>
- feat(agents): follow a Gemini CLI conversation on a Herdr pane in the Agent view ([#5613](https://github.com/mihazs/lazysh/pull/5613))

  <details><summary>Details</summary>

  The pane is named by the companion's own Gemini CLI hook report, so the conversation appears from its first prompt and needs
  the companion on the host. It takes a message, a draft, Stop and the screen read, on stock and managed Herdr. Before each
  one the host checks that Gemini CLI still runs in that pane and that its report still stands. Gemini CLI reports nothing on
  `/resume`, so until the next prompt the view still shows the session from before it.

  </details>
- feat(agents): read Cline CLI conversations in the Agent view ([#5585](https://github.com/mihazs/lazysh/pull/5585))

  <details><summary>Details</summary>

  A Cline CLI pane (3.0.77 or a compatible session file) opens its conversation, read only: there is no message box, and nothing is written to Cline. Also fixes the managed Cline hook, which reported nothing on Cline 3.0.77. Install the hook again from the Agents hook setup to get both.

  </details>
- feat(agents): review and trust Codex hooks from the Agent view ([#5467](https://github.com/mihazs/lazysh/pull/5467))

  <details><summary>Details</summary>

  The screens that **Review hooks** and `/hooks` open now show as cards: the hook events, then each hook with its command. You can trust one hook or all of them and turn a trusted hook on or off; trusting and turning off ask for a second tap. Typing the trust key works on tmux.

  </details>
- feat(agents): show text typed in the Grok Build input box in the Agent view ([#5474](https://github.com/mihazs/lazysh/pull/5474))

  <details><summary>Details</summary>

  A message started in the Grok Build terminal (1.0.116) now appears in the Agent view composer. It is read only: lazysh does not write into Grok's box, and Send stays held while that box holds text.

  </details>
- feat(multiplexers): offer Jump To on Zellij 0.46.2 ([#5612](https://github.com/mihazs/lazysh/pull/5612))

  <details><summary>Details</summary>

  A terminal attached to a session on stock Zellij 0.46.2 now offers Jump To with that session's tabs, as it already does on 0.46.1.

  </details>
- feat(agents): show a running Codex command, plan and reasoning summary in the Agent view ([#5656](https://github.com/mihazs/lazysh/pull/5656))

  <details><summary>Details</summary>

  When the Codex terminal uses the Codex app-server daemon, a command now appears as soon as it starts instead of after it ends, and a proposed plan and the reasoning summary grow while Codex writes them. It needs a host companion from this release on Linux or macOS. A running command's output is not shown until it ends, and without the daemon nothing changes.

  </details>
- feat(approvals): show the usage of the account that raised a request on its card ([#5470](https://github.com/mihazs/lazysh/pull/5470))

  <details><summary>Details</summary>

  An approval card from Claude Code or Codex now shows the quota of the account that agent is signed in to, with a label when
  it is stale. When the host cannot tell which account that is (another provider, an API key, Copilot CLI, an older
  companion), the card says the usage is unavailable. Update the companion on the host to get it.

  </details>
- feat(rex): list and attach Rex terminals from Sessions on an SSH host (experimental) ([#5647](https://github.com/mihazs/lazysh/pull/5647))

  <details><summary>Details</summary>

  On an SSH session, Sessions has a new "Rex (experimental)" section that lists the terminals of a running
  Rex server and opens the chosen one in its own tab; reconnect and restore return to that same terminal.
  It needs the host companion's `rex` command on a Linux or macOS host. There is no agent input, history or
  multiplexer gesture for Rex, and the app has not been tested against a real Rex server. No default changes.

  </details>
- feat(agents): answer Antigravity's structured questions in a form ([#5464](https://github.com/mihazs/lazysh/pull/5464))

  <details><summary>Details</summary>

  In an Antigravity conversation, its multiple-choice questions now open as a form where you pick answers or type your own, instead of arriving as plain chat text. A form expires after 60 seconds. Update the host companion to get it; an older companion keeps asking in chat.

  </details>
- feat(desktop): offer Attach, Preview and Devices in a WSL terminal on Windows ([#5562](https://github.com/mihazs/lazysh/pull/5562))

  <details><summary>Details</summary>

  An attachment is a new private file under `/tmp` of the distribution and pastes its Linux path. A preview reaches a server on the distribution's loopback, and needs `bash` there. Devices lists what the distribution's Android SDK reports, through its companion (**Install in WSL**).

  </details>

### Patch Changes

- fix(android): stop native terminal memory growing each time sessions are opened and closed ([#5595](https://github.com/mihazs/lazysh/pull/5595))

  <details><summary>Details</summary>

  Each session's renderer ran on a new thread, and the Android emulator's graphics driver kept about 4.5 MiB for every one after it ended. Renderer threads are now reused. Seen on the emulator's software GPU; physical GPUs were not measured.

  </details>
- fix(agents): offer a new Codex follow-up question while Codex counts it down ([#5495](https://github.com/mihazs/lazysh/pull/5495))

  <details><summary>Details</summary>

  For about 20 seconds after Codex asked, the Agent view said the question was not recognized and hid the message box. The **Answer questions** card now shows during the countdown.

  </details>
- fix(agents): keep a Grok Build conversation readable when one record is over 256 KiB ([#5587](https://github.com/mihazs/lazysh/pull/5587))

  <details><summary>Details</summary>

  A large reply, thought, tool call or tool result is shown shortened and the rest of the conversation stays readable. Update the host companion to get the fix.

  </details>
- fix(agents): send a question card's keys only while the terminal shows its question ([#5637](https://github.com/mihazs/lazysh/pull/5637))

  <details><summary>Details</summary>

  In the Agent view, tapping an answer sent the option's number even when the terminal showed something else: another dialog, a screen the card could not read, or a different Codex question with the same `Question n/m`. The card now sends nothing in those cases and says so. A question scrolled out of a short pane can no longer be answered from the card until it is on screen again.

  </details>
- fix(workspaces): finish a tools page turn that the WebView drops or cuts short ([#5693](https://github.com/mihazs/lazysh/pull/5693))

  <details><summary>Details</summary>

  Choosing a Workspace tools page now always ends on that page. A dropped or cancelled smooth scroll no longer leaves the page unresponsive or returns to the previous one.

  </details>
- fix(agents): show the diff card for Pi edits and GitHub Copilot CLI new files ([#5659](https://github.com/mihazs/lazysh/pull/5659))

  <details><summary>Details</summary>

  A Pi `edit` call and a GitHub Copilot CLI `create` call showed as plain tool cards, without the changed lines. Both now
  show the file card with its added and removed lines.

  </details>
- fix(android): say when the native terminal skips a keyboard edit ([#5694](https://github.com/mihazs/lazysh/pull/5694))

  <details><summary>Details</summary>

  With the native terminal engine, an edit that cannot be sent safely, such as a keyboard erasing an accented letter, did nothing and gave no sign. The terminal now shows the same "Keyboard edit skipped" review notice as xterm.js.

  </details>
- fix(agents): clear the Agent view draft once you send it from the terminal ([#5630](https://github.com/mihazs/lazysh/pull/5630))

  <details><summary>Details</summary>

  A message carried over to the agent's input box and entered in the terminal no longer stays in the Agent view's composer, where Send would deliver it a second time. The composer is cleared once the box is empty and the conversation shows that exact text; a draft you changed since is kept.

  </details>
- fix(hooks): keep every character of a profile path typed quickly in Agent hook setup ([#5686](https://github.com/mihazs/lazysh/pull/5686))

  <details><summary>Details</summary>

  A long path typed by an input method, password manager or automation could lose a character, and inspection then failed on a folder that does not exist.

  </details>
- fix(zellij): stop Jump To and tab lists failing when Zellij drops one of its own replies ([#5448](https://github.com/mihazs/lazysh/pull/5448))

  <details><summary>Details</summary>

  Zellij 0.45.1 can cut off a command it just started, which showed up as "no attached client", "empty client list", "unreadable tab list" or "There is no active session!". lazysh now asks again, up to five times, when a read comes back empty or Zellij found no session to send to. A jump is still refused unless exactly one client is attached.

  </details>
- fix(agents): keep the display awake on Windows when the app content holds keyboard focus ([#5625](https://github.com/mihazs/lazysh/pull/5625))

  <details><summary>Details</summary>

  On Windows, **Keep display awake while this board is open** could be refused with "Keep awake requires a
  visible, focused board." even though lazysh was in front, for example after minimizing and restoring the
  window, and then stayed off until you turned it off and on. The check now asks Windows which window is in the
  foreground. The setting is still off by default.

  </details>
- fix(terminal): follow a pane switch made inside Herdr in the composer at once ([#5668](https://github.com/mihazs/lazysh/pull/5668))

  <details><summary>Details</summary>

  The Terminal composer draft stayed on the previous pane until the next periodic read after a switch made with Herdr's own keys or commands. It now clears and re-reads when the host companion's Herdr event stream reports the change. Without that stream the periodic read applies as before. No default changes.

  </details>
- fix(agents): keep a draft typed before the first report when the app was closed ([#5608](https://github.com/mihazs/lazysh/pull/5608))

  <details><summary>Details</summary>

  If the agent reported while the app was closed, the text typed before that report now appears, unsent, in the
  conversation's Agent composer the next time it is shown, so it can be edited, sent or deleted.

  </details>
- fix(terminal): scroll at touchpad speed on the Native engine ([#5645](https://github.com/mihazs/lazysh/pull/5645))

  <details><summary>Details</summary>

  Each small touchpad wheel event moved a whole history row, or sent a wheel report to a program that tracks the mouse, such as tmux. Pixels now add up to rows first, so it scrolls at the speed of your fingers.

  </details>
- fix(agents): keep a long paste whole in the Conversation draft and terminal composer ([#5674](https://github.com/mihazs/lazysh/pull/5674))

  <details><summary>Details</summary>

  Both boxes cut a paste at 65,536 characters without saying so, so the cut text could be staged or sent. The whole text now stays in the box, and Stage, Insert and Send stay off until you shorten it.

  </details>
- fix(a11y): read an open terminal as soon as a desktop screen reader is turned on ([#5363](https://github.com/mihazs/lazysh/pull/5363))

  <details><summary>Details</summary>

  Turning VoiceOver on with Cmd+F5 left an open terminal unreadable until you switched to another app and back. The same applied to screen readers started by a shortcut on Windows and Linux.

  </details>
- fix(agents): show the model badge of Antigravity and read-only agents in Herdr and Zellij terminals ([#5624](https://github.com/mihazs/lazysh/pull/5624))

  <details><summary>Details</summary>

  A Herdr terminal had no badge for these agents, and a Zellij terminal gave Antigravity's badge a reason the host never sent.

  </details>
- fix(terminal): keep a held finger drag scrolling when the keyboard shortens the terminal ([#5695](https://github.com/mihazs/lazysh/pull/5695))

  <details><summary>Details</summary>

  A drag that started low on the screen no longer sends its mouse reports to the new last row (the tmux status line, where
  a wheel switches windows). In Herdr the rest of the drag is no longer dropped until you lift your finger.

  </details>
- fix(terminal): scroll less, man and vim by wheel or swipe on the Native engine ([#5623](https://github.com/mihazs/lazysh/pull/5623))

  <details><summary>Details</summary>

  Where the screen has no history, such as the alternate screen, and the program takes no mouse reports, the wheel and a finger swipe now send arrow keys, as under xterm.js. Alt makes them five times as fast and Shift sends nothing.

  </details>
- fix(agents): read Claude Code 2.1.354's rewind screens ([#5512](https://github.com/mihazs/lazysh/pull/5512))

  <details><summary>Details</summary>

  Claude Code 2.1.354 changed the footers of its rewind picker and restore chooser and shows all restore options at once. The Agent view reads them again, on tmux and managed Herdr.

  </details>
- fix(agents): show Claude Code's sign-in pages in the Agent view on a phone-width terminal ([#5472](https://github.com/mihazs/lazysh/pull/5472))

  <details><summary>Details</summary>

  On a narrow pane a freshly started Claude Code wraps the titles of its sign-in method and sign-in code pages. The method page showed no card, and the code page had no masked field.

  </details>
- fix(agents): keep a refused Codex prompt discardable on managed Herdr after a long transfer ([#5547](https://github.com/mihazs/lazysh/pull/5547))

  <details><summary>Details</summary>

  A prompt longer than Codex accepts takes a while to reach managed Herdr. Its recovery receipt expired 60 seconds after
  the send started, so **Discard current agent input** could be missing or fail. The receipt now lasts from the delivery of
  the prompt and stays valid while Agent view is watching the refused editor. Reinstall managed Herdr on the host to get this.

  </details>
- fix(agents): keep sub-agent and status buttons under your finger when a turn starts ([#5521](https://github.com/mihazs/lazysh/pull/5521))

  <details><summary>Details</summary>

  In the Agent view the Working line and the plan chip now show above the status chips, so they no longer push Open conversation away from a tap in progress.

  </details>
- fix(auth): say why a tapped terminal link that needs two localhost ports cannot open ([#5605](https://github.com/mihazs/lazysh/pull/5605))

  <details><summary>Details</summary>

  Tapping such a link asked you to allow a sign-in tunnel first, which could not make it open. The message now names both ports,
  and nothing is opened or tunnelled.

  </details>
- fix(agents): show the Codex Session status card when Codex uses a custom model provider ([#5609](https://github.com/mihazs/lazysh/pull/5609))

  <details><summary>Details</summary>

  With a custom `model_provider`, `/status` showed no card in Agent view. It now opens, switches tabs and closes like with the built-in provider.

  </details>
- fix(agents): open a records view that holds a Not shown natively or compaction line ([#5607](https://github.com/mihazs/lazysh/pull/5607))

  <details><summary>Details</summary>

  Pi, Factory Droid, Cursor, Kimi and other records-only views were refused whole with "Invalid transcript message." when the session held one of these lines.

  </details>
- fix(macos): draw Japanese, Chinese and Korean text in the native terminal ([#5363](https://github.com/mihazs/lazysh/pull/5363))

  <details><summary>Details</summary>

  With the Native engine on macOS, this text showed as empty boxes. It is now drawn with a font that ships with macOS.

  </details>
- fix(agents): show Claude Code 2.1.354's dialogs as cards in the Agent view again ([#5471](https://github.com/mihazs/lazysh/pull/5471))

  <details><summary>Details</summary>

  Claude Code 2.1.354 writes its key names in lower case, so the folder trust, project MCP, API key and Bypass Permissions pages, `/model`, `/theme`, `/export`, `/memory` and `/hooks` were no longer answerable cards. They are again. A freshly started agent on managed Herdr also needs the updated Herdr build to answer the new folder trust page. `/add-dir` and `/release-notes` were redrawn and are not covered yet.

  </details>
- fix(zellij): a message to a pane closed just before it arrived now reads as unconfirmed and keeps the draft ([#5586](https://github.com/mihazs/lazysh/pull/5586))

  <details><summary>Details</summary>

  Zellij accepts a write to a closed pane without an error, so the Agent view reported it as sent and cleared the draft. Send, Stop, dialog answers and draft insert now check that the pane is still there after writing. A message that closes its own pane, such as /exit, can also read as unconfirmed.

  </details>
- feat(agents): close Claude Code's Settings card from the Agent view when a small pane cuts it off ([#5601](https://github.com/mihazs/lazysh/pull/5601))

  <details><summary>Details</summary>

  In a short, narrow pane (for example 40x40) Claude Code 2.1.354 draws Status and Config taller than the pane. The card now keeps Close settings on tmux and managed Herdr, and its tabs on tmux while the keyboard is on the tab strip. No default changes.

  </details>

## 2.65.0

### Minor Changes

- feat(agents): show a failed or sign-in MCP server as a line in Claude Code conversations ([#5571](https://github.com/mihazs/lazysh/pull/5571))

  <details><summary>Details</summary>

  The Agent view names the MCP servers Claude Code recorded as failed to connect or waiting for sign-in. A healthy startup adds nothing, and only server names leave the host. Update the app together with the host companion: an app without this change refuses a conversation page that carries the new lines. Codex, OpenCode, Copilot CLI, Gemini CLI and Qwen Code save no server state in the checked versions.

  </details>
- feat(herdr): install and remove the managed Herdr on This device from Sessions (Linux) ([#5559](https://github.com/mihazs/lazysh/pull/5559))

  <details><summary>Details</summary>

  A local Linux terminal now has the Sessions tool even without a multiplexer, with the same verified, optional install and removal that SSH hosts get. The managed Herdr is used only while the device has no Herdr of its own.

  </details>
- feat(agents): answer OpenCode's question prompt without its service ([#5377](https://github.com/mihazs/lazysh/pull/5377))

  <details><summary>Details</summary>

  On tmux, a question OpenCode asks can be chosen from the Agent view when no background service holds it, one question or several in a row. Multiple-choice questions and typed answers stay in the terminal.

  </details>
- feat(agents): open or discard a held agent draft after the app window is closed ([#5592](https://github.com/mihazs/lazysh/pull/5592))

  <details><summary>Details</summary>

  An unsent draft that could not move onto a conversation, because another window had already saved one there, is now shown under that conversation's message box with Open and Discard.

  </details>
- feat(agents): view quick command output from local and managed Herdr in the Agent view ([#5540](https://github.com/mihazs/lazysh/pull/5540))

  <details><summary>Details</summary>

  **View output** now appears after a quick command on Herdr (before, only tmux showed it), and it also works for a local terminal on Linux and for an SSH session on the managed Herdr. It needs kernel 6.5 or newer where Herdr runs and a current companion. Herdr pane input on a connection that uses the managed Herdr now goes to that Herdr instead of the host's own.

  </details>

### Patch Changes

- fix(agents): keep Send working after a new managed Herdr agent reports its first prompt ([#5545](https://github.com/mihazs/lazysh/pull/5545))

  <details><summary>Details</summary>

  A background pane check could make the app refuse the connection to the conversation the agent had just reported, leaving the sent prompt awaiting confirmation and Send disabled until a manual reconnect. The connection now waits for that check to finish. Input still is refused as busy while another write is in progress.

  </details>
- fix(android): keep the native terminal running when Android takes its window back ([#5610](https://github.com/mihazs/lazysh/pull/5610))

  <details><summary>Details</summary>

  With the native terminal engine, a window taken back before the app was told could crash the renderer while it recovered or resized. It is now refused, and the session draws on its next surface.

  </details>
- fix(herdr): drop a prepared input when a local Herdr view is switched or closed ([#5560](https://github.com/mihazs/lazysh/pull/5560))

  <details><summary>Details</summary>

  On the desktop, focusing or closing a workspace, tab, pane or agent in a guarded local Herdr
  session now retires the input turn bound to the old view, as an SSH session already did.

  </details>
- fix(android): center the lock screen text and keep it clear of the screen edges ([#5555](https://github.com/mihazs/lazysh/pull/5555))

  <details><summary>Details</summary>

  With the app lock on, the title and detail are centered and the Unlock button no longer runs to the edges of the screen.

  </details>
- fix(auth): say why a host page that needs two localhost ports cannot open, and copy its address ([#5564](https://github.com/mihazs/lazysh/pull/5564))

  <details><summary>Details</summary>

  A sign-in page that sits on a loopback port of the host and returns to another one failed after you allowed it. The banner now
  names both ports and offers Copy address, and nothing is tunnelled.

  </details>
- fix(zellij): Jump To works when a multiline command has a line that looks like a client ([#5538](https://github.com/mihazs/lazysh/pull/5538))

  <details><summary>Details</summary>

  On Zellij 0.45.1 and 0.46.0 a pane command with a line shaped like a client row no longer counts as a second display. Jump To still refuses when more than one display is attached, or when the client list cannot be fully explained.

  </details>
- fix(terminal): draw emoji on macOS and iOS, and CJK text on iOS, in the native terminal ([#5565](https://github.com/mihazs/lazysh/pull/5565))

  <details><summary>Details</summary>

  With the Native engine, emoji showed as missing-glyph boxes on macOS, and on iOS so did Japanese, Chinese
  and Korean text. They are now drawn with the fonts of the machine.

  </details>
- feat(accessibility): TalkBack announces the end of long output and reads native rows by touch ([#5568](https://github.com/mihazs/lazysh/pull/5568))

  <details><summary>Details</summary>

  On Android, output longer than 20 lines no longer goes silent until the next key press: the number of changed lines and
  the last ones are spoken. In a native session that TalkBack was turned on for, touching a row now reads it.

  </details>
- perf(agents): stop working status rings from keeping the processor busy while a full board is open ([#5552](https://github.com/mihazs/lazysh/pull/5552))

  <details><summary>Details</summary>

  The ring of a working agent now turns three times and then stands still as a partial arc, instead of spinning for as long as the row is shown. It still does not move under reduced motion. With 32 working agents on the All hosts board, measured on Linux with software rendering, WebKit CPU fell from 205 % of one core to 4 %.

  </details>
- fix(android): delete the photos taken for attachments from app storage ([#5554](https://github.com/mihazs/lazysh/pull/5554))

  <details><summary>Details</summary>

  A picture taken with Photo or camera stayed in the app's storage until you uninstalled lazysh. The app now removes these captures the next time it opens, including pictures taken before this update. Nothing else is deleted.

  </details>
- fix(tmux): let a program's clipboard copy inside tmux reach the terminal again ([#5590](https://github.com/mihazs/lazysh/pull/5590))

  <details><summary>Details</summary>

  A program that copies with `tmux load-buffer -w`, as Codex does, could be handed to lazysh's own background tmux connection and lost, so no clipboard request appeared. The copy now reaches the terminal, which asks before writing to the clipboard as before.

  </details>
- fix(agents): send your first prompt even when the host is busy while the composer connects ([#5596](https://github.com/mihazs/lazysh/pull/5596))

  <details><summary>Details</summary>

  The composer now retries by itself instead of leaving Send disabled with a "Message not sent" notice for a message you never sent.

  </details>
- fix(terminal): VoiceOver no longer marks the native engine as failed ([#5561](https://github.com/mihazs/lazysh/pull/5561))

  <details><summary>Details</summary>

  An open native session still moves to xterm.js when VoiceOver is on, and Settings no longer reports the native engine as broken afterwards.

  </details>
- fix(ssh): keep a host without SFTP connected ([#5597](https://github.com/mihazs/lazysh/pull/5597))

  <details><summary>Details</summary>

  A host that refuses the SFTP subsystem no longer loses its connection after repeated file requests. LazySH closes the refused channel, asks only once per connection and says that SFTP is disabled on the host.

  </details>
- fix(agents): keep Claude Code's Settings tabs on the card with 2.1.354 ([#5537](https://github.com/mihazs/lazysh/pull/5537))

  <details><summary>Details</summary>

  Usage and Stats after the first turn, Config in a narrow pane, and `/config` on managed Herdr lost their tabs and Close. They now stay usable while the pane shows the whole tab.

  </details>
- feat(ui): show the Workspace tools above the spaces list in the phone side page ([#5558](https://github.com/mihazs/lazysh/pull/5558))

  <details><summary>Details</summary>

  Files, Diff and Preview are on screen as soon as the Workspaces tab opens, however many spaces the server has. The spaces list follows the tools on the same tab.

  </details>
- fix(terminal): show that a native session has ended, and keep its grid sized to the pane ([#5524](https://github.com/mihazs/lazysh/pull/5524))

  <details><summary>Details</summary>

  With the Native engine, the app did not receive the transport's notices: a session whose shell exited or whose connection dropped kept
  looking connected, did not offer to reconnect, and answered a resize with "Session is disconnected" while the grid kept its old size.
  The notice now arrives, and the ended session's last screen follows the pane, as with the xterm.js engine.

  </details>
- fix(agents): stop reporting an OpenCode model switch as applied while its screen keeps another model ([#5584](https://github.com/mihazs/lazysh/pull/5584))

  <details><summary>Details</summary>

  After a `/models` pick in OpenCode's own screen, a switch from the Agent view could read as applied although the next message used the pick. On tmux, Zellij and Herdr it now says the agent did not confirm. Update the host companion to get the fix.

  </details>
- fix(agents): keep typing responsive in a very large Agent view draft ([#5531](https://github.com/mihazs/lazysh/pull/5531))

  <details><summary>Details</summary>

  The draft was checked from start to end several times on every keystroke. It is now checked once per change. With a draft of
  several million characters, each keystroke is up to about three times faster. Reopening such a draft in WebKit can still take a
  few seconds while the browser lays the text out.

  </details>
- fix(agents): clear the receipt once a slash command's dialog is shown ([#5589](https://github.com/mihazs/lazysh/pull/5589))

  <details><summary>Details</summary>

  A command that opens a dialog, such as `/status`, no longer leaves "Not in the conversation yet" under the message field after you close the dialog. Ordinary prompts keep their receipt until they appear in the conversation.

  </details>

## 2.64.0

### Minor Changes

- feat(agents): stop a running Claude Code workflow from its detail view ([#5409](https://github.com/mihazs/lazysh/pull/5409))

  <details><summary>Details</summary>

  The workflow explorer offers **Stop** while the run is going, for Claude Code in tmux. After you confirm, the app asks the agent to end the run with `TaskStop`, and the view shows it as stopped once Claude Code records that.

  A run of more than 200 agents also shows its full agent count in the header. Update the host companion to get that.

  </details>
- feat(hooks): install Gemini CLI hooks on Windows hosts ([#5267](https://github.com/mihazs/lazysh/pull/5267))

  <details><summary>Details</summary>

  `lazysh-agent hooks status`, `install` and `remove` now manage Gemini CLI on a Windows host, and the Hooks
  panel offers it. No default changes. Codex, Droid and Cursor CLI stay manual on Windows.

  </details>
- feat(agents): switch Grok Build's model and reasoning effort from the Agent view ([#5401](https://github.com/mihazs/lazysh/pull/5401))

  <details><summary>Details</summary>

  The model badge of a Grok Build session now shows what the session uses and opens the picker, under tmux, Zellij and
  Herdr. Grok Build has no session-only switch, so the choice also becomes its default for new sessions; the picker says so.
  Update the companion on the host to use it.

  </details>
- feat(companion): set up a new host's agent hooks and lazysh skills with one Always ([#5475](https://github.com/mihazs/lazysh/pull/5475))

  <details><summary>Details</summary>

  On a host without the companion, the **Set up this host** card now has one box, ticked by default, for the hooks of every
  agent found there, so **Always** installs the companion, the browser shim and those hooks together. Claude Code and
  Codex also get the `lazysh-host-setup` and `lazysh-agent-reporting` skills with their hooks, and removing lazysh from the
  host removes them. Untick the box to choose agent by agent. Hosts need the updated companion for the skills.

  </details>

### Patch Changes

- fix(agents): submit Codex prompts sent from Agent view on tmux and Zellij ([#5497](https://github.com/mihazs/lazysh/pull/5497))

  <details><summary>Details</summary>

  Codex 0.180 kept the message in its input box instead of sending it. Send now pastes it before pressing Enter. Long drafts are also no longer copied into the OpenCode or Codex input box when the agent would collapse them into a paste placeholder, which left them impossible to send.

  </details>
- fix(agent): notify each OpenCode or Kimi Code request asked back to back ([#5435](https://github.com/mihazs/lazysh/pull/5435))

  <details><summary>Details</summary>

  A second question or approval that arrived with nothing reported in between was taken for a retry of the first and raised
  no inbox row or push notification. The provider's request ID now tells them apart, and a repeated report of one request
  still notifies once. Update the host companion, then set up the OpenCode hooks again to replace the installed plugin.

  </details>
- fix(agents): show an OpenCode or Copilot CLI model switch before the next reply ([#5490](https://github.com/mihazs/lazysh/pull/5490))

  <details><summary>Details</summary>

  A `/models` pick in OpenCode's own screen (on tmux) and a `/model` switch in Copilot CLI now show on the Agent view's model badge and header at once. Copilot CLI needs the updated host companion.

  </details>
- fix(agents): keep the typed answer in view and name a Chat about this reply ([#5465](https://github.com/mihazs/lazysh/pull/5465))

  <details><summary>Details</summary>

  In the Agent view, opening the keyboard could scroll the typed answer field of a question out of sight. A question you
  set aside with Chat about this showed the note Claude Code writes for its agent; it now says what you chose.

  </details>
- fix(ios): keep the app responding while the native terminal starts ([#5460](https://github.com/mihazs/lazysh/pull/5460))

  <details><summary>Details</summary>

  On iOS and macOS the native terminal created its GPU renderer on the app's main thread. While that ran the app answered nothing, so a switch back to xterm.js could not finish. The renderer now starts off the main thread.

  </details>
- fix(multiplexer): attaching to a listed Herdr session no longer starts a new one if it just stopped ([#5463](https://github.com/mihazs/lazysh/pull/5463))

  <details><summary>Details</summary>

  Reconnect, restore and attaching to a listed session now use the connect-only `client` mode of the host's own Herdr, so Herdr shows its connection error instead of creating an empty session with the same name. Opening a new named Herdr or Zellij session from a local terminal now creates it.

  </details>
- fix(agents): keep the agent's input box filled on tmux older than 3.5 ([#5603](https://github.com/mihazs/lazysh/pull/5603))

  <details><summary>Details</summary>

  On tmux 3.4 and older, as on Ubuntu 24.04, editing a draft in the Agent view emptied the agent's input box and then could not write the draft back. A single line is now written. A draft with line breaks or tabs still needs tmux 3.5 or newer to reach the box, and the box is no longer cleared for it.

  </details>
- fix(agents): keep the new agent's message box, focus and caret while a host read fails ([#5499](https://github.com/mihazs/lazysh/pull/5499))

  <details><summary>Details</summary>

  In a freshly started Claude Code or Codex pane (tmux or managed Herdr), one failed read of the report, the pane or the Herdr tree removed the message box while you were typing and rebuilt it on the next read. The box now stays where it is with Send held until the pane is read again, also right after the agent's first report.

  </details>
- fix(agents): discard a rejected Codex prompt whether its editor is ruled or shaded ([#5498](https://github.com/mihazs/lazysh/pull/5498))

  <details><summary>Details</summary>

  With current Codex, **Discard current agent input** could fail after a length refusal: on tmux when the
  editor is shaded, and on managed Herdr when it is ruled. Both now accept both layouts, and the refusal
  status says longer text can go to the agent as an attached file.

  </details>
- fix(agents): send Antigravity messages longer than 32 KB ([#5494](https://github.com/mihazs/lazysh/pull/5494))

  <details><summary>Details</summary>

  The Antigravity conversation in the Agent view no longer holds Send off for a message over 32 KB. This needs the updated
  host companion; with an older one the message stays in the box and lazysh asks you to update it. A message whose turn
  fails now returns to the box after you retry, and is not sent again by itself. After sending a message over 32 KB,
  reloading or restoring that conversation's history is not offered.

  </details>
- fix(opencode): show OpenCode 2.6 sessions on the Agents page again ([#5420](https://github.com/mihazs/lazysh/pull/5420))

  <details><summary>Details</summary>

  The OpenCode plugin now reports working, done and the session title for OpenCode 2.6, which sends different events than earlier releases. Update the host companion, then set up the OpenCode hooks again to replace the installed plugin.

  </details>
- fix(agents): hold the draft while Grok Build asks a question, and keep its conversation readable ([#5381](https://github.com/mihazs/lazysh/pull/5381))

  <details><summary>Details</summary>

  A Grok Build question looked like a running turn, so a message sent from the Agent view went into the question card, where a digit answers it. It now shows as waiting for your answer and the draft is held. A conversation also no longer fails to open after a retried or failed model request, a hook message or a recap. Update the companion on the host to get this.

  </details>
- fix(agents): take only one first prompt for a new managed Herdr agent before it reports ([#5505](https://github.com/mihazs/lazysh/pull/5505))

  <details><summary>Details</summary>

  Until a new Claude Code or Codex agent in a managed Herdr pane reports its session, the host now accepts one first prompt for it. A second send from another device, or after reattaching, is refused with nothing written and the draft is kept. Once the agent reports, it takes prompts as before.

  </details>
- fix(agents): keep a long Codex follow-up answer in the Agent view ([#5491](https://github.com/mihazs/lazysh/pull/5491))

  <details><summary>Details</summary>

  A follow-up answer too long for one line of the Codex pane is no longer typed into Codex and left there unsent. The Agent view keeps the full draft and says to shorten it.

  </details>
- fix(terminal): copy, select all and paste shortcuts work on the Native engine ([#5342](https://github.com/mihazs/lazysh/pull/5342))

  <details><summary>Details</summary>

  With the Native engine (opt-in; Auto still uses xterm.js), Cmd+C, Ctrl+Insert and the Edit menu copy the selection, Cmd+A selects
  the whole terminal on macOS and Ctrl+Shift+V pastes. A paste over 64 KiB now says it is too large instead of vanishing, and the
  composer keeps its draft and sends no Enter. No default changes.

  </details>
- fix(agents): offer Skip on Codex's update page for standalone, Bun, pnpm and Homebrew installs ([#5476](https://github.com/mihazs/lazysh/pull/5476))

  <details><summary>Details</summary>

  On a managed Herdr host, a freshly started Codex that was not installed with npm now accepts **Skip** on its update page. On a narrow terminal, the standalone installer's command is also shown without a stray space inside its address.

  </details>
- fix(voice): download the Parakeet model again after its publisher replaced the archive ([#5522](https://github.com/mihazs/lazysh/pull/5522))

  <details><summary>Details</summary>

  On 2026-12-25 the publisher replaced the pinned archive with one that keeps the encoder weights in a separate file, so
  the download was refused. The app now accepts the new archive (488,140,948 bytes) and extracts the weights file. A
  model installed by an earlier version is not accepted: remove it and download it again.

  </details>
- fix(companion): retry a failed connection to the release server before reporting it unavailable ([#5514](https://github.com/mihazs/lazysh/pull/5514))

  <details><summary>Details</summary>

  Checking for, installing or updating the host companion no longer fails on one refused or reset connection to GitHub. A connection that was never established is tried twice more, after 250 ms and 1 s. TLS, redirect and release checks are unchanged.

  </details>
- fix(multiplexers): open the tab that holds a notification's pane ([#5331](https://github.com/mihazs/lazysh/pull/5331))

  <details><summary>Details</summary>

  With two connections to one host, a notification or inbox row could open the plain shell and focus
  no pane. It now opens the tab attached to the tmux or rmux server, Zellij session or Herdr server
  that the report names.

  </details>
- fix(agents): keep an Antigravity conversation open when its history is too long to reload ([#5462](https://github.com/mihazs/lazysh/pull/5462))

  <details><summary>Details</summary>

  Reload conversation history ended the conversation when the replay was over the size limit. It now stays open and says
  the history could not be reloaded. Hosts need the updated companion.

  </details>
- feat(agents): show local tmux agents in the Agent view on macOS ([#5318](https://github.com/mihazs/lazysh/pull/5318))

  <details><summary>Details</summary>

  The Agent view of a local tmux terminal on macOS listed no report, because the tmux server could not be identified there. Both the app and the companion now identify it, so reports of the attached server appear, and approval requests from a macOS tmux pane can open their terminal. Update the companion to get it.

  </details>
- fix(agents): send to Codex when its status line wraps or carries a warning ([#5500](https://github.com/mihazs/lazysh/pull/5500))

  <details><summary>Details</summary>

  Codex 0.180.0 wraps its status line in a narrow pane, or once the thread title is added to it, and puts its warning count on the shortcuts row. lazysh did not recognise that footer as an idle editor, so Send refused, the first prompt of a new Codex pane included.

  </details>
- fix(agents): stop a question card's keys once a second question is pending ([#5484](https://github.com/mihazs/lazysh/pull/5484))

  <details><summary>Details</summary>

  In the Agent view, an answer that takes several keys (a multi-select, a typed answer, a review page) kept sending them after its card had turned read-only because another question, even an identical one, was still unanswered. The remaining keys are now withheld.

  </details>

## 2.63.0

### Minor Changes

- feat(agents): read Qwen Code, Crush and OpenClaw sessions in Chat ([#5425](https://github.com/mihazs/lazysh/pull/5425))

  <details><summary>Details</summary>

  Choose the agent in Chat, find its recorded sessions on the host and open one. Each is read-only history: there is no live view or input for these agents yet. Update the host companion to get it.

  </details>
- feat(agents): list running Claude Code sessions that have no hook reports ([#5416](https://github.com/mihazs/lazysh/pull/5416))

  <details><summary>Details</summary>

  On a Linux host, the Agents page now shows Claude Code sessions started without Lazysh hooks, including outside a multiplexer, and drops them when they exit. They come from Claude Code's own session records and never get terminal input. Turning off Transcript discovery hides them. Update the host companion to get this.

  </details>
- feat(settings): set the host browser Data saver in Preferences without opening a session ([#5415](https://github.com/mihazs/lazysh/pull/5415))

  <details><summary>Details</summary>

  Preferences → Connections holds the same device-wide choice as the host browser settings. It stays off by default.

  </details>

### Patch Changes

- feat(agents): share the Terminal draft in Zellij, RMUX and launched agent terminals ([#5424](https://github.com/mihazs/lazysh/pull/5424))

  <details><summary>Details</summary>

  The Terminal composer now shares its unsent draft with the Agent composer in a Zellij pane (while this terminal is the only client attached to the session), an RMUX pane and a terminal that New agent launched without a multiplexer, as tmux and Herdr panes already do. An image attached in the Agent view can be previewed in the Terminal composer until the app is closed. Sending a shared draft now reads the pane again first, so a pane switched with the multiplexer's own keys no longer receives the previous pane's draft. No default changes.

  </details>
- fix(agents): keep an Antigravity conversation open when the agent reports changes between turns ([#5446](https://github.com/mihazs/lazysh/pull/5446))

  <details><summary>Details</summary>

  A command list, mode or usage update sent after a turn, or a vendor extension message, no longer ends the conversation. Update the host companion to get the fix.

  </details>
- fix(agents): follow Claude Code's new question dialog in the Agent view ([#5433](https://github.com/mihazs/lazysh/pull/5433))

  <details><summary>Details</summary>

  Claude Code 2.1.354 draws `AskUserQuestion` with a new header, footer and review page. The question card
  follows its pages again, so answering several questions no longer stops after the first one. On Zellij,
  a question behind a status report that stays on working is now shown after 10 seconds, read-only until
  the agent reports that it is waiting.

  </details>
- fix(agents): keep what you typed when switching from the Agent view to the terminal ([#5417](https://github.com/mihazs/lazysh/pull/5417))

  <details><summary>Details</summary>

  Text typed in the Agent view just before the switch now reaches the agent's input box at once, and a write already replacing the box is finished instead of stopping with the box empty.

  </details>
- fix(mosh): stop delayed SSH diagnostics from failing Herdr entry over Mosh ([#5443](https://github.com/mihazs/lazysh/pull/5443))

  <details><summary>Details</summary>

  A Mosh connection that opens a guarded Herdr session no longer fails with "could not establish its selected display binding" when `mosh-server` writes its startup text after the launcher has exited.

  </details>
- fix(agents): send no Enter when a prompt changes while the highlight moves to your choice ([#5436](https://github.com/mihazs/lazysh/pull/5436))

  <details><summary>Details</summary>

  A dialog with the same title and option label but different text above the options, such as a trust prompt for another folder,
  is now refused. Scrolling lists work as before. A replacement that looks identical on screen still cannot be detected.

  </details>
- perf(agents): keep the app responsive while older turns load in the Agent view ([#5376](https://github.com/mihazs/lazysh/pull/5376))

  <details><summary>Details</summary>

  A conversation still shows its newest turn first. The older turns now mount in small slices instead of one long task, and the view stays at the latest message if the host answers meanwhile.

  </details>

## 2.62.0

### Minor Changes

- feat(companion): offer to update an older companion on 64-bit Windows hosts ([#5356](https://github.com/mihazs/lazysh/pull/5356))

  <details><summary>Details</summary>

  The app now asks **Update the host companion to match this app?** (Always, Not now or Never) on a Windows OpenSSH host whose companion cannot update itself, as it already does on Linux and macOS. Installing over a Windows companion too old to have `lazysh-agent update` now works instead of failing, and the new copy is used without reconnecting.

  </details>
- feat(desktop): Jump To in a tmux terminal of a WSL distribution ([#5383](https://github.com/mihazs/lazysh/pull/5383))

  <details><summary>Details</summary>

  A tmux session attached in a Windows WSL target now has Jump To, navigation and the tab strip, and its Agent view lists the reports of the attached tmux server. Both are read inside the distribution.

  </details>
- feat(agents): show a Codex reply in the Agent view while it is being written ([#5369](https://github.com/mihazs/lazysh/pull/5369))

  <details><summary>Details</summary>

  When the Codex terminal uses the Codex app-server daemon, the Agent view now shows the reply as it grows instead of only after Codex records it. It needs the daemon to be running and a host companion from this release on Linux or macOS. The companion only reads: approvals and questions are still answered as before, and without the daemon nothing changes.

  </details>
- feat(agents): show the GitHub Copilot CLI autopilot objective in the Agent view ([#5384](https://github.com/mihazs/lazysh/pull/5384))

  <details><summary>Details</summary>

  The goal row shows the `/autopilot` objective of a Copilot CLI session with its status and follows updates, pause, completion and clearing. The empty turns that each autopilot continuation added are gone. This needs an updated companion on the host.

  </details>
- feat(agents): keep the Agent view's mode chips current, and show them for GitHub Copilot CLI ([#5390](https://github.com/mihazs/lazysh/pull/5390))

  <details><summary>Details</summary>

  The header showed an old or no mode in several cases found by driving the real CLIs. It now follows the mode each Claude Code prompt was sent in and the one the mode button reads back, a Codex Shift+Tab or `/permissions` change before the next turn, Kimi Code's Plan mode and Grok Build's always-approve. GitHub Copilot CLI panes now show their mode, permission mode and model. Update the companion to get these.

  </details>

### Patch Changes

- fix(terminal): keep lazysh running when Windows resets the graphics device under the Native terminal ([#5362](https://github.com/mihazs/lazysh/pull/5362))

  <details><summary>Details</summary>

  A driver reset or update no longer freezes the Native terminal or closes the app. The terminal is drawn again on a new device, also with other terminals open in the background.

  </details>
- fix(agents): show the model Kimi Code switched to in the Agent view ([#5399](https://github.com/mihazs/lazysh/pull/5399))

  <details><summary>Details</summary>

  After `/model` in the terminal, the Agent view header and model badge for Kimi Code kept the model and thinking effort the session started with. They now follow the switch. This needs the updated host companion.

  </details>
- fix(agents): show Codex renames and shell edits, and Kimi Code tool calls, in the Agent view ([#5387](https://github.com/mihazs/lazysh/pull/5387))

  <details><summary>Details</summary>

  A file Codex renames now draws a rename card. Codex shell commands are shown as the command itself, without the
  `bash -lc` wrapper, so the files they change are listed. The Kimi Code records view now shows tool calls and their
  results, including the file cards. Hosts need the updated companion.

  </details>
- fix(accessibility): let TalkBack read terminal rows by touch and stop it repeating old output ([#5347](https://github.com/mihazs/lazysh/pull/5347))

  <details><summary>Details</summary>

  With TalkBack on, touching a terminal row now reads it, steady output is read once instead of from the start each time, and lines added together are read in order. A session that uses the Native engine also waits for long output to be spoken before queuing more.

  </details>
- fix(companion): install the companion from the Windows app again ([#5383](https://github.com/mihazs/lazysh/pull/5383))

  <details><summary>Details</summary>

  Install companion failed from the Windows app on Linux and macOS hosts and in WSL distributions, because the app carried its install scripts with Windows line endings. Managed Herdr install was affected the same way.

  </details>
- fix(android): use app shortcuts from a hardware keyboard on the native terminal ([#5336](https://github.com/mihazs/lazysh/pull/5336))

  <details><summary>Details</summary>

  With the Native terminal engine, hardware shortcuts such as Ctrl+Shift+P, A, W and F went to the program instead of the app.
  Shift+PageUp and Shift+PageDown now scroll the history, and the toolbar's Ctrl and Alt apply to hardware keys.

  </details>
- fix(agents): show a running workflow's tokens and tool calls in the Agent view ([#5397](https://github.com/mihazs/lazysh/pull/5397))

  <details><summary>Details</summary>

  A running Claude Code workflow showed 0 tokens and 0 tool calls until it ended. Each agent's figures now come from
  its own conversation file while the run is in progress. Update the host companion to get the fix.

  </details>

## 2.61.0

### Minor Changes

- feat(agents): report Qwen Code sessions with their state through companion hooks ([#5291](https://github.com/mihazs/lazysh/pull/5291))

  <details><summary>Details</summary>

  `lazysh-agent qwen-config` prints a `hooks` block for `~/.qwen/settings.json`; the companion never edits the file. Sessions then show as working, waiting for an approval, answer or plan decision, failed, or done. Qwen Code runs no hook when you cancel a turn with Esc, so the last state stays until the next one.

  </details>
- feat(agents): say on All hosts which host cannot detect running agent processes ([#5205](https://github.com/mihazs/lazysh/pull/5205))

  <details><summary>Details</summary>

  The All hosts board now shows the same note as a single host's Agents page, with the host's name.

  </details>
- feat(agents): allow once or reject an OpenCode permission request without its background service ([#5243](https://github.com/mihazs/lazysh/pull/5243))

  <details><summary>Details</summary>

  On tmux, the Agent view now shows the permission prompt of `opencode --standalone` as a card. Always allow, and commands too long for OpenCode's panel, still need the terminal.

  </details>
- feat(agents): preview large images in the Agent view instead of only those up to 48 KiB ([#5333](https://github.com/mihazs/lazysh/pull/5333))

  <details><summary>Details</summary>

  The host companion now sends a reduced copy of a larger PNG or JPEG you attached, such as a phone screenshot. It works for images up to 8 MiB and 16 megapixels. Update the host companion to get it.

  </details>
- feat(usage): allow or forbid account usage reads from the host settings ([#5265](https://github.com/mihazs/lazysh/pull/5265))

  <details><summary>Details</summary>

  Host settings now has an "Allow account usage reads on this host" switch, so it no longer needs a terminal on the host. It is on by default.

  </details>
- feat(home): connect from a host row, offer the host's sessions and preview live ones ([#5320](https://github.com/mihazs/lazysh/pull/5320))

  <details><summary>Details</summary>

  On the phone home, a host with saved credentials now connects from its row, with **Cancel**, instead of opening the connection dialog; the dialog still opens for a host key or an error. A sheet then offers its multiplexer sessions and recent project directories, with **Skip**. Active sessions and the session switcher show a miniature of the last terminal lines, and **Add host** is now a floating button.

  </details>
- feat(agents): start an agent in the attached rmux session with New agent ([#5326](https://github.com/mihazs/lazysh/pull/5326))

  <details><summary>Details</summary>

  New agent now opens a window in the rmux session a terminal is attached to, on that session's server, with the same reviewed folder or Git worktree plan as tmux. Before, the button was missing for rmux.

  </details>
- feat(agents): enter your OpenAI API key for Codex sign-in in a masked field ([#5223](https://github.com/mihazs/lazysh/pull/5223))

  <details><summary>Details</summary>

  On a tmux host, Codex's first-run API key page now has a masked field and Send in the Agent view. The key is typed into the Codex pane once and is never kept in a draft, the conversation or app storage.

  </details>
- feat(rmux): use rmux sessions in local terminals on Windows ([#5329](https://github.com/mihazs/lazysh/pull/5329))

  <details><summary>Details</summary>

  An installed native rmux is now listed for a local session on Windows, attaches through ConPTY, and its windows and panes can be managed and selected from Sessions. Jump To and confirmed Agent view input are not offered for rmux on Windows.

  </details>
- feat(approvals): the host keeps a record of how each permission request ended ([#5290](https://github.com/mihazs/lazysh/pull/5290))

  <details><summary>Details</summary>

  `lazysh-agent approval-history` lists the latest 500 hook requests with their result (allowed, denied, expired or withdrawn). The record holds no tool input or message.

  </details>

### Patch Changes

- fix(android): keep the lazysh mark on screen while the app starts ([#5304](https://github.com/mihazs/lazysh/pull/5304))

  <details><summary>Details</summary>

  The mark no longer disappears between the Android splash screen and the startup cover.

  </details>
- fix(android): open the camera from the attachment Photo button ([#5293](https://github.com/mihazs/lazysh/pull/5293))

  <details><summary>Details</summary>

  On Android 11 and newer, Photo or camera opened the file picker because the app could not see the camera app. It now
  opens the camera, and the picture you take is added to the attachment draft without being uploaded.

  </details>
- fix(agents): read real Grok Build sessions and hide Gemini CLI's injected context ([#5319](https://github.com/mihazs/lazysh/pull/5319))

  <details><summary>Details</summary>

  The Agent view could not open a Grok Build 1.0.116 conversation, because the session file records every hook run. A Gemini CLI conversation no longer starts with the context the CLI injects, and tool output loses its `<untrusted_context>` wrapper. Update the companion on the host to get this.

  </details>
- feat(notifications): say what can delay or drop UnifiedPush notifications on Android ([#5306](https://github.com/mihazs/lazysh/pull/5306))

  <details><summary>Details</summary>

  The setup and privacy details now state that delivery is not guaranteed, that battery restrictions, Android power saving or a missing network can delay or drop notifications, and that a force-stopped app receives nothing until you open it again.

  </details>
- feat(agent): hold the done notification of Codex, OpenCode, Grok Build and Gemini CLI while work runs ([#5327](https://github.com/mihazs/lazysh/pull/5327))

  <details><summary>Details</summary>

  Update the host companion to get this. A session whose turn ended with a sub-agent (or a Grok Build background command) still running no longer sends "done" until that work ends, its agent process exits, or an hour has passed, as Claude Code sessions already did.

  </details>
- fix(android): make the Android app about 7.5 MB smaller to download and install ([#5297](https://github.com/mihazs/lazysh/pull/5297))

  <details><summary>Details</summary>

  The release APK shipped the C++ runtime with its debug data. It is now stripped, like the app's own library.

  </details>
- fix(apple): open the exact approval request chosen on Apple Watch ([#5289](https://github.com/mihazs/lazysh/pull/5289))

  <details><summary>Details</summary>

  **Review on iPhone** now focuses that request in the Agents view, or says it was already answered. It still sends no decision.

  </details>
- fix(usage): follow the pane's agent and show the background collector in local sessions ([#5317](https://github.com/mihazs/lazysh/pull/5317))

  <details><summary>Details</summary>

  In a local tmux or Herdr terminal the status bar kept showing the default account, and the usage page had no background collection status. Both now work on this device as they do on a host, through the local companion.

  </details>
- fix(rmux): follow Jump To across rmux sessions and offer it in local sessions ([#5329](https://github.com/mihazs/lazysh/pull/5329))

  <details><summary>Details</summary>

  After a jump to another session, rmux 0.11.0 was still reported at the session it was attached to, over SSH, Mosh and on this device. A Linux local rmux 0.11.0 session now also shows Jump To and accepts confirmed Agent view input.

  </details>

## 2.60.1

### Patch Changes

- fix(agents): use the Claude Settings card again on Claude Code 2.1.354 ([#5259](https://github.com/mihazs/lazysh/pull/5259))

  <details><summary>Details</summary>

  Claude Code 2.1.354 redrew `/config`, `/status`, `/usage` and `/stats`, which left the Agent view card without its Config switches and with the tabs and Close disabled. The card reads both the new and the older screens.

  </details>
- fix(agents): send a mirrored draft from Agent view to Codex, OpenCode, Zellij and stock Herdr ([#5226](https://github.com/mihazs/lazysh/pull/5226))

  <details><summary>Details</summary>

  Send kept the draft forever once it had been copied into the agent's input box. It now empties that box, checks it is empty, and sends the draft once. A box edited in the terminal is left alone.

  </details>
- fix(agents): drop turns undone in Kimi Code from the Agent view ([#5253](https://github.com/mihazs/lazysh/pull/5253))

  <details><summary>Details</summary>

  After `/undo` or the undo picker in Kimi Code, the read-only records view now shows the conversation as the agent holds it. Update the companion on the host to get it.

  </details>
- fix(android): move with the number pad while NumLock is off on the native terminal ([#5263](https://github.com/mihazs/lazysh/pull/5263))

  <details><summary>Details</summary>

  On a hardware keyboard with NumLock off, the number pad's arrows, Home, End, Page Up, Page Down, Insert and Delete did nothing when the native terminal engine was selected. They now reach the program as those keys.

  </details>
- fix(hooks): use the Hooks panel on Windows hosts over SSH ([#5268](https://github.com/mihazs/lazysh/pull/5268))

  <details><summary>Details</summary>

  Discovery, Inspect, Install and Remove were refused on a Windows SSH host with "Hook setup requires an identified Unix SSH shell", and drive-letter profile folders were rejected.

  </details>

## 2.60.0

### Minor Changes

- feat(agents): read quick Herdr command output over SSH in Agent view ([#5236](https://github.com/mihazs/lazysh/pull/5236))

  <details><summary>Details</summary>

  On a Linux SSH host that runs its own Herdr and a current lazysh companion, **View output** now reads the tab a quick command started, without focusing it or typing into it. Local terminals, managed Herdr and other hosts still say that output is unavailable.

  </details>
- feat(agents): stop a running reply in the private Codex Plan conversation ([#5244](https://github.com/mihazs/lazysh/pull/5244))

  <details><summary>Details</summary>

  Native Codex in Plan mode now has a Stop button while Codex is working, including while it waits on a question. The conversation stays open for your next message.

  </details>

### Patch Changes

- fix(rmux): say which rmux versions Sessions accepts and where Jump To works ([#5261](https://github.com/mihazs/lazysh/pull/5261))

  <details><summary>Details</summary>

  The Limited notice no longer says Jump To and Chat input are unavailable for rmux altogether: they need an
  rmux 0.11.0 session attached over SSH or Mosh. The unsupported-rmux notice now names wire versions 8 and 9.

  </details>
- fix(agents): keep both drafts when another window saved one first ([#5241](https://github.com/mihazs/lazysh/pull/5241))

  <details><summary>Details</summary>

  When a fresh agent pane reports its conversation, an unsent message now moves only if the saved drafts have not changed. If another window saved text for that conversation in the meantime, both drafts are kept and your editor keeps showing your own.

  </details>
- feat(terminal): keep the terminal readable by Narrator and NVDA on Windows ([#5238](https://github.com/mihazs/lazysh/pull/5238))

  <details><summary>Details</summary>

  New sessions use xterm.js while Narrator or another Windows screen reader is running, even if Native is chosen and in-app announcements are off.

  </details>
- fix(agents): switch Codex Session status tabs after Codex has copied the status ([#5230](https://github.com/mihazs/lazysh/pull/5230))

  <details><summary>Details</summary>

  In a managed Herdr pane, after Copy all in Codex's panel, the Overview, Configuration and Session buttons in Agent view were refused until the panel was reopened.

  </details>
- fix(companion): answer at once while a Windows host updates its companion ([#5245](https://github.com/mihazs/lazysh/pull/5245))

  <details><summary>Details</summary>

  The command that started an automatic companion update on a Windows host waited until the update finished, holding the SSH channel open. The reply now returns right away and the update carries on in the background.

  </details>
- fix(sync): keep a category's buttons off until your choice is saved ([#5256](https://github.com/mihazs/lazysh/pull/5256))

  <details><summary>Details</summary>

  Ticking Settings or Credentials in encrypted sync no longer enables Preview and Upload before you save; they also turn off as soon as you clear the box.

  </details>
- fix(terminal): tell programs about focus changes on the Native engine ([#5237](https://github.com/mihazs/lazysh/pull/5237))

  <details><summary>Details</summary>

  A program that enables focus events (as vim and tmux can) now learns when the terminal gains or loses focus on the Native engine, as it already does with xterm.js.

  </details>
- fix(tmux): keep Jump To when a busy host drops the attach handshake ([#5233](https://github.com/mihazs/lazysh/pull/5233))

  <details><summary>Details</summary>

  On a loaded host, tmux could discard the line that identifies a newly attached terminal before SSH had read it, so the session opened without Jump To. The attach shell now waits for lazysh to read that line before it starts tmux.

  </details>
- fix(agents): say how many Claude Config settings the Agent view card does not show ([#5246](https://github.com/mihazs/lazysh/pull/5246))

  <details><summary>Details</summary>

  When Claude Code draws only part of its `/config` list, the card now gives the number of settings left out instead of looking complete.

  </details>
- feat(agents): show text typed in the Gemini CLI input box in the Agent view ([#5248](https://github.com/mihazs/lazysh/pull/5248))

  <details><summary>Details</summary>

  A message started in the Gemini CLI terminal (0.72.0) now appears in the Agent view composer. It is read only: lazysh does not write into Gemini's box, and Send stays held while that box holds text.

  </details>
- fix(agents): show a read-only model badge for Cline, Copilot, Kimi, Droid, Cursor, Amp and Pi ([#5240](https://github.com/mihazs/lazysh/pull/5240))

  <details><summary>Details</summary>

  The Agent view now says the model cannot be changed from here for these agents. The Cline badge, which never appeared because
  the host reports the agent as "Cline CLI", shows again with the model and effort Cline's settings name.

  </details>
- fix(terminal): redraw the Native terminal at the right scale after moving to another screen ([#5234](https://github.com/mihazs/lazysh/pull/5234))

  <details><summary>Details</summary>

  Moving the window to a display with another scale factor now places the Native surface and measures its cells again, even when the pane keeps the same size.

  </details>

## 2.59.0

### Minor Changes

- feat(settings): set tmux and Herdr prefix keys in Preferences without a session ([#5206](https://github.com/mihazs/lazysh/pull/5206))

  <details><summary>Details</summary>

  Preferences → Keyboard and gestures → Multiplexer prefix key holds the same saved keys as the shortcut panel in Workspaces (tmux also covers rmux).

  </details>
- feat(agents): sign in to a new Claude Code from the Agent view ([#5222](https://github.com/mihazs/lazysh/pull/5222))

  <details><summary>Details</summary>

  The first-run sign-in method page now shows as tappable options, and the sign-in code page shows the full address with a masked field for the code (tmux).

  </details>

### Patch Changes

- fix(agents): let managed Herdr folder trust be answered from the Agent view ([#5218](https://github.com/mihazs/lazysh/pull/5218))

  <details><summary>Details</summary>

  On a managed Herdr, the folder-trust card of a new Claude Code or Codex pane stayed disabled with "This connection cannot safely answer the folder-trust request yet": the card asked the host for the pane while the message box was still being prepared, and was refused as busy. It now waits for that preparation to be released.

  </details>
- fix(terminal): say how an SSH session ended instead of only "Session closed" ([#5217](https://github.com/mihazs/lazysh/pull/5217))

  <details><summary>Details</summary>

  The ended-session notice now names the remote program's exit status or signal, says when the connection to
  the host was lost, and says when the host closed the session without an exit status. Closing a tab yourself
  is unchanged.

  </details>
- fix(zellij): say when Zellij answered Jump To with an empty client list ([#5215](https://github.com/mihazs/lazysh/pull/5215))

  <details><summary>Details</summary>

  Jump To called an empty reply from Zellij an unreadable client list. It now says the list was empty. Jumping stays refused either way, and Refresh reads the list again.

  </details>
- fix(terminal): keep the grid the size of its pane after a lost resize ([#5275](https://github.com/mihazs/lazysh/pull/5275))

  <details><summary>Details</summary>

  A size the app could not send (app locked) or a busy local terminal refused is sent again instead of being forgotten. On Android the native terminal now sizes its cells with the same display density the page uses to size the grid.

  </details>
- fix(agents): stop terminal mirroring from deleting the Agent view draft ([#5273](https://github.com/mihazs/lazysh/pull/5273))

  <details><summary>Details</summary>

  Mirroring is now silent (no status line), and a lagging, partial or empty terminal reading no longer replaces what you are typing.

  </details>
- fix(companion): removing lazysh from a host leaves your Claude settings as they were ([#5224](https://github.com/mihazs/lazysh/pull/5224))

  <details><summary>Details</summary>

  Removing the lifecycle hooks no longer leaves an empty `hooks` object in a Claude Code `settings.json` that had none before. Hooks installed by an earlier version keep the previous behavior.

  </details>
- fix(agents): say when Antigravity history cannot be reloaded ([#5214](https://github.com/mihazs/lazysh/pull/5214))

  <details><summary>Details</summary>

  A failed **Reload conversation history** was reported as a failed reconnect. The current conversation stays open in both cases.

  </details>
- fix(agents): keep a long Antigravity message instead of ending the conversation and losing it ([#5227](https://github.com/mihazs/lazysh/pull/5227))

  <details><summary>Details</summary>

  A message over 32 KB of UTF-8 (for example 17,000 accented characters) was accepted by the box, refused by the host, and the conversation closed with the text gone. A longer paste was also silently cut at 32,768 characters. The whole text now stays in the box with a note about the limit, and Send is off until it fits.

  </details>
- fix(agents): say a question was declined or timed out instead of showing the agent's internal note ([#5220](https://github.com/mihazs/lazysh/pull/5220))

  <details><summary>Details</summary>

  When you declined a Claude Code question, or did not answer it in time, the answered card in the Agent view showed the
  instructions Claude Code writes for its agent. It now says which of the two happened, and keeps any reply you gave.

  </details>
- fix(accessibility): notice a screen reader turned on while a terminal session is open ([#5201](https://github.com/mihazs/lazysh/pull/5201))

  <details><summary>Details</summary>

  When you return to lazysh after turning on TalkBack or another screen reader, open terminal sessions now expose their rows to it without being reopened.

  </details>
- perf(agents): show the newest turn first when a long conversation is opened ([#5213](https://github.com/mihazs/lazysh/pull/5213))

  <details><summary>Details</summary>

  Opening a conversation of more than 40 messages in the Agent view paints its newest turn right away and adds the older turns a moment later.

  </details>
- fix(onboarding): stop the gesture tour from pointing to a bottom bar that is no longer drawn ([#5203](https://github.com/mihazs/lazysh/pull/5203))
- fix(terminal): follow a Herdr pane switch made in lazysh in the composer at once ([#5212](https://github.com/mihazs/lazysh/pull/5212))

  <details><summary>Details</summary>

  After you switched Herdr pane, tab or workspace from lazysh, the Terminal composer could keep the previous pane's draft for up to five seconds. It now re-reads the pane as soon as the switch returns. A switch made inside Herdr itself still shows on the next periodic read.

  </details>
- fix(terminal): redraw the native terminal at its new size as soon as it is resized ([#5275](https://github.com/mihazs/lazysh/pull/5275))

  <details><summary>Details</summary>

  With the Native engine, a shorter terminal could keep drawing the previous, taller grid until the program printed again, leaving its
  bottom rows hidden under the key bar.

  </details>
- fix(agents): say what a new agent on tmux 3.4 takes as its first prompt ([#5228](https://github.com/mihazs/lazysh/pull/5228))

  <details><summary>Details</summary>

  When a longer or multiline first prompt is refused on tmux 3.4, the Agent view now says that one short plain line can still be sent, and keeps your draft.

  </details>
- fix(chat): stop asking for a terminal answer once a question's answer is recorded ([#5225](https://github.com/mihazs/lazysh/pull/5225))

  <details><summary>Details</summary>

  An answered question card in Chat now says only that an answer is recorded.
  An open question that Chat cannot answer still points to the terminal.

  </details>
- fix(notifications): stop pane text from raising a false "multiplexer stopped" alert ([#5211](https://github.com/mihazs/lazysh/pull/5211))

  <details><summary>Details</summary>

  A pane that showed the line `%exit server exited unexpectedly`, such as a log or source file, could be read by the app's tmux control connection as tmux reporting a lost server. Only tmux's own notice now raises the alert.

  </details>
- fix(notifications): open the right pane when another connected host has no companion ([#5208](https://github.com/mihazs/lazysh/pull/5208))

  <details><summary>Details</summary>

  Tapping an Android notification fell back to the inbox whenever any connected host had no companion, or one too old to resolve events. Such a host is now skipped, so the event still opens on the host that raised it. A host that cannot be reached still leads to the inbox.

  </details>
- fix(agents): answer Codex's "Hooks need review" dialog from the Agent view ([#5221](https://github.com/mihazs/lazysh/pull/5221))

  <details><summary>Details</summary>

  With new or changed hooks, the Agent view now shows Codex's three choices. **Trust all and continue** takes a second confirming tap. The hook table behind **Review hooks** has no card yet.

  </details>
- feat(rmux): show Jump To for a local rmux 0.11.0 session on Linux ([#5180](https://github.com/mihazs/lazysh/pull/5180))

  <details><summary>Details</summary>

  A local rmux session attached on this device now gets the same Jump To navigation as a remote one when its capability record is the qualified 0.11.0 release. Any other rmux version stays an ordinary terminal, and the control client always runs rmux itself, never a tmux server with the same label.

  </details>

## 2.58.0

### Minor Changes

- feat(agents): say on the Agents page when a host cannot detect running agent processes ([#5209](https://github.com/mihazs/lazysh/pull/5209))

  <details><summary>Details</summary>

  A host on an unsupported operating system, or one that could not read its process table, now shows a note.
  Reports from agent hooks are listed as before.

  </details>

## 2.57.0

### Minor Changes

- feat(desktop): list, attach and create tmux, Herdr and Zellij sessions inside a WSL distribution ([#5189](https://github.com/mihazs/lazysh/pull/5189))

  <details><summary>Details</summary>

  A Windows WSL target now offers Sessions for the multiplexers the distribution itself has, and a session you attach opens in that distribution and keeps its target when the workspace is restored. Jump To is not offered for a WSL tmux terminal yet, and its Herdr attaches without the private guard.

  </details>

### Patch Changes

- feat(terminal): share the Terminal composer draft with the Agent composer of the same Herdr pane ([#5185](https://github.com/mihazs/lazysh/pull/5185))

  <details><summary>Details</summary>

  A Herdr pane that runs one reported Claude Code or Codex conversation now opens the Terminal composer with that conversation's saved draft, saves edits under the same key and clears it once after a send. The Terminal send reads the pane again first, so a pane that moved on sends nothing.

  </details>
- fix(agents): recover a rejected first Codex prompt before managed Herdr reports it ([#5191](https://github.com/mihazs/lazysh/pull/5191))

  <details><summary>Details</summary>

  When Codex refuses the first long prompt of a new managed Herdr pane before it has reported a conversation, Agent view now offers Discard current agent input, as it does for a reported conversation. Confirming clears the rejected editor after the host verifies it is the same one. The draft and attachments stay in the composer, and the pane's one first Send stays spent. An older managed Herdr keeps the draft held without the control.

  </details>

## 2.56.0

### Minor Changes

- feat(agent): show file cards for Cursor, Amp, Droid and Kimi edits in the Agent view ([#5170](https://github.com/mihazs/lazysh/pull/5170))

  <details><summary>Details</summary>

  Edits, creates and deletes recorded by Cursor (StrReplace, Delete), Amp (edit_file, create_file), Droid (Create) and Kimi (WriteFile, StrReplaceFile) now draw the same file cards as other agents, with Open in Files and Open in Diff.

  </details>

### Patch Changes

- feat(agents): say when Claude's own editor holds a long draft that is partly hidden ([#5173](https://github.com/mihazs/lazysh/pull/5173))

  <details><summary>Details</summary>

  The Agent view composer no longer stays silent when Claude Code's input box has outgrown its rows. It leaves that draft untouched, writes nothing into it, and says so under the field; Send still checks the whole draft before sending.

  </details>
- feat(agents): show Grok Build updates of an unknown type as a "Not shown natively" line in the Agent view ([#5171](https://github.com/mihazs/lazysh/pull/5171))

  <details><summary>Details</summary>

  A standard Grok Build session update the Agent view does not map no longer refuses the whole conversation: it shows as a muted line labelled with its type, and its payload stays private. Grok-specific events that could change the timeline still fail closed.

  </details>

## 2.55.4

### Patch Changes

- feat(agents): send a short first prompt natively to a fresh agent pane on tmux 3.4 ([#5166](https://github.com/mihazs/lazysh/pull/5166))

  <details><summary>Details</summary>

  tmux 3.4 cannot report bracketed paste, so a fresh Claude Code or Codex pane used to keep the first prompt as a draft. A printable single line of at most 128 bytes is now typed into the exact empty editor, read back with the caret at its end and submitted once. Longer, multiline or unverified drafts stay native; no key is sent for them.

  </details>

## 2.55.3

### Patch Changes

- fix(agents): write and send the first prompt natively in a new managed Herdr agent before it reports ([#5159](https://github.com/mihazs/lazysh/pull/5159))

  <details><summary>Details</summary>

  A managed Herdr pane running Claude Code or Codex that has not reported a session yet now shows a native editor for that exact pane and terminal. The first prompt is staged and committed once into the agent's empty editor, only while the running guard advertises prompt streaming and proves the runtime; a replaced runtime, a dialog or a non-empty editor writes nothing. The unresolved first prompt is kept on this device across a reload and a reconnect and blocks a second attempt, and when the same runtime reports its session the field, focus, draft and the unresolved receipt move to its conversation. A guard that cannot stream keeps the whole draft and says why.

  </details>

## 2.55.2

### Patch Changes

- fix(agents): recover from oversized Codex input in managed Herdr ([#5157](https://github.com/mihazs/lazysh/pull/5157))

  <details><summary>Details</summary>

  When Codex refuses an oversized prompt, Agent view reads the live managed Codex editor and caret through the same host receipt and offers Discard current agent input. Confirm it to clear the rejected input; the draft and attachments stay in the composer, and Send becomes available after the host verifies that the same editor is empty. An older managed Herdr keeps the draft held without the control.

  </details>

## 2.55.1

### Patch Changes

- fix(agents): keep a long first prompt for a new managed Herdr agent and open its native trust dialog ([#5154](https://github.com/mihazs/lazysh/pull/5154))

  <details><summary>Details</summary>

  On a managed Herdr, a Claude Code or Codex prompt too long for the launch argument, or over several lines, no longer stops New agent. The agent starts without it, the complete text is saved on this device for exactly that pane and terminal, and it appears unsent in the conversation when the agent reports its session. Nothing is sent until you press Send. A blank Claude Code or Codex start that waits for folder trust or login no longer shows "agent_not_ready" with the launcher left open: the new pane opens and its native dialog card answers the choice. Stock Herdr, Zellij, new terminals and rmux still show the argument limit.

  </details>

## 2.55.0

### Minor Changes

- feat(multiplexer): offer managed Herdr in the host setup card, off by default ([#4912](https://github.com/mihazs/lazysh/pull/4912))

  <details><summary>Details</summary>

  When a host has no Herdr, no default multiplexer and the release lists a managed Herdr for it, the first-connect setup card shows an unchecked box to install it and open it when you connect. Tick the box before choosing Always to install Herdr after the companion and browser shim. A confirmed install selects the managed backend for future connections if the host's default is still empty.

  </details>

## 2.54.3

### Patch Changes

- fix(agents): keep a long first prompt for the new tmux agent pane instead of refusing it ([#5145](https://github.com/mihazs/lazysh/pull/5145))

  <details><summary>Details</summary>

  A Claude Code or Codex prompt beyond the 2,000-byte launch argument no longer stops New agent on tmux. The complete text is saved on this device before the agent starts without it, then appears unsent in that pane's native editor and is sent only when you press Send. A launch whose reply is lost is not repeated, and unclaimed text is offered again in New agent. Herdr, Zellij, new terminals and rmux still show the argument limit.

  </details>

## 2.54.2

### Patch Changes

- fix(agents): write and send the first prompt natively in a fresh agent pane that has not reported yet ([#5140](https://github.com/mihazs/lazysh/pull/5140))

  <details><summary>Details</summary>

  A tmux pane started as `claude` or `codex` itself shows a native editor before the agent reports. The one first prompt is staged and committed only into that agent's exact empty editor, and only for the same process. A replaced process, a shell-started pane or a held dialog writes nothing. When the agent reports, the same field, focus, caret and draft move to its conversation.

  </details>

## 2.54.1

### Patch Changes

- fix(agents): keep managed Herdr from interrupting long native Sends with a background check ([#5138](https://github.com/mihazs/lazysh/pull/5138))

  <details><summary>Details</summary>

  A staged prompt can wait for its current editor observation to finish before the next chunk is sent. It is never resent after dispatch.

  </details>

## 2.54.0

### Minor Changes

- feat(client): repair a host's setup after a companion update and remove lazysh from a host ([#5117](https://github.com/mihazs/lazysh/pull/5117))

  <details><summary>Details</summary>

  After a host's companion is updated, the app re-runs its setup repair, so the browser shim and the hooks you opted into work again without a click. Settings, General, Sign-in on hosts, now shows "On this host" for a host lazysh set up, with Repair when part of it went stale and "Remove lazysh from this host", which puts your shell startup files back byte for byte and removes only the hook entries lazysh added. A separate, unticked choice also deletes the companion from the host (`lazysh-agent uninstall --purge`). Nothing changes on a host that never opted in.

  </details>

### Patch Changes

- feat(agents): stream large managed Herdr prompts with exact guarded receipts ([#5133](https://github.com/mihazs/lazysh/pull/5133))

  <details><summary>Details</summary>

  Supported managed Linux Claude Code and Codex conversations can transfer large prompts in bounded UTF-8 chunks without an arbitrary aggregate app byte limit. A sealed transfer makes no editor changes before its verified, single paste and submission; ambiguous editors and unsupported hosts retain the full native draft. The conversation's exact digest settles delivery. The full native draft and its unresolved digest receipt survive a display reload. Only the original managed server boot and foreground-process fingerprint plus the exact conversation can settle that receipt; missing proof leaves the draft held.

  </details>
- fix(agents): verify the selected Codex rewind prompt on tmux before confirming ([#5120](https://github.com/mihazs/lazysh/pull/5120))

  <details><summary>Details</summary>

  The native host requires the exact chosen prompt's reverse ink in the live transcript before pressing Enter. An ambiguous or unverified selection remains held in Agent view.

  </details>
- fix(agents): stream large OpenCode prompts from Agent view ([#5133](https://github.com/mihazs/lazysh/pull/5133))

  <details><summary>Details</summary>

  For a positively verified normal OpenCode conversation on tmux, single-line and multiline prompts without outer whitespace now stage without the former 64 KiB transport cap. A verified paste separator is removed before one submit, and the exact database digest confirms delivery before the draft clears. Because OpenCode trims leading and trailing whitespace, the composer keeps those drafts and names that runtime constraint. Unqualified editors retain the draft without a Terminal handoff.

  </details>

## 2.53.0

### Minor Changes

- feat(agents): flip Claude Config on/off settings from Agent view ([#5124](https://github.com/mihazs/lazysh/pull/5124))

  <details><summary>Details</summary>

  The Claude Settings card lists the Config rows of a wide pane and offers each on/off setting as a switch. Every key is guarded by a fresh pane read, and the card reports the setting only once Claude Code shows the new value; Claude Code saves it immediately.

  </details>
- feat(agents): navigate Claude Settings tabs on managed Herdr ([#5126](https://github.com/mihazs/lazysh/pull/5126))

  <details><summary>Details</summary>

  Status, Config, Usage and Stats switch natively in a managed Herdr pane when its guard advertises it. Each key is written only while the pane still ends with the Settings card it was read from; an older guard and stock Herdr keep the tabs read-only.

  </details>

### Patch Changes

- fix(agents): verify clipped Claude drafts before sending once ([#5125](https://github.com/mihazs/lazysh/pull/5125))

  <details><summary>Details</summary>

  The native composer asks the tmux host to prove a clipped mirrored draft before submitting. A changed or unreadable draft stays in the composer without another paste.

  </details>

## 2.52.0

### Minor Changes

- feat(agents): navigate Claude Settings tabs in Agent view ([#5121](https://github.com/mihazs/lazysh/pull/5121))

  <details><summary>Details</summary>

  Open and close native Status, Config, Usage, and Stats views in a guarded tmux session. Each tab move verifies the current pane before sending the next key.

  </details>

### Patch Changes

- fix(agents): open fresh Claude Code conversations in Agent view before the first prompt ([#5121](https://github.com/mihazs/lazysh/pull/5121))

  <details><summary>Details</summary>

  A verified Claude Code startup report in a Linux tmux pane opens an empty conversation with an editable draft. Send checks the live pane and Claude editor, and the first reply appears in the same Agent view.

  </details>
- fix(agents): choose Claude’s first-run theme in managed Herdr Agent view ([#5121](https://github.com/mihazs/lazysh/pull/5121))

  <details><summary>Details</summary>

  Agent view can select a theme in a verified fresh Claude Code pane before the conversation exists. The running managed Herdr guard checks the complete screen and the current process before moving the highlight or confirming the choice.

  </details>
- fix(agents): recover a mirrored Claude draft without opening Terminal ([#5121](https://github.com/mihazs/lazysh/pull/5121))

  <details><summary>Details</summary>

  When the exact editor text cannot be proved, a separately confirmed native action discards the current Claude editor while preserving the full Agent draft. Each clear step must prove the same normal editor and strictly shrinking visible content; a new Send is required after a verified empty editor.

  </details>

## 2.51.0

### Minor Changes

- feat(companion): choose the hooks of detected agents in the Set up this host card ([#5114](https://github.com/mihazs/lazysh/pull/5114))

  <details><summary>Details</summary>

  When lazysh finds an agent with a profile folder on the host (Claude Code, Codex, Droid, Gemini CLI, Cursor CLI, OpenCode, Cline and the other agents with managed setup), the Set up this host card lists a ticked box for its lifecycle hooks, and Always installs the ticked ones with the companion and the browser shim, each against the plan the companion reports. An agent that already has hooks of its own is shown and left as it is, and a profile folder is never created. Hooks are written only after you tick and answer: with Always remembered for a host, a new agent is offered in a Set up agent hooks card instead of being set up silently, and so is a host whose companion was only just installed. Kimi and Aider keep their manual cards under Agents settings.

  </details>

### Patch Changes

- fix(agents): switch Codex Session status tabs in Agent view on stock Herdr and Zellij ([#5116](https://github.com/mihazs/lazysh/pull/5116))

  <details><summary>Details</summary>

  Agent view now opens Codex `/status` on Zellij and moves between Overview, Configuration and Session with Left and Right on stock Herdr and Zellij. The pane is read again right before the arrows and nothing is written unless it still shows the same status panel once.

  </details>
- feat(agents): type a Claude Code API key or login code in a masked field in Agent view ([#5103](https://github.com/mihazs/lazysh/pull/5103))

  <details><summary>Details</summary>

  On a tmux host, a Claude Code page that asks for a key or a code now has a masked field and Send in the card. The value is sent once, only while the pane still shows that field, and is never kept in the draft, the conversation or storage. Codex, Herdr, Zellij and rmux keep the read-only note.

  </details>
- fix(agents): send verified multiline Claude drafts from Agent view ([#5106](https://github.com/mihazs/lazysh/pull/5106))

  <details><summary>Details</summary>

  Claude drafts visible in tmux can be sent from the native composer after the host checks line breaks and wrap spaces. If the editor changes before submission, the draft stays in Agent view.

  </details>

## 2.50.0

### Minor Changes

- feat(settings): manage Apple speech language assets in Preferences without a session ([#5090](https://github.com/mihazs/lazysh/pull/5090))

  <details><summary>Details</summary>

  Preferences → Dictation models now also installs and releases Apple SpeechAnalyzer language assets without an open terminal session. Voice keeps engine and language choice and links to the page. The page is locked while dictation records or transcribes, and closing it cancels only its own install.

  </details>
- feat(agent): show the run id, start time and resumed run in the workflow explorer ([#5089](https://github.com/mihazs/lazysh/pull/5089))

  <details><summary>Details</summary>

  The workflow explorer now shows "Run <id> · Started <time of day>" under its header, and "Resumed from <run id>" for a workflow resumed from an earlier run. The companion sends the resumed run as `resumedFromRunId`; an older companion simply shows no resume row.

  </details>
- feat(home): list active sessions above saved connections on the phone home ([#5094](https://github.com/mihazs/lazysh/pull/5094))

  <details><summary>Details</summary>

  Each card shows the session name, host, transport and last output line, and opens that session. The session switcher gains a Home entry that returns to the phone home while the sessions stay connected.

  </details>
- feat(agent): list files changed by perl -i, git apply, xargs, sh -c and find -exec ([#5084](https://github.com/mihazs/lazysh/pull/5084))

  <details><summary>Details</summary>

  The "Files this command appears to have changed" list in the Agent view now also reads `perl -i`, the files of a `git apply` heredoc patch, and the command inside `sh -c`, `xargs` and `find -exec`. Files named only on stdin or by a patch file are still left out.

  </details>
- feat(repository): add an opt-in Highlight syntax toggle to the side-by-side diff ([#5088](https://github.com/mihazs/lazysh/pull/5088))

  <details><summary>Details</summary>

  Each side of a changed file is coloured by its own path (renamed files by old and new path) with the same 100,000 character and 2,000 row bounds as the Files preview. The highlighter restarts at each hunk. Plain text stays the default.

  </details>
- feat(agents): choose and confirm Claude Code rewind in Agent view ([#4389](https://github.com/mihazs/lazysh/pull/4389))

  <details><summary>Details</summary>

  Rewind opens a native picker. Edit and resend highlights a verified earlier prompt. On tmux, the separate restore chooser shows the actual effect and warning and requires a second explicit confirmation for every supported restore. Unverified backends and clipped effects remain native read-only.

  </details>

### Patch Changes

- feat(agents): show Codex records of an unknown type as a "Not shown natively" line in the Agent view ([#5104](https://github.com/mihazs/lazysh/pull/5104))

  <details><summary>Details</summary>

  A Codex session record or event the Agent view does not map is no longer dropped: it shows as a muted line labelled with its type. Its payload stays private, and Codex's own housekeeping records (token counts, turn settings, streaming deltas) stay hidden.

  </details>
- feat(terminal): keep xterm.js on a device whose GPU cannot draw a test frame ([#5097](https://github.com/mihazs/lazysh/pull/5097))

  <details><summary>Details</summary>

  The native terminal probe now draws and reads back a tiny offscreen frame inside its 2 s budget. A driver that creates a device but cannot draw is refused, and Settings, Terminal engine shows why.

  </details>
- refactor(build): move the pure tmux, Herdr and Zellij parsers and command builders into a Tauri-free crate ([#5107](https://github.com/mihazs/lazysh/pull/5107))

  <details><summary>Details</summary>

  Slice 2b of #2743. `packages/multiplexer-protocol` holds the tmux-family tree parser and action command builder, the server selection, the Herdr snapshot parser and action builder, and the Zellij tab, pane and client parsers with their pure tests. The app re-exports them and behaves as before.

  </details>
- fix(agents): release a staged prompt's saved marker when the transfer stops before it is sent ([#5093](https://github.com/mihazs/lazysh/pull/5093))

  <details><summary>Details</summary>

  Hiding the Agent view or rechecking the conversation during a large prompt transfer no longer leaves Send blocked. Only a prompt that was never submitted is released, and a submitted prompt stays held until the conversation confirms it.

  </details>
- feat(notifications): report a tmux server that exited unexpectedly to the relay ([#5100](https://github.com/mihazs/lazysh/pull/5100))

  <details><summary>Details</summary>

  When tmux itself reports that its server exited unexpectedly while an SSH terminal is attached, the app now asks the host companion to queue one multiplexer-stopped alert over the SSH connection that survived it, with a fixed ID so a retry notifies once. Clean detaches, closing the tab and dropped connections are never reported, and nothing is sent while relay delivery is off. Mosh and ET sessions are not covered yet.

  </details>
- feat(terminal): share the Terminal composer draft with the Agent composer of the same tmux pane ([#5092](https://github.com/mihazs/lazysh/pull/5092))

  <details><summary>Details</summary>

  In a tmux pane that runs one reported agent, the Terminal composer and the Agent composer now show one unsent draft with its attachments: an edit in either view is there when you switch to the other, and a send from the Terminal composer clears it once. A failed send keeps the draft. The draft follows the verified pane, so another pane or conversation never receives it, and nothing is sent from the Terminal composer while the pane is being read again. Panes without a linked agent, Herdr and Zellij keep their own Terminal draft for now.

  </details>

## 2.49.1

### Patch Changes

- fix(agents): keep unresolved native transfer holds after draft expiry ([#5033](https://github.com/mihazs/lazysh/pull/5033))

  <details><summary>Details</summary>

  Ordinary draft text and attachment retention stays unchanged. Retain only bounded transfer metadata after expiry or eviction until the existing verified settlement or deliberate recovery, preventing a second send and preserving newly typed text.

  </details>
- fix(agents): show Codex's actual prompt limit in borderless Agent view sessions ([#5033](https://github.com/mihazs/lazysh/pull/5033))

  <details><summary>Details</summary>

  When Codex itself refuses a prompt, the composer keeps the full draft and reports the runtime limit instead of showing only a delivery receipt. A narrow editor can wrap the warning across rows without hiding the actual limit.

  </details>
- feat(agents): discard oversized rejected Codex input without opening Terminal ([#5033](https://github.com/mihazs/lazysh/pull/5033))

  <details><summary>Details</summary>

  A separately confirmed action clears the current agent editor, not the retained native draft. Send is restored only after the guarded tmux host verifies an empty Codex editor.

  </details>
- fix(agents): stream large native tmux prompts without a fixed message cap ([#5033](https://github.com/mihazs/lazysh/pull/5033))

  <details><summary>Details</summary>

  Claude Code and Codex on tmux can submit a large draft from a freshly verified empty editor without repeating it or imposing the former 64 KiB message cap. Transfer is cancellable until the final paste; the full draft is retained until the conversation confirms its exact digest. Actual Codex length refusals appear natively. Other backends and the agents themselves may still impose limits.

  </details>
- fix(agents): retain unresolved streamed prompt receipts across reconnects ([#5033](https://github.com/mihazs/lazysh/pull/5033))

  <details><summary>Details</summary>

  A streamed prompt stays blocked from resubmission after the app reconnects or reloads. The existing saved draft carries a bounded digest and source receipt before the final host commit; a storage failure cancels staging rather than risking an unprotected send. A new exact conversation receipt settles the transfer without discarding later edits. No automatic resend or Terminal handoff is offered.

  </details>
- fix(agents): stream native drafts beyond localStorage quota with a durable receipt ([#5033](https://github.com/mihazs/lazysh/pull/5033))

  <details><summary>Details</summary>

  The composer saves a transfer receipt next to the draft and waits for it before sending. If persistence is unavailable, a stage is cancelled without submitting and the draft stays in Agent view.

  </details>

## 2.49.0

### Minor Changes

- feat(agents): open new agents in native Windows terminals ([#4890](https://github.com/mihazs/lazysh/pull/4890))

  <details><summary>Details</summary>

  Choose a Windows folder or Git worktree from Agent view. Windows command shims start with zero arguments and keep the initial prompt as an unsent draft.

  </details>
- feat(settings): manage the Parakeet dictation model in Preferences without a session ([#5071](https://github.com/mihazs/lazysh/pull/5071))

  <details><summary>Details</summary>

  Preferences → Dictation models now also downloads and removes the local Parakeet model without an open terminal session. Voice keeps engine choice and recording and links to the page. The page is locked while dictation records or transcribes or cancelled native work is still finishing, and closing it cancels only its own download.

  </details>
- feat(agent): list the files a shell command changed in the Agent view ([#5072](https://github.com/mihazs/lazysh/pull/5072))

  <details><summary>Details</summary>

  A successful shell command in the Agent view now lists the files its text plainly writes (redirects, tee, touch, rm, mv, cp and sed -i) under "Files this command appears to have changed", with Open in Files and Open in Diff buttons. Paths the shell would expand and relative paths after a cd are left out.

  </details>
- feat(agents): read quick tmux command output in Agent view ([#4978](https://github.com/mihazs/lazysh/pull/4978))

  <details><summary>Details</summary>

  Open or refresh the recent output of a quick command directly in Agent view. Reading the original tmux pane preserves your draft and terminal focus.

  </details>

### Patch Changes

- fix(zellij): Jump To works when a pane runs a multiline command on older Zellij ([#5066](https://github.com/mihazs/lazysh/pull/5066))

  <details><summary>Details</summary>

  On Zellij 0.45.1 and 0.46.0 a focused pane running a multiline command no longer makes Jump To refuse with an unreadable client list. Jump To still refuses when it cannot tell how many displays are attached, or when more than one is.

  </details>
- fix(agents): preserve draft edits made after a refused send ([#4865](https://github.com/mihazs/lazysh/pull/4865))
- fix(agents): keep sent text out of the Agent view draft ([#4824](https://github.com/mihazs/lazysh/pull/4824))

  <details><summary>Details</summary>

  Ignore old terminal editor text while the pane redraws after a confirmed send. Resume mirroring when the pane clears or shows new text.

  </details>
- fix(herdr): clear Agent view when Codex exits before Herdr detects it ([#5063](https://github.com/mihazs/lazysh/pull/5063))
- fix(agents): keep the Codex Session status card after Codex copies it ([#5064](https://github.com/mihazs/lazysh/pull/5064))

  <details><summary>Details</summary>

  When Codex shows its copy result in the status title row, Agent view keeps the status card and its tabs and Close action.

  </details>
- fix(host-browser): turning Control off during Select no longer leaves the mouse button held ([#5065](https://github.com/mihazs/lazysh/pull/5065))

  <details><summary>Details</summary>

  A Select drag is now sent to the host browser when your finger lifts, so the host never holds a pressed button when you turn Control off, pinch or cancel mid-drag. The selection appears when you lift your finger, not while you drag.

  </details>
- fix(agents): stream Codex history pages beyond the rollout size limit ([#4954](https://github.com/mihazs/lazysh/pull/4954))

  <details><summary>Details</summary>

  Agent view receives progress while the companion reads a large Codex rollout, then opens a verified page. Older and newer pages keep their message anchors, and the current draft stays editable. Cancel ends the owned page read. The streamed reader keeps bounded records, indexes and pages.

  </details>
- fix(agents): restore large unsent drafts after reopening Agent view ([#4775](https://github.com/mihazs/lazysh/pull/4775))

  <details><summary>Details</summary>

  Native drafts now use IndexedDB when available, so the localStorage quota no longer prevents the app from restoring large text. Existing drafts migrate when the database commits. The Agent view preserves its existing send safeguards and reports browser storage failures.

  When Agent view follows the latest turn, it stays there as the composer restores a saved draft. Readers who have scrolled up keep their place.

  Pasting text starts the durable write immediately, so an ordinary reload during the typing debounce can recover the complete draft.

  </details>

## 2.48.1

### Patch Changes

- fix(agents): skip Codex's first-run update from a managed Herdr Agent view ([#4901](https://github.com/mihazs/lazysh/pull/4901))

  <details><summary>Details</summary>

  Tap Skip before there is a conversation when the managed Herdr host supports it. The guard verifies the foreground agent and complete update dialog before sending Escape.

  </details>

## 2.48.0

### Minor Changes

- feat(agents): browse hidden Claude release-note versions in Agent view ([#4742](https://github.com/mihazs/lazysh/pull/4742))

  <details><summary>Details</summary>

  Use the native list controls to reach versions above or below the current
  window, then select a version to open its notes.

  </details>
- feat(agents): browse Codex Session status tabs in Agent view ([#4720](https://github.com/mihazs/lazysh/pull/4720))

  <details><summary>Details</summary>

  On tmux and Managed Herdr, send /status from the composer, browse Overview, Configuration and Session, then close the dialog to return to the composer.

  </details>
- feat(rmux): send ordinary messages from Agent view on verified 0.11 displays ([#4626](https://github.com/mihazs/lazysh/pull/4626))

  <details><summary>Details</summary>

  Claude Code and Codex on a bound rmux 0.11 remote display can receive ordinary native messages using a confirmed pane receipt. Multiline and long (up to 64 KiB) messages require bracketed paste. Older or unbound rmux displays and advanced Agent actions remain limited; a waiting request holds Send without redirecting to Terminal.

  </details>

### Patch Changes

- fix(terminal): open Agents from local toolbar shortcuts and gestures ([#4870](https://github.com/mihazs/lazysh/pull/4870))

  <details><summary>Details</summary>

  Local terminals with a companion now support the configured Agents toolbar key and gestures. The default two-finger upward swipe in a plain terminal now opens Agents on supported local targets as it does on remote hosts.

  </details>
- fix(herdr): explain when Managed Herdr is unavailable on the host ([#4829](https://github.com/mihazs/lazysh/pull/4829))

  <details><summary>Details</summary>

  Saved Managed Herdr connections now identify a missing or unusable managed installation, including when using saved credentials.

  </details>
- fix(terminal): keep blank touches from opening host files ([#4984](https://github.com/mihazs/lazysh/pull/4984))

  <details><summary>Details</summary>

  Tapping the gap below the terminal’s last printed row keeps the file sheet closed, even if the terminal resizes during the tap.

  </details>
- fix(agents): keep draft edits unsent when a pending retry reconnects ([#4852](https://github.com/mihazs/lazysh/pull/4852))
- fix(agents): retry an attachment prompt without replacing the attachment with its host path ([#4848](https://github.com/mihazs/lazysh/pull/4848))
- fix(agents): mirror long Claude Code drafts without pasted-text tokens ([#4531](https://github.com/mihazs/lazysh/pull/4531))

  <details><summary>Details</summary>

  Mirror multi-line and long visible Claude drafts in bounded literal chunks, reading each exact prefix back before writing the next. Respect the editor's measured soft-wrap margin and keep larger clipped or unverifiable drafts native without starting a partial paste; Send is held during mirroring.

  </details>
- fix(agents): recover guarded Herdr binding during brief SSH session pressure ([#4950](https://github.com/mihazs/lazysh/pull/4950))

  <details><summary>Details</summary>

  Agent view can finish binding to the verified Herdr display when the SSH peer briefly refuses a channel for preparation. The composer keeps its draft and still requires an explicit Send.

  </details>
- fix(agents): submit Codex free-text answers that match the placeholder ([#4896](https://github.com/mihazs/lazysh/pull/4896))

  <details><summary>Details</summary>

  Agent view verifies the live editor style and caret before writing or submitting the literal answer “Type your answer”. A missing proof leaves the draft available in Agent view. Updated managed Herdr and tmux both verify the exact editor before sending Enter.

  </details>

## 2.47.2

### Patch Changes

- fix(agents): wait for the next native question page ([#5004](https://github.com/mihazs/lazysh/pull/5004))

  <details><summary>Details</summary>

  Agent view keeps the last confirmed question visible when it cannot read the next page. It waits for the Claude Code review screen before sending Submit answers.

  </details>
- fix(agents): disable composer Stop as soon as a turn ends ([#5002](https://github.com/mihazs/lazysh/pull/5002))

  <details><summary>Details</summary>

  The Stop button can stay visible briefly to avoid flicker, but it no longer sends input after a turn ends. A new turn needs its own confirmation.

  </details>
- fix(agents): refresh the live prompt queue while reading older messages ([#4997](https://github.com/mihazs/lazysh/pull/4997))

  <details><summary>Details</summary>

  Agent view shows prompts entering and leaving the queue without moving the transcript away from the page you are reading.

  </details>
- fix(agents): keep historical questions out of the live composer ([#4996](https://github.com/mihazs/lazysh/pull/4996))

  <details><summary>Details</summary>

  When viewing older pages, Agent view shows recorded questions in place and leaves the live composer and question controls available for the current pane.

  </details>
- fix(agents): keep background work current while reading older messages ([#4997](https://github.com/mihazs/lazysh/pull/4997))

  <details><summary>Details</summary>

  Live task completion now updates the work panel without moving the transcript. An older task launch can no longer bring back a Stop action after the host clears the work list.

  </details>
- fix(agents): keep live turn status current while reading older messages ([#4997](https://github.com/mihazs/lazysh/pull/4997))

  <details><summary>Details</summary>

  Agent view updates the Working and Waiting indicator without moving the transcript or marking earlier tool calls as running.

  </details>
- fix(agents): keep Codex question cards on valid pages ([#5006](https://github.com/mihazs/lazysh/pull/5006))

  <details><summary>Details</summary>

  Agent view keeps the current question visible when Codex reports a page outside the question list. It follows valid page updates as they arrive.

  </details>
- fix(android): preserve reset preferences across an immediate restart ([#4857](https://github.com/mihazs/lazysh/pull/4857))

  <details><summary>Details</summary>

  Android commits preferences before applying them and reads the committed settings on startup. Existing preferences are carried forward.

  </details>
- fix(agents): withdraw stale Stop controls when the live watch reconnects ([#4997](https://github.com/mihazs/lazysh/pull/4997))

  <details><summary>Details</summary>

  While you read earlier messages, a disconnected watch no longer leaves the old task confirmation active. The transcript stays in place as live updates reconnect.

  </details>

## 2.47.1

### Patch Changes

- fix(android): reject keyboard input from a detached native terminal editor ([#4792](https://github.com/mihazs/lazysh/pull/4792))

  <details><summary>Details</summary>

  Retire the old editor's input connections when its view is replaced so delayed keyboard callbacks cannot type into the session.

  </details>
- fix(agents): keep a sub-agent's conversation available after it completes ([#4993](https://github.com/mihazs/lazysh/pull/4993))

  <details><summary>Details</summary>

  Agent view keeps linked child conversations accessible from Background work when the last task finishes.

  </details>
- fix(terminal): position Copy and selection handles before they become interactive ([#4779](https://github.com/mihazs/lazysh/pull/4779))
- fix(herdr): keep the switch reachable in the mobile gesture layout ([#4842](https://github.com/mihazs/lazysh/pull/4842))

  <details><summary>Details</summary>

  Herdr sessions show the workspace switch above the terminal when the top bar is hidden, so it stays available with the keyboard open or while reading terminal history.

  </details>
- fix(zellij): verify the current tab before enabling Jump To ([#4972](https://github.com/mihazs/lazysh/pull/4972))

  <details><summary>Details</summary>

  When Zellij reports one client but several current tabs, Jump To keeps the tab list visible and asks you to refresh before choosing a destination.

  </details>
- fix(terminal): return from a stalled native handback after one drain interval ([#4962](https://github.com/mihazs/lazysh/pull/4962))

  <details><summary>Details</summary>

  After output has moved to xterm.js, waiting for the old native terminal to close no longer adds a second drain interval. Cleanup can finish once the old terminal's lock becomes available.

  </details>
- fix(multiplexer): refresh tabs after an edit overlaps a pending read ([#4968](https://github.com/mihazs/lazysh/pull/4968))

  <details><summary>Details</summary>

  The tmux and Zellij tab strips reread their current session after an edit or tab switch, even if an earlier read is still finishing.

  </details>
- fix(account-usage): stop Windows Cline store work after the deadline ([#4956](https://github.com/mihazs/lazysh/pull/4956))

  <details><summary>Details</summary>

  When an expired Windows Cline store read returns from its current filesystem operation, it skips the remaining operations and frees its reader slot. Cancelling an operation already in progress still depends on Windows.

  </details>
- fix(workspaces): keep the latest Workspace tools page selection ([#4970](https://github.com/mihazs/lazysh/pull/4970))

  <details><summary>Details</summary>

  Reselecting the page that is still visible cancels an earlier smooth turn before it can move the carousel away again.

  </details>
- fix(auth): explain when a terminal sign-in link needs an approved tunnel ([#4840](https://github.com/mihazs/lazysh/pull/4840))

  <details><summary>Details</summary>

  The terminal identifies the callback port and directs you to the sign-in banner before opening the link.

  </details>
- fix(zellij): let Jump To count attached displays when a pane command spans lines ([#4976](https://github.com/mihazs/lazysh/pull/4976))

  <details><summary>Details</summary>

  With Zellij 0.46.1, Jump To can verify the count through the updated host companion when the text listing is ambiguous. Jump To still requires one attached display.

  </details>
- fix(terminal): keep the URL menu in view after resizing the window ([#4966](https://github.com/mihazs/lazysh/pull/4966))

  <details><summary>Details</summary>

  The desktop URL menu stays reachable when the window is resized and keeps the selected action focused.

  </details>
- fix(terminal): preserve wrapped lines when copying the native screen ([#4991](https://github.com/mihazs/lazysh/pull/4991))

  <details><summary>Details</summary>

  Copy screen keeps real line breaks and joins lines that only wrapped to fit the terminal.

  </details>

## 2.47.0

### Minor Changes

- feat(agents): answer read-only Codex Plan mode questions in Agent view ([#4921](https://github.com/mihazs/lazysh/pull/4921))

  <details><summary>Details</summary>

  On Linux with Codex 0.175.0 installed, start a separate read-only Plan mode conversation from Agent view and answer its blocking questions in the native question dock. The folder is reviewed before startup. Each answer applies only to the open request, and a pending question preserves the current composer draft. Earlier messages load on demand.

  </details>

### Patch Changes

- fix(agents): keep Codex Other answers visible when a host screen read fails ([#4923](https://github.com/mihazs/lazysh/pull/4923))

  <details><summary>Details</summary>

  Agent view keeps the Other question and its draft in place with input disabled until a fresh screen arrives.

  </details>
- fix(terminal): open printed links containing supplementary Unicode characters ([#4907](https://github.com/mihazs/lazysh/pull/4907))

  <details><summary>Details</summary>

  Paths and URLs containing emoji or supplementary CJK characters keep their exact touch and mouse ranges, including across wrapped lines.

  </details>
- fix(terminal): recover native local terminal sizing after a full input queue ([#4903](https://github.com/mihazs/lazysh/pull/4903))

  <details><summary>Details</summary>

  The next normal layout fit can restore the requested grid after the local terminal refused a resize before queuing it.

  </details>
- fix(agents): protect Claude drafts when its editor shows a collapsed paste ([#4945](https://github.com/mihazs/lazysh/pull/4945))

  <details><summary>Details</summary>

  Agent view now keeps the draft and explains the refusal when Send or Retry sees a collapsed paste in Claude's editor.

  </details>
- fix(terminal): keep the terminal visible under the first-connect setup offer ([#4919](https://github.com/mihazs/lazysh/pull/4919))

  <details><summary>Details</summary>

  The setup card scrolls when space is tight, leaving more terminal rows visible above the keyboard. All setup choices stay available.

  </details>
- fix(agents): show Codex sign-in choices at phone terminal widths ([#4910](https://github.com/mihazs/lazysh/pull/4910))

  <details><summary>Details</summary>

  Agent view reads both sign-in choice pages at narrow widths, including wrapped headings, labels and descriptions. It preserves the terminal rows that guard each key.

  </details>
- fix(browser): explain when Chromium refuses to start sharing a page ([#4934](https://github.com/mihazs/lazysh/pull/4934))

  <details><summary>Details</summary>

  The host browser viewer closes with a clear reason when Chromium rejects the current capture request, including after resuming.

  </details>
- fix(terminal): distinguish renderer and native terminal input queue refusals in diagnostics ([#4937](https://github.com/mihazs/lazysh/pull/4937))

  <details><summary>Details</summary>

  Input refused by the renderer before reaching the native queue now appears as `renderer-queue-full` in the terminal input diagnostic.

  </details>

## 2.46.7

### Patch Changes

- fix(gestures): reserve Ctrl/Cmd+Shift+L for switching agents in Agent view ([#4899](https://github.com/mihazs/lazysh/pull/4899))

  <details><summary>Details</summary>

  An Agents or Workspaces shortcut previously assigned to L uses its default key again. Other compatible shortcuts and Off settings keep their values.

  </details>
- fix(terminal): keep the floating composer usable above a tall keyboard ([#4889](https://github.com/mihazs/lazysh/pull/4889))

  <details><summary>Details</summary>

  The floating terminal composer can use the remaining terminal height when the keyboard leaves little room. This keeps more draft text and the Send control visible.

  </details>
- fix(terminal): add attachment tokens to supported local composer drafts ([#4881](https://github.com/mihazs/lazysh/pull/4881))

  <details><summary>Details</summary>

  The terminal composer can now upload a file into a draft in local sessions that support attachments. It sends the path only when you send or insert the draft.

  </details>
- fix(terminal): show the current Android keyboard state when a terminal opens ([#4885](https://github.com/mihazs/lazysh/pull/4885))

  <details><summary>Details</summary>

  The keyboard control now reads the existing IME state when the terminal mounts, even if the window does not resize. A pending status check cannot restore an old state after you show or hide the keyboard.

  </details>
- fix(android): clear stale unlock errors after a successful retry ([#4893](https://github.com/mihazs/lazysh/pull/4893))

  <details><summary>Details</summary>

  Keep the branded cover visible while the workspace paints, and show the normal unlock screen when the app next locks.

  </details>

## 2.46.6

### Patch Changes

- fix(companion): install a managed copy when the Unix PATH companion is already current ([#4835](https://github.com/mihazs/lazysh/pull/4835))

  <details><summary>Details</summary>

  The host installs the verified companion in the managed location and preserves the existing PATH copy.

  </details>
- fix(ios): restore native app builds after the sign-in callback change ([#4872](https://github.com/mihazs/lazysh/pull/4872))

  <details><summary>Details</summary>

  The iOS sign-in tab uses the validated callback ports so it still closes when a matching tunnel ends.

  </details>
- fix(files): keep terminal path previews on the selected file ([#4844](https://github.com/mihazs/lazysh/pull/4844))

  <details><summary>Details</summary>

  An older file read can no longer replace the current terminal path preview or show an error after a newer read succeeds. File actions and previews retain separate identities in the path sheet and Files view.

  </details>
- fix(mosh): keep delayed SSH diagnostics out of private attachment receipts ([#4854](https://github.com/mihazs/lazysh/pull/4854))

  <details><summary>Details</summary>

  Ordinary, tmux and rmux Mosh entry can complete when stderr arrives after the launcher exits and before the child's receipt.

  </details>
- fix(terminal): restore gestures when the keyboard erases its composing word ([#4874](https://github.com/mihazs/lazysh/pull/4874))

  <details><summary>Details</summary>

  The xterm renderer now restores gestures after the Android WebView confirms that a keyboard deletion ended composition, even when the browser omits its composition-end event.

  </details>
- fix(agents): recover a partially opened Codex rewind in Agent view ([#4628](https://github.com/mihazs/lazysh/pull/4628))

  <details><summary>Details</summary>

  A failed rewind stays in the native chooser. On tmux, a deliberate recovery dismisses only the verified current Codex rewind transcript and waits for the native editor to return; an unavailable or uncertain target stays held without guessing keys or switching to Terminal.

  </details>
- fix(terminal): enable toolbar Attach in supported local sessions ([#4868](https://github.com/mihazs/lazysh/pull/4868))
- fix(agents): keep expired approval recovery in Agent view ([#4861](https://github.com/mihazs/lazysh/pull/4861))

  <details><summary>Details</summary>

  Agent view explains when a permission request expired and offers its existing approval refresh.

  </details>
- fix(agents): recover Codex follow-ups after pane verification fails ([#4864](https://github.com/mihazs/lazysh/pull/4864))

  <details><summary>Details</summary>

  Keep an already visible answer available for explicit submission in Agent view after a failed pane check.

  </details>
- fix(gestures): keep the latest Android system gesture zones during startup ([#4877](https://github.com/mihazs/lazysh/pull/4877))

  <details><summary>Details</summary>

  The initial inset reply can no longer restore old edge and Home bands after Android has reported the current gesture zones.

  </details>
- fix(agents): follow the pane this Herdr terminal displays ([#4810](https://github.com/mihazs/lazysh/pull/4810))

  <details><summary>Details</summary>

  Agent view follows the verified local display when it differs from Herdr's shared focus. If a verified display becomes unavailable, Agent view waits for another verified read. Stock Herdr continues to use shared focus.

  </details>

## 2.46.5

### Patch Changes

- fix(agents): keep Agent view open if command tab selection fails ([#4823](https://github.com/mihazs/lazysh/pull/4823))

  <details><summary>Details</summary>

  Retry selecting the existing tab from the command status and keep the message draft.

  </details>
- fix(agents): show recorded Codex answers under the right question ([#4826](https://github.com/mihazs/lazysh/pull/4826))

  <details><summary>Details</summary>

  Agent View matches recorded answers by question ID and keeps the order in which Codex asked the questions.

  </details>
- fix(files): keep the directory path you type while a listing loads ([#4797](https://github.com/mihazs/lazysh/pull/4797))

  <details><summary>Details</summary>

  A completed listing still updates the visible files. It preserves directory path edits made while the request was in flight.

  </details>
- fix(agents): browse empty Claude hook events in Agent view ([#4786](https://github.com/mihazs/lazysh/pull/4786))

  <details><summary>Details</summary>

  Open All events, page through the list, and inspect an event with no configured hooks without leaving Agent view.

  </details>
- fix(agents): keep the newest conversation when reopening Agent view ([#4806](https://github.com/mihazs/lazysh/pull/4806))

  <details><summary>Details</summary>

  A transcript lookup that finishes after its view closes no longer replaces or clears the remembered conversation for that terminal.

  </details>
- fix(agents): keep Markdown image previews and descriptions in Agent view ([#4815](https://github.com/mihazs/lazysh/pull/4815))

  <details><summary>Details</summary>

  Agent view displays supported embedded images inline and preserves descriptions when a preview is unavailable. Remote images offer the existing browser confirmation.

  </details>

## 2.46.4

### Patch Changes

- fix(agents): submit a verified mirrored Claude draft once from Agent view ([#4687](https://github.com/mihazs/lazysh/pull/4687))

  <details><summary>Details</summary>

  A visible single-line Claude Code draft on tmux is checked at logical End before sending Enter. Unverified mirrored drafts stay in the native composer, without retyping them or asking you to switch views.

  </details>
- fix(agents): accept Unicode in Codex Other answers ([#4766](https://github.com/mihazs/lazysh/pull/4766))

  <details><summary>Details</summary>

  The native follow-up field accepts single-line answers such as café and 日本 on guarded tmux and managed Herdr. The host checks the exact visible answer and caret before sending Enter.

  </details>
- fix(companion): identify connection failures during release lookup ([#4739](https://github.com/mihazs/lazysh/pull/4739))

  <details><summary>Details</summary>

  When this device cannot reach the companion release server, the installer
  reports a connection failure. The installation diagnostic records whether the
  release metadata, tag reference, or manifest request failed.

  </details>
- fix(herdr): preserve the active Codex session when an earlier process exit arrives late ([#4729](https://github.com/mihazs/lazysh/pull/4729))

  <details><summary>Details</summary>

  Managed Herdr on Unix associates Codex session reports with the verified pane process. A detected exit clears the session for its own process generation.

  </details>
- fix(terminal): stop queued D-pad repeats when the hold changes ([#4711](https://github.com/mihazs/lazysh/pull/4711))

  <details><summary>Details</summary>

  The terminal drops a repeat waiting on the Android input surface or native admission when the pointer returns to center, changes direction, or releases. A repeat from an active hold still sends normally.

  </details>

## 2.46.3

### Patch Changes

- fix(voice): pin the Parakeet model archive the publisher re-uploaded on 2026-12-14 ([#5027](https://github.com/mihazs/lazysh/pull/5027))

  <details><summary>Details</summary>

  The Parakeet model download failed again after upstream replaced the sherpa-onnx archive on 2026-12-14 with a new encoder. The app now accepts the re-uploaded archive (488,251,891 bytes) and its new encoder, and still verifies the whole archive and every extracted file.

  </details>

## 2.46.2

### Patch Changes

- fix(agents): recheck Codex approvals and questions before confirming a choice ([#4758](https://github.com/mihazs/lazysh/pull/4758))

  <details><summary>Details</summary>

  Agent view confirms only if the approval still shows the same command and choices or the follow-up still shows the same page and options.

  </details>

## 2.46.1

### Patch Changes

- fix(terminal): keep the file from the most recent path tap ([#4846](https://github.com/mihazs/lazysh/pull/4846))

  <details><summary>Details</summary>

  A slower host check from an earlier tap can no longer replace the file selected by a newer tap in the native or xterm terminal.

  </details>
- fix(agents): stop automatic history retries when the host repeats an already loaded page ([#4850](https://github.com/mihazs/lazysh/pull/4850))

## 2.46.0

### Minor Changes

- feat(agents): show Claude Code's focused Auto-memory toggle in Agent View ([#4445](https://github.com/mihazs/lazysh/pull/4445))

  <details><summary>Details</summary>

  When the /memory footer explicitly selects the toggle, show its current value and offer a guarded Space action to change it. The card retains unverified layouts in read-only mode.

  </details>
- feat(agents): navigate both Claude Code memory groups in Agent view ([#4445](https://github.com/mihazs/lazysh/pull/4445))

  <details><summary>Details</summary>

  The native /memory card shows the Auto-memory value and file list together. Switch focus with verified single-row navigation, then separately choose the active file or toggle. The focused switch works on recognized narrow layouts. Clipped file details and unverified backends stay read-only.

  </details>

### Patch Changes

- fix(chat): keep the first terminal destination request active ([#4738](https://github.com/mihazs/lazysh/pull/4738))

  <details><summary>Details</summary>

  Chat keeps the first explicit destination request pending until its reply arrives, then shows the destination for confirmation.

  </details>
- fix(agents): keep Codex follow-up drafts when a host screen read fails ([#4760](https://github.com/mihazs/lazysh/pull/4760))

  <details><summary>Details</summary>

  Agent view keeps an open text question visible and preserves the answer draft until a fresh host screen arrives. Input stays disabled while the screen is unavailable.

  </details>
- fix(workspaces): recover a workspace tools page when scrolling stops early ([#4712](https://github.com/mihazs/lazysh/pull/4712))

  <details><summary>Details</summary>

  Workspace tools rechecks the final scroll position when an interrupted page turn reaches its existing deadline, so a partial scroll does not leave two pages visible.

  </details>
- fix(agents): confirm Claude Code's selected MCP servers in Agent view ([#4751](https://github.com/mihazs/lazysh/pull/4751))

  <details><summary>Details</summary>

  Review the checked servers before enabling them. Agent view requires fresh confirmation if the selection changes before submission.

  </details>
- fix(agents): return focus to the native composer after a typed question closes ([#4734](https://github.com/mihazs/lazysh/pull/4734))
- fix(agents): keep typing in Agent view while a tmux conversation is rechecked ([#4754](https://github.com/mihazs/lazysh/pull/4754))

  <details><summary>Details</summary>

  The editor keeps its draft, focus and caret during a temporary report failure. Sending resumes once the same conversation is verified again.

  </details>
- fix(workspace): keep Preferences clickable when Workspace tools switches pages with reduced motion ([#4778](https://github.com/mihazs/lazysh/pull/4778))
- fix(agents): keep Claude questions on the live page in Zellij ([#4828](https://github.com/mihazs/lazysh/pull/4828))

  <details><summary>Details</summary>

  Agent View follows the page of a recorded question while Zellij still reports Working. Answer submission still waits for the pane to report that it needs input.

  </details>
- perf(agents): paint cached Agent view conversations from the latest turn first ([#4444](https://github.com/mihazs/lazysh/pull/4444))

  <details><summary>Details</summary>

  Reuse one locale-aware timestamp formatter per timeline render. Show the newest complete cached turn immediately on a warm reopen, then mount the older cached turns without moving the reader; explicit search still reveals the whole cache.

  </details>
- fix(agents): browse hidden Codex syntax themes inside Agent view ([#4762](https://github.com/mihazs/lazysh/pull/4762))

  <details><summary>Details</summary>

  Use the native picker to reveal themes above and below the visible list. Choosing a theme is a separate action, and the compact diff preview no longer appears as a list of theme choices.

  </details>
- fix(agents): start each Codex text follow-up with its own answer field ([#4756](https://github.com/mihazs/lazysh/pull/4756))

  <details><summary>Details</summary>

  Agent view clears the previous answer when Codex advances to another text question and keeps the draft when the same question's footer reflows.

  </details>
- fix(agents): keep both OpenCode Stop keys on the same conversation ([#4738](https://github.com/mihazs/lazysh/pull/4738))

  <details><summary>Details</summary>

  Agent view keeps Stop busy until both Escapes have been sent to the confirmed
  OpenCode pane. If the conversation changes in between, the second Escape is
  discarded.

  </details>
- fix(agents): keep the Herdr composer open while rechecking its pane ([#4808](https://github.com/mihazs/lazysh/pull/4808))

  <details><summary>Details</summary>

  A temporary Herdr tree read failure no longer interrupts typing or moves the caret. Send waits for the same conversation to be verified again.

  </details>
- fix(herdr): ignore late display reads after closing navigation ([#4812](https://github.com/mihazs/lazysh/pull/4812))

  <details><summary>Details</summary>

  Reopening Herdr navigation keeps the last confirmed focus when the display guard is busy. If there is no confirmed focus, it uses the shared tree.

  </details>

## 2.45.2

### Patch Changes

- fix(terminal): keep typed keys in order when native input is slow ([#4718](https://github.com/mihazs/lazysh/pull/4718))

  <details><summary>Details</summary>

  Rapid typing in the WebView terminal batches nearby printable keys behind a slow native write. Control keys and paced sequences keep their order and separate delivery.

  </details>

## 2.45.1

### Patch Changes

- fix(agents): browse hidden Codex models inside Agent view ([#4684](https://github.com/mihazs/lazysh/pull/4684))

  <details><summary>Details</summary>

  When Codex shows a scrolling model list, use the native More models buttons to reveal other choices. Browsing never selects a model or opens Terminal.

  </details>

## 2.45.0

### Minor Changes

- feat(agents): answer first-run folder trust in Agent view on managed Herdr ([#4686](https://github.com/mihazs/lazysh/pull/4686))

  <details><summary>Details</summary>

  An unlinked Claude Code or Codex pane now shows the folder trust choices before it reports a conversation. Current managed Unix guards verify the exact live foreground agent, pane generation and trust screen before each choice. Trust always requires an explicit second confirmation; unsupported hosts keep the native choices read-only.

  </details>

### Patch Changes

- fix(agents): preserve the full draft of a typed dialog answer ([#4682](https://github.com/mihazs/lazysh/pull/4682))

  <details><summary>Details</summary>

  The native field keeps the whole answer, including a large paste. It explains the existing typed-action limit before sending anything instead of cutting off the answer.

  </details>
- fix(agents): show the fresh Herdr agent screen in Agent view ([#4686](https://github.com/mihazs/lazysh/pull/4686))

  <details><summary>Details</summary>

  Folder trust and the first prompt can now read the verified new pane without switching to Terminal. Existing access and pane-identity checks still apply.

  </details>

## 2.44.4

### Patch Changes

- fix(agents): review start and resume natively without staging commands ([#4523](https://github.com/mihazs/lazysh/pull/4523))

  <details><summary>Details</summary>

  Starting a new agent or resuming earlier history uses a reviewed multiplexer launch or a new child session that opens in Agent view. The original pane is untouched. Contexts without a native launcher show read-only review instead of staging commands in Terminal.

  </details>

## 2.44.3

### Patch Changes

- test(android): report the extra tmux window's last observed state on failure ([#4685](https://github.com/mihazs/lazysh/pull/4685))
- fix(companion): preserve install exit codes over Windows PowerShell SSH ([#4648](https://github.com/mihazs/lazysh/pull/4648))

  <details><summary>Details</summary>

  The host probe detects when the default shell collapses child exit codes to 1. In that case the command explicitly returns the child code, so a missing companion and a verified download refusal are no longer mistaken for a broken installer.

  </details>

## 2.44.2

### Patch Changes

- test(agents): distinguish a missing report from a wrong pane in native tests ([#4656](https://github.com/mihazs/lazysh/pull/4656))

  <details><summary>Details</summary>

  When an owned tmux Agent view test cannot follow its conversation, its diagnostics now say whether the companion recorded the expected report and whether it names the expected pane and server. The test still requires the conversation to appear.

  </details>
- test(android): verify a full Agent view session on an owned tmux pane ([#4426](https://github.com/mihazs/lazysh/pull/4426))

  <details><summary>Details</summary>

  The device acceptance covers the question, permission, mode switch, background and sub-agent views, and confirmed Stop as well as exact prompt delivery.

  </details>
- test(android): wait for the restored native Agent composer touch target ([#4426](https://github.com/mihazs/lazysh/pull/4426))

  <details><summary>Details</summary>

  The complete Agent view emulator regression waits for one hit-tested composer position to settle after returning from a child reader, within its original input deadline. A failure records bounded focus and geometry evidence without draft text; no repeated tap or forced DOM focus.

  </details>
- fix(terminal): preserve keyboard input order during native queue admission ([#4606](https://github.com/mihazs/lazysh/pull/4606))

  <details><summary>Details</summary>

  Terminal text and key sequences reach the native input queue in renderer order for each session. An earlier refused write stops its queued suffix rather than submitting it out of order.

  </details>
- test(android): wait for the live Agent view Stop control to settle before touch ([#4426](https://github.com/mihazs/lazysh/pull/4426))

  <details><summary>Details</summary>

  The packaged Android test now uses a stable hit target for the first Stop touch, within its existing readiness deadline. It still requires a separate native confirmation, interruption, and exact host receipts; app behavior is unchanged.

  </details>
- test(android): keep optional paste-focus evidence separate from strict input validation ([#4426](https://github.com/mihazs/lazysh/pull/4426))

  <details><summary>Details</summary>

  A missed diagnostic-only WebView callback is recorded with its dispatch state and timing. The real focus, five-second input deadline, exact pasted value and Agent view delivery assertions remain strict.

  </details>

## 2.44.1

### Patch Changes

- test(agents): distinguish timed-out terminal reads in native Agent view acceptance ([#4674](https://github.com/mihazs/lazysh/pull/4674))
- fix(test): keep Android companion acceptance on the same verified public release ([#4675](https://github.com/mihazs/lazysh/pull/4675))

## 2.44.0

### Minor Changes

- feat(agents): navigate and skip Codex follow-up questions in Agent view ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Previous, Next, Back to main prompt, and Skip use the actions advertised by the exact live Codex question on tmux and updated managed Herdr. An already typed single-line answer can also be submitted unchanged or cleared and replaced. None of these actions sends a new prompt or requires opening Terminal.

  </details>
- feat(agents): answer multi-page Codex blocking questions natively ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Navigate questions, add notes or custom answers, and explicitly review unanswered questions without leaving Agent view. Multi-page guarded controls require a supporting running host; older managed guards keep their single-question functionality.

  </details>
- feat(herdr): answer Codex blocking notes with guarded native controls ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  A managed Herdr host that advertises the blocking-question capability supports native Codex custom answers and notes without leaving Agent view. Older hosts retain ordinary input and never receive unsupported notes keys.

  </details>
- feat(herdr): answer native checklists with guarded checkbox changes ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  The running managed Herdr guard advertises its supported checkbox and Codex question actions. Native controls stay in Agent view; unsupported actions remain disabled without requiring a switch to Terminal. Older guarded hosts retain ordinary input.

  </details>
- feat(agents): edit an existing Codex custom answer natively on tmux ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Recognize a verified single-line edited Other answer, move its caret to the end before clearing or submitting, and retain the question in Agent view. Unknown focus or wrapped values remain read-only; no generic choice key or automatic retry is sent.

  </details>
- feat(agents): answer Codex blocking notes and custom choices in Agent view ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  For a verified single Codex blocking question on tmux, choose an option with a note or a custom answer in the native question card. The dedicated guarded key profile reads the selected option and typed note back before submitting, even while the agent report is Working. Changed or unsupported notes remain read-only in place.

  </details>
- feat(agents): answer Codex's asynchronous Other choice in Agent view ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Enter a short custom answer directly in the follow-up card on tmux and updated managed Herdr. The app verifies the selected Other editor and its exact echoed answer before submitting once.

  </details>
- feat(herdr): edit existing Codex custom answers natively on managed hosts ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Updated managed Herdr guards verify the live caret of a complete single-line Other answer before moving to its end, clearing or submitting it. Older guards retain ordinary question controls without admitting unsupported editor keys; ambiguous or wrapped answers stay read-only.

  </details>

### Patch Changes

- fix(agents): keep composer recovery and drafts in Agent view ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  A refused, unavailable or uncertain input no longer offers Stage or Open terminal. Reconnect checks the native connection without resending or mirroring the retained draft, and confirmed retries remain explicit. Unsupported transports keep an unsent native draft until input is verified.

  </details>
- fix(agents): keep unsupported dialogs and startup states in Agent view ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Unknown dialogs and secure prompts remain native read-only without asking the user to switch to Terminal. Native reconnect, launch, session and history controls stay in place; secrets are not collected through ordinary input.

  </details>
- fix(agents): keep native recorded question controls when input disconnects ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Single supported pending questions retain their native options, checkbox selections and unsent text while the input binding is busy or disconnected. Reconnect does not send anything. Ambiguous or unsupported calls remain read-only in Agent view rather than directing users to Terminal.

  </details>
- fix(agents): keep Codex answer controls usable if the question remains open ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  An acknowledged Enter is followed by a bounded live-screen check. If the question did not advance, the native card reports that it is still open and never repeats the key automatically.

  </details>
- test(zellij): require a readable client count before native workspace restore ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  The desktop acceptance fixture now uses the existing bounded read of the attached-client list. A temporarily empty response is not a client count: genuine zero, one and multiple-client observations keep their exact assertions.

  </details>
- fix(agents): refresh Agent activity reports without switching to Terminal ([#4651](https://github.com/mihazs/lazysh/pull/4651))

  <details><summary>Details</summary>

  The selected report shows its last reported state and can be refreshed from Activity. Refresh retrieves the same host's report; it doesn't imply live process state or open the Terminal.

  </details>
- test(android): distinguish the native PTY probe echo from an unreadable size reply ([#4668](https://github.com/mihazs/lazysh/pull/4668))

  <details><summary>Details</summary>

  Owned terminal-session diagnostics classify visible probe output without sending the command again or logging terminal text.

  </details>
- fix(agents): keep unavailable OpenCode requests in Agent view ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Unsupported requests remain read-only. When the waiting request cannot be verified, its native dock shows a held status until the service can positively list the request; no terminal handoff or guessed approval.

  </details>
- fix(agents): keep recognized dialogs native while their input connection changes ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  Recognized agent menus, checklists and ordinary text forms no longer direct users to Terminal. The same native controls and form draft stay visible while input is busy or disconnected; reconnecting does not send any key or draft. Unsupported secret and startup-only text input are still refused safely.

  </details>
- fix(agents): stop directing users to Terminal from the native approval panel ([#4661](https://github.com/mihazs/lazysh/pull/4661))

  <details><summary>Details</summary>

  The native panel still explains that it only answers waiting approval hooks.

  </details>
- fix(agents): distinguish an empty Codex Other placeholder from a typed literal answer ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  The native custom choice uses live faint/style and caret readback before writing, clearing or submitting. Literal Other answers remain editable and are submitted once. Unsupported older managed guards keep ordinary choices and text questions but cannot type into an unverified custom-choice editor; no Terminal handoff or automatic retry.

  </details>
- fix(agents): restore the native composer after a Codex question leaves the screen ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  A final acknowledged native blocking-question answer followed by a recognized ordinary input editor now releases the question dock without waiting for the transcript receipt. A later request-only record is shown inline when its question is not on the live screen; regular Send remains held until its pending status is resolved. Neither path repeats an answer or switches views.

  </details>

## 2.43.5

### Patch Changes

- fix(agents): add editable attachment prompts to the Agent view draft directly ([#4663](https://github.com/mihazs/lazysh/pull/4663))

  <details><summary>Details</summary>

  Attachment options append the reviewed prompt to the current Agent view draft instead of staging it in Terminal. Nothing is sent until you press Send.

  </details>

## 2.43.4

### Patch Changes

- test(tmux): retain the exact class of a reporting-fixture submission mismatch ([#4637](https://github.com/mihazs/lazysh/pull/4637))

  <details><summary>Details</summary>

  A failed owned tmux prompt replay now names only bounded match counts, expected prompt positions, and readiness/hold transition counts. The exact delivery, key, pane and lifecycle assertions are unchanged; this retains evidence without exposing input.

  </details>
- test(android): exercise Share link copy with an actual focused user gesture ([#4638](https://github.com/mihazs/lazysh/pull/4638))

  <details><summary>Details</summary>

  The owned share-service acceptance now taps its exact visible Copy button and verifies a trusted, active, focused browser click before checking the system clipboard and the existing recipient/service receipts. A synthetic WebView click is not accepted as physical input.

  </details>
- fix(test): use the supported Windows account command in the older companion probe ([#4640](https://github.com/mihazs/lazysh/pull/4640))

  <details><summary>Details</summary>

  The owned Windows OpenSSH acceptance fixture uses System32 whoami without
  format switches so it can verify the same account under both Windows shells.

  </details>
- fix(agents): preserve the full initial launch text when it exceeds the command argument limit ([#4634](https://github.com/mihazs/lazysh/pull/4634))

  <details><summary>Details</summary>

  The native launcher no longer silently clips pasted text at 2,000 characters. Review retains the entire text and reports the existing UTF-8 byte limit without sending a launch request. Arbitrary-size initial draft handoff is a separate follow-up.

  </details>
- fix(herdr): keep server setup open when clicked as the connection settles ([#4647](https://github.com/mihazs/lazysh/pull/4647))

  <details><summary>Details</summary>

  Healthy navigation still starts with setup collapsed. An explicit open now survives the first server update; switching hosts or servers still resets to that connection's defaults.

  </details>
- fix(test): require actual guest keyboard keys in native acceptance ([#4466](https://github.com/mihazs/lazysh/pull/4466))

  <details><summary>Details</summary>

  The native keyboard-open test now distinguishes visible IME insets from a software keyboard whose keys are exposed. The owned-emulator run uses the existing reversible keyboard preparation; app input behavior is unchanged.

  </details>
- test(herdr): verify desktop draft recovery when a stock Herdr server is replaced ([#4649](https://github.com/mihazs/lazysh/pull/4649))

  <details><summary>Details</summary>

  Exercise a confirmed send against a replacement server with the same pane ID. The old confirmation is retired, the draft stays in Chat, and neither server receives the draft. No default or runtime behavior changes.

  </details>
- test(android): verify imported CJK font cell alignment and wide-character wrap ([#4433](https://github.com/mihazs/lazysh/pull/4433))

  <details><summary>Details</summary>

  Measure the actual Android WebView screenshot of the selected fixture font and all mixed-width rows.

  </details>
- test(agents): exercise local Agent view switching and launch review on desktop and phone ([#4633](https://github.com/mihazs/lazysh/pull/4633))

  <details><summary>Details</summary>

  Browser checks now cover exact local tmux prompt receipt and retained terminal history, plus reviewed existing-folder, new-folder and worktree launches into a new local Agent view.

  </details>

## 2.43.3

### Patch Changes

- fix(agents): show complete first-run folder trust warnings even when the dialog wraps ([#4629](https://github.com/mihazs/lazysh/pull/4629))

  <details><summary>Details</summary>

  Agent view keeps pre-approved Claude Code permissions and Codex repository-root warnings visible before the first conversation, and asks for explicit confirmation before trusting. A clipped or unfamiliar prompt remains read-only.

  </details>
- test(android): retain the failed approval multiplexer startup stage ([#4631](https://github.com/mihazs/lazysh/pull/4631))

  <details><summary>Details</summary>

  The owned native companion acceptance now distinguishes the exact Zellij or Herdr startup gate and its numeric exit from a missing shell receipt; it still requires the original successful hook and decision assertions.

  </details>

## 2.43.2

### Patch Changes

- fix(test): close only a settled owned Android hosts drawer ([#4615](https://github.com/mihazs/lazysh/pull/4615))

  <details><summary>Details</summary>

  Native acceptance now distinguishes the logically closed slide-out from one visible, settled and hit-testable drawer control. It performs one real touch only, retaining bounded hit evidence when the drawer cannot be closed.

  </details>

## 2.43.1

### Patch Changes

- fix(test): run the Linux-backed WSL fixture on the Linux test host ([#4452](https://github.com/mihazs/lazysh/pull/4452))

  <details><summary>Details</summary>

  Keep all Linux fixture and platform-neutral target assertions; macOS runs its own native PTY acceptance, not a simulated Linux distribution. No runtime defaults change.

  </details>
- test(rmux): verify bound display Jump To on phone and desktop ([#4471](https://github.com/mihazs/lazysh/pull/4471))
- test(android): verify live UnifiedPush dialogs after Activity recreation ([#4428](https://github.com/mihazs/lazysh/pull/4428))

  <details><summary>Details</summary>

  The owned ntfy acceptance now opens both secure native dialogs against a new Activity, preserving registration, encrypted event delivery and cleanup checks.

  </details>
- test(android): check hardware Agents and Workspaces shortcuts return to the terminal ([#4436](https://github.com/mihazs/lazysh/pull/4436))
- fix(agents): choose a Codex rewind prompt in Agent view ([#4599](https://github.com/mihazs/lazysh/pull/4599))

  <details><summary>Details</summary>

  The options menu opens a native chooser instead of switching to Terminal. Choosing and confirming a recent verified prompt reuses guarded rewind and readback; cancelling before confirmation sends nothing, and a retained draft or changed conversation holds further input.

  </details>
- fix(test): use portable timers in the shared Zellij acceptance fixture ([#4609](https://github.com/mihazs/lazysh/pull/4609))

  <details><summary>Details</summary>

  The Node native GUI and Bun Android host checks share the same bounded Zellij waits without changing their deadlines or pane assertions.

  </details>
- fix(test): retain connection form errors during native host-key review ([#4613](https://github.com/mihazs/lazysh/pull/4613))

  <details><summary>Details</summary>

  The owned Appium host-key wait now observes a visible idle connection failure as it happens and records only its existing structured reason. The review deadline, exact fingerprint comparison and credential redaction remain unchanged.

  </details>
- fix(herdr): refuse to recreate a vanished managed Herdr session ([#4490](https://github.com/mihazs/lazysh/pull/4490))

  <details><summary>Details</summary>

  Existing-only SSH and Mosh attachments use the managed client's guarded no-autostart path even if its server vanishes after preflight. Explicit Open and system Herdr retain their current behavior.

  </details>
- test(agents): retain Claude fixture hook exit status when native conversation follow fails ([#4610](https://github.com/mihazs/lazysh/pull/4610))

  <details><summary>Details</summary>

  The bounded synthetic receipt distinguishes a failed hook invocation from a successful invocation whose conversation did not appear. It does not retain hook payloads or change product behavior.

  </details>
- test(android): verify app gestures beside Android system navigation ([#4427](https://github.com/mihazs/lazysh/pull/4427))

  <details><summary>Details</summary>

  The real Appium suite measures Android 13 and 36 gesture inset formats and verifies both navigation modes without persistent gesture lines, restoring device state afterwards.

  </details>
- fix(agents): show OpenCode response and tool failures natively in Agent view ([#4616](https://github.com/mihazs/lazysh/pull/4616))

  <details><summary>Details</summary>

  Recorded provider/authentication and opaque tool failures use native status and failed-tool cards, including older companion placeholders. Raw private provider error objects remain unavailable, and the user is not directed to Terminal or automatically retried.

  </details>
- fix(ci): retry transient pinned rmux fixture downloads ([#4471](https://github.com/mihazs/lazysh/pull/4471))

  <details><summary>Details</summary>

  The shared fixture retries transient HTTP failures at most twice, retaining HTTPS, size limits, exact digest and wire-version verification.

  </details>
- fix(zellij): wait for confirmed pane focus before sending another key ([#4461](https://github.com/mihazs/lazysh/pull/4461))

  <details><summary>Details</summary>

  Busy Zellij sessions may briefly return an empty pane or client list. Retry the read without changing focus; only send the next focus key after the same attached client reports movement.

  </details>
- test(android): retain native grid and editor input failure evidence ([#4621](https://github.com/mihazs/lazysh/pull/4621))

  <details><summary>Details</summary>

  Record the exact stage, keyboard inset, content padding, WebView, native surface and core grid if a resize fails. Record native editor text and Enter admission without contents, and never press Enter after a refused text commit. No product behavior or existing acceptance deadline is changed.

  </details>
- test(android): verify native selection survives keyboard resizing ([#4432](https://github.com/mihazs/lazysh/pull/4432))

  <details><summary>Details</summary>

  Open and close the real Android keyboard while selecting terminal text and verify that Copy returns the original selection.

  </details>
- fix(test): pin the local Zellij fixture and host actions to the same CLI ([#4619](https://github.com/mihazs/lazysh/pull/4619))

  <details><summary>Details</summary>

  Verify the adopted local host uses the same Zellij version as the owned display before running the existing tab-switch acceptance. Production login PATH behavior is unchanged.

  </details>

## 2.43.0

### Minor Changes

- feat(inbox): browse account usage beside notifications ([#4493](https://github.com/mihazs/lazysh/pull/4493))

  <details><summary>Details</summary>

  The inbox opens on notifications as before; its Usage choice shows the current connected session's existing usage panels even when the terminal usage item is hidden. Closing it returns to the unchanged workspace.

  </details>

### Patch Changes

- fix(test): retain the original native Agent view follow failure ([#4494](https://github.com/mihazs/lazysh/pull/4494))

  <details><summary>Details</summary>

  Keep a bounded owned observation and the primary error when the WebDriver session disappears, without another driver read or changing the existing acceptance assertions.

  </details>
- fix(terminal): retain the open Android keyboard when holding a terminal link ([#4443](https://github.com/mihazs/lazysh/pull/4443))

  <details><summary>Details</summary>

  The Host browser link sheet restores the same terminal editor's keyboard if Android WebView hides it during the long press. A closed keyboard or a different focused control is left alone.

  </details>
- fix(test): focus the reporting Agent composer with one real Android tap ([#4474](https://github.com/mihazs/lazysh/pull/4474))
- fix(agents): keep completed Agent view turns from being overwritten by an older poll ([#4562](https://github.com/mihazs/lazysh/pull/4562))
- test(agents): wait for a verified prompt receipt before checking paged history ([#4494](https://github.com/mihazs/lazysh/pull/4494))

  <details><summary>Details</summary>

  The acceptance test distinguishes cached message paint from a newly verified transcript receipt, and still checks that an older duplicate prompt never advances the current receipt frontier.

  </details>

## 2.42.2

### Patch Changes

- fix(test): wait for the real Android share-history request after Refresh ([#4448](https://github.com/mihazs/lazysh/pull/4448))

  <details><summary>Details</summary>

  The owned Android acceptance delays the history request and verifies its actual receipt, instead of treating the cached upload row as evidence that Refresh finished. No app or sharing-service defaults change.

  </details>
- fix(test): keep Zellij lifecycle assertions on readable state snapshots ([#4459](https://github.com/mihazs/lazysh/pull/4459))

  <details><summary>Details</summary>

  The existing real Zellij acceptance retains its exact pane and tab assertions without redundant one-shot reads on a busy runner. No user-facing terminal behavior changes.

  </details>
- test(android): make owned tmux clipboard and AUTO fallback consent checks deterministic ([#4580](https://github.com/mihazs/lazysh/pull/4580))

  <details><summary>Details</summary>

  The owned tmux input fixture waits for a stable keyboard and viewport before its real clipboard consent touch. The owned AUTO fallback test explicitly records a host-specific declined setup preference before verifying the original SSH transport, shell and fallback notice. Production consent defaults are unchanged.

  </details>
- fix(agents): retain large native composer drafts without clipping ([#4550](https://github.com/mihazs/lazysh/pull/4550))

  <details><summary>Details</summary>

  The Agent composer no longer cuts off typed or pasted text, discards large saved drafts, or rejects attachment insertion at a fixed character count. If draft storage is full, recent changes stay in the current app page and a warning remains until storage can be updated. Existing transport byte limits still apply, with a native retained-draft notice rather than a request to use Terminal.

  </details>
- fix(test): keep Android workspace actions independent of idle animations ([#4440](https://github.com/mihazs/lazysh/pull/4440))

  <details><summary>Details</summary>

  The owned stock Herdr Chat case now verifies the explicitly confirmed pane and exact receiver bytes.

  </details>
- fix(agents): require explicit confirmation for risky dialog choices and focus Skip on updates ([#4387](https://github.com/mihazs/lazysh/pull/4387))

  <details><summary>Details</summary>

  A repeated tap or number shortcut only keeps the warning open. The update card lists Skip first and focuses it without changing the agent’s own highlight; the installer is never marked as chosen.

  </details>
- test(android): distinguish missing native tmux copy bytes from clipboard request failures ([#4473](https://github.com/mihazs/lazysh/pull/4473))
- fix(agents): keep recorded Codex sub-agent conversations and parent drafts separate ([#4585](https://github.com/mihazs/lazysh/pull/4585))

  <details><summary>Details</summary>

  A Codex sub-agent opens its positively linked recorded conversation in Agent view instead of switching the terminal. While reading a child or workflow the parent composer and action authority are held, preserving the draft and native Back navigation. Unlinked threads show their unavailable state without a Terminal action. Live child input remains a separate guarded capability.

  </details>
- fix(agents): keep native control recovery and unavailable-content states in Agent view ([#4584](https://github.com/mihazs/lazysh/pull/4584))

  <details><summary>Details</summary>

  The existing model, permission-mode, task stop, recorded API error, session information and content cards explain the actual native state. Unconfirmed actions stay unconfirmed; no model or task result is guessed. The Agent view no longer asks the person to use Terminal as recovery for those controls or unavailable records. The independent Terminal view and legacy Chat remain unchanged.

  </details>

## 2.42.1

### Patch Changes

- test(android): verify newest Mosh output through a real keyboard resize ([#4434](https://github.com/mihazs/lazysh/pull/4434))

  <details><summary>Details</summary>

  Exercise an explicitly owned Mosh server over the emulator UDP path and check that the newest line remains visible and input reaches the original shell.

  </details>

## 2.42.0

### Minor Changes

- feat(companion): set up a host from a card on first connect, with the companion and the browser shim installed for you ([#4198](https://github.com/mihazs/lazysh/pull/4198))

  <details><summary>Details</summary>

  The first time you connect to a host, a card lists what lazysh would put there (the companion and the browser shim) and asks Always, Not now or Never, remembered per host on this device. Always installs the companion through the host and enables the shim without any command on the host; if the host cannot download it, you can choose Install through this device. Nothing is written before you answer, and Never stops the card for that host until you take it back in Agents settings. Preferences now shows Enable, Repair or Set up this host for the browser shim, with a note to restart your shell, instead of telling you to run a command on the host. The Agents setup text is shorter. Setup already needed no root; the shim wrapper links and one marked block in your shell startup files are the only changes, and `lazysh-agent browser-shim uninstall` still removes them.

  </details>

## 2.41.1

No changes in this release.

## 2.41.0

### Minor Changes

- feat(agents): preserve exact prompt receipts in bounded Claude Code and Codex history ([#4558](https://github.com/mihazs/lazysh/pull/4558))

  <details><summary>Details</summary>

  Add an optional digest of the complete recorded user prompt before display clipping. Newest conversation pages and live updates retain exact identities without increasing displayed history limits; old companions remain readable.

  </details>

## 2.40.1

### Patch Changes

- fix(agents): keep a fresh composer open when another tmux server reuses its pane number ([#4548](https://github.com/mihazs/lazysh/pull/4548))

  <details><summary>Details</summary>

  Recheck the conversation within the attached tmux server so an unrelated pane with the same numeric ID does not repeatedly interrupt the draft or focus.

  </details>
- docs(sync): record verified Android credential sync opt-in ([#4570](https://github.com/mihazs/lazysh/pull/4570))

  <details><summary>Details</summary>

  The Android parity matrix now records the passing hosted owned HTTPS WebDAV test for explicit opt-in, encrypted upload and disable. No credential behavior or defaults changed.

  </details>
- fix(release): allow more time for public asset propagation before verifying Herdr ([#4535](https://github.com/mihazs/lazysh/pull/4535))

  <details><summary>Details</summary>

  The post-publication check now allows a bounded two-minute backoff per public resource and identifies a persistent failure by its public path and attempt count. Asset, digest and source identity checks remain unchanged.

  </details>
- test(android): cancel unfinished native workspace carousel gestures ([#4539](https://github.com/mihazs/lazysh/pull/4539))

  <details><summary>Details</summary>

  The owned Android acceptance performs a bounded real finger stream and releases its own pointer on failure, retaining the primary error. Page selection and transport assertions stay unchanged.

  </details>

## 2.40.0

### Minor Changes

- feat(agents): show when a reported agent session still has its verified live process ([#4397](https://github.com/mihazs/lazysh/pull/4397))

  <details><summary>Details</summary>

  A linked session row displays a read-only Live process label only after the companion revalidates the exact observed process. Older companions and unverified or exited processes remain unmarked.

  </details>
- feat(agents): read Claude Code's suggested next prompt on the native engine, Herdr and Zellij ([#4268](https://github.com/mihazs/lazysh/pull/4268))

  <details><summary>Details</summary>

  The Agent view composer now shows the suggested next prompt as its placeholder, and the input box mirror no longer takes it for typed text, on the native terminal engine, Herdr and Zellij as it already did on tmux with the xterm.js engine. The native core tells which cells are drawn faint, and the host reads of a Herdr pane (`herdr agent read --format ansi`) and of a Zellij pane (`zellij action dump-screen --ansi`) keep which text is faint. A Zellij that does not accept `--ansi` is read as before, without a suggestion.

  </details>
- feat(agents): show recorded Codex follow-up questions as native history ([#4513](https://github.com/mihazs/lazysh/pull/4513))

  <details><summary>Details</summary>

  Codex's structured asynchronous questions now appear as a read-only conversation card with the recorded choices. A historical question is not assumed to be live or unanswered. Older clients still receive and display the original assistant text.

  </details>
- feat(agents): mirror OpenCode composer drafts into the guarded tmux input box ([#4385](https://github.com/mihazs/lazysh/pull/4385))

  <details><summary>Details</summary>

  Typing or editing a draft in the Agent view now writes the text into OpenCode 2.3.2’s input box without submitting it. Herdr and Zellij writes remain unchanged.

  </details>
- feat(agents): cancel a single Claude Code question from the Agent view ([#4393](https://github.com/mihazs/lazysh/pull/4393))

  <details><summary>Details</summary>

  The question card checks the exact live header, question and Escape footer before cancellation, including wrapped footers. After the one guarded Escape, further answers remain disabled.

  </details>

### Patch Changes

- fix(agent): show Stop in the Agent view only while the agent runs a turn ([#4375](https://github.com/mihazs/lazysh/pull/4375))

  <details><summary>Details</summary>

  Request stop no longer sits beside Send when the agent is idle, waiting for an answer or blocked on a dialog. It appears as soon as a turn starts and stays 600 ms after the last working signal. Send and the message box do not move when it goes.

  </details>
- fix(test): keep connected sidebar layout, activity and host handback checks independently bounded ([#4476](https://github.com/mihazs/lazysh/pull/4476))
- fix(terminal): batch automatic xterm replies so a busy host cannot crowd out typing ([#4478](https://github.com/mihazs/lazysh/pull/4478))
- fix(test): use the owned fixture shell in native tmux handback ([#4485](https://github.com/mihazs/lazysh/pull/4485))

  <details><summary>Details</summary>

  The native Android verification explicitly starts its private tmux panes with the same shell on every runner and checks the shell before attachment. It still requires the original outer shell to resume after the private server exits; no app or terminal behavior changes.

  </details>
- fix(herdr): deliver native Agent view choices through the guarded picker ([#4512](https://github.com/mihazs/lazysh/pull/4512))

  <details><summary>Details</summary>

  The managed Herdr guard now receives ordinary picker moves and Enter without the unsupported optional Space flag, so exact verified question choices can be answered in place.

  </details>
- fix(agents): keep Codex follow-up questions answerable in Agent view ([#4504](https://github.com/mihazs/lazysh/pull/4504))

  <details><summary>Details</summary>

  A question opened while Codex is still working now remains visible in the Agent view. The question's controls wait for the guarded input connection instead of directing the user to Terminal; reconnect does not send the composer draft or repeat an answer.

  </details>
- fix(zellij): distinguish unreadable client lists from unattached sessions ([#4487](https://github.com/mihazs/lazysh/pull/4487))

  <details><summary>Details</summary>

  Jump To only accepts a recognized client listing and refuses an unreadable response without sending a tab jump. A valid zero-client response and the multi-client refusal retain their existing behavior.

  </details>
- fix(test): reset owned Herdr history before Appium worker attempts ([#4435](https://github.com/mihazs/lazysh/pull/4435))

  <details><summary>Details</summary>

  Establish the newest synthetic history tail for each worker, including retries, while preserving previous owned toolbar-key bytes, refuse a worker whose reset failed, and retain bounded host evidence after a failure without changing the UI swipe acceptance verdict.

  </details>
- fix(ssh): tolerate brief contention when opening Agent View channels ([#4482](https://github.com/mihazs/lazysh/pull/4482))

  <details><summary>Details</summary>

  A busy connection now waits up to one second for one of its existing channel-opening slots rather than rejecting immediately. Cancellation, the original deadline and the limit on unconfirmed channels still apply.

  </details>
- test(agents): verify the composer hold when a queued Codex question becomes answerable ([#4481](https://github.com/mihazs/lazysh/pull/4481))

  <details><summary>Details</summary>

  The acceptance test checks the expanded card and the composer hold together, including the text-answer page. No production behavior or defaults change.

  </details>
- fix(agents): keep mirroring the composer into the agent's input box when a clear leaves text ([#4373](https://github.com/mihazs/lazysh/pull/4373))

  <details><summary>Details</summary>

  Claude Code draws its suggested next prompt back into the input box after every Ctrl+U, and the native engine, Herdr and Zellij read it as typed text, so a clear never saw the box empty and every later write was refused. Emptying the box now repeats Ctrl+E and Ctrl+U while text is left (up to 4 rounds), types over a suggestion that comes back and reads the paste back, and keeps its record of the box in step with each round. A write the host failed is tried again twice before the note shows, and typing on writes again and clears the note.

  </details>

## 2.39.2

### Patch Changes

- fix(test): wait for Android clipboard preview before real native Paste acceptance ([#4464](https://github.com/mihazs/lazysh/pull/4464))

  <details><summary>Details</summary>

  The owned emulator now waits for the SystemUI copy preview to leave before physically tapping Paste, retaining exact wrapped and unwrapped shell-byte checks. No application clipboard behavior changes.

  </details>
- fix(test): make desktop companion acceptance fixtures platform-aware ([#4455](https://github.com/mihazs/lazysh/pull/4455))

  <details><summary>Details</summary>

  Run the same owned ACP JSON exchange on all supported desktop hosts, assert the existing browser ownership refusal where attestation is unsupported, and update the native discovery and Windows companion probe checks. No runtime defaults or guards change.

  </details>
- fix(test): keep the native Mosh rotation observation on its bounded readback window ([#4470](https://github.com/mihazs/lazysh/pull/4470))

  <details><summary>Details</summary>

  A transient missing read-only WebView callback during orientation is not a successful state observation. The test waits for the original terminal's exact settled state without repeating input or relaxing the deadline.

  </details>

## 2.39.1

### Patch Changes

- test(release): verify the version planner fails closed when the remote main ref is missing ([#4447](https://github.com/mihazs/lazysh/pull/4447))

  <details><summary>Details</summary>

  No runtime or file format changes.

  </details>

## 2.39.0

### Minor Changes

- feat(agents): open Claude Code memory files from the Agent view ([#4381](https://github.com/mihazs/lazysh/pull/4381))

  <details><summary>Details</summary>

  The file list uses the live Enter-to-select footer to distinguish its focus from the Auto-memory toggle, which stays in the terminal.

  </details>

### Patch Changes

- test(native): verify OpenCode's two-Escape Stop without a resend ([#4411](https://github.com/mihazs/lazysh/pull/4411))

  <details><summary>Details</summary>

  The owned OpenCode fixture now matches the documented two-Escape interrupt; other agents still take one. Switching views must never resend either.

  </details>
- fix(terminal): do not open a URL while a secondary mouse button is held ([#4413](https://github.com/mihazs/lazysh/pull/4413))

  <details><summary>Details</summary>

  On WebKitGTK, a right-click opens the link menu but may emit a synthetic button-0 mouseup. The opener now rejects that event and leaves the menu as the only action.

  </details>
- test(native): use the visible Agent setup and Herdr conversation chooser ([#4410](https://github.com/mihazs/lazysh/pull/4410))

  <details><summary>Details</summary>

  Keep the native acceptance tests aligned with the actual entry points without dropping the companion-source or conversation assertions.

  </details>
- test(windows): use the owned SSH server in refusal diagnostics ([#4416](https://github.com/mihazs/lazysh/pull/4416))

  <details><summary>Details</summary>

  Restore compilation of the Windows native SSH acceptance fixture without changing its refusal assertions.

  </details>
- fix(native): restore missing permissions for native terminal, agent and notification actions ([#4383](https://github.com/mihazs/lazysh/pull/4383))

  <details><summary>Details</summary>

  Allow the five already registered commands from the local main window so native selection reflow, Codex child threads, desktop push enrollment and foreground proof can invoke their existing guarded handlers. Remote pages remain denied.

  </details>
- test(native): exercise the current theme picker, board, and terminal pane ([#4420](https://github.com/mihazs/lazysh/pull/4420))

  <details><summary>Details</summary>

  Keep native acceptance aligned with the public controls while preserving the original behavior checks.

  </details>
- test(android): open Jump To and jump windows on an owned rmux 0.11.0 display through the real Android UI ([#4282](https://github.com/mihazs/lazysh/pull/4282))

  <details><summary>Details</summary>

  The `native-android-terminal-rmux` job now installs the pinned rmux 0.11.0 release, and its Android case opens Jump To on the attached rmux session, checks that the displayed window carries the one Current marker, jumps to the other window and detaches and reattaches on it. The host checks that the original server and panes survived. Test-only; no behaviour changes.

  </details>
- fix(android): retire native terminal surfaces when their renderer sessions end ([#4424](https://github.com/mihazs/lazysh/pull/4424))

  <details><summary>Details</summary>

  A replaced WebView now releases the native surfaces of the retired cores as well as the cores themselves. Stopping and resuming the existing renderer still preserves its native session.

  </details>
- fix(agents): show Codex's queued follow-up questions in Agent View ([#4406](https://github.com/mihazs/lazysh/pull/4406))

  <details><summary>Details</summary>

  Open a queued question without interrupting Codex or hiding the composer, and answer supported choices and short text from the live screen on guarded backends. A question that cannot be answered safely still has **Show terminal**.

  </details>
- test(native): open published companion setup from the connected terminal ([#4429](https://github.com/mihazs/lazysh/pull/4429))

  <details><summary>Details</summary>

  Keep the actual public companion installation and exact-byte reuse check on visible Preferences navigation.

  </details>

## 2.38.1

### Patch Changes

- fix(agents): show what a Codex agent and its sub-agents say to each other as lines in the Agent view ([#4359](https://github.com/mihazs/lazysh/pull/4359))

  <details><summary>Details</summary>

  A Codex conversation now shows each sub-agent interaction as one line that stays in its turn, outside the folded activity: the sub-agent started, a message or follow-up sent to it, its readable final answer (open the line to read it), its other messages, a wait with its result, the status listing and a sub-agent finished or stopped. The lines name the sub-agent by the nickname and role in its own rollout when the companion finds it, and never show Codex's encrypted texts. They replace the `spawn_agent`, `send_message`, `wait_agent`, `agent_completed` and `interrupt_agent` tool cards, which sat inside the folded activity row; there is no setting to bring the cards back.

  </details>

## 2.38.0

### Minor Changes

- feat(agents): step back through a multi-page question dialog and see the chosen answers on its review page ([#4280](https://github.com/mihazs/lazysh/pull/4280))

  <details><summary>Details</summary>

  A Claude Code question with several pages now has Back, Next and Cancel the question in the Agent view. They send the terminal's left arrow, right arrow and Escape, and only while the terminal still shows the page the card shows. The review page lists the answers the terminal shows, also ones given or changed there.

  </details>

## 2.37.0

### Minor Changes

- feat(agents): check the Zellij pane and paste the composer draft in one host call ([#4265](https://github.com/mihazs/lazysh/pull/4265))

  <details><summary>Details</summary>

  The Agent view composer's draft insert into a Zellij pane now re-reads the pane list and pastes in the same host call, with no Enter. A pane that closed, exited or no longer runs the agent in the moment between the check and the paste receives nothing, where before the check and the paste were two host calls. The clear step and stock Herdr are unchanged.

  </details>

## 2.36.1

No changes in this release.

## 2.36.0

### Minor Changes

- feat(agents): open a Codex sub-agent in the terminal from its row in the Agent view ([#4270](https://github.com/mihazs/lazysh/pull/4270))

  <details><summary>Details</summary>

  A Codex sub-agent row has Open in terminal: the companion types Codex's own `/subagents` list into the pane (tmux, Zellij or Herdr), moves to that sub-agent by the thread id the list prints, presses Enter, and says it opened only after reading the list again. It sends a closed set of keys, only to a pane that is at rest, and says why when it did not switch. `lazysh-agent open-codex-thread` is the new companion command.

  </details>

## 2.35.0

### Minor Changes

- feat(companion): install, update and roll back the companion on a 64-bit Windows host from the app ([#4305](https://github.com/mihazs/lazysh/pull/4305))

  <details><summary>Details</summary>

  The host route now installs on a Windows OpenSSH host (PowerShell downloads the release file over TLS 1.2, checks its size and SHA-256, then runs `update --ensure-managed`), reuses a managed copy that has the pinned bytes, and keeps the running executable and the previous copy. There is no upload through the phone for Windows, and x86 and ARM64 Windows hosts stay unsupported. The panel texts say so in English, Portuguese and Spanish.

  </details>

### Patch Changes

- test(client): leave the docked Agents board before the native Herdr GUI specs end their connection ([#4304](https://github.com/mihazs/lazysh/pull/4304))
- fix(companion): the host bootstrap and the host's own update share one installation lock ([#4306](https://github.com/mihazs/lazysh/pull/4306))

  <details><summary>Details</summary>

  Updating a companion that has no `update` command through the app and running `lazysh-agent update` on the same host at the same time could replace the companion twice. The bootstrap now takes the installation lock the agent holds and answers "Another update is running on this host" while an update runs. A host with neither `flock` nor `perl` keeps the old protection against another bootstrap only.

  </details>

## 2.34.0

### Minor Changes

- feat(agents): answer OpenCode's modals (update, models, connect, sessions, themes, agents) from the Agent view ([#4277](https://github.com/mihazs/lazysh/pull/4277))

  <details><summary>Details</summary>

  OpenCode 2.3.2 marks the highlighted row of its modals by background colour alone, so the Agent view could not tell which row was selected and left them in the terminal. On a tmux pane in the xterm.js terminal it now reads the highlight from the cell colours and shows Update available (Skip and Update), Select model, Connect an integration, Sessions, Themes, Select agent and Help as a card you can tap. It moves the highlight with the arrows, reads it back, then presses Enter. Update never shows as chosen, says that it installs a new version and asks you to confirm first. A screen read without styles, such as Herdr or Zellij, or a modal with nothing to select (MCP servers with none) keeps the banner and **Show terminal**.

  </details>

## 2.33.0

### Minor Changes

- feat(agents): answer an agent dialog from the Agent view through the guard on a guarded Herdr pane ([#4313](https://github.com/mihazs/lazysh/pull/4313))

  <details><summary>Details</summary>

  On a managed guarded Herdr, the Agent view now sends a question or list-dialog answer (an option's digit, the Submit row, arrows with Enter, Escape) through the guarded input: the host writes the keys to the verified pane itself, and for a list pick or dismiss only while the pane still shows the dialog the card was read from. A stock Herdr keeps its own `agent send-keys`. A managed Herdr built before this release refuses the new inputs, so update the managed Herdr on the host to answer dialogs from the Agent view there.

  </details>

### Patch Changes

- fix(agents): read Codex's input box when the terminal has no color and Codex draws it without rules ([#4311](https://github.com/mihazs/lazysh/pull/4311))

  <details><summary>Details</summary>

  The Agent view composer mirrored nothing from Codex's input box, and wrote nothing into it, when Codex was started with `NO_COLOR` or in a terminal without 256 colors: Codex then draws no rules around the box. The box is now read from its `›` rows above the model row, including a wrapped or multi-line draft and the caret; a dialog, or a screen without the box, is still left alone. A box of several rows needs the pane width, so Herdr and Zellij read only a one-row box there.

  </details>

## 2.32.0

### Minor Changes

- feat(agents): answer Codex's update prompt and syntax theme list from the Agent view ([#4309](https://github.com/mihazs/lazysh/pull/4309))

  <details><summary>Details</summary>

  Codex's update prompt now shows the command Update now runs, with Skip and Skip until next version, and nothing runs until a tap. Its `/theme` list (Select Syntax Theme) is a card of theme names with the current one marked; the syntax preview stays in the terminal.

  </details>
- feat(agents): rewind a Codex conversation from the Agent view and edit an earlier message ([#4295](https://github.com/mihazs/lazysh/pull/4295))

  <details><summary>Details</summary>

  For Codex 0.174.0 in tmux, Zellij and Herdr, **Rewind to an earlier message** in the Agent view options opens Codex's own rewind (Esc, Esc) and shows the terminal so you pick the message there. **Edit and resend from here** on a message presses Esc, Esc, Left once for each later message and Enter, and puts that message in the composer to edit and send again. Each key is pressed only after the screen is read again and shows the screen it was chosen from. The agent must be idle with an empty input box, nothing is pressed otherwise, and the plan stops with a note if Codex shows another screen or puts back another message. It rewinds the conversation only: Codex restores no files, and no key of the plan could ask it to.

  </details>

## 2.31.0

### Patch Changes

- test(rmux): drive Jump To on a real rmux 0.11 session in the Linux native GUI ([#4283](https://github.com/mihazs/lazysh/pull/4283))

  <details><summary>Details</summary>

  Test-only, no user-facing change. The Linux GUI suite attaches an owned rmux 0.11.0 session through Browse rmux sessions, jumps to its second window, closes the tab and checks that the session and both panes survive with no client attached.

  </details>
- fix(browser): end the host browser relay when the browser stops reading its pipe ([#4297](https://github.com/mihazs/lazysh/pull/4297))

  <details><summary>Details</summary>

  A Chrome that stays alive but stops reading its command pipe no longer holds the relay, and so the session, until it dies: the write gives up after 5 seconds, the session closes with `BrowserStalled` ("The browser on the host stopped responding and was ended.") and the browser is killed.

  </details>

## 2.30.0

### Minor Changes

- feat(agents): tick a check list and fill in a text box from the Agent view, with API keys and codes kept in the terminal ([#4274](https://github.com/mihazs/lazysh/pull/4274))

  <details><summary>Details</summary>

  Claude Code's project MCP approval now shows one checkbox per server and an **Enable selected** button in the Agent view: a tap ticks the row with the arrows and Space, each key is checked against the terminal screen first and read back after, and Enable selected moves to its row and presses Enter only once the screen shows it there. A plain text box such as `/add-dir` shows a field that types the line only when you tap **Send**. A box that asks for an API key, a token or a login code shows no field and says to type it in the terminal. English, Portuguese and Spanish.

  </details>

## 2.29.0

### Minor Changes

- feat(agents): ask a second tap that names the consequence before a risky dialog choice ([#4275](https://github.com/mihazs/lazysh/pull/4275))

  <details><summary>Details</summary>

  The first tap on a risky first-run choice sends nothing; the card shows what it does with Back and Yes, choose it, in English, Portuguese and Spanish.

  </details>
- feat(notifications): show agent follow-ups, blockers, interruptions and completions that happened between inbox polls ([#4302](https://github.com/mihazs/lazysh/pull/4302))

  <details><summary>Details</summary>

  The Agent inbox now reads the host companion's event journal, so a question, a blocked approval, an interruption or a completion that a later state would have overwritten stays listed in order, with its own label and its own read state across restarts and reconnects. Updating the host companion is required; an older companion keeps the latest-session inbox for that host. The first read of a host adds no notification, and an entry older than 15 minutes is listed without one.

  </details>

## 2.28.0

### Minor Changes

- feat(agents): put the Agent view composer caret where the terminal caret is in the OpenCode input box ([#4266](https://github.com/mihazs/lazysh/pull/4266))

  <details><summary>Details</summary>

  When the text of the OpenCode box is taken into the composer on tmux, on its start screen and in a session, the composer caret lands where the terminal's cursor was in the box (the middle of a line, or of a multi-line or wrapped box) instead of at the end. Herdr and Zellij, whose screen has no cursor, keep the caret at the end.

  </details>

## 2.27.0

### Minor Changes

- feat(agents): write the Agent view composer text into the agent's input box in Herdr and Zellij ([#4264](https://github.com/mihazs/lazysh/pull/4264))

  <details><summary>Details</summary>

  Text typed in the Agent view composer now goes into the input box of Claude Code or Codex in a Herdr or Zellij pane too, without Enter, once it has settled for about 600 ms, as it already did on tmux. The box is emptied with Ctrl+U and read back first, text typed in the terminal since the last sync is never overwritten, and a pane that no longer shows the agent gets nothing. A guarded Herdr terminal uses Herdr's own pane-checked commands for this, and a draft over 4096 bytes stays in the composer.

  </details>

### Patch Changes

- refactor(build): split the app-lock access lease out of the vault plugin and add a command exec trait ([#4263](https://github.com/mihazs/lazysh/pull/4263))

  <details><summary>Details</summary>

  The second slice of #2743, part one. `AccessState` and `AccessLease` now live in `packages/access-lease`, which depends on Tauri only through an opt-in `tauri` feature; the vault plugin re-exports them and manages the shared state for the command argument, so the app behaves as before. `lazysh-host-base` gains `CmdExec`, implemented by the SSH session and the local host.

  </details>

## 2.26.4

### Patch Changes

- perf(agents): show a Herdr terminal's last known conversation before its pane is read ([#4239](https://github.com/mihazs/lazysh/pull/4239))

  <details><summary>Details</summary>

  Coming back to a Herdr terminal whose focused pane the Agent view linked to a conversation before now paints the last known messages and starts reading the conversation while Herdr is still asked for its server list and tree. The message field and the other controls that act on the pane appear only after that reading, and the messages are marked as possibly out of date until the host answers. A pane that no longer holds that agent hides the conversation again. Nothing is stored on disk.

  </details>

## 2.26.3

No changes in this release.

## 2.26.2

No changes in this release.

## 2.26.1

No changes in this release.

## 2.26.0

### Minor Changes

- feat(agents): start separate Antigravity conversations from Agent view ([#4273](https://github.com/mihazs/lazysh/pull/4273))

  <details><summary>Details</summary>

  A selected Antigravity project can start a separate ACP conversation with streamed updates and cancellation. Review bounded permission requests and choose an explicit once-only response, or cancel the turn; structured questions may fall back to chat, and existing selected records remain read-only. An idle app-created conversation can reconnect while its host channel remains open; the reconnect action keeps the messages already on screen. Use Reload conversation history to replace them with bounded text history when the provider supports loading that session.

  Restore the previous conversation after returning to Agent view on the same connected host and project.

  </details>

### Patch Changes

- fix(agents): suggest setup checks when an Antigravity conversation is unavailable ([#4273](https://github.com/mihazs/lazysh/pull/4273))

## 2.25.0

### Minor Changes

- feat(notifications): receive the relay's encrypted Web Push events on the desktop as its second device ([#4261](https://github.com/mihazs/lazysh/pull/4261))

  <details><summary>Details</summary>

  In Preferences, Notifications, **Remote notifications on this computer** has a new server choice, **Encrypted Web Push (second device of the relay)**. Enter your ntfy address and topic, the relay address and a single-use add-device capability: the app creates its own key pair, enrolls it beside the phone, then shows the same generic "needs you" notification for each new event it can open. Off by default and opt-in like the Gotify and ntfy receivers.

  Pause stops every request and keeps the device enrolled; Remove from this computer also revokes the device at the relay (the phone keeps receiving). The key pair and relay credential are kept in the credential store. Replay state is kept in memory only, so after a restart the first reading is a baseline. Existing Gotify and ntfy settings are unchanged.

  </details>

## 2.24.0

### Minor Changes

- feat(multiplexers): show live Herdr agents in local sessions ([#4223](https://github.com/mihazs/lazysh/pull/4223))

  <details><summary>Details</summary>

  The Agents view of a desktop session on the default local shell lists the live Herdr agents next to the reported activity, using the status this device's companion reports. Other local targets keep their existing limitations.

  </details>

## 2.23.1

### Patch Changes

- test(auth): run the whole sign-in through the tunnel on Android with a fake provider and CLI ([#4222](https://github.com/mihazs/lazysh/pull/4222))
- fix(browser): show why a page does not load in a Host browser that runs Firefox ([#4224](https://github.com/mihazs/lazysh/pull/4224))

  <details><summary>Details</summary>

  An address that Firefox cannot reach, resolve or trust, as the first page or typed later, now shows the failure card with the reason and Try again, instead of Firefox's error page. The card goes away when a page loads.

  </details>

## 2.23.0

### Minor Changes

- feat(hooks): find agents and profiles on a Windows host and offer managed hook setup only for providers it qualifies ([#4257](https://github.com/mihazs/lazysh/pull/4257))

  <details><summary>Details</summary>

  The Hooks panel now lists the agent executables (found through `PATH` and `PATHEXT`) and profile folders (under `%USERPROFILE%`) of a Windows host, and accepts Windows drive and share paths as profile roots. A Windows host manages only Claude Code, OpenCode, Cline and Amp; every other agent is listed as manual setup and the panel does not offer to inspect or install it. The discovery schema gains no field and `managedSetupSupported` stays true while the host qualifies at least one provider. The app-driven acceptance against a real Windows companion is tracked in #1961.

  </details>

### Patch Changes

- fix(agents): write the composer text into a Claude Code input box that is empty ([#4256](https://github.com/mihazs/lazysh/pull/4256))

  <details><summary>Details</summary>

  A box emptied with Ctrl+U, or empty after the first turn, is now read as empty, so the Agent view writes the composer into it and mirrors it.

  </details>

## 2.22.0

### Minor Changes

- feat(agents): answer Claude Code's /hooks and /release-notes lists from the Agent view ([#4254](https://github.com/mihazs/lazysh/pull/4254))

  <details><summary>Details</summary>

  When Claude Code opens `/hooks` or `/release-notes`, the Agent view now shows the rows as a dialog card with the highlighted row marked, and a tap moves the highlight and presses Enter to open that row's read-only view. A long list of versions says that more are in the terminal. `/memory`, tabbed panes and text fields still show the terminal text with Show terminal.

  </details>

### Patch Changes

- feat(agents): open a relative file card in Files and Diff from the agent's working folder ([#4255](https://github.com/mihazs/lazysh/pull/4255))

  <details><summary>Details</summary>

  A file card for a relative edit now has Open in Files and Open in Diff, resolved against the working folder of the session.

  </details>

## 2.21.0

### Minor Changes

- feat(rmux): offer Jump To on verified rmux 0.11 Mosh sessions ([#4241](https://github.com/mihazs/lazysh/pull/4241))

  <details><summary>Details</summary>

  Jump To now also appears for an rmux 0.11 session attached through Mosh, the same as over SSH. rmux 0.10.x and local rmux sessions still open as a plain terminal.

  </details>
- feat(agents): write composer edits into the agent's input box as minimal edits, with a Syncing note and Retry ([#4243](https://github.com/mihazs/lazysh/pull/4243))

  <details><summary>Details</summary>

  When you add text to the end of the Agent view composer, only the new text is pasted into the agent's input box on tmux, and the box is read back; anything else still clears the box and pastes the whole text. A box whose caret was in the middle of a line is now cleared from the end of that line, so no tail is left behind. A line under the field says Syncing while the write runs, and "Not mirrored" with the reason and a Retry button when it fails. A recalled history entry in the box is never written over.

  </details>

### Patch Changes

- feat(ssh): report a Windows SSH host as unsupported for port discovery and repository review ([#4244](https://github.com/mihazs/lazysh/pull/4244))

  <details><summary>Details</summary>

  Port discovery and repository review on a host whose login shell is PowerShell or cmd now report `unsupported_host_shell` instead of a shell parser error, the same result multiplexer discovery already gives.

  </details>

## 2.20.1

### Patch Changes

- ci(release): drop the native acceptance status from release notes ([#4247](https://github.com/mihazs/lazysh/pull/4247))

  <details><summary>Details</summary>

  The GitHub release notes no longer end with the long native acceptance status section; they end with the pointer to the attached installation guide, which still carries it. Releases already published keep their text.

  </details>

## 2.20.0

No changes in this release.

## 2.19.0

### Minor Changes

- feat(settings): manage Whisper dictation models in Preferences without a session ([#4033](https://github.com/mihazs/lazysh/pull/4033))

  <details><summary>Details</summary>

  Preferences now has a Dictation models page that downloads, imports and removes local Whisper models without an open terminal session. Voice keeps model choice, language and recording, and links to the page. The page is locked while dictation records or transcribes, and Voice cannot start recording while it is open. Parakeet and Apple assets still live in Voice.

  </details>

### Patch Changes

- test(agents): check the Agent view header regions with axe and the arrow keys ([#4038](https://github.com/mihazs/lazysh/pull/4038))

## 2.18.0

### Minor Changes

- feat(agents): start New agent in a local terminal and in its tmux or Zellij session ([#4226](https://github.com/mihazs/lazysh/pull/4226))

  <details><summary>Details</summary>

  On the desktop, New agent now works in a local terminal. With tmux or Zellij it opens a window or pane of the attached session in the folder you pick; with no multiplexer it opens a new local terminal tab that runs only the agent in that folder, in the Agent view. An existing folder, a new folder and a new Git worktree are prepared on this device after you review the commands, as over SSH. A Windows or WSL local terminal cannot start an agent this way yet.

  </details>

## 2.17.0

### Minor Changes

- feat(agents): list unread agent notifications in Activity ([#4039](https://github.com/mihazs/lazysh/pull/4039))

  <details><summary>Details</summary>

  The Agents Activity section now starts with the agent inbox: unread events first, a Show read switch, and a row opens the originating session and pane and marks the event read. The reported-session board stays below it.

  </details>

## 2.16.0

### Minor Changes

- feat(agents): change the model and effort of a Claude Code session in Zellij and Herdr, not only tmux ([#4086](https://github.com/mihazs/lazysh/pull/4086))

  <details><summary>Details</summary>

  The model badge in the Agent view now switches a Claude Code session running in a Zellij or Herdr pane the same way as in tmux: the companion opens the agent's own `/model` dialog, picks the model and effort, uses it for this session only (never the saved default), and reports the change only after reading it back from the pane. It types into a pane only when the prompt box is empty and no turn is running, and a Zellij pane that is gone is refused. rmux and a terminal with no multiplexer still show the model read-only, now with a hint to use a tmux, Zellij or Herdr pane. `lazysh-agent models` and `set-model` take `--pane-id zellij:<session>:<n>` or `herdr:<session>:<pane id>`; update the companion on the host to use it.

  </details>

## 2.15.0

### Minor Changes

- feat(agents): write the Agent view composer text into the agent's input box on tmux ([#4035](https://github.com/mihazs/lazysh/pull/4035))

  <details><summary>Details</summary>

  Text typed in the Agent view composer now goes into the input box of Claude Code or Codex on tmux, without Enter, once it has settled for about 600 ms, so continuing in the terminal starts from it. The box is emptied and read back first, text typed in the terminal since the last sync is never overwritten, and a draft with attachments, a dialog or a box that cannot be read exactly is skipped. Herdr and Zellij still mirror from the terminal only.

  </details>

## 2.14.1

No changes in this release.

## 2.14.0

### Minor Changes

- feat(agents): show Claude Code's suggested next prompt as the Agent view composer placeholder ([#4123](https://github.com/mihazs/lazysh/pull/4123))

  <details><summary>Details</summary>

  When Claude Code draws a suggested next prompt (faint text in its empty input box), the Agent view composer shows it as its placeholder, with a Use suggestion chip, and Tab or Right Arrow takes it as the draft. A suggestion is never mirrored into the draft as typed text. It is read from the tmux terminal only; Herdr, Zellij and the native terminal engine show none.

  </details>

## 2.13.0

### Minor Changes

- feat(agents): show the recorded Kimi Code goal and its status in the Agent view ([#4028](https://github.com/mihazs/lazysh/pull/4028))

  <details><summary>Details</summary>

  The read-only Kimi Code records view now shows the agent's current goal, its status (active, paused, blocked or complete) and its token and time use, and follows pause, resume, completion and clearing as the journal grows.

  </details>

### Patch Changes

- feat(agents): show Gemini CLI messages of an unknown type as a "Not shown natively" line in the Agent view ([#4029](https://github.com/mihazs/lazysh/pull/4029))

  <details><summary>Details</summary>

  A Gemini CLI session message the Agent view does not map is no longer dropped: it shows as a muted line labelled with its type that opens to the text the CLI marks for display. Its raw content stays private.

  </details>
- test(android): force a native create failure and check the xterm.js fallback on the emulator ([#4030](https://github.com/mihazs/lazysh/pull/4030))

## 2.12.0

### Minor Changes

- feat(agents): change a Codex session's model and reasoning effort from the Agent view's model badge ([#3964](https://github.com/mihazs/lazysh/pull/3964))

  <details><summary>Details</summary>

  The badge of a Codex session on tmux now opens the list from Codex's own model cache, each model with the levels it supports (Low to Extra high, and Max and Ultra where the model has them). A choice applies to that session only: `~/.codex/config.toml` is not touched. It needs an idle prompt, so a change asked while a turn runs waits for the turn to end. Codex 0.174 is the line this was observed on; another version, or a terminal without tmux, shows the badge read-only with the reason. The companion's `models` and `set-model` now answer for Codex, so update the companion on the host.

  </details>

## 2.11.3

### Patch Changes

- feat(agents): show the model badge on Grok Build sessions with the reason it cannot be changed ([#3962](https://github.com/mihazs/lazysh/pull/3962))

  <details><summary>Details</summary>

  A Grok Build session records no model, so its badge was missing from the Agent view. It now reads "Unknown model" and says "Grok Build can't change model from here." when tapped. Switching stays off until it has been observed on a real Grok Build.

  </details>
- test(android): report device, app and WebView state when the host-key review times out ([#3968](https://github.com/mihazs/lazysh/pull/3968))
- fix(ci): install with Bun 1.4.5 so a cut-short package download is retried instead of failing the build ([#3965](https://github.com/mihazs/lazysh/pull/3965))

  <details><summary>Details</summary>

  Bun 1.3.14 stopped a frozen install with an integrity error when a registry response ended early. Bun 1.4.5 asks again and still rejects any changed byte. Contributors should use Bun 1.4.5 as pinned in `package.json`.

  </details>
- fix(settings): rebuild the Agents preferences page on the standard settings rows ([#3969](https://github.com/mihazs/lazysh/pull/3969))

  <details><summary>Details</summary>

  The Agents page of Preferences now looks like the other settings pages: switch rows instead of bare checkboxes, left-aligned labels and inputs, uppercase group titles, a segmented picker for companion updates, and icon rows for host companion installation and agent hook setup. The Setup card and its paragraph are gone, and the hints under each setting are one short line (English, Portuguese and Spanish).

  </details>

## 2.11.2

### Patch Changes

- fix(agents): show dynamic workflows that were already running when the Agent view opened, in one badge ([#4151](https://github.com/mihazs/lazysh/pull/4151))

  <details><summary>Details</summary>

  The Agent view listed no background work that was launched before the newest part of a Claude Code conversation over 16 MiB, so a workflow already running when you opened it was missing. The companion now keeps what those older records started, ended or stopped. All dynamic workflows are one **N workflows** badge in the status chip row, with a dot while one runs and the elapsed time of the longest run. Tapping it lists them under the row (state, phase, agents finished, elapsed time), and tapping one opens its explorer. The progress strip above the chips is gone, and the **N running** toggle no longer counts or lists workflows.

  </details>

## 2.11.1

### Patch Changes

- feat(agents): list Codex sub-agents with nickname and role and open their own conversation from the Agent view ([#4181](https://github.com/mihazs/lazysh/pull/4181))

  <details><summary>Details</summary>

  A Codex sub-agent row now shows its nickname and role, an interrupted sub-agent reads as Stopped, and **Open conversation** reads the sub-agent's own rollout, read-only, with a way back. The rollout is found beside the parent's in the same Codex home and only when it names the parent as the thread that spawned it.

  </details>

## 2.11.0

### Minor Changes

- feat(companion): roll the host companion back from the app to the version the host kept ([#4004](https://github.com/mihazs/lazysh/pull/4004))

  <details><summary>Details</summary>

  After **Check for updates**, a host whose companion can update itself and kept a previous version shows **Roll back to X.Y.Z**. The host restores that copy itself and nothing is downloaded on this device. The app binds the rollback to the digest of the kept copy it just read, so if another update replaced it first the host refuses and the panel asks you to check again. English, Portuguese and Spanish.

  </details>

## 2.10.0

### Minor Changes

- feat(rmux): open Jump To on verified RMUX 0.11 SSH terminals ([#4005](https://github.com/mihazs/lazysh/pull/4005))

  <details><summary>Details</summary>

  Jump To appears when lazysh has bound the active RMUX 0.11 display over SSH.

  </details>
- feat(multiplexers): browse local Herdr workspaces ([#4000](https://github.com/mihazs/lazysh/pull/4000))

  <details><summary>Details</summary>

  A desktop session on the default local shell can browse and focus its Herdr workspaces from the Workspaces navigation. Pane focus still needs the companion; other local targets keep their existing limitations.

  </details>
- feat(agents): the Agent view follows the agent that New agent starts in a session with no multiplexer ([#3999](https://github.com/mihazs/lazysh/pull/3999))

  <details><summary>Details</summary>

  The new terminal now runs the agent under a random `LAZYSH_TERMINAL` identifier, shown in the reviewed command. The companion's hook reports it, and the Agent view of that terminal opens the conversation of the one report that names it, with no manual pick. A host whose companion predates the identity keeps the picker.

  </details>

## 2.9.1

### Patch Changes

- fix(agents): the Agent view model badge follows a model change made in the agent's TUI ([#4145](https://github.com/mihazs/lazysh/pull/4145))

  <details><summary>Details</summary>

  A `/model` change in Codex now shows on the badge at once instead of after the next prompt, and Codex's reasoning effort shows again on 0.174. After the app switched the model from the badge, a later change in the TUI always replaces what the app read back, also when it returns to the earlier model. Claude Code's `/model`, `/effort` and model dialog already showed at once; its model picker shortcut (Alt+P) writes no record, so it still shows with the next reply.

  </details>

## 2.9.0

### Minor Changes

- feat(agents): an agent's dialog takes the place of the Agent view message box until it is answered ([#4134](https://github.com/mihazs/lazysh/pull/4134))

  <details><summary>Details</summary>

  While an agent has a question, a permission request or a list dialog open, the Agent view shows it where the message box was, as the CLI agents do, and hides the text field, attach, mode and Send until the dialog is answered, cancelled or closed. A question shows its page as "2 of 3", its options as large numbered rows (keys 1 to 9 choose), checkboxes for a multi-select and an Other… answer for Claude Code. Request stop stays in the dialog, and the message box returns with its draft and focus.

  </details>
- feat(agents): switch the Gemini CLI model from the Agent view's model badge ([#3970](https://github.com/mihazs/lazysh/pull/3970))

  <details><summary>Details</summary>

  Tapping the badge on a Gemini CLI session lists Auto and the models Gemini offers, read from its own `/model` dialog when the picker opens, and applies the one you tap for that session only; the saved default in `~/.gemini/settings.json` is not touched. Gemini CLI has no reasoning-effort setting, so the picker shows no Effort section and says why. Gemini must be idle (not answering and with no draft) and on tmux; otherwise the picker offers Retry or the badge stays read-only with its reason.

  </details>
- feat(agents): open the change of a changed-file card in the Diff view ([#4020](https://github.com/mihazs/lazysh/pull/4020))

  <details><summary>Details</summary>

  A file update card in the Agent view with an absolute path now has an "Open <path> in Diff" button. It switches to the Diff view, opens the file's repository and shows the file's unstaged change, its staged change when only that exists, or its text when it is untracked.

  </details>
- feat(agents): show each workflow agent's prompt, result, error and attempt, and the run's arguments and return value ([#4025](https://github.com/mihazs/lazysh/pull/4025))

  <details><summary>Details</summary>

  The Explore view of a Claude Code workflow now lists, under each agent, its model, attempt, prompt, result or error, and at the top the script name, arguments, return value and run error. Long text is cut and opens with Show more. An older companion simply omits these fields.

  </details>
- feat(agents): put the Agent view composer caret where the terminal caret is in the agent's input box ([#4126](https://github.com/mihazs/lazysh/pull/4126))

  <details><summary>Details</summary>

  When the text of the Claude Code or Codex box is taken into the composer on tmux, the composer caret lands where the terminal's cursor was in the box (the middle of a line, or of a multi-line or wrapped box) instead of at the end. Herdr and Zellij, whose screen has no cursor, keep the caret at the end.

  </details>
- feat(wsl): install the companion inside a WSL distribution from the app ([#4017](https://github.com/mihazs/lazysh/pull/4017))

  <details><summary>Details</summary>

  A WSL session without lazysh-agent shows **Install in WSL**: the distribution downloads the pinned release, checks its size and SHA-256, self-tests it and places it in its own user data folder, then the Agents board, approvals and hooks work there. Real Windows WSL runtime verification remains pending.

  </details>
- feat(agents): read every agent dialog into one typed model with danger levels, exact keys and a screen registry ([#4132](https://github.com/mihazs/lazysh/pull/4132))

  <details><summary>Details</summary>

  The Agent view now reads a dialog an agent has open into one typed description: a list, a check list, a text box (with API keys, tokens and codes marked secret) or an unknown screen shown as the terminal draws it. Each option carries a danger level (Bypass Permissions, Codex Full Access, every future MCP server and a folder that loads hooks are dangerous) and the keys that choose it. Recorded Claude Code 2.1.326, Codex 0.174.0 and OpenCode 2.3.2 screens are registered per version so a vendor redraw is caught before a card disappears. No visible change yet: the cards and the dock that use the model follow.

  </details>
- feat(browser): choose per host whether browser requests open on this device or in the Host browser ([#3977](https://github.com/mihazs/lazysh/pull/3977))

  <details><summary>Details</summary>

  Settings, Sign-in on hosts, has a new "Where host browser requests open" choice, as a default and per host: This device (the default) or Host browser. With Host browser and the host's browser requests set to Always, a page that a program on the host asks to open (`xdg-open`, `$BROWSER`) and that needs no sign-in callback opens in the Host browser tool by itself, and the banner says so. Ask still waits for a tap, a page that returns to a port on the host keeps opening on this device, and when the Host browser is not on the page opens on this device instead of being lost.

  </details>
- feat(approvals): open the verified terminal from an approval request ([#4046](https://github.com/mihazs/lazysh/pull/4046))

  <details><summary>Details</summary>

  Each request on the Agents board has an Open terminal button. It revalidates the request, then opens the terminal only when its pane and server match a connected session, and otherwise says why it is disabled or that nothing was opened. It never decides the request.

  </details>
- feat(agents): take the text of the OpenCode input box into the Agent view composer ([#4122](https://github.com/mihazs/lazysh/pull/4122))

  <details><summary>Details</summary>

  Text typed in the OpenCode terminal box, on its start screen or in a session, becomes the Agent view composer draft with the same rules as Claude Code and Codex: the view typed in last wins, and a box that cannot be read exactly (a pasted-text token, a screen that is not the box) is left alone. The composer text is not written back into OpenCode's box yet.

  </details>
- feat(inbox): show unread attention in the workspace header ([#4047](https://github.com/mihazs/lazysh/pull/4047))

  <details><summary>Details</summary>

  The inbox is available from the header, with an indicator for unread events that need attention. On very narrow screens the Terminal / Agent control shows the action that switches to the other view.

  </details>
- feat(agents): show Kimi Code's recorded permission mode in the Agent view header ([#4022](https://github.com/mihazs/lazysh/pull/4022))

  <details><summary>Details</summary>

  The read-only Kimi Code view now shows the permission mode (`manual`, `auto` or `yolo`) its journal last recorded, and follows a change as the journal grows. Nothing is shown before the first recorded mode, and older companions show no chip.

  </details>
- feat(agents): expand a long Agent composer draft into a full-screen editor ([#4090](https://github.com/mihazs/lazysh/pull/4090))

  <details><summary>Details</summary>

  When a draft is taller than the message field, an Expand editor button opens the same field over the whole screen, with Send, Stop, attach and the mode switch under it, above the keyboard. Collapse editor, Escape or the Android Back returns to the composer with your text, caret and focus; sending closes it.

  </details>

### Patch Changes

- docs(agents): record the equivalent of dynamic workflows for every agent and test a failed workflow run ([#4024](https://github.com/mihazs/lazysh/pull/4024))
- fix(browser): say why an attach to your browser could not connect instead of calling it a refusal on the host ([#3978](https://github.com/mihazs/lazysh/pull/3978))

  <details><summary>Details</summary>

  A browser that quit after it was listed, a closed port and an answer that is not the browser now end the attach with their own messages, in English, Portuguese and Spanish. "Refused on the host" is shown only when the browser itself said no.

  </details>
- feat(terminal): support guarded draft insertion in managed Herdr ([#4045](https://github.com/mihazs/lazysh/pull/4045))
- fix(multiplexer): check listed Herdr and Zellij sessions before attachment ([#3976](https://github.com/mihazs/lazysh/pull/3976))

  <details><summary>Details</summary>

  Selecting a listed session now checks that it still exists instead of deliberately creating it when already missing. Named Open/create keeps its previous behavior. Herdr can still disappear between this check and its use-or-create command.

  </details>
- fix(companion): authenticate release lookups in the hosted Android install check ([#3967](https://github.com/mihazs/lazysh/pull/3967))
- ci(desktop): make the installed Windows bundle companion check a blocking gate ([#4009](https://github.com/mihazs/lazysh/pull/4009))
- docs(chat): record how Transcript returns to the originating terminal ([#4044](https://github.com/mihazs/lazysh/pull/4044))

  <details><summary>Details</summary>

  The parity matrix now lists the session, xterm history and tmux pane evidence for Back from Transcript, and states what is not covered: physical devices, other multiplexers, Mosh and Eternal Terminal.

  </details>
- fix(client): keep the session title readable on a phone when the header inbox bell has nothing to report ([#4174](https://github.com/mihazs/lazysh/pull/4174))

  <details><summary>Details</summary>

  Between 361px and 600px wide, the header's inbox bell shows only while an agent needs you, or in a browser preview where it explains why the inbox is unavailable. Workspace tools and the side menu still open the inbox.

  </details>
- refactor(build): move the host error, shell quoting and command types into a Tauri-free crate ([#4049](https://github.com/mihazs/lazysh/pull/4049))

  <details><summary>Details</summary>

  The first slice of #2743. `SshError`, `quote` and `Cmd` now live in `packages/host-base`, which depends on `serde` only; the app re-exports them and behaves as before.

  </details>
- fix(agents): the Agent view follows the new conversation after /new or /clear ([#4098](https://github.com/mihazs/lazysh/pull/4098))

  <details><summary>Details</summary>

  After `/new` or `/clear` the Agent view no longer keeps showing the previous conversation: a session that starts in a pane takes the pane from the finished sessions of the same agent, so the view shows the new conversation from its first prompt (Claude Code, Codex, Gemini CLI, Grok Build and OpenCode). The earlier session stays in the session list. Needs the updated companion.

  </details>
- fix(agents): mirror a multi-line Claude Code input box that shows the editor hint, and a prompt recalled with Up ([#4110](https://github.com/mihazs/lazysh/pull/4110))

  <details><summary>Details</summary>

  Text in the Claude Code box was not taken into the Agent view composer when the box held several lines and the row under it said `ctrl+g to edit in <editor>`, or when an earlier prompt was recalled with Up (the box rule then reads `History 2/2`). Both are read now; a real dialog is still never read as text.

  </details>

## 2.8.0

### Minor Changes

- feat(agents): show a Cline pane's configured model and effort on the Agent view badge ([#3953](https://github.com/mihazs/lazysh/pull/3953))

  <details><summary>Details</summary>

  A Cline pane now has a model badge. It shows the model and reasoning effort Cline's provider settings name, labelled as configured because the running session can differ, and says "Cline can't change model from here." instead of the generic text. Cline has no documented way to list or change models in a running session, so switching stays read-only until it has been observed on a real Cline. The companion's `lazysh-agent models --agent cline` returns the configured model; no credential leaves the host.

  </details>

## 2.7.1

### Patch Changes

- test(native-gui): retype the Zellij pane probe when a cold pane swallows it ([#3955](https://github.com/mihazs/lazysh/pull/3955))

## 2.7.0

### Minor Changes

- feat(agents): show the model of an Antigravity session on the Agent view's model badge ([#3972](https://github.com/mihazs/lazysh/pull/3972))

  <details><summary>Details</summary>

  The Antigravity hooks you already installed report the model, and the Agent view now names it on a badge. Changing the model or effort of `agy` from the badge is not available yet: the badge says that this version has not been checked, until a real `agy` run has been recorded. Update the companion on the host to see the model.

  </details>

## 2.6.1

### Patch Changes

- fix(agents): the question card follows the page the terminal shows and stops when a key does not move it ([#3979](https://github.com/mihazs/lazysh/pull/3979))

  <details><summary>Details</summary>

  A question with several pages now reads the page from the agent's screen (Claude Code and Codex): a page moved in the terminal moves the card, nothing is sent to a page the terminal has left, a terminal on Claude Code's review page shows **Submit answers**, and a key that leaves the terminal on the same page stops the flow with a message instead of sending more.

  </details>
- test(browser): assert the host browser is idle within two seconds of the Host browser view being hidden ([#3988](https://github.com/mihazs/lazysh/pull/3988))

  <details><summary>Details</summary>

  The opt-in Linux CPU measurement now defines idle as at most half the active CPU, or 10% of a core, and fails when the browser stays busier than that between one and two seconds after the pause. The numbers and the definition are in the host browser feasibility page.

  </details>
- fix(terminal): keep the native engine's selection highlight on its text when a resize re-wraps the line ([#3981](https://github.com/mihazs/lazysh/pull/3981))

  <details><summary>Details</summary>

  A selection made in the native terminal engine now stays on the text you chose when the window, the keyboard, rotation or the font size changes the width of the terminal, as it already did with xterm.js. Copy still returns the chosen text.

  </details>
- test(android): cover Herdr finger scrolling on guarded and stock hosts ([#3990](https://github.com/mihazs/lazysh/pull/3990))

## 2.6.0

### Minor Changes

- feat(agents): answer a freshly started agent's first-run dialog from the Agent view ([#4052](https://github.com/mihazs/lazysh/pull/4052))

  <details><summary>Details</summary>

  The options of a first-run dialog card (Claude Code's text style page and approvals, Codex's sign-in pages and folder trust) on a tmux pane are now buttons that answer the dialog. A tap moves the highlight and presses Enter only while the pane still runs Claude Code or Codex and still shows exactly that dialog; a pane that changed gets no key, and nothing but a pick or a cancel can be sent this way. Herdr and Zellij panes without a session id, and pages that take text, still wait in the terminal.

  </details>

## 2.5.0

### Minor Changes

- feat(agents): open the Agent view paperclip as a context menu on the button, not a panel above the field ([#4063](https://github.com/mihazs/lazysh/pull/4063))

  <details><summary>Details</summary>

  Tapping the paperclip no longer pushes the composer up with a row of choices. A compact menu appears over the button, with an arrow, above it or below when there is no room, and stays inside the screen. Its rows, each with an icon, are Choose file, Photo or camera, Paste clipboard image and Upload options. Arrow keys, Home and End move through them, Escape closes the menu and returns to the button, and a press outside closes it. The composer keeps its height.

  </details>

### Patch Changes

- fix(agents): keep the Agent view status chips on one row that scrolls sideways ([#4061](https://github.com/mihazs/lazysh/pull/4061))

  <details><summary>Details</summary>

  The model chip and the running, shell and monitor counters under the message field wrapped onto up to three rows on a phone and took height from the conversation. They now stay on one row; what does not fit scrolls sideways with a soft fade at the clipped edge, and a swipe on the row scrolls it without switching views. The lists the counters open still open below the row.

  </details>

## 2.4.1

No changes in this release.

## 2.4.0

### Minor Changes

- feat(agents): change an OpenCode session's model and variant from the Agent view's model badge ([#3975](https://github.com/mihazs/lazysh/pull/3975))

  <details><summary>Details</summary>

  Tapping the badge on an OpenCode 2.x session lists the models of the providers you are signed in to, grouped by provider, each with the variants (its effort) that model offers. One tap switches the session through the OpenCode background service, so it works without a tmux pane, and a change asked while a turn runs applies from the next turn. The badge now also shows the variant the newest reply ran with. Keys and URLs in the service's model list are never passed on.

  </details>
- feat(agents): show the Agent view in local terminals whose target runs the companion ([#3992](https://github.com/mihazs/lazysh/pull/3992))

  <details><summary>Details</summary>

  A local terminal now has the Terminal | Agent switch, Both on wide desktop and the remembered choice, like an SSH session. In a local tmux terminal only the reports of the server it is attached to are shown, checked against that server's live identity (Linux), so a second tmux server with the same label and pane id cannot supply them. Plain PTY and Zellij follow the remote rules, and confirmed input still goes through the guarded local tmux and Herdr paths. The local launcher choices, Windows and macOS identity checks are still to come.

  </details>

### Patch Changes

- test(multiplexers): focus the exact pane of a hook in real tmux, rmux and Zellij panes from a tap over owned OpenSSH ([#3991](https://github.com/mihazs/lazysh/pull/3991))

  <details><summary>Details</summary>

  The owned OpenSSH suite now also runs a companion hook inside a pane of a named-server tmux, an rmux and a Zellij, checks that the client's board lists that pane with its server, and that the tap the app makes for the row moves each multiplexer's own focus to exactly that pane. No default or behaviour changes.

  </details>
- perf(agents): show a terminal's last known conversation as soon as the Agent view opens again, before the pane is checked ([#3996](https://github.com/mihazs/lazysh/pull/3996))

  <details><summary>Details</summary>

  Coming back to a tmux or Zellij terminal whose agent the Agent view followed before now paints the last known messages and starts reading the conversation while the host is still asked which agent the pane runs. The message field and the other controls that act on the pane appear only after that check, and the messages are marked as possibly out of date until the host answers. Nothing is stored on disk.

  </details>

## 2.3.3

### Patch Changes

- fix(agents): keep the Agent composer's button row inside the message field at its height limit ([#3921](https://github.com/mihazs/lazysh/pull/3921))

  <details><summary>Details</summary>

  A long draft now scrolls inside its own box while attach, terminal, mode and Stop stay in the field under it, above the keyboard. On a window under 620 px tall the field stops at 30% of the screen, not 40%.

  </details>

## 2.3.2

### Patch Changes

- fix(ci): resolve release Android dependencies from the Maven Central mirror first so a 429 cannot fail a release ([#3985](https://github.com/mihazs/lazysh/pull/3985))

  <details><summary>Details</summary>

  The release Android job and the F-Droid source build now list Google's byte-identical Maven Central mirror ahead of Maven Central, which stays the fallback. No dependency version, checksum check or app behavior changes.

  </details>

## 2.3.1

No changes in this release.

## 2.3.0

### Minor Changes

- feat(agents): move the Agent view header buttons and the companion text into the options menu, with an icon beside every row ([#3923](https://github.com/mihazs/lazysh/pull/3923))

  <details><summary>Details</summary>

  On a phone the Agent view header kept the companion version, New agent, Search, Options and Terminal beside a title that was cut. The header now holds the title, the state and the three-dots button. Search, New agent, Terminal and the companion version and update are rows of the options menu, 44 px tall, each with an icon beside its label.

  </details>

## 2.2.3

### Patch Changes

- docs(terminal): record the per-case native browser matrix and mark the real-core Mosh cases merged ([#4026](https://github.com/mihazs/lazysh/pull/4026))

## 2.2.2

### Patch Changes

- docs(browser): record the independent review of the host browser against its threat model ([#4014](https://github.com/mihazs/lazysh/pull/4014))

  <details><summary>Details</summary>

  The review note names the reviewer and the commit, gives each threat-model row a verdict with its evidence, and lists what was not reviewed. It found no blocker; the one defect it found, that attaching missed a Chromium started with its own profile, is fixed separately.

  </details>

## 2.2.1

### Patch Changes

- test(android): record where the handback PID marker is lost when it never shows ([#3949](https://github.com/mihazs/lazysh/pull/3949))

## 2.2.0

### Minor Changes

- feat(agents): change the model and effort from the Agent view's model badge, starting with Claude Code ([#3946](https://github.com/mihazs/lazysh/pull/3946))

  <details><summary>Details</summary>

  Tapping the badge opens the agent's own list of models, each with the efforts that model supports. One tap applies one change, for that session only: the saved default in `~/.claude/settings.json` is not touched. Changes asked while a turn runs wait for it to end. An agent or pane that cannot switch shows the badge read-only with the reason, in English, Portuguese and Spanish, instead of the old "unavailable" text. Claude Code on tmux works now; the companion gains `lazysh-agent models --pane-id` and `set-model`, and a host with an older companion keeps the `/model` shortcut.

  </details>

### Patch Changes

- fix(settings): show an icon beside every Preferences row ([#3936](https://github.com/mihazs/lazysh/pull/3936))

  <details><summary>Details</summary>

  AI account usage, Show image previews, Sign-in on hosts, Gestures and the Gesture test had no icon tile beside the label. Every row now has one, Cloud service has its own cloud icon, and a new page without an icon gets a neutral tile instead of a bare row.

  </details>

## 2.1.1

### Patch Changes

- fix(agents): count shells Claude Code moves to the background itself ([#3911](https://github.com/mihazs/lazysh/pull/3911))

  <details><summary>Details</summary>

  The Agent view showed fewer running shells than the Claude Code footer. A command that ran past its timeout, or that Claude Code backgrounded so a message could reach the agent, was never counted. It now counts as a running shell until it ends.

  </details>
- test(android): aim side-menu swipes at visible terminal content ([#3542](https://github.com/mihazs/lazysh/pull/3542))

## 2.1.0

### Minor Changes

- feat(agents): move the Agent view's Stop button into the message field so the text keeps the row's width ([#3857](https://github.com/mihazs/lazysh/pull/3857))

  <details><summary>Details</summary>

  Stop now sits at the trailing end of the row below the text, inside the field, instead of a second disc beside it. Send stays beside the field, and the two never touch.

  </details>

## 2.0.1

### Patch Changes

- fix(browser): attaching to your browser never connects twice and refuses a server that is not the browser ([#3903](https://github.com/mihazs/lazysh/pull/3903))

  <details><summary>Details</summary>

  Try again, a link opened in the host browser and a failed navigation no longer attach to your browser a second time, which raised another approval dialog on the host. The companion now checks the WebSocket accept key, lists a browser only when every listener on its port is yours, and reads its port file without following a link. Nothing changes for the managed browser.

  </details>

## 2.0.0

### Patch Changes

- feat(agents): find activity setup in Preferences instead of the Agents toolbar ([#3540](https://github.com/mihazs/lazysh/pull/3540))

  <details><summary>Details</summary>

  Open Preferences and select Agents to configure the host companion, hooks and keep-awake settings.

  </details>
- test(android): identify why the Zellij host tab readback rejected the fixture topology ([#3537](https://github.com/mihazs/lazysh/pull/3537))
- test(ios): retain the native terminal release phase after a stalled callback ([#3539](https://github.com/mihazs/lazysh/pull/3539))
- test(tmux): identify saved-session snapshot failures ([#3551](https://github.com/mihazs/lazysh/pull/3551))

  <details><summary>Details</summary>

  The owned test records bounded binding and lifecycle state when the saved-session snapshot fails.

  </details>
- test(android): report the host-key review stage without retaining credentials ([#3544](https://github.com/mihazs/lazysh/pull/3544))
- fix(test): accept a reset when the auth tunnel rejects a ninth connection ([#3532](https://github.com/mihazs/lazysh/pull/3532))
- docs(terminal): clarify native engine availability and historical rollout evidence ([#3545](https://github.com/mihazs/lazysh/pull/3545))

  <details><summary>Details</summary>

  The migration plan now distinguishes explicit native selection from the still-gated default flip and identifies its older gate review as historical.

  </details>
- fix(ci): retry published Android smoke-driver dependency resolution ([#3534](https://github.com/mihazs/lazysh/pull/3534))

## 1.147.0

### Minor Changes

- feat(browser): the companion can attach to a Firefox that is already running ([#3847](https://github.com/mihazs/lazysh/pull/3847))

  <details><summary>Details</summary>

  `lazysh-agent host-browser discover` now lists a Firefox the user started with `--remote-debugging-port`, and an `open` with an acknowledged `attach` id connects to it over WebDriver BiDi. It shows the browser's open pages, switches between them and navigates, closes only the pages it opened, and ends its session and clears the page size when the view ends, leaving Firefox as it found it. A Firefox that already holds a BiDi session is reported as busy and is never restarted. The app does not offer this yet. Nothing changes for the managed browser.

  </details>

## 1.146.0

### Minor Changes

- feat(browser): open terminal links and browser requests in the host browser ([#3736](https://github.com/mihazs/lazysh/pull/3736))

  <details><summary>Details</summary>

  With the Host browser on, the terminal's link menu for a web address (touch and hold, or right-click) has **Open on host**, and a page a host program asked for through `xdg-open` or `BROWSER` offers **Open in host browser**. Nothing opens without a tap on that item, and a sign-in that returns to a port on the host keeps opening on this device.

  </details>

### Patch Changes

- fix(browser): show the first page and a clear error when the host browser fails to load ([#3736](https://github.com/mihazs/lazysh/pull/3736))

  <details><summary>Details</summary>

  The Host browser now loads the address it is given instead of staying on `about:blank`, and says why a page did not load (not found, refused, unreachable, certificate, too slow) with **Try again**. Without a page it says so instead of showing a blank view.

  </details>

## 1.145.0

### Minor Changes

- feat(wsl): use the selected distribution's companion for local agent activity ([#3427](https://github.com/mihazs/lazysh/pull/3427))

  <details><summary>Details</summary>

  A WSL session uses a checked Linux companion in that distribution and keeps its agent activity separate from other distributions. Real Windows WSL runtime verification remains pending.

  </details>

## 1.144.0

### Minor Changes

- feat(agents): put the Agent composer's attach, terminal and mode buttons below the text so the field uses the full width ([#3824](https://github.com/mihazs/lazysh/pull/3824))

  <details><summary>Details</summary>

  The text now fills the whole message field instead of sharing its row with the buttons.

  </details>
- feat(settings): option to show the bottom action bar on phones, hidden by default ([#3828](https://github.com/mihazs/lazysh/pull/3828))

  <details><summary>Details</summary>

  The strip of menu, view and bottom-menu buttons above the terminal on phones is now hidden by default, so the terminal gets its height back. The same actions stay on the edge swipes. Turn on "Show the action bar on phones" in Settings, Appearance to keep the strip. It also returns by itself while the view-switch or bottom-menu gesture is switched off.

  </details>

### Patch Changes

- fix(browser): allow a second device to confirm access to an enabled host browser ([#3557](https://github.com/mihazs/lazysh/pull/3557))
- fix(agents): group the Agent view header buttons so their icons sit closer together ([#3155](https://github.com/mihazs/lazysh/pull/3155))

  <details><summary>Details</summary>

  The New agent, Search, Options and Terminal buttons now touch each other and show larger icons, so the drawn icons are 22 px apart instead of 30. The buttons stay 44 px targets.

  </details>
- fix(agents): stop the dialog check when its screen is uncertain ([#3548](https://github.com/mihazs/lazysh/pull/3548))

  <details><summary>Details</summary>

  The development-host drift check stops before the next command if it cannot recognize a screen or close a dialog. Unattended scheduling still needs proof that a command cannot become a model prompt.

  </details>

## 1.143.2

No changes in this release.

## 1.143.1

### Patch Changes

- feat(agents): show a workflow's live elapsed time from its own start in the Agent view ([#3086](https://github.com/mihazs/lazysh/pull/3086))

  <details><summary>Details</summary>

  A running workflow with a progress tree now shows how long it has run, counted from the workflow's own start and updated every second. A done, failed or stopped workflow keeps the time it ended at.

  </details>

## 1.143.0

### Minor Changes

- feat(settings): preview app themes in a sheet ([#3482](https://github.com/mihazs/lazysh/pull/3482))

  <details><summary>Details</summary>

  The App theme setting now opens a sheet and applies each selection immediately.

  </details>

### Patch Changes

- fix(test): resolve the Host Browser test companion path in ESM ([#3417](https://github.com/mihazs/lazysh/pull/3417))

## 1.142.0

### Minor Changes

- feat(browser): attach the Host browser to a browser you already have open ([#3865](https://github.com/mihazs/lazysh/pull/3865))

  <details><summary>Details</summary>

  The Host browser tool has an Attach to your browser button. It lists the Chrome or Chromium the host runs with remote debugging on, shows what attaching exposes and asks you to acknowledge it, waits while you allow the connection on the host's screen, then lists that browser's tabs so you can switch between them or open a new one. Detach leaves your browser and its tabs as they were; the app never closes your tabs. Without a debuggable browser the screen shows how to start Chrome or Firefox with remote debugging, with copy buttons. The blank managed session is unchanged.

  </details>

## 1.141.0

### Minor Changes

- feat(agents): show the Agent view status block below the message field and drop the "Sent" line ([#3839](https://github.com/mihazs/lazysh/pull/3839))

  <details><summary>Details</summary>

  The workflow strip, model chip, background counters and Working row now sit below the message field. The "Sent" confirmation under the field is gone; Sending, Queued, Not in the conversation yet, Not sent and Delivery unknown still show.

  </details>

## 1.140.0

### Minor Changes

- feat(browser): the app can list the browsers on the host that it may attach to and open one of them ([#3845](https://github.com/mihazs/lazysh/pull/3845))

  <details><summary>Details</summary>

  The app asks the host for the Chrome or Chromium the user already runs and starts a view of the one the user picked, after the user acknowledged what that exposes. The view says when the browser is waiting for approval on the host's screen and names why an attach ended. The app does not offer this yet: no screen uses it, and nothing changes for the managed browser or any default.

  </details>

## 1.139.0

### Minor Changes

- feat(companion): show the host companion version and available updates ([#3325](https://github.com/mihazs/lazysh/pull/3325))

  <details><summary>Details</summary>

  The Agent view and Host settings show a recorded available update and open the existing installation controls without starting an update.

  </details>

## 1.138.0

### Minor Changes

- feat(connections): move host transport settings into a focused detail view ([#3473](https://github.com/mihazs/lazysh/pull/3473))

  <details><summary>Details</summary>

  The host editor now opens transport settings separately; the selected transport and its values are unchanged when returning to the editor.

  </details>
- feat(connections): explain SSH connection failures and offer recovery actions ([#3480](https://github.com/mihazs/lazysh/pull/3480))

  <details><summary>Details</summary>

  Connection errors now give guidance for address lookup, refusal, timeout, authentication and changed host keys. Technical details are disclosed on request when safe; a changed host key remains blocked.

  </details>

### Patch Changes

- perf(agents): show the last known messages when you come back to an Agent view conversation ([#3137](https://github.com/mihazs/lazysh/pull/3137))

  <details><summary>Details</summary>

  Coming back to a conversation (another agent or session and back, or after a reconnect) shows the last known messages at once, then replaces them with the host's answer. A status marks cached messages as potentially out of date until the refresh succeeds. Kept in memory only, at most 8 conversations of 100 messages, and dropped whenever app access changes.

  </details>
- feat(agents): refresh the Agents lists by pulling them down, with Refresh moved into Settings ([#3154](https://github.com/mihazs/lazysh/pull/3154))

  <details><summary>Details</summary>

  The Refresh button is gone from the Agents page and from the all-hosts board. Pull the list down when it is scrolled to the top, or choose Refresh in Settings, Agents. The automatic five-second read and the Setup button are unchanged.

  </details>
- test(android): verify New agent launches over owned SSH ([#3395](https://github.com/mihazs/lazysh/pull/3395))

## 1.137.0

### Minor Changes

- feat(agents): choose a new workspace or a tab in an existing one for a New agent in Herdr ([#3688](https://github.com/mihazs/lazysh/pull/3688))

  <details><summary>Details</summary>

  On a Herdr session, **New agent** now asks where the agent starts: **New workspace** (the default, as before) or **New tab in an existing workspace**, picked from the session's workspaces with that workspace's folder filled in. The optional label is now named **Workspace name** or **Tab label**.

  </details>
- feat(agents): keep the Agent composer draft per conversation across reloads and reconnects ([#3675](https://github.com/mihazs/lazysh/pull/3675))

  <details><summary>Details</summary>

  The text typed in the Agent view message box, and the files attached to it, are now kept on this device for each conversation of each host. Switching to another agent session and back, reloading, restarting the app or reconnecting brings the draft back. Drafts are cleared when sent, kept for 30 days and not shared between devices.

  </details>

## 1.136.0

### Minor Changes

- feat(agents): show an empty chat for an Agent view session with no messages yet ([#3695](https://github.com/mihazs/lazysh/pull/3695))

  <details><summary>Details</summary>

  A freshly started agent now opens as a chat with its composer instead of a list of sessions or a read error, in tmux, Zellij and Herdr. The list of sessions moves to the options for a pane that runs a known agent. Update the host companion: older ones show a read error until the agent writes its first message.

  </details>

### Patch Changes

- fix(agents): a question shown as a card in the Agent view no longer also asks you to open the terminal ([#3151](https://github.com/mihazs/lazysh/pull/3151))

  <details><summary>Details</summary>

  The dock under the conversation drew "The agent is waiting for you in the terminal", the raw screen and Show terminal next to the question card of a Claude Code question. It now leaves a question the conversation shows as a card to that card; a question with no card (records not read yet, or an agent that records none) still shows the screen and the terminal handoff.

  </details>

## 1.135.0

### Minor Changes

- feat(agents): mirror the agent's input box with the Agent view composer ([#3687](https://github.com/mihazs/lazysh/pull/3687))

  <details><summary>Details</summary>

  Text typed in the input box of Claude Code or Codex now appears in the Agent view composer, with the caret at its end, so a message started in the terminal can be continued there. Text typed in the composer is never overwritten, and a box that cannot be read exactly (a dialog, a pasted-text token) is skipped. Works on tmux, Herdr and Zellij; the other direction follows.

  </details>

## 1.134.1

### Patch Changes

- fix(agents): keep the line being typed visible when a long Agent composer draft grows ([#3829](https://github.com/mihazs/lazysh/pull/3829))

  <details><summary>Details</summary>

  The Agent view composer no longer scrolls back to the top of a draft taller than the field each time you type; the last line stays in view above the keyboard.

  </details>

## 1.134.0

### Minor Changes

- feat(agents): browse earlier prompts from the Agent view composer on touch ([#3676](https://github.com/mihazs/lazysh/pull/3676))

  <details><summary>Details</summary>

  The Agent view composer has a History chip above the field that lists earlier prompts, newest first, with Older and Newer buttons to step through them. The list includes prompts typed in the terminal and before a reload. Picking one fills the field and never sends it.

  </details>
- feat(agents): New agent opens a terminal session in the folder when the session has no multiplexer ([#3076](https://github.com/mihazs/lazysh/pull/3076))

  <details><summary>Details</summary>

  In a session with no tmux, Zellij or Herdr, **New agent** now opens a new terminal session on the same host, in the chosen folder (existing, new or a new Git worktree), running the agent, with the same review step and literal-argument safety as the multiplexer launches. It replaces **Start in a folder** in plain shells. The new session closes when the agent exits.

  </details>

## 1.133.0

### Minor Changes

- feat(browser): the companion can attach to a Chrome or Chromium that is already running ([#3840](https://github.com/mihazs/lazysh/pull/3840))

  <details><summary>Details</summary>

  `lazysh-agent host-browser discover` lists the debuggable browsers the user already runs, and the host browser relay accepts an `open` with an acknowledged `attach` id. It shows the browser's open pages, switches between them and navigates, closes only the pages it opened, and leaves the browser as it found it when the view ends. The app does not offer this yet. Nothing changes for the managed browser.

  </details>

## 1.132.0

### Minor Changes

- feat(terminal): add a floating shortcut palette ([#3498](https://github.com/mihazs/lazysh/pull/3498))

  <details><summary>Details</summary>

  The terminal header now has a palette button next to Compose and Hide keys; on a phone it is in the bottom menu so the header stays one compact row. It opens favorites, terminal keys, staged agent commands and attachment actions over the terminal without resizing it.

  </details>
- feat(onboarding): guide first-time host and companion setup ([#3493](https://github.com/mihazs/lazysh/pull/3493))
- feat(home): show saved hosts on the phone ([#3493](https://github.com/mihazs/lazysh/pull/3493))

  <details><summary>Details</summary>

  When hosts are saved, the phone home now lists them directly instead of showing the first-run welcome.

  </details>
- feat(agents): show reported activity in desktop columns ([#3496](https://github.com/mihazs/lazysh/pull/3496))

  <details><summary>Details</summary>

  At window widths of 1100 pixels and above, Agents activity now uses the workspace for Attention, Working and Done columns. The connected terminal stays mounted and can be reopened from navigation.

  </details>

### Patch Changes

- ci(windows): require the Windows-to-WSL multiplexer tests to pass ([#3523](https://github.com/mihazs/lazysh/pull/3523))
- fix(notifications): resume paused remote notifications without hanging ([#3494](https://github.com/mihazs/lazysh/pull/3494))
- test(chat): verify recorded images and Follow on Android ([#3520](https://github.com/mihazs/lazysh/pull/3520))

  <details><summary>Details</summary>

  The owned Android SSH acceptance checks explicit recorded-image preview and verifies that Follow displays a host append and stops updating when disabled.

  </details>
- test(chat): verify return to a scrolled tmux pane ([#3489](https://github.com/mihazs/lazysh/pull/3489))

  <details><summary>Details</summary>

  The owned Linux GUI acceptance now checks that Transcript preserves the tmux copy-mode position and respects an externally selected pane.

  </details>

## 1.131.0

### Minor Changes

- feat(agents): run a command in a new terminal tab from the Agent view composer ([#3696](https://github.com/mihazs/lazysh/pull/3696))

  <details><summary>Details</summary>

  A Terminal button beside the paperclip opens a one-line command panel. It creates a tmux window, Herdr tab or Zellij tab in the agent's folder and runs the command there, without leaving the Agent view or touching the draft. Show terminal selects the new tab.

  </details>

## 1.130.1

### Patch Changes

- fix(agents): answer multi-page questions in the Agent view and show the answers given ([#3711](https://github.com/mihazs/lazysh/pull/3711))

  <details><summary>Details</summary>

  The question card in the Agent view no longer lists the options twice or sends you to the terminal: each option is one tappable button, a call with several questions shows one page at a time, and the answer the agent recorded (a typed one included) appears on the card. The terminal button only shows when the card cannot answer the question.

  </details>
- fix(terminal): keep a text selection through scroll and resize ([#3686](https://github.com/mihazs/lazysh/pull/3686))

  <details><summary>Details</summary>

  A selection now keeps the text you chose when the terminal scrolls, rotates, resizes (the keyboard opening or closing) or a full-screen program redraws the rows under it, and Copy returns that text. A quick tap anywhere outside the selected cells and the selection's own actions now clears the selection.

  </details>
- fix(agents): count only active monitors in the Agent view and list them first ([#3682](https://github.com/mihazs/lazysh/pull/3682))

  <details><summary>Details</summary>

  The background-work panel counts the monitors that still run instead of every monitor the conversation started, lists them before the ended ones and folds the history behind "N more". A monitor that reached its deadline now ends as done, and one that reported an event no longer ends with it.

  </details>
- feat(agents): show progress while New agent starts an agent ([#3685](https://github.com/mihazs/lazysh/pull/3685))

  <details><summary>Details</summary>

  The New agent dialog shows a spinner while it prepares and runs the commands, and the Agent view shows "Starting <agent>..." under its header until the new agent reports, with Show terminal and Dismiss after 45 seconds.

  </details>
- feat(terminal): type a tapped snippet straight into the terminal instead of opening the composer ([#3684](https://github.com/mihazs/lazysh/pull/3684))

  <details><summary>Details</summary>

  Tapping a snippet on the toolbar's Snippets page now pastes its text into the terminal without pressing Enter, so the soft keyboard and the toolbar page stay as they are. Snippets are no longer edited before sending; Compose still works for text you want to review first, and an open Compose draft is never overwritten.

  </details>
- fix(browser): opening Preview or another tool after the Host browser no longer freezes the app ([#3732](https://github.com/mihazs/lazysh/pull/3732))

  <details><summary>Details</summary>

  Once the Host browser had been opened in a session, choosing Preview, Files or Diff made the screen glitch until the app was restarted, because the kept Host browser and the tool shared one React key and each render replaced the other. The Host browser now has its own key, stays running while the other tool shows, and is not restarted.

  </details>
- test(android): stabilize native surface touch acceptance ([#3689](https://github.com/mihazs/lazysh/pull/3689))

  <details><summary>Details</summary>

  Wait for the owned window to accept input before checking both surface stacking orders.

  </details>

## 1.130.0

### Minor Changes

- feat(agents): complete skills and custom commands in the Agent view slash menu ([#3680](https://github.com/mihazs/lazysh/pull/3680))

  <details><summary>Details</summary>

  Typing `/` in the Agent view composer for Claude Code now also lists the session's skills and the custom commands and skills in the project and home `.claude` folders, matching by prefix first and then by any part of the name. Choosing one only inserts its text.

  </details>
- feat(agents): put Send outside the message field in the Agent view composer, like WhatsApp ([#3690](https://github.com/mihazs/lazysh/pull/3690))

  <details><summary>Details</summary>

  Send, and Stop while the agent works, are now round 44 px buttons beside the message field instead of inside it. The field grows upward and scrolls inside itself while Send stays at its bottom corner, so nothing moves when the keyboard opens or the draft wraps. Names, roles and tab order are unchanged.

  </details>

## 1.129.0

### Minor Changes

- feat(terminal): tap a printed URL to open it, hold or right-click for Copy and Open ([#3738](https://github.com/mihazs/lazysh/pull/3738))

  <details><summary>Details</summary>

  A tap or click on an `http` or `https` address in the terminal (plain, wrapped over several rows, or an OSC 8 hyperlink) now opens it on your device at once. The confirmation bar with Open in browser, Copy URL and Dismiss is gone for terminal links. Touch and hold, or right-click, shows a menu with the full address and Copy and Open (a hold that is not over an address still selects a word, and a program that tracks the mouse keeps its right click unless Shift is held). On a phone the menu is a sheet above the soft keyboard that leaves the keyboard open. An Open on host item follows once the Host browser can load a first page. Links in the Agent view's transcript keep their own confirmation.

  </details>
- feat(agents): show a running workflow's progress bar and explore its phases and agents ([#3681](https://github.com/mihazs/lazysh/pull/3681))

  <details><summary>Details</summary>

  The Agent view shows a one-line progress strip above the composer while a Claude Code workflow runs: its name, running phase, a bar with one segment per phase, agents finished and elapsed time. Tapping it opens an explorer with All, Running and Failed filters, folded phases and each agent's state, tool calls, tokens and last line, with Open conversation and a way back.

  </details>
- feat(voice): configure Cloud dictation from Preferences without a session ([#3450](https://github.com/mihazs/lazysh/pull/3450))

  <details><summary>Details</summary>

  Cloud service enrollment and removal now live in Preferences. Active dictation and in-flight configuration remain mutually protected.

  </details>
- feat(settings): choose whether sessions open in Terminal or Agent view ([#3683](https://github.com/mihazs/lazysh/pull/3683))

  <details><summary>Details</summary>

  Preferences > Appearance and fonts has a new "Open sessions in" setting. Terminal stays the default. A session you switch to Terminal or Agent yourself keeps that choice.

  </details>
- feat(agents): show a freshly started agent's first-run dialog in the Agent view instead of an empty view ([#3697](https://github.com/mihazs/lazysh/pull/3697))

  <details><summary>Details</summary>

  The Agent view of a tmux pane whose Claude Code or Codex has not reported yet, and so has no conversation, now shows the dialog the agent is asking (Claude Code's text style page and approvals, Codex's sign-in pages and folder trust) as a card with large options, instead of "No agent conversation for this terminal". The card is read-only for now: answer in the terminal. Pages that take text, such as a login link or an API key, say the agent is waiting in the terminal. The card scrolls inside the view, so no option sits under the keyboard.

  </details>
- feat(agents): open the file of a changed-file card in the Files view ([#3089](https://github.com/mihazs/lazysh/pull/3089))

  <details><summary>Details</summary>

  A file update card in the Agent view now has an "Open <path> in Files" button when the path is absolute and the file was not deleted. It switches to Files, lists the file's folder and shows the file. Opening the change in the Diff view is not part of this change.

  </details>

### Patch Changes

- fix(local): closing a local multiplexer terminal no longer types Enter and Ctrl-D into its pane ([#3742](https://github.com/mihazs/lazysh/pull/3742))

  <details><summary>Details</summary>

  Closing a desktop terminal attached to tmux or rmux used to write a newline and the EOF character into the client, which forwarded them to the shell of its pane; the shell could exit and take the session with it. Closing now sends nothing and still stops the client. No default changes.

  </details>
- feat(agents): scroll the Agent view header title and details sideways instead of up and down ([#3677](https://github.com/mihazs/lazysh/pull/3677))

  <details><summary>Details</summary>

  A long session title and the row of chips now stay on one line and scroll horizontally, in the same rest-and-advance loop (and the same Preferences switch). The header keeps its 44 px for any text, so the terminal below never moves.

  </details>
- fix(ci): use a verified Debian mirror for the pinned Mosh fixture ([#3279](https://github.com/mihazs/lazysh/pull/3279))

## 1.128.1

### Patch Changes

- test(android): record tmux prompt delivery when the packaged test fails ([#3309](https://github.com/mihazs/lazysh/pull/3309))

## 1.128.0

No changes in this release.

## 1.127.0

### Minor Changes

- feat(browser): navigate host browser tabs and open pages on this device ([#3401](https://github.com/mihazs/lazysh/pull/3401))

  <details><summary>Details</summary>

  Loopback HTTP pages open through Preview; external pages ask for confirmation before opening on this device. The host browser stays mounted when Preview opens.

  </details>

## 1.126.0

### Minor Changes

- feat(browser): control the host's browser from the Host browser tool with taps, scrolling, text and keys ([#3143](https://github.com/mihazs/lazysh/pull/3143))

  <details><summary>Details</summary>

  The Host browser tool now has a **Control** switch, off at every start and whenever the view stops being live. While it is on, a tap, a long press, a drag and the phone keyboard reach the host's browser; while it is off nothing is sent. The tool hides **Zoom page** and explains the page-zoom and text-composition limits when Firefox reports them. Local frame zoom remains available.

  Device clipboard paste stays off.

  If browser input or a pause change cannot be delivered, the session ends and shows an error. An interrupted control change may also end the session.

  </details>

### Patch Changes

- test(herdr): retry the guarded Mosh prepare while the guard repaints ([#3652](https://github.com/mihazs/lazysh/pull/3652))
- fix(agent): report why Windows refuses to create the auto-update scheduled task ([#3654](https://github.com/mihazs/lazysh/pull/3654))

  <details><summary>Details</summary>

  When `auto-update enable` fails on Windows, the companion now prints the exit code and message of `schtasks /Create` before `timerFailed`, and releases the temporary task file before `schtasks` reads it. Exit codes and the task definition are unchanged.

  </details>
- fix(ci): wait for focus restoration in the browser-data confirmation test ([#3458](https://github.com/mihazs/lazysh/pull/3458))
- fix(ci): back off inside Gradle when Maven Central answers 429 in Android builds ([#3650](https://github.com/mihazs/lazysh/pull/3650))

  <details><summary>Details</summary>

  Android CI, release and F-Droid Gradle builds now retry a throttled repository response up to 8 times with a 2 second exponential initial backoff, instead of the Gradle defaults of 3 tentatives and 125 ms. No default for users changes; the Gradle cache key changes once because it hashes `gradle.properties`.

  </details>
- test(herdr): stop the managed remote build guard test timing out on busy CI runners ([#3709](https://github.com/mihazs/lazysh/pull/3709))

  <details><summary>Details</summary>

  The Herdr source tests now allow 60 seconds instead of bun's 5 second default; no assertion changed.

  </details>
- fix(test): find managed Herdr history sockets in Android fixtures ([#3456](https://github.com/mihazs/lazysh/pull/3456))
- test(host-browser): wait for the relay to go quiet instead of fixed sleeps ([#3651](https://github.com/mihazs/lazysh/pull/3651))
- fix(test): tap the terminal before the Appium typing spec starts typing ([#3715](https://github.com/mihazs/lazysh/pull/3715))

  <details><summary>Details</summary>

  The Android Appium typing and Backspace spec (#1208) now focuses the terminal with a tap, as the other keyboard specs do, instead of relying on the soft keyboard still being carried over from the host-key dialog, which made it fail on slow emulators. Test-only; no app behavior changes.

  </details>
- fix(gestures): replace gesture lines and invisible handles with visible actions ([#3441](https://github.com/mihazs/lazysh/pull/3441))

  <details><summary>Details</summary>

  Connected phone sessions with the top bar hidden now reserve a 44-pixel action strip for navigation, view switching, and the bottom menu. With the top bar visible, open the bottom menu from Workspace tools. The old gesture-line setting is retired; other gesture preferences are preserved.

  </details>
- fix(terminal): answer the native handback even when the terminal core is busy ([#3653](https://github.com/mihazs/lazysh/pull/3653))

  <details><summary>Details</summary>

  Switching a native terminal to xterm.js no longer waits on the core's screen lock, so the switch completes instead of leaving the native surface in place.

  </details>
- test(sessions): verify desktop Herdr workspace restore ([#3471](https://github.com/mihazs/lazysh/pull/3471))
- fix(test): keep Appium on the configured ADB server ([#3455](https://github.com/mihazs/lazysh/pull/3455))

  <details><summary>Details</summary>

  Custom ADB_SERVER_SOCKET endpoints are rejected; use ANDROID_ADB_SERVER_PORT for a private server.

  </details>
- fix(android): recover from malformed emulator SDK archives in CI ([#3460](https://github.com/mihazs/lazysh/pull/3460))

## 1.125.2

### Patch Changes

- test(android): allow expected SSH refusals during credential retry ([#3448](https://github.com/mihazs/lazysh/pull/3448))

## 1.125.1

### Patch Changes

- fix(ci): keep generated Android release notes on the version-only route ([#3431](https://github.com/mihazs/lazysh/pull/3431))
- test(android): report Appium terminal input hit targets ([#3446](https://github.com/mihazs/lazysh/pull/3446))
- test(android): avoid rejecting valid ADB listener fingerprints ([#3429](https://github.com/mihazs/lazysh/pull/3429))
- test(desktop): report native prefix save failures ([#3449](https://github.com/mihazs/lazysh/pull/3449))
- test(android): report companion hook completion failures ([#3447](https://github.com/mihazs/lazysh/pull/3447))
- test(android): report Zellij tab readback failures ([#3445](https://github.com/mihazs/lazysh/pull/3445))

## 1.125.0

### Minor Changes

- feat(rmux): open local rmux sessions on Linux ([#3434](https://github.com/mihazs/lazysh/pull/3434))

  <details><summary>Details</summary>

  Linux local sessions can discover and attach an admitted rmux 0.10 server. Jump To and confirmed input remain limited pending real-runtime qualification; Windows local rmux is not yet available.

  </details>
- feat(auth): open pages requested by a host after consent ([#3436](https://github.com/mihazs/lazysh/pull/3436))

  <details><summary>Details</summary>

  Open the pages a program on the host asks for on this device. With the browser shim installed on a host (off by default), a program that wants a browser (`gh auth login --web`, `aws sso login`, `xdg-open`, `$BROWSER`) now shows a banner naming the page and the program, with Open once, Always for this host and Deny. Allowing binds the port the page returns to, then opens the page in an in-app tab on a phone or the default browser on a desktop. Settings, General, Sign-in on hosts gains Open host browser requests on this device (Ask, Always or Never, per host) and shows the shim's state on the open session's host. The default is Ask, and a host without the shim changes nothing.

  </details>

## 1.124.1

### Patch Changes

- fix(ci): route changelog test changes to release checks ([#3381](https://github.com/mihazs/lazysh/pull/3381))
- fix(ci): bind Herdr artifact receipts in the Android job that uses them ([#3333](https://github.com/mihazs/lazysh/pull/3333))

  <details><summary>Details</summary>

  Shared Android instrumentation steps validate without requiring unrelated jobs to build Herdr.

  </details>

## 1.124.0

### Minor Changes

- feat(companion): configure update schedules and timers from Host settings ([#3347](https://github.com/mihazs/lazysh/pull/3347))

  <details><summary>Details</summary>

  Set the channel, check interval and optional host-local install window, and inspect or control the optional OS timer. Existing defaults remain unchanged.

  </details>
- feat(notifications): open the originating agent from a bound push notification ([#3335](https://github.com/mihazs/lazysh/pull/3335))

### Patch Changes

- fix(herdr): refuse remote installation from managed Herdr ([#3358](https://github.com/mihazs/lazysh/pull/3358))

  <details><summary>Details</summary>

  A compatible remote Herdr can still be used; install or upgrade a remote managed binary through lazysh instead.

  </details>
- test(android): record bounded evidence when IME receiver ownership fails ([#3348](https://github.com/mihazs/lazysh/pull/3348))
- fix(ci): run the desktop matrix for a desktop-only manual check ([#3332](https://github.com/mihazs/lazysh/pull/3332))

  <details><summary>Details</summary>

  An explicit desktop area now selects the native desktop matrix without requesting the Android or Linux native jobs.

  </details>
- test(herdr): verify monitored inbox events through the native Linux app ([#3354](https://github.com/mihazs/lazysh/pull/3354))

## 1.123.0

### Minor Changes

- feat(approvals): bind supported pending requests to their tmux server instance ([#3559](https://github.com/mihazs/lazysh/pull/3559))

  <details><summary>Details</summary>

  Older requests and unsupported or inaccessible server instances remain unbound.

  </details>
- feat(agents): show rename-only Git patches as file cards ([#3575](https://github.com/mihazs/lazysh/pull/3575))

  <details><summary>Details</summary>

  Recorded Git rename-only headers now show the old and new paths, including valid quoted UTF-8 paths, without inventing changed lines.

  </details>
- feat(browser): add Data saver and quality status to the host browser ([#3573](https://github.com/mihazs/lazysh/pull/3573))

  <details><summary>Details</summary>

  Data saver is off by default and remembered on this device. A hidden browser released by the host starts again when shown.

  A late response from a stopped browser no longer prevents its replacement from pausing when hidden.

  </details>
- feat(agents): show selected Kimi Code session records ([#3564](https://github.com/mihazs/lazysh/pull/3564))

  <details><summary>Details</summary>

  The Agent view can show user and main-agent text from supported Kimi Code journals as partial, read-only history. Older companions continue to show reported state only.

  </details>
- feat(agents): show text editor create and insert records as file cards ([#3570](https://github.com/mihazs/lazysh/pull/3570))

  <details><summary>Details</summary>

  Completed Anthropic text-editor create and insert calls show their recorded added text in the Agent view. Pending and failed calls retain their existing tool display.

  </details>

### Patch Changes

- fix(agents): keep file cards usable when an edit entry is malformed ([#3567](https://github.com/mihazs/lazysh/pull/3567))
- test(android): preserve the gesture tour state in phone test setup ([#3601](https://github.com/mihazs/lazysh/pull/3601))
- fix(terminal): refresh the usage agent when the active tmux pane changes ([#3602](https://github.com/mihazs/lazysh/pull/3602))
- fix(test): find the Android picker fixture when Recent is stale ([#3563](https://github.com/mihazs/lazysh/pull/3563))
- test(herdr): verify live servers survive managed installation checks ([#3569](https://github.com/mihazs/lazysh/pull/3569))
- fix(agents): disable the Workspace tools Agents action when its connection is unavailable ([#3598](https://github.com/mihazs/lazysh/pull/3598))
- fix(release): let empty test Changesets coexist with a version release ([#3600](https://github.com/mihazs/lazysh/pull/3600))
- fix(release): keep a failing Windows scheduled-task check from stopping releases ([#3636](https://github.com/mihazs/lazysh/pull/3636))

  <details><summary>Details</summary>

  The hosted Windows runner cannot create the auto-update scheduled task yet (#3635), so that one check reports a warning instead of failing the release.

  </details>
- fix(ci): retry Playwright dependencies across verified package mirrors ([#3599](https://github.com/mihazs/lazysh/pull/3599))

  <details><summary>Details</summary>

  Correct the Android test fixture's elapsed-time assertion at its deadline.

  </details>
- fix(workspace): align the selected Workspace tools page after a swipe ([#3597](https://github.com/mihazs/lazysh/pull/3597))

  <details><summary>Details</summary>

  A scroll that stops between pages now brings the selected page fully into view.

  </details>

## 1.122.1

### Patch Changes

- fix(test): preserve non-bracket keys after Escape in the agent fixture ([#3117](https://github.com/mihazs/lazysh/pull/3117))

  <details><summary>Details</summary>

  Interrupting a held synthetic turn ends it and updates its visible status.

  </details>

## 1.122.0

### Minor Changes

- feat(agents): offer Gemini, Qwen, Kimi and Cursor approval flags when starting an agent ([#3314](https://github.com/mihazs/lazysh/pull/3314))

  <details><summary>Details</summary>

  The New agent launcher offers the `--yolo` flag for Gemini CLI, Qwen Code, Kimi Code CLI and Cursor Agent as an explicit choice. It remains off by default and is remembered only when you opt in; the review step shows the flag and its effect. Kimi approval behavior varies by version and some versions approve all actions without asking; Cursor deny rules may vary by version.

  </details>

### Patch Changes

- fix(ci): keep version planning off unrelated native runners ([#3323](https://github.com/mihazs/lazysh/pull/3323))

  <details><summary>Details</summary>

  Version-planning pull requests still run the dedicated release checks. Native changes continue to select their usual checks.

  </details>
- fix(ci): free the checks queue when a pull request run is superseded ([#3313](https://github.com/mihazs/lazysh/pull/3313))
- fix(android): recover from malformed emulator SDK archives in CI ([#3316](https://github.com/mihazs/lazysh/pull/3316))
- ci(release): validate and prepare each version in one runner job ([#3304](https://github.com/mihazs/lazysh/pull/3304))
- fix(companion): retain the failure reason when checking for a release ([#3324](https://github.com/mihazs/lazysh/pull/3324))

## 1.121.0

### Minor Changes

- feat(herdr): select the managed backend in the host editor ([#3398](https://github.com/mihazs/lazysh/pull/3398))

  <details><summary>Details</summary>

  The choice applies to the next SSH or Mosh connection and persists when restoring the workspace. System Herdr remains the default.

  </details>
- feat(desktop): open a local multiplexer picker from a directory launch ([#3409](https://github.com/mihazs/lazysh/pull/3409))

  <details><summary>Details</summary>

  Combine `--dir` with `--mux` to open the chosen local multiplexer picker after starting the directory terminal.

  </details>

### Patch Changes

- test(agents): verify agent launch and terminal handback in the Linux native app ([#3408](https://github.com/mihazs/lazysh/pull/3408))
- fix(rmux): recognize the RMUX 0.11 connection protocol ([#3383](https://github.com/mihazs/lazysh/pull/3383))
- test(android): wait for relay connections to close before checking recovery ([#3412](https://github.com/mihazs/lazysh/pull/3412))
- test(android): verify native rmux window navigation ([#3382](https://github.com/mihazs/lazysh/pull/3382))
- fix(android): stop Appium tests when device or host setup fails ([#3399](https://github.com/mihazs/lazysh/pull/3399))

## 1.120.1

### Patch Changes

- fix(release): pin the F-Droid buildserver image to a digest that still exists ([#3611](https://github.com/mihazs/lazysh/pull/3611))

  <details><summary>Details</summary>

  The release source build failed to start because the previous pinned digest was removed from the registry.

  </details>

## 1.120.0

### Minor Changes

- feat(agents): manage Antigravity observation hooks in Settings ([#3277](https://github.com/mihazs/lazysh/pull/3277))

  <details><summary>Details</summary>

  Inspect an existing Antigravity profile and explicitly install or remove the named lazysh hook block while preserving other hooks.

  </details>
- feat(agents): answer a question Codex asks from its card in the Agent view ([#3164](https://github.com/mihazs/lazysh/pull/3164))

  <details><summary>Details</summary>

  A question with options that Codex records now has option buttons on its conversation card. A tap sends the option's digit to the bound pane, which Codex takes as select and submit; a batch of questions goes one after the other, and the last submits them all. Free text (Codex's notes box) still goes through the terminal.

  </details>
- feat(agents): show the full Agent view title and details in scrolling regions that loop on their own ([#3167](https://github.com/mihazs/lazysh/pull/3167))

  <details><summary>Details</summary>

  A long session title wraps to two lines and the chips under it wrap to one visible line, instead of ending in an ellipsis; each is its own scroll region that does not move the page or the other one. A region that overflows pages by itself (5 s rest, one page every 5 s, 5 s at the end, then again), stops on touch, wheel, key, focus or mouse hover and resumes after 10 s idle, and never moves under reduced motion. New default: auto-scroll is on; **Preferences > Appearance and fonts > Auto-scroll long titles in the Agent view** turns it off on this device.

  </details>

### Patch Changes

- test(android): report Mosh attachment readiness failures ([#3444](https://github.com/mihazs/lazysh/pull/3444))
- docs(zellij): record hosted Android and Linux navigation and restore verification ([#3521](https://github.com/mihazs/lazysh/pull/3521))
- fix(ci): recover pinned Gotify and ntfy fixture downloads after GitHub HTTP 403 ([#3442](https://github.com/mihazs/lazysh/pull/3442))
- test(browser): wait for the host browser fixture to shut down cleanly ([#3247](https://github.com/mihazs/lazysh/pull/3247))
- fix(workspace): keep Workspace tools reachable on narrow phones ([#3224](https://github.com/mihazs/lazysh/pull/3224))

  <details><summary>Details</summary>

  Crowded terminal headers give controls a second row so Workspace tools and its surrounding buttons stay in view.

  </details>
- fix(release): reuse Gradle dependencies for F-Droid source verification ([#3303](https://github.com/mihazs/lazysh/pull/3303))
- fix(test): restore native client test compilation for aged agent events ([#3524](https://github.com/mihazs/lazysh/pull/3524))
- test(android): preserve owned supervisor identity during cleanup ([#3200](https://github.com/mihazs/lazysh/pull/3200))
- docs(test): record Android tmux clipboard acceptance

## 1.119.0

### Minor Changes

- feat(agents): show the reported model and effort above the composer ([#3203](https://github.com/mihazs/lazysh/pull/3203))

  <details><summary>Details</summary>

  The chip shares the background-work row. In a bound Claude Code tmux session it opens the agent's model menu through the existing guarded input path. Other conversations show why switching is unavailable.

  </details>
- feat(herdr): choose a named pane for stock Herdr Chat input ([#3419](https://github.com/mihazs/lazysh/pull/3419))

  <details><summary>Details</summary>

  Choose and confirm a named pane for Chat input on an unchanged stock Herdr. When guarded input is unavailable, Chat offers a pane list from the attached server's tree, a confirmation that names the pane's current occupant (terminal ID, agent, working directory, label) and says stock Herdr cannot promise the original process, then Send (text plus Enter) and Escape through the pinned `herdr_pane_input` command. A changed occupant, a retired server, a lost acknowledgement or an unsupported host retires the confirmation with a plain message and keeps the draft; Stage stays the default and nothing is focused, resized or attached. Strings in English, Brazilian Portuguese and Spanish. No defaults change.

  </details>
- feat(agents): remember YOLO per agent in the launchers when you opt in ([#3084](https://github.com/mihazs/lazysh/pull/3084))

  <details><summary>Details</summary>

  Ticking YOLO now offers "Remember for this agent" (off by default). When ticked, the next Start in a folder or New agent dialog for that agent starts with YOLO ticked and still shows the flag in the review step; other agents are unaffected, and unticking the option or YOLO clears it. Nothing is stored unless you opt in, so YOLO still starts off by default.

  </details>
- feat(companion): send the app version to Windows hosts ([#3331](https://github.com/mihazs/lazysh/pull/3331))

  <details><summary>Details</summary>

  Windows companion commands now carry the app version. With the default `install` policy, a supported older Windows companion can update itself to the app's version; choose `off` or `notify` to prevent automatic installation.

  </details>

### Patch Changes

- docs(agents): record verified Agent view switching ([#3364](https://github.com/mihazs/lazysh/pull/3364))
- test(android): record Preferences navigation state after an owned SSH failure ([#3350](https://github.com/mihazs/lazysh/pull/3350))
- test(android): report which D-pad hold phase exhausts the gesture budget ([#3349](https://github.com/mihazs/lazysh/pull/3349))
- docs(android): record verified connection recovery ([#3469](https://github.com/mihazs/lazysh/pull/3469))
- docs(voice): record verified Android local voice inference ([#3392](https://github.com/mihazs/lazysh/pull/3392))
- fix(release): restore AppImage permissions before repacking ([#3300](https://github.com/mihazs/lazysh/pull/3300))

  <details><summary>Details</summary>

  Reuse the original AppImage runtime during repacking and report a bounded failure classification if the packer fails.

  </details>
- docs(chat): record Linux Follow and Refresh evidence ([#3467](https://github.com/mihazs/lazysh/pull/3467))
- docs(test): record native Chat IME acceptance ([#3463](https://github.com/mihazs/lazysh/pull/3463))
- docs(test): record main-run gesture acceptance ([#3464](https://github.com/mihazs/lazysh/pull/3464))
- fix(terminal): verify Herdr pane identity before guarded history scrolling ([#3280](https://github.com/mihazs/lazysh/pull/3280))
- test(ios): report terminal handback transport and core state on timeout ([#3327](https://github.com/mihazs/lazysh/pull/3327))

  <details><summary>Details</summary>

  The installed simulator test records bounded diagnostic states without logging terminal contents or session identifiers.

  </details>
- fix(herdr): resolve the executable published by the managed installer ([#3211](https://github.com/mihazs/lazysh/pull/3211))

  <details><summary>Details</summary>

  Run Install again on hosts with a previous managed installation to publish verified bytes under the new filename.

  </details>
- test(android): tolerate lifecycle transitions in Mosh notification acceptance ([#3339](https://github.com/mihazs/lazysh/pull/3339))
- docs(test): record multiplexer lifecycle acceptance ([#3466](https://github.com/mihazs/lazysh/pull/3466))
- docs(desktop): record verified Linux multiplexer launch behavior ([#3360](https://github.com/mihazs/lazysh/pull/3360))
- test(native-gui): diagnose driver session relaunch timeouts ([#3341](https://github.com/mihazs/lazysh/pull/3341))
- docs(desktop): record verified palette and file viewer behavior ([#3362](https://github.com/mihazs/lazysh/pull/3362))
- test(release): identify slow Moon graph checks ([#3437](https://github.com/mihazs/lazysh/pull/3437))
- fix(agents): keep reported activity taps on the selected row on phones ([#3124](https://github.com/mihazs/lazysh/pull/3124))
- test(rmux): check that a copy in a real rmux reaches the device clipboard through OSC 52 consent ([#3160](https://github.com/mihazs/lazysh/pull/3160))

  <details><summary>Details</summary>

  The two OSC 52 browser cases that ran against tmux now also run against the pinned rmux 0.10.0, and the multiplexer docs name the clipboard options rmux needs. No behavior changes.

  </details>
- fix(release): skip version proposals from superseded main commits ([#3276](https://github.com/mihazs/lazysh/pull/3276))
- docs(test): record Android SSH parity acceptance ([#3465](https://github.com/mihazs/lazysh/pull/3465))
- test(agent): isolate terminal identity tests from inherited Herdr state ([#3239](https://github.com/mihazs/lazysh/pull/3239))
- docs(ssh): record verified Windows installed GUI authentication ([#3393](https://github.com/mihazs/lazysh/pull/3393))
- fix(terminal): keep the xterm.js switch responsive when accessibility status is unavailable ([#3286](https://github.com/mihazs/lazysh/pull/3286))
- fix(zellij): distinguish no reported client from multiple clients in Jump To ([#3214](https://github.com/mihazs/lazysh/pull/3214))

## 1.118.0

### Minor Changes

- feat(settings): Notifications, Notification inbox and Encrypted sync open inside Preferences ([#3090](https://github.com/mihazs/lazysh/pull/3090))

  <details><summary>Details</summary>

  These three Settings rows now show their controls as a page in Preferences instead of closing it for a separate dialog. Their values and behavior are unchanged, and the side menu and command palette still open them as dialogs. Dictate still opens the session's Dictate view.

  </details>

## 1.117.1

### Patch Changes

- fix(ci): retry transient dependency downloads when building the F-Droid emulator APK ([#3173](https://github.com/mihazs/lazysh/pull/3173))

## 1.117.0

### Minor Changes

- feat(agents): stage an Antigravity CLI command in a chosen host folder ([#3208](https://github.com/mihazs/lazysh/pull/3208))

  <details><summary>Details</summary>

  The Start in a folder fallback offers Antigravity and stages the reviewed agy command with its arguments in the terminal.

  </details>

## 1.116.1

### Patch Changes

- test(agents): read the host label of the local Agents board from the DOM in native Linux CI ([#3112](https://github.com/mihazs/lazysh/pull/3112))

## 1.116.0

### Minor Changes

- feat(agents): mark opened inbox notifications read and list only unread ones by default ([#3068](https://github.com/mihazs/lazysh/pull/3068))

  <details><summary>Details</summary>

  The notification inbox now hides events you have opened. **Show read** lists them again, marked Read, and a newer event from the same agent session is unread again. Read state is stored with the row on this device. Rows stored by an earlier version show as unread. Opening a row from a system notification also marks it read.

  </details>
- feat(agents): show a unified diff from a patch tool as one card per file in the Agent view ([#3072](https://github.com/mihazs/lazysh/pull/3072))

  <details><summary>Details</summary>

  A patch tool call whose input is a unified diff (`--- a/x`, `+++ b/x`, `@@` hunks, in `patch`, `patchText`, `diff` or `unified_diff`) now draws a diff card per file, labelled created, edited, deleted or renamed, with added and removed line counts. Before, only the Claude Code edit tools and `*** Begin Patch` patches did. No default changes.

  </details>
- feat(agents): name a Claude Code or Codex session in the Agent view by the title the vendor already gave it ([#3065](https://github.com/mihazs/lazysh/pull/3065))

  <details><summary>Details</summary>

  When a Claude Code session has a rename (`custom-title`) or a generated title (`ai-title`), or a Codex session has a thread name, the Agent view shows that instead of the first prompt. The companion reads it only from a hook installed with `--reported-history` and only while transcript discovery is on; with discovery off the first-prompt name stays. The name is cut to one line of at most 80 characters like every name. No default changes.

  </details>
- feat(connections): choose a multiplexer session right after connecting ([#2875](https://github.com/mihazs/lazysh/pull/2875))

  <details><summary>Details</summary>

  Tick **Choose a multiplexer session after connecting** in the connection dialog to open **Sessions** on the new connection instead of its terminal, with tmux, Herdr and Zellij detected and their sessions listed (#478). The plain terminal of that connection stays open in its own tab, nothing is attached or created until you choose, and the saved host and its transport are unchanged. The option is off each time the dialog opens, is not saved, and is not offered for hosts with a saved default multiplexer, command-line launches, sign-in recoveries or reconnects. No defaults change.

  </details>
- feat(agents): resume an earlier Agent view session in a new pane under tmux, Zellij and Herdr ([#3061](https://github.com/mihazs/lazysh/pull/3061))

  <details><summary>Details</summary>

  **Resume in a new pane** reviews, then starts the agent's own resume command (`claude --resume <id>` or `codex resume <id>`) in a new window, pane or workspace of the session's folder, and the Agent view follows it. Without a launcher, **Resume in the terminal** still stages the command. Nothing runs before the reviewed commands are confirmed.

  </details>

### Patch Changes

- test(herdr): verify Spaces layouts, pane focus and agent-to-pane navigation on a real Herdr server ([#2891](https://github.com/mihazs/lazysh/pull/2891))

  <details><summary>Details</summary>

  Native acceptance now covers the Herdr Spaces layouts, pane focus and agent-to-pane navigation against a real stock Herdr server in the native acceptance: the Android shared-navigation case picks accordion, grid and list through the real selector and checks the stored preference, that a display whose sidebar mounts fresh shows it, and the exact target, and a new Linux GUI case does the same in the actual window, focuses a pane and an agent pane through each layout, and opens an Agents row on its exact pane with the workspace, tab and folder the server reports. Test coverage only; no product change.

  </details>
- fix(terminal): scroll native terminal history with the desktop mouse wheel ([#3044](https://github.com/mihazs/lazysh/pull/3044))
- fix(test): run only the native session case in the Android terminal session and Mosh resize jobs ([#3046](https://github.com/mihazs/lazysh/pull/3046))

  <details><summary>Details</summary>

  The runner now selects `NativeTerminalSessionTest#aNativeSessionDrawsTheShellTakesTypingAndIsDrawnAgainAfterStopAndStart`, so the class's skipped SwiftKey case no longer fails the report check. Test infrastructure only: the application is unchanged.

  </details>
- fix(android): keep push registration working after the activity is recreated ([#3077](https://github.com/mihazs/lazysh/pull/3077))

  <details><summary>Details</summary>

  After Android recreated the app's activity (a rotation, a theme or locale change, or a restored process) the push registration plugin kept the first, destroyed activity: Register finished as cancelled and the notification consent and private enrollment dialogs could not appear until the app was restarted. The plugins now use the activity in front.

  </details>
- test(client): cover a local agent's hook event and approval in the Linux native GUI ([#2846](https://github.com/mihazs/lazysh/pull/2846))

  <details><summary>Details</summary>

  The native GUI suite now starts the app with a managed companion and no SSH server, lists a local hook event under This device and answers its approval, which completes the local companion work.

  </details>
- test(fonts): run the CJK font download success case in CI against the pinned asset ([#3047](https://github.com/mihazs/lazysh/pull/3047))

  <details><summary>Details</summary>

  The client CI job now restores the pinned CJK font into a cache and the success case of the font download runs there instead of only on request. No user-visible behaviour changes.

  </details>
- docs(zellij): bring the multiplexer capability table up to date with confirmed input, pane links and Android coverage ([#3062](https://github.com/mihazs/lazysh/pull/3062))
- test(terminal): paint-check the cursor shape and blink chosen in Preferences ([#3045](https://github.com/mihazs/lazysh/pull/3045))

  <details><summary>Details</summary>

  The browser suite now reads each saved cursor shape and blink setting from a real screenshot of the terminal's cursor cell. No user-visible behaviour changes.

  </details>
- feat(agents): say when a running workflow has no details yet instead of showing an empty row ([#3071](https://github.com/mihazs/lazysh/pull/3071))

  <details><summary>Details</summary>

  A workflow whose launch is known but whose run files are not yet readable shows "Started; details are not available yet" in the background-work panel, and a workflow launched from a script file is titled by that file's name. Several workflows still each get their own row. No default changes.

  </details>
- test(chat): run the recorded-image OpenSSH case in native Linux CI ([#3055](https://github.com/mihazs/lazysh/pull/3055))

## 1.115.0

### Minor Changes

- feat(client): show Sessions, Jump To and the multiplexer tab strip in local desktop sessions ([#2864](https://github.com/mihazs/lazysh/pull/2864))

  <details><summary>Details</summary>

  When this device's `PATH` has tmux, Zellij or Herdr, `local_capability` reports `tmux`, `herdr` and `zellij` for the default target (never tmux on native Windows), and a local session lists, creates and attaches multiplexer sessions through Sessions, opens Jump To and shows the tab strip and gestures of an attached tmux or Zellij terminal. Attaching opens a new local terminal and the saved workspace keeps it, so Restore previous workspace attaches it again. A local Herdr terminal stays a plain terminal until the Herdr sidebar runs on this device, and a target with no multiplexer keeps Sessions hidden and says why. SSH sessions behave as before.

  </details>

### Patch Changes

- feat(rmux): accept an rmux entry in the agent launch primitive ([#2870](https://github.com/mihazs/lazysh/pull/2870))

  <details><summary>Details</summary>

  A confirmed plan checks the agent, optionally creates a Git worktree and starts the agent's literal argv in a new rmux window of the attached session, returning the new pane's ID (#1679). Backend only: the Agent view's New agent flow does not offer rmux yet, and no defaults change.

  </details>

## 1.114.0

### Minor Changes

- feat(agents): show the session name in the Agent view header and its agent switcher ([#3037](https://github.com/mihazs/lazysh/pull/3037))

  <details><summary>Details</summary>

  Under Herdr the header and every row of the agent switcher now carry the session's name (your rename first, then the title the companion reports) above the state and folder, so a dozen sessions of one vendor and folder can be told apart. A session with no name, or on an older companion that reports no titles, keeps today's text. The tmux and Zellij session list shows the name too.

  </details>

### Patch Changes

- fix(agents): stop naming sessions after harness markup and space the activity list ([#3034](https://github.com/mihazs/lazysh/pull/3034))

  <details><summary>Details</summary>

  A session whose first event was a background task notice or a message from another session was named after its raw tags, such as `<task-notification> <task-id>…`. Those messages no longer name a session, a later real prompt does, and older names that are markup are hidden. The cards of one project in the Activity list also have a gap between them now.

  </details>

## 1.113.0

### Minor Changes

- feat(rmux): offer to recreate a vanished rmux session when you restore the workspace ([#2851](https://github.com/mihazs/lazysh/pull/2851))

  <details><summary>Details</summary>

  When an rmux session is gone, **Restore previous workspace** now offers: **Recreate session** starts it again under the same name on the same rmux server, **Forget saved session** drops it, and a live session still reattaches without a prompt. Checking a saved rmux session never starts an rmux daemon, and a Mosh entry for a missing one is refused before any Mosh server starts.

  </details>
- feat(agents): answer permission requests from the Agent view dock in Zellij and Herdr panes ([#2856](https://github.com/mihazs/lazysh/pull/2856))

  <details><summary>Details</summary>

  The dock shows the requests of the exact Zellij pane the one agent report names, and under Herdr only those of the focused pane (a request that names no pane still matches by session id). Nothing is sent when the pane is no longer named exactly.

  </details>

### Patch Changes

- test(android): close a tmux pane and a session through the real Android UI ([#2850](https://github.com/mihazs/lazysh/pull/2850))

  <details><summary>Details</summary>

  The Android tmux acceptance case now also closes the split pane and creates and closes a second session from the Workspaces panel, each behind its confirmation, and the host checks that its own tmux tree showed that session, then none beyond the original, and the pane gone with both original panes still running. Test-only; no behaviour changes.

  </details>

## 1.112.0

### Minor Changes

- feat(settings): add "Check this device again" beside the reason Native is off ([#2825](https://github.com/mihazs/lazysh/pull/2825))

  <details><summary>Details</summary>

  When Settings, Terminal engine says Native is turned off, a "Check this device again" button (English, Brazilian Portuguese and Spanish) now asks the device again whether it can draw a native terminal, instead of keeping the first answer until the app restarts (#1336, part of #1302). A driver that was updated or a display that changed is picked up without a restart, and Native becomes selectable if the device now passes. The probe is still bounded to 2 s. No release build passes the probe yet, so nothing changes for users who do not press it; no default changes.

  </details>
- feat(rmux): read the pane history of an attached rmux 0.10.0 session ([#2838](https://github.com/mihazs/lazysh/pull/2838))

## 1.111.2

### Patch Changes

- test(e2e): add Appium specs for the soft keyboard against the terminal rows, toolbar and PTY size ([#2852](https://github.com/mihazs/lazysh/pull/2852))

  <details><summary>Details</summary>

  The last row, the grid and the toolbar stay above the real keyboard (#1198), and the grid fills the free area with the host told the same rows (#1207). Test infrastructure only; the Mosh newest-output and Herdr navigation checks are tracked in #1493.

  </details>
- test(agents): press the real Android Back button from the phone report detail ([#2877](https://github.com/mihazs/lazysh/pull/2877))

  <details><summary>Details</summary>

  In the companion board acceptance, a real `UiDevice.pressBack()` from the report detail of a filtered list must return to that list with its search value and the focused row, still on Agents, with `document.hasFocus()` true (#954). Test-only: no behavior change, and the case has not run on an emulator yet.

  </details>
- test(android): follow a reporting agent pane through the Agent view on the emulator ([#2889](https://github.com/mihazs/lazysh/pull/2889))

  <details><summary>Details</summary>

  `ownedTmuxAgentViewThroughRealUi` (`native-android-tmux`) runs the hook-reporting stand-in agent in a real tmux pane and drives only the packaged UI: a mid-turn Terminal, Agent, Terminal round trip, a prompt sent from the Agent view composer, a prompt typed through the Android terminal input and Android Back. A prompt submitted to the stand-in now also ends a held turn. Test and fixture only: the application is unchanged.

  </details>

## 1.111.1

### Patch Changes

- fix(release): authenticate the post-publication Herdr check so a correct release no longer ends red ([#3019](https://github.com/mihazs/lazysh/pull/3019))

  <details><summary>Details</summary>

  The check that downloads the published Herdr assets ran anonymously and hit the GitHub API rate limit, which outlasted its retries. It now receives the workflow token, which it sends to api.github.com only.

  </details>

## 1.111.0

### Minor Changes

- feat(auth): ask before a host sign-in tunnels to this device, with a per-host Ask, Always or Never choice ([#2874](https://github.com/mihazs/lazysh/pull/2874))

  <details><summary>Details</summary>

  A banner above the terminal says "Sign-in on <host> needs localhost:PORT" when a login command on an SSH, Mosh or Eternal Terminal host (`aws sso login`, `codex login`, `gcloud auth login`) prints a redirect to the host's `localhost`, and offers Allow once, Always for this host and Deny. Allowing starts the tunnel; tapping the sign-in link in the terminal then opens it on this device (an in-app tab on a phone). Settings, General, Sign-in on hosts, chooses Ask (the default), Always or Never per host, and lists the last 50 sign-ins from memory only. Nothing is tunnelled until you answer or a host is set to Always, and a terminal link whose redirect is the host's `localhost` no longer opens until its tunnel runs.

  </details>
- feat(auth): close the iOS sign-in tab when the sign-in tunnel ends ([#2878](https://github.com/mihazs/lazysh/pull/2878))

  <details><summary>Details</summary>

  On iPhone, the sign-in page lazysh opens now closes by itself when the tunnel ends (callback delivered, timeout or cancel) instead of staying over the app until you tap Done.

  </details>
- feat(agents): read the Agent view history by scrolling, up and down, instead of Load earlier and Load later buttons ([#2837](https://github.com/mihazs/lazysh/pull/2837))

  <details><summary>Details</summary>

  Changed default: the next page is read when an end comes within about a screen and a half, one at a time, with a spinner at that end, Start of the session and End of the session so far markers and a Retry row for a failed page; the line being read stays put. Jump to start now sits next to Jump to latest. The two load buttons stay for screen readers, the keyboard and web views without IntersectionObserver.

  </details>
- feat(herdr): add the app-side bridge for pinned stock Herdr pane input ([#2834](https://github.com/mihazs/lazysh/pull/2834))

  <details><summary>Details</summary>

  Add the app side of explicit pane input to an unchanged stock Herdr: a `herdr_pane_input` command that keeps the companion's pinned `herdr-pane-input` actor on one retained SSH channel and takes prepare, confirm, input and release under the access lease, with monotonic operations that are never resent. No screen uses it yet, so behaviour is unchanged.

  </details>
- feat(navigation): rebind or turn off the Agents and Workspaces desktop chords ([#2894](https://github.com/mihazs/lazysh/pull/2894))

  <details><summary>Details</summary>

  In Preferences, each chord can use another letter or be turned off. Defaults stay Ctrl/Cmd+Shift+A and W; F, P and Y are refused, the command palette hints follow the saved key, and older clients that import the synced setting keep the defaults.

  </details>
- feat(browser): add a view-only Host browser tool that shows the host's Chrome beside Preview ([#2826](https://github.com/mihazs/lazysh/pull/2826))

  <details><summary>Details</summary>

  The tool is offered only for a host whose Host browser switch is on and that this device confirmed, and it is off until then. It draws the host's page on a canvas, shows the page's title and address as plain text, names whether it is starting, live, paused, closed or failed with the reason the host or the app gives (English, Portuguese and Spanish), and pauses within a second when the tool is not shown, the app is in the background or the screen is off. It opens a blank page and takes no input yet; the address bar and touch and keyboard control are separate slices.

  </details>
- feat(herdr): report a Herdr with a changed API schema as limited instead of fully supported ([#2896](https://github.com/mihazs/lazysh/pull/2896))

  <details><summary>Details</summary>

  Discovery reads `schema_version` from `herdr api schema` (print-only, never starts a server) next to the version. A host whose Herdr reports a schema other than 1 is limited to navigation, and the Sessions panel names the schema.

  </details>
- feat(notifications): receive remote needs-attention events from your own ntfy server on the desktop app ([#2895](https://github.com/mihazs/lazysh/pull/2895))

  <details><summary>Details</summary>

  Choose the server kind (Gotify or ntfy) in Preferences, then enter its address, the topic and an optional read-only access token. Off by default, with the same opt-in, 15 s polling and generic notification as the Gotify receiver. No default changes.

  </details>
- feat(agents): install and remove the Grok Build hooks from the Agents hook setup ([#2828](https://github.com/mihazs/lazysh/pull/2828))

  <details><summary>Details</summary>

  The companion owns the profile's `hooks/lazysh.json` with the opted-in reported-history commands bound to the inspected executable, behind a reviewed plan, an ownership receipt and conflict handling. Explicit discovery schema 5 names Grok Build (`GROK_HOME` is taken literally, otherwise `~/.grok`); schemas 1 to 4 never do, so released clients keep working. The Grok Build trust and `allow_managed_hooks_only` caveats are shown in English, Portuguese (Brazil) and Spanish.

  </details>
- feat(agents): resolve the Agent view transcript on the companion behind an opaque reference ([#2900](https://github.com/mihazs/lazysh/pull/2900))

  <details><summary>Details</summary>

  Resolve the Agent view's Claude Code, Codex, Gemini CLI and Grok Build conversation on the host companion behind an opaque reference: the companion's reported-history lookup (`reported-history --reference`) answers with a reference it issued instead of the transcript path, and `transcript --reference` and `transcript-watch --reference` read the conversation it names, refusing without reading any file a reference it never issued, an altered, stale or foreign one. The app no longer receives or sends the host transcript path for a bound Agent view conversation; **Choose transcript** keeps its explicit path. Needs the updated host companion: with an older one the Agent view shows the detected agent with its conversation unavailable and asks to update the companion.

  </details>
- feat(agents): add custom arguments and a YOLO toggle to New agent ([#3004](https://github.com/mihazs/lazysh/pull/3004))

  <details><summary>Details</summary>

  New agent now takes optional arguments for the agent, each passed to it as one separate argument (never through a shell), and a YOLO toggle that adds the agent's own flag to skip its approval prompts: `--dangerously-skip-permissions` for Claude Code, `--dangerously-bypass-approvals-and-sandbox` for Codex (which also turns its sandbox off) and `--auto` for OpenCode 2.x. YOLO is off every time and is never remembered; the review step shows the exact commands and says what the flag does. Without arguments and with YOLO off nothing changes, and the launch request of an older client plans the same commands.

  </details>

### Patch Changes

- docs(install): compare the Windows installer SHA-256 with its release checksum in PowerShell ([#2869](https://github.com/mihazs/lazysh/pull/2869))

  <details><summary>Details</summary>

  The Windows section of the install guide gains a PowerShell example that looks up the installer in the same release's `SHA256SUMS`, prints `MATCH` or `MISMATCH`, and says what a mismatch means. Documentation only: no behavior change.

  </details>
- fix(release): keep a published release from ending red when its assets answer 403 for a moment ([#2996](https://github.com/mihazs/lazysh/pull/2996))

  <details><summary>Details</summary>

  The check that downloads the published Herdr assets ran one second after publication and failed the whole publish job on a transient 403. It now retries transient answers with a bounded backoff and sends the workflow token to the GitHub API.

  </details>
- test(agents): verify the All hosts Agents board of two owned SSH hosts in the Linux GUI ([#2804](https://github.com/mihazs/lazysh/pull/2804))

  <details><summary>Details</summary>

  The Linux GUI suite now connects two owned SSH hosts with real companion hook events and checks the All hosts scope: reports by state, then host, then project, one host's error row beside the other host's rows, and a row opening its host's connection. Test and documentation only; no user-visible behaviour changes.

  </details>
- test(desktop): verify the saved tmux and Herdr prefix and numbered controls in the Linux GUI ([#2887](https://github.com/mihazs/lazysh/pull/2887))

  <details><summary>Details</summary>

  Two Linux native GUI cases save a custom prefix, relaunch the app, press a numbered window or tab control and assert the real server's window index or focused tab. The tmux case then closes the tab and asserts the session and its panes survive. Test infrastructure only; no product change.

  </details>
- test(rmux): cover rmux in Sessions with Playwright on phone and desktop ([#2840](https://github.com/mihazs/lazysh/pull/2840))

  <details><summary>Details</summary>

  Sessions labels rmux and its sessions, browses and attaches them with the rmux kind, and renders the Limited and both Unsupported notices. Test-only: no behavior change.

  </details>
- test(auth): complete a fake host sign-in through the tunnel over owned SSH and document the manual gates ([#2880](https://github.com/mihazs/lazysh/pull/2880))

  <details><summary>Details</summary>

  Test and documentation only: nothing changes in the app. A fake identity provider and fake login commands run on an owned SSH host through the real terminal output path and tunnel engine; the new validation page lists what is proved and which checks with real tools and phones stay manual.

  </details>
- feat(settings): move agent activity setup into Preferences ([#2674](https://github.com/mihazs/lazysh/pull/2674))
- test(agents): run the Agent view switch against a stand-in OpenCode agent in a real tmux pane ([#2888](https://github.com/mihazs/lazysh/pull/2888))

  <details><summary>Details</summary>

  Run the Agent view's mid-turn Terminal, Agent, Terminal round trip, a prompt sent from the Agent view and a prompt typed in the terminal through the real native GUI against a stand-in OpenCode agent in a real tmux pane. The stand-in writes OpenCode 2.2's database and reports `session.status` through the real companion, and its sent prompt must arrive as one bracketed paste and Enter. The tmux cases now start with scrollback in the pane, so the round trip proves it is kept. Test and fixture only: the application is unchanged.

  </details>
- test(voice): run the local Parakeet engine on Android in the instrumentation job ([#2868](https://github.com/mihazs/lazysh/pull/2868))

  <details><summary>Details</summary>

  The emulator job installs the pinned model through the app's own download, transcribes the public LibriSpeech sample at a word error rate of at most 0.10 and removes the model again, next to the local Whisper case.

  </details>
- feat(multiplexers): check a local multiplexer attach before its terminal starts ([#2897](https://github.com/mihazs/lazysh/pull/2897))

  <details><summary>Details</summary>

  A local attach now needs its tool to answer its version command and the named tmux, Zellij or Herdr session to exist unless it is created. A missing tool or session is refused with the same message as over SSH, and a Herdr in the owner-checked `~/.local/bin` starts when it is not on the `PATH`. The interface does not offer a local attach yet.

  </details>
- test(approvals): run Claude hooks in real Zellij and Herdr panes over owned OpenSSH ([#2862](https://github.com/mihazs/lazysh/pull/2862))

  <details><summary>Details</summary>

  The owned OpenSSH approvals suite now also runs Claude permission hooks inside a real Zellij pane and a real Herdr pane, and checks that the client lists each request with exactly that pane, allows and denies from it, refuses every other pane, and drops a request whose hook ended at the host. No default or behaviour changes.

  </details>
- feat(herdr): run the native Herdr commands against a local desktop session ([#2899](https://github.com/mihazs/lazysh/pull/2899))

  <details><summary>Details</summary>

  The Herdr workspace tree, actions, workspace creation with an optional agent, agent kinds, Git repository read and agent conversation read now run against a local desktop session as argument lists, with the same `PATH` lookup and owner-checked `~/.local/bin` fallback as discovery. Exact pane focus and the conversation read use the local companion and report that it must be installed or updated when it is missing. The interface still hides the Herdr views for local sessions, and SSH sessions behave as before apart from unquoted safe words in the commands sent.

  </details>
- test(client): cover account usage freshness, manual refresh and unknown data at runtime ([#2876](https://github.com/mihazs/lazysh/pull/2876))

  <details><summary>Details</summary>

  A browser runtime case serves an owned account-usage report fixture and checks the rendered timestamp and stale label, a manual refresh, and that missing data stays unknown. No product behaviour changes.

  </details>
- test(android): observe the system clipboard after tmux passes a DCS-wrapped OSC 52 through ([#2863](https://github.com/mihazs/lazysh/pull/2863))

  <details><summary>Details</summary>

  After the reattach, the owned tmux case prints a DCS-wrapped OSC 52 into the attached display, requires the consent region, taps Allow this copy and reads `ClipboardManager`; the consent, Allow and clipboard wait is shared with the SSH clipboard case. Test coverage only; no app behaviour changes (#1546).

  </details>
- docs(community): list each optional service's prerequisite in one table ([#2872](https://github.com/mihazs/lazysh/pull/2872))

  <details><summary>Details</summary>

  Add an optional-services table to the community guides index that links sharing, voice, sync and notifications to their setup guides and the prerequisite each documents, and states that direct SSH needs none of them. Documentation only: no behavior change.

  </details>
- fix(agents): remove the Running agent processes list from the Agents page ([#2950](https://github.com/mihazs/lazysh/pull/2950))

  <details><summary>Details</summary>

  The Live agents tab no longer starts with a list of bare process ids such as "Claude Code Process 1,269,057". It now opens straight on the sessions.

  </details>
- test(desktop): run the local companion cases against the packaged macOS app and the installed Windows app ([#2902](https://github.com/mihazs/lazysh/pull/2902))

  <details><summary>Details</summary>

  Not a debug build beside the test executable (#1853, part of #1666). `native-desktop` now builds the companion in release mode, stages it as the app's bundled sidecar and packages the macOS app and the Windows installer the way a release does. The macOS case runs `lazysh-agent` from the built app's `Contents/MacOS`; the Windows cases install the NSIS package, repair it, run the board, transcripts and settings case and the template-only hook setup case against the install directory (`LAZYSH_TEST_BUNDLE_DIR`), check the local arm resolves to that file and uninstall; the same cases must fail against a folder without the companion. The Windows step is non-blocking until its first hosted pass. Test and CI infrastructure only; the app and its defaults are unchanged.

  </details>
- test(chat): verify Chat follow polling in the native Linux GUI suite ([#2892](https://github.com/mihazs/lazysh/pull/2892))
- test(native-gui): run the Zellij restore and reconnect cases in the Linux GUI ([#2849](https://github.com/mihazs/lazysh/pull/2849))

  <details><summary>Details</summary>

  Run the Linux native GUI restore and reconnect cases for Zellij as well as tmux (#1694, part of #1145): the bundled app attaches a real Zellij 0.45.1 session over owned OpenSSH, writes output, is killed (restore) or loses its SSH route (reconnect), and must show the same Zellij server, shell PID and pre-kill output, with no Zellij client attached before the **Restore previous workspace** click. A second case kills the Zellij session while the app is closed and expects the multiplexer-unavailable message, no terminal and no new session. Test infrastructure only; no product change.

  </details>
- fix(test): compile the Herdr test fixture on Windows so native-windows-linux-host can run ([#2882](https://github.com/mihazs/lazysh/pull/2882))
- test(companion): run the app against an owned Windows OpenSSH server under cmd.exe and PowerShell ([#2885](https://github.com/mihazs/lazysh/pull/2885))

  <details><summary>Details</summary>

  Run the app's own SSH client against a real Windows OpenSSH server in the hosted Windows job, once with `cmd.exe` and once with Windows PowerShell as the server's default shell. The server is the `sshd.exe` the image carries, started on a fresh loopback port with throwaway keys; each case asserts the shell it really ran under, identifies the host through the Windows probe, runs `lazysh-agent --version` and a command with a quoted argument through the adapter, and puts back the registry value it changed on every exit path. Test infrastructure only; the application, its defaults and the release artifacts are unchanged.

  </details>
- feat(navigation): show Workspace tools as a grid of icon buttons ([#2839](https://github.com/mihazs/lazysh/pull/2839))

  <details><summary>Details</summary>

  The Workspace tools of the phone navigation page are icon-above-label tiles (four columns, three below 400 px, each at least 48 px) instead of full-width rows; every tool opens what it did before.

  </details>
- fix(release): bring the new auth-tab package up to the product version so releases can resume ([#3015](https://github.com/mihazs/lazysh/pull/3015))

  <details><summary>Details</summary>

  The sign-in tab package merged at the previous version, which made release consistency fail on main and stopped the version pull request from updating.

  </details>

## 1.110.0

### Minor Changes

- feat(agents): add custom arguments and a YOLO toggle when starting an agent in a folder ([#2955](https://github.com/mihazs/lazysh/pull/2955))

  <details><summary>Details</summary>

  Start in a folder now takes optional arguments for Claude Code or Codex, each passed to the agent as plain text (quotes group words, nothing is expanded or run), and a YOLO toggle that adds the agent's own flag to skip its approval prompts: `--dangerously-skip-permissions` for Claude Code and `--dangerously-bypass-approvals-and-sandbox` for Codex, which also turns its sandbox off. YOLO is off every time and is never remembered, the review step shows the exact command and says what the flag does. With no arguments and YOLO off the command is unchanged.

  </details>
- feat(auth): open a sign-in page only for the live tunnel of its own session ([#2858](https://github.com/mihazs/lazysh/pull/2858))

  <details><summary>Details</summary>

  `open_auth_url` now takes the `sessionId` and the `tunnelId` that `start_auth_tunnel` returned, and refuses a `localhost` redirect unless that flow is live on exactly that port, so another program that took the port first no longer passes. A local session keeps the listener check. No visible change yet: nothing in the app calls the command (#1520).

  </details>
- feat(agents): show each session's name first in the Agent view and let you rename it ([#2965](https://github.com/mihazs/lazysh/pull/2965))

  <details><summary>Details</summary>

  A session the companion has named, from its first prompt, now shows that name first on the Agents board, the all-hosts board, the selected report and the Agent view header, with its summary, folder and agent as secondary detail. Search matches the name. **Rename** in the selected report gives a session your own name, kept on this device under the saved host: it wins over any reported title, survives restarts and new reports, and saving it empty brings the reported title back. A host companion that reports no title, or an unusable one, shows the row as before. The name is one line of at most 80 characters with control characters removed.

  Changed default: a named session's row leads with its name instead of its latest summary, and a screen reader announces the name and the agent.

  </details>
- feat(agents): say what still runs in the background and never show idle or done while it does ([#2970](https://github.com/mihazs/lazysh/pull/2970))

  <details><summary>Details</summary>

  A session whose turn ended while it still runs background sub-agents, workflows, shell commands or monitors now reads "Working in the background" in the Agent view header and the row above the composer, with what runs ("2 sub-agents · 1 shell or monitor"), and the Agents board row lists the same under its summary. A Herdr pane status of idle or done no longer outranks it. This needs a companion that reports the background work (#2958); against an older companion nothing changes. Strings in English, Portuguese and Spanish.

  </details>
- feat(agents): add New agent to the Agent view to start an agent in a folder, a new folder or a new worktree ([#2898](https://github.com/mihazs/lazysh/pull/2898))

  <details><summary>Details</summary>

  Start Claude Code, Codex or another supported agent in an existing folder, a new folder (created with `mkdir -p`) or a new Git worktree without typing a command, in a new tmux window, Zellij pane or Herdr workspace of the attached session. The exact commands are shown and nothing runs until you confirm; agents missing from the host are listed as not installed.

  </details>

### Patch Changes

- test(windows): reach an owned SSH server from the installed GUI and refuse a rejected or changed key ([#2871](https://github.com/mihazs/lazysh/pull/2871))

  <details><summary>Details</summary>

  Drive an authenticated SSH terminal through the installed Windows GUI check: it adds a host for the owned Windows OpenSSH server through the real Add host editor, pastes the throwaway private key without saving it, requires the host-verification dialog to show the server's own fingerprint, trusts it, and requires the remote `cmd.exe` shell to compute an answer for a command typed with real key presses, with the server's log recording the accepted key. A second case refuses a connection twice: the owned server rejects a throwaway key it does not authorize after the user trusted its fingerprint (the dialog reports the rejection and no terminal opens), and a replacement server on the same loopback port with another host key is refused with the right credential before it sees one (no trust prompt, no terminal, no accepted login in its log). Test-only; the application, its defaults and the release artifacts are unchanged.

  </details>
- test(android): answer Claude hooks running in real Zellij and Herdr panes from the device ([#2883](https://github.com/mihazs/lazysh/pull/2883))

  <details><summary>Details</summary>

  The Android companion case now starts two waiting approval hooks in a pane of a private Zellij 0.45.1 server and a private stock Herdr server on the owned host, lists each with its exact pane on the device, allows one and denies the other by tapping, and checks each decision reached its hook. `native-android-runtime` installs the pinned Zellij and the same-run stock Herdr for it. No default or behaviour changes.

  </details>
- fix(agents): show the rows of a dialog the Agent view cannot answer, instead of a one-line banner or nothing ([#2985](https://github.com/mihazs/lazysh/pull/2985))

  <details><summary>Details</summary>

  When an agent opens a dialog the dialog card cannot read exactly (tabs, a search box, a full-screen table such as Claude Code's /permissions and /login or Codex's /resume), the Agent view now shows the dialog's own rows as read-only text above "Show terminal", so you can see what the agent asks. Claude Code's /config, which showed nothing, now shows the same, and the message box is held while it is open. Nothing is sent from those rows. No defaults changed.

  </details>
- fix(agents): show the /model, /theme and /rewind dialogs of Claude Code 2.1.326 as native menus in the Agent view ([#2983](https://github.com/mihazs/lazysh/pull/2983))

  <details><summary>Details</summary>

  Claude Code 2.1.326 redrew its dialogs, so the Agent view showed only "The agent is waiting for you in the terminal" for them. The dialog card now reads the new drawing (the row of `▔` above a dialog, digits followed by two spaces, the "More models" row and footers wrapped over two rows) as well as the previous one, and a choice sends the same arrow keys and Enter as before. A dialog the card still cannot read exactly (tabs, a search box, a list of one item) shows the same banner. No defaults changed.

  </details>
- test(appearance): verify the theme clipboard import in the Linux GUI ([#2818](https://github.com/mihazs/lazysh/pull/2818))

  <details><summary>Details</summary>

  No user-visible behaviour changes.

  </details>
- fix(agents): show the /model list of Codex 0.172.0 as a native menu in the Agent view ([#2984](https://github.com/mihazs/lazysh/pull/2984))

  <details><summary>Details</summary>

  Codex 0.172.0 lists ten models as a window of eight rows with an arrow row where rows are hidden, and numbers only the first nine rows, so the Agent view showed only "The agent is waiting for you in the terminal". The dialog card now reads that window, offers the rows it shows (a choice sends the same arrow keys and Enter as before) and says "More options are in the terminal." for the rest. The shorter lists of earlier versions read as before. No defaults changed.

  </details>
- test(terminal): verify live Mosh resize on the Android native engine ([#2709](https://github.com/mihazs/lazysh/pull/2709))

## 1.109.0

### Minor Changes

- feat(multiplexers): open the exact tmux, rmux or Herdr pane that raised an agent notification ([#2859](https://github.com/mihazs/lazysh/pull/2859))

  <details><summary>Details</summary>

  Opening an inbox row, tapping a desktop notification or choosing **Open session** now focuses the pane of the event on the tmux or rmux server the event names (`paneServer`), or on the attached Herdr server for a `herdr:<session>:<pane id>` pane. A tmux or rmux pane of another server than the one your terminal is attached to is refused instead of guessed, and the Agent view, the status bar's current-pane agent and Jump To ignore a report of another server, so `%7` of `tmux -L work` is no longer taken for `%7` of the default server. The companion now records the Herdr pane of a hook run inside Herdr. Reports from companions that record no server keep today's behaviour (the attached server). No defaults change.

  </details>
- feat(client): ask once per host before updating a companion that cannot update itself ([#2833](https://github.com/mihazs/lazysh/pull/2833))

  <details><summary>Details</summary>

  When the host companion is older than this app and does not update itself (it predates `lazysh-agent auto-update`), the Agents panel asks "Update the host companion to match this app?" with Always, Not now and Never. Always updates it through the host (nothing is downloaded on this device) now and on later connections, Not now asks again next time, Never is remembered. The answer is kept per host and can be set back to Ask me under Host companion settings. Companions that update themselves are never asked, and nothing changes without an answer. English, Brazilian Portuguese and Spanish.

  </details>

### Patch Changes

- test(android): create a Herdr tab through the real Sessions panel in the shared navigation case ([#2819](https://github.com/mihazs/lazysh/pull/2819))

  <details><summary>Details</summary>

  The case now clicks `New Herdr tab` on the renamed workspace (a typed label and the fixture directory), waits for the panel to list the tab, and the host reads the tab back from Herdr itself (label, directory, workspace and tab count) while the zoomed pane and the two original workspaces stay as they were. Test-only; no behaviour changes.

  </details>

## 1.108.0

### Minor Changes

- feat(agents): show Claude Code records lazysh does not map as a "Not shown natively" line in the Agent view ([#2815](https://github.com/mihazs/lazysh/pull/2815))

  <details><summary>Details</summary>

  A record of an unknown type, or a `system` record of an unmapped subtype, now appears as one muted line labelled with its type that opens to the agent's own text, instead of being dropped. Known housekeeping records and unmapped attachments stay hidden. No defaults changed.

  </details>

### Patch Changes

- docs(agents): list which signals prove an agent's background work, per agent ([#2962](https://github.com/mihazs/lazysh/pull/2962))

  <details><summary>Details</summary>

  A reference page names, per agent and per kind of work (shell, monitor, sub-agent, workflow), the record that shows work still open, the one that shows it ended, how stale evidence is bounded and what is unavailable. Nothing changes in the app yet; the session status will use it (#2956).

  </details>
- docs(agents): describe session names, where each agent's name comes from, what is stored and the per-device rename ([#2966](https://github.com/mihazs/lazysh/pull/2966))

  <details><summary>Details</summary>

  The Agent view guide now has a Session names section: the per-agent hook that supplies the first prompt, how a name is bounded and cleaned, what the companion stores and sends, the rename kept on the device, and what an older companion or app shows. The companion guide links to it from the Agents board.

  </details>
- fix(settings): show Use Option as Meta only on macOS ([#2814](https://github.com/mihazs/lazysh/pull/2814))

  <details><summary>Details</summary>

  The setting is listed only where the app reports it runs on macOS, so Android, iOS, Windows and Linux no longer list a macOS-only key. When the app cannot report its OS, the setting stays listed.

  </details>

## 1.107.1

### Patch Changes

- fix(release): restore publishing by moving the managed Herdr target directory out of the job-level env ([#2942](https://github.com/mihazs/lazysh/pull/2942))

  <details><summary>Details</summary>

  The release workflow was rejected by GitHub because a job-level env value read the runner context, so no version could be published after the managed Herdr job was added. The target directory is now exported from a step.

  </details>

## 1.107.0

### Minor Changes

- feat(browser): add Keep profile and Clear browser data to the Host browser settings ([#2820](https://github.com/mihazs/lazysh/pull/2820))

  <details><summary>Details</summary>

  Keep profile is off for every host until chosen, remembered on this device for that host only (never in the encrypted sync, host ids only) and passed to the host browser relay as `--keep-profile`, so cookies and sign-ins stay on the host's disk until cleared. Clear browser data deletes that kept profile directory on the host after a confirmation that names what is deleted; it is offered with the host browser switch off, reports when there is nothing to clear, is refused while a browser uses the profile, and asks you to update an older companion. No browser session starts from the app yet, so Keep profile takes effect when the Chrome viewer ships.

  </details>
- ci(release): publish the managed Herdr as verified release assets ([#2831](https://github.com/mihazs/lazysh/pull/2831))

  <details><summary>Details</summary>

  Each release now also carries the managed Herdr executable for Linux x86-64 (`lazysh-<version>-linux-herdr-x64.bin`) and its notice inventory, notice text and build receipt, all listed in `release.json` and `SHA256SUMS` and checked against the tag after publication. Installs stay opt-in and no platform support is claimed.

  </details>
- feat(herdr): keep the Herdr event stream open for the inbox while no Herdr view is shown ([#2813](https://github.com/mihazs/lazysh/pull/2813))

  <details><summary>Details</summary>

  With Monitor connected hosts on, each connected host that runs one Herdr server (or the attached one) is followed through the shared stream a visible Herdr view reads, so a blocked or finished Herdr agent becomes an inbox event and a notification whichever page is open. It is deduplicated against the same turn reported by a hook, and the stream closes when monitoring is turned off or the host disconnects.

  </details>

### Patch Changes

- fix(agents): open the Claude Code and OpenCode conversations that hold a large tool result ([#2790](https://github.com/mihazs/lazysh/pull/2790))

  <details><summary>Details</summary>

  The Agent view no longer refuses a Claude Code or OpenCode session because one tool result is megabytes long: the text is cut with a note of how many bytes were left out, and a compaction link that names a later record no longer makes the session a loop. Needs the updated host companion.

  </details>
- feat(desktop): find native Zellij and Herdr on Windows through PATHEXT in discovery and actions ([#2835](https://github.com/mihazs/lazysh/pull/2835))

  <details><summary>Details</summary>

  Find a native Zellij or Herdr on Windows the same way in multiplexer discovery, one-shot actions and attach. Discovery and actions only appended `.exe` to the program name, so a Zellij or Herdr installed as a `.com` file, or found through a different `PATHEXT` order, was reported missing or failed to start while attach found it. They now try each `PATH` directory in order with the name plus the `.com` and `.exe` entries of `PATHEXT`, and an action runs the file found; a `.bat` or `.cmd` still never resolves. Herdr is looked up on the `PATH` only on Windows. A program that resolved before still resolves, and Linux and macOS behave as before.

  </details>
- test(e2e): Appium regression spec for typing and Backspace through the real Android keyboard ([#2843](https://github.com/mihazs/lazysh/pull/2843))

  <details><summary>Details</summary>

  Adds the device spec that types a word, a correction, a toolbar key and Backspace through Android's own input path and checks the bytes the host receives.

  </details>
- fix(agent): start the working clock at the new turn instead of the previous finished prompt ([#2848](https://github.com/mihazs/lazysh/pull/2848))

## 1.106.0

### Minor Changes

- feat(companion): run the managed Windows companion before the PATH one on OpenSSH hosts ([#2810](https://github.com/mihazs/lazysh/pull/2810))

  <details><summary>Details</summary>

  Run the managed Windows companion before the `PATH` one on Windows hosts reached over OpenSSH (#1902, part of #1725 and #490). After the PowerShell probe identifies the host, the app reads `%LOCALAPPDATA%`, `lazysh`, `companion` and `lazysh-agent.exe` in one exec and decides them with the owner, DACL and reparse-point rules the companion's own admission uses: a link or junction, a directory another account can change, and an executable another account owns or can access are refused and reported, and the `PATH` lookup stays. An admitted file is run by its absolute path; a missing one, an unreadable namespace and a host that does not answer the read keep today's `PATH` lookup. The answer is remembered for the connection, so a change to the namespace is noticed on the next connection. Installation, hook setup and the Herdr lookup stay Unix-only. Changed default: a Windows host identified by the probe costs one more exec per connection.

  </details>

### Patch Changes

- fix(agent): keep hook setup working after a profile folder is restored, copied or remounted ([#2911](https://github.com/mihazs/lazysh/pull/2911))

  <details><summary>Details</summary>

  Inspecting a hook profile failed with `HooksForeignRecord: operation failed` once the profile directory's device or inode changed, for example after a reboot on btrfs, so hooks could be neither updated nor removed. The setup record now stays bound to the agent and profile path, and the plan still refuses a directory swapped before apply. A record written for another folder is reported as unsupported with a specific explanation instead of an error, and every other hook setup failure shows a fixed, localized message instead of the companion's internal error name.

  </details>
- fix(credentials): import ECDSA P-256 private keys whose secret starts with a zero byte ([#2827](https://github.com/mihazs/lazysh/pull/2827))

  <details><summary>Details</summary>

  About one OpenSSH ECDSA P-256 key in 256 failed to import with "Cannot unlock this private key", encrypted or not, because the SSH key decoder rejected the shortened 31-byte secret OpenSSH writes for it. Those keys now import and authenticate like any other.

  </details>

## 1.105.1

No changes in this release.

## 1.105.0

### Minor Changes

- feat(agents): label each file update card as created, edited, deleted or renamed ([#2803](https://github.com/mihazs/lazysh/pull/2803))

  <details><summary>Details</summary>

  Patch-style edits (Codex `apply_patch`, OpenCode `patch`) now show deleted and renamed files with their operation and old and new paths, and a Write says whether it created the file.

  </details>

### Patch Changes

- fix(multiplexers): show the newest pane history tail when a pane's scrollback exceeds 8 MiB ([#2809](https://github.com/mihazs/lazysh/pull/2809))

  <details><summary>Details</summary>

  Pane history for tmux, Zellij and Herdr now keeps only the newest part of the host output before it crosses the transport bound, so a wide, deep pane shows its latest 2 MiB with the truncation notice instead of failing.

  </details>
- fix(bench): match the native and xterm terminal grids in Android stream measurements ([#2754](https://github.com/mihazs/lazysh/pull/2754))

  <details><summary>Details</summary>

  The packaged xterm benchmark can match the native arm’s rows and columns using rendered cell dimensions, then checks the remote PTY size before replaying the matched fixture.

  </details>
- fix(android): keep the Back listener registered so Back never leaves the app while a page opens ([#2791](https://github.com/mihazs/lazysh/pull/2791))

  <details><summary>Details</summary>

  Back is handled for the whole session; when nothing is open it runs Android's default Back instead of the app finishing.

  </details>
- fix(ssh): refresh host-tool views automatically after the command connection recovers ([#2795](https://github.com/mihazs/lazysh/pull/2795))

  <details><summary>Details</summary>

  Herdr navigation, the Agent view, account usage, the multiplexer strip and live transcript watches now refresh on their own when a Mosh or Eternal Terminal session recovers its host-tools connection, and the terminal and session are untouched. The manual host-tools reconnect buttons and credential dialog are removed: while recovery runs the views say host tools are reconnecting, and when it cannot proceed (credentials, a changed host or a jump host) they say why. Reconnecting uploads still uses its own manual flow. Verified with an owned Linux Mosh/Herdr session; Android and iOS acceptance is not yet run.

  </details>
- build(fdroid): add release notes and phone screenshots to the F-Droid listing ([#2928](https://github.com/mihazs/lazysh/pull/2928))

  <details><summary>Details</summary>

  Each version PR now writes `fastlane/metadata/android/en-US/changelogs/<versionCode>.txt`, which lists the release's user-facing headlines and links to the full notes. The listing also gets six phone screenshots taken from the README captures.

  </details>
- test(windows): drive theme QR scan and shell link import through the installed GUI ([#2816](https://github.com/mihazs/lazysh/pull/2816))

  <details><summary>Details</summary>

  The installed Windows GUI check now scans a QR image through the real file input and opens a `lazysh://theme` link through the Windows shell with the registration the NSIS installer wrote; the theme changes only after Apply. Test-only; the application is unchanged.

  </details>
- fix(tmux): start new sessions, windows and panes in directories whose name contains a style marker ([#2800](https://github.com/mihazs/lazysh/pull/2800))

  <details><summary>Details</summary>

  A directory such as `a#[b]c` no longer makes tmux start the new session, window or split pane in Home.

  </details>
- feat(agents): always show the agent's reported mode, approval and sandbox in the Agent view header ([#2805](https://github.com/mihazs/lazysh/pull/2805))

  <details><summary>Details</summary>

  The header now draws the mode the agent reports even when it is the default one, plus a chip with the approval policy and sandbox when the agent reports them (Codex). An agent that reports nothing shows no chip.

  </details>
- test(android): wait for the auth activity to resume before the instrumentation test continues ([#2817](https://github.com/mihazs/lazysh/pull/2817))

  <details><summary>Details</summary>

  The Android auth instrumentation test no longer reads a transitional RESTARTED state, so the owned emulator job stops failing intermittently. No app behavior changes.

  </details>

## 1.104.2

### Patch Changes

- fix(onboarding): make the gesture tour match the hidden gesture lines ([#2784](https://github.com/mihazs/lazysh/pull/2784))

  <details><summary>Details</summary>

  The tour no longer draws a handle line or tells you to start from one while Show gesture lines is off, which is the default. On Android gesture navigation it now says to start in the strip just inside the system's zone, and where to turn the lines on.

  </details>
- fix(chat): Send and Stop in the Chat terminal input work from an open touch-keyboard composition ([#2783](https://github.com/mihazs/lazysh/pull/2783))

  <details><summary>Details</summary>

  Leaving the field ends the open composition first, then Send or Request stop acts once on the committed draft instead of staying disabled.

  </details>

## 1.104.1

### Patch Changes

- fix(release): declare the Debian protobuf runtime dependency ([#2785](https://github.com/mihazs/lazysh/pull/2785))

  <details><summary>Details</summary>

  Debian and Ubuntu installations pull in the protobuf library the Linux executable needs to start.

  </details>
- fix(zellij): Split right and Split down start in the chosen Directory ([#2793](https://github.com/mihazs/lazysh/pull/2793))

  <details><summary>Details</summary>

  Zellij ignores `--cwd` for a plain terminal pane, so a split in a directory other than the default `.` now runs your shell there as a command pane that closes on exit. The default `.` is unchanged.

  </details>
- fix(ci): gate the Android emulator on SystemUI readiness before native cases ([#2788](https://github.com/mihazs/lazysh/pull/2788))

  <details><summary>Details</summary>

  A boot-time SystemUI ANR now reboots the guest (at most twice) or fails the job early with a named cause, instead of failing the first native case with an unfocused window.

  </details>

## 1.104.0

### Minor Changes

- feat(agents): show running agent processes on Linux hosts ([#2542](https://github.com/mihazs/lazysh/pull/2542))

  <details><summary>Details</summary>

  The Agents page lists same-user processes recognized by executable name, including agents started outside a multiplexer. Process discovery is read-only and does not infer a conversation or input destination.

  </details>
- feat(settings): move agent image previews to Preferences ([#2538](https://github.com/mihazs/lazysh/pull/2538))

  <details><summary>Details</summary>

  Choose which agents load image previews under Agents and notifications. Existing choices carry over.

  </details>

### Patch Changes

- feat(terminal): add an opt-in Metal terminal surface on iOS ([#2692](https://github.com/mihazs/lazysh/pull/2692))

  <details><summary>Details</summary>

  New VoiceOver sessions use the accessible terminal backend. Turning on VoiceOver in an open native session exposes the current terminal rows.

  </details>
- fix(android): keep native terminal link taps inside the consent prompt ([#2697](https://github.com/mihazs/lazysh/pull/2697))
- perf(terminal): the native renderer repaints only the changed cells of a row ([#2830](https://github.com/mihazs/lazysh/pull/2830))

  <details><summary>Details</summary>

  A full-screen repaint in which only a counter changes per row sends 92 % fewer instances and bytes to the GPU in the benchmark on the host GPU, with the same pixels.

  </details>
- fix(terminal): preserve mouse modifiers and report desktop wheel events in native terminals ([#2778](https://github.com/mihazs/lazysh/pull/2778))
- perf(agents): draw the Agent view's folded tool activity only when it is opened ([#2829](https://github.com/mihazs/lazysh/pull/2829))

  <details><summary>Details</summary>

  A 100-message conversation puts about 400 elements in the page instead of about 1,500 and costs about 40 % less main-thread script at 4x CPU slowdown.

  </details>
- fix(agent): soften the focused message composer outline ([#2656](https://github.com/mihazs/lazysh/pull/2656))
- fix(agents): open long Claude Code conversations in the Agent view and page back through them ([#2782](https://github.com/mihazs/lazysh/pull/2782))

  <details><summary>Details</summary>

  A Claude Code transcript over 16 MiB (64 MiB when Herdr selects it) no longer reports "too large to open here". The companion reads the newest page and then the older or newer ones from a bounded part of the file, keeps the queued prompts and session state, and cuts a block over 256 KiB with a note instead of refusing the conversation.

  </details>
- fix(android): reopen Lazysh when the System WebView renderer exits ([#2763](https://github.com/mihazs/lazysh/pull/2763))

  <details><summary>Details</summary>

  Android rebuilds the Lazysh interface after its renderer exits, so saved connections remain available for reconnecting.

  </details>
- fix(ci): wait for exact Android connection form text in the published APK check ([#2719](https://github.com/mihazs/lazysh/pull/2719))
- fix(theme): say the QR image could not be read instead of blaming decoding ([#2774](https://github.com/mihazs/lazysh/pull/2774))

  <details><summary>Details</summary>

  When the page cannot read the chosen QR image file, the error now asks you to choose it again rather than saying the image could not be decoded.

  </details>
- fix(terminal): report incomplete Android frame-pacing counters as unmeasured ([#2713](https://github.com/mihazs/lazysh/pull/2713))
- feat(agents): attach files directly from the compact prompt composer ([#2775](https://github.com/mihazs/lazysh/pull/2775))

## 1.103.0

### Minor Changes

- feat(terminal): switch a live Mosh session from native to xterm.js ([#2635](https://github.com/mihazs/lazysh/pull/2635))

### Patch Changes

- fix(terminal): keep the native renderer when switching to xterm.js is refused ([#2635](https://github.com/mihazs/lazysh/pull/2635))

  <details><summary>Details</summary>

  A terminal that already switched keeps showing live output after unlock.

  </details>
- fix(bench): run only the Android terminal benchmark method ([#2752](https://github.com/mihazs/lazysh/pull/2752))

  <details><summary>Details</summary>

  The packaged benchmark collects its own AndroidJUnitRunner result when the optional SwiftKey test is present.

  </details>
- fix(bench): retry transient Android display capture misses ([#2758](https://github.com/mihazs/lazysh/pull/2758))

  <details><summary>Details</summary>

  The benchmark keeps the original timing window and counts only real screenshot observations. A sustained capture failure still fails the run.

  </details>

## 1.102.5

### Patch Changes

- fix(agents): show unrecognized follow-up questions with a terminal action ([#2777](https://github.com/mihazs/lazysh/pull/2777))
- fix(chat): keep every character typed quickly into the transcript path field ([#2905](https://github.com/mihazs/lazysh/pull/2905))

  <details><summary>Details</summary>

  A long path entered in one burst, such as native key events, could lose a character once React hit its nested-update limit. The path field's resets now leave no update pending after each keystroke.

  </details>

## 1.102.4

### Patch Changes

- fix(ci): allow individual iOS and macOS terminal rehearsals ([#2715](https://github.com/mihazs/lazysh/pull/2715))
- fix(release): keep the bundled companion executable in the restored Linux AppImage ([#2867](https://github.com/mihazs/lazysh/pull/2867))

  <details><summary>Details</summary>

  The restored AppImage installed the published companion with the mode of its downloaded artifact, so the release check found it not executable.

  </details>

## 1.102.3

### Patch Changes

- test(terminal): verify saved actions and D-pad holds on the native engine ([#2711](https://github.com/mihazs/lazysh/pull/2711))
- fix(terminal): require paired absolute memory for the same Android app ([#2708](https://github.com/mihazs/lazysh/pull/2708))

  <details><summary>Details</summary>

  The Android rollout comparison also keeps the key improvement target open when a required key benchmark is missing.

  </details>
- fix(terminal): include Android session memory and churn in native rollout evidence ([#2710](https://github.com/mihazs/lazysh/pull/2710))
- fix(terminal): keep the native editor focused after tapping the terminal ([#2701](https://github.com/mihazs/lazysh/pull/2701))
- fix(agents): acknowledge sends promptly and show when the agent queued them ([#2574](https://github.com/mihazs/lazysh/pull/2574))

  <details><summary>Details</summary>

  The composer acknowledges terminal submission, reports a confirmed queue entry, and refreshes the fallback transcript sooner.

  </details>
- feat(android): add the native terminal engine to the GitHub FOSS APK ([#2694](https://github.com/mihazs/lazysh/pull/2694))

  <details><summary>Details</summary>

  Choose Native in Settings under Terminal engine on supported devices. The APK still builds its native libraries from source, and the release kill switch applies to both Android flavors.

  </details>
- fix(terminal): start native touch selection at the new word after copying ([#2705](https://github.com/mihazs/lazysh/pull/2705))
- fix(release): keep the bundled companion runnable in Linux AppImages ([#2733](https://github.com/mihazs/lazysh/pull/2733))

  <details><summary>Details</summary>

  Preserve the source-built companion through AppImage packaging and check that the bundled binary starts and reports the release version.

  </details>
- fix(terminal): release closed session renderers from terminal IPC channels ([#2619](https://github.com/mihazs/lazysh/pull/2619))
- fix(terminal): discard canceled native composing text after a focus change ([#2707](https://github.com/mihazs/lazysh/pull/2707))
- fix(terminal): report mouse hover in native terminals when applications request it ([#2614](https://github.com/mihazs/lazysh/pull/2614))
- fix(terminal): keep the keyboard closed on Herdr navigation taps ([#2534](https://github.com/mihazs/lazysh/pull/2534))
- fix(android): preserve typed terminal words when SwiftKey inserts a space ([#2750](https://github.com/mihazs/lazysh/pull/2750))

  <details><summary>Details</summary>

  The native terminal keeps the existing shell text when SwiftKey automatically corrects an already typed word. Explicit keyboard suggestions and composing text still work.

  </details>

## 1.102.2

### Patch Changes

- feat(terminal): include the native Wayland engine in Linux packages ([#2693](https://github.com/mihazs/lazysh/pull/2693))

  <details><summary>Details</summary>

  The Linux x64 Debian package and AppImage include the native terminal when the release kill switch is on. X11 sessions continue to use xterm.js.

  </details>
- fix(bench): compare Android terminal streams only when their grids and bytes match ([#2595](https://github.com/mihazs/lazysh/pull/2595))

  <details><summary>Details</summary>

  The xterm benchmark can replay the native arm’s grid from a same-run receipt. The runner and comparator verify the fixture hashes and dimensions for W2–W4.

  </details>
- fix(terminal): stop display-scale monitoring when an xterm.js session closes ([#2621](https://github.com/mihazs/lazysh/pull/2621))
- feat(terminal): include the native terminal engine in Windows installers ([#2693](https://github.com/mihazs/lazysh/pull/2693))

  <details><summary>Details</summary>

  Windows x64 installers include the native engine when the release kill switch is on.

  </details>
- fix(android): honor Private keyboard in the native terminal ([#2691](https://github.com/mihazs/lazysh/pull/2691))

  <details><summary>Details</summary>

  The existing preference now applies to the Android terminal editor when it takes focus.

  </details>
- fix(android): preserve native terminal hardware keyboard right-Alt characters ([#2691](https://github.com/mihazs/lazysh/pull/2691))
- feat(terminal): honor Linux desktop accessibility in the terminal ([#2651](https://github.com/mihazs/lazysh/pull/2651))

  <details><summary>Details</summary>

  When AT-SPI reports accessibility enabled, new sessions use xterm.js with screen-reader announcements on.

  </details>
- fix(terminal): select native terminal words and rows on double and triple click ([#2703](https://github.com/mihazs/lazysh/pull/2703))
- fix(android): keep native keyboard commits ahead of toolbar keys ([#2691](https://github.com/mihazs/lazysh/pull/2691))

  <details><summary>Details</summary>

  Toolbar Enter waits for text already committed by the Android keyboard. An armed Ctrl or Alt modifier applies to that earlier text first.

  </details>
- fix(terminal): respect named keys from remapped and virtual keyboards ([#2717](https://github.com/mihazs/lazysh/pull/2717))
- fix(bench): require a render timing for every short-output burst ([#2603](https://github.com/mihazs/lazysh/pull/2603))
- test(herdr): isolate real integration fixtures on private sockets ([#2660](https://github.com/mihazs/lazysh/pull/2660))
- fix(android): restore inline shell history suggestions with SwiftKey in native terminals ([#2691](https://github.com/mihazs/lazysh/pull/2691))

  <details><summary>Details</summary>

  The native terminal identifies its text field to Android in the same way as the WebView terminal. SwiftKey can send the first typed character to the shell without requiring Private keyboard mode.

  </details>
- fix(android): keep the keyboard from replacing native terminal commands on Enter ([#2691](https://github.com/mihazs/lazysh/pull/2691))

  <details><summary>Details</summary>

  The native terminal now asks Android keyboards to avoid automatically correcting commands. Shell-provided inline history suggestions remain available.

  </details>

## 1.102.1

### Patch Changes

- fix(bench): require complete Android engine comparison measurements ([#2598](https://github.com/mihazs/lazysh/pull/2598))

  <details><summary>Details</summary>

  Incomplete workload pairs cannot produce a passing verdict.

  </details>

## 1.102.0

### Minor Changes

- feat(usage): enable agent background quota collection by default ([#2533](https://github.com/mihazs/lazysh/pull/2533))

  <details><summary>Details</summary>

  Managed companion setup provisions a supported user timer. Hosts can still disable collection or forbid provider quota reads.

  </details>
- feat(agents): show the current Claude Code and Codex goals in Agent View ([#2549](https://github.com/mihazs/lazysh/pull/2549))

  <details><summary>Details</summary>

  The goal and status follow the live session while reading its conversation. Codex also reports its recorded budget and elapsed time.

  </details>

### Patch Changes

- feat(terminal): apply cursor style and blink from the first native frame ([#2527](https://github.com/mihazs/lazysh/pull/2527))

  <details><summary>Details</summary>

  Native sessions keep a program-selected cursor until the program resets it.

  </details>
- test(android): allow WebView rounding in keyboard viewport checks ([#2645](https://github.com/mihazs/lazysh/pull/2645))

  <details><summary>Details</summary>

  The instrumented check accepts numeric jitter at a visible edge and still rejects actual clipping.

  </details>
- feat(terminal): add an opt-in Direct3D 12 terminal surface on Windows ([#2650](https://github.com/mihazs/lazysh/pull/2650))
- docs(readme): add a 40-second walk-through of the app with zoom transitions to the top of the README ([#2513](https://github.com/mihazs/lazysh/pull/2513))
- test(android): verify native SSH output, input and multi-session lifecycle on the emulator ([#2609](https://github.com/mihazs/lazysh/pull/2609))
- test(android): verify native terminal Unicode glyphs stay in their cells ([#2507](https://github.com/mihazs/lazysh/pull/2507))
- test(terminal): isolate the native scrollback budget checks ([#2658](https://github.com/mihazs/lazysh/pull/2658))

  <details><summary>Details</summary>

  The renderer notification test releases its core, and the budget checks count only their own terminal sessions.

  </details>
- test(terminal): verify Android returns new sessions to xterm.js with the native engine disabled ([#2641](https://github.com/mihazs/lazysh/pull/2641))
- test(android): verify the native tmux viewport after clipboard consent ([#2684](https://github.com/mihazs/lazysh/pull/2684))
- fix(bench): measure Android xterm streams through the final render ([#2600](https://github.com/mihazs/lazysh/pull/2600))
- feat(terminal): host native terminal rendering in feature-enabled macOS builds ([#2647](https://github.com/mihazs/lazysh/pull/2647))

  <details><summary>Details</summary>

  The macOS app can attach a Metal renderer beneath WKWebView. Platform acceptance will verify live composition and input before any default change.

  </details>
- fix(android): clear native terminal input after Enter and avoid duplicate preedit text ([#2649](https://github.com/mihazs/lazysh/pull/2649))
- fix(android): hide the native terminal keyboard when scrolling down to the live screen ([#2563](https://github.com/mihazs/lazysh/pull/2563))
- test(desktop): make the singleton directory smoke test submit the correct shell command ([#2640](https://github.com/mihazs/lazysh/pull/2640))
- fix(bench): read Android refresh rate from the active display mode ([#2631](https://github.com/mihazs/lazysh/pull/2631))
- fix(bench): exclude interrupted Android counter windows from engine comparisons ([#2586](https://github.com/mihazs/lazysh/pull/2586))

  <details><summary>Details</summary>

  Guest CPU, idle and frame counters are omitted when a counted process exits during the window. Independent throughput and latency samples remain available.

  </details>
- fix(terminal): keep composer actions visible on compact phones ([#2646](https://github.com/mihazs/lazysh/pull/2646))

  <details><summary>Details</summary>

  The terminal composer wraps its actions when they cannot fit on one row, keeping Send, Insert, and attachment controls inside the screen while the software keyboard is open.

  </details>
- test(terminal): verify the Linux native-engine kill switch in the app ([#2648](https://github.com/mihazs/lazysh/pull/2648))

  <details><summary>Details</summary>

  The release-profile GUI acceptance case checks that the build-time switch disables Native and a real local terminal still uses xterm.js.

  </details>
- test(android): verify rmux SSH fixtures alongside tmux ([#2577](https://github.com/mihazs/lazysh/pull/2577))

  <details><summary>Details</summary>

  Run the owned Android tmux job's host cases against the pinned rmux 0.10.0 release as well as tmux: the owned fixture serves a two-window rmux session, and the SSH detach and reattach, the control-client teardown through the server and the stalled-client retirement are checked for both. The job installs the checksum-verified rmux release for them.

  </details>
- test(android): verify the return from system notification settings ([#2642](https://github.com/mihazs/lazysh/pull/2642))

  <details><summary>Details</summary>

  Android SSH acceptance checks that Back closes system settings, returns to Preferences, and leaves the existing SSH session usable.

  </details>
- fix(ci): run Android native tmux acceptance with its SSH fixture ([#2684](https://github.com/mihazs/lazysh/pull/2684))
- fix(android): keep native terminal keyboard edits on the active input connection ([#2655](https://github.com/mihazs/lazysh/pull/2655))

  <details><summary>Details</summary>

  Keep the keyboard's text snapshot in sync after a batch, reject edits from retired connections, and apply Android's explicit text corrections to the native terminal editor. Backspace stays visible when SwiftKey reopens the last word for composition.

  </details>

## 1.101.5

### Patch Changes

- fix(bench): connect the terminal benchmark to the Android WebView ([#2593](https://github.com/mihazs/lazysh/pull/2593))

  <details><summary>Details</summary>

  The benchmark connects without browser-only defaults and releases its ADB debugger forward when it exits.

  </details>
- fix(terminal): wake the native renderer for output arriving during attachment ([#2623](https://github.com/mihazs/lazysh/pull/2623))
- fix(bench): preserve the Android native idle benchmark result during teardown ([#2632](https://github.com/mihazs/lazysh/pull/2632))

## 1.101.4

### Patch Changes

- test(android): verify rendered xterm SSH echoes through the packaged app ([#2608](https://github.com/mihazs/lazysh/pull/2608))
- fix(android): report Waydroid instrumentation results before app teardown ([#2601](https://github.com/mihazs/lazysh/pull/2601))

## 1.101.3

### Patch Changes

- fix(bench): verify adapter writes in the Android xterm baseline ([#2589](https://github.com/mihazs/lazysh/pull/2589))

  <details><summary>Details</summary>

  The comparison driver now selects the app adapter and rejects results from the direct-write path.

  </details>
- fix(terminal): keep the terminal usable in short landscape windows ([#2551](https://github.com/mihazs/lazysh/pull/2551))

  <details><summary>Details</summary>

  Long session labels stay on one line and the status footer gives its space to the terminal.

  </details>
- fix(android): apply imported fonts in the native terminal ([#2579](https://github.com/mihazs/lazysh/pull/2579))

## 1.101.2

### Patch Changes

- fix(android): start the Google build on ARM64 translated by the Android emulator ([#2583](https://github.com/mihazs/lazysh/pull/2583))

## 1.101.1

### Patch Changes

- fix(android): keep the native terminal active after reconnecting from a recreated Activity ([#2556](https://github.com/mihazs/lazysh/pull/2556))

  <details><summary>Details</summary>

  Fresh native sessions use the replacement renderer's current access lease for surface and keyboard requests.

  </details>

## 1.101.0

### Minor Changes

- feat(settings): consolidate workspace settings shortcuts under Preferences

  <details><summary>Details</summary>

  Open the default multiplexer and remote push settings from Preferences.

  </details>
- feat(agents): soften the Agent View composer with frosted glass ([#2548](https://github.com/mihazs/lazysh/pull/2548))

  <details><summary>Details</summary>

  The message box uses a translucent surface and a quieter border. Higher contrast and reduced transparency use a solid surface.

  </details>
- feat(agents): read Senpi session records

  <details><summary>Details</summary>

  Discover Senpi histories from its agent directory and read their messages and tool results in recorded Chat and Usage.

  </details>

### Patch Changes

- feat(terminal): report custom bold colour support on the native engine
- fix(android): keep native terminal typing working after switching workspace views
- fix(agents): keep agent questions in the conversation flow ([#2572](https://github.com/mihazs/lazysh/pull/2572))

  <details><summary>Details</summary>

  Questions appear in order as a single item in the Agent view, with answer controls and the terminal option together.

  </details>
- fix(terminal): render color emoji from the Android system font in native terminals

## 1.100.3

### Patch Changes

- fix(terminal): open the soft keyboard on the native terminal, let page fields keep it and make the toolbar modifiers work ([#2495](https://github.com/mihazs/lazysh/pull/2495))

  <details><summary>Details</summary>

  On a session using the native terminal engine, the soft keyboard now opens when the terminal takes focus or receives a plain tap (the request waits until Android has made the terminal's keyboard editor the active one), a field of the page (the agent composer, a dialog, the search box) takes the keys instead of the terminal while it has focus, and the terminal gets them back when it asks again. The keyboard editor also tells keyboards such as SwiftKey the text around the caret up front. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  The toolbar's Ctrl, Alt and Shift buttons now work on the native terminal: they apply to the next character the soft keyboard types, as with xterm.js. Every toolbar key writes the same bytes as the xterm.js pane does, alone and under each modifier.

  </details>

## 1.100.2

### Patch Changes

- feat(terminal): the History lines setting reaches a native session that is already open

  <details><summary>Details</summary>

  Changing History lines in Settings now changes how many rows an open native terminal keeps, as it already did for xterm.js. A smaller number drops the oldest rows at once.

  </details>

## 1.100.1

### Patch Changes

- docs(terminal): add the feature parity matrix between the native engine and xterm.js ([#2508](https://github.com/mihazs/lazysh/pull/2508))

  <details><summary>Details</summary>

  Every terminal feature of the app is listed with the test that proves it on the native engine or the issue that closes the gap.

  </details>

## 1.100.0

### Minor Changes

- feat(terminal): Shift-drag selects under mouse tracking and a drag scrolls at the edge on the native engine ([#2510](https://github.com/mihazs/lazysh/pull/2510))

  <details><summary>Details</summary>

  On the native terminal engine, holding Shift while dragging with a mouse now selects text even while a program (tmux, vim) tracks the mouse, and a drag held past the top or bottom of the terminal keeps scrolling and extending the selection, as on xterm.js.

  </details>

## 1.99.0

### Minor Changes

- feat(terminal): the status bar names the terminal engine in use next to xterm-256color ([#2494](https://github.com/mihazs/lazysh/pull/2494))

  <details><summary>Details</summary>

  The bar under the terminal now reads, for example, "Native · xterm-256color" or "xterm.js · xterm-256color", and follows the session when it falls back to xterm.js or you choose "Switch this session to xterm.js". English, Portuguese and Spanish.

  </details>

### Patch Changes

- fix(terminal): the composer's Send and Insert submit and clear the draft on the native engine ([#2497](https://github.com/mihazs/lazysh/pull/2497))

  <details><summary>Details</summary>

  On the native terminal engine, Send pasted the text but never pressed Enter and left the draft in the composer. Send now pastes and presses Enter, Insert pastes, and both clear the draft, as on xterm.js.

  </details>

## 1.98.6

### Patch Changes

- fix(agent): accept Windows profile paths when setting up agent hooks on a Windows device ([#2477](https://github.com/mihazs/lazysh/pull/2477))

  <details><summary>Details</summary>

  Fixes #2473. Hook setup refused every provider profile that was not a POSIX path, so a Windows user who passed an absolute profile such as `C:\Users\me\.claude` or a UNC share got "Select an absolute existing provider profile" before the companion could answer. The profile path is now checked with the rules of the host that reads it: Windows drive and UNC paths on this device when it runs Windows (outside WSL), POSIX paths everywhere else. Device namespaces, `.` and `..` segments, control characters and alternate data streams are still refused, and SSH hosts and Unix devices behave as before.

  </details>

## 1.98.5

### Patch Changes

- docs(readme): show real screenshots and demo clips of the app captured on Waydroid ([#2480](https://github.com/mihazs/lazysh/pull/2480))

## 1.98.4

### Patch Changes

- feat(terminal): draw the fonts you imported in Preferences with the native terminal engine ([#2456](https://github.com/mihazs/lazysh/pull/2456))

  <details><summary>Details</summary>

  A font imported in Preferences, as the terminal font or as the CJK fallback, is now drawn by the native terminal engine as it is by xterm.js: the app receives the font's bytes once, draws with them ahead of the device's fonts, and a CJK font draws only the CJK characters, so Latin text keeps your terminal font. Choosing another font, or removing one, redraws open native sessions. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.98.3

### Patch Changes

- feat(terminal): Size a native terminal's columns and rows to its pane, so the remote program draws for the screen it has ([#2458](https://github.com/mihazs/lazysh/pull/2458))

  <details><summary>Details</summary>

  Closes #2397, part of #1327. A native terminal pane, which is opt-in (Settings, Terminal engine), opened at 80 x 24 and stayed there, whatever the pane's size, a rotation, the soft keyboard, a pinch or a font change. It now holds the whole cells its pane fits at the renderer's cell size, asks the transport for that grid (the core and the remote PTY follow) and fits again when the pane, the font size or the display density changes. The new `native_terminal_surface_cell` command answers the renderer's cell so the page and the renderer share one rule. A pane that is not a whole number of cells has a margin at its right and bottom. Mosh's canonical resize on native is still its own slice, and the default engine is unchanged.

  </details>
- docs(readme): describe lazysh as a released app with current platforms and features, not a development preview ([#2470](https://github.com/mihazs/lazysh/pull/2470))
- fix(terminal): say why a native terminal cannot draw and move to xterm.js instead of showing a blank pane ([#2460](https://github.com/mihazs/lazysh/pull/2460))

  <details><summary>Details</summary>

  Part of #2457. On Android the native engine could place its pane and then show nothing, with no sign of why (a renderer that could not draw on the surface left only the pane's background). The shell now reports, with the surface's state, whether the renderer drew on it and the reason when it did not; the page reports that reason and the session moves to xterm.js, as it does for a surface the shell cannot place. Every stage of the renderer's way to a first frame is also written to logcat under the tag `lazysh-native`. The native engine is still opt-in (Settings, Terminal engine).

  </details>
- fix(voice): import a Whisper model on Android, where hard links in app storage are refused ([#2469](https://github.com/mihazs/lazysh/pull/2469))

  <details><summary>Details</summary>

  Fixes #2468. Importing a model published it with an exclusive hard link, which Android's storage policy refuses with "Permission denied", so every import ended with "Cannot publish model; destination may already exist". The link is still tried first; when it is refused for permission, the model is copied into a file created exclusively, so an existing model is still never replaced. The message of any other failure now ends with the system error.

  </details>

## 1.98.2

### Patch Changes

- fix(companion): never run a symbolic link in the managed directory as the local companion on macOS ([#2451](https://github.com/mihazs/lazysh/pull/2451))

  <details><summary>Details</summary>

  Refs #2450. The local companion lookup trusts a managed copy only when it is the user's own file, not a link, writable by nobody else, but it checked the owner and the write bits and never the file type. A link has mode 0777 on Linux, which the write check rejected by accident, and 0755 on macOS, which it accepted, so a link there could make the app run another file as its companion. A link is now refused by its type on every platform. No default changes.

  </details>
- feat(terminal): send mouse clicks, drags and taps to mouse-tracking programs on the native terminal ([#2447](https://github.com/mihazs/lazysh/pull/2447))

  <details><summary>Details</summary>

  On a session using the native terminal engine, a program that tracks the mouse (for example `vim` or `htop` with mouse mode) now receives a mouse's button presses, drag motion and releases, and a finger's quick tap as clicks, in addition to wheel scrolling. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.98.1

### Patch Changes

- feat(terminal): Draw a native terminal with the user's theme, font, bold colours and cursor, and change them live ([#2395](https://github.com/mihazs/lazysh/pull/2395))

  <details><summary>Details</summary>

  Closes #2380, part of #1327. A native terminal pane, which is opt-in (Settings, Terminal engine), now follows Settings: the theme and palette, the font family and size (a pinch included), bold text in the bright colours or a custom bold colour, and the cursor's style and blink reach its renderer when they change, instead of the fixed 14 px monospace in the default theme. The new `native_terminal_surface_look` command carries them. A program that sets its own cursor (vim's block in normal mode) keeps it until it gives it back, as under xterm.js. The grid does not follow the pane's size yet, and imported fonts are not drawn. The default engine is unchanged.

  </details>

## 1.98.0

### Minor Changes

- feat(files): play video and audio in an isolated frame ([#1892](https://github.com/mihazs/lazysh/pull/1892))

  <details><summary>Details</summary>

  Files now plays video and audio in a frame with no script rights and no access to the app or its native bridge. The native reader checks the file's type from its first bytes and refuses a mislabeled, oversized (over 8 MiB) or linked file. A PDF is opened in the device's PDF viewer instead of drawn in the app. On Linux the preview needs GStreamer's audio plugins and says so when they are missing. Changed default: the content security policy allows `data:` in `media-src`.

  </details>
- feat(rmux): discover, attach and use rmux sessions with the tmux tools ([#1863](https://github.com/mihazs/lazysh/pull/1863))

  <details><summary>Details</summary>

  Sessions lists rmux next to tmux, Herdr and Zellij, browses a labelled rmux server (tree, new session, rename, windows, panes, split, zoom), attaches it as a terminal, restores it and opens it from `--mux rmux[:LABEL]`. rmux is admitted from `rmux capabilities --json` and probed with `-N`, so discovery never starts a daemon; it is Limited until Jump To and confirmed Chat input are verified on a real rmux. No defaults changed: tmux commands, defaults and saved workspaces are unchanged.

  </details>
- feat(herdr): follow a Herdr server live and send blocked or done agents to the inbox ([#1876](https://github.com/mihazs/lazysh/pull/1876))

  <details><summary>Details</summary>

  Read a Herdr server's changes from the host companion's `herdr-events` stream while a Herdr view is shown, instead of every 5 seconds, with a polling fallback and a note saying which mode is active (English, Portuguese, Spanish), and turn a Herdr agent that becomes blocked or done into an inbox event with the Herdr pane identity and no command text, deduplicated against the same transition reported by a hook.

  </details>

### Patch Changes

- test(android): drive the Share dialog against a real share service over TLS ([#1920](https://github.com/mihazs/lazysh/pull/1920))

  <details><summary>Details</summary>

  An owned Android runtime case for the optional sharing service (#994, #1738): through the real Share dialog it saves the service origin and management token, uploads an image, lists it in the history, loads and decodes its thumbnail, copies its expiring link and deletes it behind the native confirmation, while the host serves the repository's own `lazysh-share` binary over TLS behind a throwaway root and checks the service's stored bytes, the link and the deletion after each step. Debug builds of the app gain one test-only trust anchor, read from the `LAZYSH_TEST_SHARE_ROOT_PEM` environment variable; release builds compile it out and trust the public roots only, so shipped behaviour is unchanged.

  </details>
- fix(rmux): start sessions, windows and panes in a directory whose name has format or style markers ([#1863](https://github.com/mihazs/lazysh/pull/1863))

  <details><summary>Details</summary>

  The path is encoded as a literal rmux format. tmux behavior and defaults are unchanged.

  </details>
- ci(windows): run the tmux, Zellij and Herdr cases from a Windows client against a Linux host ([#1935](https://github.com/mihazs/lazysh/pull/1935))

  <details><summary>Details</summary>

  Refs #1747, part of #1138. The new `native-windows-linux-host` job (pushes to `main` only, non-blocking until its first `main` pass) starts an Ubuntu WSL 2 host on windows-latest with an unprivileged OpenSSH server, tmux, the pinned Zellij 0.45.1 and the same-run stock Herdr, and runs four external-host cases of the Rust client natively on Windows: version and support discovery, and, per multiplexer, attach, tree and actions. The cases take the host from `LAZYSH_TEST_EXTERNAL_SSH_*` environment variables, so they also run on Linux against `.github/scripts/external-linux-host.sh`. Test and CI only; no defaults change.

  </details>

## 1.97.11

### Patch Changes

- fix(terminal): redraw a native terminal's surface after a scroll or resize ([#2406](https://github.com/mihazs/lazysh/pull/2406))

  <details><summary>Details</summary>

  Part of #1327. The native engine's renderer was only woken by output from the program, so scrolling a native terminal back through its history, returning to the bottom or changing its grid moved the core's viewport but left the drawn surface as it was until the program printed again. A scroll or resize a reader asks for now wakes the renderer like a screen change does. The native engine is still opt-in (Settings, Terminal engine).

  </details>
- feat(terminal): paste into a native terminal session on Android from the keyboard or a hardware keyboard ([#2403](https://github.com/mihazs/lazysh/pull/2403))

  <details><summary>Details</summary>

  On a session using the native terminal engine, the keyboard's clipboard strip, Shift+Insert and Ctrl+Shift+V now paste the clipboard as one paste, so a program that enabled bracketed paste receives it as such, instead of the text arriving as typed. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.97.10

### Patch Changes

- fix(tmux): stop Jump To and Chat input from crashing your tmux server when another client connects ([#2398](https://github.com/mihazs/lazysh/pull/2398))

  <details><summary>Details</summary>

  tmux 3.4 to 3.7c kill the whole server (SIGSEGV, every session lost) when a format walks the clients while a new client has connected but not yet sent its terminal name, and the guards behind Jump To, the display admission and Chat input walked them. The guards now read a client's terminal only after tmux reports that client's session and process, so a command run from another terminal at the same moment no longer takes the server down.

  </details>
- fix(android): stop the app freezing when the screen is recreated ([#2420](https://github.com/mihazs/lazysh/pull/2420))

  <details><summary>Details</summary>

  Rotating the device or changing the theme could hang the app with an "not responding" dialog while the web view still had queued updates. The queue between the app and the web view no longer has a size limit that the main thread could wait on forever.

  </details>
- feat(android): Keep the native terminal engine off while TalkBack or another screen reader is on ([#2392](https://github.com/mihazs/lazysh/pull/2392))

  <details><summary>Details</summary>

  Part of #1329. A new terminal session on Android uses xterm.js, and Settings shows Native as turned off with the reason, while Android reports a screen reader: touch exploration (TalkBack) or an enabled service that speaks or brailles the screen. This used to depend on the in-app Screen reader announcements preference alone. Settings asks again when you return to the app. A session that is already open keeps its engine. Only an explicit Native choice reaches the native engine today, so nothing changes for Auto or xterm.js.

  </details>

## 1.97.9

### Patch Changes

- feat(terminal): open links with a tap on the native terminal engine ([#2393](https://github.com/mihazs/lazysh/pull/2393))

  <details><summary>Details</summary>

  A tap or click on a URL, an OSC 8 hyperlink or a file path in the native terminal engine now asks the engine what is under it and opens it through the same confirmation as xterm.js: a web address is offered to Open or Copy, and a path is opened only when the host confirms the file. A hold still selects, a drag still scrolls or selects, and a program that tracks the mouse keeps its clicks. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>
- feat(terminal): Start on xterm.js when a native session cannot start, and move a native session to xterm.js ([#2386](https://github.com/mihazs/lazysh/pull/2386))

  <details><summary>Details</summary>

  Part of #1342 and #2092. Only an explicit Native choice reaches the native engine today, and nothing changes for Auto or xterm.js. A native session that fails to start now begins on xterm.js and the engine line says why; the failure is remembered on the device, so Auto keeps away from the native engine until lazysh is updated, and choosing Native in Settings tries it again. A native session has a new Workspace tools action, "Switch this session to xterm.js", which carries the screen, cursor and modes over (scrollback is not carried over); a session whose surface cannot be placed switches on its own.

  Not tried on an Android device.

  </details>
- fix(ssh): recover the host-tools connection of Mosh and Eternal Terminal sessions automatically ([#2013](https://github.com/mihazs/lazysh/pull/2013))

  <details><summary>Details</summary>

  Active Mosh and Eternal Terminal sessions now restore their command-only SSH connection when it closes, without replaying interrupted commands. This changes the default recovery behavior; jump hosts, agent forwarding, biometric and unsaved credentials still need manual recovery.

  </details>
- test(ime): commit CJK through a real IBus into the WebKitGTK terminal and the Chat composer ([#1919](https://github.com/mihazs/lazysh/pull/1919))

  <details><summary>Details</summary>

  Add a Linux native GUI case for desktop input methods (#1734, slice 3 of #982): an owned IBus daemon with its Pinyin engine runs under the owned Xvfb display, real X key events type `nihao` and Space into the WebKitGTK terminal, and the owned SSH receiver must hold exactly the committed `你好` bytes once. The same input method then fills the Chat composer draft. The Linux GUI job installs `ibus`, `ibus-gtk3`, `ibus-libpinyin` and `xdotool`. Test infrastructure only; the app is unchanged.

  </details>

## 1.97.8

### Patch Changes

- feat(terminal): let the Android WebView show a native terminal's surface while one is placed ([#2384](https://github.com/mihazs/lazysh/pull/2384))

  <details><summary>Details</summary>

  Part of #1327. On Android the native terminal draws on a surface below the WebView, which painted its own opaque background over it. The WebView is now transparent while at least one native pane is placed and opaque again when none is, so a native pane's surface shows through where the page paints nothing and the page's overlays stay above it. An xterm.js session never places a surface, so nothing changes for it. The native engine is still opt-in (Settings, Terminal engine) and Auto never selects it.

  </details>

## 1.97.7

### Patch Changes

- fix(voice): release the local Parakeet cache lock when its owner closes ([#2012](https://github.com/mihazs/lazysh/pull/2012))

  <details><summary>Details</summary>

  A child process that inherited the lock's descriptor no longer keeps the cache unavailable after its owner exits (#2009).

  </details>
- fix(hooks): read the companion store for hook readiness without creating, changing or deleting its files ([#1944](https://github.com/mihazs/lazysh/pull/1944))

  <details><summary>Details</summary>

  `lazysh-agent hooks status` now opens the event store through a read-only SQLite file system layer, so a status read can no longer create the write-ahead index or delete the log of an empty database, even if another process removes a file while it reads. An unreadable store still reports `notChecked`.

  </details>
- fix(ios): answer a slow Simulator boot, shutdown or reboot as requested instead of DeviceTimeout ([#2002](https://github.com/mihazs/lazysh/pull/2002))

  <details><summary>Details</summary>

  Answer an iOS Simulator boot, shutdown or reboot that `simctl` is still carrying out after ten seconds as requested instead of `DeviceTimeout`, report a reboot whose shutdown is still running as `shutting_down`, report slow iOS discovery as a warning after one retry, and show a note for each answer in the Devices panel. Changed response shape: an iOS reboot can answer `status: "shutting_down"`.

  </details>
- feat(terminal): Report a terminal problem from Settings, the Workspace tools engine line and the engine notice ([#2389](https://github.com/mihazs/lazysh/pull/2389))

  <details><summary>Details</summary>

  Part of #2092. A new "Report a terminal problem" action opens the lazysh issue form in your browser, prefilled with the terminal engine, your Settings choice, the reasons the app recorded for them and the app version. lazysh sends nothing itself: the browser opens the page and you decide whether to submit. Available in English, Portuguese and Spanish.

  </details>

## 1.97.6

### Patch Changes

- feat(terminal): run a Mosh session on the native terminal engine and let the server decide its size ([#2391](https://github.com/mihazs/lazysh/pull/2391))

  <details><summary>Details</summary>

  A Mosh session on the native terminal engine now follows the server's display frames, so the grid is the size Mosh reports and the size of your pane is a request to the server, as on xterm.js. Before this, a Mosh session could not start on the native engine and Auto fell back to SSH. A frame the engine cannot apply ends the session instead of drawing a wrong screen. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.97.5

### Patch Changes

- feat(terminal): clear the selection when you type on the native terminal ([#2375](https://github.com/mihazs/lazysh/pull/2375))

  <details><summary>Details</summary>

  On a session using the native terminal engine, typing, pasting or pressing a key now clears the selection, as it does with xterm.js. The selection handles and the Copy and Select all actions work over the native engine the same way. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.97.4

### Patch Changes

- feat(terminal): Hand a native terminal session's transport back to the WebView without losing bytes ([#2229](https://github.com/mihazs/lazysh/pull/2229))

  <details><summary>Details</summary>

  Part of #1342. With the optional `native-terminal` feature the app has two new commands: `terminal_core_ansi_snapshot` answers with the visible screen, cursor and modes of a native session as bytes a fresh terminal replays, and `terminal_core_release` re-routes the session's output to a new WebView Channel at a chunk boundary and answers with that snapshot, so every byte is applied once and in order. Scrollback is not carried over. Nothing calls the commands yet, so terminal behaviour and defaults do not change.

  </details>

## 1.97.3

No changes in this release.

## 1.97.2

### Patch Changes

- feat(terminal): send wheel reports to mouse-tracking programs on the native terminal ([#2370](https://github.com/mihazs/lazysh/pull/2370))

  <details><summary>Details</summary>

  A finger or wheel scroll over a program that tracks the mouse (for example `less` or `vim` with mouse mode) now sends it wheel reports from the native terminal engine instead of doing nothing, as xterm.js does. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.97.1

### Patch Changes

- fix(herdr): choosing a space, tab or agent waits for a terminal input already in progress ([#2338](https://github.com/mihazs/lazysh/pull/2338))

  <details><summary>Details</summary>

  Tapping a row in the Herdr Spaces or Agents list while a terminal input was being delivered failed with "Herdr terminal input is already in progress" and the focus did not move. The change now waits for that input to finish (up to 10 s) before moving the view; a turn that never ends still reports the busy message.

  </details>
- feat(terminal): type into a native terminal session on Android ([#2339](https://github.com/mihazs/lazysh/pull/2339))

  <details><summary>Details</summary>

  On a build where the native terminal engine is selected, the Android keyboard's editor is created with the session's surface: committed text, special keys and modifiers reach the core once and in order, and the text an input method is still composing is drawn at the cursor until it is committed. Native stays off by default, so nothing changes unless Settings, Terminal engine is set to Native.

  </details>

## 1.97.0

### Minor Changes

- feat(usage): let a host forbid account quota reads ([#1823](https://github.com/mihazs/lazysh/pull/1823))

  <details><summary>Details</summary>

  Let a host forbid account quota reads (#1588, slice of #18). `lazysh-agent usage-collection show` and `usage-collection update --expected-revision R --account-quota-enabled true|false` read and change a new `usage-collection.json` policy beside `settings.json`. With the switch off, `lazysh-agent account-usage` answers a new `disabled` state with no report before it opens a credential, starts a helper or contacts a provider, and the app shows that the host does not allow account usage reads, in English, Portuguese and Spanish, with no percentage. The default is on, so nothing changes for existing hosts; an unreadable policy fails the read closed.

  </details>
- feat(android): native terminal engine selectable in release builds ([#2353](https://github.com/mihazs/lazysh/pull/2353))

  <details><summary>Details</summary>

  Release builds no longer refuse the native terminal surface: Settings > Terminal engine can select Native when the device probe passes. Auto still uses xterm.js, so the default terminal is unchanged, and a build made with `LAZYSH_NATIVE_TERMINAL=off` still refuses it.

  </details>
- feat(notifications): receive remote agent-attention notifications on the desktop ([#1811](https://github.com/mihazs/lazysh/pull/1811))

  <details><summary>Details</summary>

  Receive the relay's remote needs-attention events on the desktop app, from your own Gotify server: an opt-in receiver in Preferences that shows one generic desktop notification per new event while the app runs, with pause and removal.

  </details>
- feat(onboarding): add an animated tour that explains the session gestures on phones ([#1802](https://github.com/mihazs/lazysh/pull/1802))

  <details><summary>Details</summary>

  The first time you open a connected session on a phone, a short tour opens with one step for each edge swipe (the left edge opens the side menu, the bottom edge opens the bottom menu, the right edge switches to the Agent view of a remote session and back) and one for the rule that swipes stay off while you type or edit text, with **Skip**, **Next**, **Done** and progress dots. It is drawn with CSS and SVG, with no video or image file, and loads on first use.

  It opens once per device and again only when a later version changes a gesture, waits while you type, never delays connecting, and never opens on desktop, on the connection list, over another dialog, in screen-reader mode or when every swipe is switched off. A step for a swipe you switched off, or for the side menu while the top bar is on, says where to change that. The steps describe the shipped gestures: the side menu is the full-screen page that does not resize the terminal, Back closes it and the bottom menu, and each working step says how deep the strip is that the swipe starts in (**Swipe zone width**, 40 dp by default, 16 to 96 dp).

  Replay it from **Preferences → Gestures** (under Help, with the same text as plain captions) or **Gesture tour** on the **Connections** tab of the side menu. With reduce motion on, it shows still pictures with an arrow for each swipe. It follows your **Gesture style**: with the handles of Android gesture navigation the finger starts at the handle, and **Gesture style: Off** counts as every swipe switched off. Available in English, Brazilian Portuguese and Spanish. No defaults change.

  </details>
- feat(agents): answer OpenCode permissions and questions through its local service ([#1841](https://github.com/mihazs/lazysh/pull/1841))

  <details><summary>Details</summary>

  Answer OpenCode permission requests and question forms, and stop a turn, from the Agent view through OpenCode's local background service, with the exact request checked again before every answer.

  </details>
- feat(devices): show Devices in a local session for the Android SDK on this computer ([#1858](https://github.com/mihazs/lazysh/pull/1858))

  <details><summary>Details</summary>

  Show Devices in a local session when an Android SDK `adb` (or, on macOS, `xcrun`) is found on this computer. The device commands and the Android and iOS video preview run the host companion as argv on this device, without SSH or a shell, and stop it and the tools it started when the preview stops, the session closes or the app locks. SSH sessions and defaults are unchanged.

  </details>
- feat(usage): add host switches for simulator streaming and port scanning in their own host-features.json ([#1813](https://github.com/mihazs/lazysh/pull/1813))

  <details><summary>Details</summary>

  Add host feature switches in their own `host-features.json`: `lazysh-agent settings features show|update` controls whether `devices ... stream` is allowed (it fails with `SimulatorStreamingDisabled` before any SDK process) and whether the app's port scanning is allowed; the Preview panel reads the port-scan switch before every discovery and says when the host turned it off, and Host companion settings offers both switches with a conflict-safe save. `settings.json` is unchanged, so an older companion keeps working. Changed default: the Preview panel now remembers the HTTP check and the automatic refresh for each saved host instead of resetting them on every visit.

  </details>
- feat(usage): show the host usage collector on the usage page ([#1823](https://github.com/mihazs/lazysh/pull/1823))

  <details><summary>Details</summary>

  Show the host's background usage collector on the usage page of a remote session (#1588): whether it is on, its timer, the last run and the age of every recorded sample against the host's clock, with unknown and stale labels, in English, Portuguese and Spanish. Read only; an older companion shows an update message.

  </details>

### Patch Changes

- feat(agents): let the Agent view take the whole window, with one tap back ([#2325](https://github.com/mihazs/lazysh/pull/2325))

  <details><summary>Details</summary>

  A new Full window option in the Agent view options menu hides the app header, session tabs and footer so the conversation and composer fill the screen, below the status bar and above the navigation bar. The terminal keeps running underneath. The choice is remembered on this device, and Back leaves full window before it leaves the Agent view.

  </details>
- ci(android): keep the app's thread dump and ANR traces and the tmux server's own log for a failed Android run ([#2346](https://github.com/mihazs/lazysh/pull/2346))

  <details><summary>Details</summary>

  A blocked case or a tmux server that exits uncleanly left no trace of where it stopped. A failed run now captures the app's thread dump and ANR traces into the system diagnostics, and the tmux fixture's server logs into the tmux results. CI only. No user-visible behaviour changes.

  </details>
- test(android): wait until the staged QR fixture's MediaStore row stops changing before the picker opens ([#2342](https://github.com/mihazs/lazysh/pull/2342))

  <details><summary>Details</summary>

  The QR picker case failed intermittently with "The QR image could not be decoded": the page's own read of the chosen file rejected with NotReadableError, which Chromium raises when a file's size or modification time changed after it was chosen, and MediaProvider rewrites a published file's row after it leaves pending. The case now waits for the row to stay unchanged first, and a failure still reports the page's read and decode outcomes. Test only. No user-visible behaviour changes.

  A case that blocks now fails after 7 minutes (runner argument `timeout_msec`, was 15), because once one case wedges the app every later case waits out its own limit.

  If the page's read of the chosen image is refused once with NotReadableError, which Chromium raises when the file changed after it was chosen, the case chooses the image again once and still requires the decoded preview.

  </details>

## 1.96.0

### Minor Changes

- feat(multiplexers): close, rename and resize tmux panes and close sessions from the Workspaces panel ([#1990](https://github.com/mihazs/lazysh/pull/1990))

  <details><summary>Details</summary>

  Each pane row shows its size and title and gains Rename, four divider arrows and Close, and each session gains Close session. Closing asks first with a confirmation that names the pane or session and sends one exact-id command only when confirmed. tmux reuses `$0` and `%0` after a server restart, so these four actions carry the identity of the tmux server the list was read from and tmux refuses them on a replaced server instead of acting on its same-numbered pane (#2044). No defaults change.

  </details>
- feat: Show Codex's permission requests in the Agent view dock on tmux ([#1965](https://github.com/mihazs/lazysh/pull/1965))

  <details><summary>Details</summary>

  The dock lists a `PermissionRequest` hook request of the Codex agent in the pane, for the session and pane its report names, and answers it with Allow, Deny or Deny with a message, re-checking the agent, session and pane right before the decision is sent. A Codex request lists no suggested permission updates. Nothing changes unless the Codex approval hook fragment is installed.

  </details>
- feat(zellij): reattach saved Zellij sessions on reconnect and restore without creating or resurrecting them ([#1978](https://github.com/mihazs/lazysh/pull/1978))

  <details><summary>Details</summary>

  Changed default: a lost Zellij tab now reconnects to the same session and **Restore previous workspace** reopens saved Zellij sessions, as it does for tmux and Herdr (#1145, part of #1138); before, restore skipped Zellij and a reconnect gave a plain host shell. The reattach runs `zellij attach <name>` without `--create` after the full session listing shows the name with a running server, so a session that no longer exists (a host restart, a kill) or that is only a serialized exited session fails with a message instead of starting an empty or resurrected one (#2047). Zellij has no attach that refuses to resurrect, so a session that exits between the listing and the attach can still be resurrected. Attaching from Sessions still creates a new session.

  </details>
- feat(zellij): Jump To lists the tabs of the attached session with one current row ([#1980](https://github.com/mihazs/lazysh/pull/1980))

  <details><summary>Details</summary>

  A terminal attached to a Zellij 0.45.1 session now offers **Jump To** with the session's tabs, numbered from 1; choosing a tab switches to it by its stable id (`go-to-tab-by-id`), in the same list, accordion and grid layouts as tmux (#1145, part of #1138). Zellij cannot address a client from the command line, so exactly one **Current** row shows and a jump is allowed only while this terminal is the one client attached to the session (#2046); with another client attached the tabs are listed without a current row and without a jump, because the jump could move that client instead. Zellij 0.44.x, which the version gate marks without the `tree` capability, shows no Jump To. Panes are not destinations.

  </details>

### Patch Changes

- feat(agents): switch between live agents from the Agent view header in one tap ([#2324](https://github.com/mihazs/lazysh/pull/2324))

  <details><summary>Details</summary>

  Under Herdr the Agent view header shows the current agent with its status and opens a list of the live agents with their state. One tap, or Ctrl/Cmd+Shift+L, switches: the terminal follows that agent's pane and its composer shows.

  </details>
- build: Build libghostty-vt against the iPhoneOS and iPhoneSimulator SDKs and test the terminal core for iOS in a… ([#2139](https://github.com/mihazs/lazysh/pull/2139))

  <details><summary>Details</summary>

  Build libghostty-vt against the iPhoneOS and iPhoneSimulator SDKs and test the terminal core for iOS in a new report-only `terminal-ios` CI job on pushes to `main`: the runtime's tests are linked for `aarch64-apple-ios` and every test runs inside a booted iOS simulator for `aarch64-apple-ios-sim`, so a break that only shows on iOS no longer waits for a native surface to be written. The core is not wired into the app yet: no behaviour changes for users.

  </details>
- feat(android): draw the native session on the surface host through a JNI renderer client ([#2275](https://github.com/mihazs/lazysh/pull/2275))

  <details><summary>Details</summary>

  The Android surface host now hands each surface to the Rust renderer host through JNI, which draws the session's native core with wgpu and re-attaches it from a snapshot after stop and start, falling back to the pane background when it cannot draw. Only builds with the native terminal feature have the renderer; nothing selects the native engine yet, so terminal behaviour and defaults do not change.

  </details>
- refactor(terminal): reuse one native surface look for the Linux and Android hosts ([#2356](https://github.com/mihazs/lazysh/pull/2356))

  <details><summary>Details</summary>

  The Linux surface host and the platform-neutral pane bookkeeping each built the same font and theme; both now use one function. No behaviour change.

  </details>
- feat(browser): add the address bar, tab list and navigation controls to the host browser prototype ([#1993](https://github.com/mihazs/lazysh/pull/1993))

  <details><summary>Details</summary>

  Add the host browser's address bar, tab list, back, forward, reload and stop, page dialogs and denied-download and file-chooser notices as client components, driven in the developer-only prototype viewer and covered by a real-Chromium test. Typed addresses open only `http`, `https` and `about:blank`; the controls are not in the app until the host browser view ships and change no default.

  </details>

## 1.95.7

### Patch Changes

- feat(terminal): run a session on the native data path when the registry picks native ([#2274](https://github.com/mihazs/lazysh/pull/2274))

  <details><summary>Details</summary>

  When the terminal engine registry selects native, the session's transport (SSH, Eternal Terminal, multiplexer attach or local terminal) now starts on the native core's own channel, so its output is parsed in Rust and never passes through JavaScript, no output credit is returned from the WebView, and closing the session closes the core. A Mosh session is not supported on native yet. Native stays off by default (it is never picked automatically), so nothing changes unless Settings, Terminal engine is set to Native on a build that has the core.

  </details>
- build(android): compile and package the native terminal engine in the Google release APK ([#2317](https://github.com/mihazs/lazysh/pull/2317))

  <details><summary>Details</summary>

  The Google arm64 release APK is now built with the `native-terminal` feature, so the native terminal engine (libghostty-vt and the wgpu renderer) ships inside it. Nothing changes for users yet: release builds still refuse the native surface and Auto keeps using xterm.js, so the default terminal is the same.

  </details>

## 1.95.6

### Patch Changes

- test(android): retry the Zellij fixture's tab readback when the command fails ([#2320](https://github.com/mihazs/lazysh/pull/2320))

  <details><summary>Details</summary>

  The first readback after the session starts could exit 1 under load and fail the whole case. A failing command is now retried like an unreadable answer; one that keeps failing still surfaces its own error. Test only. No user-visible behaviour changes.

  </details>

## 1.95.5

### Patch Changes

- fix(agents): choosing another agent in the Agent view now focuses its terminal pane and shows its composer ([#2301](https://github.com/mihazs/lazysh/pull/2301))

  <details><summary>Details</summary>

  Switching agent from the Agent view's live list moves the Herdr focus to that agent's pane, so the terminal follows and the composer for the newly shown agent appears instead of "Not this pane". Picking an agent or session in the left menu while the Agent view is shown keeps the Agent view open.

  </details>

## 1.95.4

### Patch Changes

- build(ci): provision Zig and the Ghostty archives through one composite action ([#2307](https://github.com/mihazs/lazysh/pull/2307))

  <details><summary>Details</summary>

  The checksum-verified Zig 0.16.0 and the admitted libghostty-vt archives are set up by a single `ghostty-zig` composite action instead of copied workflow steps, so the Android release build can use the same provisioning. CI behaviour is unchanged and nothing changes for users.

  </details>

## 1.95.3

### Patch Changes

- test(android): collapse the notification shade and system dialogs before a case and when the window loses focus ([#2310](https://github.com/mihazs/lazysh/pull/2310))

  <details><summary>Details</summary>

  Back sent while the notification shade was still expanding left it open, so the app window never regained focus and every later owned SSH case failed with "Native workspace not ready". The cases now collapse the shade through the shell. Test only. No user-visible behaviour changes.

  An instrumented case that blocks now fails after 15 minutes (runner argument `timeout_msec`) instead of holding the job until its 75 minute limit.

  </details>

## 1.95.2

### Patch Changes

- feat(terminal): add a build-time kill switch that keeps every session on xterm.js ([#2154](https://github.com/mihazs/lazysh/pull/2154))

  <details><summary>Details</summary>

  A build made with `LAZYSH_NATIVE_TERMINAL=off` (read by the client build and by the Tauri build script, so one variable sets both) never selects, probes or creates the native backend whatever the saved engine choice or the developer override says, records `disabled in this build` as the reason with its translation in English, Brazilian Portuguese and Spanish, leaves Native out of the list the Settings choice will show, and leaves the native core out of the app even when it is compiled in. Any other value than `on` or `off` fails the build. Part of #1342 and #1302. No default changes: release builds do not set the variable, so nothing changes for users.

  </details>

## 1.95.1

### Patch Changes

- test(android): make the QR fixture the only image the Photo Picker can list ([#2305](https://github.com/mihazs/lazysh/pull/2305))

  <details><summary>Details</summary>

  The Photo Picker's order put another image first on most runs, so the QR case failed to decode it. The case now removes the other indexed images before staging its fixture. Test only. No user-visible behaviour changes.

  </details>

## 1.95.0

### Minor Changes

- feat(terminal): hide the gesture indicator lines by default and add a setting to show them ([#2303](https://github.com/mihazs/lazysh/pull/2303))

  <details><summary>Details</summary>

  The thin lines that mark the edge-gesture handles are now hidden. The handles and gestures work as before; turn on Settings > Input > Terminal touch gestures > Show gesture lines to draw them again.

  </details>

### Patch Changes

- fix(terminal): Long-press a URL selects and copies the whole address, however it wraps ([#2295](https://github.com/mihazs/lazysh/pull/2295))

  <details><summary>Details</summary>

  A URL that wraps over several terminal rows, or that an agent prints hard-wrapped inside a box, was copied cut at the row end or with line breaks, borders and spaces in it, so the pasted address was broken. Long-pressing any part of a URL now selects all of it and Copy puts exactly the URL on the clipboard.

  </details>

## 1.94.0

### Minor Changes

- feat(multiplexers): read the pane's scrollback from tmux, Zellij and Herdr in the Sessions panel ([#1994](https://github.com/mihazs/lazysh/pull/1994))

  <details><summary>Details</summary>

  Read the scrollback of the pane you are viewing from the multiplexer on the host. A new **Pane history** section in the Sessions panel of an attached tmux, Zellij or Herdr terminal fetches the history from the multiplexer itself (tmux `capture-pane`, Zellij `dump-screen --full`, Herdr `pane read`), so it no longer depends on the terminal's own buffer or on tmux copy mode, and shows it read-only with a line search and **Copy these lines**. It keeps the newest 20,000 lines or 2 MiB and says when older output was left out; Herdr serves at most its newest 1,000 lines. New command `multiplexer_history`; the capability record's `history` entry is missing for Zellij older than 0.45 and for Herdr outside 0.9.3 to 0.9.5. No defaults change.

  </details>

## 1.93.9

### Patch Changes

- feat(terminal): select text with the pointer on the native terminal adapter ([#2291](https://github.com/mihazs/lazysh/pull/2291))

  <details><summary>Details</summary>

  A mouse drag, a double click (word), a triple click (line), shift-click and a touch long press now select on the native adapter's anchor. The native engine stays opt-in; xterm.js remains the default.

  </details>

## 1.93.8

### Patch Changes

- test(android): pick the QR fixture first in the Photo Picker and tap the Chat composer where it is not covered ([#2286](https://github.com/mihazs/lazysh/pull/2286))

  <details><summary>Details</summary>

  The QR picker case could choose another image, so the page failed to decode it, and the Chat composer CJK step tapped the centre of a composer that the phone's key bar covered. Test only. No user-visible behaviour changes.

  </details>

## 1.93.7

### Patch Changes

- fix(zellij): list no sessions as an empty list instead of a command error ([#1979](https://github.com/mihazs/lazysh/pull/1979))

  <details><summary>Details</summary>

  Fix **Sessions** showing a command error for a host that has Zellij but no session (#1145). Zellij prints "No active zellij sessions found." and exits 1 when none is left, which lazysh read as a failure; the list now says "No running zellij sessions." and offers to create one. The same listing, which also names exited sessions Zellij can resurrect, is used before a saved Zellij entry attaches. Any other failure, such as Zellij missing from the host, is still an error.

  </details>

## 1.93.6

### Patch Changes

- test(android): read the system clipboard after Copy of a terminal selection ([#1989](https://github.com/mihazs/lazysh/pull/1989))

  <details><summary>Details</summary>

  Add an Android instrumentation case that long-presses a word in an owned SSH terminal, taps Copy in the selection actions and reads the system `ClipboardManager`, which must hold exactly that word and must not hold it before Copy. Test coverage only; no app behaviour changes.

  </details>

## 1.93.5

### Patch Changes

- feat(terminal): Take the word under a touch and select all from the native core ([#2287](https://github.com/mihazs/lazysh/pull/2287))

  <details><summary>Details</summary>

  Part of #1334. The native adapter asks the core for the word under a cell and for the whole buffer, so a double tap or Select all covers wrapped lines, wide characters and scrollback outside the adapter's window of rows. No released build can select the native engine, so terminal behaviour and defaults do not change and xterm.js stays the only engine a user can run.

  </details>

## 1.93.4

### Patch Changes

- test(android): prove the stock Herdr display restores only on click after a force-stop and relaunch ([#1976](https://github.com/mihazs/lazysh/pull/1976))

  <details><summary>Details</summary>

  Verify through the real Android app that a force-stopped and relaunched app offers "Restore previous workspace" only on click and then reattaches the same stock Herdr display with the saved credential. The owned stock Herdr job runs it as two instrumentation processes with a host force-stop between them and checks the receiver's bytes are the ones typed before it.

  </details>
- test(android): prove the tmux pane restores only on click after a force-stop and relaunch ([#1976](https://github.com/mihazs/lazysh/pull/1976))

  <details><summary>Details</summary>

  Verify through the real Android app that a force-stopped and relaunched app offers "Restore previous workspace" only on click and then reattaches the same tmux pane with the saved credential. The owned tmux job runs it as two instrumentation processes with a host force-stop between them.

  </details>

## 1.93.3

### Patch Changes

- fix(agent-view): keep Send, Stage and Stop usable while a touch keyboard holds an open composition ([#1982](https://github.com/mihazs/lazysh/pull/1982))

  <details><summary>Details</summary>

  Fix the Agent view's Send and Stop buttons staying disabled while a touch keyboard keeps the last word of the draft as an open composition (#1840). Seen on an Android 13 WebView (Waydroid, LatinIME) in 3 of about 12 runs: after a paste the field got `compositionstart` and `compositionupdate` but never `compositionend`, so both buttons were disabled with the draft intact and no message. The buttons now stay enabled; tapping Send, Stage in terminal or Stop first leaves the field, which ends the composition as a tap elsewhere does, then acts on the committed draft once. Enter on a hardware keyboard is still ignored while composing. Not yet checked on a physical phone with Gboard or SwiftKey, so #1840 stays open for that check; no defaults change.

  </details>

## 1.93.2

### Patch Changes

- feat(terminal): Serve selection text, search, word and line lookups from the native core and draw the selection ([#2228](https://github.com/mihazs/lazysh/pull/2228))

  <details><summary>Details</summary>

  Part of #1320 and #1302. The app has a command for each question about a native terminal's text (selected text, search, the word at a cell, the line at a row, the whole buffer and the screen) and one that hands the selection to the session, where the renderer host draws its visible part. The native adapter asks the core for the selected text and for the find box's search, so both cover the whole scrollback, wrapped lines and wide characters; OSC 52 writes reach the consent panel through the core's policy with the same 64 KiB bound. No released build can select the native engine, so terminal behaviour and defaults do not change and xterm.js stays the only engine a user can run.

  </details>

## 1.93.1

### Patch Changes

- test(terminal): run the native core test on Waydroid with an owned SSH fixture, thaw the guest and record failure details ([#2282](https://github.com/mihazs/lazysh/pull/2282))

## 1.93.0

### Minor Changes

- feat(notifications): add the nested-agent and unlocked-desktop switches to the host settings panel ([#1972](https://github.com/mihazs/lazysh/pull/1972))

  <details><summary>Details</summary>

  Add the two notification switches to the host settings panel: **Do not notify for nested agents** and **Do not notify while this desktop is unlocked**, in their own form with their own revision and **Save notification switches** button, so saving them never changes the three host switches. Both are off by default; nothing changes until you turn one on. They read and save the companion's `settings notifications` setting and appear only for a companion that answers it; an older companion shows an update message. The panel says that the unlocked-desktop switch works on Linux hosts only (any other host always notifies) and that the nested-agent switch relies on process ancestry on Linux and macOS and on `LAZYSH_PARENT_SESSION_ID` on every host. The strings are in English, Portuguese (Brazil) and Spanish.

  </details>

### Patch Changes

- feat(agents): send a dialog's keys only after the host reads the pane again and finds that dialog once ([#1968](https://github.com/mihazs/lazysh/pull/1968))

  <details><summary>Details</summary>

  Answer an agent's list dialog from the Agent view only after the host reads the pane again: each arrow, Enter and dialog Cancel now carries the rows of the dialog the card was read from, and the app sends no key unless the pane, captured right before it, still shows exactly that dialog once. A dialog answered at the terminal first, replaced by another prompt in the same pane, drawn twice or gone gets nothing and the card says the dialog changed; the connection stays usable. The fresh capture is tmux's: a pane followed through Herdr or Zellij is answered after their own destination check, as before.

  </details>
- test(zellij): drive the Zellij shortcut panel against a real session in the Linux GUI ([#1991](https://github.com/mihazs/lazysh/pull/1991))

  <details><summary>Details</summary>

  Add a Linux native GUI case that attaches a real Zellij 0.45.1 session over owned OpenSSH, drives the Zellij shortcut panel (create tab, previous and next tab, quick tab) and asserts each tab change on the host, and checks that a Zellij-attached tab offers no Jump To. The SSH test fixture gained a pinned-Zellij option and the native Linux CI job installs the pinned Zellij before the GUI step. Test infrastructure only; no product change.

  </details>
- test(android): choose the QR fixture in the Photo Picker that API 36 opens for image inputs ([#2276](https://github.com/mihazs/lazysh/pull/2276))

  <details><summary>Details</summary>

  The QR picker case looked for the fixture by file name, but an image input opens the Photo Picker, which names no file. The case now takes the newest tile. Test only. No user-visible behaviour changes.

  </details>

## 1.92.3

### Patch Changes

- fix(agents): show what the agent said in a long turn and fill the Agent view with earlier messages ([#2261](https://github.com/mihazs/lazysh/pull/2261))

  <details><summary>Details</summary>

  The Agent view folded everything between a prompt and its closing answer into one row, so a session that worked for hours on one prompt was two rows ("Thought for…", "Ran 83 commands") and loading earlier messages only made the count larger. What the agent says between its tool calls is now shown as messages, with the work between them folded. When the newest page does not fill the view, earlier pages are read until it does, and the view stays at the newest message.

  </details>

## 1.92.2

### Patch Changes

- test(terminal): record the first Waydroid lane run of the native core, which stops at the missing owned SSH fixture ([#2278](https://github.com/mihazs/lazysh/pull/2278))

## 1.92.1

### Patch Changes

- ci(android): upload the x86_64 debug and androidTest APKs for the Waydroid lane ([#2277](https://github.com/mihazs/lazysh/pull/2277))

  <details><summary>Details</summary>

  The `native-android-terminal-core` job now uploads `lazysh-android-debug-x86_64` (7 days) with the x86_64 debug APK and the instrumentation APK it already builds, so the Waydroid lane can install them with `--apk`. Nothing changes for users or in what the job builds.

  </details>
- feat(linux): draw a native terminal session on the Wayland subsurface with wgpu, native builds only ([#2272](https://github.com/mihazs/lazysh/pull/2272))

  <details><summary>Details</summary>

  In builds with the `native-terminal` feature, which no release enables, a session that has a native core is drawn on its Wayland subsurface by the renderer host: GDK's display and the subsurface go to wgpu as raw handles, and the swapchain follows the pane's anchor and the window's scale. Released builds are unchanged: the terminal stays xterm.js.

  </details>

## 1.92.0

### Minor Changes

- feat(settings): add the Terminal engine control with Auto, Native and xterm.js to Settings ([#2197](https://github.com/mihazs/lazysh/pull/2197))

  <details><summary>Details</summary>

  Settings, Terminal and accessibility, now has a Terminal engine choice on every platform (#2092, part of #1302): Auto, Native or xterm.js, in English, Brazilian Portuguese and Spanish, reachable with the keyboard like the other choices there. It sets the engine of sessions you open from now on; a session that is already open keeps its engine. The choice is stored on this device only and is never part of encrypted sync. Native is never hidden: while the engine registry refuses it (this platform has no native surface yet or its probe fails, or a screen reader is active and the native engine cannot be read by it) Native is disabled and Settings shows the registry's reason beside it. No release build passes the native probe yet, so Native is disabled everywhere, Auto still uses xterm.js and nothing changes for users; no default changes.

  </details>

### Patch Changes

- feat(terminal): add the typed-input editor for native terminal sessions on desktop and iOS ([#2161](https://github.com/mihazs/lazysh/pull/2161))

  <details><summary>Details</summary>

  First slice of #1334: a hidden text field in the terminal's container that takes keys, input-method composition and paste. Keys go to the core as DOM-shaped key inputs after the platform rules for Option and AltGr; Shift+PageUp and Shift+PageDown scroll the history by a page and are not sent to the program, as with xterm.js; composition shows its preedit at the cursor and commits once whichever order the browser fires its events in; a paste is bracketed for a program that asked for it. Android keeps its native input connection and gets no editor. No release build selects the native terminal, so xterm.js stays the default and nothing changes for users.

  </details>
- feat(terminal): find web addresses, file paths and hyperlinks in the shared terminal core ([#2198](https://github.com/mihazs/lazysh/pull/2198))

  <details><summary>Details</summary>

  Part of #1320 and #1302. The shared Rust terminal core can now find the web addresses (URLs) and host file paths on a row of its screen or scrollback, including those a program wrapped over several rows or broke at a box border, and read the hyperlinks (OSC 8) an application draws. On 33 shared screens it returns the same addresses, paths, line and column numbers and cell ranges as the existing xterm.js link code. The core is not wired into the app and xterm.js stays the only engine and the default, so terminal behaviour does not change and no defaults change.

  </details>
- test(android): run the real terminal core inside the app on the CI emulator ([#2147](https://github.com/mihazs/lazysh/pull/2147))

  <details><summary>Details</summary>

  A new `native-android-terminal-core` job builds the app with the optional `native-terminal` feature for arm64 (compiled and linked) and x86_64 and prints the size of each library, and an instrumentation case opens a core through the renderer's IPC, connects to an owned OpenSSH and reads back the shell's output with `terminal_core_text` on the CI emulator. The same harness runs against the Waydroid guest once its session can start. The feature stays off in every release build, so the app, its settings and its defaults are unchanged and nothing changes for users.

  </details>
- test(ntfy): record what the Android app did with each pushed challenge when confirmation times out ([#1966](https://github.com/mihazs/lazysh/pull/1966))

  <details><summary>Details</summary>

  Count in memory what the Android app does with each pushed ntfy challenge message and retain only those closed counts in the failure receipt when the unchanged 15-second challenge confirmation fails. This separates a message the distributor never delivered from one the app dropped; it is diagnostic evidence, not a confirmation or delivery fix.

  </details>
- feat(terminal): give the native core the app's colours and the Mosh canonical-frame mode at session open ([#2160](https://github.com/mihazs/lazysh/pull/2160))

  <details><summary>Details</summary>

  Give the native terminal core the app's colours and the Mosh canonical-frame mode when a session opens: `terminal_core_open` takes an optional config with the app's terminal theme and `canonicalFrames`, and `terminal_core_theme` changes the colours of a running session, so a program that asks the core for its colours hears the theme the user chose and a theme change answers the next query. The client's bridge passes the theme when it opens a core and sends a changed theme. Nothing registers the native engine yet, so terminal behaviour and defaults do not change; xterm.js stays the only engine.

  </details>

## 1.91.4

### Patch Changes

- feat(linux): place a native terminal surface below the web view on Wayland, in builds with the native terminal only ([#2262](https://github.com/mihazs/lazysh/pull/2262))

  <details><summary>Details</summary>

  Builds with the `native-terminal` feature, which no release enables, get a Linux surface host: the three surface commands place a Wayland subsurface of the app window below a transparent web view at the pane's anchor, and the device probe refuses native on X11 and Xwayland with the display named. The surface shows the pane background; no renderer draws on it yet. Released builds are unchanged: their window stays opaque and the terminal stays xterm.js.

  </details>

## 1.91.3

### Patch Changes

- test(terminal): stop the daemons a program test starts when the test ends ([#2269](https://github.com/mihazs/lazysh/pull/2269))

## 1.91.2

### Patch Changes

- ci(checks): skip the OSC 52 clipboard step when its Playwright install was skipped ([#2247](https://github.com/mihazs/lazysh/pull/2247))

  <details><summary>Details</summary>

  In the `native-linux-runtimes` job the OSC 52 clipboard step ran after any earlier failure, but the Playwright install steps before it did not, so it failed with "Executable doesn't exist" and added a misleading second failure to the job. It now runs only when the Chromium install succeeded. An earlier failure still fails the job. CI only; the app is unchanged.

  </details>
- feat(accessibility): mirror a native terminal session's rows for a screen reader while Screen reader mode is on ([#2241](https://github.com/mihazs/lazysh/pull/2241))

  <details><summary>Details</summary>

  A session on the native engine has no text a screen reader can reach, so while Screen reader mode is on the terminal pane now mirrors its visible rows into a hidden list with a polite, bounded log of new output, and the session reports itself accessible only while that mirror is mounted. Nothing changes for users in this release: a session started with Screen reader mode on still gets xterm.js, native stays a developer-only choice, and no default changes.

  </details>
- test(android): choose the theme QR image in the real system file picker and check its decoded preview ([#1931](https://github.com/mihazs/lazysh/pull/1931))

  <details><summary>Details</summary>

  Select the owned theme QR PNG through the real Android system file picker from the QR image fallback input and verify the decoded preview appears without applying preferences. Test and documentation only. No user-visible behaviour changes.

  </details>
- feat(herdr): keep the managed Herdr build from replacing itself with a stock release ([#1934](https://github.com/mihazs/lazysh/pull/1934))

  <details><summary>Details</summary>

  In the optional `lazysh-managed` guarded Herdr build, `herdr update`, the self-update behind `herdr channel set` and the background update check refuse or never run, with the reason that updates arrive only through lazysh. The Herdr native job proves on the real built binary that none of them downloads or replaces anything. Default Herdr builds and every shipped default are unchanged.

  </details>
- feat(terminal): Draw real text in the native terminal renderer, with font fallback and correct cell widths ([#2224](https://github.com/mihazs/lazysh/pull/2224))

  <details><summary>Details</summary>

  Closes #1325, part of #1302. The wgpu renderer of the native terminal engine now draws glyphs from fonts instead of placeholder patterns: each grapheme cluster is shaped on its own with `swash` (pure Rust), takes the first family of the font list that covers it (a color face for emoji) and is fitted to the one or two cells the terminal core gave it, so CJK, combining marks, ZWJ emoji, flags and keycaps do not move the grid. Bold and italic use the family's own faces and are synthesized when it has none; color emoji have their own atlas. With the optional `native-terminal` feature the renderer host draws with the fonts installed on the machine for the Preferences font list and size (Android and Linux font directories), the platform's monospace font for `monospace`, one CJK and one emoji font, and a bundled subset of DejaVu Sans Mono when nothing else is installed. Fonts imported in Preferences are not drawn by the native engine yet (#2223). Nothing attaches the host and no released build enables the feature, so terminal behaviour and defaults do not change and xterm.js stays the only engine a user can run.

  </details>
- ci(herdr): build the managed Herdr as a release-profile executable and state its libc floor ([#1932](https://github.com/mihazs/lazysh/pull/1932))

  <details><summary>Details</summary>

  The Herdr native job builds the optional managed Herdr derivative as a release-profile Linux x86-64 executable, runs the owned real-server acceptance against those exact bytes, fails when the executable needs a glibc above the documented 2.35 floor, and retains it with a receipt binding the source commit, original manifest digest, feature set, toolchains and SHA-256. Nothing is published and no platform support is claimed yet.

  </details>

## 1.91.1

### Patch Changes

- change: Probe whether a native surface can sit below the transparent web view on macOS (#1333) ([#2152](https://github.com/mihazs/lazysh/pull/2152))

  <details><summary>Details</summary>

  Probe whether a native surface can sit below the transparent web view on macOS (#1333): a standalone test host builds the real tao and wry window, puts a `CAMetalLayer` view below the `WKWebView` inside wry's `WryWebViewParent`, and a macOS CI job reads the window back from the window server to judge placement, DOM overlap, resize and recreate at 1x and 2x. Test infrastructure only; the app is unchanged and xterm.js stays the terminal on macOS.

  </details>
- build: Build and test the shared terminal core and its wgpu renderer on Windows (#1332, part of #1302) ([#2127](https://github.com/mihazs/lazysh/pull/2127))

  <details><summary>Details</summary>

  Build and test the shared terminal core and its wgpu renderer on Windows (#1332, part of #1302): a `terminal-windows` CI job on `windows-latest` compiles libghostty-vt with Zig 0.16.0 for `x86_64-pc-windows-msvc` against the runner's MSVC and Windows SDK headers (`LIBGHOSTTY_VT_WINDOWS_LIBC`), runs the runtime crate's tests, and runs the renderer crate's tests on Direct3D 12 with the WARP software adapter. Build and CI only; the app does not use the core yet, no Windows surface exists, and xterm.js stays the only engine.

  </details>

## 1.91.0

### Minor Changes

- feat(hooks): install, update and remove Kimi Code 2.4 approval hooks from Agent hook setup ([#1947](https://github.com/mihazs/lazysh/pull/1947))

  <details><summary>Details</summary>

  **Agent hook setup** lists Kimi Code (`KIMI_CODE_HOME`, otherwise `~/.kimi-code`) and installs three `[[hooks]]` entries (`PermissionRequest`, `PermissionResult`, `SessionEnd`, five seconds) as an owned block at the very end of the profile's existing `config.toml`. Every earlier byte, including comments, secrets, CRLF line endings, foreign hooks and the file mode, is kept; a UTF-8 BOM is refused unchanged because Kimi Code 2.4.1 rejects it. The result is validated as TOML before it is written, a missing `config.toml` is refused instead of created, and update or remove act only on that exact end-of-file block (an edit after it, a moved block or an inline `hooks` setting is a conflict, never a rewrite). It needs the updated host companion: the app asks for discovery schema 4 first and falls back to 3 and 2 for older companions, which keep Kimi manual, as do the legacy Kimi CLI 1.52 profile and custom config paths. No default changes. A one-off run of the official Kimi Code 2.4.1 `kimi doctor` accepted the result; macOS, Windows and a real authenticated Kimi session were not exercised.

  </details>
- feat(herdr): add the explicit install and removal of the optional managed Herdr over SSH ([#1941](https://github.com/mihazs/lazysh/pull/1941))

  <details><summary>Details</summary>

  A collapsed **Managed Herdr on this host** section in the Multiplexer workspaces panel with **Install** and **Remove**. Install uploads the verified release file for the host's own platform, has the host check its size, digest and CPU and refuse a stale plan, an unsafe destination or an executable that does not run, and publishes it as `<data>/lazysh/herdr/lazysh-herdr` by one rename; removal deletes only that file. The system Herdr, its configuration, running servers and sessions are never touched. The release set lists no managed Herdr yet, so the install stops with a clear message until it is published; no release or platform support is claimed.

  </details>
- feat(hooks): list the seven readiness steps of an agent in the Agent hook setup panel ([#1945](https://github.com/mihazs/lazysh/pull/1945))

  <details><summary>Details</summary>

  List seven readiness steps in the Agent hook setup panel after Inspect setup (companion, hook files, provider reload, provider trust, lifecycle event received on this host, pane, remote delivery), in English, Portuguese and Spanish. Configured hooks with no recorded event show a hint; an older companion's status reads as not checked.

  </details>

### Patch Changes

- feat(herdr): run every native Herdr call on the one Herdr a connection captured, nothing changes for users yet ([#1942](https://github.com/mihazs/lazysh/pull/1942))

  <details><summary>Details</summary>

  Make every native Herdr call run one Herdr that the connection captured once: the host's own `herdr` or the optional managed derivative at its fixed path `~/.local/libexec/lazysh-herdr/herdr`. Discovery, the session list, the tree and its actions, workspace creation, SSH and Mosh attachment, the guard's capability check and RPCs, and the display's owning actor all use the captured choice; a different second choice is refused, a missing or untrusted managed file never falls back to the host's own Herdr, and the choice is a closed name, never a path or command. Nothing installs the managed Herdr and the app offers no choice yet, so behaviour and defaults are unchanged.

  </details>
- change: Refuse a companion release response when its version differs from the requested update version ([#1948](https://github.com/mihazs/lazysh/pull/1948))
- test: Verify theme import by QR image file and by an OS `lazysh://` link in the Linux native GUI suite ([#1890](https://github.com/mihazs/lazysh/pull/1890))

  <details><summary>Details</summary>

  No user-visible behaviour changes.

  </details>
- test(android): cover pinch zoom and two-finger window swipes on a real tmux session ([#1887](https://github.com/mihazs/lazysh/pull/1887))

  <details><summary>Details</summary>

  Extend the Android tmux acceptance case with real two-finger gestures: a pinch out and a pinch in on the attached tmux display zoom and unzoom the pane the split added, and a two-finger swipe left and right select the next and the previous window. The host reads the active window and `#{window_zoomed_flag}` back from the tmux server and requires them to change in exactly that order. Test-only; no behaviour changes.

  </details>
- change: Generate and check the redistribution notice inventory of the optional managed Herdr derivative in the Herdr… ([#1936](https://github.com/mihazs/lazysh/pull/1936))

  <details><summary>Details</summary>

  Generate and check the redistribution notice inventory of the optional managed Herdr derivative in the Herdr native job: every Cargo package and Zig package the Linux x86-64 managed build resolves, with version, source URL, license and license texts, the modified upstream files with their change notices, the original manifest digest and the lazysh files with their licenses. The job fails when a package has no recorded license, a license nobody reviewed, or no license text, and retains `notices.json` and `NOTICES.txt` as a CI artifact. The audit result is recorded in `PROVENANCE.md`. Nothing is published and no platform support is claimed.

  </details>
- test(herdr): accept the managed Herdr beside a stock server of the same session name ([#1937](https://github.com/mihazs/lazysh/pull/1937))

  <details><summary>Details</summary>

  Accept the managed Herdr derivative beside an unchanged stock server in the Herdr native job: a stock and a managed server of the same session name share one `HOME` and set of XDG roots, the stock server's process, sockets, configuration and workload stay exactly as they were, everything the managed server adds sits in its own `lazysh-herdr` directory, its pane children keep `HOME`, every XDG root and the provider profile, and only the managed executable advertises guarded attachment. The owned acceptance can now run on an executable named by `LAZYSH_TEST_HERDR_MANAGED`, so a retained or downloaded release asset can be accepted instead of a rebuild. Nothing is published, no install or removal is added and no platform support is claimed yet.

  </details>
- test(desktop): verify the Linux keep-awake control through the real app and an owned portal server ([#1958](https://github.com/mihazs/lazysh/pull/1958))

  <details><summary>Details</summary>

  Verify the Linux desktop keep-awake control through the real app: the Agent board's request to the desktop portal, its closing on window focus loss, on leaving the board and on turning the control off, and the error shown without a portal. Test and documentation only. No user-visible behaviour changes.

  </details>
- test(android): deny the Attachment Photo camera permission through the real system sheet ([#1928](https://github.com/mihazs/lazysh/pull/1928))

  <details><summary>Details</summary>

  The owned Mosh attachment case now denies the camera permission and verifies no camera opens, the draft is unchanged and the ordinary file chooser still opens. Test and documentation only. No user-visible behaviour changes.

  </details>
- test(android): sample the glass chrome material in the Android WebView ([#1893](https://github.com/mihazs/lazysh/pull/1893))

  <details><summary>Details</summary>

  Adds an Android runtime case that samples the glass chrome material in the Android WebView (#1723): for the Workspace tools dialog and Preferences it reads the computed `backdrop-filter` and translucent background and the conditions under which they fall back to opaque, then lays a black and white underlay beneath the dialog and measures the device screenshot across its edge, so a blur or translucency that the WebView declares but does not composite fails it. Test infrastructure only; the app is unchanged.

  </details>

## 1.90.0

### Minor Changes

- feat: Add the app's bridge to the host browser relay ([#1886](https://github.com/mihazs/lazysh/pull/1886))

  <details><summary>Details</summary>

  Add the app's bridge to the host browser relay: six Tauri commands (`host_browser_start`, `host_browser_next`, `host_browser_ack`, `host_browser_pause`, `host_browser_resume`, `host_browser_stop`) run `lazysh-agent host-browser serve` on one SSH exec channel and hand the viewer its frames as bytes, one pull at a time. A browser stops, and its channel closes, on stop, lock, a dropped connection and the end of the session; one runs per session and two per app. A companion without the relay, or with the host browser switch off, is named and never retried, and nothing about a page is written to a log or to storage. Nothing in the app calls the commands yet: the viewer ships in the next slice of the same feature.

  </details>

### Patch Changes

- feat(terminal): check the device's GPU before the native terminal engine is offered ([#2221](https://github.com/mihazs/lazysh/pull/2221))

  <details><summary>Details</summary>

  The app asks the renderer for a graphics adapter before a session may use the native
  engine. A device with only a software rasterizer, with no adapter, or whose driver
  takes longer than 2 seconds to answer keeps xterm.js, and the engine line says why.
  No release build includes the native engine yet, so nothing changes for users.
  Changed defaults: none.

  </details>
- fix(release): List changes from every package in the release notes, not only the client's ([#2232](https://github.com/mihazs/lazysh/pull/2232))

  <details><summary>Details</summary>

  The GitHub release notes and the release section of the root `CHANGELOG.md` were built from the client's changelog alone, so a change whose fragment named another package, such as the companion, was missing from them. They now take the version's entries from every `@lazysh/*` package changelog and list a change that names several packages once. Releases already published are not rewritten. No application behaviour and no defaults change.

  </details>

## 1.89.1

### Patch Changes

- test(android): cover tmux copy mode and copying a line in the Android tmux acceptance case ([#1881](https://github.com/mihazs/lazysh/pull/1881))

  <details><summary>Details</summary>

  Extend the Android tmux acceptance case: through the real UI it now enters copy mode from the tmux prefix shortcut, selects and copies the pane's marker line with native keys, and requires the line to reach the system clipboard only after a real tap on Allow in the terminal's clipboard request. The host checks that the pane entered and left copy mode and that tmux's own buffer is that line. Test-only; no behaviour changes.

  </details>

## 1.89.0

### Minor Changes

- feat(zellij): open the Zellij pane that raised an agent notification ([#1872](https://github.com/mihazs/lazysh/pull/1872))

  <details><summary>Details</summary>

  Opening an inbox row, tapping a desktop notification or choosing **Open session** for an agent that ran in a Zellij pane now also focuses that pane, and the tab that holds it, in the Zellij session your terminal is attached to, so the Agent view follows that agent and not another one in the session (#1690, part of #1146). A pane of another Zellij session, or of another multiplexer, is left alone, and a pane that has gone still opens the session. No defaults change.

  </details>
- feat(tmux): list the panes of every tmux window in Jump To and move to the exact pane you choose. ([#1875](https://github.com/mihazs/lazysh/pull/1875))
- feat(zellij): rename and close sessions and panes, and move pane dividers, from the Workspaces panel ([#1870](https://github.com/mihazs/lazysh/pull/1870))

  <details><summary>Details</summary>

  Rename and close Zellij sessions and panes, and move pane dividers, from the Workspaces panel on Zellij 0.45.1: **Control Zellij** lists the session's panes and gains Rename pane, four divider arrows and Close pane for each, and Rename Zellij session and Close Zellij session for the session. Closing asks first with a confirmation that names the pane or session and sends one exact action only when confirmed. No defaults change.

  </details>

### Patch Changes

- test(multiplexers): verify that a copy in tmux, Zellij and Herdr reaches the device clipboard ([#1874](https://github.com/mihazs/lazysh/pull/1874))

  <details><summary>Details</summary>

  Verifies that text copied in tmux, Zellij and Herdr reaches the device clipboard through the OSC 52 consent prompt (#1699, part of #1147), and documents the option each multiplexer needs. No behavior or default change. `native-linux-runtimes` now drives real tmux, Zellij 0.45.1 and stock Herdr clients in the terminal pane, and Windows runs the unit tests of the client's OSC 52 handler.

  </details>

## 1.88.0

### Minor Changes

- feat(companion): run the companion on Windows hosts reached over OpenSSH ([#1903](https://github.com/mihazs/lazysh/pull/1903))

  <details><summary>Details</summary>

  Run the companion on Windows hosts reached over OpenSSH (#1725, part of #490). A host whose POSIX probe exits non-zero is now asked a second, PowerShell probe (`powershell.exe -EncodedCommand`) that reports its architecture, SID and local application data directory, and every companion command is sent to it as one encoded PowerShell line that `cmd.exe`, Windows PowerShell and POSIX quoting pass unchanged. Arguments Windows PowerShell 5.1 cannot pass faithfully are refused. Hosts that answer the POSIX probe are unchanged; installation, hook setup and the Herdr lookup stay Unix-only. Changed default: a host whose POSIX probe fails also gets the Windows probe.

  </details>
- feat(desktop): run Files and Diff inside a WSL target on Windows ([#1921](https://github.com/mihazs/lazysh/pull/1921))

  <details><summary>Details</summary>

  Run **Files** and **Diff** inside a WSL target on Windows (#1745, part of #1135). A WSL session runs Git and every other host command as `wsl.exe -d <distro> --cd ~ -e <argv>` (argv, no shell string, the same deadline, output bound and process-tree cleanup as a native command) and reads and lists files through `\\wsl.localhost\<distro>\`. Only a Linux path, a `\\wsl.localhost\<distro>\` path of the same distribution or a Windows drive path (translated with `wslpath`) is accepted; other UNC hosts, other distributions, device paths and `..` escapes are refused. A distribution reports **Files** and **Diff** once `git` starts inside it. Native Windows, Linux and macOS targets are unchanged.

  </details>
- feat(desktop): choose PowerShell, Git Bash or a WSL distribution for a local terminal on Windows ([#1921](https://github.com/mihazs/lazysh/pull/1921))

  <details><summary>Details</summary>

  Choose PowerShell 7, Windows PowerShell, Git Bash or a WSL distribution for a local terminal on Windows. The target list is detected natively, the app sends only the chosen id, an id that is not installed is refused, and a session saves its target for workspace restore. The default shell is unchanged. WSL targets open the distribution's login shell.

  </details>
- feat(agents): add an opt-in "All hosts" scope to the Agents board ([#1915](https://github.com/mihazs/lazysh/pull/1915))

  <details><summary>Details</summary>

  Part of #1743 and #991. With two or more saved hosts connected, a "This host / All hosts" switch appears above the board; "This host" stays the default and the per-connection board is unchanged. "All hosts" reads the reported activity of every connected host and groups it by state, then host, then project. Each host is read through its own connection every five seconds while the board is shown (up to 32 hosts, four reads at a time; sessions of one saved host count once), and a host that cannot answer shows its own error row while the others stay. A row opens that host's connection, like an inbox notification. Archive and Restore stay on each host's own board under its own key: the merged board only hides what that board archived. Nothing changes on the host or on disk and no default changes.

  </details>

### Patch Changes

- test(android): cover the Device panel against the owned emulator over owned OpenSSH ([#1895](https://github.com/mihazs/lazysh/pull/1895))

  <details><summary>Details</summary>

  Adds an owned Android runtime case for the Device panel (#1730, #19): through the real UI over owned OpenSSH with the current `lazysh-agent` and the job's Android SDK, it finds the owned emulator as running, checks the controls its capabilities offer and shows a decoded capture of the emulator's own screen. It never presses reboot, shutdown or boot, since the emulator under test runs the app; the lifecycle half stays a documented limit. Test infrastructure only; the app is unchanged.

  </details>
- test(share): verify the share thumbnail fetch against the real share service ([#1918](https://github.com/mihazs/lazysh/pull/1918))

  <details><summary>Details</summary>

  A desktop test uploads a PNG to the real service router behind a throwaway-certificate TLS front, fetches it back through the client's thumbnail download, decodes it to a preview with the original dimensions, and sees the fetch refused once the share is deleted (#994, #1738). Test infrastructure only; the app is unchanged.

  </details>
- feat(desktop): attach native Zellij and Herdr sessions on Windows through the ConPTY ([#1926](https://github.com/mihazs/lazysh/pull/1926))

  <details><summary>Details</summary>

  Let `local_connect` attach a native Zellij or Herdr session on Windows through the ConPTY. The program is found on the `PATH` before the PTY starts, trying each directory in order with the name plus the `PATHEXT` extensions a process can be started from (`.com` and `.exe`; a batch file never resolves), and a program that is not installed is named in the error. tmux has no native Windows build, so a tmux entry is still refused there. The interface does not offer the choice yet, and attaching on Linux and macOS behaves as before.

  </details>
- feat(multiplexers): run the guarded Herdr input in local terminals ([#1922](https://github.com/mihazs/lazysh/pull/1922))

  <details><summary>Details</summary>

  Run the guarded Herdr input in local terminals: a local `herdr` that admits the guard is attached with `--guarded-attach`, its private first frame is taken off the PTY before any byte reaches the terminal, the ticket is claimed through a one-shot `herdr api guarded` child, and the same guard actor then serves `herdr_chat` for `local:` ids over the same receipts, budgets and access leases as SSH. A claim that fails closes the terminal and never falls back to an ordinary attach. The interface does not offer the local attach yet, and SSH Herdr behaves as before.

  </details>
- test(android): record cancelled pointer sequences when diagnosing the native chooser ([#1927](https://github.com/mihazs/lazysh/pull/1927))

  <details><summary>Details</summary>

  Record cancelled pointer sequences when diagnosing the Android native chooser.

  </details>
- test(android): verify the saved tmux create-if-missing default through the real host editor ([#1927](https://github.com/mihazs/lazysh/pull/1927))

  <details><summary>Details</summary>

  Verify the saved tmux create-if-missing default on Android: a second host whose Default multiplexer is tmux creates and attaches a session the server lacks through the real host editor and connect flow, and connecting again attaches the same session. Test and documentation only. No user-visible behaviour changes.

  </details>

## 1.87.1

### Patch Changes

- feat(terminal): Add the renderer host that draws a native terminal session on a platform surface ([#2219](https://github.com/mihazs/lazysh/pull/2219))

  <details><summary>Details</summary>

  Part of #2215 and #1302. With the optional `native-terminal` feature the app has a renderer host: it draws a core session's frames with the wgpu renderer only when something changed, suspends, survives a lost surface or GPU device, and draws the selection, composing text and the theme and font of the preferences. The renderer can present on a window given as raw handles. Nothing calls the host yet and no released build enables the feature, so terminal behaviour and defaults do not change and xterm.js stays the only engine a user can run.

  </details>

## 1.87.0

### Minor Changes

- feat(terminal): add the one-time notice that the terminal engine changed and where to switch back ([#2211](https://github.com/mihazs/lazysh/pull/2211))

  <details><summary>Details</summary>

  When the terminal engine that Automatic selects on this device differs from the one the device last used by default, the app shows a notice above the session tabs: "The terminal engine changed on this platform. Switch back in Settings, Terminal engine." It has an Open Settings button and a Dismiss button, stays until one of them is pressed and then does not return. It is not shown on a fresh install or to anyone who chose an engine in Settings, and that choice is not reset. In English, Brazilian Portuguese and Spanish. No default changes in this release: sessions still use xterm.js, so the notice does not appear yet.

  </details>

### Patch Changes

- fix(release): publish releases again by admitting the Google Android APK that carries the Parakeet runtime ([#2213](https://github.com/mihazs/lazysh/pull/2213))

  <details><summary>Details</summary>

  Every release after 1.83.1 stopped in the Android packaging step: the Google APK, which
  now links the Parakeet speech runtime, is 51.6 MiB and the release size guard allowed
  47 MiB. Its ceiling is now 78 MiB, 1.5 times the measured size. The FOSS APK keeps its
  47 MiB ceiling, and the guard still refuses a missing, linked, empty or oversized
  package. Changed defaults: none.

  </details>

## 1.86.0

### Minor Changes

- feat(client): name the companion a local session runs in the Agents setup ([#1852](https://github.com/mihazs/lazysh/pull/1852))

  <details><summary>Details</summary>

  Name the companion a local session runs (#1667, part of #1132). The Agents setup of a local session shows **Bundled**, **Managed copy** or **On PATH**, from the new `tools.companionSource` that `local_capability` reports for the default target (`null` when no companion resolved). A local session without `lazysh-agent` now says to put it beside the app, install a managed copy or add it to the PATH. No defaults change.

  </details>
- feat(agents): show a Copilot CLI, Kimi CLI or Droid session's records in the Agent view, labelled as partial ([#1846](https://github.com/mihazs/lazysh/pull/1846))

  <details><summary>Details</summary>

  A GitHub Copilot CLI, Kimi CLI or Droid pane that reports a session now shows that session's records in the Agent view: read-only, under a partial label, with the hook state in the header and Show terminal. The companion's `discover` names `sessionId` for these three adapters (additive). Agents the view cannot read (Pi, OMP, Hermes, Cursor, Amp, Grok Build) now say that the view shows only their last reported state instead of pointing at a setting that cannot fix it. No defaults change. Refs #1658, #1125.

  </details>
- feat(herdr): choose a list, accordion or grid layout for the Herdr Spaces tree ([#1835](https://github.com/mihazs/lazysh/pull/1835))

  <details><summary>Details</summary>

  Choose a list, accordion or grid layout for the Herdr Spaces tree, with the same remembered preference as tmux Jump To. The list shows every space open, the accordion opens only the focused space (any space still opens by hand) and the grid sets spaces side by side as cards when the sidebar is wide enough for two. Choosing a layout also changes the other multiplexer panels, and a layout chosen there is now the one Spaces opens in.

  </details>
- feat(client): show This device on the Agents board, transcripts, usage reports and inbox ([#1852](https://github.com/mihazs/lazysh/pull/1852))

  <details><summary>Details</summary>

  Show the Agents board, transcripts, usage reports, approvals and notification inbox for a local session (#1667, part of #1132). Local sessions share one host key, `local:default`, and the label **This device**, so their reports group, archive and notify like a saved host's, and every local tab on the target is polled once. The views appear when the local target reports the companion (`tools.companion`); a target without it hides them and the session details say that `lazysh-agent` was not found on this device. The companion panel offers no SSH install for a local session, and hook discovery and setup reach the local companion. Remote sessions, saved hosts and their polling are unchanged; no default changes.

  </details>
- feat(herdr): close, rename and resize Herdr panes and close Herdr workspaces from the Workspaces panel ([#1869](https://github.com/mihazs/lazysh/pull/1869))

  <details><summary>Details</summary>

  Each pane row shows its label and gains Rename, four divider arrows and Close, and each workspace gains Close. Closing asks first with a confirmation that names the pane or workspace and sends one exact-id command only when confirmed. A workspace that still has linked worktree workspaces is refused by Herdr and lazysh never closes the group. No defaults change.

  </details>
- feat(agents): follow a Grok Build session in the Agent view ([#1845](https://github.com/mihazs/lazysh/pull/1845))

  <details><summary>Details</summary>

  With the updated host companion, print the opted-in hook fragment (`lazysh-agent grok-config --reported-history`), review it and save it as `~/.grok/hooks/lazysh.json`: a Grok Build hook then reports the session id, the pane it ran in and the path of its session log (`updates.jsonl`), and the Agent view of that tmux pane shows the conversation (turns, thinking, tool calls with their output and status, the plan card) and the state (working, done, failed, waiting for an approval), polling the log about every two seconds, with the guarded send. The Claude Code hooks reach Grok Build too (it runs `~/.claude/settings.json`), so a report that carries Grok's own input is now shown as **Grok Build**, not as a Claude Code session. Nothing is guessed from processes or from the newest file of a folder: a report without a log path binds nothing, a sub-agent's events are ignored, and two different paths for one session stay unusable. Questions and approvals stay in the terminal; the view says so and holds the draft, and it offers Grok Build no Stop key and no `@` or `/` suggestions because no key was checked on a real Grok Build. The same terminal notice now also appears when Gemini CLI or OpenCode waits for an approval or a plan decision, which the view cannot answer. A session past 10,000 log records or 16 MiB shows the reader's error and leaves the terminal. Verified with synthetic fixtures built from the pinned official source and the real executable on Linux; no Grok Build binary or account was available, so a run against a real agent is still open on #1842. No defaults change.

  </details>

### Patch Changes

- change: Add an Android emulator case on the pinned Zellij 0.45.1… ([#1837](https://github.com/mihazs/lazysh/pull/1837))

  <details><summary>Details</summary>

  Add an Android emulator case on the pinned Zellij 0.45.1 (new `native-android-zellij` job, `bun run test:android-zellij`): through the packaged UI the app discovers Zellij, lists the one owned session, attaches it, switches to Tab 2 and Tab 1 from the Zellij controls, detaches by closing the tab and reattaches it, while the host reads the session's active tab back with `zellij action list-tabs --json` and checks that both command panes started exactly once. The SSH test fixture gained a pinned-Zellij option. Test-only; no behaviour changes.

  </details>
- test(agents): run the Agent view native GUI cases against an agent in a real guarded Herdr pane ([#1839](https://github.com/mihazs/lazysh/pull/1839))

  <details><summary>Details</summary>

  Run the Agent view's mid-turn Terminal, Agent, Terminal round trip, a prompt sent from the Agent view and a prompt typed in the terminal through the real native GUI against a stand-in agent in a real guarded Herdr pane, with the same cases the tmux pane already runs. Test and fixture only: the application is unchanged.

  </details>
- change: Extend the Android tmux acceptance case ([#1838](https://github.com/mihazs/lazysh/pull/1838))

  <details><summary>Details</summary>

  Extend the Android tmux acceptance case: it now opens a synthetic transcript through the real companion, stages a draft in Chat, and sends it with the explicit Choose, Confirm and Send steps to the pane the attached tmux display shows, and the host reads that pane back by id to require the draft there once and nowhere else, with no extra display client. Test-only; no behaviour changes.

  </details>
- test(agents): run the Agent view native GUI cases against a reporting agent in a real tmux pane ([#1839](https://github.com/mihazs/lazysh/pull/1839))

  <details><summary>Details</summary>

  Run the Agent view's mid-turn Terminal, Agent, Terminal round trip, a prompt sent from the Agent view and a prompt typed in the terminal through the real native GUI against a hook-reporting stand-in agent in a real tmux pane. Test and fixture only: the application is unchanged.

  </details>
- test(android): verify the client environment flag sends LC_TERMINAL to an AcceptEnv LC_* host ([#1830](https://github.com/mihazs/lazysh/pull/1830))

  <details><summary>Details</summary>

  Through the real Android app, the optional client environment flag is saved with a host and sends `LC_TERMINAL=lazysh` to an OpenSSH server that accepts `LC_*`, while a host without the flag does not. The owned SSH test fixture can now start an sshd with `AcceptEnv LANG LC_*`.

  </details>
- test(herdr): assert live Herdr agent states and the current marker on Android and the Linux GUI ([#1833](https://github.com/mihazs/lazysh/pull/1833))

  <details><summary>Details</summary>

  The Android shared-navigation case requires each Agents row to render its real Working or Needs attention state and checks the current space, tab and pane before every Spaces switch. A new Linux GUI case moves the live agent from Unknown to Working to Needs attention and moves the real server focus from the Spaces tree. Test coverage only; no product change.

  </details>

## 1.85.1

### Patch Changes

- build(terminal): Compile the wgpu renderer into the app with the optional native-terminal feature ([#2205](https://github.com/mihazs/lazysh/pull/2205))

  <details><summary>Details</summary>

  Part of #2201 and #1302. The app now depends on `lazysh-terminal-renderer-wgpu` by path, only with the `native-terminal` feature, and the root `Cargo.lock` pins wgpu 30.0.2 and the 37 other crates it brings. Build-only: nothing in the app calls the renderer yet, the feature stays off in every released build, default builds compile no wgpu (the `native-terminal-bridge` job checks that) and xterm.js stays the only engine a user can run.

  </details>

## 1.85.0

### Minor Changes

- feat(terminal): show which terminal engine the current session uses and why ([#2202](https://github.com/mihazs/lazysh/pull/2202))

  <details><summary>Details</summary>

  The Connections page of Workspace tools and Settings, Terminal and accessibility, now say which engine draws the current session and why the app chose it: automatically, in Settings, by the developer override, or, when xterm.js stands in for the native engine, the reason the native engine was refused (a screen reader is active, or the engine cannot run in this build). In English, Brazilian Portuguese and Spanish. No default changes: sessions still use xterm.js.

  </details>

## 1.84.0

### Minor Changes

- feat(voice): offer the local Parakeet engine in the Google build of the Android app ([#1819](https://github.com/mihazs/lazysh/pull/1819))

  <details><summary>Details</summary>

  Voice on a phone can now select Parakeet next to Whisper, for arm64-v8a and x86_64: pinned ONNX Runtime and sherpa-onnx, the model in the app's private storage, and a free-space check (about 1.6 GB) before it is downloaded or prepared. The F-Droid build does not include it. No defaults change: Whisper stays the default and nothing downloads Parakeet until you choose it.

  </details>
- feat(voice): offer the Parakeet local dictation engine on Windows x86_64 ([#1825](https://github.com/mihazs/lazysh/pull/1825))

  <details><summary>Details</summary>

  Whisper stays the default; Parakeet needs an explicit model download, as on Linux, and its model files live in a private folder that only the current user, the administrators and the system can reach.

  </details>

### Patch Changes

- test: Prove local Whisper on Android with the real engine ([#1806](https://github.com/mihazs/lazysh/pull/1806))

  <details><summary>Details</summary>

  Prove local Whisper on Android with the real engine: the emulator job imports the pinned English model through the Voice import commands, transcribes the public JFK sample with the bundled whisper.cpp and removes the model again. The Linux runtime job and the Android job now take their speech fixtures from one pinned download script.

  </details>
- feat(companion): explain where the host companion is installed and what is verified before it starts ([#1787](https://github.com/mihazs/lazysh/pull/1787))

  <details><summary>Details</summary>

  Agents now says where the companion goes, what the host verifies and that nothing changes until the button is pressed. An unsupported host architecture is covered by an owned OpenSSH test (both routes refuse it before anything is fetched or written). Installation behaviour is unchanged.

  </details>
- test(android): prove upload recovery after the SSH control stream closes on the owned emulator ([#1785](https://github.com/mihazs/lazysh/pull/1785))

  <details><summary>Details</summary>

  Extend the Android Mosh attachment acceptance case: the owned device now reaches its SSH daemon through the owned relay, the host closes only the app's SSH stream (server-attributed) while the Mosh daemon stays alive, and the real UI shows the closed-control upload error with its Reconnect uploads action, restores uploads by manual authentication without an automatic upload or a second terminal, and then uploads the exact bytes by a separate explicit Upload (a repeated Upload leaves the file untouched). Test-only; no behaviour changes.

  </details>
- change: Add an owned Android emulator case for encrypted sync (#1540, child of #17) ([#1804](https://github.com/mihazs/lazysh/pull/1804))

  <details><summary>Details</summary>

  Add an owned Android emulator case for encrypted sync (#1540, child of #17): through the real Sync panel it enrolls against an owned HTTPS WebDAV server, shows the recovery key again from the native credential store after a restart, checks that nothing is uploaded before the explicit action and that credentials stay off, uploads settings as age ciphertext, then enrolls a reset install with the recovery key and previews and applies the saved host list. Owned emulator builds trust one extra root for `127.0.0.1` through the `sync-tls-acceptance` Cargo feature; published builds do not compile it, and production sync still requires HTTPS with the web PKI roots. Test infrastructure only.

  </details>
- test(agents): stop the dialog picker's digit-key test from timing out at random in CI ([#2207](https://github.com/mihazs/lazysh/pull/2207))

  <details><summary>Details</summary>

  The test pressed the digit as soon as the option was enabled, which could be
  before the picker began listening for keys on a busy runner; the key was then
  lost and the test waited out its 5 s limit. It now runs the 400 ms safety delay
  on fake timers inside `act()`, so the listener is attached before the key is
  pressed. Its assertions are unchanged, and the app's behaviour does not change.

  </details>
- change: Add two Linux native GUI cases for the command palette and Files over a real SSH session ([#1788](https://github.com/mihazs/lazysh/pull/1788))

  <details><summary>Details</summary>

  Add two Linux native GUI cases for the command palette and Files over a real SSH session: the palette opens with Ctrl+Shift+P from the focused terminal and with Ctrl+K elsewhere and runs the Files tool, the Terminal tool and End connection from the keyboard, and Files shows Markdown, a PNG and an SVG read over SFTP without running their content (#993). Test-only; no behavior change.

  </details>
- feat(agent): add `lazysh-agent review status` and `review diff` to the host companion ([#1803](https://github.com/mihazs/lazysh/pull/1803))

  <details><summary>Details</summary>

  Add `lazysh-agent review status` and `review diff` to the host companion: the Diff view's changed files and one file's patch from a terminal on the host, as plain text or one JSON line, read-only and under the app's size bounds, with its help in English, Brazilian Portuguese and Spanish. The app and the companion now build their Git review commands in one shared module; the app's behavior does not change.

  </details>
- change: Add the owned Windows OpenSSH server the Windows GUI SSH case will connect to, and a hosted Windows check… ([#1826](https://github.com/mihazs/lazysh/pull/1826))

  <details><summary>Details</summary>

  Add the owned Windows OpenSSH server the Windows GUI SSH case will connect to, and a hosted Windows check that proves it with the real `ssh.exe`: a second `sshd` run by the job user on a fresh loopback port with one throwaway key, accepting only that key, offering the fingerprint the application must show, and leaving the machine's own `sshd` service and every other file untouched. Test infrastructure only; the application, its defaults and the release artifacts are unchanged.

  </details>
- fix: Fix Android Appium CI task selection so the regression suite runs ([#1804](https://github.com/mihazs/lazysh/pull/1804))

## 1.83.1

### Patch Changes

- feat(terminal): register the native backend behind a probe that no release build passes ([#2164](https://github.com/mihazs/lazysh/pull/2164))

  <details><summary>Details</summary>

  Register the native terminal backend in the engine registry behind a probe, the developer override and recorded reasons (#1309, part of #1302). The new `terminal_core_available` command says whether this build has the native core compiled in and a platform host to draw it on (Android only so far); the Native choice and the developer override `lazysh.terminal.backend=native` select the native engine only when it says yes, and otherwise the session uses xterm.js and records the reason. Auto still picks xterm.js, and a screen reader still refuses the native engine. No release build passes the probe, so nothing changes for users; no default changes.

  </details>
- test(terminal): Hold Herdr's navigation-cell detection to both terminal backends ([#2189](https://github.com/mihazs/lazysh/pull/2189))

  <details><summary>Details</summary>

  Part of #1318 and #1302. `herdrNavigationCells.test.ts` now runs each case over the xterm.js adapter and over the native terminal adapter on the stand-in core, on the same bytes, so the right-trimmed, bounded window of rows the native adapter reads gives the same switch-button, switcher and on-screen answers as xterm.js. Test-only: no behaviour, engine or default changes, and xterm.js stays the only registered engine.

  </details>

## 1.83.0

### Patch Changes

- fix: Fix the triple tap gesture never running on a touch screen, and execute triple tap and the desktop session… ([#1777](https://github.com/mihazs/lazysh/pull/1777))

  <details><summary>Details</summary>

  Fix the triple tap gesture never running on a touch screen, and execute triple tap and the desktop session shortcuts in Playwright.

  </details>
- change: Fold the optional hints of the Zellij quick tabs, the Host devices panel, the Preview panel's automatic… ([#1786](https://github.com/mihazs/lazysh/pull/1786))

  <details><summary>Details</summary>

  Fold the optional hints of the Zellij quick tabs, the Host devices panel, the Preview panel's automatic refresh and the Dictation panel behind one closed 44 px line each: **About tab shortcuts**, **About device tools**, **About automatic refresh**, **About dictation**, **About Whisper models** and **About Parakeet**, in English, Brazilian Portuguese and Spanish. The always-visible explanatory text drops from 151, 152, 242 and 135 characters to 19, 18, 23 and 15, and from 212 and 146 characters to 116 and 64 for the Whisper and Parakeet engines. What stays visible: the Preview note that a preview uses the SSH connection, each on-device engine's "audio stays on this device" line (with the Hugging Face download source and the trusted-file advice for Whisper) and the Dictation delivery warning that Auto-send presses Enter and can run commands. No settings or defaults change.

  </details>

## 1.82.1

### Patch Changes

- ci(release): retry release Android builds when a Gradle dependency download fails ([#2185](https://github.com/mihazs/lazysh/pull/2185))

  <details><summary>Details</summary>

  The release source build and the Android artifact job rerun their Gradle build, up to five
  attempts 1, 3, 6 and 10 minutes apart, when Gradle reports a failed dependency download (a Maven
  registry 429 or 5xx, a dropped connection, a truncated POM or a missing group:artifact lookup).
  The Android project's buildSrc also falls back to Maven Central when the plugin portal reports its
  Kotlin classpath missing. Compile, test, lint and dependency-verification failures are never
  retried, and no dependency cache or refresh is added, so release dependencies are still
  downloaded and verified every time.

  </details>

## 1.82.0

### Minor Changes

- feat(herdr): collapse completed agent groups by default ([#1772](https://github.com/mihazs/lazysh/pull/1772))

  <details><summary>Details</summary>

  Completed live Herdr agents are collapsed under Done by default, leaving other statuses visible. Expand Done to see its agents; searching temporarily reveals matching groups and refreshes retain your choice. Changed default: the Done group of live Herdr agents starts collapsed; it was expanded before.

  </details>
- feat(devices): touch an Android device on its video preview ([#1773](https://github.com/mihazs/lazysh/pull/1773))

  <details><summary>Details</summary>

  With **Enable device input** ticked, a tap or swipe on the video is mapped to the display's pixel size that **Verify Android video tools** reports and sent with that size to the host companion (`lazysh-agent devices android tap` and `swipe`). The companion reads the display size again and refuses the gesture with `DeviceDimensionsChanged` when it changed (a rotation or resize) or the point is outside it, so a gesture never lands on the wrong point; the refusal also stops the video. A 180-degree rotation that keeps the size is not detected. Needs the updated host companion; an older one keeps the video view-only. A real Waydroid Android 13 guest accepted and refused gestures as described; the published CI emulator has not run the new case yet. Changed default: the Android video preview is no longer always view-only.

  </details>
- feat(desktop): bundle lazysh-agent with the Linux and Windows packages and prove it in the release ([#1855](https://github.com/mihazs/lazysh/pull/1855))

  <details><summary>Details</summary>

  Ship the matching `lazysh-agent` companion with every desktop package and prove it in the release checks (#1666, part of #1132). The Linux Debian package (`/usr/bin/lazysh-agent`) and AppImage and the Windows installer (`lazysh-agent.exe` beside the app) now carry the very companion the release's companion job built and verified for that platform, so a fresh install has a local companion where the local arm looks first (beside the app, then the managed copy, then the `PATH`, unchanged). The desktop release builds download that artifact, bind its receipt to the commit and version, and stage it through a Tauri `bundle.externalBin` entry used by release builds only. The release job unpacks each package and refuses to publish one whose companion is missing, not executable or different from the published one; the installer acceptance also checks it after the install and after the same-version repair. The AppImage copy is compared with its `RUNPATH` section rewritten by linuxdeploy ignored. The installers grow by one companion executable (about 11 MB). No defaults change; remote companion resolution and installation are unchanged, and macOS packages, which stay deferred, have the check in place but unexercised.

  </details>

### Patch Changes

- fix(account-usage): stop a stalled Windows credential store from holding the Cline quota check ([#1778](https://github.com/mihazs/lazysh/pull/1778))

  <details><summary>Details</summary>

  The Cline store is now read on its own thread with a 3 second deadline: a file on an unreachable share or a cloud placeholder that never finishes downloading is reported as "not signed in" instead of keeping the collection waiting, Windows is asked to cancel the pending read, and at most four such reads can be left behind. The opened file must also be a disk file, so a path replaced by a pipe or device is refused. Cancellation is best effort: it bounds how long the check waits and how many threads it can strand, not the Windows request itself. Linux and macOS are unchanged. Following the Cline profile environment variables on Windows is tracked in #1748 and stays unavailable. No defaults change.

  </details>
- test(android): let the owned tmux fixture forward a DCS-wrapped OSC 52 to its attached client ([#1807](https://github.com/mihazs/lazysh/pull/1807))

  <details><summary>Details</summary>

  The pinned server starts with `allow-passthrough on` (tmux 3.3 or later is now required) and the beta window is an interactive shell, so a test can print the sequence there. A host test attaches a real client and sees the unwrapped request. Test fixture only; no app behaviour changes (#1546).

  </details>

## 1.81.0

### Minor Changes

- feat(herdr): mark the Spaces row this device's own guarded client shows as current ([#1783](https://github.com/mihazs/lazysh/pull/1783))

  <details><summary>Details</summary>

  Issue #591. Stock Herdr only reports the server's shared focus, which another connection can move, so the marker still follows that focus there. With the optional guarded Herdr host attached, the attached client reports its own workspace, tab and pane, and Spaces marks those instead, but only when the report names the server being read; while a Chat turn holds the guard the last reading is kept, and without the guard the marker returns to the shared focus. Needs a guarded Herdr host; it is built from the repository and not distributed yet (#1522). Real two-client acceptance on a device is not part of this change. No defaults change.

  </details>
- feat(devices): inspect and act on an Android device's screen elements from the device controls ([#1774](https://github.com/mihazs/lazysh/pull/1774))

  <details><summary>Details</summary>

  Issue #19. **Inspect screen elements** lists what Android's accessibility service reports on the foreground screen (label, class, resource id, bounds and actionable flags, at most 300), and **Tap** and **Long press** act on one element: the host companion (`lazysh-agent devices android ui tree` and `ui act`) re-reads the screen, finds the one enabled element with that identity and touches the centre of its bounds, or fails without touching anything when none matches. The buttons need **Enable device input**. No scrolling, text entry or iOS accessibility yet. Needs the updated host companion. No defaults change.

  </details>

### Patch Changes

- test(terminal): Run the terminal adapter contract suite against the real core in CI and fail on an untested capability ([#2169](https://github.com/mihazs/lazysh/pull/2169))

  <details><summary>Details</summary>

  Part of #1305 and #1302. A test-only JSON-RPC process over stdio in the terminal runtime crate (`examples/control_stdio.rs`) calls the same session, doorbell and control-plane functions as the app's `terminal_core_*` commands, and the `herdr-native` CI job, which has Zig and Bun, runs the unchanged contract suite over it through the native terminal adapter. A guard now fails when a backend claims a capability that no passing test case verifies, and every backend registered in `terminalBackends.ts` must pass the suite and the cases of each capability it declares. No behaviour changes: the app, the terminal engines and every default are untouched, and xterm.js stays the only registered engine.

  </details>
- fix(client): show the Herdr New workspace and New worktree flow as a full-screen page on phones ([#1776](https://github.com/mihazs/lazysh/pull/1776))

  <details><summary>Details</summary>

  Issue #588. The flow is a long form with a command review and a result, but it opened as a bottom sheet that left the form and its **Cancel** / **Review commands** buttons squeezed under a partial-height card. On a phone window (up to 600 px wide) it now fills the screen under a header whose Close button stays visible while the form scrolls, including at short heights and with the keyboard open; Back, Escape, the explicit command review and the wait for the host to finish are unchanged. Larger windows keep the same centred dialog. No default changes.

  </details>

## 1.80.4

### Patch Changes

- docs(changelog): Write release notes as New, Improved and Fixed lists with one linked line per change ([#2165](https://github.com/mihazs/lazysh/pull/2165))

  <details><summary>Details</summary>

  Each release's notes on GitHub and in `CHANGELOG.md` are now generated from the changeset fragments: a fragment's first line is `type(scope): headline`, the rest is collapsed details, and the notes group the lines as New, Improved, Fixed, Documentation and Under the hood with a link to the pull request. They no longer carry commit hashes, dependency-update lines or repeated "Also included" blocks; the versions that were prepared but never published are listed in one line. Root `CHANGELOG.md` now has a section per release, and its earlier hand-written log is grouped under "Development history". A separate `[Unreleased]` entry is no longer required. No application behaviour and no defaults change.

  </details>

## 1.80.3

### Patch Changes

- 931483b: Teach the shared Rust terminal core to answer what text is under a selection (a range of cells, a word, a line, the whole buffer or the visible screen), to find text in the screen and scrollback, and to apply the clipboard consent limits (64 KiB, valid UTF-8, never partial) to the clipboard writes a terminal program makes with OSC 52, with the same results as the xterm.js engine on shared fixtures that cover wide and combining characters and wrapped lines. Five differences in what OSC 52 offers the user (a write to `s`, `cs` or `ccc` is no longer offered, an unknown target letter is, an empty write is not) are recorded next to the fixture and registered as open, and the primary-only write is settled because the existing policy rejects it too. The core is not wired into the app and xterm.js stays the only engine and the default, so terminal behaviour does not change and no defaults change.
- @lazysh/account-usage@1.80.3
  - @lazysh/common@1.80.3
  - @lazysh/display-idle@1.80.3
  - @lazysh/et-transport@1.80.3
  - @lazysh/mosh-transport@1.80.3

## 1.80.2

### Patch Changes

- d173b72: Run the Linux native surface composition probe in CI: a new `native-linux-surface` job builds `packages/terminal-runtime/prototypes/linux-surface` and runs its checks under a headless sway compositor (pixels read back with grim) for `wl_shm` and a wgpu Vulkan swapchain on lavapipe at scale 1 and 2, and on Xvfb for X11, asserting exact anchor pixels, overlap, resize and recreate. CI and prototype only; no behaviour changes.
- 5cdafc7: Keep the Playwright e2e fixtures out of the `src` type-check that the release source build runs. The terminal backend selection and `onAdapter` now live in a Playwright-free module under `src`, so the F-Droid build, which removes `playwright-core`, type-checks again; the terminal e2e specs behave as before. Internal build fix: no behaviour changes for users.
- 578289d: Build the client with Bun (`bun build/build.ts`: Bun transpiles the TypeScript and bundles it, with code splitting) instead of `tsc -b && vite build`, so the build is much faster and a type error in a test or an e2e fixture can no longer fail a release source build. `tsc -b` now only type-checks, in `client:check`, which `checks` and the main verdict still run. Vite stays the dev server and the Vitest and Playwright runtime. Build tooling only; the app's behaviour does not change.
- @lazysh/account-usage@1.80.2
  - @lazysh/common@1.80.2
  - @lazysh/display-idle@1.80.2
  - @lazysh/et-transport@1.80.2
  - @lazysh/mosh-transport@1.80.2

## 1.80.1

### Patch Changes

- e331eae: Add a Windows composition probe for the native terminal engine (#1332, part of #1302): a standalone tao and wry program under `packages/terminal-runtime/prototypes/windows-surface` and a `windows-surface-probe` workflow that opens the real window and WebView2 page on a `windows-latest` runner, stacks a child window below the transparent web view (GDI-painted and as a Direct3D 12 swapchain) and above it with the page's overlay cut out of it, reads its own window back with `PrintWindow` and a screen copy, and writes what it saw. On the hosted runner a Direct3D 12 child below the transparent WebView2 shows through exactly, with an opaque or a transparent tao window; the job fails if that stops holding. Nothing in the app, its terminal engine or its defaults changes: Windows keeps xterm.js and Auto resolves to xterm.js there.
- ed94471: Add the client's bridge over the native terminal core's commands: it opens a core, hands the transport the Channel the core's reports arrive on, pulls the screen's state at most once per 16 ms however much output arrives, sends typed text and pastes, drops input while the app is locked and wakes the core again after the unlock. Nothing registers the native engine yet, so terminal behaviour and defaults do not change; xterm.js stays the only engine.
- @lazysh/account-usage@1.80.1
  - @lazysh/common@1.80.1
  - @lazysh/display-idle@1.80.1
  - @lazysh/et-transport@1.80.1
  - @lazysh/mosh-transport@1.80.1

## 1.80.0

### Minor Changes

- 1772589: Add the Host browser switch to host settings: a separate row, off by default, that reads and saves the companion's `settings host-browser` setting with its own revision, and asks once per host on this device, naming what the browser can reach, before it is turned on. The confirmation stays on the device and never enters the encrypted sync. A companion without the command shows the row as unavailable with an update message. The browser view itself ships with the Chrome viewer.

### Patch Changes

- b522053: Build libghostty-vt against the Apple SDK and run the terminal core's and the wgpu renderer's tests on `macos-latest` (aarch64-apple-darwin, the renderer on Metal) in a new report-only `terminal-macos` CI job on pushes to `main`, so a break that only shows on macOS no longer waits for a native surface to be written. The first hosted run found that a macOS build of libghostty-vt sends no ESC prefix for Alt unless told Option is Alt, so the core now says so on every key encode; two tests that assumed a non-Apple host were fixed. The core is not wired into the app yet: no behaviour changes for users.
- 62e9f7f: Add the native terminal core's control-plane commands and event stream: state, scrolling, sizing and a bounded window of row text, never cell data, plus a change doorbell and the program's title, bell, directory and clipboard reports on the session's Channel. Nothing creates a native session yet, so terminal behaviour and defaults do not change; xterm.js stays the only engine.
- ea11422: Compact the scrollback of native terminal sessions nobody is looking at (#1338): a session with no view attached that has received nothing for two seconds has its history compressed by libghostty-vt in small steps on an idle worker, and it is restored on access. On one desktop host a full session went from about 4 MiB to about 0.5 MiB resident and ten sessions from about 40 MiB to about 8 MiB when nine were idle, with the history unchanged. The native core is not the default engine: xterm.js stays the default, and no setting or default changes.
- @lazysh/account-usage@1.80.0
  - @lazysh/common@1.80.0
  - @lazysh/display-idle@1.80.0
  - @lazysh/et-transport@1.80.0
  - @lazysh/mosh-transport@1.80.0

## 1.79.7

### Patch Changes

- 173aa0d: Run the six named terminal end-to-end specs per terminal backend (#1703): `LAZYSH_E2E_TERMINAL_BACKEND=xterm|native bun run test:e2e:terminal` sets the developer override before the page loads and `onAdapter` fails the spec when the terminal on screen is another backend, so a silent fallback cannot pass as the requested engine. CI runs the xterm arm and a native arm that is reported skipped, with the backend registry's reason, until the native backend is registered. Test code and CI only; no product behaviour changes.
- @lazysh/account-usage@1.79.7
  - @lazysh/common@1.79.7
  - @lazysh/display-idle@1.79.7
  - @lazysh/et-transport@1.79.7
  - @lazysh/mosh-transport@1.79.7

## 1.79.6

### Patch Changes

- 5d29b1a: Fix the owned Android SSH parity job on its CI emulator (#1737): the Files and preview cases connected on the Auto transport, which starts a real mosh-server on their command-running sshds and failed intermittently with "Mosh connection ended before startup completed". Both cases now choose SSH in the Add Host dialog. Test infrastructure only; the app is unchanged.
- 6d90b09: Teach the wgpu renderer of the native terminal engine to blink the cursor from one shared timer (no timer at all while blink is off or the cursor is hidden), pace frames to the display refresh, follow a display scale change, and recover from a lost GPU device from the core's state with the same pixels. It is not wired into the app yet and xterm.js stays the only engine and the default, so nothing changes for users; this is groundwork for trying the native engine behind an explicit opt-in.
- @lazysh/account-usage@1.79.6
  - @lazysh/common@1.79.6
  - @lazysh/display-idle@1.79.6
  - @lazysh/et-transport@1.79.6
  - @lazysh/mosh-transport@1.79.6

## 1.79.5

### Patch Changes

- b0e1608: Run the native terminal core's performance gate (`terminal-perf`) on pull requests that touch `packages/terminal-runtime`, `packages/terminal-renderer-wgpu` or the vendored ghostty-vt binding, not only on pushes to `main`, so a regression in parse-to-frame cost, allocations, scrollback rows, memory per session or renderer upload volume shows on the pull request that causes it (#2141, part of #1302). The job keeps its injected-slowdown and injected-allocation self-checks and stays report-only, because making it a required check is a repository ruleset change. CI only; the app, its terminal engine and its defaults are unchanged.
- 08a6272: Add the program workloads of the terminal benchmark suite (W5 vim, W6 tmux and Zellij, W7 Mosh resize and reconnect, W8 agent screens and streaming, W11 background, resume and surface recreation): renderer-neutral replayable workloads built from the recorded captures, an xterm.js page runner and Playwright spec that can also drive an Android WebView on the Waydroid lane, and a native core example that replays the same bytes against the same screens. Test and documentation only; no behaviour changes.
- @lazysh/account-usage@1.79.5
  - @lazysh/common@1.79.5
  - @lazysh/display-idle@1.79.5
  - @lazysh/et-transport@1.79.5
  - @lazysh/mosh-transport@1.79.5

## 1.79.4

### Patch Changes

- 46786ee: Remember a per-device terminal engine choice (Auto, Native or xterm.js) and record, for every new session, which engine it got and why, with the reasons in English, Brazilian Portuguese and Spanish (#2092, first slice, part of #1302). New sessions ask the registry for the saved choice, the developer override still wins, and an open session keeps its engine. The choice is never part of encrypted sync. There is no Settings control yet and only xterm.js is registered, so every choice runs xterm.js and nothing changes for users; no default changes.
- 76f1473: Mount a native terminal session through its anchor: the terminal pane attaches a native adapter to its container, places the Android native surface on it through the anchor tracker and takes it down when the pane is hidden or ends, and while a surface is shown every ancestor of the container stops painting its background so the surface below the page is visible, with the composer and other overlays above it. An xterm.js pane is unchanged. No backend registration gives a session a native terminal and release builds refuse the surface commands, so xterm.js stays the only engine and the default and nothing changes for users.
- @lazysh/account-usage@1.79.4
  - @lazysh/common@1.79.4
  - @lazysh/display-idle@1.79.4
  - @lazysh/et-transport@1.79.4
  - @lazysh/mosh-transport@1.79.4

## 1.79.3

### Patch Changes

- ec4ad0f: Add the iOS native surface composition proof of concept: a standalone simulator host stacks an `MTKView` below a transparent `WKWebView` and an XCUITest in the iOS simulator job reads placement, DOM overlap, touch routing, scrolling, keyboard resize, safe areas, rotation and lifecycle from the composited pixels. Test-only; the app, its web view and its capabilities are unchanged.
- @lazysh/account-usage@1.79.3
  - @lazysh/common@1.79.3
  - @lazysh/display-idle@1.79.3
  - @lazysh/et-transport@1.79.3
  - @lazysh/mosh-transport@1.79.3

## 1.79.2

### Patch Changes

- 02c6e90: Add the Waydroid lane harness for the native terminal engine's Android acceptance (`apps/client/bench/waydroid-lane.sh` and its runbook): it starts or attaches to a headless Waydroid session, installs APKs, runs named instrumentation classes and benchmark commands, tears down and writes an evidence JSON with the guest's environment and the accepted-risk block, and it refuses to run, or to skip, with its own exit code. Test and documentation only; no behaviour changes.
- @lazysh/account-usage@1.79.2
  - @lazysh/common@1.79.2
  - @lazysh/display-idle@1.79.2
  - @lazysh/et-transport@1.79.2
  - @lazysh/mosh-transport@1.79.2

## 1.79.1

### Patch Changes

- 74d15b8: Add the page side of the developer-only Android native terminal surface: a tracker that keeps the surface on a DOM element through layout, scroll, zoom and transitions, with at most one placement command in flight, no work while the page is idle, and the surface taken down when the element has no box, the shell refuses, or tracking stops. Nothing in the app creates a tracker yet and release builds refuse the commands, so xterm.js stays the only engine and the default and nothing changes for users.
- 0b79706: Settle every open difference between the shared Rust terminal core and xterm.js (#1314, slice 1314b, part of #1302): each entry of the divergence registry now carries a recorded decision and the test that pins it, and tmux, vim, bash, Herdr, Claude Code, Codex and OpenCode run on a pty with the core as their terminal in the core's own tests. The review approves the core's Unicode 11 and later widths (emoji, ZWJ and skin-tone sequences take two cells), the standard Alt+arrow encodings, the Kitty keyboard reports Codex and Herdr ask for, libghostty-vt's device attributes, the OSC 52 selection filter and reflow on resize, and moves Shift+PageUp routing to #1334. The core is not wired into the app and xterm.js stays the only engine and the default, so nothing changes for users; the release notes of the Android default (#2094) must call out the widths, the Alt+arrow form, reflow and the dropped primary-selection writes.
- @lazysh/account-usage@1.79.1
  - @lazysh/common@1.79.1
  - @lazysh/display-idle@1.79.1
  - @lazysh/et-transport@1.79.1
  - @lazysh/mosh-transport@1.79.1

## 1.79.0

### Patch Changes

- 51fd7f4: Compile the app's native terminal bridge with the `native-terminal` feature in CI and run its real-core tests (the local PTY, the 100-session churn, the core's input encoding and the transport cases) in a new `native-terminal-bridge` job, so a change to the terminal core crate that breaks the bridge fails on its pull request instead of reaching `main` unnoticed (#1620). The 100-session churn test now waits for the core to finish parsing a session's last output instead of reading the screen the moment the PTY closes, which failed on a loaded host.
- 3d71ef8: Refuse to stage or publish a release package that is more than 1.5 times the size measured on v1.62.0, and record the measured sizes of every published package in the release documentation. Release tooling only; installed applications do not change.
- 20cc3da: Record which tmux or rmux server a hook's pane belongs to. A pane id such as `%7` is unique only inside one server, so a report from `tmux -L work` and one from the default server could carry the same id; the companion now adds `paneServer` (`tmux:work`, `rmux:default`) read from the `TMUX` or `RMUX` socket path, the Agents panel's report details show it, and a socket given with `-S` records none. The field is optional in the snapshot, so an older companion or client works unchanged.
- @lazysh/account-usage@1.79.0
  - @lazysh/common@1.79.0
  - @lazysh/display-idle@1.79.0
  - @lazysh/et-transport@1.79.0
  - @lazysh/mosh-transport@1.79.0

## 1.78.2

### Patch Changes

- 2005943: Extend the Android tmux acceptance case: it now splits a window's pane top/bottom and zooms and unzooms the new pane from the Sessions panel (the tmux client's display is the witness, also after a detach and reattach), and the host checks that the original pane process is untouched. Test-only; no behaviour changes.
- @lazysh/account-usage@1.78.2
  - @lazysh/common@1.78.2
  - @lazysh/display-idle@1.78.2
  - @lazysh/et-transport@1.78.2
  - @lazysh/mosh-transport@1.78.2

## 1.78.1

### Patch Changes

- e163639: Let the native terminal bridge receive the text a soft keyboard or an IME committed (#1791, part of #1328): a `text` event reaches the terminal verbatim, whatever keyboard protocol or bracketed paste the program enabled. The core is not wired into the app, so nothing changes for users: xterm.js stays the only engine and no setting or default changes.
- 2355d62: Extend the Android shared Herdr navigation case: it now drives the Sessions panel's Herdr browser to create a workspace, rename it, split its pane down and zoom it, and the host reads the workspace back from Herdr (label, directory, two panes and the zoom flag) while the navigation receivers stay at zero bytes. Test-only; no behaviour changes.
- 08ac1dd: Teach the shared Rust terminal core to answer the colour queries programs send to pick a light or dark scheme (default foreground, background and cursor with `OSC 10`, `11` and `12`, and the palette with `OSC 4`) from a theme in its configuration, with the replies xterm.js gives (#1314). The core is not wired into the app and xterm.js stays the only engine and the default, so nothing changes for users; this removes one recorded difference before a native engine can be offered as an opt-in.
- @lazysh/account-usage@1.78.1
  - @lazysh/common@1.78.1
  - @lazysh/display-idle@1.78.1
  - @lazysh/et-transport@1.78.1
  - @lazysh/mosh-transport@1.78.1

## 1.78.0

### Minor Changes

- 3911078: Attach files and open previews of development servers from a local desktop session.
- 0eb9271: Add Check for updates to the Host companion installation panel and run the host's own `lazysh-agent update` command when available.

### Patch Changes

- f64ec4c: Verify the Agent board in the Linux desktop app with real companion hook events: one row per session in Needs you, Working and Done, grouped by project and host, a pending approval listed above the board and answered from it. Test and documentation only. No user-visible behaviour changes.
- 7da1e6b: Read terminal state through the TerminalAdapter in the terminal end-to-end specs (#1703): a new Playwright fixture (`e2e/fixtures/terminalState.ts`) takes rows, viewport, selection, geometry and the input element from the adapter of the terminal on screen, and `terminal-ime`, `terminal-swiftkey`, `terminal-selection`, `terminal-clipboard`, `herdr-switch-tap` and `mosh-resize` use it instead of xterm's `.xterm-*` DOM. Test code only; no product behaviour changes, and the specs keep every assertion and pass unchanged on xterm.js at the desktop and phone viewports.
- @lazysh/account-usage@1.78.0
  - @lazysh/common@1.78.0
  - @lazysh/display-idle@1.78.0
  - @lazysh/et-transport@1.78.0
  - @lazysh/mosh-transport@1.78.0

## 1.77.2

### Patch Changes

- 7fd3f2a: Add the host browser's input as client components, driven in the developer-only prototype viewer and covered by a real-Chromium test: a Control switch that is off at every start and sends nothing while off, tap, double tap, long press, drag, Select, pinch with Zoom page, and the phone keyboard with composition, accents, emoji and key chords. Not in the app until the host browser view ships; no default changes.
- @lazysh/account-usage@1.77.2
  - @lazysh/common@1.77.2
  - @lazysh/display-idle@1.77.2
  - @lazysh/et-transport@1.77.2
  - @lazysh/mosh-transport@1.77.2

## 1.77.1

### Patch Changes

- b377e2e: Let the native multiplexer commands (tmux, Herdr and Zellij discovery, session lists, tmux and Zellij actions and the Zellij tab list) run against a local desktop session as argument lists, with a Rust `PATH` lookup and an owner-checked `~/.local/bin` fallback for Herdr. The interface still hides these views for local sessions, and SSH sessions behave as before.
- 9254cea: Build the shared terminal runtime for Android arm64 and x86_64 (#2098, part of #1312 and #1302): the Herdr binding's build script maps `aarch64-linux-android` and `x86_64-linux-android` to the Zig targets of libghostty-vt, and CI checks and links the runtime for both ABIs with the pinned NDK. Build and CI only; nothing runs on Android, the app does not use the runtime yet, and xterm.js stays the only engine.
- @lazysh/account-usage@1.77.1
  - @lazysh/common@1.77.1
  - @lazysh/display-idle@1.77.1
  - @lazysh/et-transport@1.77.1
  - @lazysh/mosh-transport@1.77.1

## 1.77.0

### Minor Changes

- b4b60b0: Start an agent in a new Git worktree, or in a chosen folder, from the Agent view's empty state.

### Patch Changes

- 8fb356d: Add the tmux and Zellij launch primitive (#1141): a confirmed plan that checks the agent, optionally creates a Git worktree and starts the agent's literal argv in a new tmux window or Zellij pane of the attached session, returning the new pane's ID. Backend only: nothing in the app calls it yet, and no defaults change.
- cb119e8: Add the keyboard side of an Android native terminal surface for developer builds: an app-owned `InputConnection` that holds composing text on the device, turns autocorrect and prediction edits into the shortest edit on the host and never replays an edit it cannot follow, and forwards hardware keys as key identities for the shared core to encode. Nothing in the app creates it yet, so xterm.js stays the only engine and the default and nothing changes for users; this is groundwork for the Android native-engine opt-in.
- @lazysh/account-usage@1.77.0
  - @lazysh/common@1.77.0
  - @lazysh/display-idle@1.77.0
  - @lazysh/et-transport@1.77.0
  - @lazysh/mosh-transport@1.77.0

## 1.76.0

### Minor Changes

- 0f9abbf: Check a sign-in hint against the host's listeners. A new native command asks the host which process listens on the port a sign-in command printed (the host companion's `lazysh-agent listeners`, or `ss` and `lsof` for a companion that predates it) and tells whether the listener started within two minutes before or half a minute after the hint, is older, is another user's, or is not there; `confirmHint` turns a series of answers into one confirmation, counting a listener that appeared after the port was empty. Nothing is tunnelled and no screen uses it yet.

### Patch Changes

- @lazysh/account-usage@1.76.0
  - @lazysh/common@1.76.0
  - @lazysh/display-idle@1.76.0
  - @lazysh/et-transport@1.76.0
  - @lazysh/mosh-transport@1.76.0

## 1.75.1

### Patch Changes

- 7514d76: Verify through the real Android app that Mosh runs the configured server path on the configured single-port UDP range, with the host confirming the UDP port the owned mosh-server holds.
- 7514d76: Verify through the real Android app that Auto falls back to the trusted SSH terminal and reports why Mosh and Eternal Terminal were skipped, and that forced Eternal Terminal reaches an owned `etserver`. The official ET 7.0.0 fixture build now lives in one script shared by the Linux runtime and Android SSH parity jobs.
- @lazysh/account-usage@1.75.1
  - @lazysh/common@1.75.1
  - @lazysh/display-idle@1.75.1
  - @lazysh/et-transport@1.75.1
  - @lazysh/mosh-transport@1.75.1

## 1.75.0

### Minor Changes

- 57e0866: Show the last response's context for Claude Code in the Usage view and the recorded context remaining (window minus the last response) where the transcript records a window; unknown stays unknown.

### Patch Changes

- dd08c7c: Add a performance regression gate for the native terminal core to CI (#1341): a separate, non-required job (pushes to `main` only) runs the core's parse, frame, allocation, scrollback and memory metrics against limits and fails when one regresses, and proves on every run that it fails on an injected slowdown and on injected allocations. Nothing in the app changes: xterm.js stays the only terminal engine and the default, and no setting or default changes.
- 71cad89: Prepare screen-reader access for a native terminal surface: a hidden, bounded mirror of the visible rows with a polite announcement log, and a rule that a session read with a screen reader never gets a terminal engine that cannot reach one. xterm.js stays the only engine and nothing offers another one yet, so terminal behaviour and defaults do not change.
- @lazysh/account-usage@1.75.0
  - @lazysh/common@1.75.0
  - @lazysh/display-idle@1.75.0
  - @lazysh/et-transport@1.75.0
  - @lazysh/mosh-transport@1.75.0

## 1.74.0

### Minor Changes

- f2eaf0d: Add the sign-in tunnel engine: a loopback listener on the host CLI's callback port that forwards one checked browser request per connection to the host over the session's SSH connection, with a request guard, per-host consent policy, caps and a one-shot lifetime. Groundwork for automatic SSO sign-in from the device (#1504); nothing in the app starts a tunnel yet.

### Patch Changes

- 2fdde45: Record the cold start of the WebAssembly build of the terminal core against xterm.js in Node, as measured evidence for the terminal engine decision (#1323). Benchmark script and raw results only: the terminal engine is unchanged, xterm.js with its DOM renderer stays the only engine and the default, and no setting or default changes.
- @lazysh/account-usage@1.74.0
  - @lazysh/common@1.74.0
  - @lazysh/display-idle@1.74.0
  - @lazysh/et-transport@1.74.0
  - @lazysh/mosh-transport@1.74.0

## 1.73.1

### Patch Changes

- bd84bc4: Add the native terminal engine's adapter (control plane only) and make it pass the terminal adapter contract suite against a stand-in core. Nothing selects it yet, so terminal behaviour and defaults do not change; xterm.js stays the only engine.
- eac00bf: Keep the Android startup cover over a rendering WebView until its first frame is painted, so the app no longer flashes the page's earlier placeholder frame after the cover leaves. The WebView stays inert behind the cover, the cover keeps its logo instead of showing the lock controls while it waits, and a 300 ms limit keeps the app from ever staying covered.
- @lazysh/account-usage@1.73.1
  - @lazysh/common@1.73.1
  - @lazysh/display-idle@1.73.1
  - @lazysh/et-transport@1.73.1
  - @lazysh/mosh-transport@1.73.1

## 1.73.0

### Minor Changes

- abd2014: Answer a Claude Code agent's permission requests and questions from the Agent view under Herdr, as on tmux. For the agent of the focused Herdr pane the approval dock decides the hook request (matched by session id, because a Herdr hook has no tmux pane) and the open question is answered with the keys a person presses, through Herdr's own `agent send-keys`, on a stock or a guarded host.
- abd2014: Answer the list dialogs of Claude Code and Codex from the Agent view under Herdr, as on tmux: the `/model` and `/resume` pickers, the trust prompt, the plan decision and Codex's approval prompt. The Agent view reads the followed agent's pane through Herdr (`agent read`), shows the dialog as a card, and answers with the arrows and Enter a person presses through Herdr's own `agent send-keys`, reading the highlight back before Enter. The agent's report names what it waits for, so a permission request or a question keeps its own card. The header of a blocked Herdr agent now says what it waits for and since when. A typed free-text answer to a question under Herdr now picks the free-text row and goes to the pane as one literal line and its Enter.
- abd2014: Answer the questions and dialogs of the agent followed in a Zellij pane from the Agent view, as on tmux and Herdr. The host reads the agent's own pane (`zellij action dump-screen --pane-id`, new read-only command `zellij_agent_screen`) because the terminal shows Zellij's composite screen, the dialog card shows the list dialog that is open (`/model`, `/resume`, the trust prompt, the plan decision, Codex's approval prompt), and a tap sends the arrows and Enter a person presses with Zellij's own `send-keys`, which writes an arrow for the cursor-key mode of that pane, after reading the highlight back. A Claude Code question is answered with its option's digit, or a typed line and its Enter, through the same input. The host proves the pane runs the agent before every key.

### Patch Changes

- d6b93c0: Split the 2,500-line `App.test.tsx` client suite into ten per-area files that share one harness, so vitest runs them in parallel and no single file holds the client check's critical path. Test-only: no application behaviour changes.
- @lazysh/account-usage@1.73.0
  - @lazysh/common@1.73.0
  - @lazysh/display-idle@1.73.0
  - @lazysh/et-transport@1.73.0
  - @lazysh/mosh-transport@1.73.0

## 1.72.0

### Patch Changes

- 17ebbc2: Keep the Usage view's intro text behind a disclosure and show its recorded-usage panel again.
- 2320cc2: Bind a remote approval to the exact Zellij or Herdr pane its hook runs in: the request carries `zellij:<session>:<pane>` or `herdr:<session>:<pane id>` in its hash and decision, and any other pane, session or multiplexer is refused.
- 5962a51: Add a developer-only native terminal surface host to the Android app: a `SurfaceView` stacked below the page that a native terminal engine will draw on, placed from a DOM element and kept across stop and start and Activity recreation. Release builds refuse every command and nothing in the app calls it yet, so xterm.js stays the only engine and the default and nothing changes for users; this is groundwork for the Android native-engine opt-in.
- 9dddd58: Map the History lines setting to the byte budget of the native terminal core, so the core keeps at least that many rows of plain, coloured and syntax-highlighted output at any width instead of a fixed number of bytes that held 5,300 rows at 80 columns and 2,200 at 200. `terminal_core_open` now takes the setting in lines. The native core is not reachable from the app yet and xterm.js stays the only engine, so terminal behaviour does not change and no defaults change.
- @lazysh/account-usage@1.72.0
  - @lazysh/common@1.72.0
  - @lazysh/display-idle@1.72.0
  - @lazysh/et-transport@1.72.0
  - @lazysh/mosh-transport@1.72.0

## 1.71.0

### Minor Changes

- 9e0b1c3: Redesign the work rows of the Agent view: tool calls, thinking, folded activity and sub-agents as quiet tonal rows with a status mark and a chevron, the plan as a checklist whose chip fills as steps finish, and borderless question and failure cards.
- 9e0b1c3: Redesign the Agent view message box: a rounded field that grows with the text, round 44 px controls, a Send button that shows when a message is being delivered, and Commands and Files chips that insert / and @ for touch keyboards.
- 9e0b1c3: Redesign the frame of the Agent view: a two-line header with state and chips, a floating Jump to latest button, a typing-dots working line, an empty state, tinted errors and a compact layout for short windows.
- 9e0b1c3: Redesign how the Agent view reads a conversation: a compact prompt bubble, the answer as plain text in a centred column, code blocks with a language label, Copy code and syntax colours, GitHub-flavoured Markdown tables, restyled quotes, and the time a message was sent on a tap.

### Patch Changes

- 366455d: Check the native terminal core's data path against real servers in CI: a real OpenSSH server, the official mosh-server and the official Eternal Terminal server. A deterministic workload through a real PTY reaches a core byte-exact and in order (Mosh: its final screen arrives) with at most one credit window queued and no output message on the WebView channel. No user-visible change: the native terminal engine is not exposed in settings yet and xterm.js stays the only terminal.
- fcca240: Fix the toolbar paste key on the Linux desktop app: the window now has page clipboard access, so WebKitGTK allows the clipboard read instead of showing "Clipboard access was unavailable".
- @lazysh/account-usage@1.71.0
  - @lazysh/common@1.71.0
  - @lazysh/display-idle@1.71.0
  - @lazysh/et-transport@1.71.0
  - @lazysh/mosh-transport@1.71.0

## 1.70.0

### Minor Changes

- d64fc31: Stream an OpenCode session into the Agent view instead of polling it. `lazysh-agent transcript-watch` now takes `--agent opencode --path DATABASE --database-session ID` and watches the database together with its write-ahead log, where OpenCode's newest rows sit until a checkpoint, so a reply that grows or a tool result that lands reaches the view within a second. The view opens the same live channel for an OpenCode pane as for Claude Code and Codex, and falls back to polling when the host companion is older.
- a7c46e9: Detect sign-in callbacks in terminal output. When a command on the host (`aws sso login`, `codex login`, `gcloud auth login`, `wrangler login`, `terraform login`, `vault login -method=oidc` and similar) prints an authorize URL whose `redirect_uri` is `http://localhost:PORT`, the native output path now notices it, also while the WebView is suspended, and announces a sign-in hint (port, callback path, identity provider host, whether the URL carries a PKCE challenge) to the app. Colours, hyperlinks, a URL the program wrapped and any chunking of the output are handled; dev-server addresses, redirects to public hosts, ports below 1024 and URLs over 4096 bytes are ignored, and no query value (`code`, `state`) is ever kept. Nothing is tunnelled or opened yet: the hint is only reported.

### Patch Changes

- 31a2337: Require a regression test or a stated reason on every `fix(...)` pull request: an AGENTS.md rule, a "Regression test" section in the pull request template and the bug template, and a `regression-test` check that also lists the Appium regression specs by issue. Workflow only; no product change.
- fb49d1a: Compare the native terminal engine with xterm.js: 91 replayable screens (colours, cursor, editing, Unicode, alternate screen, modes, paste, resize, captures of vim, less, tmux, Claude Code, Codex, OpenCode, Zellij and Herdr, and the six captured Mosh frames), 75 key presses and 130 mouse reports run through xterm.js 5.5.0 and through the Rust core, with 28 differences recorded and explained. The comparison also fixed a defect in the core's mouse reporting: under any-event tracking a resting pointer sent a report for every pointer event in one cell, where xterm.js sends one. The core is not wired in as an engine you can choose yet, so nothing changes in the app; xterm.js stays the terminal engine.
- @lazysh/account-usage@1.70.0
  - @lazysh/common@1.70.0
  - @lazysh/display-idle@1.70.0
  - @lazysh/et-transport@1.70.0
  - @lazysh/mosh-transport@1.70.0

## 1.69.0

### Minor Changes

- 9bccde7: Let the host companion update itself to this app's version. Every command the app runs on a Linux or macOS host now carries the app's version in `LAZYSH_APP_VERSION` (companions that do not know it ignore it). When a companion that is older than the app updates itself, the Agents panel shows one non-blocking line, "Updating the host companion to X…", then the new version, and views that were waiting for a newer companion (the live conversation stream) ask again at once. Host companion settings gain **Companion updates** (Update automatically, Only tell me, Never) for a companion that has `lazysh-agent auto-update`. English, Brazilian Portuguese and Spanish.

### Patch Changes

- 5484ebb: Fix typing stopping in the terminal with the SwiftKey keyboard until Backspace was pressed (#1505): the terminal now notices that Android's WebView dropped a composition the keyboard erased whole, instead of waiting for an end that never comes and holding back every key after it.
- @lazysh/account-usage@1.69.0
  - @lazysh/common@1.69.0
  - @lazysh/display-idle@1.69.0
  - @lazysh/et-transport@1.69.0
  - @lazysh/mosh-transport@1.69.0

## 1.68.3

### Patch Changes

- e49e9b7: Keep the host adb server's own log (`adb-server-log.txt`, last 1 MiB) in the Android runtime artifact when a job fails, so an interrupted emulator transport records why the server dropped it (`connection terminated: <reason>`). Test infrastructure only; no product change.
- 910aef8: Run the companion's exact pane focus against a real stock Herdr server in the desktop acceptance: a live pane without focus becomes the only focused pane and its tab becomes the focused tab. Test coverage only; no product change.
- 8f2a455: Make the client's unit tests compile on Windows again: the ConPTY lifecycle test called `desktop::connect` without the `attach` argument added with local multiplexer attach, so no Windows step that builds the client library tests could run (#1905). Test-only; no user-visible change.
- @lazysh/account-usage@1.68.3
  - @lazysh/common@1.68.3
  - @lazysh/display-idle@1.68.3
  - @lazysh/et-transport@1.68.3
  - @lazysh/mosh-transport@1.68.3

## 1.68.2

### Patch Changes

- 8f2308a: Pin the Android tmux acceptance case's host readback for the window rename: a real-tmux test requires it to refuse a rename that reached an original window and an original pane that was replaced, and the parity matrix records that the create, rename and close step ran green on `main`. Test and documentation only; no behaviour changes.
- 24e0b21: Make the installed Windows GUI check blocking. It passed in a `main` run (run 43790076928, push of `b5668f94`, `native-desktop (windows-latest)`: the identity, `--host` and `--dir` scenarios, `3 pass`, `0 fail`), which was the condition for removing `continue-on-error` from its workflow step, so a failure of the installed application's window, saved-host dialog or singleton delivery on Windows now fails the job instead of being reported as a success. Test-only; the application is unchanged.
- @lazysh/account-usage@1.68.2
  - @lazysh/common@1.68.2
  - @lazysh/display-idle@1.68.2
  - @lazysh/et-transport@1.68.2
  - @lazysh/mosh-transport@1.68.2

## 1.68.1

### Patch Changes

- d998491: Retry a briefly busy local companion executable during version checks (#1923).
- d998491: For ordinary sessions, continue the Auto transport fallback sequence when a Mosh startup fails, instead of refusing with "Mosh connection ended before startup completed": the startup error the Mosh or Eternal Terminal worker reports now wins over the cancel that follows it. Once a Mosh multiplexer entry has been started, a failed startup retains its explicit non-fallback error.
- d998491: Keep changed terminal dialogs disabled until their safety delay has elapsed, reject stale option descriptions or pane checks, and keep pending answers from being re-enabled by older responses.
- @lazysh/account-usage@1.68.1
  - @lazysh/common@1.68.1
  - @lazysh/display-idle@1.68.1
  - @lazysh/et-transport@1.68.1
  - @lazysh/mosh-transport@1.68.1

## 1.68.0

### Minor Changes

- 8881a6b: Open and page through larger Codex conversations using a bounded full-history index.

### Patch Changes

- 8881a6b: Fix Android Appium CI task selection so the regression suite runs.
- 8881a6b: Fix the owned Android SSH parity job on the Ubuntu 22.04 CI runner (#1737): its host-side check of the Files fixture read the SFTP listing as OpenSSH 10 prints it (path-prefixed names) and found nothing in OpenSSH 8.9's bare names, so the job failed after the emulator cases had passed. The listing now accepts both. Test infrastructure only; the app is unchanged.
- 8881a6b: Open a conversation whose workflow has no summary file instead of refusing the page.
- 8881a6b: Show a clear notice when a Herdr agent conversation exceeds its supported size.
- 8881a6b: Accept the compaction line of a Codex conversation in the Agent view instead of refusing the page.
- @lazysh/account-usage@1.68.0
  - @lazysh/common@1.68.0
  - @lazysh/display-idle@1.68.0
  - @lazysh/et-transport@1.68.0
  - @lazysh/mosh-transport@1.68.0

## 1.67.1

### Patch Changes

- deedfe4: Mark the Agent board and remote-approval rows of the parity matrix that the real companion hook cases already proved on `main` (desktop owned OpenSSH, Android companion install) as verified, and list what remains. Documentation only. No user-visible behaviour changes.
- @lazysh/account-usage@1.67.1
  - @lazysh/common@1.67.1
  - @lazysh/display-idle@1.67.1
  - @lazysh/et-transport@1.67.1
  - @lazysh/mosh-transport@1.67.1

## 1.67.0

### Patch Changes

- 93d2e86: Add an Android instrumentation case that observes the operating system after a remote OSC 52 request is allowed (the system clipboard) and after Open in browser is tapped on a terminal link (an `ACTION_VIEW` intent for that URL). Test coverage only; no app behaviour changes.
- f25f379: Mark the Windows installed-application cases that passed in a `main` run (run 43790076928: identity, saved-host dialog, singleton `--host` and `--dir` delivery) in the parity matrix, and list what remains for the Windows GUI (the authenticated SSH terminal and saved-host add, edit, delete and persist). Documentation only. No user-visible behaviour changes.
- @lazysh/account-usage@1.67.0
  - @lazysh/common@1.67.0
  - @lazysh/display-idle@1.67.0
  - @lazysh/et-transport@1.67.0
  - @lazysh/mosh-transport@1.67.0

## 1.66.1

### Patch Changes

- @lazysh/account-usage@1.66.1
  - @lazysh/common@1.66.1
  - @lazysh/display-idle@1.66.1
  - @lazysh/et-transport@1.66.1
  - @lazysh/mosh-transport@1.66.1

## 1.66.0

### Minor Changes

- 1d41c8a: Answer the questions Codex asks from the Agent view. When Codex opens a `request_user_input` question on tmux, the dialog card above the message box shows the question, its place among the questions (`Question 1/2`) and the options with Codex's highlight, and a tap moves the highlight with the arrow keys, reads it back and presses Enter, as a person would. Codex then shows its next question as its own card. It works at a phone's width, where Codex wraps the question, both columns of an option and the footer. The card offers no **Cancel the dialog** for a question, because Esc interrupts Codex's turn there; the notes box (Tab) stays in the terminal and shows the banner that the agent waits there.

### Patch Changes

- ec3b23d: Make the installed Windows GUI check able to pass on a hosted runner, and drive saved hosts and singleton delivery through it. Its composite action carried a `timeout-minutes` key the runner refuses, so the action failed to load on `main` and the `continue-on-error` step reported success without executing a case; the bound now sits on the workflow step and a test rejects any composite step key the runner does not accept. Once it ran, every session failed with `DevToolsActivePort file doesn't exist`: the runner is elevated, and an elevated WebView2 host ignores the `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` variable EdgeDriver uses to open the debugging port, so the case now adds, and afterwards removes, the one machine policy entry that reaches `lazysh.exe`. The case runs as a scaffold with two more scenarios: a secondary `--host` launch is handed to the original window with its manual dialog intact and opens the selected saved host with zero connections, and a secondary `--dir` launch opens a local terminal whose shell reports that directory after real key presses. Test-only; the application is unchanged.
- 58c0db1: Record whether a native terminal surface can sit next to the app's web view on Linux (#1331, part of #1302): a prototype and its measurements on Wayland and X11, kept outside the app. Nothing changes for users: xterm.js stays the only engine and no setting or default changes.
- 2852a3b: Verify on the Android companion case that a report older than the seven-day retention is absent from the Agent board, and preflight the host script that ages it. Test and documentation only. No user-visible behaviour changes.
- 243fdd7: Compose CJK text through the real Android input method into the Chat composer in the owned emulator case: preedit updates, one commit, Stage in terminal and the terminal's Send, with the original receiver checked for the word once. Test and documentation only. No user-visible behaviour changes.
- bbd9ebe: Verify through the real Android app that a cut SSH route shows the lost-connection banner, that automatic retries are refused while it is down, that the banner closes and the same tmux pane returns when the route comes back with saved credentials, and that Close ends the session without reconnecting. The owned tmux job runs it against a relay the host can cut.
- 3dc7786: Open the Codex conversations the companion used to refuse in the Agent view: a record of any length up to the file bound is read and its text cut with a note, and a conversation over the size bound is reported as too large and no longer retried.
- 92d35cf: Measure the native terminal core against xterm.js on the exact bytes of the recorded terminal baseline (#1303, part of #1302): the benchmark workloads W2, W3 and W4 can now be written to files and parsed by both engines, and on one desktop host the core parses them 1.6 to 7.7 times faster than xterm.js's `write()` at the parse stage, with the final screens equal to the baseline's. Measurement and documentation only: the terminal engine is unchanged, xterm.js stays the only engine and the default, and no setting or default changes.
- 768d258: Record what a running Chrome does when it is asked to be controlled, and specify the separate screen that would attach to a user's normal browser (#1697, part of #1258). Measured on Chromium 157 with a headed browser on a virtual display and throwaway profiles: ticking "Allow remote debugging" at `chrome://inspect` opens a loopback WebSocket that answers no HTTP discovery request and holds every connection, even one with a wrong browser id, until a dialog on the host's screen is answered, with no timeout; every new connection needs its own click; and the phone cannot answer it, because the dialog is browser UI that the protocol neither lists, shows nor receives input for. The setting survives restarts, and an approved connection reaches cookies and every tab, so the relay's closed list is what protects them. Google Chrome 144, the debug flag on Google Chrome's default profile and a real display were not tried. Documentation only: nothing changes in the app, no screen is built, and the host browser stays off by default.
- c5167a9: Fix the Windows companion test run: the Codex session history test built its rollout path with a multi-segment join, so its expected path mixed `/` and `\` and never equalled the listing's path, and `native-desktop (windows-latest)` kept failing on `main` at the companion storage step. The fixture now joins one component at a time. Test-only; the history listing itself is unchanged.
- @lazysh/account-usage@1.66.0
  - @lazysh/common@1.66.0
  - @lazysh/display-idle@1.66.0
  - @lazysh/et-transport@1.66.0
  - @lazysh/mosh-transport@1.66.0

## 1.65.0

### Patch Changes

- 8170c44: Add an owned Android runtime case for Files and repository review over OpenSSH (#994, #1737): through the real UI it browses a host directory over SFTP, reads a text file and meets the not-UTF-8 and over-1-MiB refusals, then opens a Git repository and checks modified, staged and untracked entries, their diffs, a binary diff refusal, the history list, a historical commit's tree and file, and that leaving the review and returning reopens the remembered revision and file. The owned sshd gains an opt-in SFTP subsystem for this. Test infrastructure only; the app is unchanged.
- 390837c: Cancel an active Android QR camera capture in the owned emulator case and verify the camera is released and a late frame never previews. Test and documentation only. No user-visible behaviour changes.
- a6449cd: Make the tree-sample CPU test deterministic: its burner no longer spends more system time on clock reads than the 300 ms of user time it is meant to burn, which made the required `client` check fail on loaded runners. Test-only; no behaviour changes.
- bb02d69: Add a Chromium test for the two SwiftKey inputs that arrive as key events rather than text edits: Backspace over an empty terminal editor and Enter must each put exactly one byte on the wire (#1215). Test-only; no behavior change.
- e9489ff: Accept the slash Windows and browsers add after the host of a `lazysh://theme` link, so a theme link opened from Windows is offered for review instead of being dropped.
- @lazysh/account-usage@1.65.0
  - @lazysh/common@1.65.0
  - @lazysh/display-idle@1.65.0
  - @lazysh/et-transport@1.65.0
  - @lazysh/mosh-transport@1.65.0

## 1.64.2

### Patch Changes

- @lazysh/account-usage@1.64.2
  - @lazysh/common@1.64.2
  - @lazysh/display-idle@1.64.2
  - @lazysh/et-transport@1.64.2
  - @lazysh/mosh-transport@1.64.2

## 1.64.1

### Patch Changes

- e004398: Add an owned Android runtime case for browser previews over OpenSSH (#994, #1736): through the real UI it discovers an owned host listener with a one-port allowlist, opens it, checks that the WebView's iframe and a device loopback request both reach the host listener through the forward and that sshd opened a direct-tcpip channel to it, then closes the preview and ends the session and checks that the device loopback port refuses each time. Test infrastructure only; the app is unchanged.
- @lazysh/account-usage@1.64.1
  - @lazysh/common@1.64.1
  - @lazysh/display-idle@1.64.1
  - @lazysh/et-transport@1.64.1
  - @lazysh/mosh-transport@1.64.1

## 1.64.0

### Patch Changes

- 3b0b81d: Extend the Android tmux acceptance case: through the real UI it now creates a window and renames it from the Workspaces panel, then closes it from the tab strip with a held finger, the menu's Close and the confirmation, and the host checks that its own tmux tree showed each name in order and then only the original windows. Test-only; no behaviour changes.
- 28dfed6: Bind local agent hooks to a lasting copy of the bundled companion (#1666, part of #1132). Hook setup (status, install and remove) in a local session now first places an owner-only copy of the `lazysh-agent` beside the app in the managed directory (`<data>/lazysh/companion/`), written to a new file and renamed into place, and runs from there, so the hooks it writes keep working after the app exits; an AppImage runs the bundled companion from a mount that disappears with the app. A managed copy that is the user's own and at least as new as the bundled version is kept; an older or unsafe one is replaced. Discovery and every other command keep running the bundled companion, a companion found at the managed path or on the `PATH` is used as it is, and Windows (template-only hook setup) is unchanged. No defaults change, and nothing ships a bundled companion yet, so nothing changes for an install today.
- @lazysh/account-usage@1.64.0
  - @lazysh/common@1.64.0
  - @lazysh/display-idle@1.64.0
  - @lazysh/et-transport@1.64.0
  - @lazysh/mosh-transport@1.64.0

## 1.63.0

### Minor Changes

- a12aac2: Read Gemini CLI conversations in the Agent view.
- ea81e09: Show a Grok Build plan as the shared plan card in its conversation view: with the updated host companion, a Grok ACP `plan` update is one plan card with its steps and their state instead of a block of labeled text.
- b72e4a4: Keep a visible outline on the selected browser preview element.
- d71576e: Open a sign-in page on the device that runs lazysh: new `open_auth_url` and `inspect_auth_url` commands. A phone opens the page in an in-app browser tab (Chrome Custom Tabs on Android, `SFSafariViewController` on iOS) so lazysh stays in front; a desktop opens the system browser. A page whose redirect points at the device's own `localhost:PORT` opens only after something listens on that port. Android 10 and later cannot start a page from the background, so a request that arrives while another app is in front becomes a notification that opens the page when tapped. Nothing calls the commands yet: the consent banner and the tunnel engine arrive in later changes of the sign-in tunnel work (#1504).
- c68f90c: Change a Claude Code session's model from the Agent view on tmux: Switch model (/model) in the options sends one guarded /model and the agent's own model list opens as a card above the message box when the view can read it, else in the terminal.
- 744e3bb: Update the host companion on the host instead of downloading it on the phone. **Install companion** and **Update companion** now send the host a pin (version, size and SHA-256 verified from the release metadata) and the host downloads, verifies, self-tests and installs the companion itself; the phone fetches only the small metadata. Changed default: the phone's connection to GitHub is no longer used for the transfer.
- bd87796: Close tabs from the native tab strip and rename Zellij tabs: a long press on a Herdr tab, a Zellij tab or a tmux window opens a Rename and Close menu, and Close asks first with a confirmation that names the tab. The only tab is never offered for closing. Changed default: a long press on a tab that can be renamed opens this menu instead of going straight to the rename prompt.
- 29766ae: Open the pane that raised an agent notification. Opening an inbox row or tapping a desktop notification for an agent that ran in a tmux pane now also selects that pane (and brings its window forward) in the tmux terminal you are attached to, so the Agent view follows that agent and not another one in the session.

### Patch Changes

- 4539a49: Fix tapping a host file path printed in the terminal doing nothing on a touch screen: a tap now reads the path under the finger, asks the host whether the file exists and opens its sheet, as a mouse click does.
- 8582e9a: Verify through the Linux desktop application that Auto falls back to the trusted SSH terminal and reports why Mosh and Eternal Terminal were skipped.
- 8429ebb: Prove non-English local dictation with real inference: the multilingual tiny Whisper model transcribes a committed Brazilian Portuguese public sample with an explicit language and with automatic detection, and the English-only model refuses the language before decoding. The Linux runtime job downloads both pinned models and runs the case.
- 550c9a7: Add a source-linked desktop keyboard quick reference to the shortcuts guide. Documentation only: no behavior change.
- 164c590: Hold the Agent view message box while the agent has a dialog open, so a sent message and its Enter never answer the dialog by accident.
- 8a35538: Prepare keyboard parity for a native terminal engine on macOS, Windows and Linux: a key mapping that sends characters typed with Option or AltGr as characters, Option as Meta as Meta, and Option+Left and Option+Right as word movement on macOS, checked against what xterm.js sends on each platform. xterm.js stays the only engine and nothing offers another one yet, so terminal behaviour and defaults do not change.
- a4a98df: Teach the shared Rust terminal core to apply Mosh display frames as a top-anchored resize without reflow. The core is not wired into the app yet and xterm.js stays the only engine and the default, so nothing changes for users; this is groundwork for trying a native engine behind an explicit opt-in.
- 8be0b13: Record how the xterm.js WebGL renderer addon behaves at the phone grid, under a WebGL context loss and in an Android System WebView, as measured evidence for the terminal engine decision (#1323). Measurement and documentation only: the terminal engine is unchanged, xterm.js with its DOM renderer stays the only engine and the default, and no setting or default changes.
- a4eb5ba: Send what the shared Rust terminal core encodes, keys, mouse reports, bracketed paste, focus events and its answers to terminal queries, to the SSH, Mosh, Eternal Terminal or local terminal as bytes, under the same access checks as typed input. The core is not wired to a renderer or offered as a setting, and xterm.js stays the only engine and the default, so nothing changes for users; this is groundwork for trying a native engine behind an explicit opt-in.
- 5b99189: Let `local_connect` attach a tmux, Herdr or Zellij session on this device from a typed entry that becomes an argument list for the terminal's PTY, and bind tmux navigation to the attached terminal: the tmux, Herdr and server bindings move into one `Bindings` struct that SSH and local sessions share, and the tmux control client runs over any byte stream, here the pipes of a local `tmux -C attach-session` child. `tmux_jump` and `tmux_jump_snapshot` accept local session ids. The interface does not offer the choice yet, and SSH sessions behave as before.
- 6513740: Run the host companion commands in local sessions. The Agents board, approvals, transcripts, usage and history reads, companion settings, hook setup and notification checks now resolve a `local:` session through the host context and run `lazysh-agent` as argv on this device (beside the app, then the managed copy, then the `PATH`), without SSH or a shell. The interface still hides these views for local sessions; no default changes.
- 2e56fd9: Stop the Appium device run at once, with a non-zero exit and the holder's pid and age, when the device lock is still held after the wait (`LAZYSH_E2E_LOCK_TIMEOUT_S`, default 600 seconds), instead of starting workers that fail on missing hosts. Test infrastructure only; no product change.
- 0018e28: Measure the terminal adapter's write path against writing to xterm.js directly, and record which terminal engine slices have shipped. No terminal behaviour or default changes; xterm.js stays the only engine.
- e372f1d: Re-tap the ntfy notification permission Allow button during the Android native acceptance while the same owned prompt stays visible, so a dropped first tap no longer fails the F-Droid ntfy job.
- 3b3d62f: Serve the terminal session that has a view attached ahead of background sessions in the native terminal core's worker queue, with a bounded share for the background ones (#1339). With nine other sessions streaming, the time from a chunk arriving to the screen update being ready fell from about 100 to 320 microseconds to about 17 (plain text) and from about 1 to 2.4 milliseconds to about 0.16 (CJK and emoji) at the median on one desktop host. Nothing in the app uses the native core yet: xterm.js stays the only terminal engine and the default, and no setting or default changes.
- 5e71291: Record the four-multiplexer capability checklist with its CI evidence and the exact Windows-client limitation in the parity matrix, refresh the tmux, Herdr, Zellij and Jump navigation references, and document the supported versions and degraded capabilities in Durable workspaces. Documentation only; no behaviour or default changes.
- 499f8ca: Prove the dictation auto-send payloads against a real PTY: dictated text without Enter stays an unsubmitted line in an owned local terminal, a lone Enter submits it, and text plus Enter in one write runs as a command.
- e3990c0: Add the Appium smoke journeys for the Android app (terminal input and output, toolbar pages, side menu, disconnect and reconnect, Agent view of an owned Herdr host) and the `session-view-terminal`, `session-view-agent`, `toolbar-page-dot-*`, `agent-view` and `herdr-agent-row` test ids they use. The test ids are inert attributes; no behaviour of the app changes.
- 1cf33d2: Add the wgpu renderer of the native terminal engine as its own crate: a glyph atlas of fixed size with least-recently-used eviction, dirty-row batching, and no frame submitted while the screen is unchanged, checked pixel for pixel against the CPU reference renderer. It is not wired into the app yet and xterm.js stays the only engine and the default, so nothing changes for users; this is groundwork for trying a native engine behind an explicit opt-in.
- 3882807: Add a fictional, clearly labelled bug report example to the support guide, showing how to mark a check that was not run. Documentation only: no behavior change.
- 83d201b: Make the optional Herdr native CI build reuse hash-verified Zig package downloads and retry transient Ghostty dependency download failures, so a dropped connection no longer fails the job before its acceptance tests.
- c1bce22: Record the first runtime capture of the Android native launch (#582). On a Waydroid guest, a cold start and a restore after process death show a brief text placeholder between the branded cover and the workspace; warm start is clean. Documentation only: no behavior change, and the physical-device sequence is still unverified.
- ad6866a: Give the account-usage Cline store probe test hosted-runner headroom and report the stage a stalled probe stopped at. No user-visible behaviour changes.
- c536ddb: Extend the Android recreation test with the private keyboard command and with the activity that the file exchange and background session plugins read after the activity is recreated, so a plugin that keeps the first activity fails the instrumented run (#1462). Test-only; no behavior change.
- 60edade: Record how the wgpu terminal renderer prototype behaves on its OpenGL and OpenGL ES backends compared with Vulkan on the same GPU, as measured evidence for the terminal engine decision (#1323). Measurement and documentation only: the terminal engine is unchanged, xterm.js with its DOM renderer stays the only engine and the default, and no setting or default changes.
- 934c054: Teach the shared Rust terminal core to read the text of any rows of its screen and scrollback, optionally one column span, and to report where the visible rows sit in the buffer, with the same results as the xterm.js engine on a shared set of screens. This is what Herdr's phone navigation needs to find its switch button. The core is not wired into the app and xterm.js stays the only engine and the default, so terminal behaviour does not change and no defaults change.
- 4e99f9d: Keep the evidence of a stalled iOS host-form input in the hosted acceptance run: the workspace UI test times each tap and typed value, prints a bounded `LAZYSH_INPUT_STALL` line and retains a whole-screen screenshot when one blocks for 10 s or more, and retains a screenshot beside the typing observations when a typing-settle wait fails. Test-only; the app, the input, the assertions and the deadlines are unchanged.
- c8e4108: Teach the shared Rust terminal core to bring a reader who scrolled back into history to the live screen when typing or pasting is accepted, like xterm.js's `scrollOnUserInput`, so the reply to a key pressed from scrollback (a toolbar Enter confirming an agent menu) is never left out of view. The core is not wired into the app yet and xterm.js stays the only engine and the default, so nothing changes for users; this is groundwork for trying a native engine behind an explicit opt-in.
- 1c525ca: Refresh the Agent view parity reference and the per-agent table of the specification with what has shipped and what stays in the terminal. Documentation only: no behavior change.
- fd834d4: Add a Playwright rendering test for mixed Latin and CJK terminal rows: it selects a CJK fallback font through the font store, writes wide characters into a real xterm and checks the buffer cell widths and the rendered glyph columns. Test-only; the terminal itself is unchanged.
- a669d49: Run the Appium device suite on the API 36 emulator in CI (report-only): a path-filtered `native-android-appium` job with tier, quarantine and shard selection, one fresh-session retry per spec file with a flaky-spec job summary, JUnit and failure artifacts, a never-gating quarantine job and a nightly run. Test infrastructure only; no product change.
- 842454b: Fix the Windows companion test run: the Agent view history tests used POSIX-only folders that Windows rejects as relative, so `native-desktop (windows-latest)` failed on `main`. They now use a drive-qualified folder and Claude Code's `C--` project directory name on Windows. Test-only; the history listing itself is unchanged.
- 7e28620: Add a hosted Windows check that installs the packaged NSIS application, drives its real WebView2 window through the pinned `tauri-driver` 2.1.0 and the official Microsoft EdgeDriver that matches the installed runtime, verifies the installed image, native window and bundled About version and source revision, bounds shutdown, and uninstalls cleanly. Test infrastructure only; the application, its defaults and the release artifacts are unchanged.
- ba4cd22: Add a Linux desktop runtime measurement (cold start, startup CPU, idle CPU and memory of the built app) and record its first results. No user-visible behaviour changes.
- 8b92e7e: Test that the browser preview port filter and the remembered repository-review file survive a page reload (#994), and promote the desktop parity rows for untracked status, listener discovery and repository history that the green `native-linux-runtimes` run on `main` now proves. Test and documentation only; the app is unchanged.
- 5d09290: Cover Whisper model removal with a real-file Rust case: only the named model is deleted, a running transcription, a path outside the model directory and a missing model are refused, and the freed slot accepts a new import under the three-model limit.
- e537bc6: Keep the Google ntfy acceptance job on the Google APK it built instead of replacing it with the FOSS build before the native checks.
- f06bd55: Add a community glossary that defines SSH host, host-key fingerprint, terminal, host-side multiplexer, optional companion and recorded agent activity, and a community guides index that links it. Documentation only: no behavior change.
- c770443: Give the Appium device suite its owned SSH, Herdr and tmux hosts (forwarded to the guest with `adb reverse`), app install, reset and permission helpers, the connect-an-owned-host flow and deterministic data, and add the `host-transport` and `host-key-fingerprint` test ids to the host editor and the host key review.
- 2d5fbac: Give the optional guarded Herdr derivative an opt-in `lazysh-managed` build with its own fixed `lazysh-herdr` application namespace, so a managed server never shares configuration, sockets, state or logs with a stock Herdr on the same host, and prove it with real servers in the Herdr native job.
- 027ccd2: Run the real tmux clipboard browser cases in the client CI job instead of skipping them.
- Updated dependencies [272304e]
  - @lazysh/common@1.63.0
  - @lazysh/et-transport@1.63.0
  - @lazysh/account-usage@1.63.0
  - @lazysh/display-idle@1.63.0
  - @lazysh/mosh-transport@1.63.0

## 1.62.0

### Minor Changes

- 163c258: Stop a running background task from the Agent view by asking the agent to end it with its TaskStop tool.

### Patch Changes

- e0d72ec: Route the terminal pane's selection, search, paste, links, Herdr navigation, IME and Mosh resize handling through a terminal-engine adapter. xterm.js stays the only engine and the default; behaviour does not change. This is the groundwork for trying a second terminal engine behind an explicit opt-in.
- @lazysh/account-usage@1.62.0
  - @lazysh/common@1.62.0
  - @lazysh/display-idle@1.62.0
  - @lazysh/et-transport@1.62.0
  - @lazysh/mosh-transport@1.62.0

## 1.61.0

### Minor Changes

- d729225: Add a native tab strip above the terminal for Herdr, Zellij and tmux tabs, with a Herdr workspace switcher, agent state dots, a **+** for new tabs, long-press rename for Herdr tabs and workspaces and tmux windows, and a Show tab strip setting (Auto, Always, Never). On phones it is on by default for a multiplexer session with more than one tab.

### Patch Changes

- 8c374b7: Fix the Agent view prompt bubble covering the reply under it while the agent works, and show pasted text as a compact block instead of raw `pasted_content` tags.
- @lazysh/account-usage@1.61.0
  - @lazysh/common@1.61.0
  - @lazysh/display-idle@1.61.0
  - @lazysh/et-transport@1.61.0
  - @lazysh/mosh-transport@1.61.0

## 1.60.0

### Minor Changes

- 39bf577: Follow an OpenCode session in the Agent view on tmux and send to it: the pane's session is bound through OpenCode's database via the host companion and read like a Claude Code or Codex conversation, every prompt is written as one paste and Enter (OpenCode drops a short prompt written as a burst of keys), and Stop presses Escape twice with a short pause. The header shows the model, context in use and folder of the OpenCode session, read by the updated host companion.

### Patch Changes

- @lazysh/account-usage@1.60.0
  - @lazysh/common@1.60.0
  - @lazysh/display-idle@1.60.0
  - @lazysh/et-transport@1.60.0
  - @lazysh/mosh-transport@1.60.0

## 1.59.0

### Minor Changes

- 6d4fb75: Add a read-only **Session info** sheet to the Agent view options for Claude Code: the MCP servers and whether they connected, the skills, agent types and instruction files the session loaded, from a new `session.info` object of the conversation page.

### Patch Changes

- @lazysh/account-usage@1.59.0
  - @lazysh/common@1.59.0
  - @lazysh/display-idle@1.59.0
  - @lazysh/et-transport@1.59.0
  - @lazysh/mosh-transport@1.59.0

## 1.58.0

### Minor Changes

- 3939ff7: Answer Codex's approval prompt and its list dialogs (/model, /permissions, /review) from the Agent view with the keys a person presses, after reading the highlight back.

### Patch Changes

- @lazysh/account-usage@1.58.0
  - @lazysh/common@1.58.0
  - @lazysh/display-idle@1.58.0
  - @lazysh/et-transport@1.58.0
  - @lazysh/mosh-transport@1.58.0

## 1.57.0

### Minor Changes

- 5dfb34f: List OpenCode sub-agents in the Agent view's background-work panel, and read the OpenCode 2.2 conversation database that keeps parts inline.
- 5dfb34f: Report Codex sub-agents as background work so the Agent view lists them.

### Patch Changes

- 31be2b1: Add the Appium and WebdriverIO device regression suite scaffold for the Android app: pinned runner and driver, a device lock that restores window size, density, navigation mode, IME, animations, rotation and permissions, WebView context helpers, failure artifacts and a first smoke spec that reaches the empty home.
- @lazysh/account-usage@1.57.0
  - @lazysh/common@1.57.0
  - @lazysh/display-idle@1.57.0
  - @lazysh/et-transport@1.57.0
  - @lazysh/mosh-transport@1.57.0

## 1.56.1

### Patch Changes

- bedb030: Open the Agent view faster: ask the host for its Unix identity once per connection instead of before every companion command, read independent things together (the host's reports and the pane; the Herdr pane check and the conversation), and check the bound report once after the first read instead of before and after it. For a hook-bound tmux conversation the first message needs 4 SSH execs in a row instead of 14.
- @lazysh/account-usage@1.56.1
  - @lazysh/common@1.56.1
  - @lazysh/display-idle@1.56.1
  - @lazysh/et-transport@1.56.1
  - @lazysh/mosh-transport@1.56.1

## 1.56.0

### Minor Changes

- 00c3e7d: Fold the thinking of each turn into one timed **Thought for N s** row in the Agent view.
- 00c3e7d: Show Claude Code goal, plan-mode, recap and hook-failure records and Codex goal and compaction records as compact event lines in the Agent view.
- 87bb9c3: Say in the Agent view when a Claude permission request was answered in the terminal first, and send nothing for a tap on a request the host no longer lists.
- 87bb9c3: Offer the permission updates Claude Code suggests (allow and remember a rule, switch mode, add folders) in the approval card and the Agent view, each behind a confirmation that shows the exact rule and where it is kept, and let a denial carry a message the agent reads.

### Patch Changes

- 6650427: Fix Back leaving the app and the phone gestures losing the system gesture zones after Android recreates the app's window (a navigation-style switch, for example). The Back handler and the gesture plugin are rebound to the new window, and the launcher icon, keyboard, file and background-session plugins act on it too.
- @lazysh/account-usage@1.56.0
  - @lazysh/common@1.56.0
  - @lazysh/display-idle@1.56.0
  - @lazysh/et-transport@1.56.0
  - @lazysh/mosh-transport@1.56.0

## 1.55.0

### Minor Changes

- b4506f1: Add per-message and per-code-block copy, conversation search that opens folded tool rows, and a Conversation only choice to the Agent view.

### Patch Changes

- @lazysh/account-usage@1.55.0
  - @lazysh/common@1.55.0
  - @lazysh/display-idle@1.55.0
  - @lazysh/et-transport@1.55.0
  - @lazysh/mosh-transport@1.55.0

## 1.54.1

### Patch Changes

- cfdff22: Render the HTML that agents write and people paste in the Agent view through a strict sanitized allow-list instead of showing it as escaped text.
- 2740b7b: Add the Agent view load benchmark: a seeded Claude Code transcript generator, pages recorded from the real companion, a production-bundle benchmark page with a modelled SSH host and CPU throttling, and `docs/reference/agent-view-performance.md` with the measured baseline. No behaviour of the app changes.
- @lazysh/account-usage@1.54.1
  - @lazysh/common@1.54.1
  - @lazysh/display-idle@1.54.1
  - @lazysh/et-transport@1.54.1
  - @lazysh/mosh-transport@1.54.1

## 1.54.0

### Minor Changes

- e74bd92: List the earlier Claude Code and Codex sessions of a folder in the Agent view and open one read-only, with a **Resume in the terminal** action that stages the agent's own resume command for review, through a new `lazysh-agent history` companion command and `agent_history` app command.
- 95224be: Open a Claude Code sub-agent's own conversation from the Agent view, read from its files under the session directory.
- 95224be: Show Claude Code dynamic workflows in the Agent view as a live progress tree: the companion reads each run's summary and journal files, the view draws its phases with each agent's state, tokens and tool calls, and opens any agent's own conversation.

### Patch Changes

- @lazysh/account-usage@1.54.0
  - @lazysh/common@1.54.0
  - @lazysh/display-idle@1.54.0
  - @lazysh/et-transport@1.54.0
  - @lazysh/mosh-transport@1.54.0

## 1.53.0

### Minor Changes

- 9d0da93: Answer the list dialogs Claude Code opens (`/model`, `/resume`, `/rewind`, the folder trust prompt, the plan decision) from the Agent view on a tmux session: the dialog is read from the pane's terminal screen, shown as a card, and a choice is sent as arrow keys, a read-back and Enter through a new bounded `pick` input of the confirmed terminal input.

### Patch Changes

- @lazysh/account-usage@1.53.0
  - @lazysh/common@1.53.0
  - @lazysh/display-idle@1.53.0
  - @lazysh/et-transport@1.53.0
  - @lazysh/mosh-transport@1.53.0

## 1.52.0

### Minor Changes

- fc4e7e8: Show each tool call of the Agent view as one card with its result and each file edit as a diff card.

### Patch Changes

- @lazysh/account-usage@1.52.0
  - @lazysh/common@1.52.0
  - @lazysh/display-idle@1.52.0
  - @lazysh/et-transport@1.52.0
  - @lazysh/mosh-transport@1.52.0

## 1.51.0

### Minor Changes

- 7374c3b: Fix the phone gestures colliding with Android and Samsung One UI navigation gestures. On Android gesture navigation each gesture now starts from a visible handle placed from the live system gesture zones instead of the screen edge, edge swipes remain as an optional Gesture style (and as the default with three-button navigation), and a Test gestures page shows the zones. A swipe also starts in a band just beyond the system's Back and Home zones (inset + 4 dp up to inset + the zone width), so it does not compete with the system's edge gestures. Changed defaults: handles and bands instead of edge swipes on gesture navigation, and the edge zone width defaults to 40 dp (was 24) with a 96 dp maximum (was 48).
- 78ae7c6: Show the working state, elapsed time, turn tokens and running tool on one line above the Agent view composer.
- 587b2c7: Send from the Agent view to an agent that runs in a Zellij pane. The updated companion reports the Zellij session and pane of an agent's hooks, the Agent view of a terminal attached to that session follows (or lists) the agents that name one of its panes, and Send and Stop write to that exact pane through Zellij's own commands, only while it still runs the agent. Needs Zellij 0.45.1 or newer.

### Patch Changes

- 03c8b6d: Changed default: the toolbar page indicator is hidden until you change page, then fades in as three dots for two seconds inside the toolbar's bottom padding.
- @lazysh/account-usage@1.51.0
  - @lazysh/common@1.51.0
  - @lazysh/display-idle@1.51.0
  - @lazysh/et-transport@1.51.0
  - @lazysh/mosh-transport@1.51.0

## 1.50.0

### Minor Changes

- 9d7fb30: Show a failed Claude Code API call (usage limit, unreachable API, refused request) as an error card that says what to do next, from the recorded `isApiErrorMessage` assistant record.

### Patch Changes

- 54776ce: On phones, the side menu is now the one full-screen navigation page (hosts, Workspaces, Agents) instead of a separate partial-width Menu drawer; its tabs read Agents, Workspaces, Connections and a connected remote session opens on Agents instead of Connections.
- b7e63b5: Fix the client build after two merged Agent view changes both defined the permission-mode strings.
- a594aa6: Keep **Load earlier messages** available in the Agent view when live updates push the oldest loaded messages out of its 400-message window, instead of showing a false **Start of the session** marker, and prove that loading an older page keeps the line being read in place while a live update arrives.
- @lazysh/account-usage@1.50.0
  - @lazysh/common@1.50.0
  - @lazysh/display-idle@1.50.0
  - @lazysh/et-transport@1.50.0
  - @lazysh/mosh-transport@1.50.0

## 1.49.0

### Minor Changes

- b2a9d62: Switch Claude Code's permission mode from the Agent view on tmux: a new button sends one guarded Shift+Tab per tap and names the mode the terminal's own status line showed afterwards.
- deef2a8: Add a Floating composer view as a per-device option next to Docked: a small movable, collapsible panel over the terminal that keeps the terminal grid and toolbar in place and sits above the soft keyboard, with Send, Insert, attachments and the draft.
- 4f882e7: Show the agent's model, permission mode, context left, git branch and worktree in the Agent view header, from a new additive `session` object of the Claude Code and Codex conversation pages and watch frames.
- ecaf908: Open, view, download or copy a host file path printed in the terminal: absolute, `~/` and `./` paths (and relative ones once the shell reports its directory with OSC 7), with `:line:col`, become links only when the host confirms the file exists.

### Patch Changes

- b2a9d62: Allow the stock Herdr send command of the Agent view composer in the app capability, so a send on a stock Herdr host is no longer refused by the app before it reaches the host.
- @lazysh/account-usage@1.49.0
  - @lazysh/common@1.49.0
  - @lazysh/display-idle@1.49.0
  - @lazysh/et-transport@1.49.0
  - @lazysh/mosh-transport@1.49.0

## 1.48.0

### Minor Changes

- 16c4800: Read the Agent view's background work (sub-agents, background commands, monitors, workflows) from the host companion so the panel covers the whole conversation, shows a shell or monitor's output and flags launches with no recorded end as not confirmed.

### Patch Changes

- c191de9: Fix the Agent view composer on a stock Herdr host: Send now goes through Herdr's own agent prompt command to the followed agent's exact pane, and a failed send shows one compact notice that keeps the draft.
- @lazysh/account-usage@1.48.0
  - @lazysh/common@1.48.0
  - @lazysh/display-idle@1.48.0
  - @lazysh/et-transport@1.48.0
  - @lazysh/mosh-transport@1.48.0

## 1.47.0

### Minor Changes

- 4a816a8: Paste, drop or pick files in the Agent view composer as numbered `[Image #n]` / `[File #n]` tokens that expand to the uploaded host paths on send.
- fb9d5b7: Pin the latest plan or todo list of the agent above the composer in the Agent view as one chip with progress and the current step, expanding to the full list.
- 4a816a8: Send prompts of up to 64 KiB from the Agent view composer on tmux as one bounded, guarded paste.

### Patch Changes

- @lazysh/account-usage@1.47.0
  - @lazysh/common@1.47.0
  - @lazysh/display-idle@1.47.0
  - @lazysh/et-transport@1.47.0
  - @lazysh/mosh-transport@1.47.0

## 1.46.0

### Minor Changes

- f6e5dbb: Add a Show/Hide keyboard button for touch devices: one tap focuses the terminal input and asks Android for its keyboard, the next hides it without sending input, and the icon follows the real keyboard, including a system back dismissal. The toolbar keyboard key shares the same toggle.
- 52592f7: On phones in a connected session the top bar and the hamburger are gone: a swipe from the left edge opens a side menu that holds everything the top bar offered, and the terminal gains the freed height.
- 6ebb3d8: Show the PNG and JPEG images a user attached as a bounded preview control in the Agent view bubble, for Claude Code and (new in the companion) Codex conversations.

### Patch Changes

- @lazysh/account-usage@1.46.0
  - @lazysh/common@1.46.0
  - @lazysh/display-idle@1.46.0
  - @lazysh/et-transport@1.46.0
  - @lazysh/mosh-transport@1.46.0

## 1.45.0

### Minor Changes

- 268c2da: The status bar's usage item follows the agent in the current pane (Claude Code shows Claude, Codex shows Codex, and so on), falls back to the chosen default account when no agent is detected, and can be pinned to one account or hidden in Preferences. Changed default: it follows the agent instead of showing one fixed account.
- e88a7d1: Show a compact background-work panel above the Agent view composer for Claude Code: counts of running shells, monitors, sub-agents and workflows, a list for each counter, and a tree of sub-agents and workflows with elapsed time and tokens.

### Patch Changes

- @lazysh/account-usage@1.45.0
  - @lazysh/common@1.45.0
  - @lazysh/display-idle@1.45.0
  - @lazysh/et-transport@1.45.0
  - @lazysh/mosh-transport@1.45.0

## 1.44.0

### Minor Changes

- b76c8c7: Open or download the selected file from Files: Open with, Download and (Android) Share, with SFTP streaming, progress and cancel, confirmation for symbolic links and files over 50 MiB, no silent overwrite, and no system open of programs or scripts.
- cf8a0bf: Answer the open Claude Code question (single or multi-select, several questions, or typed text) from the Agent view on a tmux session, through a new bounded dialog-answer input of the confirmed terminal input.

### Patch Changes

- d770c55: Fix the agent job's moon base revision on pushes to main, which resolved to an empty ref and failed the job. Pull requests are unchanged.
- @lazysh/account-usage@1.44.0
  - @lazysh/common@1.44.0
  - @lazysh/display-idle@1.44.0
  - @lazysh/et-transport@1.44.0
  - @lazysh/mosh-transport@1.44.0

## 1.43.0

### Minor Changes

- e8d624f: Add the phone bottom menu opened by swiping up from the bottom edge, with composer and toolbar show/hide.
- f94c597: Add `@` file and folder completion to the Agent view composer, listing only paths below the folder the agent works in.
- 2eecf76: Switch between the terminal and the Agent view with a swipe on a phone in a connected session: swipe from the right edge toward the left to show the Agent view, and while it is shown swipe from the centre toward the right to return to the terminal. The two views slide as one page that follows the finger and settles on release; a short or interrupted swipe leaves the view unchanged. The swipe never starts while typing or editing text, nor inside horizontally scrollable content such as code blocks, diffs and tables. The Terminal | Agent buttons stay, and the choice is still remembered per saved host and multiplexer target.

### Patch Changes

- @lazysh/account-usage@1.43.0
  - @lazysh/common@1.43.0
  - @lazysh/display-idle@1.43.0
  - @lazysh/et-transport@1.43.0
  - @lazysh/mosh-transport@1.43.0

## 1.42.0

### Minor Changes

- d356489: Read the whole session in the Agent view: scroll up to load earlier messages without losing your place, Jump to start for the first message, read forward again from there, with at most 400 messages held at a time. Needs the new host companion; an older one keeps the latest messages and asks you to update.

### Patch Changes

- @lazysh/account-usage@1.42.0
  - @lazysh/common@1.42.0
  - @lazysh/display-idle@1.42.0
  - @lazysh/et-transport@1.42.0
  - @lazysh/mosh-transport@1.42.0

## 1.41.0

### Minor Changes

- 81297de: Add a slash-command palette, prompt-mode chips, prompt history, send receipts with Retry and a two-press Request stop to the Agent view composer.

### Patch Changes

- 739e91c: Run the workspace build, check, lint, test and acceptance tasks with moon instead of Turborepo. The `bun run` task names, the CI job names and the published artifacts are unchanged.
- @lazysh/account-usage@1.41.0
  - @lazysh/common@1.41.0
  - @lazysh/display-idle@1.41.0
  - @lazysh/et-transport@1.41.0
  - @lazysh/mosh-transport@1.41.0

## 1.40.0

### Minor Changes

- 65eaa38: Show the prompts typed while Claude Code works as read-only Queued cards in the Agent view, from a new bounded `queued` list in the companion's Claude conversation page and transcript-watch frames.

### Patch Changes

- @lazysh/account-usage@1.40.0
  - @lazysh/common@1.40.0
  - @lazysh/display-idle@1.40.0
  - @lazysh/et-transport@1.40.0
  - @lazysh/mosh-transport@1.40.0

## 1.39.0

### Minor Changes

- 68631cf: Add an Android-only Private keyboard in the terminal setting (off by default, saved on this device only) for keyboards that drop or change typed characters: while the terminal has focus, the keyboard is asked for private typing with no learning and no suggestions, so predictive text, autocorrect and swipe typing stop working there.

### Patch Changes

- e98336b: Fix the Herdr switch button disappearing while scrolling or with the keyboard open: Herdr sessions now show a switch button in the session header, outside the scrolling terminal, that opens Herdr Spaces.
- @lazysh/account-usage@1.39.0
  - @lazysh/common@1.39.0
  - @lazysh/display-idle@1.39.0
  - @lazysh/et-transport@1.39.0
  - @lazysh/mosh-transport@1.39.0

## 1.38.0

### Minor Changes

- 2a5bcf8: Bring the message box back to the Agent view as an always-present composer that binds itself to the terminal pane of the followed agent, so sending needs no Choose and Confirm steps.
- 6f7cd9e: Answer Claude Code permission requests from the Agent view: the pane agent's pending request appears above the conversation and Allow or Deny sends the hash-bound approval decision after the pane is re-verified.

### Patch Changes

- @lazysh/account-usage@1.38.0
  - @lazysh/common@1.38.0
  - @lazysh/display-idle@1.38.0
  - @lazysh/et-transport@1.38.0
  - @lazysh/mosh-transport@1.38.0

## 1.37.0

### Minor Changes

- 20f02cc: Name what an agent waits for (approval, question, plan decision or unknown) and since when: the companion records it from hook payloads, and the Agent view shows it in its header and session list, lists waiting sessions first and opens from a needs-you notification.

### Patch Changes

- b628dd7: Fix terminal URLs that wrap over several rows: soft-wrapped and conservatively detected hard-wrapped URLs (including inside boxed TUIs) are tapped as one whole address, trailing punctuation and unbalanced closing brackets are trimmed, OSC 8 hyperlinks use the same Open in browser / Copy URL confirmation and win over detection.
- @lazysh/account-usage@1.37.0
  - @lazysh/common@1.37.0
  - @lazysh/display-idle@1.37.0
  - @lazysh/et-transport@1.37.0
  - @lazysh/mosh-transport@1.37.0

## 1.36.0

### Minor Changes

- 5f13c20: Add an Arrows toolbar component that draws the four arrow keys as one inverted-T cluster in the toolbar's two rows, placeable as one chip in the toolbar editor and included in the default layout, and send the unmodified cursor keys as application cursor keys (ESC O A) while a program has that mode on. Changed default: the default toolbar's four separate arrow keys are now the Arrows component; saved layouts keep their separate arrow keys.
- e792eaa: Add an Insert button next to Send in the terminal composer: Send puts the draft on the input line and presses Enter, Insert puts it there without Enter (same bracketed-paste delivery), Ctrl+Enter sends and Ctrl+Shift+Enter inserts, and a failed write keeps the draft and the composer open.
- 0148fc9: The Agent view follows the agent of the current pane: under Herdr it opens the focused pane's conversation by itself and re-links when focus or the agent changes, lists the live agents when the pane has none, and offers Start Claude Code, Start Codex and the Herdr launcher when nothing runs. Changed default: it opens the current pane's chat instead of the last pick.

### Patch Changes

- 848a370: Add a developer-only prototype of the host browser: a hidden companion command that starts a throwaway Chrome-family browser on the host and a viewer page that only the Vite development server serves, with a real-browser CI test and a protocol-client unit test. It is off by default, absent from release builds and changes no default.
- f37cb2d: Fix moving between Herdr terminals opening the Android soft keyboard and shrinking the terminal: on touch screens no navigation focuses a terminal input any more, and a keyboard that is already open passes to the terminal you move to without closing.
- @lazysh/account-usage@1.36.0
  - @lazysh/common@1.36.0
  - @lazysh/display-idle@1.36.0
  - @lazysh/et-transport@1.36.0
  - @lazysh/mosh-transport@1.36.0

## 1.35.0

### Minor Changes

- 91e6abf: Add the edge-swipe gesture engine for phone sessions: swipes that start in a thin edge zone follow the finger and settle, and never run while you type, select text or scroll. The side menu, bottom menu and view-switch gestures build on it.

### Patch Changes

- 2870a04: Fix Backspace and word corrections from the phone keyboard (reported with SwiftKey) being skipped after a toolbar key or a mouse report: Backspace over typed text now always reaches the terminal, and wheel scrolling in a mouse-tracking program no longer ends the keyboard edit record.
- @lazysh/account-usage@1.35.0
  - @lazysh/common@1.35.0
  - @lazysh/display-idle@1.35.0
  - @lazysh/et-transport@1.35.0
  - @lazysh/mosh-transport@1.35.0

## 1.34.0

### Minor Changes

- d5a8ca9: Update the Agent view in real time. A bound Claude Code or Codex conversation now streams over one host companion channel (`lazysh-agent transcript-watch`) instead of a full page read every 2 seconds: new messages, a reply that grows and a tool result that lands on an older turn change their card in place, without a page replace or a jump of the reading position. The thread shows Agent is working or waiting from the recorded turn state, polls every 2 seconds with a note when the stream cannot open, marks the thread stale while it reconnects, and asks you to update an older host companion.

### Patch Changes

- d455f37: Restore sliding between the toolbar pages in the compact terminal toolbar without making it taller: swipe sideways, or use the page indicator, between the keys, a Tools page with Find and Copy, and a Snippets page with saved snippets and chords. Changed default: the More keys key is removed and the default toolbar's second row gains an enter key in its place; saved layouts keep every key.
- @lazysh/account-usage@1.34.0
  - @lazysh/common@1.34.0
  - @lazysh/display-idle@1.34.0
  - @lazysh/et-transport@1.34.0
  - @lazysh/mosh-transport@1.34.0

## 1.33.4

### Patch Changes

- a653d76: Fix the Files view not resolving paths that start with `~`: `~`, `~/x`, `$HOME/x` and `${HOME}/x` now expand to the SSH user's home as reported by the host's SFTP server, the resolved absolute path is shown, and `~otheruser` is refused with a clear message.
- @lazysh/account-usage@1.33.4
  - @lazysh/common@1.33.4
  - @lazysh/display-idle@1.33.4
  - @lazysh/et-transport@1.33.4
  - @lazysh/mosh-transport@1.33.4

## 1.33.3

### Patch Changes

- 7f16dce: Fix the Agent view header spending a third of a phone screen on chrome: the header, Back and Enter buttons and unverified notices are one compact row with an options button, token counters leave the message flow, harness-injected records such as task notifications show as compact event lines instead of raw tags in a user bubble, and the composer is one line with a visible Stage in terminal button.
- @lazysh/account-usage@1.33.3
  - @lazysh/common@1.33.3
  - @lazysh/display-idle@1.33.3
  - @lazysh/et-transport@1.33.3
  - @lazysh/mosh-transport@1.33.3

## 1.33.2

### Patch Changes

- f8c530b: Make the terminal fill all the free screen area: no margin above it, no side gutter, and one or two more columns of text on a phone, so it sits edge to edge like other mobile SSH clients.
- @lazysh/account-usage@1.33.2
  - @lazysh/common@1.33.2
  - @lazysh/display-idle@1.33.2
  - @lazysh/et-transport@1.33.2
  - @lazysh/mosh-transport@1.33.2

## 1.33.1

### Patch Changes

- 59b5cf0: Resize Mosh sessions for the soft keyboard so responsive programs can redraw their prompts above it.
- @lazysh/account-usage@1.33.1
  - @lazysh/common@1.33.1
  - @lazysh/display-idle@1.33.1
  - @lazysh/et-transport@1.33.1
  - @lazysh/mosh-transport@1.33.1

## 1.33.0

### Minor Changes

- d837a6b: Let you resize the terminal toolbar with a Toolbar key height slider (28 to 56 px, default 32 px) in Preferences, saved on this device and applied live.

### Patch Changes

- @lazysh/account-usage@1.33.0
  - @lazysh/common@1.33.0
  - @lazysh/display-idle@1.33.0
  - @lazysh/et-transport@1.33.0
  - @lazysh/mosh-transport@1.33.0

## 1.32.0

### Minor Changes

- fc027c4: Make the terminal toolbar a compact, fixed grid of equal-width keys like other mobile SSH clients: no sliding pages, 32 px keys, a status bar that yields its height on a short phone window, and a More keys list for Find, Copy and saved snippets and chords. Changed default: two rows of nine keys with the arrows in an inverted T; saved layouts keep every key.

### Patch Changes

- @lazysh/account-usage@1.32.0
  - @lazysh/common@1.32.0
  - @lazysh/display-idle@1.32.0
  - @lazysh/et-transport@1.32.0
  - @lazysh/mosh-transport@1.32.0

## 1.31.2

### Patch Changes

- 8be56c4: Make Android notification settings reachable after notification permission is denied, and ask for the permission after the first session opens instead of during its connection.
- @lazysh/account-usage@1.31.2
  - @lazysh/common@1.31.2
  - @lazysh/display-idle@1.31.2
  - @lazysh/et-transport@1.31.2
  - @lazysh/mosh-transport@1.31.2

## 1.31.1

### Patch Changes

- ad04578: Keep the verified stable tag and GitHub release writable when other workflow changes merge while a release builds.
- @lazysh/account-usage@1.31.1
  - @lazysh/common@1.31.1
  - @lazysh/display-idle@1.31.1
  - @lazysh/et-transport@1.31.1
  - @lazysh/mosh-transport@1.31.1

## 1.31.0

### Minor Changes

- 4a8f4b3: Browse this device's files and review its Git repositories from a local desktop session.

### Patch Changes

- 4c075b5: Fix finger scrolling in Herdr sessions whose host cannot serve guarded history, which showed Unavailable on every swipe.
- 7a1168b: Fix Chat's View choice snapping back to Recorded messages in WebKit apps after switching Agent to Codex, and run the native Chat recorded-conversation and card cases on Linux and Android.
- @lazysh/account-usage@1.31.0
  - @lazysh/common@1.31.0
  - @lazysh/display-idle@1.31.0
  - @lazysh/et-transport@1.31.0
  - @lazysh/mosh-transport@1.31.0

## 1.30.5

### Patch Changes

- a738e6f: List only live Herdr agents in Agent view, open the selected agent's conversation as native chat, and say so when the host companion must be updated.
- @lazysh/account-usage@1.30.5
  - @lazysh/common@1.30.5
  - @lazysh/display-idle@1.30.5
  - @lazysh/et-transport@1.30.5
  - @lazysh/mosh-transport@1.30.5

## 1.30.4

### Patch Changes

- a0b0603: Dismiss a boot-time system error dialog on the Android CI emulator before native acceptance starts, so the app window keeps focus.
- @lazysh/account-usage@1.30.4
  - @lazysh/common@1.30.4
  - @lazysh/display-idle@1.30.4
  - @lazysh/et-transport@1.30.4
  - @lazysh/mosh-transport@1.30.4

## 1.30.3

### Patch Changes

- c2aa152: Print the failed case, its message and first app frame when Android CI instrumentation fails, and name the failing touch-receipt flags of the D-pad acceptance.
- @lazysh/account-usage@1.30.3
  - @lazysh/common@1.30.3
  - @lazysh/display-idle@1.30.3
  - @lazysh/et-transport@1.30.3
  - @lazysh/mosh-transport@1.30.3

## 1.30.2

### Patch Changes

- 933719e: Fix finger scrolling in Herdr sessions on hosts without the guarded Herdr build, which showed Unavailable on every swipe.
- @lazysh/account-usage@1.30.2
  - @lazysh/common@1.30.2
  - @lazysh/display-idle@1.30.2
  - @lazysh/et-transport@1.30.2
  - @lazysh/mosh-transport@1.30.2

## 1.30.1

### Patch Changes

- dc223b5: Show app language choices as a checked list.
- @lazysh/account-usage@1.30.1
  - @lazysh/common@1.30.1
  - @lazysh/display-idle@1.30.1
  - @lazysh/et-transport@1.30.1
  - @lazysh/mosh-transport@1.30.1

## 1.30.0

### Minor Changes

- f39e536: Show each detected multiplexer's version with a Supported or Limited badge, hide Jump To on tmux older than 3.4, import synced hosts whose default multiplexer kind is unknown, and report non-POSIX host shells explicitly.

### Patch Changes

- @lazysh/account-usage@1.30.0
  - @lazysh/common@1.30.0
  - @lazysh/display-idle@1.30.0
  - @lazysh/et-transport@1.30.0
  - @lazysh/mosh-transport@1.30.0

## 1.29.3

### Patch Changes

- 0e794d4: Use a segmented cursor-shape picker in terminal preferences.
- @lazysh/account-usage@1.29.3
  - @lazysh/common@1.29.3
  - @lazysh/display-idle@1.29.3
  - @lazysh/et-transport@1.29.3
  - @lazysh/mosh-transport@1.29.3

## 1.29.2

### Patch Changes

- 020ce44: Wait for a free SSH channel opening instead of failing extra preview connections, so discovery marks every HTTP listener and pages with many requests load through a forward.
- @lazysh/account-usage@1.29.2
  - @lazysh/common@1.29.2
  - @lazysh/display-idle@1.29.2
  - @lazysh/et-transport@1.29.2
  - @lazysh/mosh-transport@1.29.2

## 1.29.1

### Patch Changes

- 0b0f52e: Detect attached Herdr agents in Agent view and keep finger scrolling separate from agent question input.
- @lazysh/account-usage@1.29.1
  - @lazysh/common@1.29.1
  - @lazysh/display-idle@1.29.1
  - @lazysh/et-transport@1.29.1
  - @lazysh/mosh-transport@1.29.1

## 1.29.0

### Minor Changes

- 2b1358f: Toggle the Agent view with a keyboard shortcut.

### Patch Changes

- @lazysh/account-usage@1.29.0
  - @lazysh/common@1.29.0
  - @lazysh/display-idle@1.29.0
  - @lazysh/et-transport@1.29.0
  - @lazysh/mosh-transport@1.29.0

## 1.28.2

### Patch Changes

- c3798f6: Organize guides, reference and explanations for easier navigation.
- @lazysh/account-usage@1.28.2
  - @lazysh/common@1.28.2
  - @lazysh/display-idle@1.28.2
  - @lazysh/et-transport@1.28.2
  - @lazysh/mosh-transport@1.28.2

## 1.28.1

### Patch Changes

- 0958675: Pin the Parakeet model archive the publisher re-uploaded on 2026-11-07, verify all four extracted files, and report a replaced archive clearly.
- @lazysh/account-usage@1.28.1
  - @lazysh/common@1.28.1
  - @lazysh/display-idle@1.28.1
  - @lazysh/et-transport@1.28.1
  - @lazysh/mosh-transport@1.28.1

## 1.28.0

### Minor Changes

- 94b17c9: Switch a session between its terminal and a live Agent view, with Both side by side on wide desktop layouts; Codex hooks can report their conversation for automatic binding.

### Patch Changes

- @lazysh/account-usage@1.28.0
  - @lazysh/common@1.28.0
  - @lazysh/display-idle@1.28.0
  - @lazysh/et-transport@1.28.0
  - @lazysh/mosh-transport@1.28.0

## 1.27.1

### Patch Changes

- ac467c1: Support Herdr 0.9.3 through 0.9.5, and explain a Herdr workspace, tab or pane that was closed on the host instead of showing Herdr's raw error.
- @lazysh/account-usage@1.27.1
  - @lazysh/common@1.27.1
  - @lazysh/display-idle@1.27.1
  - @lazysh/et-transport@1.27.1
  - @lazysh/mosh-transport@1.27.1

## 1.27.0

### Minor Changes

- 6f06a27: Group agent board reports by project on the connected host, and archive reports on this device until the agent reports again or the report ages out.

### Patch Changes

- @lazysh/account-usage@1.27.0
  - @lazysh/common@1.27.0
  - @lazysh/display-idle@1.27.0
  - @lazysh/et-transport@1.27.0
  - @lazysh/mosh-transport@1.27.0

## 1.26.1

### Patch Changes

- 395dde1: Keep a wheel or trackpad scroll that lands in the same frame as new terminal output: the terminal now moves to the history the scroll reached instead of staying on the live screen.
- @lazysh/account-usage@1.26.1
  - @lazysh/common@1.26.1
  - @lazysh/display-idle@1.26.1
  - @lazysh/et-transport@1.26.1
  - @lazysh/mosh-transport@1.26.1

## 1.26.0

### Minor Changes

- aea6aab: Save attachments to a private, uniquely named file under the host's `/tmp` by default instead of the login directory; an explicit destination path still saves there.

### Patch Changes

- @lazysh/account-usage@1.26.0
  - @lazysh/common@1.26.0
  - @lazysh/display-idle@1.26.0
  - @lazysh/et-transport@1.26.0
  - @lazysh/mosh-transport@1.26.0

## 1.25.1

### Patch Changes

- bcec7e8: Keep the Android soft keyboard closed after tapping a Herdr workspace, tab or pane switch, also on wide layouts such as a phone in landscape or a tablet; tapping the terminal or the keyboard toolbar key still opens it.
- @lazysh/account-usage@1.25.1
  - @lazysh/common@1.25.1
  - @lazysh/display-idle@1.25.1
  - @lazysh/et-transport@1.25.1
  - @lazysh/mosh-transport@1.25.1

## 1.25.0

### Minor Changes

- a89a721: Deliver relay events through an Apprise API stateful key with `--destination-format apprise`, optional proxy Bearer token, repeatable `--apprise-tag`, and finite `partial` and `rejected` receipts that the host companion also accepts on replay; push setup help now names the relay destinations and links the relay guide.

### Patch Changes

- 5dd1d1d: Detach the tmux navigation control client cleanly before closing its SSH channel or transport. On tmux older than 3.8, closing the transport while tmux still had output queued for that client left the client, and therefore the tmux server, running forever after lazysh disconnected. lazysh now ends control mode first, waits up to 500 ms for tmux to confirm, and only then closes the channel.
- 0ebee54: Keep the newest Mosh output and the cursor line on screen when the soft keyboard opens: the remote screen keeps its rows and the terminal pans to the cursor instead of shrinking.
- @lazysh/account-usage@1.25.0
  - @lazysh/common@1.25.0
  - @lazysh/display-idle@1.25.0
  - @lazysh/et-transport@1.25.0
  - @lazysh/mosh-transport@1.25.0

## 1.24.0

### Minor Changes

- e508487: Add Ctrl/Cmd+Shift+A and Ctrl/Cmd+Shift+W, gesture actions and toolbar keys that open Agents and Workspaces and return to the terminal; plain-terminal two-finger swipes up and down now open them by default.
- 1eb11f5: Detect lost SSH, Mosh and ET connections, retry automatically with saved credentials and backoff, reattach tmux or Herdr on success, and close the session when the lost-connection banner is dismissed.

### Patch Changes

- @lazysh/account-usage@1.24.0
  - @lazysh/common@1.24.0
  - @lazysh/display-idle@1.24.0
  - @lazysh/et-transport@1.24.0
  - @lazysh/mosh-transport@1.24.0

## 1.23.0

### Minor Changes

- 1bd1e51: Rebuild Preferences as a grouped settings list with section headers, value previews, sub-pages, action rows for related surfaces and a settings search.

### Patch Changes

- @lazysh/account-usage@1.23.0
  - @lazysh/common@1.23.0
  - @lazysh/display-idle@1.23.0
  - @lazysh/et-transport@1.23.0
  - @lazysh/mosh-transport@1.23.0

## 1.22.0

### Minor Changes

- 201c558: Show Workspace tools as swipeable, labelled carousel pages that size to the page in view and remember the last page across reconnects and restarts.

### Patch Changes

- @lazysh/account-usage@1.22.0
  - @lazysh/common@1.22.0
  - @lazysh/display-idle@1.22.0
  - @lazysh/et-transport@1.22.0
  - @lazysh/mosh-transport@1.22.0

## 1.21.0

### Minor Changes

- ae09622: Redesign the app chrome as subtle borderless controls with glass surfaces and a restrained accent that replaces the default cyan.
- b79a85b: Show images and files attached from the terminal composer as numbered inline `[Image #n]` and `[File #n]` chips that delete atomically and expand to the uploaded paths on send.

### Patch Changes

- @lazysh/account-usage@1.21.0
  - @lazysh/common@1.21.0
  - @lazysh/display-idle@1.21.0
  - @lazysh/et-transport@1.21.0
  - @lazysh/mosh-transport@1.21.0

## 1.20.0

### Minor Changes

- fcd7063: Split the terminal toolbar into a Tools page and a Snippets page that slide horizontally, with page indicators, overscroll-to-next-page and a remembered last page.

### Patch Changes

- @lazysh/account-usage@1.20.0
  - @lazysh/common@1.20.0
  - @lazysh/display-idle@1.20.0
  - @lazysh/et-transport@1.20.0
  - @lazysh/mosh-transport@1.20.0

## 1.19.0

### Minor Changes

- 1695c0c: Declutter the Herdr Spaces tree: compact space cards with one status summary, tabs and panes one indentation step in, single-line rows with `~` paths, pane counts on collapsed tabs and space actions in an overflow or long-press menu.
- 4bb1b92: Show an ongoing Android notification with the active session count while lazysh keeps terminal sessions running in the background; tapping it returns to the workspace, and it is removed after the last session ends. Android 13+ asks for notification permission once on the first session.

### Patch Changes

- @lazysh/account-usage@1.19.0
  - @lazysh/common@1.19.0
  - @lazysh/display-idle@1.19.0
  - @lazysh/et-transport@1.19.0
  - @lazysh/mosh-transport@1.19.0

## 1.18.2

### Patch Changes

- 942bb91: Keep finger scrolling responsive after a pause in history while the on-screen keyboard holds a word in composition, including full-screen agents with mouse reporting, and stop a toolbar key that sends the composed word from blocking later drags and long-presses.
- @lazysh/account-usage@1.18.2
  - @lazysh/common@1.18.2
  - @lazysh/display-idle@1.18.2
  - @lazysh/et-transport@1.18.2
  - @lazysh/mosh-transport@1.18.2

## 1.18.1

### Patch Changes

- 4fa31f0: Keep the phone Preferences heading and its Close button on screen after adding toolbar keys from Available keys.
- @lazysh/account-usage@1.18.1
  - @lazysh/common@1.18.1
  - @lazysh/display-idle@1.18.1
  - @lazysh/et-transport@1.18.1
  - @lazysh/mosh-transport@1.18.1

## 1.18.0

### Minor Changes

- 9b63d05: Add a pinch that zooms the multiplexer pane, short and long header pulls, long-press toolbar key actions and level-aware gesture defaults for tmux, Herdr, Zellij and plain terminals.

### Patch Changes

- @lazysh/account-usage@1.18.0
  - @lazysh/common@1.18.0
  - @lazysh/display-idle@1.18.0
  - @lazysh/et-transport@1.18.0
  - @lazysh/mosh-transport@1.18.0

## 1.17.1

### Patch Changes

- 46c4f00: Find the documented per-user Herdr installation on supported Unix hosts while preserving command PATH precedence.
- @lazysh/account-usage@1.17.1
  - @lazysh/common@1.17.1
  - @lazysh/display-idle@1.17.1
  - @lazysh/et-transport@1.17.1
  - @lazysh/mosh-transport@1.17.1

## 1.17.0

### Minor Changes

- 8c15fb0: Redesign the phone-first surfaces: agent lists with status rings, collapsible status sections and tags shared with the agent inbox, compact host rows, a floating tab bar, grouped settings lists and a true-black default theme.

### Patch Changes

- 2f4a19d: Keep the software keyboard's editor connection when arming a terminal toolbar modifier.
- @lazysh/account-usage@1.17.0
  - @lazysh/common@1.17.0
  - @lazysh/display-idle@1.17.0
  - @lazysh/et-transport@1.17.0
  - @lazysh/mosh-transport@1.17.0

## 1.16.0

### Minor Changes

- c671436: Read theme JSON or share codes from the Android clipboard through the native clipboard path, with validation and an explicit preview, and add the Amber Android launcher icon through launcher aliases that keep the running workspace open.
  
  Updating an existing Android install changes the launcher component from `.MainActivity` to `.LauncherDefault`, so some launchers may move or drop a home-screen icon pinned under the previous version.

### Patch Changes

- 16c8b45: Return the terminal to the live screen after toolbar keys and chord buttons, as keyboard input does.
- @lazysh/account-usage@1.16.0
  - @lazysh/common@1.16.0
  - @lazysh/display-idle@1.16.0
  - @lazysh/et-transport@1.16.0
  - @lazysh/mosh-transport@1.16.0

## 1.15.0

### Minor Changes

- af98930: Create Herdr workspaces and Git worktrees from Spaces, optionally starting a detected agent in the new workspace's first pane after the user reviews the exact remote commands.
- 75166b8: Add opt-in keyboard dismissal when scrolling past the bottom of local terminal history, preserving remote scrolling and requiring positively idle input.

### Patch Changes

- dc18c14: Show focused mobile agent activity details with contextual Back and list-position restoration.
- e054793: Fix Android biometric-protected credentials failing to save or unlock after a successful fingerprint, and the biometric resume lock stalling on its second prompt.
- @lazysh/account-usage@1.15.0
  - @lazysh/common@1.15.0
  - @lazysh/display-idle@1.15.0
  - @lazysh/et-transport@1.15.0
  - @lazysh/mosh-transport@1.15.0

## 1.14.0

### Minor Changes

- 61371ba: Add terminal text selection with touch handles, edge auto-scroll through local history for multi-screen selections, and floating Copy, Select all and Copy screen actions; raw buffer text is copied.

### Patch Changes

- 31a5fc0: Keep the opened Chat transcript reader, its reading position and unsent draft when returning from the terminal or another session view. Following pauses while hidden, confirmed terminal destinations are still released on leaving, and reported-history readers still retire.
- 7ad3229: Find the owned Android recorded Conversation Refresh control by its accessible name, matching the icon-only Refresh button, so the Refresh observation reaches the real control instead of finding no text-labelled button. This test-only repair keeps the single-button, enabled, started-then-settled and exact-message assertions and does not change application behavior.
- @lazysh/account-usage@1.14.0
  - @lazysh/common@1.14.0
  - @lazysh/display-idle@1.14.0
  - @lazysh/et-transport@1.14.0
  - @lazysh/mosh-transport@1.14.0

## 1.13.0

### Minor Changes

- 2dd690e: Arrange terminal toolbar keys by drag and drop, with keyboard and single-tap alternatives, and lay the toolbar out in one to three rows. The default stays one row with the same keys, and older clients read multi-row toolbars as one row.
- 6c02544: Redesign pending approval cards and the agent inbox: approvals show the agent and tool, project and request age, the full tool input, a live expiry countdown, a side-by-side Deny/Allow pair and a project/session/pane summary; the inbox groups events into foldable Needs you, Working and Done sections with status rings, relative times and icon actions, and moves monitoring controls into a collapsible settings group.
- 2b4841e: Show a live Herdr agent's lifecycle state when Herdr reports Unknown, as Herdr 0.9.3 does for an idle Codex prompt. If the pane's Herdr-reported session ID is unique among live panes and matches exactly one companion report from the same connection, the pane shows Working, Needs attention or Done. Herdr's own states take precedence, workspace and tab summaries stay Herdr's, and a pane without an exact match stays Unknown.
- 4b44d33: Extend the Ctrl/Cmd+K palette into a keyboard-operable command palette over hosts, open sessions, workspace tools and application actions, also opened by Ctrl/Cmd+Shift+P from a focused terminal. Files previews PNG, JPEG, GIF and WebP images up to 2 MiB, shows SVG only as an image from a blob URL so its scripts never run, and renders Markdown through the Chat renderer without raw HTML, links or remote images.
- 3c65f15: Redesign the terminal composer as a full-height sheet over the unchanged terminal and make its primary Send action paste the draft, then press Enter once. A new Input preference, on by default, restores paste-only behavior when turned off.

### Patch Changes

- 9164118: Fully reveal each owned Android native select inside its scroll panel before the unchanged centre hit-test and native tap, so a recorded-source selector left partly clipped under the context navigation by an earlier keyboard scroll is no longer tapped through the navigation. This test-only repair keeps every geometry, ownership and chooser assertion and does not change application behavior.
- @lazysh/account-usage@1.13.0
  - @lazysh/common@1.13.0
  - @lazysh/display-idle@1.13.0
  - @lazysh/et-transport@1.13.0
  - @lazysh/mosh-transport@1.13.0

## 1.12.0

### Minor Changes

- abe7b15: Import SSH private keys from a file, reject public-key files with a specific error at inspection and connection, and document host-key pin custody.
- 62fe53b: Add an opt-in per-host option that asks the SSH server to set `LC_TERMINAL=lazysh` for new SSH terminals and multiplexer attachments. It is off by default, needs the server's `AcceptEnv` to admit `LC_TERMINAL`, and is not sent by Mosh or ET sessions.
- 86e89e4: Show plan, question and turn-state cards in native Chat. The companion projects recorded Claude Code `TodoWrite`, `AskUserQuestion` and `ExitPlanMode` calls, Codex `update_plan`, `request_user_input` and plan-mode items, and OpenCode `todowrite` and `question` parts into display-only cards. Conversation views for Claude Code, Codex and OpenCode V1 report a working, waiting, idle or stopped turn derived from recorded lifecycle records; anything else stays unknown. Question cards list the options and send the user to the terminal to answer, because Chat cannot choose options in an agent prompt. Existing tool cards, cursors and prompt targets are unchanged.

### Patch Changes

- 8826db9: Make recorded conversation draft controls compact and show attachments in a focused mobile view while retaining explicit staging, upload and confirmed-input behavior.
- b765278: Add support, security and code-of-conduct policies and a first-contribution walkthrough without changing runtime behavior.
- 7dab9a5: Admit each owned Android Mosh resize acceptance phase only after its observation stays unchanged, so a Mosh frame drawn before Herdr repaints or an intermediate keyboard layout no longer becomes the phase baseline. This test-only repair keeps every original resize, keyboard-crossing and guarded Herdr Chat receiver assertion and does not change terminal behavior.
- 9c5fa30: Display provider-reported prepaid spend-cap percentages without estimating unknown quotas or changing uncapped balances.
- f86dd1a: Keep a terminal reader in history while output streams and across width, height and Mosh viewport resizes, and keep bottom-following Mosh sessions following after the viewport grows.
- 19998d0: Reduce workspace clutter around the session manager action.
- Updated dependencies [5406843]
- Updated dependencies [816f09b]
  - @lazysh/account-usage@1.12.0
  - @lazysh/common@1.12.0
  - @lazysh/display-idle@1.12.0
  - @lazysh/et-transport@1.12.0
  - @lazysh/mosh-transport@1.12.0

## 1.11.0

### Minor Changes

- aa1e2f3: Add explicitly selected OpenCode recorded conversations with current projection refresh and unchanged confirmed terminal input boundaries.

### Patch Changes

- 24123ed: Never pause terminal typing when a keyboard edit cannot be sent safely; skip that edit and show a fading, non-blocking review notice instead.
- cd197f9: Preserve terminal Enter input delivered as an input-only line break, including the explicit toolbar Shift modifier.
- f05a3ce: Preserve owned terminal corrections delivered as paired keyless composition-text input events.
- @lazysh/account-usage@1.11.0
  - @lazysh/common@1.11.0
  - @lazysh/display-idle@1.11.0
  - @lazysh/et-transport@1.11.0
  - @lazysh/mosh-transport@1.11.0

## 1.10.4

### Patch Changes

- 8e3f647: Keep the visible scrollback line anchored when the terminal height changes.
  Keep validated forward deletions synchronized with subsequent terminal input without changing the deferred composition fallback.
  Preserve zero-code Process corrections and order subsequent hardware keypresses without duplicate input.
- 1ebc76a: Reclaim unused host .NET and Haskell toolchains before Google ntfy APK and system-image provisioning, preserving the active Android SDK/NDK and native acceptance gates.
- @lazysh/account-usage@1.10.4
  - @lazysh/common@1.10.4
  - @lazysh/display-idle@1.10.4
  - @lazysh/et-transport@1.10.4
  - @lazysh/mosh-transport@1.10.4

## 1.10.3

### Patch Changes

- 8ac0833: Replace competing workspace navigation layers with focused Workspaces and Agents destinations, compact session context and contextual desktop tools. Preserve the compact phone terminal, mounted sessions and input authority while refining branded glass navigation and readable work-state rows.
- ba14491: Bound the ntfy Android CI fixture userdata partition to 4 GiB so emulator startup fits hosted runner disk space.
- 0465ecb: Measure the existing synthetic Windows companion writer phases after native acceptance, including failed owners, while retaining mandatory acceptance and release receipt gates.
- @lazysh/account-usage@1.10.3
  - @lazysh/common@1.10.3
  - @lazysh/display-idle@1.10.3
  - @lazysh/et-transport@1.10.3
  - @lazysh/mosh-transport@1.10.3

## 1.10.2

### Patch Changes

- a706336: Preserve validated owned ASCII edits across Android IME fallback transactions without replaying the previous text or losing multi-character deletion. Retain input ownership, cancellation and unsupported-edit review.
- 20fa847: Keep Mosh repaint geometry synchronized with each complete server frame so keyboard, composer and viewport resizes do not duplicate the screen into local scrollback. Preserve existing history cells without reflow; narrow views can clip old history until widened.
- @lazysh/account-usage@1.10.2
  - @lazysh/common@1.10.2
  - @lazysh/display-idle@1.10.2
  - @lazysh/et-transport@1.10.2
  - @lazysh/mosh-transport@1.10.2

## 1.10.1

### Patch Changes

- e05e4a2: Make terminal composition compact, put uploaded attachment paths before secondary tools, guide notification setup, and separate live agents from reported activity while keeping pending approvals reachable.
- 3207d0c: Keep custom theme text readable on translucent navigation and short sheets by increasing backing opacity only when the palette needs it. Preserve bundled glass and solid reduced-transparency/forced-colors rendering.
- @lazysh/account-usage@1.10.1
  - @lazysh/common@1.10.1
  - @lazysh/display-idle@1.10.1
  - @lazysh/et-transport@1.10.1
  - @lazysh/mosh-transport@1.10.1

## 1.10.0

### Minor Changes

- f1d7feb: Add a recorded Codex Conversation reader with mode-aware turn replay, bounded protected fork/revert prefixes, explicit refresh and opt-in Follow. Records remains the default; recorded history does not establish a live agent or authorize requests.

### Patch Changes

- @lazysh/account-usage@1.10.0
  - @lazysh/common@1.10.0
  - @lazysh/display-idle@1.10.0
  - @lazysh/et-transport@1.10.0
  - @lazysh/mosh-transport@1.10.0

## 1.9.11

### Patch Changes

- f164bfc: Retain one closed, passive native finger-landing observation to distinguish terminal geometry and hit-target failures without changing gesture admission, deadlines or scrolling behavior.
- @lazysh/account-usage@1.9.11
  - @lazysh/common@1.9.11
  - @lazysh/display-idle@1.9.11
  - @lazysh/et-transport@1.9.11
  - @lazysh/mosh-transport@1.9.11

## 1.9.10

### Patch Changes

- b7aeb55: Extend owned Android SSH acceptance to verify toolbar Shift one-shot and pending-composition toggling, modified Enter, and momentary key appearance against the exact receiver stream.
- 9869796: Prevent the browser touch default only on admitted expanded D-pad direction gestures, preserving ordinary clicks, corner shortcuts and accessibility controls. Native Android long-press and IME behavior remain subject to the original acceptance case.
- f39cd05: Retain only closed native registration and enrollment phases after an unchanged ntfy challenge-confirmation failure. Preserve the original failure, deadlines and privacy guards; this is diagnostic evidence, not a confirmation or delivery fix.
- @lazysh/account-usage@1.9.10
  - @lazysh/common@1.9.10
  - @lazysh/display-idle@1.9.10
  - @lazysh/et-transport@1.9.10
  - @lazysh/mosh-transport@1.9.10

## 1.9.9

### Patch Changes

- 657ee0b: Qualify standalone Android Mosh interoperability independently from guarded client UI acceptance while preserving their existing deadlines and assertions.
- @lazysh/account-usage@1.9.9
  - @lazysh/common@1.9.9
  - @lazysh/display-idle@1.9.9
  - @lazysh/et-transport@1.9.9
  - @lazysh/mosh-transport@1.9.9

## 1.9.8

### Patch Changes

- 38bba29: Make toolbar Shift one-shot after the next key while retaining Shift throughout an already-held arrow or D-pad gesture. Allow turning Shift off without committing pending IME text; preserve explicit Control and Alt locks.
- @lazysh/account-usage@1.9.8
  - @lazysh/common@1.9.8
  - @lazysh/display-idle@1.9.8
  - @lazysh/et-transport@1.9.8
  - @lazysh/mosh-transport@1.9.8

## 1.9.7

### Patch Changes

- c525664: Add bounded passive native D-pad IME/geometry and final context-menu observations for Android acceptance diagnostics. This does not qualify or change D-pad behavior.
- 0c12b4c: Keep locale workflow acceptance aligned with compact native status recovery while preserving the visible case-sensitive untranslated reason.
- 82bfca4: Keep mobile Workspaces focused on Spaces with compact selected-session context and an explicit connected-session disclosure. Preserve the expanded desktop list, session selection and navigation state.
- @lazysh/account-usage@1.9.7
  - @lazysh/common@1.9.7
  - @lazysh/display-idle@1.9.7
  - @lazysh/et-transport@1.9.7
  - @lazysh/mosh-transport@1.9.7

## 1.9.6

### Patch Changes

- 9d70b38: Exercise repeated short Android finger drags and a continuous held drag against the existing owned Herdr receiver in the packaged native acceptance owner.
- 5b621d3: Retain bounded passive finger-scroll geometry and wheel metadata, plus closed owned-host history failure stages, without changing native gesture verdicts or input routing.
- b2574a4: Add native Linux acceptance for an isolated GTK reduced-motion preference, preserved keyboard focus and the original local terminal.
- 455bb4f: Retain bounded, closed native IME switch and terminal-tap ordering observations after editor admission fails, without changing input state, acceptance guards or deadlines.
- f8d9836: Retain only the HTTP status when release tag creation fails, preserving private response data and all publication guards.
- 9af806c: Preserve short finger-scroll distance across admitted gestures in the same active terminal while matching normal scrollback, mouse-report and alternate-buffer wheel semantics.
- @lazysh/account-usage@1.9.6
  - @lazysh/common@1.9.6
  - @lazysh/display-idle@1.9.6
  - @lazysh/et-transport@1.9.6
  - @lazysh/mosh-transport@1.9.6

## 1.9.5

### Patch Changes

- a539963: Add native Linux acceptance for public appearance settings, rendered text contrast, keyboard category navigation and focus restoration while preserving the original local terminal.

  Keep unavailable icon settings compact with explicit recovery, and prevent sidebar mode labels from breaking mid-word across narrow and enlarged-text layouts.
- 822ae17: Route vertical finger drags with selected terminal text through xterm’s ordinary wheel handling, including mouse-tracking multiplexers.
- @lazysh/account-usage@1.9.5
  - @lazysh/common@1.9.5
  - @lazysh/display-idle@1.9.5
  - @lazysh/et-transport@1.9.5
  - @lazysh/mosh-transport@1.9.5

## 1.9.4

### Patch Changes

- @lazysh/account-usage@1.9.4
  - @lazysh/common@1.9.4
  - @lazysh/display-idle@1.9.4
  - @lazysh/et-transport@1.9.4
  - @lazysh/mosh-transport@1.9.4

## 1.9.3

### Patch Changes

- 50b1569: Preserve slow sub-row finger movement in normal terminal scrollback without changing gesture sensitivity or mouse-report routing.
- @lazysh/account-usage@1.9.3
  - @lazysh/common@1.9.3
  - @lazysh/display-idle@1.9.3
  - @lazysh/et-transport@1.9.3
  - @lazysh/mosh-transport@1.9.3

## 1.9.2

### Patch Changes

- 0bc9cc4: Retain closed terminal review, ended-session, modal and pane-display context when Android IME editor admission fails.
- 42c2134: Suppress browser context menus on expanded D-pad controls while preserving their normal terminal input.
- 7dadc4e: Bind native companion installation acceptance to the installer panel rather than the shared hook styling class; retain strict action and outcome checks.
- e3e0e63: Dispatch complete Google/FOSS ntfy native-acceptance commands through the pinned emulator runner without changing provider guards or deadlines.
- e0f7115: Retain closed failure-only observations when owned native SSH control prompts fail admission, preserving the original deadline and failure.
- @lazysh/account-usage@1.9.2
  - @lazysh/common@1.9.2
  - @lazysh/display-idle@1.9.2
  - @lazysh/et-transport@1.9.2
  - @lazysh/mosh-transport@1.9.2

## 1.9.1

### Patch Changes

- dce0ea9: Retain bounded focus, viewport, touch-action and context-menu evidence in Android D-pad failure diagnostics without changing input behavior.
- @lazysh/account-usage@1.9.1
  - @lazysh/common@1.9.1
  - @lazysh/display-idle@1.9.1
  - @lazysh/et-transport@1.9.1
  - @lazysh/mosh-transport@1.9.1

## 1.9.0

### Minor Changes

- eb37ec3: Offer Firebase-free UnifiedPush enrollment and authenticated event display in Google Android builds with explicit provider selection, and add opt-in Gotify delivery through the self-hosted notification relay.

### Patch Changes

- 86ef821: Make Android protected-receiver changed-read checks deterministic by restoring the original fixture size before each observation.
- e9c15fc: Align browser acceptance with dedicated Preferences screens and settle pointer hover transitions before checking attachment control styling.
- fb3388c: Persist the selected Android push provider before explicit controls so late Firebase cleanup markers cannot change the chosen transport after restart.
- @lazysh/account-usage@1.9.0
  - @lazysh/common@1.9.0
  - @lazysh/display-idle@1.9.0
  - @lazysh/et-transport@1.9.0
  - @lazysh/mosh-transport@1.9.0

## 1.8.4

### Patch Changes

- b6487ee: Add bounded passive pointer/capture and rendered-direction evidence to Android D-pad acceptance without changing production input or gesture budgets.
- e882bae: Retain a closed failure-only summary of cached completed native Window dispatch events and relative timings without changing Android D-pad input or acceptance budgets.
- 3ea1476: Navigate Preferences through focused category screens, simplify workspace and agent chrome, and refine accessible glass and motion treatments.
- af07d0f: Identify failed Herdr host teardown stages using closed post-stop observations and preserve the original test failure when cleanup also fails.
- f77f54f: Retain a bounded failure-only comparison of the owned Android IME receiver wire without exporting input or changing runtime assertions.
- 05e9410: Keep owned Android autocomplete corrections editable when the keyboard leaves its caret inside the composing range.
- 8ee297e: Preserve a previously admitted raw SSH fixture receiver's normal exit between process-identity observations while retaining replacement, live ownership and exact-byte checks.
- cd99c29: Admit vertically dominant terminal finger drags and preserve coalesced native scroll distance before finger lift.
- 1330e4c: Preserve physical and toolbar Shift+Enter as a modified Enter key so agent terminals can insert a newline without ordinary Enter submission.
- @lazysh/account-usage@1.8.4
  - @lazysh/common@1.8.4
  - @lazysh/display-idle@1.8.4
  - @lazysh/et-transport@1.8.4
  - @lazysh/mosh-transport@1.8.4

## 1.8.3

### Patch Changes

- 408e4a8: Retain closed failure-local D-pad phase and last validated receiver counts in Android native acceptance without changing gestures, budgets or input behavior.
- 2d4bab7: Use a minimum-sized standard Space for the house-owned Android test IME and cover its real framework measurement without changing packaged terminal input behavior.
- 1eda85b: Calibrate the ntfy acceptance release-assembly build allowance from two to four minutes after a measured two-worker build exceeded two minutes, preserving APK/trust checks, native assertions and outer test limits.
- 1e05652: Align the opt-in Android raw SSH receiver fixture with the existing bounded UI-host lifetime while preserving ordinary SSH and Mosh lifetimes and all input acceptance deadlines.
- eb70476: Give each owned SSH/SFTP fixture launch a private host-trust file so concurrent clients cannot rewrite another client's pin, preserving strict verification and cleanup.
- @lazysh/account-usage@1.8.3
  - @lazysh/common@1.8.3
  - @lazysh/display-idle@1.8.3
  - @lazysh/et-transport@1.8.3
  - @lazysh/mosh-transport@1.8.3

## 1.8.2

### Patch Changes

- 17ce060: Remeasure the Android native D-pad target after its initial keyboard-opening tap, preserving owned-window injection and exact receiver-byte acceptance.
- 1d4c8c5: Retain closed owned-tool failure observations and explicit validated native-receipt progress in ntfy acceptance failures, without changing process cleanup, deadlines or trust checks.
- 99422b0: Use the visible workspace Preferences action in Android D-pad acceptance and retain closed failure-only IME editor-clause diagnostics without changing input or acceptance behavior.
- @lazysh/account-usage@1.8.2
  - @lazysh/common@1.8.2
  - @lazysh/display-idle@1.8.2
  - @lazysh/et-transport@1.8.2
  - @lazysh/mosh-transport@1.8.2

## 1.8.1

### Patch Changes

- d36533a: Retain fixed test-only startup stage breadcrumbs when owned Mosh multiplexer acceptance fails, without changing connection errors or runtime behavior.
- f9150ac: Forward the pinned disposable Secret Service executable through the native GUI Turbo task and give Android raw-input acceptance fixtures an owned SSH root, preserving strict environment filtering and receiver ownership checks.
- 14597f5: Retain one closed distributor UI snapshot only after the native ntfy trust-topic flow fails, preserving the original navigation timing, action, deadline and failure.
- @lazysh/account-usage@1.8.1
  - @lazysh/common@1.8.1
  - @lazysh/display-idle@1.8.1
  - @lazysh/et-transport@1.8.1
  - @lazysh/mosh-transport@1.8.1

## 1.8.0

### Minor Changes

- 35722cf: Add held-pointer panning and paced arrow repeats to the expanded terminal D-pad, preserving single taps and stopping input on interruption or session replacement.

### Patch Changes

- @lazysh/account-usage@1.8.0
  - @lazysh/common@1.8.0
  - @lazysh/display-idle@1.8.0
  - @lazysh/et-transport@1.8.0
  - @lazysh/mosh-transport@1.8.0

## 1.7.8

### Patch Changes

- d015653: Prepare and independently verify a bounded positive-offset clock state only in the attested disposable Android ntfy fixture, restoring automatic time after verified app-state teardown.
- @lazysh/account-usage@1.7.8
  - @lazysh/common@1.7.8
  - @lazysh/display-idle@1.7.8
  - @lazysh/et-transport@1.7.8
  - @lazysh/mosh-transport@1.7.8

## 1.7.7

### Patch Changes

- 019bc6a: Add an owned Android packaged-terminal SSH checkpoint for fixed native IME correction/repeat transactions and stale InputConnection rejection; physical keyboard qualification remains separate.
- @lazysh/account-usage@1.7.7
  - @lazysh/common@1.7.7
  - @lazysh/display-idle@1.7.7
  - @lazysh/et-transport@1.7.7
  - @lazysh/mosh-transport@1.7.7

## 1.7.6

### Patch Changes

- 85195e3: Record closed native companion action-readiness diagnostics without changing install/reuse acceptance or its deadlines.
- @lazysh/account-usage@1.7.6
  - @lazysh/common@1.7.6
  - @lazysh/display-idle@1.7.6
  - @lazysh/et-transport@1.7.6
  - @lazysh/mosh-transport@1.7.6

## 1.7.5

### Patch Changes

- efb451e: Organize documentation around guided learning, task guides, reference and explanation, with a first SSH session and preserved security and platform limits.
- @lazysh/account-usage@1.7.5
  - @lazysh/common@1.7.5
  - @lazysh/display-idle@1.7.5
  - @lazysh/et-transport@1.7.5
  - @lazysh/mosh-transport@1.7.5

## 1.7.4

### Patch Changes

- c398f06: Verify session-first Workspaces, explicit Herdr setup disclosure and retained terminal navigation through the real Linux native app and owned SSH servers.
- @lazysh/account-usage@1.7.4
  - @lazysh/common@1.7.4
  - @lazysh/display-idle@1.7.4
  - @lazysh/et-transport@1.7.4
  - @lazysh/mosh-transport@1.7.4

## 1.7.3

### Patch Changes

- 2e41ca2: Prioritize existing app sessions in Workspaces, disclose healthy Herdr server setup, and refine compact themed navigation while preserving shared-focus warnings and session identity.
- a95d903: Prevent delayed terminal controls from taking focus away from an open credential dialog.
- @lazysh/account-usage@1.7.3
  - @lazysh/common@1.7.3
  - @lazysh/display-idle@1.7.3
  - @lazysh/et-transport@1.7.3
  - @lazysh/mosh-transport@1.7.3

## 1.7.2

### Patch Changes

- f9b908e: Add an owned Linux native GUI saved-credential reconnect checkpoint using a disposable Secret Service, with explicit trust/save/reconnect/forget and private-process cleanup.
- @lazysh/account-usage@1.7.2
  - @lazysh/common@1.7.2
  - @lazysh/display-idle@1.7.2
  - @lazysh/et-transport@1.7.2
  - @lazysh/mosh-transport@1.7.2

## 1.7.1

### Patch Changes

- 45c8b2f: Follow the visible Appearance disclosure before native iOS app-icon acceptance. Preserve actual icon confirmation, readback, restoration and existing wait limits.
- 222c1e2: Retain bounded host/device clock comparison diagnostics in owned Android ntfy acceptance receipts without changing notification admission or clock settings.
- @lazysh/account-usage@1.7.1
  - @lazysh/common@1.7.1
  - @lazysh/display-idle@1.7.1
  - @lazysh/et-transport@1.7.1
  - @lazysh/mosh-transport@1.7.1

## 1.7.0

### Minor Changes

- bcc7feb: Add opt-in V3 managed Amp system-plugin setup with protected ownership, shadow-aware removal and bounded V2 metadata compatibility.

### Patch Changes

- b988e84: Qualify manual Android Mosh attachment uploads with a valid image spanning multiple chunks and an unchanged pre-existing destination. This checkpoint does not establish closed-control recovery, file-picker/camera or Samsung device compatibility.
- @lazysh/account-usage@1.7.0
  - @lazysh/common@1.7.0
  - @lazysh/display-idle@1.7.0
  - @lazysh/et-transport@1.7.0
  - @lazysh/mosh-transport@1.7.0

## 1.6.0

### Minor Changes

- aad0990: Add opt-in version-2 hook discovery and inspected, profile-scoped Copilot hook setup while preserving version-1 compatibility, foreign settings and provider trust.

### Patch Changes

- b6c3bd3: Keep a held touch scroll on the stable terminal screen when output redraws its text spans. Preserve screen-reader mode and desktop hit testing.
- b6c3bd3: Normalize mouse-tracking touch scroll by finger travel instead of event frequency, retaining partial distance, original targeting and bounded wheel batches until the gesture ends. Keep the outer terminal canvas anchored during keyboard-sized resize and input visibility requests. Plain terminal history and physical wheel behavior remain unchanged.
- @lazysh/account-usage@1.6.0
  - @lazysh/common@1.6.0
  - @lazysh/display-idle@1.6.0
  - @lazysh/et-transport@1.6.0
  - @lazysh/mosh-transport@1.6.0

## 1.5.5

### Patch Changes

- da17fde: Qualify closing one SSH relay stream through its owned server subtree for Android upload-recovery testing. Refuse stale, missing or ambiguous server attribution and preserve the original Mosh UDP daemon. Android recovery UI acceptance remains separate.
- @lazysh/account-usage@1.5.5
  - @lazysh/common@1.5.5
  - @lazysh/display-idle@1.5.5
  - @lazysh/et-transport@1.5.5
  - @lazysh/mosh-transport@1.5.5

## 1.5.4

### Patch Changes

- @lazysh/account-usage@1.5.4
  - @lazysh/common@1.5.4
  - @lazysh/display-idle@1.5.4
  - @lazysh/et-transport@1.5.4
  - @lazysh/mosh-transport@1.5.4

## 1.5.3

### Patch Changes

- cd969ee: Correct native Android fixture Setup-state reads and whole-value clipboard replacement, and retain bounded visual-readiness observations without changing gesture or transport acceptance.
- @lazysh/account-usage@1.5.3
  - @lazysh/common@1.5.3
  - @lazysh/display-idle@1.5.3
  - @lazysh/et-transport@1.5.3
  - @lazysh/mosh-transport@1.5.3

## 1.5.2

### Patch Changes

- 11187d3: Refine mobile connected navigation with full-width agent/workspace views, compact accessible Herdr actions and progressive activity details while preserving terminal and session behavior.
- @lazysh/account-usage@1.5.2
  - @lazysh/common@1.5.2
  - @lazysh/display-idle@1.5.2
  - @lazysh/et-transport@1.5.2
  - @lazysh/mosh-transport@1.5.2

## 1.5.1

### Patch Changes

- @lazysh/account-usage@1.5.1
  - @lazysh/common@1.5.1
  - @lazysh/display-idle@1.5.1
  - @lazysh/et-transport@1.5.1
  - @lazysh/mosh-transport@1.5.1

## 1.5.0

### Minor Changes

- f0b0b94: Show optional read-only Herdr reported-session details with same-connection companion matches and explicit unverified/shared-reference labels. Path references remain private; input and Chat authority are unchanged.
- 8db8a98: Detect installed host agents and known profile locations before explicit hook setup. Let users select a target while preserving inspected installation plans, manual profile selection and provider trust decisions. Discovery never installs hooks or creates missing profiles.
- afc27ec: Add explicit managed Cline root lifecycle plugin setup and profile discovery. Preserve existing plugin restrictions and require inspected install/remove plans; configuration does not establish live reporting.

### Patch Changes

- 9f2c42f: Make reported agent activity reachable from the top of the Agents drawer without changing readers or navigation state.
- 8811c8a: Retain the mobile Agents drawer reading position when returning from a tool without changing navigation or provider state.
- a422338: Reveal the current Agents Setup through its visible public button before native keep-awake acceptance toggles the checkbox. Preserve the ownership checks, deadlines and strict gesture oracle; this test precondition repair does not establish Android gesture acceptance.
- b190865: Correct download and public roadmap guidance, and document Obtainium as the preferred Android installation method with explicit APK flavor selection and verification limits.
- @lazysh/account-usage@1.5.0
  - @lazysh/common@1.5.0
  - @lazysh/display-idle@1.5.0
  - @lazysh/et-transport@1.5.0
  - @lazysh/mosh-transport@1.5.0

## 1.4.2

### Patch Changes

- cf4b9f3: Qualify compact settings and workspace navigation through visible browser acceptance preconditions while retaining existing locale, display ownership, QR privacy and stale dictation assertions.
- 8d7a15d: Show concise provider-specific verification guidance after inspected hook configuration without changing trust, loading or reporting status.
- 0844aa3: Keep Workspace tools short by default with explicit session-tool, connection and application disclosures, preserving existing guarded actions and touch targets.
- @lazysh/account-usage@1.4.2
  - @lazysh/common@1.4.2
  - @lazysh/display-idle@1.4.2
  - @lazysh/et-transport@1.4.2
  - @lazysh/mosh-transport@1.4.2

## 1.4.1

### Patch Changes

- 137bb78: Keep the native branded cover until the current renderer acknowledges its workspace commit when app lock is disabled, including after recreation. Preserve native unlock controls for confirmed locks. Physical-device launch-frame qualification remains pending.
- 4c31c91: Return from usage and workspace tools to their opening context without replacing the terminal session, and dismiss local overlays before Android Back navigates.
- 16460c7: Open the existing hook inspection workflow directly from empty Activity without automatically installing hooks or asserting live reporting.
- 08210fc: Prioritize agents over optional setup in healthy workspaces, retaining visible repairs and pending approvals.
- 8bc9f45: Collapse healthy selected Herdr setup even when other servers are available. Preserve explicit alternate selection and automatic setup for missing or unhealthy selections.
- fb2b45d: Refine frosted navigation and short action sheets using the active theme colors. Keep long forms and terminal output opaque and preserve reduced-transparency and forced-color fallbacks.
- 8d9f8b7: Publish the Android workspace UX critique and fresh Moshi/Termish benchmark, with inspected screenshots, issue links and observable redesign acceptance criteria. This research checkpoint does not claim the reported UX or agent-activity failures are fixed.
- dd2c945: Retain the one native notification-permission action budget separately from later menu queries and record only the first measured expiry operation, without changing deadlines, input or permissions.
- c9265d1: Start Preferences at a compact category list without focusing text input, preserving settings drafts and operations.
- 8fb1c57: Collapse saved-host connection options and focus credentials or Connect without opening advanced Mosh fields.
- a928587: Distinguish terminal input queue saturation from channel closure and add bounded, content-free caller/ownership diagnostics. This improves diagnosis; it does not claim the Android navigation failure is fixed.
- @lazysh/account-usage@1.4.1
  - @lazysh/common@1.4.1
  - @lazysh/display-idle@1.4.1
  - @lazysh/et-transport@1.4.1
  - @lazysh/mosh-transport@1.4.1

## 1.4.0

### Minor Changes

- 54796e0: Browse Herdr spaces and live agent panes from workspace navigation. Reuse or explicitly attach the exact server display, then use stock shared workspace/tab focus or the companion's exact shell/agent pane focus. Disclose shared focus and require fresh Chat confirmation after navigation.
- 730cb2a: Add explicit inspected-plan lifecycle hook setup for Claude Code, Codex and OpenCode, with an SSH-connected Agents setup flow and companion CLI.

  Preserve foreign profile values and ordinary file mode/group metadata, refuse unhandled ACLs or ownership conflicts, and keep configured state distinct from trust and live reporting. Managed writes initially support qualified Linux filesystems; other platforms retain preview-only capability.
- 7218f34: Add inspected-profile managed Droid hooks for an already-existing standalone hooks.json, including the connected Agents selector.

  Preserve foreign groups and fallback policy; refuse absent configuration rather than shadowing settings/legacy declarations. No automatic trust changes, fresh-profile migration or native Droid lifecycle claim.
- 7477209: Extend explicit inspected-profile lifecycle hook setup to Gemini CLI and Cursor CLI, including the SSH-connected Agents setup selector.

  Preserve Gemini millisecond deadlines and disable flags, Cursor version-1/fail-open observer semantics, foreign policy and the existing retained filesystem transaction. Other managed providers, macOS writes and actual provider-trusted reporting remain separate gaps.
- 8b5770c: Enter the saved named multiplexer through Mosh without forcing SSH, retain exact transport and attachment restoration intent, and preserve native display admission before exposing the connection.

### Patch Changes

- bc6c84d: Recover built-in account quotas from empty external reports and offer companion setup when a remote usage command is missing or outdated.
- b42a598: Fence Android and desktop IME composition completion and Enter against replay; apply owned trailing ASCII corrections without enabling private keyboard mode. Flush preedit before toolbar modifier changes. Complete the Android terminal no-autocorrect policy with autocomplete off; Compose hints remain unchanged. Preserve upstream handling for unsupported replacement spans pending remote editor compatibility.
- 6026586: Show branded Android startup content until the native access policy is known.
- b3d7262: Keep Android system bar icons readable over the native navy background.
- ad7e576: Reduce repeated mobile guidance and compact unavailable Apple status without hiding active sharing controls or safety limits.
- fd3a0aa: Free the terminal control row and prevent composer action overlap; give long mobile dialogs a fullscreen layout while preserving trust, authentication and dismissal protections.
- 34d9ba1: Compact and align the workspace restore notice, retaining restoration limitations in an accessible details disclosure and preserving explicit restore and dismissal behavior.
- 19e9da2: Verify companion files with a fixed, bounded window of SFTP reads while retaining ordered full-file hashing, legal partial-read handling, explicit EOF and metadata checks. Preserve existing time limits, conservative residue warnings and deletion guards; closed cleanup stage/reason observations distinguish incomplete cleanup from installation outcomes.
- f573077: Classify failed companion installer tag rechecks without exposing request or response text or changing verification rules.
- c0eaf57: Keep a continuous terminal touch drag routed to its original pane until the finger lifts or the gesture is cancelled.
- 693d31d: Keep Herdr navigation and agent reports reachable within one scrollable drawer on short screens.
- 1af65c3: Display structured native terminal error messages and preserve localized failures instead of rendering `[object Object]`.
- c6871fd: Clear sticky touch hover from momentary terminal keys while retaining intentional modifiers, held-key feedback, fine-pointer hover and accessible keyboard focus.
- 975d88e: Hold unsupported terminal IME corrections for bounded inline review and explicit copy without replaying text, guessing erase units or submitting deferred Enter. Preserve Compose drafts and clear local context at session/access lifecycle boundaries.
- Updated dependencies [bc6c84d]
  - @lazysh/account-usage@1.4.0
  - @lazysh/common@1.4.0
  - @lazysh/display-idle@1.4.0
  - @lazysh/et-transport@1.4.0
  - @lazysh/mosh-transport@1.4.0

## 1.3.3

### Patch Changes

- 7ea9c70: Accept Herdr encoded public identifiers so valid live agents are not rejected.
- @lazysh/account-usage@1.3.3
  - @lazysh/common@1.3.3
  - @lazysh/display-idle@1.3.3
  - @lazysh/et-transport@1.3.3
  - @lazysh/mosh-transport@1.3.3

## 1.3.2

### Patch Changes

- 5fd13cf: Retain closed last-poll selector counts and timing for public Android APK readiness failures without adding accessibility queries or changing acceptance actions and deadlines.
- @lazysh/account-usage@1.3.2
  - @lazysh/common@1.3.2
  - @lazysh/display-idle@1.3.2
  - @lazysh/et-transport@1.3.2
  - @lazysh/mosh-transport@1.3.2

## 1.3.1

### Patch Changes

- 9b7be20: Start live agent discovery on the attached Herdr session while preserving explicit server selection and refusing to substitute an absent attached target.
- @lazysh/account-usage@1.3.1
  - @lazysh/common@1.3.1
  - @lazysh/display-idle@1.3.1
  - @lazysh/et-transport@1.3.1
  - @lazysh/mosh-transport@1.3.1

## 1.3.0

### Minor Changes

- e5a32d9: Keep Android terminal sessions active while switching apps, with worker-owned background execution and paused renderer output deadlines.
- 9565f8a: Add compact AI account quotas and built-in host collectors when ai-usagebar is unavailable, keeping credentials on the session machine.
- 6c2657a: Keep Agents results, counts and empty states stable during periodic refreshes. Preserve read failures until a replacement completes; a failed live read clears its rows and count. This fixes polling flicker without claiming that the reported missing Herdr agents are resolved.
  
  Preserve whether a Herdr snapshot supplies live agent metadata. Show an explicit compatibility warning instead of a healthy zero-agent count when that metadata is missing; legacy Sessions trees remain supported.
  
  Add explicit host-tools SSH recovery for eligible Mosh sessions with a closed command connection. Authenticate for the original verified host while keeping the terminal and the independent upload connection; no authentication runs automatically.
- 54197d2: Open the current host's Default multiplexer setting directly from More, with the selector focused. Saving keeps the running terminal and saved transport preference intact; the named default applies to future connections.
  
  Select Use saved credentials by default when the native vault confirms they are available. Preserve explicit manual authentication choices and credentials entered before the availability check finishes; connecting remains explicit and secrets stay in the native vault.
  
  Expand terminal keys with Shift, Alt/AltGr, attachment, function/navigation/symbol keys, modifier locking and repeat. Preserve custom layouts and migrate the old default row. Make Compose and terminal-key visibility branded icon buttons and reduce terminal side padding.

### Patch Changes

- e92681c: Preserve the file-transfer closure warning and its partial-file guidance when uploads need reauthentication. Distinguish host-tools SSH closure so Agents only offers command recovery for the correct connection purpose; quota reads continue to classify a closed command connection as disconnected.
- Updated dependencies [9565f8a]
  - @lazysh/account-usage@1.3.0
  - @lazysh/common@1.3.0
  - @lazysh/display-idle@1.3.0
  - @lazysh/et-transport@1.3.0
  - @lazysh/mosh-transport@1.3.0

## 1.2.0

### Minor Changes

- 87aca79: Install or update the published host companion from the existing SSH connection, including when it is missing, with verified transfer, explicit progress and conservative uncertain outcomes. Prefer a valid managed Unix executable while preserving legacy PATH behavior when absent; installation and host permission changes remain explicit.

### Patch Changes

- @lazysh/common@1.2.0
  - @lazysh/display-idle@1.2.0
  - @lazysh/et-transport@1.2.0
  - @lazysh/mosh-transport@1.2.0

## 1.1.7

### Patch Changes

- b835cbd: Show live Herdr-reported Codex and other agent panes even when companion lifecycle reports are empty or unavailable, with explicit server selection and distinct live statuses.
- @lazysh/common@1.1.7
  - @lazysh/display-idle@1.1.7
  - @lazysh/et-transport@1.1.7
  - @lazysh/mosh-transport@1.1.7

## 1.1.6

### Patch Changes

- efa13fd: Enable terminal touch scrolling in Herdr and other full-screen apps, and give active phone terminals one compact header with secondary controls in More.
- @lazysh/common@1.1.6
  - @lazysh/display-idle@1.1.6
  - @lazysh/et-transport@1.1.6
  - @lazysh/mosh-transport@1.1.6

## 1.1.5

### Patch Changes

- Updated dependencies [3c1171d]
  - @lazysh/mosh-transport@1.1.5
  - @lazysh/common@1.1.5
  - @lazysh/display-idle@1.1.5
  - @lazysh/et-transport@1.1.5

## 1.1.4

### Patch Changes

- 9fd91c6: Use protected foreground Android clipboard reads for explicit terminal text paste and PNG/JPEG attachment preview, preserving literal paste and separate manual upload.
- @lazysh/common@1.1.4
  - @lazysh/display-idle@1.1.4
  - @lazysh/et-transport@1.1.4
  - @lazysh/mosh-transport@1.1.4

## 1.1.3

### Patch Changes

- 6e6c9cd: Fix mobile settings, checkbox and attachment layout and expose existing per-host multiplexer preferences.
- @lazysh/common@1.1.3
  - @lazysh/display-idle@1.1.3
  - @lazysh/et-transport@1.1.3
  - @lazysh/mosh-transport@1.1.3

## 1.1.2

### Patch Changes

- 8e3b293: Grant the local native app access to the existing upload recovery and host companion settings commands, preserving unlock, verified-host, authentication and settings revision guards. Other windows and remote pages remain denied.
- @lazysh/common@1.1.2
  - @lazysh/display-idle@1.1.2
  - @lazysh/et-transport@1.1.2
  - @lazysh/mosh-transport@1.1.2

## 1.1.1

### Patch Changes

- 81f0e63: Add bounded failure-only diagnostics for the already captured fresh-SSH tmux control client: fenced ancestry to the owned SSH daemon and closed descriptor-kind categories. Product behavior, acceptance predicates and retirement deadlines remain unchanged; the hosted teardown cause remains unproven until actual evidence is captured.
- cafea79: Retain bounded driver stage entry/exit progress on failed published Android APK qualification commands without changing public APK bytes, UI operations, deadlines or success requirements.
- 2739871: Observe the existing Windows concurrent Store initialization case with bounded, closed storage phases before the unchanged native host harness. Raw output is not published, the original failure remains primary, and storage behavior, write semantics and wait budgets remain unchanged pending actual phase evidence.
- @lazysh/common@1.1.1
  - @lazysh/display-idle@1.1.1
  - @lazysh/et-transport@1.1.1
  - @lazysh/mosh-transport@1.1.1

## 1.1.0

### Minor Changes

- 0ad69a5: Add explicit same-tab upload recovery for direct Mosh sessions using the original verified host and existing saved/manual SSH authentication. Preserve attachment drafts, terminal/output identity, access leases, exclusive creation and upload limits; never save credentials, start a new terminal or automatically retry an upload. Other SSH tools retain their original connection.

### Patch Changes

- b63304b: Style native file-picker buttons with the active lazysh theme and minimum 44px touch targets.
- @lazysh/common@1.1.0
  - @lazysh/display-idle@1.1.0
  - @lazysh/et-transport@1.1.0
  - @lazysh/mosh-transport@1.1.0

## 1.0.2

### Patch Changes

- 496025f: Prevent mobile session toolbar labels and icons from overlapping by keeping complete buttons in a horizontally scrollable row.
- ea2426d: Explain a positively closed SSH attachment-transfer connection instead of showing a generic channel-send error. Direct users to the existing verified saved-host connection flow while preserving a live Mosh tab, partial-file warnings, upload limits and exclusive file creation. Automatic in-place SSH reauthentication remains separate work.
- @lazysh/common@1.0.2
  - @lazysh/display-idle@1.0.2
  - @lazysh/et-transport@1.0.2
  - @lazysh/mosh-transport@1.0.2

## 1.0.1

### Patch Changes

- e1b0208: Require a published, verified GitHub version for every completed milestone, including internal milestones, and clarify version preparation versus publication.

  Remove unused desktop browser archive tooling before Android source scans, and allow an exact-source retry of unpublished 1.0.0 with every build, scan, artifact and tag check preserved.
- c02f548: Restore the owned tmux shutdown discriminator's receipt assertion so its stopped-client/resume proof runs to completion. Product retirement guards and deadlines remain unchanged; this does not resolve the separate hosted fresh-SSH teardown failure.
- @lazysh/common@1.0.1
  - @lazysh/display-idle@1.0.1
  - @lazysh/et-transport@1.0.1
  - @lazysh/mosh-transport@1.0.1

## 1.0.0

### Major Changes

- f5e61f1: Accept only lazysh theme share codes and raw JSON, and remove vendor-identifying repository references.

### Minor Changes

- 3651a8c: Add optional per-host default multiplexer and named-session SSH direct entry while preserving saved transport and explicit launch behavior.
- f5e61f1: Add a localized named/function-key picker to shared shortcut editors with independent drafts and existing validated bindings.
- 8fe533a: Add separate opt-in private Android UnifiedPush event notification display with confirmed device binding and durable bounded replay admission. Existing enrollment alone leaves display off.
- 726ace1: Add persistent connected-workspace sidebar navigation, suspended hidden agent owners and a guarded tmux picker that adopts each returned native snapshot.
- ac60385: Add client-side reported-agent search, status filters and selected-report context while preserving explicit host actions and reported-only identity semantics.
- 1de657d: Refresh reported agent activity every five seconds while its board is visible and the app is in the foreground, preserving manual refresh and existing host permissions.
- 49a2d4a: Support warm desktop directory launches with caller-relative paths and one-shot guarded admission.

### Patch Changes

- 7968d3d: Fit the Android WebView to system bars, display cutouts and docked keyboard insets so the terminal resizes and special keys stay visible.
- 0b9b2b9: Refresh the default app appearance with lazysh brand colors, restrained glass surfaces, and consistent controls while retaining saved and terminal theme choices.
- 9520102: Publish the current version explicitly and preserve future verified version releases without superseding older in-flight builds.
- f5e9d70: Enable verified Android, Linux and Windows GitHub releases after Changesets version merges; defer Apple and official F-Droid inclusion.
- 5f3857a: Prepare Android, Linux and Windows release artifacts while Apple releases are deferred.
- 3fbb8c7: Fail closed on unsupported tmux client/session loops before enabling navigation or guarded Chat input, and require exactly one matching original client per action. Older servers retain ordinary terminal access.
- 698ed5e: Show the canonical lazysh logo on the welcome screen instead of the placeholder terminal illustration.
- f5cdace: Require native Windows NSIS install, same-version repair with preserved owned data, and uninstall acceptance before staging release bytes.
- 196fc79: Fix Windows release packaging validation of native workspace path separators.
- @lazysh/common@1.0.0
  - @lazysh/display-idle@1.0.0
  - @lazysh/et-transport@1.0.0
  - @lazysh/mosh-transport@1.0.0

## 0.23.0

### Minor Changes

- 3dc44f4: Prepare verified cross-platform installer artifacts, release notes, checksums and installation guidance.

### Patch Changes

- @lazysh/common@0.23.0
  - @lazysh/display-idle@0.23.0
  - @lazysh/et-transport@0.23.0
  - @lazysh/mosh-transport@0.23.0

## 0.22.0

### Patch Changes

- @lazysh/common@0.22.0
  - @lazysh/display-idle@0.22.0
  - @lazysh/et-transport@0.22.0
  - @lazysh/mosh-transport@0.22.0

## 0.21.0

### Minor Changes

- a8c7fba: Add Zellij tab 1–20 quick access through existing typed native actions while preserving drafts and original session/access ownership.

### Patch Changes

- @lazysh/common@0.21.0
  - @lazysh/display-idle@0.21.0
  - @lazysh/et-transport@0.21.0
  - @lazysh/mosh-transport@0.21.0

## 0.20.0

### Minor Changes

- 5a4cef4: Add explicit pinned Noto Sans Mono CJK SC download into existing local font storage, with integrity checks, cancellation and a narrowly scoped asset CSP. No automatic download or font selection.

### Patch Changes

- @lazysh/common@0.20.0
  - @lazysh/display-idle@0.20.0
  - @lazysh/et-transport@0.20.0
  - @lazysh/mosh-transport@0.20.0

## 0.19.0

### Minor Changes

- 1b5a350: Add explicit editable comments to numbered before/after diff lines, preserving observed staged/unstaged and rename context until the user stages a prompt draft.
- 65a81e4: Add an explicit action to paste a completed uploaded path into its original terminal without Enter, preserving terminal bracketed-paste mode and the editable prompt.

### Patch Changes

- @lazysh/common@0.19.0
  - @lazysh/display-idle@0.19.0
  - @lazysh/et-transport@0.19.0
  - @lazysh/mosh-transport@0.19.0

## 0.18.0

### Minor Changes

- 75b5460: Add opt-in five-second listener refresh scoped to the visible Preview panel, preserving explicit HTTP checks and preview opening.

### Patch Changes

- @lazysh/common@0.18.0
  - @lazysh/display-idle@0.18.0
  - @lazysh/et-transport@0.18.0
  - @lazysh/mosh-transport@0.18.0

## 0.17.2

### Patch Changes

- b1b4f3b: Use the selected terminal font in repository side-by-side diffs without reloading the review or changing its contents.
- cc8d477: Refresh agent-board display metadata on native main-window focus without polling or retrying failed acquisition.
- @lazysh/common@0.17.2
  - @lazysh/display-idle@0.17.2
  - @lazysh/et-transport@0.17.2
  - @lazysh/mosh-transport@0.17.2

## 0.17.1

### Patch Changes

- cf917f9: Remove the twelve-entry shortcut and snippet cap, retain all valid saved entries, and keep snippet drafts when device storage refuses a save.
- @lazysh/common@0.17.1
  - @lazysh/display-idle@0.17.1
  - @lazysh/et-transport@0.17.1
  - @lazysh/mosh-transport@0.17.1

## 0.17.0

### Minor Changes

- 5a1d420: Show a bounded server-reported Next.js hint during explicit preview HTTP discovery without changing its default or waiting for additional headers.

### Patch Changes

- e6c0e65: Catalogue the static Next.js preview hint label without changing discovery or its displayed brand.
- @lazysh/common@0.17.0
  - @lazysh/display-idle@0.17.0
  - @lazysh/et-transport@0.17.0
  - @lazysh/mosh-transport@0.17.0

## 0.16.0

### Minor Changes

- 2f1963a: Introduce the original Bed Mode lazysh identity, a full transparent SVG brand kit, and matching web, Android, iOS, and desktop launcher assets.

### Patch Changes

- 07f0eba: Use the approved Bed Mode mark as the decorative sidebar symbol without duplicating the app name for assistive technology.
- @lazysh/common@0.16.0
  - @lazysh/display-idle@0.16.0
  - @lazysh/et-transport@0.16.0
  - @lazysh/mosh-transport@0.16.0

## 0.15.0

### Minor Changes

- 9c8d067: Add opt-in F-Droid UnifiedPush distributor registration with truthful registration-only status and local revocation. Incoming messages remain ignored until a separate authenticated delivery integration is verified.

### Patch Changes

- e234a24: Use the interface catalog for the Cloud speech-engine option prefix while preserving validated backend identifiers and locale-stable draft/metadata behavior.
- @lazysh/common@0.15.0
  - @lazysh/display-idle@0.15.0
  - @lazysh/et-transport@0.15.0
  - @lazysh/mosh-transport@0.15.0

## 0.14.0

### Minor Changes

- 59252bd: Add an optional operator-selected self-hosted whisper.cpp relay backend while preserving OpenAI defaults, device consent and bounded transcription admission.

### Patch Changes

- @lazysh/common@0.14.0
  - @lazysh/display-idle@0.14.0
  - @lazysh/et-transport@0.14.0
  - @lazysh/mosh-transport@0.14.0

## 0.13.0

### Minor Changes

- 1f890f6: Add an explicit F-Droid Android variant without Google remote push dependencies. Local inbox notifications remain available; normal Android Firebase and iOS APNs builds retain their behavior.

### Patch Changes

- @lazysh/common@0.13.0
  - @lazysh/display-idle@0.13.0
  - @lazysh/et-transport@0.13.0
  - @lazysh/mosh-transport@0.13.0

## 0.12.2

### Patch Changes

- 1da4cad: Add English Android listing descriptions with development-preview and host-dependency limits, without claiming F-Droid publication or changing application behavior.
- @lazysh/common@0.12.2
  - @lazysh/display-idle@0.12.2
  - @lazysh/et-transport@0.12.2
  - @lazysh/mosh-transport@0.12.2

## 0.12.1

### Patch Changes

- 04d4085: Expose synchronized Android version metadata and reject ambiguous or out-of-range release version codes.
- @lazysh/common@0.12.1
  - @lazysh/display-idle@0.12.1
  - @lazysh/et-transport@0.12.1
  - @lazysh/mosh-transport@0.12.1

## 0.12.0

### Minor Changes

- fb625df: Add opt-in syntax highlighting to Remote Files text previews while preserving exact plain text, keyboard scrolling and existing SFTP reads. Keep syntax nodes tied to the current source across refreshes.

### Patch Changes

- @lazysh/common@0.12.0
  - @lazysh/display-idle@0.12.0
  - @lazysh/et-transport@0.12.0
  - @lazysh/mosh-transport@0.12.0

## 0.11.0

### Minor Changes

- 87e923a: Compose review dictation with the latest editable draft without losing concurrent edits. Preserve bounded drafts, per-clip history and separate clip-only direct delivery.

### Patch Changes

- @lazysh/common@0.11.0
  - @lazysh/display-idle@0.11.0
  - @lazysh/et-transport@0.11.0
  - @lazysh/mosh-transport@0.11.0

## 0.10.1

### Patch Changes

- 3ec508c: Preserve explicit Pi tool-result error booleans in recorded chat and reuse the recorded-error badge without inferring live state or changing other adapters.
- @lazysh/common@0.10.1
  - @lazysh/display-idle@0.10.1
  - @lazysh/et-transport@0.10.1
  - @lazysh/mosh-transport@0.10.1

## 0.10.0

### Minor Changes

- 491a8b9: Add uploaded host-local attachment paths explicitly to an existing Chat draft without automatic send or clipboard effects.

### Patch Changes

- @lazysh/common@0.10.0
  - @lazysh/display-idle@0.10.0
  - @lazysh/et-transport@0.10.0
  - @lazysh/mosh-transport@0.10.0

## 0.9.1

### Patch Changes

- 1f4aa2b: Translate retained access-status and unlock failures when the interface language changes without repeating native access work or changing access policy.
- @lazysh/common@0.9.1
  - @lazysh/display-idle@0.9.1
  - @lazysh/et-transport@0.9.1
  - @lazysh/mosh-transport@0.9.1

## 0.9.0

### Minor Changes

- ee9c0a9: Add explicit confirmed Chat input for original guarded Herdr terminals with candidate cleanup, preserved transcript/session authority and manual fallback.

### Patch Changes

- @lazysh/common@0.9.0
  - @lazysh/display-idle@0.9.0
  - @lazysh/et-transport@0.9.0
  - @lazysh/mosh-transport@0.9.0

## 0.8.0

### Minor Changes

- 0a66ded: Add native guarded Herdr attachment and access-bound terminal input prerequisites without enabling frontend controls.

### Patch Changes

- @lazysh/common@0.8.0
  - @lazysh/display-idle@0.8.0
  - @lazysh/et-transport@0.8.0
  - @lazysh/mosh-transport@0.8.0

## 0.7.1

### Patch Changes

- a73287a: Defer iOS status review registration until native plugin initialization completes, preserving existing readiness and privacy behavior.
- @lazysh/common@0.7.1
  - @lazysh/display-idle@0.7.1
  - @lazysh/et-transport@0.7.1
  - @lazysh/mosh-transport@0.7.1

## 0.7.0

### Minor Changes

- f852631: Accept one explicit saved-host or multiplexer request in an already-running desktop app, preserving current dialogs, original access receipts and normal authentication.

### Patch Changes

- @lazysh/common@0.7.0
  - @lazysh/display-idle@0.7.0
  - @lazysh/et-transport@0.7.0
  - @lazysh/mosh-transport@0.7.0

## 0.6.0

### Minor Changes

- 5791a6e: Extend explicitly chosen and confirmed tmux terminal input to all 17 native Chat readers, with immutable Hermes/OpenCode session selectors and unchanged Stage defaults.

### Patch Changes

- @lazysh/common@0.6.0
  - @lazysh/display-idle@0.6.0
  - @lazysh/et-transport@0.6.0
  - @lazysh/mosh-transport@0.6.0

## 0.5.0

### Minor Changes

- 9b9a761: Support explicitly confirmed multiline Chat terminal input and tabs through bounded native tmux paste without newline normalization. Stage remains default; bracketed paste depends on the terminal program, and interrupted input is never automatically resent.

### Patch Changes

- @lazysh/common@0.5.0
  - @lazysh/display-idle@0.5.0
  - @lazysh/et-transport@0.5.0
  - @lazysh/mosh-transport@0.5.0

## 0.4.0

### Minor Changes

- 0232b02: Add explicit Claude Chat Send and Request stop for a confirmed existing tmux
  terminal. Stage remains the default, unsupported drafts keep the terminal
  fallback, and uncertain input is never resent automatically.

### Patch Changes

- @lazysh/common@0.4.0
  - @lazysh/display-idle@0.4.0
  - @lazysh/et-transport@0.4.0
  - @lazysh/mosh-transport@0.4.0

## 0.3.0

### Minor Changes

- c997e5f: Add explicitly opted-in Claude reported-history metadata and a selected-row shortcut into Chat. Source files remain unread until Open transcript; reported history does not verify a running agent or enable direct Send/Stop. Existing capture, image and Follow defaults remain off.

### Patch Changes

- @lazysh/common@0.3.0
  - @lazysh/display-idle@0.3.0
  - @lazysh/et-transport@0.3.0
  - @lazysh/mosh-transport@0.3.0

## 0.2.1

### Patch Changes

- 0e21551: Keep retained transcript validation and read alerts in the current interface language without repeating reads or altering raw host diagnostics.
- @lazysh/common@0.2.1
  - @lazysh/display-idle@0.2.1
  - @lazysh/et-transport@0.2.1
  - @lazysh/mosh-transport@0.2.1

## 0.2.0

### Minor Changes

- 65bb97a: Add explicit bounded previews for recorded Codex user PNG/JPEG data-URL images in Records. Image inclusion remains off by default; file references and unsupported media stay inert.

### Patch Changes

- 3be70f8: Resolve native application versions from the synchronized client manifest so Android and Apple generators receive the product version instead of their missing-version defaults. Application identifiers, stored data and protocol schemas are unchanged.
- 284538b: Keep recorded-usage validation messages in the selected language after a locale change, without repeating requests or altering raw host diagnostics.
- b2600f0: Keep retained transcript-discovery validation alerts in the current language without repeating discovery or changing raw host diagnostics.
- e7c2c75: Track product versions and generated package changelogs through reviewed release pull requests, keeping Bun, Cargo and Tauri versions aligned. This does not publish binaries or packages, create tags, or change application defaults.
- @lazysh/common@0.2.0
  - @lazysh/display-idle@0.2.0
  - @lazysh/et-transport@0.2.0
  - @lazysh/mosh-transport@0.2.0
