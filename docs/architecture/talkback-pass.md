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

## Long output and native rows (2026-12-28, [#5346](https://github.com/mihazs/lazysh/issues/5346))

Same setup (Android 15 `google_apis` x86_64 emulator, TalkBack 15.0.0, debug build with `--features native-terminal`), with the emulator on the host GPU (`-gpu host`) so that the native engine accepts it, and the developer override `lazysh.terminal.backend=native` for the native session. Output was written straight to the remote session's terminal, with no key pressed.

| Step | xterm.js session | Native session, TalkBack turned on while open |
| --- | --- | --- |
| Three lines of output | one utterance | one utterance |
| Explore by touch on the rows | read, one row each | read: "alpha row one. 2 of 27", "bravo row two. 3 of 27", "charlie row three. 4 of 27" |
| 12 lines, one every 0.5 s | each line once, in order, in 6 utterances | not run |
| 30 lines at once | "31 lines changed row 29 row 30 $" | "26 lines changed row 28 row 29 row 30" |
| 2,000 lines at once, then "long build finished" | ends "... long build finished" (run before the pacing change below) | "26 lines changed burst 1999 burst 2000 long build finished" |
| 150 lines in 15 s, then "steady build finished" | three utterances, the last one starting 2 s after the output ended | four utterances, the last one starting 6 s after |
| Two-finger swipe | not run | scrolls history |

TalkBack takes about 55 ms a character for prose and 150 ms or more for lines of numbers and symbols ("step 119"). The first run of this pass paced by characters alone, capped at 15 s, and the xterm.js steady case was still speaking 35 s after its output ended; digits and symbols now count six times and the oldest lines are dropped instead.

As before, this was driven over `adb`: no person listened to the audio and no physical phone was used.

## Limits

- The wait between announcements is an estimate for TalkBack's default speech rate; it was measured in English.
- Of more than 20 new lines at once (8 on a native session) only the count and the last three are spoken, and the count is of rows on screen. The rows can be read.
- The update cost under sustained output was not measured.
