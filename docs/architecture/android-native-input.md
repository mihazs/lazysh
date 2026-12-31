# Android native terminal input

The Android native terminal connects its keyboard editor to the shared terminal core when a session uses the native engine. The Android session test exercises a real tap, shell input, handoff between the terminal and a page field, toolbar modifiers, and redraw after activity restart. [Terminal parity matrix](terminal-native-parity.md) · [Migration plan](terminal-migration-plan.md)

## Decision: a native input connection, not a hidden DOM editor

The native surface has no DOM and, per the composition PoC, sits below the page, so every terminal gesture arrives in the DOM and is forwarded. A hidden `<textarea>` kept beside it would put the keyboard's editor back inside the WebView, which is where the keyboard problems #1328 lists live ([#602](https://github.com/mihazs/lazysh/issues/602), [#1214](https://github.com/mihazs/lazysh/issues/1214), [#1215](https://github.com/mihazs/lazysh/issues/1215), [#1245](https://github.com/mihazs/lazysh/issues/1245)): it depends on Chromium's `InputConnection`, on private xterm fields and on event ordering that differs per keyboard. The bridge is instead the keyboard's own editor, owned by the app: `TerminalInputView` is a focusable view whose `onCreateInputConnection` returns a connection backed by `TerminalImeEditor`, and whose `onKeyDown` and `onKeyUp` receive hardware keys. This is the implementation that the plan will carry to the opt-in stage; it is not a statement that the native engine is selected ([ADR 0001](adr-0001-terminal-runtime.md) stays Proposed).

## How an edit becomes terminal input

`TerminalImeEditor` is plain Kotlin (no Android types), so the connection and the JVM tests run the same instance. It is the native twin of `terminalIme.ts` and keeps its rules:

