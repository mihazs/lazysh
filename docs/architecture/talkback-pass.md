# TalkBack pass on Android

Recorded 2026-12-23 for [#1329](https://github.com/mihazs/lazysh/issues/1329). Re-run it when the terminal's accessibility tree or announcements change.

## Setup

- Android 15 emulator (`google_apis`, x86_64), TalkBack 15.0.0 as preinstalled, debug build with `--features native-terminal`. A first run on the 2.60.0 release APK found the problems below.
- A throwaway SSH host on the loopback interface, reached from the emulator at `10.0.2.2`.
- Speech is TalkBack's own log: set `pref_log_level` to `2` in its preferences (needs `adb root`) and read the `SpeechControllerImpl: Speaking fragment` lines.
- Gestures are real touchscreen events (`sendevent`), because `adb shell input` bypasses explore by touch. TalkBack's activate action is its Alt+Enter keyboard shortcut.

This was driven over `adb`. No person listened to the audio and no physical phone was used.

## xterm.js session (TalkBack on before connecting)

The engine is xterm.js, since native is refused while a screen reader is on.

| Step | 2.60.0 release | With the fixes |
| --- | --- | --- |
| Command output | read | read: "alpha row one bravo row two charlie row three $" |
| 12 lines, one every 0.5 s | every utterance started again at "tick 1" | each line once, in order, in 7 utterances |
| The same line five times, 2 s apart | not run | read five times |
| 2,000 lines at once | "Too much output to announce", then the first 20 | the same |
| Explore by touch on three rows | silent | "alpha row one. 1 of 31", "bravo row two. 2 of 31", "charlie row three. 3 of 31" |
| Swipe through rows | read | read |
| Activate a row | not run | focuses the terminal input and opens the keyboard |
| Two-finger swipe | not run | scrolls history |

## Native session (TalkBack turned on while it is open)

| Step | 2.60.0 release | With the fixes |
| --- | --- | --- |
| Swipe through rows | read | unchanged code |
| Lines that arrive together | spoken last to first ("tick 5", "tick 4", "tick 3", "tick 2") | in order, one utterance |
| 150 lines in 15 s | still on line 53 after 90 s and falling further behind (release APK with only the grouping patched in) | three utterances, ending "build finished" within 30 s |

## Limits

- xterm.js stops announcing after 20 lines until the next key press. Later output is on screen for the rows to be read, but is not announced.
- A native session that TalkBack was turned on for is read by swiping: explore by touch does not find its rows. Workspace tools, "Switch this session to xterm.js", gives that.
- The wait between native announcements assumes TalkBack's default speech rate.
- The update cost under sustained output was not measured.
