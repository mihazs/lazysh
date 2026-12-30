# Android native engine: Waydroid full-functionality run

Status: **one Waydroid run passed all 20 runnable cases (2026-11-26); the second required run is still open.** It waits for the guest to authorise this host's `adb` key (see [Runs](#runs)). The owned Android emulator passes all 22 runnable cases with the side-by-side `.lane` pair (2026-12-30). Tracking: [#2519](https://github.com/mihazs/lazysh/issues/2519), part of [#2093](https://github.com/mihazs/lazysh/issues/2093). Related: [Waydroid lane](waydroid-lane.md) · [migration plan](terminal-migration-plan.md) · [native input](android-native-input.md) · [benchmarks](terminal-benchmarks.md).

The question it answers: on the Android environment the project accepts instead of a phone, does the native terminal engine do what a daily user does with a terminal, with the guest's own keyboard and a finger? It is one instrumentation class, `app.lazysh.client.NativeAcceptanceTest`, run by the [lane](waydroid-lane.md) (which holds the guest lock, installs the debug APKs it is given, starts the owned SSH fixture, and keeps the class's evidence beside its own):

A guest that already holds lazysh refuses a build signed by another key, and `--uninstall` deletes the installed app's data. Build the side-by-side `.lane` pair instead, with the commands in [The native session case beside an installed app](waydroid-lane.md#the-native-session-case-beside-an-installed-app), then run the class on it:

```sh
apk=apps/client/src-tauri/gen/android/app/build/outputs/apk
WAYLAND_DISPLAY=wayland-1 XDG_RUNTIME_DIR=/run/user/1000 apps/client/bench/waydroid-lane.sh \
  --out docs/architecture/benchmarks/terminal-lane-native-acceptance-waydroid.json --label native-acceptance \
  --package app.lazysh.client.lane --owned-ssh-fixture \
  --apk $apk/universal/debug/app-universal-debug.apk --apk $apk/androidTest/universal/debug/app-universal-debug-androidTest.apk \
  --instrument app.lazysh.client.lane.test/androidx.test.runner.AndroidJUnitRunner app.lazysh.client.NativeAcceptanceTest
```

The guest must have accepted this host's `adb` key once ([lane prerequisites](waydroid-lane.md#prerequisites)).