- **The keyboard edits a small local editor.** The remote command line only ever follows the *owned suffix* of it: the text typed since a key, Enter or a toolbar key last ended ownership. Whatever the keyboard changes, the bridge sends the shortest remote edit with the same effect: backspaces over the changed tail, then the new text. Every delivery updates what the remote line is known to hold, so the same change can never be sent twice.
- **Composition stays on the device.** Text in the composing region is never sent; it is delivered when the keyboard ends the composition (`commitText`, `finishComposingText`, or the end of a batch with no composing region left), as xterm.js delivers on `compositionend`. `composing` exposes the preedit for the surface to draw at the cursor.
- **Only plain ASCII is backspaced.** Erasing the end of the editor is a Backspace press, even over text a key made unowned. Any other change must keep the text before the owned suffix and may only erase printable ASCII: the peer owns erase units, so rolling back committed Unicode, or text before the owned suffix, is never guessed. Such an edit is surfaced as an `UnappliedEdit` (bounded to 64 KiB without splitting a supplementary character), nothing is replayed, and the editor starts again empty and tells the keyboard to read it again. The relay hands the edit to the page, which shows the same review notice as for xterm.js (#2489).
- **Enter.** A line break the keyboard commits as text (exactly `\n`) is sent as `\r`, verbatim in every keyboard mode ([#1043](https://github.com/mihazs/lazysh/issues/1043)). Enter sent as a key event is a key. Either ends ownership.
- **Keys.** A hardware key, or a key event the keyboard sends (Enter, Backspace, arrows), first delivers pending composition as typed, ends ownership and then goes to the terminal as a DOM-shaped key (`code`, `key`, Shift, Ctrl, Alt, Meta, repeat, release). Backspace and Delete also edit the local editor so the keyboard's next read matches the terminal, and Backspace over an empty editor still reaches the terminal. A modifier alone changes nothing. Android's Back, Home, volume and media keys are not the terminal's and stay with the system. With NumLock off the number pad produces no character and is named for where it moves (arrows, Home, End, Page Up and Down, Insert, Delete), as in a browser.
- **Focus.** Losing view or window focus drops the editor, composing text included, and delivers nothing, with one exception: a touch on the page (a toolbar key, a scroll) makes the WebView take view focus, so what was composing is typed first ([#602](https://github.com/mihazs/lazysh/issues/602)). A closed connection (the keyboard restarting) commits what it was composing. When an armed toolbar Ctrl or Alt sends a typed letter as something else, the page tells the editor to start over, as xterm.js' editor does, so no later erase or correction counts a letter the terminal never got. While input is gated (locked, backgrounded, another renderer) nothing is delivered and the editor empties.

Editor setup follows the page's terminal editor: plain multi-line text without autocorrect or capitalisation and without an action key, and while Private keyboard is on, `PrivateKeyboard.INPUT_TYPE` with no personalised learning. The setting is read when the keyboard connects.

## What reaches the core

The page never sees a hardware key itself, so `nativeSurfaceInput.ts` raises each press as a DOM `keydown` before the core gets it, in the order xterm.js' editor gives it: the app's captured shortcuts (Ctrl/Cmd+Shift chords), the pane's key interceptor (Ctrl+Shift+F search, the toolbar's armed modifiers on a hardware key), then the host's keys (Shift+PageUp and Shift+PageDown scroll, Ctrl+Insert and Meta chords are not the program's). Only the chords xterm.js lets through (Meta chords, and Ctrl+1, 2 and 9) bubble on to the session shortcuts, so the shell keeps Ctrl+K, O, N and W. A press taken this way sends no release.

The surface input relay delivers native keyboard events to the adapter in order. The core encodes hardware events using `KeyInput::from_dom` and handles committed text through `CoreInput::Text`. Android key codes provide the physical key names and the active layout provides the text. The native editor requests the IME after Android processes the touch and cancels pending focus on handoff or detach.

## Tests and what they establish

| Test | Runs | Establishes |
|---|---|---|
| `TerminalImeEditorTest` (23, JVM) | `:app:testUniversalDebugUnitTest` | The fixed `OwnedImeService` transactions (autocorrect, tail extension, ASCII erase, repeated word, prediction, swipe, composing Backspace, replace previous, SwiftKey's web profile) leave the remote line equal to the editor at every step; composition is never sent; no change is sent twice; identical consecutive commands are both sent; non-ASCII and earlier-line erasures are staged, not replayed; bounds; gating; key ordering. |
| `TerminalKeysTest` (9, JVM) | same | Shift+Enter is the Enter key with Shift and not text; Ctrl+C keeps `c` as its key; named, function, keypad and punctuation keys; system keys are refused; no two Android keys share a DOM code. |
| `NativeTerminalInputTest` (8, instrumentation) | `bun run test:android` stage | The real `InputConnection` and `KeyEvent` classes: editor setup, the same transactions replayed in `OwnedImeService`'s order with its expected reads, `getSurroundingText` on API 31 and later, Enter as key event or text, hardware shortcuts, focus loss. |
| `NativeTerminalSessionTest` | `native-android-terminal-session` | A plain screen tap opens the IME and serves the native editor. Keys reach the shell, move to a page field, and return to the terminal. The shell confirms the toolbar byte sequence. |

Run on Waydroid (Android 13, API 33, x86_64, host AMD GPU): `NativeTerminalInputTest` `OK (8 tests)`.

The owned API 36 emulator passed `NativeTerminalSessionTest` with SwiftShader enabled. The report includes `keyboardOpenedOnTap`, `keyboardEditorServed`, `keyboardHandedBackAndForth`, and `toolbarKeysThroughCatV`. [Emulator result](https://github.com/mihazs/lazysh/pull/2495#issuecomment-7135985972)

The same case's `hardwareShortcuts` step sends Ctrl+Shift+W as Android key events to the focused native editor and expects Workspaces to open and close (`hardwareShortcutFromNativeTerminal`). On a private API 36 AOSP x86_64 emulator it passed, and it timed out with the previous page sources.

## Remaining verification

- **Physical-device keyboards.** SwiftKey and Gboard still need typing, composition, and latency checks on a physical device. `NativeTerminalSessionTest#ownedRealKeyboardTyping` (`-e lazyshRealKeyboard true` with the usual `lazyshSshFixture`) taps and swipes the keys of whichever of the two is selected and holds the shell's line to them after each step; with SwiftKey it releases the Shift that SwiftKey arms on an empty line and erases the space SwiftKey adds after a full stop (run on an emulator only, below). It passed with Gboard 15.1 on an API 36 `google_apis` x86_64 emulator: a repeated word, Backspace, a word then a dot, Shift, one swiped word and one Enter. Autocorrect and prediction taps were not exercised. Gboard there turned two spaces into `. `, its own double-space setting.
- **Touch and clipboard.** Long-press selection, handle movement, and clipboard consent still need the wider Android acceptance run. [#2501](https://github.com/mihazs/lazysh/issues/2501)
- **Hardware keyboards.** Only synthetic key events. No physical keyboard, non-US layout, AltGr, or Alt and Meta from an Android keyboard (the core's platform key parity, [#1653](https://github.com/mihazs/lazysh/pull/1653), was held to DOM events), IME-composed hardware input, or dead keys beyond naming them.
- **Latency.** No physical-device number exists. The paired echo diagnostic ([lane runbook](waydroid-lane.md#run-it), `androidImePair.ts`) reports p50, p95 and p99 from Android dispatch of an IME commit to the first screenshot with the echo, over SSH. On the same emulator (49 × 20, software GPU for native, 5 runs of 200 commits, medians of the runs) it read 103, 119 and 124 ms for xterm.js and 53, 61 and 72 ms for native: emulator figures qualify the harness only.
- **Not copied from `terminalIme.ts`** because they are DOM artefacts: key 229, `Process`, `keypress`, `beforeinput` input types and the deferred Enter replay. A keyboard that behaves in a way the fixtures do not cover is the open risk of this bridge.

## Real SwiftKey and typing latency on an emulator (#2489)

Run on 2026-12-24 on an Android 15 `google_apis` x86_64 emulator, with the debug app CI built from `main` at
`e237978402` and SwiftKey 9.13.18.4 selected. Native drew with the software GPU. This is emulator evidence: no physical
phone was used.

**Real keyboard.** The on-screen keys of SwiftKey were tapped and swiped into the native editor over an owned SSH
shell, using the `ownedRealKeyboardTyping` case of [#5374](https://github.com/mihazs/lazysh/pull/5374) with the SwiftKey
adjustment the case now carries. The shell's line matched after each step: a repeated word, Backspace, a word then a full stop, Shift, one
Enter and one swiped word. Two SwiftKey habits look like terminal faults and are not: it arms Shift on an empty line
(seen on xterm.js too), and it adds a space after a full stop.

**Latency.** Android dispatch of an IME commit to the first screenshot with its echo, over SSH, in one run with the
same installed app for both engines, a 49 x 19 grid and 5 runs of 200 commits each (`androidImePair.ts`, medians of
the runs, [record](benchmarks/android-native-ime-emulator-swiftkey-20261224.json)):

| Engine | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: |
| xterm.js | 115 | 151 | 185 |
| Native | 50 | 83 | 119 |

Still open: typing with SwiftKey on a physical phone, which emulator figures do not replace.
