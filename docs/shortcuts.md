# Terminal shortcuts

On a phone, drag one finger vertically directly on the terminal to scroll. This
uses the same handling as a mouse wheel: local history for an ordinary terminal,
or the application's mouse/alternate-screen behavior for Herdr and similar tools.
It does not require enabling a custom gesture. Screen-reader gestures and text
selection retain their existing handling.

To hide the keyboard past the bottom of local history, open Preferences → Keyboard
and gestures → Terminal touch gestures and enable **Hide keyboard when scrolling
past local history bottom**. It defaults off. At the bottom, swipe upward toward
newer output. The option applies only with an idle, empty terminal editor; it never
flushes or clears a pending edit. Remote mouse-reporting and
alternate-screen applications keep their normal scrolling. **Reset gestures**
turns the option off again. Native Android CI verifies the dismissal on an
emulator with the stock AOSP keyboard; physical devices and other keyboards are
not covered by automated checks.
Settings snapshots from this version always include this preference, even when it
is off, so older clients reject every settings import from this version until they
are updated. Updated clients still accept older settings snapshots.

An active phone terminal uses a compact header. Open **More** (Workspace tools)
for session views, connection actions, Preferences and workspace restoration.
The session switcher stays in the header; multiple connections retain their tabs.
The terminal keys stay available above the keyboard. Desktop and nonterminal
views keep their expanded navigation.

