# Android native surface composition proof of concept

Status: **go** (2026-12-23): `SurfaceView` below a transparent WebView. The proof of concept is debug builds only. Answers the composition gate in [native rendering](native-rendering.md#composition-gate) for Android ([#1310](https://github.com/mihazs/lazysh/issues/1310), epic [#1302](https://github.com/mihazs/lazysh/issues/1302)). The proof of concept draws a solid colour with plain Android APIs: no terminal, no wgpu, no shipped behaviour. The production surface host later built on it ([Android native surface host](android-native-surface-host.md)) supplies the rest of the gate record below. Related: [platform integration](platform-integration.md) · [ADR 0001](adr-0001-terminal-runtime.md).

## What was built

| Piece | Where | Notes |
| --- | --- | --- |
| `NativeSurfaceHost` | `apps/client/src-tauri/gen/android/app/src/debug/java/app/lazysh/client/surfacepoc/` | A `SurfaceView` or `TextureView` placed in the content `FrameLayout` from a DOM anchor (`getBoundingClientRect()` in CSS pixels plus `devicePixelRatio`). Draws the colour held by `PocSession`, a process-owned stand-in for session state. Also exposes an input connection, a virtual accessibility node and touch counting. |
| `NativeSurfaceCompositionTest` | `.../app/src/androidTest/java/app/lazysh/client/` | Instrumentation on the real `MainActivity` and its Tauri WebView. Runs with the ordinary `bun run test:android` task (the `native-android-runtime` CI job). |

Gating: the host lives in the `debug` source set, so no release variant contains it, and nothing in the app, the Rust side or the capabilities file references it; only instrumentation attaches it. There is therefore no Tauri plugin and no IPC command in the PoC: registering a command would add a permission to the production capability file for a question that is about compositing. The renderer-to-native hop that would carry an anchor rectangle is the same pattern as `EdgeGesturePlugin.setExclusion`, which already ships view-coordinate rectangles; it is **not exercised here**.

## Gate record

Every item of the [composition gate](native-rendering.md#composition-gate), recorded on 2026-12-23 on an owned emulator with a build of `main` at `e2379784`: Android 16 (API 36) AOSP, x86_64, 1080x1920 at 420 dpi, WebView 133.0.6943.137, software GPU (`swiftshader_indirect`), AOSP LatinIME. All named classes passed; the [evidence file](benchmarks/android-composition-gates-emulator-20261223.json) has the counts, APK hashes and receipts. "Waydroid" below is the [acceptance run of 2026-11-26](benchmarks/android-native-waydroid-20261126.json) (Android 13, x86_64, AMD RADV), the Android acceptance environment since the physical-device requirement was [waived](terminal-migration-plan.md#decision-of-2026-11-18-waydroid-is-the-android-acceptance-environment).

| Gate item | Result | Evidence | Limit |
| --- | --- | --- | --- |
| Placement | **Pass** | `NativeSurfaceCompositionTest` and `NativeTerminalSurfaceTest` put the surface within 1 px of the DOM anchor, move and resize the same surface, and follow a shrunken WebView. Scroll, layout changes and density changes are hints to the page's anchor tracker (`terminalSurfaceAnchor.test.ts`). | Scroll is tested in jsdom, not on a device. Lag behind a moving anchor is not measured. |
| Overlap | **Pass** below the WebView; **fail** on top | `surfaceBelow...` and `textureBelow...` show a DOM box over the hole; `surfaceOnTop...` hides it. `NativeTerminalCompositionTest` shows the overlay above the surface on the real page. The session case drags the DOM selection handles and taps the toolbar over the drawn surface. | Menus and the command palette are not captured one by one; they follow from the stacking order. Android `Dialog` and `PopupWindow` are separate windows and not tested. |
| Focus handoff | **Pass** | The session case opens the guest keyboard by a tap, serves its editor and hands focus back and forth; the acceptance run types with LatinIME and fills the composer while a native session is placed. Waydroid passed `soft-keyboard-opens-on-tap` and `composer-and-page-fields-take-input`. | Gboard and SwiftKey composition are [#1328](https://github.com/mihazs/lazysh/issues/1328). |
| Selection | **Pass** | A long press selects a word, both handles show, a finger drags the end handle, and Copy puts the range on the clipboard, also after the keyboard opens and closes. Waydroid passed `selection-and-copy`. | Handles and toolbar are DOM; there are no native drag handles. |
| Resize | **Pass** | Rotation gave grids of 49x32, 55x12 and 49x32 (columns x rows); hiding the keyboard sent the PTY exactly one resize; the remote `stty size` followed rotation and a window resize. Waydroid passed `rotation-and-resize`. | No foldable posture (a display size change stands in) and no real cutout. |
| Destroy and recreate | **Pass** | Stop and start destroys the surface and draws a new one from session state, and a recreated Activity places the same session again (`NativeSurfaceCompositionTest`, `NativeTerminalSurfaceTest`, `NativeTerminalCompositionTest`). Waydroid passed `stop-and-start`. | GPU context loss and process death are not exercised here ([#1327](https://github.com/mihazs/lazysh/issues/1327)). |
| Accessibility feasibility | **Pass** (a route exists) | UiAutomator finds a virtual `AccessibilityNodeProvider` node inside the surface. | TalkBack, reading order and announcements are [#1329](https://github.com/mihazs/lazysh/issues/1329). |

Also recorded: with the surface below, touches do not reach it, so terminal gestures arrive in the DOM (`touchesReachTheSurfaceOnlyWhenItIsStackedAboveTheWebView`). The proof of concept changes no shipping behaviour: it is in the debug source set only, and no app, Rust or capability file references it. Its first run is GitHub Actions run [43178220482](https://github.com/mihazs/lazysh/actions/runs/43178220482) (commit `e891b6d8`).

## Go/no-go

**Go: `SurfaceView` stacked below a transparent WebView, with the terminal pane left transparent in the DOM.** It keeps every React overlay correct and keeps the DOM hit area, and the production host is built this way. `TextureView` below the WebView passed the same composition cases and stays the documented alternative if the hole approach fails on some device (its extra GPU copy and latency are unmeasured). `SurfaceView` on top is rejected for the terminal pane: it hides any overlay that can intersect it.

This decides the composition strategy only. It does not move [G13](terminal-migration-plan.md#acceptance-gates-and-evidence), which also asks for the lifecycle journeys on the Waydroid lane ([#1327](https://github.com/mihazs/lazysh/issues/1327)), and it does not accept [ADR 0001](adr-0001-terminal-runtime.md).

## What this does not establish

- No physical device: real GPU drivers, touch hardware, vendor WebViews, thermal and battery behaviour are accepted risk, not measured.
- No performance or energy figure for the empty surface or the WebView compositing; the measurements are [#1340](https://github.com/mihazs/lazysh/issues/1340).
- The 2026-12-23 classes did not run on Waydroid: its guest refused this host's ADB key, so the Waydroid column above is the 2026-11-26 run.

## Reproducing

The classes run in the `native-android-runtime` job (`bun run test:android`); the session case runs in `native-android-terminal-session`. For the local run: build with `bun run build:android:emulator:terminal-core`, assemble `:app:assembleUniversalDebugAndroidTest`, install both APKs on an owned emulator and run each class with `am instrument`, passing `-e lazyshSoftwareGpu true`, and for the two session classes an [owned SSH fixture](waydroid-lane.md) (`-e lazyshSshFixture`). Give each session class a fresh fixture.
