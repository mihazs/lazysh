# @lazysh/agent

## 2.74.0

### Patch Changes

- fix(agents): confirm long, multi-line and tabbed prompts that Claude Code records rewritten

  <details><summary>Details</summary>

  A first prompt for a new Claude Code, or a long prompt, could be delivered and still stay in the composer as not confirmed. Claude Code wraps a long paste, turns tabs into four spaces and drops trailing whitespace; the app now sends the text the way Claude Code records it and recognizes the wrapper. Needs the updated companion on the host.

  </details>

## 2.73.0

### Patch Changes

- fix(agents): show cleared and achieved Claude Code and Codex goals, and no blank view while one runs

  <details><summary>Details</summary>

  A goal the Codex agent completed now shows as achieved, and one cleared in Codex or Claude Code leaves the Agent view instead of staying paused or showing as achieved. A Claude Code conversation no longer goes blank while it waits for the reply to `/goal` or to a Stop hook.

  </details>

## 2.72.0

No changes in this release.

## 2.71.1

No changes in this release.

## 2.71.0

### Minor Changes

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
- feat(agents): show a failed MCP server in Grok Build conversations and Kimi Code records ([#5681](https://github.com/mihazs/lazysh/pull/5681))

  <details><summary>Details</summary>

  The Agent view names the MCP servers Grok Build recorded as failed to connect or waiting for sign-in, and the ones Kimi Code recorded as failed. A healthy startup adds nothing, and only server names leave the host. Update the app together with the host companion: an app without this change refuses a page that carries these lines. Pi, Oh My Pi, Senpi, OmO, Crush, Droid, Hermes, jcode and OpenClaw save no server state in the checked versions.

  </details>

### Patch Changes

- fix(agents): change a Codex model from the chip while a terminal is attached, without leaving /model in the draft ([#5757](https://github.com/mihazs/lazysh/pull/5757))

  <details><summary>Details</summary>

  A Codex model or effort change was refused as if the agent were answering a prompt whenever the terminal reports its colours, and the Agent view could take the typed `/model` into the message draft. The host's companion needs this version for the first part.

  </details>
- fix(agents): show new files and shell deletes and renames in Grok Build conversations ([#5740](https://github.com/mihazs/lazysh/pull/5740))

  <details><summary>Details</summary>

  A file Grok Build created was labelled as edited, and files it deleted or renamed with a command drew no file list. The card now says created, and a command that succeeded lists the files it changed. Update both the app and the companion.

  </details>
- fix(agents): settle a Gemini CLI session when you press Esc on a running turn ([#5727](https://github.com/mihazs/lazysh/pull/5727))

  <details><summary>Details</summary>

  The session row no longer stays at "working" until the next prompt. It now shows "Turn interrupted".

  </details>
- fix(agents): show an achieved Kimi Code goal, and keep a Grok Build conversation readable after /goal resume ([#5667](https://github.com/mihazs/lazysh/pull/5667))

  <details><summary>Details</summary>

  Kimi Code removes a goal the moment it completes, so the Agent view never showed it as achieved. It now stays until the next goal. A Grok Build conversation could stop loading once a prompt cancelled before its reply was sent again, as /goal resume does.

  </details>
- fix(terminal): follow a pane switch made inside Zellij in the composer at once ([#5764](https://github.com/mihazs/lazysh/pull/5764))

  <details><summary>Details</summary>

  The Terminal composer draft now moves to the new pane as soon as you switch inside Zellij, instead of up to five seconds later. This needs Zellij 0.46.0 or later and an updated host companion.

  </details>
- fix(agents): list an npm-installed Codex or Copilot CLI once on a Linux host ([#5743](https://github.com/mihazs/lazysh/pull/5743))

  <details><summary>Details</summary>

  Where the npm package's `node` loader stays running as the parent of the native binary, the Agents page listed both. It now lists only the binary.

  </details>

## 2.70.0

No changes in this release.

## 2.69.0

### Patch Changes

- fix(agents): keep a session waiting while a sub-agent's permission dialog is open ([#5707](https://github.com/mihazs/lazysh/pull/5707))

  <details><summary>Details</summary>

  For Claude Code and Codex, the parent finishing its turn no longer marks the session done or working in the background while a sub-agent still asks for permission.

  </details>
- fix(agents): show cancelled and /goal prompts in a Grok Build conversation as Grok Build does ([#5704](https://github.com/mihazs/lazysh/pull/5704))

  <details><summary>Details</summary>

  A prompt cancelled before any reply no longer runs into the next one, and `/goal` shows as one line naming the objective instead of the instructions Grok Build sends the model.

  </details>

## 2.68.0

### Minor Changes

- feat(agents): show hook, skill, loaded-file and sub-agent lines in the Agent view ([#5575](https://github.com/mihazs/lazysh/pull/5575))

  <details><summary>Details</summary>

  A Claude Code conversation now shows what its screen draws for hooks (a message, a failure, a problem, a stop, a timeout, a permission decision), for skills (loaded, available, restored) and for files it loads (read, listed, referenced, instructions loaded). A GitHub Copilot CLI session shows when a background sub-agent finishes or fails. What Claude Code says after its last answer now shows at once instead of at the next prompt.

  Update the app and the host companion together: an app without this change refuses a conversation that holds one of the new lines.

  </details>
- feat(agents): switch Antigravity's model and effort from the Agent view's model badge ([#5468](https://github.com/mihazs/lazysh/pull/5468))

  <details><summary>Details</summary>

  In a tmux, Zellij or Herdr terminal, the badge of an `agy` 1.6.4 or later session lists `agy models`, one row per model with its effort
  levels, and applies the choice with `/model`. `agy` saves that choice as its default for new sessions.

  </details>

### Patch Changes

- fix(companion): keep a Windows update from holding the SSH command that started it ([#5718](https://github.com/mihazs/lazysh/pull/5718))

  <details><summary>Details</summary>

  On a Windows host the background updater could be handed handles of the SSH command beside its standard streams, so the app's request timed out while the update ran. The updater now starts with none of them.

  </details>
- fix(agents): recognize agents that run as node or bun scripts on macOS, Windows and behind package shims ([#5664](https://github.com/mihazs/lazysh/pull/5664))

  <details><summary>Details</summary>

  The host companion now sees these agents on macOS and Windows, where it reads the command line of `node` and `bun` processes only and never returns it. Linux also recognizes the current Gemini CLI, Qwen Code, Oh My Pi and OpenClaw entry scripts run by path, so their reported sessions can carry the Live process label. Update the host companion to get it.

  </details>

## 2.67.0

### Patch Changes

- fix(companion): do not answer a just finished update as interrupted ([#5705](https://github.com/mihazs/lazysh/pull/5705))

  <details><summary>Details</summary>

  An app that asked about a companion update at the moment it finished could be told it had been interrupted. The reply now carries the outcome the update recorded.

  </details>

## 2.66.0

### Minor Changes

- feat(notifications): show host restarts, lost multiplexers and failed turns as their own alerts ([#5439](https://github.com/mihazs/lazysh/pull/5439))

  <details><summary>Details</summary>

  The Android app now displays the relay's host-restart and multiplexer-failure pushes, which it silently dropped, and a tap opens a connection to that host. The Activity inbox lists both host events and labels a turn that ended in a provider error as failed instead of blocked. A lost tmux server is now also reported from a Mosh display, and after the tab that opened the connection is closed. Update the host companion to get the new inbox entries.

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
- feat(approvals): show the usage of the account that raised a request on its card ([#5470](https://github.com/mihazs/lazysh/pull/5470))

  <details><summary>Details</summary>

  An approval card from Claude Code or Codex now shows the quota of the account that agent is signed in to, with a label when
  it is stale. When the host cannot tell which account that is (another provider, an API key, Copilot CLI, an older
  companion), the card says the usage is unavailable. Update the companion on the host to get it.

  </details>

### Patch Changes

- fix(agents): show Claude Code slash commands and their output in the Agent view ([#5663](https://github.com/mihazs/lazysh/pull/5663))

  <details><summary>Details</summary>

  Claude Code records many slash commands (`/model`, `/resume`, `/fork`) and what they print as `system` records, which the conversation skipped. They now read like other commands: the command as typed, then its output on one line. Update the host companion to get this.

  </details>
- fix(companion): keep the update result when Windows briefly holds the state file open ([#5689](https://github.com/mihazs/lazysh/pull/5689))

  <details><summary>Details</summary>

  A Windows host could lose the outcome of a companion update when another program had the state file open at the moment it was rewritten. The update then stayed reported as running, and later as uncertain. The write now waits up to about a second for the file to be released.

  </details>
- fix(companion): finish a Windows companion update after the SSH command that started it ends ([#5655](https://github.com/mihazs/lazysh/pull/5655))

  <details><summary>Details</summary>

  Windows OpenSSH ends every process a command started once its channel closes, so an update triggered by a newer app
  was stopped as soon as the app had its reply, and later connections were told it was interrupted. The updater now
  leaves that job. The optional scheduled check starts the same way.

  A host that already recorded such an interrupted update does not retry that version on its own; a newer app version
  does.

  </details>
- fix(agents): settle a Gemini CLI session when you reject its permission dialog ([#5569](https://github.com/mihazs/lazysh/pull/5569))

  <details><summary>Details</summary>

  The session row no longer stays at "needs your approval" until the next prompt. It now shows "Turn interrupted".

  </details>
- fix(agents): show Antigravity sessions and drop OpenCode's "default" effort ([#5440](https://github.com/mihazs/lazysh/pull/5440))

  <details><summary>Details</summary>

  Reports from Antigravity CLI 1.4.7 hooks were ignored, so its sessions showed no state, notification or model. An OpenCode session without a model variant no longer shows the effort "default", and choosing a model without an effort is no longer reported as not confirmed. Update the host companion to get it.

  </details>

## 2.65.0

### Minor Changes

- feat(agents): show a failed or sign-in MCP server as a line in Claude Code conversations ([#5571](https://github.com/mihazs/lazysh/pull/5571))

  <details><summary>Details</summary>

  The Agent view names the MCP servers Claude Code recorded as failed to connect or waiting for sign-in. A healthy startup adds nothing, and only server names leave the host. Update the app together with the host companion: an app without this change refuses a conversation page that carries the new lines. Codex, OpenCode, Copilot CLI, Gemini CLI and Qwen Code save no server state in the checked versions.

  </details>
- feat(agents): show what Kimi Code thought as a thinking block in its records view ([#5572](https://github.com/mihazs/lazysh/pull/5572))

  <details><summary>Details</summary>

  Its thinking used to be a `think` line with no content. Tool calls and results already show as tool cards, and
  turns removed with `/undo` stay removed, their thinking included. Needs an updated companion.

  </details>

### Patch Changes

- fix(devices): answer an Android Boot on a Windows host while the emulator keeps running ([#5548](https://github.com/mihazs/lazysh/pull/5548))

  <details><summary>Details</summary>

  On a Windows host, Boot in the Devices panel no longer stays busy until the emulator exits.

  </details>
- fix(agents): stop showing Codex housekeeping records in the Agent view ([#5566](https://github.com/mihazs/lazysh/pull/5566))

  <details><summary>Details</summary>

  Codex 0.180.0 writes its world state, applied thread settings and token usage after model replies. The Agent view no longer
  shows a line for each of these records. Records of a type it does not know are still shown as a labelled line.

  </details>
- fix(agents): show an interrupted Gemini CLI turn as stopped in the Agent view ([#5611](https://github.com/mihazs/lazysh/pull/5611))

  <details><summary>Details</summary>

  After you pressed Esc on a running turn, the Agent view could keep showing the session as working.

  </details>

## 2.64.0

### Minor Changes

- feat(approvals): allow or deny Cline CLI tool approvals from the Agents board ([#5370](https://github.com/mihazs/lazysh/pull/5370))

  <details><summary>Details</summary>

  Opt-in: run `lazysh-agent cline-approvals` on the host with Cline's hub running (`cline hub start`). The prompt stays
  answerable in the terminal, and the first answer wins. Verified with Cline CLI 3.0.77 on Linux. No defaults changed.

  </details>

### Patch Changes

- fix(agent): notify each OpenCode or Kimi Code request asked back to back ([#5435](https://github.com/mihazs/lazysh/pull/5435))

  <details><summary>Details</summary>

  A second question or approval that arrived with nothing reported in between was taken for a retry of the first and raised
  no inbox row or push notification. The provider's request ID now tells them apart, and a repeated report of one request
  still notifies once. Update the host companion, then set up the OpenCode hooks again to replace the installed plugin.

  </details>
- fix(opencode): show OpenCode 2.6 sessions on the Agents page again ([#5420](https://github.com/mihazs/lazysh/pull/5420))

  <details><summary>Details</summary>

  The OpenCode plugin now reports working, done and the session title for OpenCode 2.6, which sends different events than earlier releases. Update the host companion, then set up the OpenCode hooks again to replace the installed plugin.

  </details>

## 2.63.0

### Patch Changes

- fix(agents): show the Live process label for Cursor CLI, Droid, Amp, Cline and Kimi Code sessions ([#5418](https://github.com/mihazs/lazysh/pull/5418))

  <details><summary>Details</summary>

  The host companion did not recognize these agents' processes on Linux, so their reported sessions never carried the label. Process discovery now also recognizes Devin CLI, OpenClaw and OpenCode v2. Update the host companion to get it.

  </details>

## 2.62.0

### Minor Changes

- feat(agents): show unknown records as Not shown natively lines in every remaining transcript reader ([#5395](https://github.com/mihazs/lazysh/pull/5395))

  <details><summary>Details</summary>

  The Pi, OMP, OmO, Senpi, Droid, Cursor, Kimi CLI, Kimi Code, Qoder IDE, Hermes, jcode and Amp readers, and Codex completed items of an unknown type, now show a labelled line instead of dropping what they do not know. Pi-family extension messages, `!` commands, compaction and branch summaries show too, and Kimi Code tool calls and thinking show by name. Amp reads that failed on a new role now succeed.

  </details>

### Patch Changes

- fix(agents): open Codex sessions that used /review or /side in the Agent view ([#5386](https://github.com/mihazs/lazysh/pull/5386))

  <details><summary>Details</summary>

  The Agent view refused such a session as a whole (older apps showed `Remote command exited with status Some(1)`). A review now shows its work and result, and a side chat shows its own messages. Update the host companion to get the fix.

  </details>

## 2.61.0

### Minor Changes

- feat(hooks): set up GitHub Copilot CLI hooks on Windows hosts ([#5266](https://github.com/mihazs/lazysh/pull/5266))

  <details><summary>Details</summary>

  Agent hook setup on a Windows host now installs, updates and removes Copilot CLI's `hooks/lazysh.json`.

  </details>
- feat(rex): attach a Rex terminal from a shell with the host companion (experimental) ([#5302](https://github.com/mihazs/lazysh/pull/5302))

  <details><summary>Details</summary>

  On a Linux or macOS host with a running Rex server, `lazysh-agent rex list` prints its terminals and
  `lazysh-agent rex attach <block>` shows and types into one; Ctrl+\ detaches and leaves it running.
  Verified only with Rex 1.0.1 on Linux. The app's Sessions panel does not list Rex yet.

  </details>

## 2.60.1

No changes in this release.

## 2.60.0

### Patch Changes

- fix(host-browser): a burst of input no longer leaves the host's mouse button held ([#5232](https://github.com/mihazs/lazysh/pull/5232))

  <details><summary>Details</summary>

  The relay forwards at most 240 input messages a second. When a long or repeated Select drag passed that limit,
  the release was refused along with the rest and the page kept the button down. The release of a press that
  reached the page now always goes through.

  </details>

## 2.59.0

### Patch Changes

- fix(companion): removing lazysh from a host leaves your Claude settings as they were ([#5224](https://github.com/mihazs/lazysh/pull/5224))

  <details><summary>Details</summary>

  Removing the lifecycle hooks no longer leaves an empty `hooks` object in a Claude Code `settings.json` that had none before. Hooks installed by an earlier version keep the previous behavior.

  </details>

## 2.58.0

No changes in this release.

## 2.57.0

### Minor Changes

- feat(agent): show a Grok Build edit that records no diff as a file card ([#5181](https://github.com/mihazs/lazysh/pull/5181))

  <details><summary>Details</summary>

  A completed Grok Build edit whose recorded input names the file and the changed text (old and new text, or the new content) now draws the same file card as other agents' edits, with its recorded output kept, instead of a bare tool card.

  </details>
- feat(agents): show GitHub Copilot CLI records of an unknown type as a Not shown natively line ([#5187](https://github.com/mihazs/lazysh/pull/5187))

  <details><summary>Details</summary>

  A Copilot CLI record whose type the records view does not map, and that is not bookkeeping, now shows as a muted "Not shown natively" line labelled with the type; its data stays private.

  </details>
- feat(agents): show Kimi Code's recorded model and thinking effort in the Agent view header ([#5179](https://github.com/mihazs/lazysh/pull/5179))

  <details><summary>Details</summary>

  The read-only Kimi Code view now shows the model alias and thinking effort its journal last bound for the main agent (`profile.bind`), and follows a change as the journal grows. Nothing is shown before the first record, and older companions show no model pill.

  </details>

### Patch Changes

- feat(agent): keep a Gemini CLI row working while a sub-agent it launched still runs ([#5188](https://github.com/mihazs/lazysh/pull/5188))

  <details><summary>Details</summary>

  A Gemini CLI session whose turn ended but whose sub-agent has not finished now reads as working, when its agent process is still alive.

  </details>

## 2.56.0

### Patch Changes

- feat(agent): keep an OpenCode row working while a background task it launched still runs ([#5172](https://github.com/mihazs/lazysh/pull/5172))

  <details><summary>Details</summary>

  An OpenCode session whose turn ended but whose background task has not finished now reads as working, when its agent process is still alive.

  </details>

## 2.55.4

### Patch Changes

- feat(agent): keep a Grok Build row working while a sub-agent or background command it launched still runs ([#5165](https://github.com/mihazs/lazysh/pull/5165))

  <details><summary>Details</summary>

  A Grok Build session whose turn ended but whose sub-agent or background command has not finished now reads as working, when its agent process is still alive.

  </details>

## 2.55.3

No changes in this release.

## 2.55.2

No changes in this release.

## 2.55.1

No changes in this release.

## 2.55.0

No changes in this release.

## 2.54.3

No changes in this release.

## 2.54.2

No changes in this release.

## 2.54.1

No changes in this release.

## 2.54.0

### Minor Changes

- feat(client): repair a host's setup after a companion update and remove lazysh from a host ([#5117](https://github.com/mihazs/lazysh/pull/5117))

  <details><summary>Details</summary>

  After a host's companion is updated, the app re-runs its setup repair, so the browser shim and the hooks you opted into work again without a click. Settings, General, Sign-in on hosts, now shows "On this host" for a host lazysh set up, with Repair when part of it went stale and "Remove lazysh from this host", which puts your shell startup files back byte for byte and removes only the hook entries lazysh added. A separate, unticked choice also deletes the companion from the host (`lazysh-agent uninstall --purge`). Nothing changes on a host that never opted in.

  </details>

### Patch Changes

- fix(agents): stream large OpenCode prompts from Agent view ([#5133](https://github.com/mihazs/lazysh/pull/5133))

  <details><summary>Details</summary>

  For a positively verified normal OpenCode conversation on tmux, single-line and multiline prompts without outer whitespace now stage without the former 64 KiB transport cap. A verified paste separator is removed before one submit, and the exact database digest confirms delivery before the draft clears. Because OpenCode trims leading and trailing whitespace, the composer keeps those drafts and names that runtime constraint. Unqualified editors retain the draft without a Terminal handoff.

  </details>

## 2.53.0

No changes in this release.

## 2.52.0

### Patch Changes

- fix(agents): open fresh Claude Code conversations in Agent view before the first prompt ([#5121](https://github.com/mihazs/lazysh/pull/5121))

  <details><summary>Details</summary>

  A verified Claude Code startup report in a Linux tmux pane opens an empty conversation with an editable draft. Send checks the live pane and Claude editor, and the first reply appears in the same Agent view.

  </details>

## 2.51.0

No changes in this release.

## 2.50.0

### Minor Changes

- feat(agent): show the run id, start time and resumed run in the workflow explorer ([#5089](https://github.com/mihazs/lazysh/pull/5089))

  <details><summary>Details</summary>

  The workflow explorer now shows "Run <id> · Started <time of day>" under its header, and "Resumed from <run id>" for a workflow resumed from an earlier run. The companion sends the resumed run as `resumedFromRunId`; an older companion simply shows no resume row.

  </details>

### Patch Changes

- perf(host-browser): let Chromium 154+ encode one screencast frame per delivery slot ([#5108](https://github.com/mihazs/lazysh/pull/5108))

  <details><summary>Details</summary>

  The relay starts the screencast with one frame in flight and the browser's last-frame buffer, and acknowledges each frame when it is sent to the device. Data saver encodes and pipes a fraction of the frames while the final repaint still arrives. Older Chromium keeps the existing pacing.

  </details>
- feat(agent): keep a Codex row working while a sub-agent it launched still runs ([#5101](https://github.com/mihazs/lazysh/pull/5101))

  <details><summary>Details</summary>

  A Codex session whose turn ended but whose sub-agent has not finished now reads as working, when its agent process is still alive.

  </details>

## 2.49.1

No changes in this release.

## 2.49.0

### Patch Changes

- fix(agents): stream Codex history pages beyond the rollout size limit ([#4954](https://github.com/mihazs/lazysh/pull/4954))

  <details><summary>Details</summary>

  Agent view receives progress while the companion reads a large Codex rollout, then opens a verified page. Older and newer pages keep their message anchors, and the current draft stays editable. Cancel ends the owned page read. The streamed reader keeps bounded records, indexes and pages.

  </details>

## 2.48.1

No changes in this release.

## 2.48.0

No changes in this release.

## 2.47.2

No changes in this release.

## 2.47.1

### Patch Changes

- perf(agents): read indexed Codex conversation pages faster ([#4953](https://github.com/mihazs/lazysh/pull/4953))

  <details><summary>Details</summary>

  Avoid rereading the same rollout prefix between indexing and page projection. Selected records and the full captured prefix are still verified before the companion returns the page.

  </details>
- fix(zellij): let Jump To count attached displays when a pane command spans lines ([#4976](https://github.com/mihazs/lazysh/pull/4976))

  <details><summary>Details</summary>

  With Zellij 0.46.1, Jump To can verify the count through the updated host companion when the text listing is ambiguous. Jump To still requires one attached display.

  </details>

## 2.47.0

### Patch Changes

- fix(agents): resume live transcript updates promptly after quiet checks ([#4916](https://github.com/mihazs/lazysh/pull/4916))

  <details><summary>Details</summary>

  After a costly history check cools down, an unchanged transcript returns to the normal watch interval. The companion still pauses after expensive checks and sends heartbeats during those waits.

  </details>
- fix(browser): show static Chromium pages and isolated changes with Data saver ([#4943](https://github.com/mihazs/lazysh/pull/4943))

  <details><summary>Details</summary>

  Data saver keeps its frame size, JPEG quality and device frame rate. The host can encode more intermediate frames on animated pages because the relay now keeps the latest repaint.

  </details>
- fix(browser): explain when Chromium refuses to start sharing a page ([#4934](https://github.com/mihazs/lazysh/pull/4934))

  <details><summary>Details</summary>

  The host browser viewer closes with a clear reason when Chromium rejects the current capture request, including after resuming.

  </details>

## 2.46.7

No changes in this release.

## 2.46.6

No changes in this release.

## 2.46.5

No changes in this release.

## 2.46.4

No changes in this release.

## 2.46.3

No changes in this release.

## 2.46.2

No changes in this release.

## 2.46.1

### Patch Changes

- fix(hooks): remove only Claude hook events created by lazysh ([#4645](https://github.com/mihazs/lazysh/pull/4645))

  <details><summary>Details</summary>

  Removal now restores absent event arrays while keeping pre-existing empty arrays and foreign groups. Older receipts remain readable but cannot prove that an event array was created by lazysh.

  </details>

## 2.46.0

### Patch Changes

- fix(agents): keep paging long Codex histories in Agent view ([#4802](https://github.com/mihazs/lazysh/pull/4802))

  <details><summary>Details</summary>

  Open the newest page and scroll to older turns even when a Codex rollout contains more than 100,000 records. The companion still returns bounded pages and verifies the active conversation.

  </details>

## 2.45.2

No changes in this release.

## 2.45.1

No changes in this release.

## 2.45.0

No changes in this release.

## 2.44.4

No changes in this release.

## 2.44.3

No changes in this release.

## 2.44.2

No changes in this release.

## 2.44.1

No changes in this release.

## 2.44.0

### Patch Changes

- fix(test): allow real browser startup before validating its debug marker ([#4526](https://github.com/mihazs/lazysh/pull/4526))

  <details><summary>Details</summary>

  The owned browser attach fixture uses the real startup budget and reports an exited child, missing marker or incomplete marker without changing endpoint validation or attachment behavior.

  </details>

## 2.43.5

No changes in this release.

## 2.43.4

### Patch Changes

- fix(browser): avoid a quality drop while a borderline frame acknowledgement is in flight ([#4624](https://github.com/mihazs/lazysh/pull/4624))

  <details><summary>Details</summary>

  Automatic browser quality still requires 80% of the useful frame rate. When one actual pending acknowledgement would satisfy that threshold, the relay allows at most another 100 ms before deciding, rather than dropping quality at the window boundary.

  </details>

## 2.43.3

No changes in this release.

## 2.43.2

No changes in this release.

## 2.43.1

### Patch Changes

- fix(agents): show OpenCode response and tool failures natively in Agent view ([#4616](https://github.com/mihazs/lazysh/pull/4616))

  <details><summary>Details</summary>

  Recorded provider/authentication and opaque tool failures use native status and failed-tool cards, including older companion placeholders. Raw private provider error objects remain unavailable, and the user is not directed to Terminal or automatically retried.

  </details>

## 2.43.0

### Patch Changes

- test(browser): wait for delivered Firefox frames before exercising owned page closure ([#4493](https://github.com/mihazs/lazysh/pull/4493))

  <details><summary>Details</summary>

  The cleanup regression explicitly requests closure after receiving the owned frames, retaining the exact PageClosed and session/process/profile cleanup assertions.

  </details>

## 2.42.2

### Patch Changes

- test(browser): capture the actual quality decision window in owned fast-link failures ([#4579](https://github.com/mihazs/lazysh/pull/4579))

  <details><summary>Details</summary>

  Failed shaped-link assertions report the controller's exact frame and acknowledgement counts and duration, plus client delivery and outstanding-count samples at each quality change. Numeric debug-only diagnostics do not change the public quality ladder or any test threshold.

  </details>

## 2.42.1

No changes in this release.

## 2.42.0

No changes in this release.

## 2.41.1

### Patch Changes

- fix(test): check pinned Firefox capture quality after the resumed viewport ([#4565](https://github.com/mihazs/lazysh/pull/4565))

  <details><summary>Details</summary>

  The owned static-page test now distinguishes in-flight pre-pause captures from resumed captures, while retaining exact data-saver quality and idle assertions. No production defaults change.

  </details>

## 2.41.0

### Minor Changes

- feat(agents): preserve exact prompt receipts in bounded Claude Code and Codex history ([#4558](https://github.com/mihazs/lazysh/pull/4558))

  <details><summary>Details</summary>

  Add an optional digest of the complete recorded user prompt before display clipping. Newest conversation pages and live updates retain exact identities without increasing displayed history limits; old companions remain readable.

  </details>

## 2.40.1

### Patch Changes

- fix(test): wait for a complete owned browser debug-port marker ([#4551](https://github.com/mihazs/lazysh/pull/4551))

  <details><summary>Details</summary>

  Avoid treating a partially written Chrome or Firefox fixture marker as readiness. The production browser behavior and defaults are unchanged.

  </details>

## 2.40.0

### Minor Changes

- feat(agents): show when a reported agent session still has its verified live process ([#4397](https://github.com/mihazs/lazysh/pull/4397))

  <details><summary>Details</summary>

  A linked session row displays a read-only Live process label only after the companion revalidates the exact observed process. Older companions and unverified or exited processes remain unmarked.

  </details>
- feat(agents): show recorded Codex follow-up questions as native history ([#4513](https://github.com/mihazs/lazysh/pull/4513))

  <details><summary>Details</summary>

  Codex's structured asynchronous questions now appear as a read-only conversation card with the recorded choices. A historical question is not assumed to be live or unanswered. Older clients still receive and display the original assistant text.

  </details>

### Patch Changes

- fix(browser): keep the adaptive quality rung at the exact delivery threshold ([#4468](https://github.com/mihazs/lazysh/pull/4468))

  <details><summary>Details</summary>

  Floating-point rounding could incorrectly lower quality when the host was delivering exactly the required share of frames. Compare the existing 80% threshold and useful-frame-rate cap exactly, without changing adaptive quality defaults or timing.

  </details>

## 2.39.2

### Patch Changes

- fix(test): make desktop companion acceptance fixtures platform-aware ([#4455](https://github.com/mihazs/lazysh/pull/4455))

  <details><summary>Details</summary>

  Run the same owned ACP JSON exchange on all supported desktop hosts, assert the existing browser ownership refusal where attestation is unsupported, and update the native discovery and Windows companion probe checks. No runtime defaults or guards change.

  </details>

## 2.39.1

No changes in this release.

## 2.39.0

### Patch Changes

- test(agent): retry an owned setup executable only when exec reports busy ([#4423](https://github.com/mihazs/lazysh/pull/4423))

  <details><summary>Details</summary>

  Keep native Linux acceptance deterministic without repeating a command that has started.

  </details>

## 2.38.1

### Patch Changes

- fix(agents): show what a Codex agent and its sub-agents say to each other as lines in the Agent view ([#4359](https://github.com/mihazs/lazysh/pull/4359))

  <details><summary>Details</summary>

  A Codex conversation now shows each sub-agent interaction as one line that stays in its turn, outside the folded activity: the sub-agent started, a message or follow-up sent to it, its readable final answer (open the line to read it), its other messages, a wait with its result, the status listing and a sub-agent finished or stopped. The lines name the sub-agent by the nickname and role in its own rollout when the companion finds it, and never show Codex's encrypted texts. They replace the `spawn_agent`, `send_message`, `wait_agent`, `agent_completed` and `interrupt_agent` tool cards, which sat inside the folded activity row; there is no setting to bring the cards back.

  </details>

## 2.38.0

No changes in this release.

## 2.37.0

No changes in this release.

## 2.36.1

### Patch Changes

- fix(browser): build the companion for Windows again ([#4355](https://github.com/mihazs/lazysh/pull/4355))

  <details><summary>Details</summary>

  The Windows companion no longer fails to compile because of the host browser relay's kept-profile close, which only exists on Linux and macOS. Windows behavior is unchanged: it still has no host browser relay.

  </details>

## 2.36.0

### Minor Changes

- feat(agents): open a Codex sub-agent in the terminal from its row in the Agent view ([#4270](https://github.com/mihazs/lazysh/pull/4270))

  <details><summary>Details</summary>

  A Codex sub-agent row has Open in terminal: the companion types Codex's own `/subagents` list into the pane (tmux, Zellij or Herdr), moves to that sub-agent by the thread id the list prints, presses Enter, and says it opened only after reading the list again. It sends a closed set of keys, only to a pane that is at rest, and says why when it did not switch. `lazysh-agent open-codex-thread` is the new companion command.

  </details>

## 2.35.0

No changes in this release.

## 2.34.0

No changes in this release.

## 2.33.0

No changes in this release.

## 2.32.0

No changes in this release.

## 2.31.0

### Minor Changes

- feat(agents): show an unknown OpenCode part or message as a "Not shown natively" line ([#4298](https://github.com/mihazs/lazysh/pull/4298))

  <details><summary>Details</summary>

  An OpenCode part of an unknown type, or a V2 message of an unknown role, used to make the conversation unreadable. It now shows a muted line labelled with the type or role. The line carries no text, prompt or other field of the record.

  </details>

### Patch Changes

- fix(browser): end the host browser relay when the browser stops reading its pipe ([#4297](https://github.com/mihazs/lazysh/pull/4297))

  <details><summary>Details</summary>

  A Chrome that stays alive but stops reading its command pipe no longer holds the relay, and so the session, until it dies: the write gives up after 5 seconds, the session closes with `BrowserStalled` ("The browser on the host stopped responding and was ended.") and the browser is killed.

  </details>

## 2.30.0

No changes in this release.

## 2.29.0

No changes in this release.

## 2.28.0

No changes in this release.

## 2.27.0

No changes in this release.

## 2.26.4

No changes in this release.

## 2.26.3

### Patch Changes

- chore(agent): match a live agent process to a stored session report only when its PID, start time and owner still verify ([#4231](https://github.com/mihazs/lazysh/pull/4231))

  <details><summary>Details</summary>

  The companion can now tell which stored sessions still belong to a live agent process of this host, revalidating at use. Nothing in the app shows it yet, and it grants no input or transcript access.

  </details>

## 2.26.2

### Patch Changes

- fix(agents): open a long Claude Code session in the Agent view instead of "InvalidArgument: operation failed" ([#4293](https://github.com/mihazs/lazysh/pull/4293))

  <details><summary>Details</summary>

  A Claude Code session selected by its session id (Herdr and the live updates) failed with `InvalidArgument` once its transcript held more than 20,000 records, even though the same file opened by path. It now opens like that file does, and a transcript over the record limit reports `TooLarge`.

  </details>

## 2.26.1

### Patch Changes

- fix(agent): expect the shell-free Claude Code hook preview on Windows hosts ([#4315](https://github.com/mihazs/lazysh/pull/4315))

  <details><summary>Details</summary>

  The Windows companion already previews Claude Code's hook as the bound `shell-free-exec` form; the release test of that preview still expected the POSIX template and failed the Windows companion build.

  </details>

## 2.26.0

### Minor Changes

- feat(agents): start separate Antigravity conversations from Agent view ([#4273](https://github.com/mihazs/lazysh/pull/4273))

  <details><summary>Details</summary>

  A selected Antigravity project can start a separate ACP conversation with streamed updates and cancellation. Review bounded permission requests and choose an explicit once-only response, or cancel the turn; structured questions may fall back to chat, and existing selected records remain read-only. An idle app-created conversation can reconnect while its host channel remains open; the reconnect action keeps the messages already on screen. Use Reload conversation history to replace them with bounded text history when the provider supports loading that session.

  Restore the previous conversation after returning to Agent view on the same connected host and project.

  </details>

## 2.25.0

No changes in this release.

## 2.24.0

No changes in this release.

## 2.23.1

No changes in this release.

## 2.23.0

No changes in this release.

## 2.22.0

No changes in this release.

## 2.21.0

No changes in this release.

## 2.20.1

No changes in this release.

## 2.20.0

### Minor Changes

- feat(agents): discover running agent processes on macOS and Windows hosts ([#4034](https://github.com/mihazs/lazysh/pull/4034))

  <details><summary>Details</summary>

  The companion's snapshot now lists same-user agent processes on macOS and Windows, recognized by exact executable name with a process id and start time. Discovery never reads arguments or environment, so an agent run as a `node` or `bun` script is still found only on Linux.

  </details>

## 2.19.0

### Minor Changes

- feat(notifications): Accept a verified multiplexer failure from a connected client for relay delivery ([#4041](https://github.com/mihazs/lazysh/pull/4041))

  <details><summary>Details</summary>

  The companion gains `lazysh-agent relay report-multiplexer-failure --event-id <uuid>`. With relay delivery enabled it queues one `multiplexer_failed` alert under the client's UUID, so a repeated report is sent once. It does nothing while delivery is off. The app does not call it yet.

  </details>

## 2.18.0

### Minor Changes

- feat(hooks): manage Claude Code hooks on Windows hosts in the shell-free exec form ([#4229](https://github.com/mihazs/lazysh/pull/4229))

  <details><summary>Details</summary>

  On a Windows host `lazysh-agent hooks status`, `install` and `remove` now manage Claude Code. The hook is written in Claude Code's exec form (`command` is the absolute `lazysh-agent.exe` path and `args` is `["ingest", "--agent", "claude"]`), so no Git Bash or PowerShell quoting is involved and a path with spaces, an apostrophe or non-ASCII characters works. `hooks preview` reports `binaryBinding: currentExecutable` and the `shell-free-exec` dialect for Claude Code there. Codex, Droid, Gemini CLI, Cursor CLI and GitHub Copilot CLI stay preview-only on Windows. Needs a Claude Code release that supports `args`.

  </details>

## 2.17.0

No changes in this release.

## 2.16.0

### Minor Changes

- feat(agents): change the model and effort of a Claude Code session in Zellij and Herdr, not only tmux ([#4086](https://github.com/mihazs/lazysh/pull/4086))

  <details><summary>Details</summary>

  The model badge in the Agent view now switches a Claude Code session running in a Zellij or Herdr pane the same way as in tmux: the companion opens the agent's own `/model` dialog, picks the model and effort, uses it for this session only (never the saved default), and reports the change only after reading it back from the pane. It types into a pane only when the prompt box is empty and no turn is running, and a Zellij pane that is gone is refused. rmux and a terminal with no multiplexer still show the model read-only, now with a hint to use a tmux, Zellij or Herdr pane. `lazysh-agent models` and `set-model` take `--pane-id zellij:<session>:<n>` or `herdr:<session>:<pane id>`; update the companion on the host to use it.

  </details>

## 2.15.0

No changes in this release.

## 2.14.1

### Patch Changes

- fix(agents): follow a Codex conversation after a rewind in its TUI ([#4150](https://github.com/mihazs/lazysh/pull/4150))

  <details><summary>Details</summary>

  When Codex rewinds a conversation (Esc Esc, pick a prompt, edit, resend) it starts a new rollout file for the same session. The companion now accepts that file as the session's new transcript instead of marking the session ambiguous, reads a rollout that continues one of those files, and takes the newest rollout of a thread when Herdr names it. Any other change of reported path stays ambiguous. Claude Code rewinds were already read as the branch the TUI shows; a recorded session now holds that.

  </details>

## 2.14.0

No changes in this release.

## 2.13.0

### Minor Changes

- feat(agents): show the recorded Kimi Code goal and its status in the Agent view ([#4028](https://github.com/mihazs/lazysh/pull/4028))

  <details><summary>Details</summary>

  The read-only Kimi Code records view now shows the agent's current goal, its status (active, paused, blocked or complete) and its token and time use, and follows pause, resume, completion and clearing as the journal grows.

  </details>

## 2.12.0

### Minor Changes

- feat(agents): change a Codex session's model and reasoning effort from the Agent view's model badge ([#3964](https://github.com/mihazs/lazysh/pull/3964))

  <details><summary>Details</summary>

  The badge of a Codex session on tmux now opens the list from Codex's own model cache, each model with the levels it supports (Low to Extra high, and Max and Ultra where the model has them). A choice applies to that session only: `~/.codex/config.toml` is not touched. It needs an idle prompt, so a change asked while a turn runs waits for the turn to end. Codex 0.174 is the line this was observed on; another version, or a terminal without tmux, shows the badge read-only with the reason. The companion's `models` and `set-model` now answer for Codex, so update the companion on the host.

  </details>

## 2.11.3

No changes in this release.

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

No changes in this release.

## 2.10.0

### Minor Changes

- feat(agent): add `lazysh-agent setup` and `uninstall` for the browser shim and hooks, with repair after an update ([#3998](https://github.com/mihazs/lazysh/pull/3998))

  <details><summary>Details</summary>

  One idempotent command now checks, applies and repairs the browser shim and the lifecycle hooks of detected agents, and records what you opted into in the companion state directory. `setup --check --json` reports without writing, `setup --apply` is a no-op the second time, and `setup --repair` (also run once on the first `snapshot` of a new companion version) re-links a dangling shim wrapper and re-binds a hook whose companion path moved, only for recorded items. `uninstall` removes the recorded items and restores every shell startup file byte for byte. Nothing changes on a host until you apply it; `browser-shim` and `hooks` keep working as before.

  </details>

## 2.9.1

### Patch Changes

- fix(agents): the Agent view model badge follows a model change made in the agent's TUI ([#4145](https://github.com/mihazs/lazysh/pull/4145))

  <details><summary>Details</summary>

  A `/model` change in Codex now shows on the badge at once instead of after the next prompt, and Codex's reasoning effort shows again on 0.174. After the app switched the model from the badge, a later change in the TUI always replaces what the app read back, also when it returns to the earlier model. Claude Code's `/model`, `/effort` and model dialog already showed at once; its model picker shortcut (Alt+P) writes no record, so it still shows with the next reply.

  </details>

## 2.9.0

### Minor Changes

- feat(agents): switch the Gemini CLI model from the Agent view's model badge ([#3970](https://github.com/mihazs/lazysh/pull/3970))

  <details><summary>Details</summary>

  Tapping the badge on a Gemini CLI session lists Auto and the models Gemini offers, read from its own `/model` dialog when the picker opens, and applies the one you tap for that session only; the saved default in `~/.gemini/settings.json` is not touched. Gemini CLI has no reasoning-effort setting, so the picker shows no Effort section and says why. Gemini must be idle (not answering and with no draft) and on tmux; otherwise the picker offers Retry or the badge stays read-only with its reason.

  </details>
- feat(agents): show each workflow agent's prompt, result, error and attempt, and the run's arguments and return value ([#4025](https://github.com/mihazs/lazysh/pull/4025))

  <details><summary>Details</summary>

  The Explore view of a Claude Code workflow now lists, under each agent, its model, attempt, prompt, result or error, and at the top the script name, arguments, return value and run error. Long text is cut and opens with Show more. An older companion simply omits these fields.

  </details>
- feat(agents): show Kimi Code's recorded permission mode in the Agent view header ([#4022](https://github.com/mihazs/lazysh/pull/4022))

  <details><summary>Details</summary>

  The read-only Kimi Code view now shows the permission mode (`manual`, `auto` or `yolo`) its journal last recorded, and follows a change as the journal grows. Nothing is shown before the first recorded mode, and older companions show no chip.

  </details>

### Patch Changes

- fix(browser): say why an attach to your browser could not connect instead of calling it a refusal on the host ([#3978](https://github.com/mihazs/lazysh/pull/3978))

  <details><summary>Details</summary>

  A browser that quit after it was listed, a closed port and an answer that is not the browser now end the attach with their own messages, in English, Portuguese and Spanish. "Refused on the host" is shown only when the browser itself said no.

  </details>
- chore(agent): record the agent process a hook ran under, as groundwork for matching live processes to sessions ([#4037](https://github.com/mihazs/lazysh/pull/4037))

  <details><summary>Details</summary>

  On Linux the companion now stores, per session, the PID, start time and owner of the agent process that sent the latest report. Nothing in the app changes yet, and the record is not sent to clients or the relay.

  </details>
- fix(browser): find a Chromium started with its own profile and a debug port when attaching ([#4010](https://github.com/mihazs/lazysh/pull/4010))

  <details><summary>Details</summary>

  Attach to your browser listed nothing for a Chromium started with `--user-data-dir` and `--remote-debugging-port`, because Chromium rewrites its command line into one string. It is found now.

  </details>
- fix(agents): show Codex sub-agent spawns, messages, waits and results as cards in the Agent view conversation ([#4158](https://github.com/mihazs/lazysh/pull/4158))

  <details><summary>Details</summary>

  A Codex conversation now has a card for each sub-agent it spawns, messages, waits for, finishes or interrupts (`spawn_agent`, `send_message`, `wait_agent`, `agent_completed`, `interrupt_agent`), naming the sub-agent, its model and effort. Codex encrypts the task and message texts on disk, so the cards never show what was said.

  </details>

## 2.8.0

### Minor Changes

- feat(agents): show a Cline pane's configured model and effort on the Agent view badge ([#3953](https://github.com/mihazs/lazysh/pull/3953))

  <details><summary>Details</summary>

  A Cline pane now has a model badge. It shows the model and reasoning effort Cline's provider settings name, labelled as configured because the running session can differ, and says "Cline can't change model from here." instead of the generic text. Cline has no documented way to list or change models in a running session, so switching stays read-only until it has been observed on a real Cline. The companion's `lazysh-agent models --agent cline` returns the configured model; no credential leaves the host.

  </details>

## 2.7.1

No changes in this release.

## 2.7.0

### Minor Changes

- feat(agents): show the model of an Antigravity session on the Agent view's model badge ([#3972](https://github.com/mihazs/lazysh/pull/3972))

  <details><summary>Details</summary>

  The Antigravity hooks you already installed report the model, and the Agent view now names it on a badge. Changing the model or effort of `agy` from the badge is not available yet: the badge says that this version has not been checked, until a real `agy` run has been recorded. Update the companion on the host to see the model.

  </details>

## 2.6.1

No changes in this release.

## 2.6.0

No changes in this release.

## 2.5.0

No changes in this release.

## 2.4.1

### Patch Changes

- feat(agent): record a repeated lifecycle report once in the event journal ([#4051](https://github.com/mihazs/lazysh/pull/4051))

  <details><summary>Details</summary>

  A report that repeats the stored state of a session with no other report between, such as a provider retry of the same question, no longer adds a second journal entry; a question asked again after the agent resumed does. The journal now uses the same transition rule as push notifications.

  </details>

## 2.4.0

### Minor Changes

- feat(agents): change an OpenCode session's model and variant from the Agent view's model badge ([#3975](https://github.com/mihazs/lazysh/pull/3975))

  <details><summary>Details</summary>

  Tapping the badge on an OpenCode 2.x session lists the models of the providers you are signed in to, grouped by provider, each with the variants (its effort) that model offers. One tap switches the session through the OpenCode background service, so it works without a tmux pane, and a change asked while a turn runs applies from the next turn. The badge now also shows the variant the newest reply ran with. Keys and URLs in the service's model list are never passed on.

  </details>

### Patch Changes

- feat(agent): record the controlling terminal of an agent in a launched terminal ([#3993](https://github.com/mihazs/lazysh/pull/3993))

  <details><summary>Details</summary>

  The companion now reports `paneTty` (device, process group and start time) for hooks that run in a terminal lazysh launched, the first step toward confirmed input in plain SSH, Mosh, ET and local sessions. Nothing changes in the Agent view yet: those sessions still stage text in the terminal.

  </details>

## 2.3.3

No changes in this release.

## 2.3.2

No changes in this release.

## 2.3.1

### Patch Changes

- fix(agents): count the shells and monitors a sub-agent starts, and end tasks whose notice arrived mid-turn ([#3933](https://github.com/mihazs/lazysh/pull/3933))

  <details><summary>Details</summary>

  The Agent view showed `1 shell` and `1 monitor` where the Claude Code footer showed 4 and 4. Background shells and monitors that sub-agents start are now counted until they end, and a task whose completion notice arrived while a turn ran now ends. The companion needs this update; an older one keeps the old counts.

  </details>

## 2.3.0

No changes in this release.

## 2.2.3

No changes in this release.

## 2.2.2

No changes in this release.

## 2.2.1

No changes in this release.

## 2.2.0

### Minor Changes

- feat(agents): change the model and effort from the Agent view's model badge, starting with Claude Code ([#3946](https://github.com/mihazs/lazysh/pull/3946))

  <details><summary>Details</summary>

  Tapping the badge opens the agent's own list of models, each with the efforts that model supports. One tap applies one change, for that session only: the saved default in `~/.claude/settings.json` is not touched. Changes asked while a turn runs wait for it to end. An agent or pane that cannot switch shows the badge read-only with the reason, in English, Portuguese and Spanish, instead of the old "unavailable" text. Claude Code on tmux works now; the companion gains `lazysh-agent models --pane-id` and `set-model`, and a host with an older companion keeps the `/model` shortcut.

  </details>

## 2.1.1

### Patch Changes

- fix(agents): count shells Claude Code moves to the background itself ([#3911](https://github.com/mihazs/lazysh/pull/3911))

  <details><summary>Details</summary>

  The Agent view showed fewer running shells than the Claude Code footer. A command that ran past its timeout, or that Claude Code backgrounded so a message could reach the agent, was never counted. It now counts as a running shell until it ends.

  </details>

## 2.1.0

No changes in this release.

## 2.0.1

No changes in this release.

## 2.0.0

### Minor Changes

- feat(agents): show recorded OpenCode goal status ([#3531](https://github.com/mihazs/lazysh/pull/3531))

  <details><summary>Details</summary>

  The selected session shows its goal when the host records a supported goal state.

  </details>
- feat(notifications): Send one alert for an observed Linux host restart ([#3546](https://github.com/mihazs/lazysh/pull/3546))

  <details><summary>Details</summary>

  An enabled relay records the first observed boot as a baseline and reports a later boot change once. Older relays and unsupported destinations continue to receive their supported agent events.

  </details>
- feat(agents): show Gemini CLI notices in conversation history ([#3558](https://github.com/mihazs/lazysh/pull/3558))

  <details><summary>Details</summary>

  Recorded info, warning and error messages now appear as labelled text by default.

  </details>
- feat(agents): show Codex web searches in conversation history ([#3556](https://github.com/mihazs/lazysh/pull/3556))

  <details><summary>Details</summary>

  Codex conversations now show the recorded search query as a tool card by default.

  </details>
- feat(agent): reduce repeated companion update metadata downloads ([#3549](https://github.com/mihazs/lazysh/pull/3549))

  <details><summary>Details</summary>

  Scheduled checks reuse a validated ETag for the same release channel. A changed listing is verified again, and installation still resolves and verifies the release independently.

  </details>

### Patch Changes

- test(browser): include frame dimensions in navigation failure reports ([#3536](https://github.com/mihazs/lazysh/pull/3536))

## 1.147.0

No changes in this release.

## 1.146.0

No changes in this release.

## 1.145.0

No changes in this release.

## 1.144.0

No changes in this release.

## 1.143.2

### Patch Changes

- perf(browser): send one sharp still of the host Firefox page when it stops changing ([#3159](https://github.com/mihazs/lazysh/pull/3159))

  <details><summary>Details</summary>

  A page in the host Firefox that has stopped changing is captured once at JPEG quality 90 (when the quality ladder's rung is lower) and sent as a frame, then watched at the rung's quality again. Sharpening applies to automatic quality. Pinned quality keeps its chosen rung. The interaction boost and the CPU measurement on a quiet host of #1717 are still open.

  </details>

## 1.143.1

No changes in this release.

## 1.143.0

### Patch Changes

- test(hooks): speed up managed hook fixture admission on macOS ([#3462](https://github.com/mihazs/lazysh/pull/3462))

  <details><summary>Details</summary>

  The Rust test profile optimizes SHA-256 for fixture hashing. Release builds and executable validation keep their existing behavior.

  </details>

## 1.142.0

No changes in this release.

## 1.141.0

No changes in this release.

## 1.140.0

No changes in this release.

## 1.139.0

No changes in this release.

## 1.138.0

No changes in this release.

## 1.137.0

No changes in this release.

## 1.136.0

### Patch Changes

- feat(agents): show an empty chat for an Agent view session with no messages yet ([#3695](https://github.com/mihazs/lazysh/pull/3695))

  <details><summary>Details</summary>

  A freshly started agent now opens as a chat with its composer instead of a list of sessions or a read error, in tmux, Zellij and Herdr. The list of sessions moves to the options for a pane that runs a known agent. Update the host companion: older ones show a read error until the agent writes its first message.

  </details>

## 1.135.0

No changes in this release.

## 1.134.1

No changes in this release.

## 1.134.0

No changes in this release.

## 1.133.0

No changes in this release.

## 1.132.0

### Minor Changes

- feat(agents): show Grok Build goal status in the Agent view ([#3528](https://github.com/mihazs/lazysh/pull/3528))

  <details><summary>Details</summary>

  The goal comes from recorded Grok updates; unsupported or invalid statuses do not retain an old goal.

  </details>

## 1.131.0

No changes in this release.

## 1.130.1

No changes in this release.

## 1.130.0

No changes in this release.

## 1.129.0

### Minor Changes

- feat(companion): refuse a rollback when the kept previous companion is not the one the caller expected ([#3136](https://github.com/mihazs/lazysh/pull/3136))

  <details><summary>Details</summary>

  `lazysh-agent update --rollback --expect-previous-sha256 HEX64` restores the kept previous companion only when it has exactly that SHA-256, checked under the installation lock. Otherwise it exits 31 (`previousChanged`) and replaces nothing, so a repeated or stale rollback request can no longer undo the previous rollback or restore a copy another update replaced. Without the flag nothing changes.

  </details>

## 1.128.1

### Patch Changes

- fix(agents): preserve queued OpenCode questions and completions ([#3371](https://github.com/mihazs/lazysh/pull/3371))

  <details><summary>Details</summary>

  Keep actionable lifecycle reports ordered while the companion processes earlier events. The plugin still bounds its in-memory queue and may drop reports during overload or shutdown.

  </details>

## 1.128.0

### Minor Changes

- feat(agents): show recorded Grok Build mode changes ([#3529](https://github.com/mihazs/lazysh/pull/3529))

  <details><summary>Details</summary>

  The Agent view shows a known mode after Grok records it and leaves unreported modes unknown.

  </details>

## 1.127.0

No changes in this release.

## 1.126.0

### Minor Changes

- perf(browser): keep Firefox capture responsive for two seconds after input ([#3468](https://github.com/mihazs/lazysh/pull/3468))

  <details><summary>Details</summary>

  The automatic quality ladder temporarily uses the fastest Firefox capture pace after forwarded input, including on an unchanged page. A pinned quality rung keeps its chosen pace.

  </details>

## 1.125.2

No changes in this release.

## 1.125.1

### Patch Changes

- fix(browser): start Chromium on Linux when the host temporary path is too long ([#3428](https://github.com/mihazs/lazysh/pull/3428))

## 1.125.0

No changes in this release.

## 1.124.1

No changes in this release.

## 1.124.0

### Minor Changes

- feat(companion): explicitly install a managed copy of the running version ([#3380](https://github.com/mihazs/lazysh/pull/3380))

  <details><summary>Details</summary>

  The `update --ensure-managed` option installs the verified selected release when the running companion has that version but no managed copy exists. Ordinary updates keep their existing behavior.

  </details>
- feat(agent): retain bounded lifecycle observations on the host ([#3373](https://github.com/mihazs/lazysh/pull/3373))

  <details><summary>Details</summary>

  The companion now stores up to 2,000 attention and completion observations for seven days, even when push is disabled, and exposes cursor-based reading through `event-journal`. This is raw host metadata, not a deduplicated notification inbox; pruning occurs on journal reads or new observations.

  </details>

## 1.123.0

### Minor Changes

- feat(approvals): bind supported pending requests to their tmux server instance ([#3559](https://github.com/mihazs/lazysh/pull/3559))

  <details><summary>Details</summary>

  Older requests and unsupported or inaccessible server instances remain unbound.

  </details>
- feat(agents): show OpenCode subtask descriptions in conversation history ([#3560](https://github.com/mihazs/lazysh/pull/3560))

  <details><summary>Details</summary>

  Recorded subtask descriptions now appear by default without the underlying prompt or command.

  </details>
- feat(agent): show workflows launched by Claude sub-agents ([#3583](https://github.com/mihazs/lazysh/pull/3583))

  <details><summary>Details</summary>

  Path-selected and reported-history conversations include workflows from uniquely bound sub-agent transcripts, including nested agents, with their recorded progress when available.
  On Linux and macOS, session-ID conversations also show those workflows and live progress without exposing child transcript paths.

  </details>
- feat(agents): show selected Kimi Code session records ([#3564](https://github.com/mihazs/lazysh/pull/3564))

  <details><summary>Details</summary>

  The Agent view can show user and main-agent text from supported Kimi Code journals as partial, read-only history. Older companions continue to show reported state only.

  </details>

### Patch Changes

- fix(agent): keep Claude background work status accurate ([#3585](https://github.com/mihazs/lazysh/pull/3585))

  <details><summary>Details</summary>

  On Linux, an unreaped exited process no longer keeps a Claude session marked working or delays its done notification.

  Large recorded background-work counts no longer overflow when checking whether work remains; counts above the supported range are capped at the maximum.

  </details>

## 1.122.1

No changes in this release.

## 1.122.0

### Patch Changes

- fix(agent): detect Windows update tasks that point to a different executable ([#3326](https://github.com/mihazs/lazysh/pull/3326))

  <details><summary>Details</summary>

  The timer reports a changed command even when its path begins with the original executable path. The release candidate is checked against the real Windows task scheduler on an isolated runner.

  </details>

## 1.121.0

### Patch Changes

- test(browser): verify Firefox popups appear as streaming tabs ([#3423](https://github.com/mihazs/lazysh/pull/3423))

## 1.120.1

No changes in this release.

## 1.120.0

### Minor Changes

- feat(agents): manage Antigravity observation hooks in Settings ([#3277](https://github.com/mihazs/lazysh/pull/3277))

  <details><summary>Details</summary>

  Inspect an existing Antigravity profile and explicitly install or remove the named lazysh hook block while preserving other hooks.

  </details>
- feat(relay): add opt-in Linux startup for the notification sender ([#3260](https://github.com/mihazs/lazysh/pull/3260))

  <details><summary>Details</summary>

  The existing sender default stays unchanged. An explicitly installed systemd user service pins the enabled relay revision.

  </details>
- feat(agent): show OpenCode session titles in the Agent view ([#3169](https://github.com/mihazs/lazysh/pull/3169))

### Patch Changes

- fix(devices): resolve Windows Android SDK tools from the companion's working directory ([#3181](https://github.com/mihazs/lazysh/pull/3181))

  <details><summary>Details</summary>

  Windows companions now honor relative and empty Android SDK PATH entries when discovering devices and emulators.

  </details>
- fix(browser): preserve kept Chrome profile data when closing the relay ([#3252](https://github.com/mihazs/lazysh/pull/3252))

## 1.119.0

### Minor Changes

- feat(agent): report the current model and effort of a Claude Code session ([#3161](https://github.com/mihazs/lazysh/pull/3161))

  <details><summary>Details</summary>

  The companion now sends `session.effort` for Claude Code, read from each reply's recorded effort, and keeps `session.model` and `session.effort` current right after `/model` or `/effort` in the terminal, before the next reply. The fields stay absent when the session records none. Older clients ignore them.

  </details>
- feat(agent): distinguish tmux server instances in reports ([#3509](https://github.com/mihazs/lazysh/pull/3509))

  <details><summary>Details</summary>

  Linux lifecycle reports can include an opaque server-instance identity when the tmux process and socket can be verified. The field is omitted when that evidence is unavailable and contains no socket path or process ID.

  </details>

### Patch Changes

- test(agent): exercise app-driven companion updates on Windows ([#3334](https://github.com/mihazs/lazysh/pull/3334))

  <details><summary>Details</summary>

  The Windows companion candidate runs the existing concurrency, policy, corrupted-download and rollback checks against an owned release fixture.

  </details>

## 1.118.0

No changes in this release.

## 1.117.1

No changes in this release.

## 1.117.0

### Minor Changes

- feat(agents): inspect Antigravity ACP initialization capabilities ([#3243](https://github.com/mihazs/lazysh/pull/3243))

  <details><summary>Details</summary>

  Run lazysh-agent antigravity-acp-probe on the host to check whether its installed agy command accepts ACP v1 and see the advertised session and prompt capabilities.

  </details>
- feat(agents): report Antigravity execution state through opt-in hooks ([#3191](https://github.com/mihazs/lazysh/pull/3191))

  <details><summary>Details</summary>

  Print a named Antigravity hook block that reports working, interrupted and idle states to the companion. Background work remains working and stopped errors need attention. Merge it into the existing hooks.json to enable reporting.

  </details>

### Patch Changes

- fix(browser): show the selected Chrome tab instead of a stale frame after switching ([#3254](https://github.com/mihazs/lazysh/pull/3254))

## 1.116.1

No changes in this release.

## 1.116.0

### Minor Changes

- feat(agent): add `lazysh-agent models` to list the models Codex offers on a host ([#3097](https://github.com/mihazs/lazysh/pull/3097))

  <details><summary>Details</summary>

  The new read-only command prints each listed Codex model with its description and supported effort levels from the agent's own cache, and answers a fixed reason where no list exists (Codex never ran, or Claude Code). It changes no model or effort yet.

  </details>

### Patch Changes

- fix(notifications): alert when an agent turn is interrupted or its attention type changes ([#3056](https://github.com/mihazs/lazysh/pull/3056))

  <details><summary>Details</summary>

  A supported provider interruption (Claude Code, Codex, Grok Build, Cursor CLI) is now sent as needs-attention instead of a completed turn, and a change between specific waiting kinds (for example approval to question) queues a new push. Repeated generic notifications stay deduplicated. Host restarts and multiplexer loss are tracked separately.

  </details>

## 1.115.0

No changes in this release.

## 1.114.0

### Patch Changes

- fix(agents): stop naming sessions after harness markup and space the activity list ([#3034](https://github.com/mihazs/lazysh/pull/3034))

  <details><summary>Details</summary>

  A session whose first event was a background task notice or a message from another session was named after its raw tags, such as `<task-notification> <task-id>…`. Those messages no longer name a session, a later real prompt does, and older names that are markup are hidden. The cards of one project in the Activity list also have a gap between them now.

  </details>

## 1.113.0

No changes in this release.

## 1.112.0

No changes in this release.

## 1.111.2

No changes in this release.

## 1.111.1

No changes in this release.

## 1.111.0

### Minor Changes

- feat(account-usage): follow Cline profile environment overrides on Windows ([#2881](https://github.com/mihazs/lazysh/pull/2881))

  <details><summary>Details</summary>

  Follow the Cline CLI's profile environment variables (`CLINE_PROVIDER_SETTINGS_PATH`, `CLINE_DATA_DIR`, `CLINE_DIR`) on Windows hosts, with the same precedence as Linux and macOS, so a Windows user who points the Cline CLI at another profile gets quota from that store. The selected store uses the bounded Windows read, and a missing, malformed or nonregular store still reports not signed in without falling back to the home-directory login. Changed default: a Windows host with one of the variables set used to report the store unavailable and now reads it.

  </details>
- feat(notifications): read the macOS and Windows desktop lock state for the unlocked-desktop switch ([#2866](https://github.com/mihazs/lazysh/pull/2866))

  <details><summary>Details</summary>

  Read the lock state of a macOS or Windows host desktop for the opt-in `suppressWhileDesktopUnlocked` notification switch, and the process ancestry of a Windows host for the nested-agent switch. Only a known unlocked console session suppresses; a locked, unreported or unreadable state, or a hook that runs outside the console session (over SSH, in a service or in Remote Desktop), still notifies. Both switches stay off by default. No real lock or unlock transition on macOS or Windows hardware was observed.

  </details>
- feat(agents): install and remove the Grok Build hooks from the Agents hook setup ([#2828](https://github.com/mihazs/lazysh/pull/2828))

  <details><summary>Details</summary>

  The companion owns the profile's `hooks/lazysh.json` with the opted-in reported-history commands bound to the inspected executable, behind a reviewed plan, an ownership receipt and conflict handling. Explicit discovery schema 5 names Grok Build (`GROK_HOME` is taken literally, otherwise `~/.grok`); schemas 1 to 4 never do, so released clients keep working. The Grok Build trust and `allow_managed_hooks_only` caveats are shown in English, Portuguese (Brazil) and Spanish.

  </details>
- feat(agents): resolve the Agent view transcript on the companion behind an opaque reference ([#2900](https://github.com/mihazs/lazysh/pull/2900))

  <details><summary>Details</summary>

  Resolve the Agent view's Claude Code, Codex, Gemini CLI and Grok Build conversation on the host companion behind an opaque reference: the companion's reported-history lookup (`reported-history --reference`) answers with a reference it issued instead of the transcript path, and `transcript --reference` and `transcript-watch --reference` read the conversation it names, refusing without reading any file a reference it never issued, an altered, stale or foreign one. The app no longer receives or sends the host transcript path for a bound Agent view conversation; **Choose transcript** keeps its explicit path. Needs the updated host companion: with an older one the Agent view shows the detected agent with its conversation unavailable and asks to update the companion.

  </details>

## 1.110.0

### Minor Changes

- feat(agent): keep a Claude Code session working while it runs background shells, monitors, sub-agents or workflows ([#2969](https://github.com/mihazs/lazysh/pull/2969))

  <details><summary>Details</summary>

  `lazysh-agent snapshot` no longer reports a Claude Code session as done after `Stop` while its own records show work still running: the session registry's `shell` status (believed only while the agent process lives) and the `turn_duration` counts of background sub-agents and workflows. The row reads `working` ("Working in the background") with an optional `background` object (`agents`, `workflows`, `shells`), and `working` ("Turn resumed") when a finished task started a turn no hook reported yet. Changed default: a snapshot row the hooks left `done` can now read `working`. The stored state is unchanged, a dead process or an unreadable record leaves the hook state, and older clients and companions are unaffected.

  </details>
- feat(agent): add an optional operating system timer for the companion update check ([#2841](https://github.com/mihazs/lazysh/pull/2841))

  <details><summary>Details</summary>

  `lazysh-agent auto-update enable` installs the timer for the user's own account, without `sudo`: a systemd user timer on Linux, a launchd agent on macOS and a Scheduled Task on Windows, all waking the managed companion's `auto-update run` every hour (which decides from the settings whether a check is due). `auto-update disable` removes it and only files that carry the lazysh marker; `auto-update status` reports `timer`. `enable` exits 40 while the policy is `off`, 41 when the account cannot have a timer and 42 when the system refuses, putting the files back. No default changes: the timer is off until enabled.

  </details>
- feat(agent): check for a newer companion release on a schedule, with channel, interval and window ([#2841](https://github.com/mihazs/lazysh/pull/2841))

  <details><summary>Details</summary>

  The managed companion, when the app reads the snapshot and a check is due (about once a day), starts one detached `lazysh-agent auto-update run`: it asks the release metadata over HTTPS from the host, records `lastCheck` for `lazysh-agent update --status` (now also carrying the settings as `autoUpdate`) and `auto-update status`, and under the default policy `install` installs a newer verified release with the same guards as an app-driven update (never during an agent turn, never over a release rolled back from or one that failed verification, never to an older version, only inside the optional window). `auto-update set` gains `--channel stable|prerelease`, `--interval-hours 1..720` and `--window HH:MM-HH:MM|none`. A host that is offline records the failed check and waits an hour, doubling to a day. Changed default: the companion now makes one check of four small requests a day on its own and installs what it finds; `auto-update set --policy off` stops it.

  </details>
- feat(agent): hold a Claude Code done push while the session still runs background work ([#3006](https://github.com/mihazs/lazysh/pull/3006))

  <details><summary>Details</summary>

  The relay no longer sends "done" the moment `Stop` is reported while Claude Code's own records say the session still runs a background shell, monitor, sub-agent or workflow (or has started a turn no hook reported): the push is looked at again every 20 seconds, sent once nothing is open, dropped when the session reports another state (the resumed turn), and sent anyway after an hour. Changed default: a done push can arrive up to an hour after the turn ended. Sessions with no such evidence, other agents and every other push are unchanged, and the outbox schema is the same.

  </details>
- feat(agents): name each reported session from its first prompt so sessions in one folder are easy to tell apart ([#2954](https://github.com/mihazs/lazysh/pull/2954))

  <details><summary>Details</summary>

  The companion now keeps one line per session, cut from the first prompt the agent reports (Claude Code, Codex, Droid, Kimi, Grok Build, Copilot, Gemini CLI and Cursor), and reports it as `title` in the snapshot. The title is at most 80 characters, with whitespace collapsed and control characters removed; a bare slash command gives none. The first prompt names the session once and later prompts never replace it; an agent that reports its own `title` through the generic event replaces it.

  Changed default: this is the first prompt text the companion stores. Only that bounded line is kept; the rest of a prompt, tool arguments and transcript paths are still discarded, and the push notification relay still carries no text. A companion without a title omits the field, so older apps keep showing the folder and agent.

  </details>

### Patch Changes

- fix(agent): report and retire a legacy lazysh hook that runs beside the managed one ([#2968](https://github.com/mihazs/lazysh/pull/2968))

  <details><summary>Details</summary>

  A leftover `lazysh-agent ingest` hook at another path ingested every event a second time into the same store, doubling write contention, and an older companion rejected newer events. `hooks status` now lists these in `legacyDuplicates` and `hooks install` removes exactly them, leaving every other hook untouched.

  </details>
- fix(agent): give a cold Firefox as long to start as Chrome before the host browser relay gives up ([#2964](https://github.com/mihazs/lazysh/pull/2964))

  <details><summary>Details</summary>

  The Firefox adapter ended a session with `BrowserStartTimeout` after 30 seconds without the browser's port, while the Chrome launcher and relay wait 90 seconds. A Firefox starting on a loaded host could miss the shorter limit. Both now wait 90 seconds, and the closing message of a Firefox that never listened carries how long the relay waited.

  </details>
- test(agent): hold the storage gate in every test that flushes, so the slow-flush case stops flaking ([#2982](https://github.com/mihazs/lazysh/pull/2982))

  <details><summary>Details</summary>

  Five CLI tests opened stores or ran the companion without the cross-process volume gate, and their durable flushes queued in front of the sixteen-writer burst of `concurrent_hooks_preserve_every_event` under the simulated slow volume. No shipped behavior changes.

  </details>

## 1.109.0

### Minor Changes

- feat(multiplexers): open the exact tmux, rmux or Herdr pane that raised an agent notification ([#2859](https://github.com/mihazs/lazysh/pull/2859))

  <details><summary>Details</summary>

  Opening an inbox row, tapping a desktop notification or choosing **Open session** now focuses the pane of the event on the tmux or rmux server the event names (`paneServer`), or on the attached Herdr server for a `herdr:<session>:<pane id>` pane. A tmux or rmux pane of another server than the one your terminal is attached to is refused instead of guessed, and the Agent view, the status bar's current-pane agent and Jump To ignore a report of another server, so `%7` of `tmux -L work` is no longer taken for `%7` of the default server. The companion now records the Herdr pane of a hook run inside Herdr. Reports from companions that record no server keep today's behaviour (the attached server). No defaults change.

  </details>

### Patch Changes

- fix(agent): keep hook events the busy store refuses and record them on the next report ([#2967](https://github.com/mihazs/lazysh/pull/2967))

  <details><summary>Details</summary>

  Under heavy load the hook ingest waited its three seconds for the store's write lock, failed with `StorageError: operation failed (sqlite_code=5)` and the event was lost. The hook still fails in that case, but the event is now kept beside the store and recorded, in order, by the next ingest.

  </details>

## 1.108.0

### Minor Changes

- feat(browser): fit the host Firefox relay's polling and encoding to the link with the quality ladder ([#2842](https://github.com/mihazs/lazysh/pull/2842))

  <details><summary>Details</summary>

  The host browser relay (`lazysh-agent host-browser serve`, hidden, off until the host browser switch is on) now drives a managed Firefox from the same four-rung quality ladder as Chrome: the rung sets the capture's JPEG quality, how often Firefox is asked for a screenshot (every 50 ms at most, every 100 ms at the lowest rung) and the frame size (the page's device pixel ratio). It steps down within a second when the device acknowledges too few frames and up after ten stable seconds, and `quality {rung}` and Data saver hold a rung. A frame that repeats the last one does not count as produced. The two-second boost after input and the sharp still for a page that stopped changing are not done yet. The measured CPU cost per rung is in the feasibility document.

  </details>
- feat(agents): show Claude Code records lazysh does not map as a "Not shown natively" line in the Agent view ([#2815](https://github.com/mihazs/lazysh/pull/2815))

  <details><summary>Details</summary>

  A record of an unknown type, or a `system` record of an unmapped subtype, now appears as one muted line labelled with its type that opens to the agent's own text, instead of being dropped. Known housekeeping records and unmapped attachments stay hidden. No defaults changed.

  </details>

## 1.107.1

No changes in this release.

## 1.107.0

No changes in this release.

## 1.106.0

### Minor Changes

- feat(browser): navigate, go back and forward, reload and switch tabs in the host Firefox relay ([#2822](https://github.com/mihazs/lazysh/pull/2822))

  <details><summary>Details</summary>

  The Firefox adapter of the host browser relay (`lazysh-agent host-browser serve`) now answers `navigate`, `back`, `forward`, `reload`, `tabs`, `activateTab`, `newTab` and `closeTab` through WebDriver BiDi, and reports `navigation` and `tabs` as true. A page that Firefox lists as opened by the shown one (a popup) becomes a tab and takes the view, only the shown tab streams, titles are one `document.title` read each, and a page beyond sixteen is closed again. An address that is not `http`, `https` or `about:blank` is refused before Firefox is asked (Firefox 160 opens `file:` itself), and so is a tab the relay never listed. Firefox has no command to stop a load, so `stop` is refused and the capability record says `stop: false`. The command is still hidden and the app does not send these messages yet.

  </details>

### Patch Changes

- fix(agent): keep hook setup working after a profile folder is restored, copied or remounted ([#2911](https://github.com/mihazs/lazysh/pull/2911))

  <details><summary>Details</summary>

  Inspecting a hook profile failed with `HooksForeignRecord: operation failed` once the profile directory's device or inode changed, for example after a reboot on btrfs, so hooks could be neither updated nor removed. The setup record now stays bound to the agent and profile path, and the plan still refuses a directory swapped before apply. A record written for another folder is reported as unsupported with a specific explanation instead of an error, and every other hook setup failure shows a fixed, localized message instead of the companion's internal error name.

  </details>

## 1.105.1

### Patch Changes

- fix(agent): stop hook failures after large file reads in Claude ([#2913](https://github.com/mihazs/lazysh/pull/2913))

  <details><summary>Details</summary>

  The hook command rejected any event over 256 KiB, so a `Read` of a large file ended in `PostToolUse:Read hook failed: lazysh-agent: InvalidEvent` and the activity event was lost. Hook events now accept up to 32 MiB; approvals and reported history keep their smaller bound.

  </details>

## 1.105.0

### Minor Changes

- feat(browser): let the host browser relay's Firefox take pointer, wheel, key and text input ([#2821](https://github.com/mihazs/lazysh/pull/2821))

  <details><summary>Details</summary>

  After Control is turned on, `lazysh-agent host-browser serve` maps the same pointer, wheel, key and text messages as Chrome, with the same bounds, refusals and rate limit, to WebDriver BiDi `input.performActions` through a closed, bounded allow-list. A rejected sequence is released, and the capability record says Firefox has no page pinch and no composition. The command is hidden and the app has no viewer yet.

  </details>

### Patch Changes

- fix(agents): list script-file and resumed dynamic workflows by name with their progress ([#2806](https://github.com/mihazs/lazysh/pull/2806))

## 1.104.2

No changes in this release.

## 1.104.1

### Patch Changes

- feat(notifications): retain the local source of relay events ([#2789](https://github.com/mihazs/lazysh/pull/2789))

## 1.104.0

### Minor Changes

- feat(agents): show running agent processes on Linux hosts ([#2542](https://github.com/mihazs/lazysh/pull/2542))

  <details><summary>Details</summary>

  The Agents page lists same-user processes recognized by executable name, including agents started outside a multiplexer. Process discovery is read-only and does not infer a conversation or input destination.

  </details>

## 1.103.0

### Patch Changes

- fix(agents): stop a Claude Code row reporting a running turn after you interrupt it with Esc ([#2780](https://github.com/mihazs/lazysh/pull/2780))

  <details><summary>Details</summary>

  Claude Code sends no hook when the person interrupts a running turn, so the row stayed at working until the next prompt. `lazysh-agent snapshot` now reads the end of the session's conversation file for each working Claude Code row and marks it done ("Turn interrupted") when the last main-thread record is the interruption marker written after the row's last report. A newer prompt or tool call, a sub-agent's records and a marker older than the last report settle nothing.

  </details>

## 1.102.5

No changes in this release.

## 1.102.4

No changes in this release.

## 1.102.3

No changes in this release.

## 1.102.2

### Patch Changes

- fix(notifications): start the enabled host relay sender automatically ([#2673](https://github.com/mihazs/lazysh/pull/2673))

  <details><summary>Details</summary>

  Agent reports restart an absent sender. Hosts that use an external supervisor can set `LAZYSH_RELAY_AUTOSTART=0`.

  </details>

## 1.102.1

No changes in this release.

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

- fix(agent): read complete browser relay command records ([#2591](https://github.com/mihazs/lazysh/pull/2591))

  <details><summary>Details</summary>

  The host-browser test fixture waits for each record's newline before parsing it.

  </details>

## 1.101.5

No changes in this release.

## 1.101.4

No changes in this release.

## 1.101.3

No changes in this release.

## 1.101.2

No changes in this release.

## 1.101.1

No changes in this release.

## 1.101.0

### Minor Changes

- feat(agents): read Senpi session records

  <details><summary>Details</summary>

  Discover Senpi histories from its agent directory and read their messages and tool results in recorded Chat and Usage.

  </details>

## 1.100.3

No changes in this release.

## 1.100.2

No changes in this release.

## 1.100.1

No changes in this release.

## 1.100.0

No changes in this release.

## 1.99.0

No changes in this release.

## 1.98.6

No changes in this release.

## 1.98.5

No changes in this release.

## 1.98.4

No changes in this release.

## 1.98.3

No changes in this release.

## 1.98.2

No changes in this release.

## 1.98.1

No changes in this release.

## 1.98.0

No changes in this release.

## 1.97.11

No changes in this release.

## 1.97.10

No changes in this release.

## 1.97.9

No changes in this release.

## 1.97.8

No changes in this release.

## 1.97.7

### Patch Changes

- feat(browser): keep the host browser relay's profile until Clear browser data ([#1995](https://github.com/mihazs/lazysh/pull/1995))

  <details><summary>Details</summary>

  Add `--keep-profile` to the hidden host browser relay (`lazysh-agent host-browser serve --keep-profile`): the session uses the one kept profile, leaves it for `host-browser --clear-data`, and is refused while another browser holds it. Without the option the relay stays ephemeral. Nothing is offered in the app yet; no defaults change.

  Updated companions coordinate stale profile recovery and clearing. Stop older companion sessions before using a kept profile or clearing browser data, as older versions do not participate in this coordination.

  The browser is now stopped with SIGTERM to its main process first, so what a page stored in the kept profile (`localStorage`) survives a prompt stop (#2045); only a browser that has not exited in three seconds has its whole process group killed.

  </details>
- feat(browser): fit the host browser relay's stream to the link with a quality ladder ([#1997](https://github.com/mihazs/lazysh/pull/1997))

  <details><summary>Details</summary>

  Fit the host browser relay's stream to the link and the device (`lazysh-agent host-browser serve`, hidden, off until the host browser switch is on): a quality ladder of four rungs (JPEG quality, frame size and every-nth-frame) that steps down within a second when the device acknowledges too few of the frames the page produces and up after ten seconds that fit, `quality {rung}` from the client to hold a rung (Data saver) or to adapt again with `auto`, `quality {rung, pinned}` to the client, every frame for two seconds after forwarded input, and `--idle-release SECONDS` (default 600) which ends a session whose view stayed hidden with `IdleReleased`. Nothing in the app sends or shows these yet.

  </details>
- fix(ios): answer a slow Simulator boot, shutdown or reboot as requested instead of DeviceTimeout ([#2002](https://github.com/mihazs/lazysh/pull/2002))

  <details><summary>Details</summary>

  Answer an iOS Simulator boot, shutdown or reboot that `simctl` is still carrying out after ten seconds as requested instead of `DeviceTimeout`, report a reboot whose shutdown is still running as `shutting_down`, report slow iOS discovery as a warning after one retry, and show a note for each answer in the Devices panel. Changed response shape: an iOS reboot can answer `status: "shutting_down"`.

  </details>
- feat(browser): carry navigation, tabs, dialogs and notices over the host browser relay ([#2001](https://github.com/mihazs/lazysh/pull/2001))

  <details><summary>Details</summary>

  Teach the host browser relay (`lazysh-agent host-browser serve`) navigation, tabs and a page's dialogs: `navigate`, `back`, `forward`, `reload`, `stop`, `tabs`, `activateTab`, `newTab`, `closeTab` and `answerDialog` become the browser's allow-listed calls, and the relay reports the tab list, the page's dialogs and a denied download or file chooser. An address that is not `http`, `https` or `about:blank`, a tab the browser does not have and an answer with no dialog open are refused and counted. The command is still hidden and nothing in the app sends these messages yet.

  </details>
- fix(herdr): on macOS the Herdr event stream ends cleanly when the Herdr server closes its socket ([#2402](https://github.com/mihazs/lazysh/pull/2402))

  <details><summary>Details</summary>

  On macOS the companion's Herdr event stream stopped with `Invalid argument` when the Herdr server closed the socket, instead of ending the stream so the Agent view resubscribes or falls back to polling. The read no longer fails when the platform refuses a timeout on a closed socket.

  </details>

## 1.97.6

No changes in this release.

## 1.97.5

No changes in this release.

## 1.97.4

No changes in this release.

## 1.97.3

### Patch Changes

- fix(agent): a loaded machine no longer makes the Agent view fail to read an OpenCode or Hermes conversation ([#2373](https://github.com/mihazs/lazysh/pull/2373))

  <details><summary>Details</summary>

  Reading an OpenCode or Hermes conversation from its SQLite database stops after a 2 second budget so a malformed database cannot run away. The budget counted elapsed time, so a companion that a busy or throttled machine left waiting for its turn was interrupted with `interrupted` even though the read was cheap. The budget now counts the CPU time the read uses: a stalled reader is never cut off, and a runaway query still is (as is one that exceeds the 10 million SQLite step cap, which is unchanged). On Windows the budget still counts elapsed time.

  </details>

## 1.97.2

No changes in this release.

## 1.97.1

No changes in this release.

## 1.97.0

### Minor Changes

- feat(usage): let a host forbid account quota reads ([#1823](https://github.com/mihazs/lazysh/pull/1823))

  <details><summary>Details</summary>

  Let a host forbid account quota reads (#1588, slice of #18). `lazysh-agent usage-collection show` and `usage-collection update --expected-revision R --account-quota-enabled true|false` read and change a new `usage-collection.json` policy beside `settings.json`. With the switch off, `lazysh-agent account-usage` answers a new `disabled` state with no report before it opens a credential, starts a helper or contacts a provider, and the app shows that the host does not allow account usage reads, in English, Portuguese and Spanish, with no percentage. The default is on, so nothing changes for existing hosts; an unreadable policy fails the read closed.

  </details>
- feat(usage): record account quota samples on an opt-in user-level timer ([#1823](https://github.com/mihazs/lazysh/pull/1823))

  <details><summary>Details</summary>

  Add the opt-in usage collector (#1588, slice of #18). `lazysh-agent usage-collector enable [--interval-minutes N]` installs a user-level timer (a systemd user timer, a launchd agent or a Scheduled Task, no sudo) that wakes `usage-collector run` every five minutes, and `disable` removes it. While it is on, a run records one bounded sample of the account quota report per interval (percentages, resets and staleness only: no plan, balance, credential, prompt or path) in `usage-samples.json`, at most 1000 samples, 7 days and 1 MiB. `status [--limit N]` shows the policy, the timer, the last run and the samples with the host's clock. It is off by default, nothing runs or is written while it is off, and it honors the account quota switch.

  </details>
- feat(agents): answer OpenCode permissions and questions through its local service ([#1841](https://github.com/mihazs/lazysh/pull/1841))

  <details><summary>Details</summary>

  Answer OpenCode permission requests and question forms, and stop a turn, from the Agent view through OpenCode's local background service, with the exact request checked again before every answer.

  </details>
- feat(usage): add host switches for simulator streaming and port scanning in their own host-features.json ([#1813](https://github.com/mihazs/lazysh/pull/1813))

  <details><summary>Details</summary>

  Add host feature switches in their own `host-features.json`: `lazysh-agent settings features show|update` controls whether `devices ... stream` is allowed (it fails with `SimulatorStreamingDisabled` before any SDK process) and whether the app's port scanning is allowed; the Preview panel reads the port-scan switch before every discovery and says when the host turned it off, and Host companion settings offers both switches with a conflict-safe save. `settings.json` is unchanged, so an older companion keeps working. Changed default: the Preview panel now remembers the HTTP check and the automatic refresh for each saved host instead of resetting them on every visit.

  </details>

## 1.96.0

### Minor Changes

- feat(hooks): manage OpenCode, Cline and Amp hook plugins on Windows hosts ([#1962](https://github.com/mihazs/lazysh/pull/1962))

  <details><summary>Details</summary>

  Set up the OpenCode, Cline and Amp hook plugins on Windows hosts: `lazysh-agent hooks status`, `install` and `remove` now work there for those three providers, with owner SID, DACL, reparse-point, hard-link and stream-name admission and a replacement-race-safe commit, instead of reporting managed setup unsupported. The other providers stay preview-only on Windows.

  </details>

### Patch Changes

- fix(agents): stop a Claude Code row waiting for approval after you reject its permission dialog ([#1955](https://github.com/mihazs/lazysh/pull/1955))

  <details><summary>Details</summary>

  Settle a Claude Code row that waits at a permission dialog the person rejected: Claude Code sends no hook for No or Esc, so `lazysh-agent snapshot` now reads the end of the session's conversation file and marks the row done ("Turn interrupted") when its last record is the interruption marker written after the wait began. A rejection older than the wait, or anything said after it, settles nothing, and a host whose snapshot cannot find the file keeps the previous behaviour.

  </details>

## 1.95.7

No changes in this release.

## 1.95.6

No changes in this release.

## 1.95.5

No changes in this release.

## 1.95.4

No changes in this release.

## 1.95.3

No changes in this release.

## 1.95.2

No changes in this release.

## 1.95.1

No changes in this release.

## 1.95.0

No changes in this release.

## 1.94.0

No changes in this release.

## 1.93.9

No changes in this release.

## 1.93.8

No changes in this release.

## 1.93.7

No changes in this release.

## 1.93.6

No changes in this release.

## 1.93.5

No changes in this release.

## 1.93.4

No changes in this release.

## 1.93.3

No changes in this release.

## 1.93.2

No changes in this release.

## 1.93.1

No changes in this release.

## 1.93.0

### Minor Changes

- feat(agents): map Grok Build sub-agent, background job and edit records to the work cards ([#1986](https://github.com/mihazs/lazysh/pull/1986))

  <details><summary>Details</summary>

  Read the sub-agents, background commands and monitors of a Grok Build session into the Agent view's background-work panel, and show a Grok Build edit as the shared diff card (#1847, follow-up of #1285). In the conversation view, `subagent_spawned` and `subagent_finished` become a sub-agent row and `task_backgrounded` and `task_completed` a command or monitor row, each with its recorded end; a launch with no end stays running, and a record of another shape changes nothing. A completed `edit` call whose output is exactly one ACP `diff` becomes an `edit` call carrying that diff, and any other shape stays an ordinary tool block. The shapes come from the official writer source the Grok fixtures pin, not from a live session. No defaults change.

  </details>
- feat(browser): stream the host's Firefox through WebDriver BiDi in the relay ([#1996](https://github.com/mihazs/lazysh/pull/1996))

  <details><summary>Details</summary>

  Teach the host browser relay (`lazysh-agent host-browser serve`) to stream Firefox 159 or newer over WebDriver BiDi: a private profile, `--no-remote`, a random loopback port used only by the relay (the exact `Host` Firefox requires and no `Origin`), polled and pipelined JPEG screenshots that skip repeats, the page's title and address as text, a closed allow-list for every BiDi command, and a session that is always ended and, when Firefox already holds one, replaced by a Firefox the relay starts. A headless Firefox started this way writes no download, and its profile blocks permission prompts and turns off telemetry and update checks. The command is hidden and the app has no viewer yet; input, tabs, navigation and the adaptive frame rate for Firefox follow the matching Chrome slices.

  </details>

### Patch Changes

- fix(agent): start the Android video preview on an idle screen of a guest that prints a warning line ([#1987](https://github.com/mihazs/lazysh/pull/1987))

  <details><summary>Details</summary>

  Fix the Android video preview never starting on an idle screen of a guest that prints a warning line before its screenshot, such as Waydroid: the screenshots that stand in for a video frame read the PNG without skipping that line, so each was dropped as an invalid image and the stream ended in `DeviceTimeout`. They now read it the way **Capture screen** does.

  </details>

## 1.92.3

No changes in this release.

## 1.92.2

No changes in this release.

## 1.92.1

No changes in this release.

## 1.92.0

No changes in this release.

## 1.91.4

### Patch Changes

- fix(agent): keep the transcript-watch heartbeat on time while the stream waits after a slow projection. ([#2248](https://github.com/mihazs/lazysh/pull/2248))

  <details><summary>Details</summary>

  After re-reading a very large transcript the stream waits three times as long as the read took before it checks the file again, and it sent no heartbeat during that wait. A read of a few seconds therefore left the channel silent for longer than the documented 5 seconds, and a longer one could reach the 20 seconds after which the app treats the stream as dead. Heartbeats are now sent every 5 seconds during the wait.

  </details>

## 1.91.3

No changes in this release.

## 1.91.2

No changes in this release.

## 1.91.1

No changes in this release.

## 1.91.0

### Minor Changes

- feat(hooks): set up agent hooks on macOS hosts from the app ([#1949](https://github.com/mihazs/lazysh/pull/1949))

  <details><summary>Details</summary>

  The host companion now writes managed hook configuration on macOS, with ACL, link and replacement-race checks, instead of reporting managed setup unsupported. No defaults change.

  </details>
- feat(hooks): install, update and remove Kimi Code 2.4 approval hooks from Agent hook setup ([#1947](https://github.com/mihazs/lazysh/pull/1947))

  <details><summary>Details</summary>

  **Agent hook setup** lists Kimi Code (`KIMI_CODE_HOME`, otherwise `~/.kimi-code`) and installs three `[[hooks]]` entries (`PermissionRequest`, `PermissionResult`, `SessionEnd`, five seconds) as an owned block at the very end of the profile's existing `config.toml`. Every earlier byte, including comments, secrets, CRLF line endings, foreign hooks and the file mode, is kept; a UTF-8 BOM is refused unchanged because Kimi Code 2.4.1 rejects it. The result is validated as TOML before it is written, a missing `config.toml` is refused instead of created, and update or remove act only on that exact end-of-file block (an edit after it, a moved block or an inline `hooks` setting is a conflict, never a rewrite). It needs the updated host companion: the app asks for discovery schema 4 first and falls back to 3 and 2 for older companions, which keep Kimi manual, as do the legacy Kimi CLI 1.52 profile and custom config paths. No default changes. A one-off run of the official Kimi Code 2.4.1 `kimi doctor` accepted the result; macOS, Windows and a real authenticated Kimi session were not exercised.

  </details>
- feat(hooks): report whether the host received an agent's events in `lazysh-agent hooks status` ([#1945](https://github.com/mihazs/lazysh/pull/1945))

  <details><summary>Details</summary>

  Add an additive `readiness` object to `lazysh-agent hooks status`: whether this host's companion store holds a lifecycle event of the selected agent and when the latest one arrived (read-only, never creating the store), with provider reload, provider trust, pane binding and remote delivery reported as `notChecked`. `reporting` and `trust` are unchanged.

  </details>
- feat: Update the host companion by itself when a newer lazysh app connects ([#1948](https://github.com/mihazs/lazysh/pull/1948))

  <details><summary>Details</summary>

  A companion that is older than the app that talks to it (the app says which version it is in `LAZYSH_APP_VERSION`, set on every command it runs), under the new `lazysh-agent auto-update` policy `install` (the default), starts one detached `lazysh-agent update --yes --version <the app's version>` in the background and replies to the request as usual, with an `update` field in `snapshot`. It never downgrades, defers when a recent active turn is reported or session state cannot be read, runs one update at a time and backs off after a failure. `lazysh-agent auto-update status` and `set --expected-revision R --policy off|notify|install` show and change the policy.

  </details>

### Patch Changes

- change: Refuse a companion release response when its version differs from the requested update version ([#1948](https://github.com/mihazs/lazysh/pull/1948))

## 1.90.0

No changes in this release.

## 1.89.1

No changes in this release.

## 1.89.0

### Minor Changes

- feat(companion): stream a Herdr server's agent-status changes with `lazysh-agent herdr-events` ([#1873](https://github.com/mihazs/lazysh/pull/1873))

  <details><summary>Details</summary>

  `lazysh-agent herdr-events --session NAME` is a long-lived stream of a Herdr server's agent-status changes over `events.subscribe` (frames `hello`, `status`, `changed`, `heartbeat`, `end` and `unsupported`). A frame names the pane, workspace, agent kind and directory and never a title, command or screen text; a Herdr that cannot stream is reported as `unsupported`. It ends when its input closes and starts nothing on the host. Nothing in the app reads it yet and no defaults change; an update of the host companion is needed to have the command.

  </details>

## 1.88.0

### Minor Changes

- feat(companion): admit the managed Windows companion namespace by owner, DACL and reparse point ([#1901](https://github.com/mihazs/lazysh/pull/1901))

  <details><summary>Details</summary>

  Admit the managed Windows companion namespace by owner, DACL and reparse point before `lazysh-agent update` and `installation` use it (#1724, part of #490). `%LOCALAPPDATA%\lazysh\companion` and `lazysh-agent.exe` are checked from the local application data folder down: a link, junction or other reparse point, a directory another account can change, an executable another account owns or can access, and an executable that is no regular file exit 27 (`unsafeInstallLocation`) from `update`, and fail `installation inspect` and `install` with `InstallUnsafeNamespace` or `InstallUnsafeFile`, before anything is created, run or replaced. On Windows, `installation inspect` now also reports the `destination` and the `existing` executable; Windows installation stays unsupported. Changed default: a Windows host whose managed namespace another account can change, which `update` used to accept, now exits 27 and has to be corrected by the user.

  </details>

### Patch Changes

- fix(ios): send taps, swipes and button presses to an iOS Simulator through idb ([#1912](https://github.com/mihazs/lazysh/pull/1912))

  <details><summary>Details</summary>

  idb 1.7.8 rejects a top-level `tap`, `swipe` or `button` (`invalid choice`) because they are `idb ui` subcommands, so no input ever reached a Simulator (#1731, part of #19). The optional idb controls now run `idb ui tap`, `idb ui swipe` and `idb ui button`.

  A real run on a hosted macOS runner (Xcode 26.6, an iOS 26.5 Simulator, idb 1.7.8) verified the companion identity in screen points, a continuous video preview, a tap at a point read from the Simulator's own accessibility frame, an edge swipe, Home and the hardware buttons, and shutdown and boot by UUID. The new non-required `ios-idb-acceptance` workflow repeats that run; the versions and limits are in [the device acceptance record](docs/reference/devices-acceptance.md#ios-simulator-idb-acceptance).

  `simctl shutdown` can outlast the companion's ten-second command limit (7 to 66 seconds, tracked in #1911), and `idb ui describe-all` fails on the home screen, so no iOS accessibility tree is added. Needs the updated host companion on the Mac. No defaults change.

  </details>

## 1.87.1

No changes in this release.

## 1.87.0

No changes in this release.

## 1.86.0

### Minor Changes

- feat(agents): show a Copilot CLI, Kimi CLI or Droid session's records in the Agent view, labelled as partial ([#1846](https://github.com/mihazs/lazysh/pull/1846))

  <details><summary>Details</summary>

  A GitHub Copilot CLI, Kimi CLI or Droid pane that reports a session now shows that session's records in the Agent view: read-only, under a partial label, with the hook state in the header and Show terminal. The companion's `discover` names `sessionId` for these three adapters (additive). Agents the view cannot read (Pi, OMP, Hermes, Cursor, Amp, Grok Build) now say that the view shows only their last reported state instead of pointing at a setting that cannot fix it. No defaults change. Refs #1658, #1125.

  </details>
- feat(agents): follow a Grok Build session in the Agent view ([#1845](https://github.com/mihazs/lazysh/pull/1845))

  <details><summary>Details</summary>

  With the updated host companion, print the opted-in hook fragment (`lazysh-agent grok-config --reported-history`), review it and save it as `~/.grok/hooks/lazysh.json`: a Grok Build hook then reports the session id, the pane it ran in and the path of its session log (`updates.jsonl`), and the Agent view of that tmux pane shows the conversation (turns, thinking, tool calls with their output and status, the plan card) and the state (working, done, failed, waiting for an approval), polling the log about every two seconds, with the guarded send. The Claude Code hooks reach Grok Build too (it runs `~/.claude/settings.json`), so a report that carries Grok's own input is now shown as **Grok Build**, not as a Claude Code session. Nothing is guessed from processes or from the newest file of a folder: a report without a log path binds nothing, a sub-agent's events are ignored, and two different paths for one session stay unusable. Questions and approvals stay in the terminal; the view says so and holds the draft, and it offers Grok Build no Stop key and no `@` or `/` suggestions because no key was checked on a real Grok Build. The same terminal notice now also appears when Gemini CLI or OpenCode waits for an approval or a plan decision, which the view cannot answer. A session past 10,000 log records or 16 MiB shows the reader's error and leaves the terminal. Verified with synthetic fixtures built from the pinned official source and the real executable on Linux; no Grok Build binary or account was available, so a run against a real agent is still open on #1842. No defaults change.

  </details>

## 1.85.1

No changes in this release.

## 1.85.0

No changes in this release.

## 1.84.0

### Minor Changes

- feat(agent): add `lazysh-agent review status` and `review diff` to the host companion ([#1803](https://github.com/mihazs/lazysh/pull/1803))

  <details><summary>Details</summary>

  Add `lazysh-agent review status` and `review diff` to the host companion: the Diff view's changed files and one file's patch from a terminal on the host, as plain text or one JSON line, read-only and under the app's size bounds, with its help in English, Brazilian Portuguese and Spanish. The app and the companion now build their Git review commands in one shared module; the app's behavior does not change.

  </details>
- feat(notifications): add opt-in switches that keep nested-agent and unlocked-desktop events off the relay ([#1820](https://github.com/mihazs/lazysh/pull/1820))

  <details><summary>Details</summary>

  `lazysh-agent settings notifications show|update` keeps events of an agent that another agent started, and events raised while the host's desktop is unlocked, out of the relay notification queue. Both switches default to off and live in their own `notification-policy.json`, so an older companion keeps reading `settings.json`. A nested agent's Claude permission request takes no approval while the first switch is on. Unlocked-desktop detection is Linux only; macOS and Windows always notify.

  </details>

## 1.83.1

No changes in this release.

## 1.83.0

### Minor Changes

- feat: Add `lazysh-agent herdr-pane-input --session NAME`, the host half of typing into one named pane of an… ([#1784](https://github.com/mihazs/lazysh/pull/1784))

  <details><summary>Details</summary>

  Add `lazysh-agent herdr-pane-input --session NAME`, the host half of typing into one named pane of an unchanged stock Herdr: JSON lines on stdin and stdout that pin the Herdr server process and refuse any other server at the same socket path.

  </details>

## 1.82.1

No changes in this release.

## 1.82.0

### Minor Changes

- feat(devices): touch an Android device on its video preview ([#1773](https://github.com/mihazs/lazysh/pull/1773))

  <details><summary>Details</summary>

  With **Enable device input** ticked, a tap or swipe on the video is mapped to the display's pixel size that **Verify Android video tools** reports and sent with that size to the host companion (`lazysh-agent devices android tap` and `swipe`). The companion reads the display size again and refuses the gesture with `DeviceDimensionsChanged` when it changed (a rotation or resize) or the point is outside it, so a gesture never lands on the wrong point; the refusal also stops the video. A 180-degree rotation that keeps the size is not detected. Needs the updated host companion; an older one keeps the video view-only. A real Waydroid Android 13 guest accepted and refused gestures as described; the published CI emulator has not run the new case yet. Changed default: the Android video preview is no longer always view-only.

  </details>

## 1.81.0

### Minor Changes

- feat(devices): inspect and act on an Android device's screen elements from the device controls ([#1774](https://github.com/mihazs/lazysh/pull/1774))

  <details><summary>Details</summary>

  Issue #19. **Inspect screen elements** lists what Android's accessibility service reports on the foreground screen (label, class, resource id, bounds and actionable flags, at most 300), and **Tap** and **Long press** act on one element: the host companion (`lazysh-agent devices android ui tree` and `ui act`) re-reads the screen, finds the one enabled element with that identity and touches the centre of its bounds, or fails without touching anything when none matches. The buttons need **Enable device input**. No scrolling, text entry or iOS accessibility yet. Needs the updated host companion. No defaults change.

  </details>

## 1.80.4

No changes in this release.

## 1.80.3

### Patch Changes

- @lazysh/account-usage@1.80.3
  - @lazysh/common@1.80.3
  - @lazysh/companion-release@1.80.3
  - @lazysh/notification-client@1.80.3

## 1.80.2

### Patch Changes

- @lazysh/account-usage@1.80.2
  - @lazysh/common@1.80.2
  - @lazysh/companion-release@1.80.2
  - @lazysh/notification-client@1.80.2

## 1.80.1

### Patch Changes

- @lazysh/account-usage@1.80.1
  - @lazysh/common@1.80.1
  - @lazysh/companion-release@1.80.1
  - @lazysh/notification-client@1.80.1

## 1.80.0

### Patch Changes

- @lazysh/account-usage@1.80.0
  - @lazysh/common@1.80.0
  - @lazysh/companion-release@1.80.0
  - @lazysh/notification-client@1.80.0

## 1.79.7

### Patch Changes

- @lazysh/account-usage@1.79.7
  - @lazysh/common@1.79.7
  - @lazysh/companion-release@1.79.7
  - @lazysh/notification-client@1.79.7

## 1.79.6

### Patch Changes

- @lazysh/account-usage@1.79.6
  - @lazysh/common@1.79.6
  - @lazysh/companion-release@1.79.6
  - @lazysh/notification-client@1.79.6

## 1.79.5

### Patch Changes

- @lazysh/account-usage@1.79.5
  - @lazysh/common@1.79.5
  - @lazysh/companion-release@1.79.5
  - @lazysh/notification-client@1.79.5

## 1.79.4

### Patch Changes

- @lazysh/account-usage@1.79.4
  - @lazysh/common@1.79.4
  - @lazysh/companion-release@1.79.4
  - @lazysh/notification-client@1.79.4

## 1.79.3

### Patch Changes

- @lazysh/account-usage@1.79.3
  - @lazysh/common@1.79.3
  - @lazysh/companion-release@1.79.3
  - @lazysh/notification-client@1.79.3

## 1.79.2

### Patch Changes

- @lazysh/account-usage@1.79.2
  - @lazysh/common@1.79.2
  - @lazysh/companion-release@1.79.2
  - @lazysh/notification-client@1.79.2

## 1.79.1

### Patch Changes

- @lazysh/account-usage@1.79.1
  - @lazysh/common@1.79.1
  - @lazysh/companion-release@1.79.1
  - @lazysh/notification-client@1.79.1

## 1.79.0

### Minor Changes

- 20cc3da: Record which tmux or rmux server a hook's pane belongs to. A pane id such as `%7` is unique only inside one server, so a report from `tmux -L work` and one from the default server could carry the same id; the companion now adds `paneServer` (`tmux:work`, `rmux:default`) read from the `TMUX` or `RMUX` socket path, the Agents panel's report details show it, and a socket given with `-S` records none. The field is optional in the snapshot, so an older companion or client works unchanged.

### Patch Changes

- 6bf377a: Stop the sixteen-writer storage burst cases from failing the Windows release build on a runner whose disk flushes are momentarily slow (#2114, same family as #36): each burst now waits for the temporary volume to commit fast enough for sixteen serialized durable writes, or fails explicitly after two minutes. Companion storage, `synchronous=FULL` durability and the three-second wait budget are unchanged, so nothing changes for users.
- @lazysh/account-usage@1.79.0
  - @lazysh/common@1.79.0
  - @lazysh/companion-release@1.79.0
  - @lazysh/notification-client@1.79.0

## 1.78.2

### Patch Changes

- @lazysh/account-usage@1.78.2
  - @lazysh/common@1.78.2
  - @lazysh/companion-release@1.78.2
  - @lazysh/notification-client@1.78.2

## 1.78.1

### Patch Changes

- @lazysh/account-usage@1.78.1
  - @lazysh/common@1.78.1
  - @lazysh/companion-release@1.78.1
  - @lazysh/notification-client@1.78.1

## 1.78.0

### Patch Changes

- @lazysh/account-usage@1.78.0
  - @lazysh/common@1.78.0
  - @lazysh/companion-release@1.78.0
  - @lazysh/notification-client@1.78.0

## 1.77.2

### Patch Changes

- @lazysh/account-usage@1.77.2
  - @lazysh/common@1.77.2
  - @lazysh/companion-release@1.77.2
  - @lazysh/notification-client@1.77.2

## 1.77.1

### Patch Changes

- @lazysh/account-usage@1.77.1
  - @lazysh/common@1.77.1
  - @lazysh/companion-release@1.77.1
  - @lazysh/notification-client@1.77.1

## 1.77.0

### Patch Changes

- @lazysh/account-usage@1.77.0
  - @lazysh/common@1.77.0
  - @lazysh/companion-release@1.77.0
  - @lazysh/notification-client@1.77.0

## 1.76.0

### Patch Changes

- @lazysh/account-usage@1.76.0
  - @lazysh/common@1.76.0
  - @lazysh/companion-release@1.76.0
  - @lazysh/notification-client@1.76.0

## 1.75.1

### Patch Changes

- @lazysh/account-usage@1.75.1
  - @lazysh/common@1.75.1
  - @lazysh/companion-release@1.75.1
  - @lazysh/notification-client@1.75.1

## 1.75.0

### Patch Changes

- @lazysh/account-usage@1.75.0
  - @lazysh/common@1.75.0
  - @lazysh/companion-release@1.75.0
  - @lazysh/notification-client@1.75.0

## 1.74.0

### Patch Changes

- @lazysh/account-usage@1.74.0
  - @lazysh/common@1.74.0
  - @lazysh/companion-release@1.74.0
  - @lazysh/notification-client@1.74.0

## 1.73.1

### Patch Changes

- @lazysh/account-usage@1.73.1
  - @lazysh/common@1.73.1
  - @lazysh/companion-release@1.73.1
  - @lazysh/notification-client@1.73.1

## 1.73.0

### Patch Changes

- @lazysh/account-usage@1.73.0
  - @lazysh/common@1.73.0
  - @lazysh/companion-release@1.73.0
  - @lazysh/notification-client@1.73.0

## 1.72.0

### Minor Changes

- 2320cc2: Bind a remote approval to the exact Zellij or Herdr pane its hook runs in: the request carries `zellij:<session>:<pane>` or `herdr:<session>:<pane id>` in its hash and decision, and any other pane, session or multiplexer is refused.

### Patch Changes

- @lazysh/account-usage@1.72.0
  - @lazysh/common@1.72.0
  - @lazysh/companion-release@1.72.0
  - @lazysh/notification-client@1.72.0

## 1.71.0

### Minor Changes

- cdb8721: Show an OpenCode compaction as an event line in the Agent view.

### Patch Changes

- @lazysh/account-usage@1.71.0
  - @lazysh/common@1.71.0
  - @lazysh/companion-release@1.71.0
  - @lazysh/notification-client@1.71.0

## 1.70.0

### Minor Changes

- d64fc31: Stream an OpenCode session into the Agent view instead of polling it. `lazysh-agent transcript-watch` now takes `--agent opencode --path DATABASE --database-session ID` and watches the database together with its write-ahead log, where OpenCode's newest rows sit until a checkpoint, so a reply that grows or a tool result that lands reaches the view within a second. The view opens the same live channel for an OpenCode pane as for Claude Code and Codex, and falls back to polling when the host companion is older.

### Patch Changes

- @lazysh/account-usage@1.70.0
  - @lazysh/common@1.70.0
  - @lazysh/companion-release@1.70.0
  - @lazysh/notification-client@1.70.0

## 1.69.0

### Patch Changes

- @lazysh/account-usage@1.69.0
  - @lazysh/common@1.69.0
  - @lazysh/companion-release@1.69.0
  - @lazysh/notification-client@1.69.0

## 1.68.3

### Patch Changes

- @lazysh/account-usage@1.68.3
  - @lazysh/common@1.68.3
  - @lazysh/companion-release@1.68.3
  - @lazysh/notification-client@1.68.3

## 1.68.2

### Patch Changes

- @lazysh/account-usage@1.68.2
  - @lazysh/common@1.68.2
  - @lazysh/companion-release@1.68.2
  - @lazysh/notification-client@1.68.2

## 1.68.1

### Patch Changes

- @lazysh/account-usage@1.68.1
  - @lazysh/common@1.68.1
  - @lazysh/companion-release@1.68.1
  - @lazysh/notification-client@1.68.1

## 1.68.0

### Minor Changes

- 8881a6b: Open and page through larger Codex conversations using a bounded full-history index.

### Patch Changes

- 8881a6b: Open a conversation whose workflow has no summary file instead of refusing the page.
- @lazysh/account-usage@1.68.0
  - @lazysh/common@1.68.0
  - @lazysh/companion-release@1.68.0
  - @lazysh/notification-client@1.68.0

## 1.67.1

### Patch Changes

- @lazysh/account-usage@1.67.1
  - @lazysh/common@1.67.1
  - @lazysh/companion-release@1.67.1
  - @lazysh/notification-client@1.67.1

## 1.67.0

### Minor Changes

- be619f7: Report the identity of a terminal lazysh starts: a hook that runs with `LAZYSH_TERMINAL` set to 32 lowercase hexadecimal characters records `lazysh:<id>` as its pane identity when neither `TMUX_PANE` nor Zellij's variables are set, so a later release can tie the Agent view of a terminal with no multiplexer to the agent that terminal started. A value of another shape is ignored and the hook still succeeds. Nothing exports the variable yet, so reports do not change.
- 0b93d52: Answer Copilot CLI's permission prompts remotely through Copilot's own `permissionRequest` hook decision. `lazysh-agent approval-request` and `approval-config` take `--agent copilot`; the request is the same immutable, hash-bound record as Claude Code's and Codex's, listed with `"agent":"copilot"`, and an allow or a deny with a message goes back at the top level of the hook's stdout, never as keys. Copilot runs this hook before its own rules, so every shell command and file edit that needs a permission check waits for you (including ones Copilot would run without asking), and an allow skips Copilot's deny rules. A request nobody answers gives no decision, so Copilot shows its own prompt in the terminal.

### Patch Changes

- ca8d976: Read long Grok Build sessions in the conversation view: the chunks of a streamed message are joined as they are read and count as one record, so a session of 50,000 chunk records opens instead of being refused at 10,000.
- 9bd5593: Record that Kimi Code 2.4.1 has no hook that can carry an Allow (hooks that print an allow on `PermissionRequest` and `PreToolUse` leave the prompt waiting; `PreToolUse` can only block), so a Kimi prompt stays in the terminal, with two new scenarios in the repeatable qualification run. No behavior change.
- fb610c5: Read long Gemini CLI sessions quickly and prove that a Gemini conversation pages with `--before`, `--after` and `--from-start` from its first message to its last.
- @lazysh/account-usage@1.67.0
  - @lazysh/common@1.67.0
  - @lazysh/companion-release@1.67.0
  - @lazysh/notification-client@1.67.0

## 1.66.1

### Patch Changes

- dd9725a: Build the Windows companion again: the host browser relay's stand-in for Windows (which has no pipe transport) returned a tuple while its caller expected the relay's pipe struct, so `lazysh-agent` did not compile for Windows and no release could be verified. One function signature now serves every platform, so the two cannot drift. Windows hosts still report the host browser as unsupported. The Android idle-frame tests no longer parse a frame that is still being written.
- @lazysh/account-usage@1.66.1
  - @lazysh/common@1.66.1
  - @lazysh/companion-release@1.66.1
  - @lazysh/notification-client@1.66.1

## 1.66.0

### Minor Changes

- 30d1569: Report a Kimi Code 2.4 root-agent approval request through `lazysh-agent ingest --agent kimi-code` and an opt-in `kimi-config --dialect kimi-code-2.4` fragment; the default Kimi printer is unchanged.

### Patch Changes

- 2814b5c: Read the `adb` feature list whether it is comma-separated or one feature per line, and start an Android screenshot at its PNG signature when the guest printed a warning line before it, and convert the decoded video to full range before the JPEG encoder, so `lazysh-agent devices` works on a device that `adb` 1.0.41 and the Waydroid guest describe that way and whose encoder tags limited-range video. A list without `shell_v2` and bytes with no PNG signature in the first KiB are still refused.
- 3ade46f: Teach the host browser relay (`lazysh-agent host-browser serve`) the Control switch and the input messages: `control {on}` turns Control on or off for the session (off at every start), and while it is on `pointer`, `wheel`, `pinch`, `key` and `text` become the browser's mouse, wheel, page-scale, key and insert-text calls, in the order sent, through the allow-list. While Control is off each input message is refused and counted, never forwarded. A value outside its bounds, a clipboard shortcut, an unknown field and a flood of more than 240 messages a second are refused with a counted reason. The command is still hidden and nothing in the app sends these messages yet.
- @lazysh/account-usage@1.66.0
  - @lazysh/common@1.66.0
  - @lazysh/companion-release@1.66.0
  - @lazysh/notification-client@1.66.0

## 1.65.0

### Minor Changes

- 734a13f: Add the host browser relay, `lazysh-agent host-browser serve`: on one SSH exec channel it starts a private, headless Chrome or Chromium with `--remote-debugging-pipe` (no port on the host), streams the page as length-prefixed JPEG frames with the page's title and address, paces them by the device's acknowledgements and pauses at the browser when the view is hidden. Every protocol command passes the allow-list, a client message outside the closed set is refused and counted, and the browser, its helpers and its profile end with the channel. It fails before it starts anything while the host browser switch (off by default) is off. The command is hidden and nothing in the app uses it yet: the viewer ships in a later slice of the same feature.

### Patch Changes

- 4a6290d: Show an idle Android screen in the video preview. The video stream sends a screenshot first, which counts as the first frame, and another whenever no video frame has come for a second (at most one a second), so an idle device no longer stops at the ten-second startup limit and the last frame of a change is replaced. Needs the updated host companion. No defaults change.
- @lazysh/account-usage@1.65.0
  - @lazysh/common@1.65.0
  - @lazysh/companion-release@1.65.0
  - @lazysh/notification-client@1.65.0

## 1.64.2

### Patch Changes

- 1cfbae9: Give the Windows companion an 8 MiB main-thread stack so `lazysh-agent update`, `update --dry-run` and `update --rollback` no longer crash with a stack overflow (exit 0xC00000FD) while they download, verify and replace the running companion.
- @lazysh/account-usage@1.64.2
  - @lazysh/common@1.64.2
  - @lazysh/companion-release@1.64.2
  - @lazysh/notification-client@1.64.2

## 1.64.1

### Patch Changes

- @lazysh/account-usage@1.64.1
  - @lazysh/common@1.64.1
  - @lazysh/companion-release@1.64.1
  - @lazysh/notification-client@1.64.1

## 1.64.0

### Minor Changes

- 4d0df4d: Add the host browser switch, off by default, in its own `host-browser.json` (`lazysh-agent settings host-browser show|update`), so that `settings.json` keeps the five fields a released client reads. The hidden browser launcher fails before it starts a process while the switch is off, keeps its profile in a private directory with a pid marker, removes it when it stops or at the next start after a crash, and offers `--keep-profile` and `host-browser --clear-data`.
- 6afbdeb: Focus a Herdr pane from the host companion on a Windows host: `lazysh-agent herdr-focus-pane` sends its single `pane.focus` request over the named pipe Herdr listens on instead of reporting the platform as unsupported, after validating the reported path.

### Patch Changes

- 4e3f098: Record the design for opt-in background usage collection and a host switch for account quota reads (ADR 0005, #1588). Documentation only: no behavior change.
- @lazysh/account-usage@1.64.0
  - @lazysh/common@1.64.0
  - @lazysh/companion-release@1.64.0
  - @lazysh/notification-client@1.64.0

## 1.63.0

### Minor Changes

- a12aac2: Read Gemini CLI conversations in the Agent view.
- ea81e09: Show a Grok Build plan as the shared plan card in its conversation view: with the updated host companion, a Grok ACP `plan` update is one plan card with its steps and their state instead of a block of labeled text.
- 9095894: Make `lazysh-agent update`, `update --dry-run` and `update --rollback` work on Windows: the running `lazysh-agent.exe` is renamed aside and the verified file placed under its name, with the previous copy kept for rollback.
- 936a012: Add `lazysh-agent update`, `update --dry-run` and `update --rollback` for Linux and macOS hosts: the host downloads the release itself, verifies its size and SHA-256 against the release metadata, self-tests the new binary, replaces the managed companion atomically and keeps the previous one for rollback.
- 6aa52f7: Add `lazysh-agent listeners [--port N]... [--json] [--watch]`, which lists the TCP listeners on loopback or a wildcard address with their owner process id, name, user and start time (Linux `/proc`, macOS and other Unix `lsof`, Windows `Get-NetTCPConnection`) and prints `listen` and `close` events with `--watch`. The app uses it to confirm that the `http://localhost:PORT` a sign-in command printed is served by the host's own process. It reads no arguments or environment and tunnels nothing.
- 9023f4d: Answer Codex's permission prompts remotely through Codex's own `PermissionRequest` hook decision. `lazysh-agent approval-request` and `approval-config` take `--agent codex`; the request is the same immutable, hash-bound record as Claude Code's, listed with `"agent":"codex"`, and an allow or a deny with a message goes back on the hook's stdout, never as keys. A request nobody answers gives no decision, so Codex shows its own prompt in the terminal.
- 5864e88: Add the opt-in host browser shim: `lazysh-agent browser-shim install|status|uninstall` and the `browser-open` and `browser-watch --protocol 1` commands, so a link a host program opens (`xdg-open`, `open`, `$BROWSER`, Python `webbrowser`) can be handed to the lazysh app over a companion channel and otherwise goes to the real opener unchanged. Off until installed; with the shim installed, tools that fall back to a device code when the host has no browser launcher start their browser flow instead.

### Patch Changes

- 3087124: Add the closed list of browser protocol methods and page addresses that the host browser relay may send (`host_browser::allow`): cookies and storage, script and DOM access, downloads and file choosers, permissions and the clipboard, and every address but `http`, `https` and `about:blank` are refused, as is any method that is not named. The hidden developer launcher applies the same address rule to its first page. Nothing changes for users: the relay that uses the list ships with the Chrome viewer.
- 7f4fe74: List in the agent-hook guide what each provider CLI was observed to do natively, including interactive Claude Code 2.1.322 and Codex 0.167.0 tool and permission runs, what no run has established and what needs an account. Documentation only: no behavior change.
- 194935f: Record Kimi Code 2.4.1 native hook loading, real turn, approval, interrupt, failure and sub-agent payloads from a repeatable network-less run against a synthetic endpoint, and document which events can and cannot identify the root agent. No behavior change.
- Updated dependencies [272304e]
  - @lazysh/common@1.63.0
  - @lazysh/companion-release@1.63.0
  - @lazysh/notification-client@1.63.0
  - @lazysh/account-usage@1.63.0

## 1.62.0

### Minor Changes

- a3ea715: Add `lazysh-agent update --check` and `--status`: the host companion asks GitHub's release metadata over HTTPS, verified against the release's own digests, whether a newer companion exists, with a JSON result and documented exit codes.

### Patch Changes

- @lazysh/account-usage@1.62.0
  - @lazysh/common@1.62.0
  - @lazysh/companion-release@1.62.0
  - @lazysh/notification-client@1.62.0

## 1.61.0

### Patch Changes

- @lazysh/account-usage@1.61.0
  - @lazysh/common@1.61.0
  - @lazysh/notification-client@1.61.0

## 1.60.0

### Patch Changes

- @lazysh/account-usage@1.60.0
  - @lazysh/common@1.60.0
  - @lazysh/notification-client@1.60.0

## 1.59.0

### Minor Changes

- 6d4fb75: Add a read-only **Session info** sheet to the Agent view options for Claude Code: the MCP servers and whether they connected, the skills, agent types and instruction files the session loaded, from a new `session.info` object of the conversation page.

### Patch Changes

- @lazysh/account-usage@1.59.0
  - @lazysh/common@1.59.0
  - @lazysh/notification-client@1.59.0

## 1.58.0

### Patch Changes

- @lazysh/account-usage@1.58.0
  - @lazysh/common@1.58.0
  - @lazysh/notification-client@1.58.0

## 1.57.0

### Minor Changes

- 5dfb34f: List OpenCode sub-agents in the Agent view's background-work panel, and read the OpenCode 2.2 conversation database that keeps parts inline.
- 5dfb34f: Report Codex sub-agents as background work so the Agent view lists them.

### Patch Changes

- @lazysh/account-usage@1.57.0
  - @lazysh/common@1.57.0
  - @lazysh/notification-client@1.57.0

## 1.56.1

### Patch Changes

- @lazysh/account-usage@1.56.1
  - @lazysh/common@1.56.1
  - @lazysh/notification-client@1.56.1

## 1.56.0

### Minor Changes

- 00c3e7d: Show Claude Code goal, plan-mode, recap and hook-failure records and Codex goal and compaction records as compact event lines in the Agent view.
- 87bb9c3: Offer the permission updates Claude Code suggests (allow and remember a rule, switch mode, add folders) in the approval card and the Agent view, each behind a confirmation that shows the exact rule and where it is kept, and let a denial carry a message the agent reads.

### Patch Changes

- @lazysh/account-usage@1.56.0
  - @lazysh/common@1.56.0
  - @lazysh/notification-client@1.56.0

## 1.55.0

### Patch Changes

- @lazysh/account-usage@1.55.0
  - @lazysh/common@1.55.0
  - @lazysh/notification-client@1.55.0

## 1.54.1

### Patch Changes

- @lazysh/account-usage@1.54.1
  - @lazysh/common@1.54.1
  - @lazysh/notification-client@1.54.1

## 1.54.0

### Minor Changes

- e74bd92: List the earlier Claude Code and Codex sessions of a folder in the Agent view and open one read-only, with a **Resume in the terminal** action that stages the agent's own resume command for review, through a new `lazysh-agent history` companion command and `agent_history` app command.
- 95224be: Open a Claude Code sub-agent's own conversation from the Agent view, read from its files under the session directory.
- 95224be: Show Claude Code dynamic workflows in the Agent view as a live progress tree: the companion reads each run's summary and journal files, the view draws its phases with each agent's state, tokens and tool calls, and opens any agent's own conversation.

### Patch Changes

- @lazysh/account-usage@1.54.0
  - @lazysh/common@1.54.0
  - @lazysh/notification-client@1.54.0

## 1.53.0

### Patch Changes

- @lazysh/account-usage@1.53.0
  - @lazysh/common@1.53.0
  - @lazysh/notification-client@1.53.0

## 1.52.0

### Minor Changes

- fc4e7e8: Report the files a Codex session changed as `apply_patch` calls with their outcome in the conversation view.

### Patch Changes

- @lazysh/account-usage@1.52.0
  - @lazysh/common@1.52.0
  - @lazysh/notification-client@1.52.0

## 1.51.0

### Minor Changes

- 587b2c7: Send from the Agent view to an agent that runs in a Zellij pane. The updated companion reports the Zellij session and pane of an agent's hooks, the Agent view of a terminal attached to that session follows (or lists) the agents that name one of its panes, and Send and Stop write to that exact pane through Zellij's own commands, only while it still runs the agent. Needs Zellij 0.45.1 or newer.

### Patch Changes

- @lazysh/account-usage@1.51.0
  - @lazysh/common@1.51.0
  - @lazysh/notification-client@1.51.0

## 1.50.0

### Minor Changes

- 9d7fb30: Show a failed Claude Code API call (usage limit, unreachable API, refused request) as an error card that says what to do next, from the recorded `isApiErrorMessage` assistant record.

### Patch Changes

- @lazysh/account-usage@1.50.0
  - @lazysh/common@1.50.0
  - @lazysh/notification-client@1.50.0

## 1.49.0

### Minor Changes

- 4f882e7: Show the agent's model, permission mode, context left, git branch and worktree in the Agent view header, from a new additive `session` object of the Claude Code and Codex conversation pages and watch frames.

### Patch Changes

- @lazysh/account-usage@1.49.0
  - @lazysh/common@1.49.0
  - @lazysh/notification-client@1.49.0

## 1.48.0

### Minor Changes

- 16c4800: Read the Agent view's background work (sub-agents, background commands, monitors, workflows) from the host companion so the panel covers the whole conversation, shows a shell or monitor's output and flags launches with no recorded end as not confirmed.

### Patch Changes

- @lazysh/account-usage@1.48.0
  - @lazysh/common@1.48.0
  - @lazysh/notification-client@1.48.0

## 1.47.0

### Patch Changes

- @lazysh/account-usage@1.47.0
  - @lazysh/common@1.47.0
  - @lazysh/notification-client@1.47.0

## 1.46.0

### Minor Changes

- 6ebb3d8: Show the PNG and JPEG images a user attached as a bounded preview control in the Agent view bubble, for Claude Code and (new in the companion) Codex conversations.

### Patch Changes

- @lazysh/account-usage@1.46.0
  - @lazysh/common@1.46.0
  - @lazysh/notification-client@1.46.0

## 1.45.0

### Patch Changes

- @lazysh/account-usage@1.45.0
  - @lazysh/common@1.45.0
  - @lazysh/notification-client@1.45.0

## 1.44.0

### Patch Changes

- @lazysh/account-usage@1.44.0
  - @lazysh/common@1.44.0
  - @lazysh/notification-client@1.44.0

## 1.43.0

### Patch Changes

- @lazysh/account-usage@1.43.0
  - @lazysh/common@1.43.0
  - @lazysh/notification-client@1.43.0

## 1.42.0

### Minor Changes

- d356489: Let `lazysh-agent transcript --view conversation` and `lazysh-agent herdr-conversation` read a session from its first message: `--before ID`, `--after ID` and `--from-start` cut the recorded branch at a message, pages report `hasNewer`, Claude Code conversations now continue across compactions, and sessions of more than 10,000 records are readable for Claude Code, Codex and OpenCode. Changed: a Claude Code conversation page now includes the messages before a compaction, above its summary.

### Patch Changes

- @lazysh/account-usage@1.42.0
  - @lazysh/common@1.42.0
  - @lazysh/notification-client@1.42.0

## 1.41.0

### Patch Changes

- @lazysh/account-usage@1.41.0
  - @lazysh/common@1.41.0
  - @lazysh/notification-client@1.41.0

## 1.40.0

### Minor Changes

- 65eaa38: Show the prompts typed while Claude Code works as read-only Queued cards in the Agent view, from a new bounded `queued` list in the companion's Claude conversation page and transcript-watch frames.

### Patch Changes

- @lazysh/account-usage@1.40.0
  - @lazysh/common@1.40.0
  - @lazysh/notification-client@1.40.0

## 1.39.0

### Patch Changes

- @lazysh/account-usage@1.39.0
  - @lazysh/common@1.39.0
  - @lazysh/notification-client@1.39.0

## 1.38.0

### Patch Changes

- @lazysh/account-usage@1.38.0
  - @lazysh/common@1.38.0
  - @lazysh/notification-client@1.38.0

## 1.37.0

### Minor Changes

- 20f02cc: Name what an agent waits for (approval, question, plan decision or unknown) and since when: the companion records it from hook payloads, and the Agent view shows it in its header and session list, lists waiting sessions first and opens from a needs-you notification.

### Patch Changes

- @lazysh/account-usage@1.37.0
  - @lazysh/common@1.37.0
  - @lazysh/notification-client@1.37.0

## 1.36.0

### Patch Changes

- 848a370: Add a developer-only prototype of the host browser: a hidden companion command that starts a throwaway Chrome-family browser on the host and a viewer page that only the Vite development server serves, with a real-browser CI test and a protocol-client unit test. It is off by default, absent from release builds and changes no default.
- @lazysh/account-usage@1.36.0
  - @lazysh/common@1.36.0
  - @lazysh/notification-client@1.36.0

## 1.35.0

### Patch Changes

- @lazysh/account-usage@1.35.0
  - @lazysh/common@1.35.0
  - @lazysh/notification-client@1.35.0

## 1.34.0

### Minor Changes

- 95968a2: Add the `lazysh-agent transcript-watch` companion command: one long-lived stream of upserts for a Claude Code or Codex conversation, checked every 250 ms on the host, for the Agent view's live updates.

### Patch Changes

- @lazysh/account-usage@1.34.0
  - @lazysh/common@1.34.0
  - @lazysh/notification-client@1.34.0

## 1.33.4

### Patch Changes

- @lazysh/account-usage@1.33.4
  - @lazysh/common@1.33.4
  - @lazysh/notification-client@1.33.4

## 1.33.3

### Patch Changes

- @lazysh/account-usage@1.33.3
  - @lazysh/common@1.33.3
  - @lazysh/notification-client@1.33.3

## 1.33.2

### Patch Changes

- @lazysh/account-usage@1.33.2
  - @lazysh/common@1.33.2
  - @lazysh/notification-client@1.33.2

## 1.33.1

### Patch Changes

- @lazysh/account-usage@1.33.1
  - @lazysh/common@1.33.1
  - @lazysh/notification-client@1.33.1

## 1.33.0

### Patch Changes

- @lazysh/account-usage@1.33.0
  - @lazysh/common@1.33.0
  - @lazysh/notification-client@1.33.0

## 1.32.0

### Patch Changes

- @lazysh/account-usage@1.32.0
  - @lazysh/common@1.32.0
  - @lazysh/notification-client@1.32.0

## 1.31.2

### Patch Changes

- @lazysh/account-usage@1.31.2
  - @lazysh/common@1.31.2
  - @lazysh/notification-client@1.31.2

## 1.31.1

### Patch Changes

- @lazysh/account-usage@1.31.1
  - @lazysh/common@1.31.1
  - @lazysh/notification-client@1.31.1

## 1.31.0

### Patch Changes

- @lazysh/account-usage@1.31.0
  - @lazysh/common@1.31.0
  - @lazysh/notification-client@1.31.0

## 1.30.5

### Patch Changes

- @lazysh/account-usage@1.30.5
  - @lazysh/common@1.30.5
  - @lazysh/notification-client@1.30.5

## 1.30.4

### Patch Changes

- @lazysh/account-usage@1.30.4
  - @lazysh/common@1.30.4
  - @lazysh/notification-client@1.30.4

## 1.30.3

### Patch Changes

- @lazysh/account-usage@1.30.3
  - @lazysh/common@1.30.3
  - @lazysh/notification-client@1.30.3

## 1.30.2

### Patch Changes

- @lazysh/account-usage@1.30.2
  - @lazysh/common@1.30.2
  - @lazysh/notification-client@1.30.2

## 1.30.1

### Patch Changes

- @lazysh/account-usage@1.30.1
  - @lazysh/common@1.30.1
  - @lazysh/notification-client@1.30.1

## 1.30.0

### Patch Changes

- @lazysh/account-usage@1.30.0
  - @lazysh/common@1.30.0
  - @lazysh/notification-client@1.30.0

## 1.29.3

### Patch Changes

- @lazysh/account-usage@1.29.3
  - @lazysh/common@1.29.3
  - @lazysh/notification-client@1.29.3

## 1.29.2

### Patch Changes

- @lazysh/account-usage@1.29.2
  - @lazysh/common@1.29.2
  - @lazysh/notification-client@1.29.2

## 1.29.1

### Patch Changes

- @lazysh/account-usage@1.29.1
  - @lazysh/common@1.29.1
  - @lazysh/notification-client@1.29.1

## 1.29.0

### Patch Changes

- @lazysh/account-usage@1.29.0
  - @lazysh/common@1.29.0
  - @lazysh/notification-client@1.29.0

## 1.28.2

### Patch Changes

- @lazysh/account-usage@1.28.2
  - @lazysh/common@1.28.2
  - @lazysh/notification-client@1.28.2

## 1.28.1

### Patch Changes

- @lazysh/account-usage@1.28.1
  - @lazysh/common@1.28.1
  - @lazysh/notification-client@1.28.1

## 1.28.0

### Minor Changes

- 94b17c9: Switch a session between its terminal and a live Agent view, with Both side by side on wide desktop layouts; Codex hooks can report their conversation for automatic binding.

### Patch Changes

- @lazysh/account-usage@1.28.0
  - @lazysh/common@1.28.0
  - @lazysh/notification-client@1.28.0

## 1.27.1

### Patch Changes

- ac467c1: Support Herdr 0.9.3 through 0.9.5, and explain a Herdr workspace, tab or pane that was closed on the host instead of showing Herdr's raw error.
- @lazysh/account-usage@1.27.1
  - @lazysh/common@1.27.1
  - @lazysh/notification-client@1.27.1

## 1.27.0

### Patch Changes

- @lazysh/account-usage@1.27.0
  - @lazysh/common@1.27.0
  - @lazysh/notification-client@1.27.0

## 1.26.1

### Patch Changes

- @lazysh/account-usage@1.26.1
  - @lazysh/common@1.26.1
  - @lazysh/notification-client@1.26.1

## 1.26.0

### Patch Changes

- @lazysh/account-usage@1.26.0
  - @lazysh/common@1.26.0
  - @lazysh/notification-client@1.26.0

## 1.25.1

### Patch Changes

- @lazysh/account-usage@1.25.1
  - @lazysh/common@1.25.1
  - @lazysh/notification-client@1.25.1

## 1.25.0

### Patch Changes

- Updated dependencies [a89a721]
  - @lazysh/notification-client@1.25.0
  - @lazysh/account-usage@1.25.0
  - @lazysh/common@1.25.0

## 1.24.0

### Patch Changes

- @lazysh/account-usage@1.24.0
  - @lazysh/common@1.24.0
  - @lazysh/notification-client@1.24.0

## 1.23.0

### Patch Changes

- @lazysh/account-usage@1.23.0
  - @lazysh/common@1.23.0
  - @lazysh/notification-client@1.23.0

## 1.22.0

### Patch Changes

- @lazysh/account-usage@1.22.0
  - @lazysh/common@1.22.0
  - @lazysh/notification-client@1.22.0

## 1.21.0

### Patch Changes

- @lazysh/account-usage@1.21.0
  - @lazysh/common@1.21.0
  - @lazysh/notification-client@1.21.0

## 1.20.0

### Patch Changes

- 4299001: Fix intermittent Windows release failures in the companion storage contention cases (SQLite code 5 at `ingest_begin`). Each sixteen-writer burst now runs alone instead of beside other companion runs in the same test process, and a Linux check replays the CLI suite beside a simulated slow shared volume. Companion storage, FULL durability and the 3-second wait budget are unchanged.
- @lazysh/account-usage@1.20.0
  - @lazysh/common@1.20.0
  - @lazysh/notification-client@1.20.0

## 1.19.0

### Patch Changes

- @lazysh/account-usage@1.19.0
  - @lazysh/common@1.19.0
  - @lazysh/notification-client@1.19.0

## 1.18.2

### Patch Changes

- @lazysh/account-usage@1.18.2
  - @lazysh/common@1.18.2
  - @lazysh/notification-client@1.18.2

## 1.18.1

### Patch Changes

- @lazysh/account-usage@1.18.1
  - @lazysh/common@1.18.1
  - @lazysh/notification-client@1.18.1

## 1.18.0

### Patch Changes

- @lazysh/account-usage@1.18.0
  - @lazysh/common@1.18.0
  - @lazysh/notification-client@1.18.0

## 1.17.1

### Patch Changes

- @lazysh/account-usage@1.17.1
  - @lazysh/common@1.17.1
  - @lazysh/notification-client@1.17.1

## 1.17.0

### Patch Changes

- @lazysh/account-usage@1.17.0
  - @lazysh/common@1.17.0
  - @lazysh/notification-client@1.17.0

## 1.16.0

### Patch Changes

- @lazysh/account-usage@1.16.0
  - @lazysh/common@1.16.0
  - @lazysh/notification-client@1.16.0

## 1.15.0

### Patch Changes

- @lazysh/account-usage@1.15.0
  - @lazysh/common@1.15.0
  - @lazysh/notification-client@1.15.0

## 1.14.0

### Patch Changes

- 5cead04: Fix companion hook events failing on Windows with SQLite code 5 when many hooks open the store at once. Opening an initialized store now holds the bootstrap lock shared, so warm opens no longer queue behind each other or behind durable commits; only creating or upgrading the store takes it exclusively. WAL mode, FULL durability, sidecar checks and the 3-second wait budget are unchanged.
- @lazysh/account-usage@1.14.0
  - @lazysh/common@1.14.0
  - @lazysh/notification-client@1.14.0

## 1.13.0

### Patch Changes

- @lazysh/account-usage@1.13.0
  - @lazysh/common@1.13.0
  - @lazysh/notification-client@1.13.0

## 1.12.0

### Minor Changes

- 86e89e4: Show plan, question and turn-state cards in native Chat. The companion projects recorded Claude Code `TodoWrite`, `AskUserQuestion` and `ExitPlanMode` calls, Codex `update_plan`, `request_user_input` and plan-mode items, and OpenCode `todowrite` and `question` parts into display-only cards. Conversation views for Claude Code, Codex and OpenCode V1 report a working, waiting, idle or stopped turn derived from recorded lifecycle records; anything else stays unknown. Question cards list the options and send the user to the terminal to answer, because Chat cannot choose options in an agent prompt. Existing tool cards, cursors and prompt targets are unchanged.

### Patch Changes

- Updated dependencies [5406843]
- Updated dependencies [816f09b]
  - @lazysh/account-usage@1.12.0
  - @lazysh/common@1.12.0
  - @lazysh/notification-client@1.12.0

## 1.11.0

### Minor Changes

- aa1e2f3: Add explicitly selected OpenCode recorded conversations with current projection refresh and unchanged confirmed terminal input boundaries.

### Patch Changes

- @lazysh/account-usage@1.11.0
  - @lazysh/common@1.11.0
  - @lazysh/notification-client@1.11.0

## 1.10.4

### Patch Changes

- @lazysh/account-usage@1.10.4
  - @lazysh/common@1.10.4
  - @lazysh/notification-client@1.10.4

## 1.10.3

### Patch Changes

- @lazysh/account-usage@1.10.3
  - @lazysh/common@1.10.3
  - @lazysh/notification-client@1.10.3

## 1.10.2

### Patch Changes

- @lazysh/account-usage@1.10.2
  - @lazysh/common@1.10.2
  - @lazysh/notification-client@1.10.2

## 1.10.1

### Patch Changes

- @lazysh/account-usage@1.10.1
  - @lazysh/common@1.10.1
  - @lazysh/notification-client@1.10.1

## 1.10.0

### Minor Changes

- f1d7feb: Add a recorded Codex Conversation reader with mode-aware turn replay, bounded protected fork/revert prefixes, explicit refresh and opt-in Follow. Records remains the default; recorded history does not establish a live agent or authorize requests.

### Patch Changes

- @lazysh/account-usage@1.10.0
  - @lazysh/common@1.10.0
  - @lazysh/notification-client@1.10.0

## 1.9.11

### Patch Changes

- @lazysh/account-usage@1.9.11
  - @lazysh/common@1.9.11
  - @lazysh/notification-client@1.9.11

## 1.9.10

### Patch Changes

- @lazysh/account-usage@1.9.10
  - @lazysh/common@1.9.10
  - @lazysh/notification-client@1.9.10

## 1.9.9

### Patch Changes

- @lazysh/account-usage@1.9.9
  - @lazysh/common@1.9.9
  - @lazysh/notification-client@1.9.9

## 1.9.8

### Patch Changes

- @lazysh/account-usage@1.9.8
  - @lazysh/common@1.9.8
  - @lazysh/notification-client@1.9.8

## 1.9.7

### Patch Changes

- @lazysh/account-usage@1.9.7
  - @lazysh/common@1.9.7
  - @lazysh/notification-client@1.9.7

## 1.9.6

### Patch Changes

- @lazysh/account-usage@1.9.6
  - @lazysh/common@1.9.6
  - @lazysh/notification-client@1.9.6

## 1.9.5

### Patch Changes

- @lazysh/account-usage@1.9.5
  - @lazysh/common@1.9.5
  - @lazysh/notification-client@1.9.5

## 1.9.4

### Patch Changes

- 0eb395e: Retain closed failure-only stages from the owned WAL crash-recovery fixture while preserving the original panic, child cleanup and storage acceptance limits.
- @lazysh/account-usage@1.9.4
  - @lazysh/common@1.9.4
  - @lazysh/notification-client@1.9.4

## 1.9.3

### Patch Changes

- @lazysh/account-usage@1.9.3
  - @lazysh/common@1.9.3
  - @lazysh/notification-client@1.9.3

## 1.9.2

### Patch Changes

- @lazysh/account-usage@1.9.2
  - @lazysh/common@1.9.2
  - @lazysh/notification-client@1.9.2

## 1.9.1

### Patch Changes

- @lazysh/account-usage@1.9.1
  - @lazysh/common@1.9.1
  - @lazysh/notification-client@1.9.1

## 1.9.0

### Patch Changes

- @lazysh/account-usage@1.9.0
  - @lazysh/common@1.9.0
  - @lazysh/notification-client@1.9.0

## 1.8.4

### Patch Changes

- @lazysh/account-usage@1.8.4
  - @lazysh/common@1.8.4
  - @lazysh/notification-client@1.8.4

## 1.8.3

### Patch Changes

- @lazysh/account-usage@1.8.3
  - @lazysh/common@1.8.3
  - @lazysh/notification-client@1.8.3

## 1.8.2

### Patch Changes

- 9ce9d81: Correlate opt-in concurrent-hook fixture SQL failure phases with their exact owned child workers without changing storage behavior or acceptance gates.
- @lazysh/account-usage@1.8.2
  - @lazysh/common@1.8.2
  - @lazysh/notification-client@1.8.2

## 1.8.1

### Patch Changes

- @lazysh/account-usage@1.8.1
  - @lazysh/common@1.8.1
  - @lazysh/notification-client@1.8.1

## 1.8.0

### Patch Changes

- @lazysh/account-usage@1.8.0
  - @lazysh/common@1.8.0
  - @lazysh/notification-client@1.8.0

## 1.7.8

### Patch Changes

- @lazysh/account-usage@1.7.8
  - @lazysh/common@1.7.8
  - @lazysh/notification-client@1.7.8

## 1.7.7

### Patch Changes

- @lazysh/account-usage@1.7.7
  - @lazysh/common@1.7.7
  - @lazysh/notification-client@1.7.7

## 1.7.6

### Patch Changes

- @lazysh/account-usage@1.7.6
  - @lazysh/common@1.7.6
  - @lazysh/notification-client@1.7.6

## 1.7.5

### Patch Changes

- @lazysh/account-usage@1.7.5
  - @lazysh/common@1.7.5
  - @lazysh/notification-client@1.7.5

## 1.7.4

### Patch Changes

- @lazysh/account-usage@1.7.4
  - @lazysh/common@1.7.4
  - @lazysh/notification-client@1.7.4

## 1.7.3

### Patch Changes

- @lazysh/account-usage@1.7.3
  - @lazysh/common@1.7.3
  - @lazysh/notification-client@1.7.3

## 1.7.2

### Patch Changes

- @lazysh/account-usage@1.7.2
  - @lazysh/common@1.7.2
  - @lazysh/notification-client@1.7.2

## 1.7.1

### Patch Changes

- @lazysh/account-usage@1.7.1
  - @lazysh/common@1.7.1
  - @lazysh/notification-client@1.7.1

## 1.7.0

### Minor Changes

- bcc7feb: Add opt-in V3 managed Amp system-plugin setup with protected ownership, shadow-aware removal and bounded V2 metadata compatibility.

### Patch Changes

- @lazysh/account-usage@1.7.0
  - @lazysh/common@1.7.0
  - @lazysh/notification-client@1.7.0

## 1.6.0

### Minor Changes

- aad0990: Add opt-in version-2 hook discovery and inspected, profile-scoped Copilot hook setup while preserving version-1 compatibility, foreign settings and provider trust.

### Patch Changes

- 99d1b8e: Avoid reporting a completed Amp turn from an initially idle thread. The updated manual plugin reports idle only after observing that thread running, and does not treat an error followed by idle as recovery. Replace previously copied Amp plugin files to receive this fix; existing historical reports are unchanged.
- @lazysh/account-usage@1.6.0
  - @lazysh/common@1.6.0
  - @lazysh/notification-client@1.6.0

## 1.5.5

### Patch Changes

- @lazysh/account-usage@1.5.5
  - @lazysh/common@1.5.5
  - @lazysh/notification-client@1.5.5

## 1.5.4

### Patch Changes

- 9bb174c: Finish Copilot child reports with a separate validated session identity while preserving parent state and shared-session completion guards.
- @lazysh/account-usage@1.5.4
  - @lazysh/common@1.5.4
  - @lazysh/notification-client@1.5.4

## 1.5.3

### Patch Changes

- b98d878: Document Linux Copilot CLI 1.0.105 manual-hook qualification for completed root turns and unanswered elicitation attention, including remaining runtime limits.
- @lazysh/account-usage@1.5.3
  - @lazysh/common@1.5.3
  - @lazysh/notification-client@1.5.3

## 1.5.2

### Patch Changes

- dbd55aa: Discover current and legacy Kimi profile metadata while retaining manual-only setup and the legacy 1.52 hook printer contract.
- @lazysh/account-usage@1.5.2
  - @lazysh/common@1.5.2
  - @lazysh/notification-client@1.5.2

## 1.5.1

### Patch Changes

- c630f74: Correct the packaged reporting skill to describe installed-agent discovery and managed Cline setup while preserving explicit selection, inspected plans and plugin policy.
- @lazysh/account-usage@1.5.1
  - @lazysh/common@1.5.1
  - @lazysh/notification-client@1.5.1

## 1.5.0

### Minor Changes

- 8db8a98: Detect installed host agents and known profile locations before explicit hook setup. Let users select a target while preserving inspected installation plans, manual profile selection and provider trust decisions. Discovery never installs hooks or creates missing profiles.
- afc27ec: Add explicit managed Cline root lifecycle plugin setup and profile discovery. Preserve existing plugin restrictions and require inspected install/remove plans; configuration does not establish live reporting.

### Patch Changes

- @lazysh/account-usage@1.5.0
  - @lazysh/common@1.5.0
  - @lazysh/notification-client@1.5.0

## 1.4.2

### Patch Changes

- @lazysh/account-usage@1.4.2
  - @lazysh/common@1.4.2
  - @lazysh/notification-client@1.4.2

## 1.4.1

### Patch Changes

- @lazysh/account-usage@1.4.1
  - @lazysh/common@1.4.1
  - @lazysh/notification-client@1.4.1

## 1.4.0

### Minor Changes

- 3674b0e: Add native Gemini CLI, Droid, Kimi CLI and GitHub Copilot CLI lifecycle reporting with print-only agent-specific configuration fragments.

  Kimi ignores unscoped Stop/StopFailure events to preserve parent state; its hook contract cannot identify per-turn completion.
- 564f7f9: Add a print-only Cline root lifecycle plugin with exact native run identities, bounded companion writes and disposal cleanup. Child runs, permission waits and managed installation remain unsupported; profiles and approval policy are unchanged.
- 54796e0: Browse Herdr spaces and live agent panes from workspace navigation. Reuse or explicitly attach the exact server display, then use stock shared workspace/tab focus or the companion's exact shell/agent pane focus. Disclose shared focus and require fresh Chat confirmation after navigation.
- 0be60d8: Package original host-setup and lifecycle-reporting skills with explicit preview,
  profile status, owned installation/update and removal commands. Preserve agent
  configuration and reject foreign or edited skills; no automatic installation.
- 730cb2a: Add explicit inspected-plan lifecycle hook setup for Claude Code, Codex and OpenCode, with an SSH-connected Agents setup flow and companion CLI.

  Preserve foreign profile values and ordinary file mode/group metadata, refuse unhandled ACLs or ownership conflicts, and keep configured state distinct from trust and live reporting. Managed writes initially support qualified Linux filesystems; other platforms retain preview-only capability.
- 7218f34: Add inspected-profile managed Droid hooks for an already-existing standalone hooks.json, including the connected Agents selector.

  Preserve foreign groups and fallback policy; refuse absent configuration rather than shadowing settings/legacy declarations. No automatic trust changes, fresh-profile migration or native Droid lifecycle claim.
- 7477209: Extend explicit inspected-profile lifecycle hook setup to Gemini CLI and Cursor CLI, including the SSH-connected Agents setup selector.

  Preserve Gemini millisecond deadlines and disable flags, Cursor version-1/fail-open observer semantics, foreign policy and the existing retained filesystem transaction. Other managed providers, macOS writes and actual provider-trusted reporting remain separate gaps.
- 672b24b: Add native Codex lifecycle ingestion and a bounded OpenCode lifecycle plugin with print-only configuration assets.
- e542d41: Add native Cursor activity/completion reporting, an Amp thread-state observer
  plugin and truthful host-wide Aider notification health. Print reviewed assets
  and arguments without changing profiles or permission policy. Aider callbacks
  have no session attribution or lifecycle states and never create session rows.

### Patch Changes

- bc6c84d: Recover built-in account quotas from empty external reports and offer companion setup when a remote usage command is missing or outdated.
- 4f4d872: Initialize companion schema tables and indexes in one deferred transaction, retaining full durability and existing storage wait budgets while rolling back partial schema creation on failure.
- 1cddb34: Support native OpenCode 2.2 and 1.19.5 loading from one reviewed lifecycle plugin asset, with bounded ordered delivery and cleanup on unload. Hook installation and trust remain explicit.
- Updated dependencies [bc6c84d]
  - @lazysh/account-usage@1.4.0
  - @lazysh/common@1.4.0
  - @lazysh/notification-client@1.4.0

## 1.3.3

### Patch Changes

- @lazysh/account-usage@1.3.3
  - @lazysh/common@1.3.3
  - @lazysh/notification-client@1.3.3

## 1.3.2

### Patch Changes

- @lazysh/account-usage@1.3.2
  - @lazysh/common@1.3.2
  - @lazysh/notification-client@1.3.2

## 1.3.1

### Patch Changes

- @lazysh/account-usage@1.3.1
  - @lazysh/common@1.3.1
  - @lazysh/notification-client@1.3.1

## 1.3.0

### Minor Changes

- 9565f8a: Add compact AI account quotas and built-in host collectors when ai-usagebar is unavailable, keeping credentials on the session machine.

### Patch Changes

- Updated dependencies [9565f8a]
  - @lazysh/account-usage@1.3.0
  - @lazysh/common@1.3.0
  - @lazysh/notification-client@1.3.0

## 1.2.0

### Patch Changes

- @lazysh/common@1.2.0
  - @lazysh/notification-client@1.2.0

## 1.1.7

### Patch Changes

- @lazysh/common@1.1.7
  - @lazysh/notification-client@1.1.7

## 1.1.6

### Patch Changes

- @lazysh/common@1.1.6
  - @lazysh/notification-client@1.1.6

## 1.1.5

### Patch Changes

- @lazysh/common@1.1.5
  - @lazysh/notification-client@1.1.5

## 1.1.4

### Patch Changes

- @lazysh/common@1.1.4
  - @lazysh/notification-client@1.1.4

## 1.1.3

### Patch Changes

- @lazysh/common@1.1.3
  - @lazysh/notification-client@1.1.3

## 1.1.2

### Patch Changes

- @lazysh/common@1.1.2
  - @lazysh/notification-client@1.1.2

## 1.1.1

### Patch Changes

- @lazysh/common@1.1.1
  - @lazysh/notification-client@1.1.1

## 1.1.0

### Patch Changes

- @lazysh/common@1.1.0
  - @lazysh/notification-client@1.1.0

## 1.0.2

### Patch Changes

- @lazysh/common@1.0.2
  - @lazysh/notification-client@1.0.2

## 1.0.1

### Patch Changes

- @lazysh/common@1.0.1
  - @lazysh/notification-client@1.0.1

## 1.0.0

### Minor Changes

- 58b3c9f: Add explicit preview-bound Unix companion installation with verified source bytes, a fixed private user namespace and kernel-locked atomic replacement. Windows installation remains explicitly unsupported; existing runtime and data defaults are unchanged.
- e61e477: Publish verified companion executables for Linux x64/ARM64, macOS Intel/ARM64 and Windows x64 in future complete releases, with native staged-byte CLI/storage acceptance and existing source-bound receipts. Existing companion behavior and storage defaults are unchanged.

### Patch Changes

- @lazysh/common@1.0.0
  - @lazysh/notification-client@1.0.0

## 0.23.0

### Patch Changes

- @lazysh/common@0.23.0
  - @lazysh/notification-client@0.23.0

## 0.22.0

### Patch Changes

- @lazysh/common@0.22.0
  - @lazysh/notification-client@0.22.0

## 0.21.0

### Patch Changes

- @lazysh/common@0.21.0
  - @lazysh/notification-client@0.21.0

## 0.20.0

### Patch Changes

- @lazysh/common@0.20.0
  - @lazysh/notification-client@0.20.0

## 0.19.0

### Patch Changes

- @lazysh/common@0.19.0
  - @lazysh/notification-client@0.19.0

## 0.18.0

### Patch Changes

- @lazysh/common@0.18.0
  - @lazysh/notification-client@0.18.0

## 0.17.2

### Patch Changes

- @lazysh/common@0.17.2
  - @lazysh/notification-client@0.17.2

## 0.17.1

### Patch Changes

- @lazysh/common@0.17.1
  - @lazysh/notification-client@0.17.1

## 0.17.0

### Patch Changes

- @lazysh/common@0.17.0
  - @lazysh/notification-client@0.17.0

## 0.16.0

### Patch Changes

- @lazysh/common@0.16.0
  - @lazysh/notification-client@0.16.0

## 0.15.0

### Patch Changes

- @lazysh/common@0.15.0
  - @lazysh/notification-client@0.15.0

## 0.14.0

### Patch Changes

- @lazysh/common@0.14.0
  - @lazysh/notification-client@0.14.0

## 0.13.0

### Patch Changes

- @lazysh/common@0.13.0
  - @lazysh/notification-client@0.13.0

## 0.12.2

### Patch Changes

- @lazysh/common@0.12.2
  - @lazysh/notification-client@0.12.2

## 0.12.1

### Patch Changes

- @lazysh/common@0.12.1
  - @lazysh/notification-client@0.12.1

## 0.12.0

### Patch Changes

- @lazysh/common@0.12.0
  - @lazysh/notification-client@0.12.0

## 0.11.0

### Patch Changes

- @lazysh/common@0.11.0
  - @lazysh/notification-client@0.11.0

## 0.10.1

### Patch Changes

- 3ec508c: Preserve explicit Pi tool-result error booleans in recorded chat and reuse the recorded-error badge without inferring live state or changing other adapters.
- @lazysh/common@0.10.1
  - @lazysh/notification-client@0.10.1

## 0.10.0

### Patch Changes

- @lazysh/common@0.10.0
  - @lazysh/notification-client@0.10.0

## 0.9.1

### Patch Changes

- @lazysh/common@0.9.1
  - @lazysh/notification-client@0.9.1

## 0.9.0

### Patch Changes

- @lazysh/common@0.9.0
  - @lazysh/notification-client@0.9.0

## 0.8.0

### Patch Changes

- @lazysh/common@0.8.0
  - @lazysh/notification-client@0.8.0

## 0.7.1

### Patch Changes

- @lazysh/common@0.7.1
  - @lazysh/notification-client@0.7.1

## 0.7.0

### Patch Changes

- @lazysh/common@0.7.0
  - @lazysh/notification-client@0.7.0

## 0.6.0

### Patch Changes

- @lazysh/common@0.6.0
  - @lazysh/notification-client@0.6.0

## 0.5.0

### Patch Changes

- @lazysh/common@0.5.0
  - @lazysh/notification-client@0.5.0

## 0.4.0

### Patch Changes

- @lazysh/common@0.4.0
  - @lazysh/notification-client@0.4.0

## 0.3.0

### Minor Changes

- c997e5f: Add explicitly opted-in Claude reported-history metadata and a selected-row shortcut into Chat. Source files remain unread until Open transcript; reported history does not verify a running agent or enable direct Send/Stop. Existing capture, image and Follow defaults remain off.

### Patch Changes

- @lazysh/common@0.3.0
  - @lazysh/notification-client@0.3.0

## 0.2.1

### Patch Changes

- @lazysh/common@0.2.1
  - @lazysh/notification-client@0.2.1

## 0.2.0

### Patch Changes

- @lazysh/common@0.2.0
  - @lazysh/notification-client@0.2.0