The class works through one native session of the real app: it chooses Native in Settings, connects to the owned OpenSSH of this host, and runs the cases in order; a case that fails is recorded and the next one runs. Fingers are `UiDevice` taps and swipes on screen coordinates read from the page and the surface, the test taps the guest's installed software keyboard, and the observations are the core's text, `PixelCopy` of the surface, the clipboard and the logcat. The result is `native-acceptance.json` (run id, device, the native probe's answer including the adapter, and one entry per case with `pass`, `fail` or `not-testable`, its priority when failing, what it observed and why it failed), copied beside the lane's evidence.

For a supplemental run on an explicitly owned AOSP Android emulator with SwiftShader, set the instrumentation argument `lazyshSoftwareGpu=true` using the debug build. Use the existing [owned software keyboard helper](../../tests/support/androidSsh.ts) for the duration of the run: Android can report visible IME insets while the hardware-keyboard preference suppresses the actual software keys. The helper validates the emulator and LatinIME, sets the preference only when needed, and restores the prior value. The native acceptance requires accessible guest keys as well as the inset. The report includes the adapter returned by the native probe.

For an already installed app/test pair and an existing owned SSH fixture on the emulator, the following runs the real class with that helper. Use only the explicit isolated emulator serial and the fixture path created by the owned SSH setup:

```sh
ANDROID_SERIAL=emulator-5554 LAZYSH_SSH_FIXTURE='/data/local/tmp/lazysh-ui-ssh-<nonce>/fixture.json' bun -e '
import { ownedSoftwareKeyboard } from "./tests/support/androidSsh";
const adb = process.env.ADB || "adb", serial = process.env.ANDROID_SERIAL;
const path = process.env.LAZYSH_SSH_FIXTURE;
if (!serial || !path) throw new Error("Explicit owned emulator and fixture are required");
const owner = await ownedSoftwareKeyboard(adb, serial);
try {
  const child = Bun.spawn([adb,"-s",serial,"shell","am","instrument","-w","-r",
    "-e","waitForActivitiesToComplete","false","-e","lazyshSoftwareGpu","true",
    "-e","lazyshSshFixture",path,"-e","class","app.lazysh.client.NativeAcceptanceTest",
    "app.lazysh.client.test/androidx.test.runner.AndroidJUnitRunner"], {stdout:"pipe",stderr:"inherit"});
  const output = await new Response(child.stdout).text();
  console.log(output);
  if (await child.exited !== 0 || !/^OK \(1 test\)$/m.test(output)) process.exitCode = 1;
} finally { await owner.restore(); }'
```

The owned API 36 AOSP comparison with the helper restored the original disabled hardware-keyboard preference after the run. The unchanged packaged v2.39.0 app and the independent clipboard-preview acceptance correction ([#4462](https://github.com/mihazs/lazysh/issues/4462)) passed all 22 runnable native cases (five explicitly not testable), in 162.688 s; both terminal and composer keyboard cases used real visible guest keys. Finite receipt SHA-256 `90017f1837954d427af17ccce3b77e8ee5161ff7c158a58e9ebc6994121cc943`. This is emulator, not Waydroid, physical-device or vendor-keyboard qualification.

## Resize-spanning touch observation

`NativeScrollFrameTest` holds one injected finger down while shrinking the native pane (the guest keyboard hidden first), and checks that the core viewport moves both before and after the grid changes. Run it with the same lane and owned SSH fixture above, selecting `app.lazysh.client.NativeScrollFrameTest#touchDragCrossesAResizeWhileCompositorFramesAreMeasured`. On an owned SwiftShader emulator use `lazyshSoftwareGpu=true`, as described above. The lane retains `native-scroll-frames.json` beside its report. Run this only on an exclusively owned guest: it clears, enables and then disables the display-wide SurfaceFlinger time statistics.

To exercise the guest's keyboard, use the owned AOSP LatinIME wrapper above with `app.lazysh.client.NativeScrollFrameTest#touchDragCrossesTheGuestKeyboardResize`. This case opens the real IME with a single touchscreen pointer still down. It requires a visible LatinIME Space key, positive IME insets, and a shorter surface and terminal grid. The viewport must move before and after the resize and stay anchored between those movements. Read its separate receipt from `/data/local/tmp/lazysh-evidence/native-scroll-ime.json`. Galaxy S23+ and SwiftKey qualification remains open in [#938](https://github.com/mihazs/lazysh/issues/938).

Five runs on a locally built API 36 x86_64 debug emulator based on main `32e86596` passed on 2026-12-03. The grid changed from 15 to 11 rows and the viewport moved from 988 to 984 before the resize and to 980 afterward. The [histograms](benchmarks/android-native-resize-scroll-emulator-2026-12-03.json) contain 28–30 frames per run; the p50, p95 and p99 buckets ranged 1–5 ms, 2–15 ms and 2–20 ms respectively. These are coarse, whole-display compositor durations during the gesture, not app-specific rendering costs or evidence of performance on a physical phone. The small samples make tail percentiles especially uncertain. Physical-device evidence remains open in [#1792](https://github.com/mihazs/lazysh/issues/1792).

Five further exact packaged v2.39.0 app runs on an owned API 36 AOSP emulator with SwiftShader passed: 32 → 24 rows and viewport 971 → 963 → 955 in each. The [native SurfaceView layer histograms](benchmarks/android-native-resize-scroll-emulator-2026-12-10.json) contain 29–32 submitted frames, no dropped frames in the retained layer interval, post-to-present p50 13 ms, p95 14–17 ms and p99 14–23 ms buckets. These are Android SurfaceFlinger buffer submission-to-display latencies, not app CPU/GPU render duration. The present-to-present p95/p99 are 250/650–700 ms during the test’s injected gesture and read/resize synchronization; they cannot establish smooth continuous user scrolling. Physical-device evidence remains open.

The histograms above measure the compositor. Both cases now also report the app's own cost: in a debug build the renderer thread times each frame it presents (core frame taken, applied, drawn and presented; the wait until the display is due a frame is not counted), and the case records it under `renderer` in its receipt. Build the measured APK with `CARGO_PROFILE_DEV_OPT_LEVEL=3`, so debug assertions stay on and the code is optimized. Five runs of each on 2026-12-23, on an owned API 36 AOSP emulator with SwiftShader ([receipts](benchmarks/android-native-resize-scroll-renderer-emulator-2026-12-23.json)):

| Gesture across a resize | Frames | p50 | p95 | p99 | Max |
| --- | --- | --- | --- | --- | --- |
| Pane shrunk by CSS, 32 to 24 rows | 154 | 2.4 ms | 5.5 ms | 10.4 ms | 12.5 ms |
| Pane shrunk by CSS with the guest keyboard shown, 14 to 11 rows | 106 | 2.4 ms | 5.6 ms | 7.2 ms | 7.5 ms |
| Guest keyboard opening, 32 to 14 rows | 85 | 2.4 ms | 4.7 ms | 8.0 ms | 8.0 ms |

This is CPU wall time on a shared host, with SwiftShader for the GPU. It is not GPU execution time or a phone's cost. The physical-device pass remains open in [#1792](https://github.com/mihazs/lazysh/issues/1792) and [#938](https://github.com/mihazs/lazysh/issues/938).

`heldDragKeepsScrollingTmuxWhileTheGuestKeyboardOpensAndCloses` does the same inside a tmux server with its mouse on, started from the native session on the fixture host: one finger stays down while the keyboard opens over the point it is at and closes again, and tmux's copy mode must scroll further after each step. It needs the owned AOSP LatinIME wrapper and tmux on the fixture host, and records `native-scroll-tmux-ime.json`. On 2026-12-30 it passed three times on main `6be36d282`; with `TerminalPane.tsx` from before [#5695](https://github.com/mihazs/lazysh/pull/5695) it stopped scrolling once the keyboard opened.

The injected pointer now says it is a finger. Until 2026-12-30 its tool type was unknown, so the page also handled it as a mouse drag (tmux received a button press, drag and release with the wheel reports, and without mouse tracking a mouse drag selects text). The frame counts and costs above come from that gesture. Five runs of each with a finger, on main `6be36d282` with the same kind of guest and build ([receipts](benchmarks/android-native-resize-scroll-renderer-emulator-2026-12-30.json)):

| Gesture across a resize | Frames | p50 | p95 | p99 | Max |
| --- | --- | --- | --- | --- | --- |
| Pane shrunk by CSS, 32 to 24 rows | 91 | 4.3 ms | 11.3 ms | 16.6 ms | 16.6 ms |
| Guest keyboard opening, 32 to 14 rows | 54 | 4.1 ms | 11.9 ms | 218.8 ms | 218.8 ms |

The samples are small and the host was loaded (load average 14 to 23): the keyboard case's p99 is one stalled frame, and the next slowest was 12 ms. The physical-device pass remains open.

## The cases

| Id | What a user does | Observed through |
| --- | --- | --- |
| `engine-choice-native` | Settings, Terminal engine: Native is offered and chosen | the radio button |
| `native-session-connects` | Connects to the owned host; a native pane replaces the xterm.js one | the page's pane and the placed session |
| `status-bar-names-native` | The bottom bar names the engine | the footer text |
| `prompt-drawn` | The prompt is on screen | the core's text and the surface's pixels |
| `soft-keyboard-opens-on-tap` | Taps the terminal and the soft keyboard opens | the window insets |
| `type-with-the-guest-keyboard` | Types with the guest's keyboard | the core's text after tapping LatinIME keys |
| `enter-backspace-arrows` | Edits the command line with Enter, Backspace, Left | the command's output |
| `toolbar-keys-cat-v` | Esc, Tab, sticky Ctrl and Alt, Up | `cat -vT` prints (`^[`, `^I`, `^X`, `^[x`, `^[[A`) |
| `composer-and-page-fields-take-input` | Types into the composer while the session is placed | the composer's value |
| `scroll-history-by-touch` | Scrolls the history with a finger | the core's viewport |
| `selection-and-copy` | Long-presses a word and taps Copy | both selection handles and the exact clipboard text |
| `paste-from-toolbar` | Pastes | the command line |
| `paste-from-toolbar-bracketing` | Pastes with the toolbar while the shell asked for bracketed paste, then again while it did not | the SHA-256 of the exact bytes a program read: wrapped in `ESC[200~` ... `ESC[201~` only in the first case (added in [#1792](https://github.com/mihazs/lazysh/issues/1792); passed on the owned API 36 emulator with the system clipboard-preview fixture correction in [#4462](https://github.com/mihazs/lazysh/issues/4462)) |
| `link-hold` | Holds a printed URL | the link menu names the URL, offers Copy and Open, and Copy writes the URL |
| `attachment-path-paste` | Uploads a small file and pastes its path into the active native shell while a second shell also observes input | the host file contents, the active shell's exact bracketed paste and no bytes in the inactive shell |
| `osc52-clipboard-consent` | Runs a remote OSC 52 write and taps Allow | the prompt previews the payload and the Android clipboard receives it after consent |
| `pinch-zoom` | Pinches | the remote pty's size |
| `big-output-without-loss` | Prints 200,000 lines | the retained history is consecutive and ends at 200000 |
| `vim-with-mouse-mode` | Scrolls vim with mouse mode on | vim's first row |
| `stop-and-start` | Leaves the app and comes back | the surface generation and its pixels |
| `rotation-and-resize` | Rotates, resizes the window | the remote pty's size |
| `tmux-status-line-and-splits` | Runs tmux with a split | the core's text |

Not testable on Waydroid, and recorded as such in every run: **Mosh session and resize** (the owned fixture is reached over `adb reverse`, which is TCP; Mosh needs a UDP route from the guest to the host), **kill switch** (a release-build switch; the debug APK has none; covered by Vitest and the `e2e-kill-switch` project), and the accepted risks: **Gboard and SwiftKey**, **battery and thermal**, **a phone GPU and the arm64 build**.

## Runs

| Run | Commit | APK | Result |
| --- | --- | --- | --- |
| first attempt, 2026-11-24 | main `d265826e` (CI run of the debug APK) | `lazysh-android-debug-x86_64` | **not run**: the guest's WebView renderer processes failed to attach (`Process ...sandboxed_process0... failed to attach`, `start timeout`, every app with a WebView stays on its splash), so no case started |
| owned API 36 emulator, 2026-11-24 | test APK `d2f09de1`, [#2495](https://github.com/mihazs/lazysh/pull/2495) app and [#2551](https://github.com/mihazs/lazysh/pull/2551) CSS | x86_64 debug, SwiftShader and Gboard, CSS applied to the debug WebView | **20 passed**, five outside the run’s scope. The remote PTY reported 23×32 in portrait, 4×42 in landscape and 82×78 after resizing. The private tmux server drew its status line and pane border. |
| packaged APK, owned API 36 emulator, 2026-11-24 | [#2495](https://github.com/mihazs/lazysh/pull/2495) app with [#2551](https://github.com/mihazs/lazysh/pull/2551) CSS compiled in, test APK `a5db9df4` | x86_64 debug, SwiftShader and Gboard | **18 passed**, five outside scope. Rotation and resize reported 12×16 → 2×22 → 43×41. Tmux drew `[mux] 0:check*` and the pane border. Selection copied a different value in a later rerun, and URL tapping was intermittent. |
| packaged APK repeat, owned API 36 emulator, 2026-11-24 | same app APK, test APK `d7aab6c5` | x86_64 debug, SwiftShader and Gboard | **20 passed**, five outside scope. Touch scrolling moved the viewport from 174 to 171, Copy returned the selected word, and the URL prompt opened. The remote PTY grid changed 23×32 → 4×42 → 82×78. Tmux drew `[mux] 0:check*` and the split border. |
| packaged APK wraps regression, owned API 36 emulator, 2026-11-24 | same app APK, test APK `b2016086` | x86_64 debug, SwiftShader and Gboard | **20 passed in each of two runs**. The starting grids were 6×16 and 11×32. Copy and link taps found the expected physical cells in both runs. Five cases remained outside the run’s scope. |
| reconciled acceptance harness, owned API 36 emulator, 2026-11-24 | harness based on main `78bb17d7`, packaged app with #2556, #2566, #2561 and #2579 applied | x86_64 debug, SwiftShader and Gboard, 430×932 | **20 passed**, five outside scope. The wrapped edit command produced the separate output row `aXbc`. Selection, link prompt, clipboard consent, rotation and tmux passed. Waydroid WebView startup remains tracked in [#2552](https://github.com/mihazs/lazysh/issues/2552). |
| Clean main build, owned API 36 emulator, 2026-11-25 | app `ff40f241`, test APK `8887f4af` | x86_64 debug, SwiftShader and Google LatinIME | **20 passed**, five outside scope. JUnit completed in 77.195 s. The remote PTY reported 17×21 in portrait, 2×29 after rotation, and 8×14 after resize (rows × columns). Tmux drew its status line and split border. [Run details](https://github.com/mihazs/lazysh/issues/2519#issuecomment-7164195764). |
| Reconciled main replay, owned Android 16 emulator, 2026-11-26 | main `4e8524ba` with [#2684](https://github.com/mihazs/lazysh/pull/2684) and this harness | x86_64 debug, SwiftShader and AOSP LatinIME, 430×932. APK SHA-256 `393c4339cbf54a831b6a87965b5a249f422444e17a7eabacaf4c3e93e97b31f1` | **20 passed**, five outside scope. The composer accepted the keyboard’s auto-capitalized text and closed before the remaining native pane checks. The run covered scrolling, selection and paste, OSC 52, 200,000 output lines, vim, rotation and tmux. |
| Packaged main v2.39.0, owned API 36 AOSP emulator, 2026-12-10 | app and original test artifact 16397848636 (main `c1dd81a5`); rebuilt test with #4462, unchanged app payload | x86_64 debug, SwiftShader, AOSP LatinIME | **20 passed, 2 failed, 5 not testable** with the clipboard preview wait. Parent received no second clipboard request and had 10 passed, 12 failed (including cascades); both exact bracketed/raw receipt checks now pass, as does two-session attachment paste. Remaining failures both time out finding LatinIME keyboard keys, tracked in [#4463](https://github.com/mihazs/lazysh/issues/4463). Fixed finite receipt SHA-256 `56ddfa499deb6a1bd1edbf70b6ad918f69e717b3b712f447d0c1cfc723198650`; not a green full lane or Waydroid/phone result. |
| Waydroid, 2026-11-26 | [#2520](https://github.com/mihazs/lazysh/pull/2520) test against a side-by-side test app with [#2750](https://github.com/mihazs/lazysh/pull/2750) | Android 13 x86_64, Radeon NAVI14 Vulkan (Mesa RADV 26.0.8), owned OpenSSH fixture | **20 passed**, five not testable (Mosh over the TCP fixture, release kill switch, vendor IMEs, battery and thermal, phone GPU and arm64). A separate SwiftKey run passed on the same guest. Run id `waydroid-pr2520-with-2750`, JSON SHA-256 `b67893888fdbc40cd0c7eba572d300878ddaf5a288427f6878cb52817b407c92`. [Run details](https://github.com/mihazs/lazysh/issues/2519#issuecomment-7204357044). |
| Waydroid, 2026-12-02 | CI run 46825954450 (main `a0461ab3`) | x86_64 app and test APKs | **not run**: Android rejected the app with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`; the installed app and its data were kept. [Details](https://github.com/mihazs/lazysh/issues/2519#issuecomment-7338299049). |
| Waydroid, 2026-12-24 | none | none | **not run**: the session booted and `adb` answered `unauthorized`. [Details](https://github.com/mihazs/lazysh/issues/2519#issuecomment-8018851639) |
| `.lane` pair, owned API 36 Google APIs emulator, 2026-12-30 | main `36cda6a56` | x86_64 debug, SwiftShader and Google LatinIME | **20 passed, 2 failed**, five not testable. `enter-backspace-arrows` and `toolbar-keys-cat-v` lost the hardware Enter. The cause was the test driver: its second input connection revoked the keyboard's own, and this keyboard sends a hardware Enter as text on it. |
| the same, with the driver reusing the keyboard's connection | main `36cda6a56` and that test change | app APK SHA-256 `05048d47af3248d3f956dcc0ba87abe84b2a3d003dd7bc3e126f7b8dd97cf84a`, test APK `72ae07e812544b1877d249368498cce83a50f8a3163392532a0553e7747dbc1f` | **22 passed**, five not testable. Run id `lane-suffix-20261230T050102Z`, JSON SHA-256 `172ee2e2f2ac3ddf8234ff5f0a4f08322d3907d6ab5dac05945053a6334eddb6`. Not a Waydroid result. |

A case fails the run, and each failure becomes an issue (P0 for anything a daily user hits) before the case can be called anything else; a case turns into a regression test by staying in this class, which the lane re-runs.
