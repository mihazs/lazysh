# Platform integration

Status: **proposed reference**. The "Verified today" column was read from the repository; "Required before native" lists gates that do not yet exist. Android is the optimization priority; the other four platforms share the same contract and must not regress. Related: [native rendering](native-rendering.md) · [runtime](terminal-runtime.md) · [migration plan](terminal-migration-plan.md).

## Platform matrix

| Platform | Verified today | Native surface strategy (to be proven) | Required before native is offered | Issues |
| --- | --- | --- | --- | --- |
| Android (P0) | `minSdkVersion` 24; `MainActivity : TauriActivity` with Kotlin plugins (clipboard, edge gestures, app icon, session background, vault, display idle); insets applied as content padding; instrumentation tests under `gen/android/app/src/androidTest` incl. an owned IME service; `SessionForegroundService` and `session_background.rs` own background execution; Mosh transport crate targets Android | `SurfaceView` first, `TextureView` if clipping, z-order or transitions demand it | Composition PoC (done on an emulator), surface host and lifecycle ([developer-only, no renderer](android-native-surface-host.md)), IME on Gboard and SwiftKey, hardware keyboard, touch and selection handles, TalkBack, lifecycle (pause/resume, recreation), GPU loss, thermal and battery data | [#1310](https://github.com/mihazs/lazysh/issues/1310), [#1327](https://github.com/mihazs/lazysh/issues/1327), [#1328](https://github.com/mihazs/lazysh/issues/1328), [#1329](https://github.com/mihazs/lazysh/issues/1329), [#1340](https://github.com/mihazs/lazysh/issues/1340) |
| iOS (P1) | Minimum 16.0; template `apple/project.yml.hbs`; Swift sources are Live Activity, Watch and test targets only; Mosh transport crate targets iOS; simulator CI job `native-ios-simulator` | Swift Tauri plugin with `MTKView` relative to the WKWebView (desk study: [strategies](windows-macos-ios-surface-strategies.md)) | Composition PoC, safe areas and Dynamic Island, IME, VoiceOver | [#1311](https://github.com/mihazs/lazysh/issues/1311), [#1330](https://github.com/mihazs/lazysh/issues/1330) |
| Linux (P1) | WebKitGTK via Tauri; GUI test pattern in [native GUI testing](../native-gui-testing.md); local PTY via portable-pty; Mosh | Wayland: `wl_subsurface` below a transparent toplevel (passes the [PoC](linux-surface-composition-poc.md) on KWin with a Vulkan swapchain); X11 and Xwayland: a child window covers DOM overlays, so xterm.js stays | A second compositor and GPU, fractional scale, real input, IME, Orca | [#1331](https://github.com/mihazs/lazysh/issues/1331) |
| Windows (P1) | WebView2 via Tauri; local PTY via ConPTY (portable-pty); no Mosh transport target | Child HWND with Direct3D 12, created without `WS_CLIPSIBLINGS` and put below wry's web view window; passes the [probe](windows-surface-composition-poc.md) on a hosted runner (WARP) with an opaque or a transparent tao window, and a `SetWindowRgn` cut-out above is the fallback; xterm.js stays until the rest passes | A real GPU, the app's own window, per-monitor DPI, TSF/IME, device-reset recovery, Narrator/NVDA | [#1332](https://github.com/mihazs/lazysh/issues/1332) |
| macOS (P1) | Minimum 13.0; WKWebView via Tauri; local PTY; Mosh | `CAMetalLayer` view below the web view in wry's content view ([strategies](windows-macos-ios-surface-strategies.md)) | Placement at 2x, Japanese and Pinyin input and the VoiceOver fallback [pass on the hosted runner](macos-surface-composition-poc.md#checking-the-real-app-window); benchmarks before the default flips | [#1333](https://github.com/mihazs/lazysh/issues/1333) |

Versions in `Cargo.lock`: tauri 2.12.5, wry 0.57.1, tao 0.37.2. Native CI jobs in `checks.yml`: `native-linux`, `native-desktop` (macOS and Windows), `native-android`, `native-android-runtime` (emulator), `native-ios-simulator`.

Transport availability follows the existing cfg gates in `apps/client/src-tauri/Cargo.toml`: the Mosh transport crate is a dependency on Linux, macOS, Android and iOS; the local PTY crate on Linux, macOS and Windows; the ET transport crate is unconditional. Per-platform acceptance of each transport is recorded in the [parity matrix](../reference/parity-matrix.md) and not re-derived here.

## libghostty-vt per platform

From `packages/herdr-upstream/crates/ghostty-vt/build.rs`:

| Platform | Zig target mapped | Built in CI today |
| --- | --- | --- |
| Linux x86_64 and aarch64 (gnu, musl) | yes | x86_64 gnu only (`herdr-native`, ubuntu-22.04) |
| macOS x86_64 and aarch64 | yes | no |
| iOS device and simulator (aarch64) | yes | no |
| Windows x86_64 and aarch64 (MSVC) | yes, optional `--libc` file | no |
| Android arm64 and x86_64 | yes ([#2098](https://github.com/mihazs/lazysh/issues/2098)) | checked and linked with the pinned NDK in `herdr-native`; not run |

Closing these gaps, without relaxing source integrity checks, is [#1312](https://github.com/mihazs/lazysh/issues/1312) (and #384 for acquisition reliability).

## Input, IME and keyboards

- Android soft keyboards: IME composition and commit semantics must not duplicate or corrupt text. Known open problems on the xterm path: #602 (autocomplete duplicates input), #1214 and #1215 (SwiftKey loses or corrupts input), #1245 (keyboard toggle). These stay valid fixes on the fallback and become test cases for the native bridge.
- Hardware keyboards, Shift+Enter (#805), toolbar Enter (#1043), modifier toolbar behaviour (`TerminalPane.tsx` `modifiedTerminalText` path) must be identical on both backends.
- Desktop and iOS parity (keyboard, IME, mouse, touch, selection, clipboard) is [#1334](https://github.com/mihazs/lazysh/issues/1334); desktop IME composition and CJK alignment verification is #982.

### Platform parity checklist ([#1334](https://github.com/mihazs/lazysh/issues/1334))

A platform stays on xterm.js until every row below is verified for it, with evidence in the pull request that ticks it. "Modelled" means the behaviour is checked on one host with the platform's rules emulated, which is not the platform. "Built, tested on the host" means the code is on `main` and covered by Vitest or Playwright only. "Live on Wayland" means one run of the real app on one Linux setup, recorded on [#1334](https://github.com/mihazs/lazysh/issues/1334) before the later changes. No iOS, Windows or macOS cell has a run with that platform's real input. "Editor tested on Chromium" means the DOM input editor of a native session ([adapter](terminal-adapter.md#native-backend-1321), #1334 slice 1334a) is driven by Playwright in Chromium on the Linux host, over the headless stand-in core, with the platform's keyboard rules emulated: the recorded key matrix, the history-scroll keys, composition in both browsers' orders and through Chromium's input method, and paste. It is not the platform's browser engine or input method, and the Rust core's bytes for the keys are held to the same fixtures by `tests/platform_keys.rs`.

| Area | Android | iOS | Linux | Windows | macOS |
| --- | --- | --- | --- | --- | --- |
| Keyboard: typed characters, Alt and Meta chords | not started (#1328) | editor built, Chromium only | live on Wayland (typing); chords modelled | modelled, editor tested on Chromium | modelled, editor tested on Chromium |
| IME composition | not started (#1328) | editor built, no iOS keyboard run | live on Wayland (IBus/libpinyin, one commit) | editor tested on Chromium, no Windows IME | editor tested on Chromium, no macOS input method |
| Mouse reporting and wheel | not started | built, tested on the host | built, tested on the host; wheel reports live | built, tested on the host | built, tested on the host |
| Touch and gestures | not started (#1328) | built, tested on the host | n/a | n/a | n/a |
| Selection and clipboard | not started | built, tested on the host | live on Wayland (drag, paste, OSC 52 prompt); copy to the OS clipboard unverified | built, tested on the host | built, tested on the host |
| Accessibility (#1329, #1335) | mirror built, no screen reader run | not started | not started | not started | not started |

Clipboard keys. The editor is empty, so the adapter answers the browser's own copy (Cmd+C, Ctrl+Insert, the Edit menu) with its selection, Cmd+A selects the whole buffer on macOS, and Ctrl+Shift+V is left to the browser to paste, as under xterm.js. A paste over 64 KiB is refused with a message and nothing is sent.

Keyboard, as modelled. The events a platform's keyboard fires are not what the core should be sent. Option on macOS and AltGr on Windows and Linux type a character with Alt (and Ctrl) still set, and the core answers such an event with an Alt chord: measured on the core, AltGr+Q on a German layout (Windows) sends ESC NUL instead of `@`, AltGr+E sends ESC and Ctrl+E instead of the euro sign, and Option+L on macOS sends ESC and `¬` instead of `¬`. xterm.js applies a "third level shift" rule for these and a few more; `terminalPlatformKeys.ts` applies the same rules before an event reaches the core: the character is sent without Alt and Ctrl, Option as Meta sends the plain key under Alt, and Option+Left and Option+Right become ESC b and ESC f on macOS. The cases are in `apps/client/src/xterm/platformKeys.*.test.ts`, which load xterm.js 5.5.0 as each platform and hold it to the bytes recorded in `apps/client/e2e/fixtures/platform-keys/`; `packages/terminal-runtime/tests/platform_keys.rs` holds the core to the same fixtures. Differences kept on purpose, each listed with its reason in the fixtures: xterm.js turns Alt+arrow into Ctrl+arrow (the core sends the standard Alt form), and sends nothing for a Windows Ctrl+Alt chord that types no character (the core sends the chord). Not covered: iOS hardware keyboards (xterm.js treats iOS as neither macOS nor Windows, and its behaviour there has not been recorded), non-US layouts for punctuation under Option as Meta, dead keys, and the keys the app handles itself (copy, paste, search).

## Accessibility

| Platform | Service | Status |
| --- | --- | --- |
| Android | TalkBack | xterm path uses `screenReaderMode`; both paths read by TalkBack 15 on an emulator ([record](talkback-pass.md)); physical phone unproven ([#1329](https://github.com/mihazs/lazysh/issues/1329), [native rendering](native-rendering.md#accessibility)) |
| iOS | VoiceOver | refusal and xterm.js fallback tested with a simulated reader signal (`androidScreenReader.test.ts`, `terminalBackends.test.ts`, `TerminalPane.test.tsx`). No VoiceOver pass: it needs a physical iPhone ([#1335](https://github.com/mihazs/lazysh/issues/1335)) |
| macOS | VoiceOver | on the hosted runner, VoiceOver speaks output from an open native session through the row mirror, and a new session takes xterm.js and is spoken too ([macOS PoC](macos-surface-composition-poc.md#checking-the-real-app-window)); navigation by a person is not covered. The fallback also has the simulated-signal tests above |
| Windows | NVDA | fallback recorded on the installed native-enabled build with NVDA 2026.3.3 ([run 51443448177](https://github.com/mihazs/lazysh/actions/runs/51443448177)): Native refused, local shell in xterm.js, and NVDA's speech log holds the command's output. A speech log, not audio; an unsigned test installer |
| Windows | Narrator | refusal and the output in the xterm.js accessibility DOM recorded ([run 45866989962](https://github.com/mihazs/lazysh/actions/runs/45866989962)); what Narrator said was not recorded |
| Linux | Orca | fallback recorded on a local KWin Wayland session at 09c24f72: Orca submitted the terminal output to Speech Dispatcher (#1335). No audio check, no public build |

Repeat the NVDA pass on any branch with `gh workflow run windows-surface-probe.yml --ref <branch> -f installer_engine=on`.

Rule: where accessibility is unproven for a platform, capability detection must not select the native backend while a screen reader is active.

## Lifecycle events to validate on devices

Surface destroy and recreate; pause and resume; Activity recreation; keyboard show and hide; display cutouts and insets; orientation and foldables; high-refresh displays; GPU context loss; thermal throttling; battery drain; background and resume of sessions. Existing evidence on the xterm path to preserve: Android Mosh background observation (`MoshBackgroundObservation.kt`), resume cover test, and the session background plugin tests.

## Validation gaps (authoring environment)

The session that wrote these documents had no physical Android device, no Android emulator, no iOS device, no Windows or macOS host, and no Zig toolchain. Therefore: no device claim, no device or native-candidate benchmark (the only measurements are the desktop xterm.js baseline in [benchmarks](terminal-benchmarks.md#measured-baseline)), no build of libghostty-vt on any target (except the Android arm64 and x86_64 compile and link check of [#2098](https://github.com/mihazs/lazysh/issues/2098), which runs nothing, and the Windows x86_64 build and test run of [#1332](https://github.com/mihazs/lazysh/issues/1332) on a hosted runner) and no composition PoC result is asserted anywhere in this directory. Every such item is an open acceptance criterion on its issue.

## Risks

| Risk | Mitigation |
| --- | --- |
| Native surface cannot be composed with the WebView on a platform | Composition gate first; platform keeps xterm.js |
| IME regressions on Android keyboards | Native input never ships without the device matrix; xterm stays available |
| Accessibility regression | Capability refusal plus tested fallback |
| GPU driver variance | Real-hardware probe and self-test; fallback |
| Two VT implementations diverge in behaviour | Shared conformance fixtures with listed divergences |
| Build complexity (Zig, NDK, Xcode) | Pin versions; per-target jobs; keep #384 honest |
| Binary size growth | Record size per target in the build issue |