Android terminal input requests autocomplete off alongside its existing autocorrect-off
policy. This requests no dictionary suggestions from Android WebView without private
keyboard mode; Compose keeps its existing normal text-editor hints. Keyboard providers
can interpret these requests differently. The shared pinned xterm
adapter owns Android and desktop composition completion and defers Enter until the final DOM commit;
leaving the input context revokes its editor until a fresh gesture or app focus.
Background and inactive user input is ignored. Trailing corrections that erase
only printable ASCII use terminal Backspace edits. Complex non-ASCII erasures
keep upstream handling because remote line editors disagree about erasing
combining marks and emoji; this compatibility gap is tracked in [#602](https://github.com/mihazs/lazysh/issues/602).

Tapping a snippet on the toolbar's Snippets page pastes its text into the terminal without Enter; it does not open the composer.

Custom keyboard chords and text snippets have no purchased slots or fixed entry-count
cap. Valid entries beyond twelve survive save and reload. Individual name/text/binding
validation still applies; device storage can refuse a save, which leaves the saved
collection and draft unchanged. Settings sync retains its 128 KiB preferences-envelope
limit and can reject a large collection without truncating it. These resource boundaries
mean this is not a promise of infinite storage or identical capacity on every device.

Open Preferences → Keyboard chords to add a named shortcut to the terminal
toolbar. Advanced binding remains the default builder. Existing saved shortcuts
and gesture bindings keep their original strings and behavior; switching builders
does not rewrite them. Nothing is sent while building or saving a shortcut. Press
its toolbar button explicitly to send it to the active terminal.

Under Terminal touch gestures, choose Custom key chord for a body gesture,
two-finger swipe or D-pad corner. The same Advanced / Simple custom-text / Named key builder
is available for each slot. Press that slot's **Save … chord** button to save;
Advanced edits now also require Save instead of saving when the field loses
focus. Changing builders does not convert or save the existing binding. Each
slot keeps separate Advanced, Simple and Named key drafts and modifier choices
while its editor is open; drafts are not persisted across reload or leaving the
custom action. When a slot's saved binding changes, including after saving or a
settings import/sync, its editor returns to Advanced showing the saved string and
discards that slot's old drafts. Other slots' drafts remain untouched. Only
performing the configured gesture or pressing its D-pad corner sends input to a
connected terminal.

Choose **Named or function key** to select Enter, Tab, Escape, Backspace, Space, an arrow,
Home/End, Insert/Delete, PageUp/PageDown, or F1–F12. Optional Control, Option/Alt
and Shift modifiers use the same validated Advanced grammar. Saving stores one
ordinary key binding; it does not send input. Named-key and Simple-text modifier
choices are independent, and switching builders preserves their drafts. The
editor labels follow the interface language while stored key names stay stable.
Advanced remains the default. A multi-step sequence still uses Advanced.

Choose Simple custom text for the bounded text-and-modifiers builder. With no
modifiers, text is literal: Unicode, commas, and leading/trailing spaces survive
save and reload. `Enter` means the five letters, not the Enter key. Plain text
does not interpret doubled commas. With Control, Option/Alt or Shift selected,
single commas separate groups; doubled commas insert a literal comma. The
modifiers apply to the first character of each group; remaining characters retain
their original case and are sent literally.

| Input | Modifiers | Result |
| --- | --- | --- |
| `b1` | Control | Ctrl+B, then `1` |
| `a,b` | Control | Ctrl+A, then Ctrl+B |
| `a,,b` | Control | Ctrl+A, then literal `,b` |
| ` b ` | Control | Ctrl+Space, then literal `b ` |
| `你好,, world ` | None | Exactly that text, including both commas and final space |

The compiler stores the same `{label, keys}` record already used by Advanced,
encoding plain text as `text:…` and modified characters as ordinary advanced
steps. It validates the generated binding with the existing parser. No settings
schema, sync protocol or native IPC change is needed. Literal Advanced `text:`
bindings now also retain trailing spaces when saved.

The existing binding limit is 128 UTF-16 code units. The `text:` prefix leaves
123 for literal input; an emoji outside the basic multilingual plane counts as
two. Modified input must be printable ASCII, with nonempty comma-separated groups,
at most eight resulting character steps, and at most 128 units in both source
and generated binding. Control characters, malformed Unicode, unsupported
modifier/key combinations, empty groups, oversized input and modified Unicode
are rejected with an error. No input is trimmed or silently truncated. A literal
comma at a group's start still needs a supported modifier combination: Alt+comma
works, while Ctrl+comma is rejected by the existing grammar.

This implements the documented reference client simple custom-text rules (source URL omitted)
within lazysh's current bounds. That source describes the simple modifier and
comma behavior under “Key sequences (simple builder)”; its named-key table is
under Advanced bindings. Arbitrary Unicode tails after modified keys remain
unsupported. Use Advanced for multi-step named/function-key sequences or
modifiers that differ between steps.

Advanced chords and modified Simple shortcuts now preserve their compiled key
boundaries through the native input queue. Once an item reaches its transport
driver, the first step dispatches immediately;
subsequent steps wait at least 50 ms after the preceding step finishes its native
dispatch. This conservative fixed interval is lazysh's choice: the reference client documents a
small delay but does not publish a numeric value. It is not a guarantee about
packet spacing or remote execution time. There is no trailing delay. Literal
`text:` bindings remain one write, including Unicode, commas and trailing spaces.

Toolbar chords, custom gestures/D-pad bindings and tmux/Herdr prefix shortcuts
all use this path. Multiplexer prefixes must be one parsed key, such as Ctrl+b or
F12; comma-separated multi-step and `text:` literal prefixes are rejected. An
entire sequence consumes one existing
queue slot; later terminal input and resizes wait until it completes or is
discarded. Frontend grammar limits stay unchanged. Native requests allow at most
eight nonempty steps and 64 KiB total, preserving the existing input byte budget.
No new native command or persisted settings version is introduced.

Every step uses the request's original access lease. Locking, renderer replacement
or terminal disconnection discards unsent steps; unlocking never resumes an old
chord. ET additionally discards unsent remainders and queued timed chords when it
observes connection loss, without treating ordinary reconnect-status updates as
another loss. Ordinary one-write input keeps its existing ET behavior. Already
dispatched data cannot be recalled and ET may replay it during recovery. SSH
output and Mosh polling continue between steps; local PTY pacing runs in its
input worker. An RPC success acknowledges queue admission, not remote execution.
Late acknowledgements cannot update or redispatch from an old shortcut view
after its original access generation has changed.

Vitest verifies compilation, rejection boundaries, persisted text and panel
behavior. Playwright desktop and phone profiles verify actual builder controls,
reload, exact stored per-slot bindings, and terminal-toolbar/D-pad/body-gesture
IPC payloads and exact step arrays against a synthetic local-terminal bridge. Body gestures use
synthetic browser pointer events; no real shell or native OS keyboard is used.
Physical touch, IME and hardware keyboard behavior are separate acceptance gates.

Native Cargo tests use paused time for step boundaries and ET loss handling,
real SSH with a frozen input window for revocation/output progress, an owned PTY
for queue ordering, and explicit OpenSSH/Mosh/ET protocol interoperability fixtures.
These checks do not establish physical mobile timing parity.

## Desktop keyboard quick reference

Five hardware-keyboard shortcuts exist in the desktop client today. Each reads
**Ctrl** on Windows and Linux and **Cmd** on macOS. The chords are fixed in the
source and cannot be rebound.

| Shortcut | Action | Where it works |
| --- | --- | --- |
| Ctrl+K | Open the command palette | Outside the terminal; inside it Ctrl+K stays with the shell |
| Ctrl+Shift+P | Open the command palette | Anywhere, including a focused terminal |
| Ctrl+Shift+A | Open Agents, or return to the terminal | A connected remote session; the local terminal keeps Ctrl+Shift+A |
| Ctrl+Shift+W | Open Workspaces, or return to the terminal | The current connection |
| Ctrl+Shift+Y | Toggle the session between Terminal and Agent | A connected remote session; not the local terminal |

None of them acts while you type in another text field or inside a dialog, on a
key repeat or during IME composition. Agents and Workspaces are described under
[Open Agents and Workspaces](#open-agents-and-workspaces) and the palette under
[Command palette](#command-palette). Ctrl+Shift+Y has no other section here; the
session controls show it in the tooltip of their **Agent** view button.

The table is not the full set: `keyboard.ts` also maps Ctrl/Cmd+O, N, W and 1 to
9 to the session switcher, a new connection, closing the session and numbered
sessions, which the [parity matrix](reference/parity-matrix.md) tracks. The
chord matching lives in [`keyboard.ts`](../apps/client/src/keyboard.ts)
(`appShortcut`, `paletteShortcut`, `navigationShortcut`, `agentViewShortcut`) and
its cases in [`keyboard.test.ts`](../apps/client/src/keyboard.test.ts). Vitest
checks those rules with synthetic key events, including Cmd for some chords, and
Playwright presses the Ctrl forms in the desktop project. The owned Android
emulator test injects native Ctrl+Shift+W key events into a connected xterm
session and checks that Workspaces opens. It does not verify a physical keyboard,
macOS Cmd, or the other Android shortcuts.

## Multiplexer gestures, header pulls and long-press keys

Two-finger swipes, the multiplexer pinch and both header pulls default to
**Level-aware default**. The action depends on the terminal:

| Gesture | tmux, Herdr or Zellij | Plain terminal |
| --- | --- | --- |
| Two-finger swipe left / right | Next / previous tab (tmux window) | Next / previous lazysh session |
| Two-finger swipe up / down | Next / previous pane | Open Agents / Workspaces |
| Pinch | Zoom the active pane | Resize terminal text (when pinch resizing is on) |
| Short header pull | Next tab | No action |
| Long header pull | Next lazysh session | Next lazysh session |

Choose another action for any of these slots under Terminal touch gestures. The
new **Next / previous multiplexer tab or window**, **Next / previous multiplexer
pane** and **Zoom multiplexer pane** actions work in all three multiplexers:
Zellij through its CLI actions, tmux and Herdr by sending the prefix saved in
their shortcut panel (Ctrl+b by default) and the default binding. tmux has no
default previous-pane key, so that action types `select-pane -t :.-` at tmux's
command prompt; in Herdr they are Tab and Shift+Tab after the prefix, its
default pane cycling, which reaches every pane of the tab in any layout. On a terminal without a multiplexer these actions report an error and
send nothing. Zoom is a toggle in all three multiplexers, so pinching in or out
zooms an unzoomed pane and restores a zoomed one. **Pinch in tmux, Herdr or
Zellij** can also be set to **Resize terminal text** or **No action**.

A header pull is a one-finger downward drag that starts on the session header. A
label names the action once the pull reaches the short depth (56 CSS pixels) and
changes at the long depth (144); release runs it, while pulling back above the
short depth or dragging sideways cancels it. With both pull slots set to **No
action**, lazysh leaves touches on the header alone.

Select a toolbar key in **Toolbar keys and order** to give it a **Long-press**
action. Holding that key for half a second, right-clicking it or pressing the
context-menu key runs the action once; a quick press still sends the key.
Modifier keys keep their tap and lock cycle, and keys without a long-press action
keep hold-to-repeat. Keys with one show a small corner mark. Settings sync
carries long-press actions in a new optional field that older clients reject.

Playwright phone and desktop profiles execute these gestures with Chromium touch
input against a synthetic terminal and assert the exact input steps or Zellij
actions. Real multiplexers and physical touch are separate acceptance gates.

## Floating shortcut palette

The shortcut palette button in the terminal header opens a palette over the
terminal without resizing it. On a phone the header has no room for it, so open
it from **Shortcut palette** in the bottom menu instead. Favorites use the
saved snippets and chords; **Add shortcut** opens snippet settings. Terminal
keys use the same controls as the strip. Choose an agent to stage one of its common slash commands in the
composer; review and send it yourself. Attach opens the existing file and image
upload flow and adds the result to the draft. Unavailable actions remain disabled.
Escape or the close button returns focus to the header button where there is one.

## Open Agents and Workspaces

Press **Ctrl+Shift+A** (Cmd+Shift+A on macOS) to open Agents and **Ctrl+Shift+W**
(Cmd+Shift+W) to open Workspaces for the current connection. Press the same
chord again to return to the terminal; on a wide screen the sidebar goes back to
Connections. Both chords work from a focused terminal and never reach the shell,
which keeps Ctrl+A and Ctrl+W. They do nothing while typing in another field or
inside a dialog. The command palette shows them beside **Agents** and
**Workspaces**, and screen readers announce them as the commands' keyboard
shortcuts. Agents needs a connected remote session, so in the local terminal
Ctrl+Shift+A stays an ordinary terminal keypress, the Agents toolbar key is
disabled and an Agents gesture does nothing.

To move a chord, open Preferences → Keyboard and gestures → Toolbar and shortcuts
and choose a letter under **Keyboard shortcut for Agents** or **Keyboard shortcut
for Workspaces**, or **Off** to leave the chord to the terminal. The modifiers stay
Ctrl/Cmd+Shift, so the shell keeps every unshifted Ctrl chord and the app's own
Ctrl/Cmd+K, O, N, W and 1-9 never clash. The app reserves **F** (find in the
terminal), **L** (switch agent), **P** (command palette) and **Y** (Terminal and
Agent view). The two navigation chords need different letters. To swap them,
turn one off or move it first. The command palette's hint and screen-reader
shortcut follow the saved key and disappear while a chord is off. **Default** goes
back to Ctrl+Shift+A and Ctrl+Shift+W; **Reset gestures** leaves these two
settings alone. A saved or imported navigation chord using a reserved letter
falls back to its default, including assignments to **L** from older releases.
Two chords on the same letter fall back to both defaults.

Settings sync carries the choice inside the existing gesture-chords setting, not in
a new field. A client that predates rebinding still imports the rest of the
snapshot and keeps Ctrl/Cmd+Shift+A and W; a chord left at its default adds nothing
to the snapshot. The gestures and toolbar keys below are configurable separately.

On a touch screen, a two-finger swipe up in a plain terminal opens Agents and a
two-finger swipe down opens Workspaces. In tmux, Herdr and Zellij these swipes
still change panes. Under Terminal touch gestures, **Open or close Agents** and
**Open or close Workspaces** are available for every tap, swipe, header pull,
D-pad corner and toolbar long-press slot. **Toolbar keys and order** also offers
**Agents** and **Workspaces** keys; neither is on the default toolbar. Each opens
its view, or returns to the terminal when that view is already open. On a phone
the view covers the terminal, so use its back arrow (**Return to terminal**) to
go back.

Playwright drives the chords, and a rebound or turned-off chord with its palette
hint, with desktop key presses, the swipes with CDP touch
in both the phone and desktop projects, and the toolbar keys with clicks, against
a synthetic SSH session. The Android runtime suite adds both toolbar keys to a
real SSH connection and opens and leaves each view.

## Bottom menu on a phone

In a connected session on a phone, swipe up from the very bottom edge of the
screen: a panel follows your finger up over the terminal. Swipe it down, tap
outside it, press Android Back or Escape to hide it. It holds **Show composer /
Hide composer** and **Hide toolbar / Show toolbar** (and **Show keyboard / Hide
keyboard** where the platform has that button). Hiding the toolbar gives its rows
to the terminal and a phone remembers the choice on that device; the terminal
does not resize while the menu is open.

The swipe never starts while you type, compose with the keyboard, have a text
field focused or text selected, or scroll or pinch the terminal. No bar or line
is drawn where it starts; the gesture tour and **Test gestures** show it. With a screen reader on, or with the
bottom swipe switched off in Preferences, an **Open bottom menu** button in the
session controls opens the same menu.

## Links printed in the terminal

lazysh reads every `http` and `https` address in the terminal output, including one the terminal wrapped
over several rows, one a program broke at the edge of a box, and an OSC 8 hyperlink (which opens its target,
never the text it shows). Trailing punctuation and an unmatched closing bracket are left out of the address.
Other schemes are never links.

| Gesture | Result |
| --- | --- |
| Tap, or click with a mouse | Opens the address on this device (the guest), in an in-app tab on Android and iOS and in your default browser on a desktop. There is no confirmation, and a sign-in link still waits for its tunnel as in [Sign in on a host from your device](how-to/sign-in-on-a-host-from-your-device.md). |
| Touch and hold, or right-click | A menu that shows the whole address, then **Copy** and **Open**. **Open on host**, which opens the address in the [Host browser](host-browser.md#first-page-load-failures-and-open-in-host-browser), joins them while that tool is on for the session. |

On a phone the menu is a sheet over the bottom edge of the visible screen, above an open soft keyboard. It never
takes focus from the terminal. If Android WebView dismisses the IME during the hold, the same focused terminal's
previously open keyboard returns on release; a keyboard that was closed stays closed. On a desktop it is a popover
at the pointer that takes focus: **Up**, **Down**, **Home**, **End** and **Enter** choose, and **Escape** closes
it and returns to the terminal. A tap elsewhere or any key typed to the terminal also closes it. A
program that tracks the mouse keeps its right click unless **Shift** is held. A touch hold that is not over an
address still selects the word. Addresses are not underlined on a touch screen.

Links in the Agent view's transcript are Markdown links and keep their own confirmation.

## Command palette

Press **Ctrl+K** (Cmd+K on macOS) outside the terminal, or **Ctrl+Shift+P**
(Cmd+Shift+P) anywhere, including a focused terminal, to open the command palette.
Inside the terminal, Ctrl+K stays with the shell. On a phone, open **More**
(Workspace tools) and choose **Search saved hosts**.

Type to filter saved hosts, the local terminal, open sessions, the current
connection's tools (Terminal, Files, Diff, Sessions, Preview, Transcript, Agents
and the rest) and application actions such as Preferences, notification inbox,
encrypted sync, shareable uploads, About and ending the current connection. Labels
match fuzzily ("fls" finds Files) and without accents; details such as
`user@host` and a few English aliases ("settings", "git") need contiguous text.
Use the Up and Down arrows to choose, Enter to run and Esc to close. Unavailable
commands stay listed, are skipped by the arrows and cannot run.
