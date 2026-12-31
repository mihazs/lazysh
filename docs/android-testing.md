# Android instrumentation

The Appium and WebdriverIO device suite (`apps/client/mobile-e2e`) drives the packaged app from outside the process, across the
native layer and the WebView. It is the layer for defects that need system gestures, a real input method or runtime
permission dialogs. See [Write and run Appium tests](how-to/write-and-run-appium-tests.md); it uses the same x86_64 debug APK
as the instrumented tests below and runs on the guest named by `ANDROID_SERIAL`.

## Controlled clock state for owned ntfy acceptance

The dedicated ntfy owner uses the source-pinned API36/default AOSP provisioner,
the attested QEMU process/AVD, and stable local ADB-server, transport, guest boot
and adbd identities. Guest SDK36 and absence of all three fixture packages are
required. This is never an operation on a physical device or an operator-selected
host. System-image field provenance and actual shell command support still need
qualification on the workflow-owned image; source support alone is not execution.

After downloads, APK preparation and trust inspection, before fixture packages or
enrollment state exist, the owner saves the exact automatic-time boolean, disables
and reads it back, then sets OS wall time **once** to freshly sampled host time plus
1000ms using ordinary-shell `cmd alarm set-time`. It does not request root, grant
permissions, change authenticated host timestamps, or retry a failed setup.
An independent Toybox `date +%s%3N` read with host wall/monotonic brackets must put
the entire guest-minus-host interval strictly above zero and at most2000ms.
Both millisecond quantization intervals are included; the readback uncertainty and
monotonic span must each be at most250ms. These are fixed fixture-admission bounds,
not production tolerances or increased acceptance deadlines. Exit0 from the setter
is insufficient: Android16's service deliberately reports success independently
of the native clock setter result.

The original notification callback, future/stale-event checks, replay protection,
durable receipts and native deadlines remain unchanged. Initial readback does not
prove later drift or exact UTC synchronization; a real native pass is still
required. This controlled positive-offset fixture does not qualify arbitrary user
clocks, automatic-time operation, near-expiry delivery, performance or physical
Samsung behavior. Exported receipts contain only closed setup/readback/restoration
states and declared bounds, never raw timestamps or command output.

Cleanup first stops owned children/reverses and removes fixture packages, then
independently verifies package/state absence before restoring and reading back the
original automatic-time boolean. Lost ownership or unestablished teardown blocks
restoration rather than changing time beneath retained high-water state. Primary
acceptance failures and closed cleanup-failure stages remain in the finite failure
receipt; setup/cleanup failure cannot produce a successful acceptance receipt.

The existing `tests/android-ntfy.test.ts` Bun owner covers interval boundaries,
quantization, host discontinuities, unsupported/unchanged readback, ownership,
single-setting policy and teardown/restoration. The actual task remains
`bun run test:android-ntfy`; unit success does not replace its three native cases.
Primary Android16 source: [alarm service](https://android.googlesource.com/platform/frameworks/base/+/99b01a65cc4c104933788b3143285ab6bae65827/apex/jobscheduler/service/java/com/android/server/alarm/AlarmManagerService.java),
[shell permissions](https://android.googlesource.com/platform/frameworks/base/+/99b01a65cc4c104933788b3143285ab6bae65827/packages/Shell/AndroidManifest.xml),
[automatic-time commands](https://android.googlesource.com/platform/frameworks/base/+/99b01a65cc4c104933788b3143285ab6bae65827/services/core/java/com/android/server/timedetector/TimeDetectorShellCommand.java)
and [Toybox date precision](https://android.googlesource.com/platform/external/toybox/+/e21e76d30fa15996188b79affbc25cfd0c13deff/toys/posix/date.c).

## Build SDK

Install `platforms;android-36` and `platforms;android-37.0`. The app and shared push library compile
against 37; other native libraries retain 36. The build
keeps targetSdk 36, minSdk 24, Build Tools 36.0.0, NDK 29.0.14206865 and the API 36
runtime emulator. Compilation against newer APIs does not raise the minimum
device version or opt into newer target-SDK behavior. Existing AGP 9.3.1 and
Gradle 9.6.1 satisfy the [official API 37 compatibility requirements](https://developer.android.com/build/releases/agp-9-3-0-release-notes).
This permits the pending enrollment dependency's [OkHttp 5.5.1 API 37 build requirement](https://github.com/square/okhttp/blob/parent-5.5.1/okhttp/build.gradle.kts)
without suppressing AAR metadata validation or downgrading its AOSP certificate
blocklist fix. This prerequisite does not add enrollment or remote delivery.

## F-Droid push variant

`bun run build:android:fdroid` produces an unsigned ARM64 release APK with the opt-in Rust `fdroid` feature. The feature swaps the Android Google push Gradle project for the UnifiedPush-only `android-unifiedpush` project, so Firebase/GMS stay out of the APK. Remote push offers explicit UnifiedPush registration, private relay enrollment and separately consented event display (see [native device registration](push-registration.md)); local inbox notifications remain independent. Normal Android builds offer UnifiedPush and optional FCM, and iOS retains APNs. This does not establish F-Droid.org inclusion, release signing or automatic delivery.

On the workflow-owned AVD only, `bun run test:android-fdroid` builds the FOSS emulator APK, inspects its actual resolved runtime dependencies and packaged manifest/dex using SDK `apkanalyzer`, then runs the protected native push status case through the bundled WebView, which must report `unifiedpush` as the selected and only available provider. The same case in ordinary instrumentation expects `fcm` and `unifiedpush` available with UnifiedPush selected. It is read-only: it never registers a device or contacts a provider. The real distributor, challenge and event-display flow is the separate owned ntfy case in [UnifiedPush acceptance](unifiedpush-acceptance.md). A missing local KVM device prevents AVD acceptance and must be reported rather than replaced with a desktop mock pass.

`LAZYSH_ANDROID_PUSH_VARIANT=google bunx moon run client:test-android-push-artifact` checks a previously built normal APK. Use `fdroid` for the Google-free variant; optionally set `LAZYSH_ANDROID_PUSH_APK` and `LAZYSH_ANDROID_PUSH_CONFIGURATION=universalReleaseRuntimeClasspath` for the unsigned release artifact. Both variants require the unchanged package/version identity and matching debug/release flag. The retained JSON contains the APK hash and fixed Google dependency/class/manifest booleans, not arbitrary manifest metadata. This verifies the identified Firebase/GMS blocker only; it is not a complete F-Droid licensing/scanner audit.

## Local voice acceptance

`bun run test:android-voice` is an explicit, uncached Linux/emulator-only task (`client:test-android-voice`). It depends on the emulator APK build and runs in the `native-android-auxiliary` job after the QR run. It needs an explicitly selected owned emulator (`ANDROID_SERIAL=emulator-NNNN`) and refuses any other device before running a command.

The owner (`tests/support/androidVoice.ts`) checks the pinned `ggml-tiny.en.bin` (SHA-256 `921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f`, 77,704,715 bytes) and `jfk.wav` (SHA-256 `59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e`) with `.github/scripts/speech-fixtures.sh`, the script `native-linux-runtimes` uses for the same files, so a replaced publisher file fails with the pin to update before the device changes. It pushes them, with the committed LibriSpeech sample `1272-128104-0000.wav` and its `reference.txt` (`packages/parakeet-runtime/tests/fixtures/librispeech`), to `/data/local/tmp/lazysh-voice-<random>` and runs only the two local-voice cases (`NativeWorkspaceTest#ownedWhisperTranscribesAndRemovesModelThroughTheBundledWebView` and `NativeWorkspaceTest#ownedParakeetInstallsTranscribesAndRemovesThroughTheBundledWebView`) with `-PlazyshVoiceAcceptance=true` (results under `outputs/androidTest-results/voice`). The case reads the files as the shell user, like the owned SSH fixture, so no storage permission is involved. The Whisper case:

1. asserts `voice_models` is empty, imports the model through `voice_import_begin`, `voice_import_chunk` and `voice_import_finish` with 1 MiB chunks as the Voice panel does, and asserts the installed id and byte count;
2. calls `voice_transcribe` with the 11-second JFK sample decoded to 16 kHz mono samples and asserts the transcript contains "ask not what your country can do for you";
3. calls `voice_remove_model` and asserts `voice_models` is empty again.

The Parakeet case never stages the 487 MB archive: the app accepts no other URL, path or digest, so it downloads and verifies the pinned archive itself, as the Voice panel does. The case first checks the staged sample against its pinned SHA-256 (`799f78ed4beb4de7ceae3a809262d4ce242394342ccd1d58cef7d49dbc2def46`, 93,680 frames of 16 kHz mono PCM) and the 17-word reference, then:

1. asserts `voice_parakeet_status` reports `available: true` and `installed: false` (a build without the `parakeet-android` feature, such as the F-Droid flavor, fails here with the reported reason);
2. calls `voice_parakeet_install` with a progress channel (the `__CHANNEL__:<id>` form the panel's `Channel` serializes to) and, when it returns, asserts the status is installed, ready and idle;
3. calls `voice_parakeet_transcribe` with the decoded samples and asserts a normalized word error rate (upper-cased words split on anything but ASCII letters and digits, Levenshtein distance over the reference length) of at most 0.10, the limit of the desktop test (`packages/parakeet-runtime/tests/inference.rs`);
4. calls `voice_parakeet_remove` and asserts the status reports `installed: false`.

If the 487 MB publisher download or the ONNX Runtime archives the native build fetches (about 200 MB per ABI) prove flaky in CI, add a restore-only verified cache for them as #1035 did for the Linux archive; this is not done yet because no run on the 4 vCPU runners has timed them.

A failure at any stage cancels an open import, removes the model (Whisper or Parakeet) and deletes the staged directory; a cleanup failure never replaces the first failure. The ordinary `test:android` run excludes both cases because they need the staged files (and, for Parakeet, a 487 MB download). Set `LAZYSH_RUNTIME_FIXTURES` to reuse a download directory.

This runs the real bundled whisper.cpp and sherpa-onnx with ONNX Runtime on an x86_64 emulator. It does not cover ARM64 devices (the arm64 Parakeet runtime runs on an ARM processor only in [the arm64 workflow](voice-parakeet.md#android), not on a phone), the microphone, inference latency, memory or battery use on a phone-class device, a low-storage refusal on a full device, or the Portuguese sample with `ggml-tiny.bin` (Android non-English inference). The Google emulator APK is the only build that carries Parakeet. The parity matrix keeps the Android cells `implemented` until `native-android-auxiliary` is green on `main`.

## Key management through the real UI (#986)

Three cases in the owned SSH parity group (`test:android-ssh-parity`, `NativeWorkspaceTest`) drive the identity panel inside the connection dialog and end at the owned sshd's own log. Expected fingerprints come from the host's `ssh-keygen -l`, never from the app:

- `ownedSshImportsKeyFileThroughDocumentPickerAndLogsIn` taps the panel's real file input and answers the WebView's file-chooser request with a content URI served by the app's `FileProvider` (Espresso-Intents stubs the picker intent; both `ACTION_GET_CONTENT` and `ACTION_OPEN_DOCUMENT` are accepted, and the intent must ask for openable documents). The loaded file is never rendered. Inspect must show the fingerprint `ssh-keygen -l` reports and the authorized public key, must not connect anywhere, and the key it hands over must log in with the accepted fingerprint in the sshd log.
- `ownedSshRefusesPublicKeysBeforeAnyAuthentication` chooses a `.pub` file in the panel (refused locally, no "Use for connection", no connection) and pastes the same text as the connection's private key (host-key review, then the refusal; the sshd log shows no `userauth-request`).
- `ownedSshGeneratesKeyCopiesPublicKeyAndLogsIn` generates an encrypted Ed25519 identity, taps Copy and requires the system `ClipboardManager` to hold exactly the shown public key (a sentinel is set first). The host control channel's `authorize` action then validates that one `ssh-ed25519` line, appends it to the primary sshd's `authorized_keys` and answers with `ssh-keygen -l`'s fingerprint, which must equal the app's; the generated key then logs in.

The touches are real (UiAutomator), because Chromium opens a file chooser only after a trusted gesture and a scripted click is not one. The stub answers the picker request; it does not drive DocumentsUI, so the system picker's own screen is not exercised. The cases need no password fixture. On the shared Waydroid guest they passed on Android 13 x86_64 with a locally built debug APK; the hosted API 36 emulator run is the acceptance run, and the parity matrix rows keep their status until it has passed on `main`.

## Usage views and host usage settings (#5298)

`ownedSshUsageViewsAndHostSettingsThroughRealUi`, in the same owned SSH parity group, connects to an owned OpenSSH whose `PATH` holds the current companion and a stand-in `ai-usagebar`, beside one synthetic Claude transcript. It covers the account window and its report time, manual refresh in both usage views, the unreported and `Unknown` values, recorded context (Claude Code records no window, so window and remaining stay `Unknown`), and the transcript discovery, recorded usage and port scan switches. The control channel's `usage` action changes the report and the transcript and reads back the settings files the host saved. No real provider account or agent is involved. The parity matrix rows keep their status until the hosted run has passed on `main`.

## Owned QR camera acceptance

The owned runtime build explicitly sets `VITE_LAZYSH_QR_CAMERA_TRACE=1`. Only that exact build-time value enables seven fixed console warnings at the real camera continuation boundaries: request, resolved, rejected, stale, attached, play_resolved and play_rejected. Normal builds do not log these markers. They contain no stream identifiers, payloads, device details or exception data, and logger failures are ignored. The `client:build-android-emulator` task declares this input through the process environment. These markers distinguish a pending media request from late stale resolution, actual video attachment and play-promise settlement without wrapping the API, adding observers or changing the original deadlines. They do not establish pixel delivery or successful decoding.

`bun run test:android-qr` is an explicit, uncached Linux/emulator-only task. It depends on the emulator APK build, installs that owned APK, resets only its camera permission before instrumentation, and selects `NativeWorkspaceTest.ownedQrCameraRequiresPermissionAndExplicitPreview`. It does not repeat the ordinary/theme/SSH methods. The ordinary cross-host task excludes this dedicated method. CI invokes QR serially after SSH and keeps the existing runtime deadline and failure collector.

The AVD uses `-camera-back imagefile:<absolute checkout>/apps/client/src-tauri/fixtures/theme-qr-camera-feed.png -camera-front none`, the official image-file camera mode. The separate640×480 camera-feed fixture places an unchanged212×212 decoder control at `(74,134)` on white pixels, centered in the source-supported top-left360×480 crop; its path, hash, actual negative frames and qualified calibration provenance are recorded in [the fixture notes](../apps/client/src-tauri/fixtures/theme-qr-camera.md). The reviewed QR fixture is nonsecret; no developer webcam or physical camera is used. The UI test denies the real AOSP permission sheet, verifies no preview and an enabled image-file fallback control, then explicitly scans again and allows camera use. If permission lifecycle cancels that attempt, it verifies cancellation/no stale preview and requires one new explicit Scan. It does not automatically revive an old access lease or bypass native decoding.

The launch must also end with supported QEMU `-qemu -pidfile <owned PID file>`. Set `LAZYSH_ANDROID_QR_EMULATOR_PID_FILE` to that explicit file; CI forwards its runner-temp path. An emulator-shaped serial or AVD name alone is insufficient. Before any APK install or permission mutation, the helper reads only that nominated live PID's bounded metadata, verifies same-user start identity, SDK QEMU executable, unique matching port/AVD and exact imagefile/front-none arguments, and checks the reviewed PNG's pinned SHA256. No process search, host-camera enumeration or raw argv logging occurs. Missing, replaced, ambiguous or mismatched evidence fails closed. The original identity/source is checked again before every install, permission change, instrumentation dispatch and permission cleanup; losing ownership does not authorize changes on a replacement emulator.

Acceptance requires the expected Rust-decoded preview, unchanged manual draft and preferences without Apply, explicit Cancel preview, detached video, and the successful scan's own native rear-camera unavailable→available observation. Each explicit attempt registers a distinct callback and waits for all rear cameras to be idle before arming; old queued releases cannot satisfy a later attempt. The observer does not open a camera. The real permission controller is discovered from one unambiguous native choice and verified as a system application; subsequent actions retain that owner. Permission cleanup runs after the instrumentation process finishes, remains conditional on pinned emulator ownership, and preserves the original failure. Scoped native JUnit reports live under `app/build/outputs/androidTest-results/qr-camera` and `reports/androidTests/qr-camera`; a successful job without the named non-skipped method is insufficient.

If the unchanged preview wait fails, its native fixture records bounded first/last observations of public video readiness/dimensions, playback/frame counters, track-state counts and finite owned QR status flags, including the first ready-frame observation if one was seen. The diagnostic callback wait is capped by the existing remaining deadline and falls back to fixed unavailable metadata; ActivityScenario dispatch retains framework semantics. Metadata contains no pixels, payloads, track identifiers, arbitrary DOM text or native decode counts, and does not wrap IPC or alter input/stream behavior.

The same existing samples also retain a compact first-attachment projection (readiness, paused state, live-track count and dimensions), bounded sample/frame/readiness maxima, and whether scanning or decoding status was ever observed. Attachment can establish that the stream reached the video before playback became ready; observed scanning follows the production `play()` await. Neither the permission label nor a missing observed milestone proves that `getUserMedia` remains unresolved, and observed decoding status is not a decode-call count. No new polling, media listener, API wrapper or renderer-global state is installed.

To distinguish delivered image geometry from a decode failure, this attested imagefile-camera test attempts one PNG capture within the same observation evaluation that finds a ready frame, at most 500 pixels per side and 192 KiB. A fresh 32-character lowercase hexadecimal runner nonce selects only `cache/lazysh-qr-frame-<nonce>.png` inside the target app. The native test validates the nonce and writes that private file without following links or overwriting another file. The owned host fixture checks pinned emulator ownership again, exports exactly that relative file with `adb exec-out run-as app.lazysh.client cat`, and stores a private `qr-camera/owned-frame-<nonce>.png` report artifact. A QR-specific binary reader stops excess output; the shared 16 KiB text-log cap remains unchanged. No pixel/base64 content is logged, and the exact owned device file is removed before permission cleanup. Export and cleanup failures preserve the original test failure; a missing optional diagnostic never substitutes for the unchanged preview assertion. This artifact is solely the owned synthetic camera source, not a screenshot or physical-camera capture. Offline image inspection/decoding is separate diagnostic evidence, never a replacement for the real UI preview acceptance.

The native fixture reserves the optional capture before that evaluation is dispatched. It rearms only after a bounded, valid combined response certifies that the video was not ready and capture was not attempted. A callback timeout, malformed response, exception or actual attempt permanently consumes the reservation; a late callback only completes its abandoned result holder and cannot start a second capture. Unknown attempt outcomes are reported as null, not false. Combined private responses are size-bounded before JSON parsing, and image data never enters the public observation report. This removes the separate ready-observation→capture-dispatch race; it does not diagnose or repair production canvas, camera or decode behavior.

If the single capture cannot save its frame, its retained report distinguishes unavailable video/context, draw/encode failure, encoded-size limit, native dispatch/callback failure, malformed native result/base64/header/dimensions, and private open/write/close failure. It exposes only fixed stage/reason enums, bounded encoded-character count and callback budget, and an optional bounded numeric OS errno. No exception class/message/cause, path, image or base64 is included. A missing frame remains inconclusive about the camera image until this phase evidence is available; no second capture or fallback is attempted.

Optional host export failures report only a closed finite phase/reason, observed exit code/signal, clamped binary byte count and binary-limit truncation flag. Phases distinguish process startup/completion, size/header/dimension checks, and private artifact directory/write operations. Signals are observed after existing process teardown and do not identify the original failure cause. Metadata never includes stderr, exception messages, paths, nonces or image bytes; malformed reporter input is discarded, and reporter exceptions cannot replace the original operation or acceptance failure. The shared 16 KiB text retention is unchanged. A larger PNG-shaped envelope fixture verifies binary transport/private permissions only, not PNG decoding acceptance.

The dedicated QR Gradle invocation alone sets `android.injected.androidTest.leaveApksInstalledAfterRun=true`, keeping the app and instrumentation APKs present until the host reads the nonce-owned cache file. In pinned AGP9.3.1, the default false configures UTP to uninstall both APKs in its post-suite hook; the [AOSP option documentation](https://android.googlesource.com/platform/tools/base/+/77b69cf85219f333699ba865d83ad999cbd8e077/build-system/gradle-core/src/main/java/com/android/build/gradle/options/BooleanOption.kt) describes this lifecycle. The fixture restores cleanup explicitly after export, exact nonce-file removal and CAMERA revocation: independently ownership-checked uninstall of `app.lazysh.client.test`, then `app.lazysh.client`. Each cleanup is attempted even after another fails, preserving the first failure. This is a source-supported diagnostic-file lifetime repair, not proof of the earlier unretained43-byte response content or a production QR-preview fix. Other Android test tasks retain their existing Gradle behavior.

The fixture tracks the existing 610-second overall budget, including a two-second owned-process teardown allocation for each command. It admits the unchanged full 540-second instrumentation wait only when required camera-permission cleanup, both APK uninstalls and a scheduling margin also fit. Each uninstall reserves five seconds plus its two-second teardown, fourteen extra seconds within the same610-second limit; insufficient setup budget refuses instrumentation before dispatch. Native frame capture is disabled before dispatch when its exact-file removal reserve cannot fit; the nonce remains validated. Optional export receives only the remaining allowance after removal, permission-cleanup and APK-uninstall reserves, and is skipped when none remains. File removal and final permission cleanup recheck ownership and remaining budget, so diagnostics cannot silently extend the deadline or consume required cleanup time. Native UI waits and the production 30-second scan limit are unchanged.

After the discarded preview, the same method cancels an active capture. Camera permission is already granted, so Scan opens the rear camera without a sheet. The instrumentation wraps the page's `HTMLCanvasElement.toBlob` (test-only, restored in cleanup) so the first drawn camera frame is held before it is encoded. This replaces racing the first decode, which the owned feed delivers immediately: while the frame is held the track is live, the rear camera has reported unavailable, nothing reaches native decoding and no preview exists. The method taps `Cancel QR scan` and requires no preview, a detached video, `QR scan stopped.`, the native rear-camera available callback after that attempt's unavailable callback, and a disabled Scan control while the cancelled request still owns the pipeline. It then returns the held frame late and requires the Scan control to be enabled again with still no preview, the manual draft unchanged and preferences unchanged. The wrapper never touches IPC, the stream or the production deadlines. Its page-level sequence was checked in Chromium with the Playwright synthetic camera; the case itself needs the owned emulator and has not run on `main` yet.

The explicit Attachment Photo action is exercised in the owned Mosh attachment case, `NativeWorkspaceTest.ownedMoshUploadsLargeClipboardImageThroughRealUi` (`native-android-runtime`, `bun run test:android-ssh`), because installed Wry asks for the declared `CAMERA` permission before that action opens a camera and answers the file chooser with null when it is denied. The case runs with `CAMERA` ungranted (it fails when the permission is already granted, and clears the app's user-set and user-fixed permission flags so an earlier denial cannot hide the sheet). Over the staged large PNG and its exact destination, it opens the Attachments sources and taps `Photo or camera` with a real finger tap (a WebView file chooser needs a trusted user activation that a scripted click lacks). It denies the real system permission sheet through the same owned discovery as the QR case and requires `CAMERA` to stay denied, no camera to report unavailable during a two-second window (the same availability observation as the QR case), the app to keep the foreground, and the draft (selection, destination, no upload, no error, no chosen file) to be unchanged. It then publishes `theme-qr.png` (the QR case's owned fixture) to MediaStore under a unique `lazysh-attachment-<uuid>.png` name, taps the ordinary `Choose file` input and has `OwnedFileChooser` choose it in the real system chooser (a window from a system package other than `android` and SystemUI). The draft must then show that file, `<name> · <bytes> bytes`, with an empty destination (choosing replaces the staged draft), no upload and no error; the case pastes its own large PNG and exact destination again and its upload of that draft then still succeeds. Cleanup closes any picker still open and deletes the MediaStore row. After the denial it taps `Photo or camera` again, allows the sheet, presses the shutter and Done in the emulator's own camera app and requires the draft to hold that `JPEG_*.jpg` with no upload and no error (this needs the manifest's `IMAGE_CAPTURE` `<queries>` entry; without it Android 11+ opens the file picker instead). It also requires that capture to be a file in the app's external Pictures directory, where each new activity deletes leftover `JPEG_*.jpg` captures; `aNewActivityDeletesLeftoverCaptureFilesOnly` in the same class covers the deletion itself and needs no host fixture. After the recovery stages, the case opens the terminal composer, uploads through its `Attach`, adds `[Image #1]` to `sha256sum ` and sends it; the shell must print the uploaded PNG's digest. The absence checks are bounded observations, not proof over time. The Allow and token stages have not run on `main` yet; until the `native-android-runtime` JUnit report shows the method executed and not skipped, treat this as added, not verified.

Actual hosted execution is reported separately from local Kotlin/Bun checks. DocumentsUI file-picker automation (choosing a file inside the chooser) is deferred to [#1752](https://github.com/mihazs/lazysh/issues/1752); the Attachment Photo permission denial is [#1751](https://github.com/mihazs/lazysh/issues/1751) (slices of [#1521](https://github.com/mihazs/lazysh/issues/1521)). Physical-device camera checks are explicitly skipped at the user's request because no physical devices are available; emulator coverage does not represent physical hardware or roaming acceptance.

Android runtime tests use the application module's standard `src/androidTest/java/` source set, AndroidJUnitRunner, ActivityScenario and Espresso-Web. They are separate from the vault module's local JVM JUnit tests.

The suite retains one shared activity until AndroidJUnitRunner finishes. Destroying the last Tauri activity intentionally exits its native process, which also hosts instrumentation; per-test activity closure would discard test results. The standard runner argument `waitForActivitiesToComplete=false` prevents AndroidJUnitRunner's automatic activity-finisher listener from destroying that shared activity between test methods. Configuration-change recreation remains exercised by the workspace test.

The workspace fixture locates/clicks DOM controls with Espresso-Web, then types through Espresso's native `typeTextIntoFocusedView`. Espresso-Web's JavaScript `webKeys` atom assigns the input value directly, which updates React's value tracker before its synthetic event and can leave controlled form state unchanged. The test checks fixture values and form validity, and reports the exact readiness stage and visible form error without dumping page contents.

Install the Android SDK, JDK 21 and NDK version declared by the application. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME` for your toolchain. Start a dedicated x86_64 emulator and wait until this command returns `1`:

```sh
adb -s emulator-5580 shell getprop sys.boot_completed
```

Run the package-owned task against that specific device:

```sh
ANDROID_SERIAL=emulator-5580 bun run test:android
```

moon first runs `build-android-emulator`, which builds the frontend and x86_64 Tauri debug APK. It then runs Gradle's `connectedUniversalDebugAndroidTest`. The Gradle invocation skips the native Rust task because the preceding Tauri build already produced its libraries; this avoids trying to contact an expired Tauri build-control process from a detached Gradle invocation. Both tasks bypass moon result caching.

The tests cover:

- The bundled Android WebView and real Tauri IPC: creating a fixture host, recreating the activity, and deleting that same uniquely named fixture.
- The actual Kotlin vault plugin with Android Keystore: private ciphertext persistence, plaintext roundtrip, metadata existence, altered authentication-tag refusal, and fixture deletion.
- Refusal of protected writes when strong biometrics are unavailable. Where strong biometrics are enrolled, the test starts a protected write and immediately cancels it, checking that no credential was saved.
- A stored fixture cannot be read by a cancelled operation or while the plugin is backgrounded; a later operation can read it after resume. This checks native cancellation/lifecycle gates without claiming a successful biometric authentication.

The ordinary workspace/vault tests create unique fixture entries without connecting to their placeholder hostname or using existing saved credentials. The separately selected owned SSH UI acceptance below makes a real authenticated connection using only its ephemeral identity. No successful biometric authentication, hardware-backed key protection, SSH roaming, battery use, or physical-device behavior is inferred from these tests.

Reports are generated under `apps/client/src-tauri/gen/android/app/build/reports/androidTests/connected/`. XML results are under the corresponding `build/outputs/androidTest-results/connected/` directory.

The tracked application manifest includes Tauri's paired `DEEP LINK PLUGIN` comment block and the `lazysh` VIEW/DEFAULT/BROWSABLE declaration. Keep that block when reviewing normal Tauri preparation: restoring it to an older tracked manifest can silently remove link routing from a cached incremental APK, because Cargo may not rerun the plugin's manifest updater. The markers let later preparation replace the existing block rather than append another filter. The app's standard `testUniversalDebugUnitTest` task parses the actual canonical XML; the existing first-Activity/warm-intent instrumentation verifies packaged resolution, rejects unrelated schemes, and requires explicit theme review before application. Manifest/package inspection establishes routing declarations, not successful native Activity delivery or authorization.

Use a dedicated AVD rather than a personal device or another developer's AVD. Hardware acceleration is recommended. Software emulation without `/dev/kvm` can take many minutes to complete first-boot package verification; a device visible to adb is not necessarily booted or ready for instrumentation. Gradle property-fetch timeouts or an unknown API level before boot completes are environment failures, not passing runtime tests.

The `native-android-runtime` GitHub Actions job uses an isolated Android 36 AOSP x86_64 AVD with KVM required, a five-minute boot deadline and the explicit `bun run test:android-ssh` task, which first runs the unchanged ordinary Android task. It uploads Gradle instrumentation reports even on failure. The system image is the SDK's `default` AOSP image, avoiding Google application startup work while retaining Android's WebView provider.

The runner is pinned to the [owned emulator action](https://github.com/mihazs/lazysh-android-emulator-runner/commit/a051ec19c021263a3d6deb3683510feee0e372a3). The installer retries the emulator binary or system image only when SDK Manager reports a malformed ZIP, with up to three attempts for each package. The action fails immediately on other installation errors. Android instrumentation runs once. The runtime job sets `unlock-screen` to `false` because `NativeActivityFixture` handles screen readiness and nonsecure keyguard dismissal.

CI also retains `outputs/androidTest-results/system-diagnostics/` in the existing runtime artifact. An owned `adb logcat` collector starts before the Mosh fixture and APK build, includes any boot records still buffered, and filters system errors/warnings and `am_anr` events instead of application/WebView logs. It stops after 30 minutes or when its output reaches 1 MiB; earlier buffer eviction or the cap can leave gaps. Each output file has a 1 MiB limit, with nine fixed files at most. The collector is stopped and reaped on shell exit, before emulator teardown.

On test failure, native `dumpsys activity lastanr`, `lastanr-traces`, `dumpsys cpuinfo` and fixed kernel load/pressure fields are captured before teardown, and so is the last mebibyte of the host adb server's own log (`adb-server-log.txt`, from `${TMPDIR:-/tmp}/adb.<uid>.log`). Each command has a ten-second deadline plus at most two seconds for forced termination. Start/failure load samples and command exit codes distinguish missing, failed or truncated diagnostics; failure snapshots are not necessarily ANR-onset measurements. No root access, permission changes, dialog dismissal, DOM dump or acceptance retry is added. The original first failing test command's exit status remains the job result even when diagnostic collection fails. Android's [ANR guidance](https://developer.android.com/topic/performance/issues/anr) and [AOSP diagnostic implementation](https://android.googlesource.com/platform/frameworks/base/+/29d4a0a5d5ba/services/core/java/com/android/server/wm/ActivityTaskManagerService.java) describe the retained ANR records and traces; command availability and retained trace participants depend on the system image.

The adb server log is what explains an interrupted transport: when `package-exit.json` reports `continuity.comparison.transport: changed` with `boot` and `adbd` unchanged and `reverseLost: true` (the owned `adb reverse` mapping belongs to the old transport and is gone), the server records why it dropped the emulator's connection as `transport.cpp ... emulator-5580: connection terminated: <reason>` (for example `read failed`), with a timestamp that can be compared with the per-test logcat of the same case. A missing or empty file means the server wrote nothing at its default level; `status.txt` then shows `adb-server-log exit=1` or an empty file, and the cause of that interruption stays unproven (issue #947). The log is read, never enabled or raised: no `ADB_TRACE`, adb restart or emulator option is added, because changing them would alter the transport being observed.

Before the collector starts, every shared emulator step runs `.github/scripts/android-await-systemui.sh`, a bounded readiness gate for the hosted emulator's boot-time SystemUI ANR (#379, #352). A slow first boot can leave SystemUI hung in its startup ("Process ... failed to complete startup", an `am_anr` event), after which a "System UI isn't responding" dialog takes window focus and the first native case fails with `windowFocused=false`; `sys.boot_completed` does not show it. The gate watches the events buffer for a SystemUI `am_anr` record and for the SystemUI process through a 20-second quiet window (`LAZYSH_SYSTEMUI_POLLS` polls, 2 seconds apart). On an ANR or a missing process it prints the event, runs `adb reboot` (the emulator process and its AVD stay), waits for a new boot identity and `sys.boot_completed`, and observes again, at most twice (`LAZYSH_SYSTEMUI_REBOOTS`, 150 boot polls each). When SystemUI is still unsettled after the last reboot, or the guest does not come back, the step fails in minutes with `android systemui gate: ... no native case was started` instead of after the first case times out. Test sources, assertions, focus checks and deadlines are unchanged; the one-shot dialog dismissal that follows is kept. The first boot's events are only in the gate's receipt line, because the collector starts after the gate. `tests/android-systemui-gate.test.ts` runs the real script against a fake `adb` (settled boot, one reboot, a late ANR, a stale pre-reboot guest, exhausted reboots, a guest that never returns); whether a reboot actually clears the ANR on the hosted emulator can only be observed in CI, and its recovery rate has not been measured.

The expanded capture executed in PR #97's API36 run (`40251074938`, artifact `12620364277`, head `7d42ca4`). It retained a launcher no-focused-window ANR at 00:53:41.647 UTC, before the Mosh fixture, APK build and first Activity test at 01:00:23.339. The runner logged its synthetic MENU input at 00:53:36.923. This timing supports investigating premature input; separate host/guest clocks and the absent triggering event identity prevent proving that MENU caused the ANR. Native traces include a launcher main thread waiting in `RenderProxy::setStopped` and a RenderThread in emulated graphics synchronization. The ANR report records high guest CPU pressure; that does not establish the underlying host cause. Kernel pressure reads were denied and their nonzero exits retained. Issue #9 tracks the unresolved runtime failure.


## Real system file picker for the QR image fallback (#1752)

`NativeWorkspaceTest.qrImageFallbackChoosesAFileThroughTheRealSystemPicker` covers the ordinary picker branch of the theme QR `Choose PNG or JPEG QR image` input, which no browser or `setInputFiles` test reaches because they bypass Android's chooser. The input has no `capture` attribute, so Wry's `onShowFileChooser` opens the platform picker (Photo Picker or DocumentsUI) and answers the page with the chosen document. The case needs only the emulator and the app, so it is one of the shared cases that `bun run test:android` runs (and `native-android-runtime` through `test:android-ssh`); it is not in that task's `notClass` list.

It publishes the owned `apps/client/src-tauri/fixtures/theme-qr.png` (bundled into the test APK's assets from that directory, one copy of the bytes) to `Pictures/lazysh-owned` through MediaStore under a unique `lazysh-qr-<uuid>.png` name, opens Preferences, Appearance and `Import and share theme`, and taps the enabled file input with a real finger tap (a WebView chooser needs the trusted user activation a scripted click lacks). `OwnedFileChooser` then requires a window from a system package other than `android` and SystemUI, finds the entry by its visible name (a grid entry's content description starts with `<name>, `, a list entry's title is `<name>`; never by resource id, which differs between picker packages and releases), clicks it and requires the picker to close. On API 36 the Photo Picker shows a media grid instead of filenames. The fixture stages its image as the newest tile and confirms the decoded preview. DocumentsUI reopens in the last folder it showed, so when the entry is not in the first view it opens the roots drawer and the newest-first `Recent` root, where a just-published image is listed whatever its folder. The page must then show the natively decoded `QR fixture` preview with the saved preferences unchanged (no Apply); `Cancel preview` discards it and preferences are still unchanged. Cleanup presses Back until no picker remains, closes Preferences and deletes the MediaStore row. Every failure inside the picker carries a bounded outline of its accessibility tree (class, resource id, clickable flag, labels cut to 24 characters) as a suppressed error, which is the diagnostic for recalibrating the selectors if a picker release changes.

Executed on Waydroid (Android 13, AOSP `com.android.documentsui`, window 1080x2400 at density 420, set and restored by the Appium device session) on 2026-11-15. The first attempt failed with the picker outline: it had reopened in a folder (a breadcrumb view) that did not list the fixture, which is why the `Recent` fallback exists. After the fallback was added two runs passed with the method executed and not skipped in the JUnit report. The hosted API 36 Photo Picker case also passed in `main` run 46296066887 (job 141455585334, artifact 15325434899). Its logcat confirms the owned image produced a preview without applying it. In the combined run 46582717899 (job 142439535961, artifact 15465360077), both this case and the attachment `Choose file` case passed. The attachment draft showed the owned 623-byte PNG with no upload or error. The overall runtime job in each run failed separately, so #1752 still awaits a green `main` runtime verdict. Non-English DocumentsUI labels remain unverified.

## Owned SSH through the actual application

`bun run test:android-ssh` builds the existing emulator APK, runs the existing first-Activity theme acceptance and ordinary workspace/vault suite, then starts an explicit Bun-native host fixture and dedicated AndroidJUnit method. The ordinary cross-host `bun run test:android` task retains its existing behavior; only the explicit Linux-owned task adds the SSH gate. Each selection has separate Gradle XML/report directories; the ordinary runner excludes both separately selected methods. No test runs concurrent Gradle instrumentation against the emulator.

`ownedCompanionInstallsThroughRealUi` installs the latest published companion, so the app and the host driver read `api.github.com` from the runner's IP, whose anonymous quota other jobs share. A failure there shows `phase=checkingRelease ... detail=rateLimited` (#3320). The hosted job therefore exports `LAZYSH_COMPANION_RELEASE_TOKEN` (the job's `github.token`): the driver sends it to the API host only, passes it to the case as the `lazyshCompanionReleaseToken` instrumentation argument, and the case sets it in the app process, where the shared publisher adds it as a bearer header to its API requests (never to a redirected asset host). Without the variable every lookup stays anonymous, and the verification chain is unchanged.

The emulator copies the runner's DNS servers into the guest. Some hosted runners sit behind GitHub's egress proxy ([actions/runner-images#15583](https://github.com/actions/runner-images/issues/15583)): their first resolver answers `api.github.com` with `127.0.0.2`, where the proxy listens on the runner but nothing listens inside the guest, so the lookup failed with `detail=connect` (#5638). Every hosted emulator therefore starts with `-dns-server 168.63.129.16`, Azure's resolver, which GitHub also gives Docker containers there. To check a failing run, read the guest's DHCP line in any case's logcat: `DNS servers: /10.0.2.3` alone is expected.

The first-connect "Set up this host" card (#3940) would take terminal rows and probe the host with a second channel mid-case, so the owned SSH cases and the native session driver answer it `Never` for their own saved host before connecting (`PageDriver.declineHostSetupScript`, which writes the same per-host consent the card's `Never` button writes). The card has its own Playwright coverage in `e2e/host-setup-card.spec.ts`.

The explicit host task requires Linux, OpenSSH server/client, GNU timeout, and the existing SDK/JDK/NDK toolchain. The host fixture owns fresh Ed25519 server/client keys, a loopback OpenSSH listener, private HOME/ZDOTDIR/ENV/BASH_ENV and a deterministic interactive `/bin/sh` prompt. It disables user SSH rc hooks and does not read personal client SSH config. One `ANDROID_SERIAL`-specific adb reverse routes the emulator loopback to that listener. Private fixture JSON is staged only inside a newly created mode 0700 shell-owned device directory, with mode 0600 on the file; only its generated UUID path is an instrumentation argument. Key bytes never enter environment variables, command arguments, task hashes or emitted process errors.

`NativeWorkspaceTest.ownedOpenSshConnectsThroughRealUi` uses actual Add host/Save/Connect controls and selects SSH. It pastes the owned identity through Android's clipboard/native Paste key, compares only a boolean for field equality, checks the exact independently generated server fingerprint, and explicitly trusts it. Remember credentials stays off. The test requires the unique real prompt in xterm, sends a split printf challenge through Compose/Send (the draft paste followed by its separate Enter), requires expanded output absent from the echoed input, and waits for the returned prompt. Before disconnecting, the same authenticated session opens the actual Agents board and exercises its keep-awake checkbox through the shipping WebView/Rust/plugin path. It checks default off, explicit opt-in/off against the real Activity Window flag, release while the Activity is stopped, foreground reacquisition, board-unmount release, persisted-choice remount and final off. The test reads `FLAG_KEEP_SCREEN_ON`; it never sets the flag or calls a debug/native IPC replacement. Lifecycle movement uses Android ActivityScenario, and bounded flag observations do not extend existing typing/readiness or job deadlines. Failure cleanup resumes the owned Activity, turns off any checked board control, returns to Terminal and verifies flag release before the original SSH/clipboard cleanup.

The keyboard containment oracle compares all canvas/key/Esc/Tab `DOMRect` edges
against the actual `VisualViewport` double dimensions plus its layout-viewport
offsets, with finite positive geometry required and no rounding or tolerance.
The same small Android-test asset executes in the WebView and the existing Bun
owner's fractional-fit, overflow and offset-clipping cases. Native physical
WebView/IME bounds, the positive terminal row, and expansion after dismissal remain
separate assertions. WebView 133.0.6943.137 ([commit 49ec12c](https://github.com/chromium/chromium/commit/49ec12cc413ffec766028509968b31d7d65fa0b7))
returns [integer inner dimensions](https://github.com/chromium/chromium/blob/49ec12cc413ffec766028509968b31d7d65fa0b7/third_party/blink/renderer/core/frame/local_dom_window.cc#L1471)
but [double visual dimensions and offsets](https://github.com/chromium/chromium/blob/49ec12cc413ffec766028509968b31d7d65fa0b7/third_party/blink/renderer/core/frame/visual_viewport.cc#L444).
The distinction matters on the owned 2.625-density guest: a 412.190px full-width
rectangle exceeds integer innerWidth 412. That comparison alone cannot establish
physical overflow; the oracle uses the actual visible bounds instead.
Actual visual dimensions are retained only as bounded numeric failure metadata;
physical-device behavior remains a separate acceptance requirement.


It then disconnects and deletes its unique host. No fake native bridge, direct SSH/write IPC, JS input-value assignment, credential-vault bypass or production test endpoint is used.

Cleanup clears only the fixture-labeled clipboard and removes only the allocated reverse/device fixture path. SSH descendant retirement is fenced by the original live daemon PID/start identity and revalidated parent identities before recursion, followed by listener shutdown/reaping. Losing original ownership/liveness fails explicitly rather than adopting a later process tree or claiming full cleanup. Remote shell lifetime is additionally capped by the fixture's timeout; original UI readiness/typing budgets remain unchanged, and the runtime job's ceiling is 40 minutes so every guarded case can finish. Failures retain their original result if cleanup also fails. Native Bun tests cover real key authentication/refusal, prompt/challenge behavior, active-shell retirement, private file modes, bounded process deadlines and output omission. The process helper supports foreground fixture tools only; arbitrary background children outliving a reaped leader are unsupported. A native counterexample fails visibly and owns its separate child cleanup; a generic supervisor would be required before supporting daemonizing commands. The app method runs only when explicitly selected by its host task. Ordinary root CI tests exercise the host utility without requiring an emulator/OpenSSH installation. Linux-/proc-specific helper and real-host cases are explicitly skipped on other hosts; platform-independent output-omission checks still run. Explicit SSH acceptance on an unsupported host fails with its Linux requirement rather than silently skipping.

Local SDK/JDK compilation and host tests are separate from actual API36 execution. At implementation time this development host has no connected emulator or KVM device; no local app SSH runtime pass is claimed. Hosted app/WebView results must establish the UI path; they do not imply physical roaming, successful biometric prompts or every mobile SSH workflow.

### Closed SSH control during Mosh uploads (#1523)

`ownedMoshUploadsLargeClipboardImageThroughRealUi` continues after its fresh-upload and no-overwrite stages. The device reaches the owned OpenSSH daemon through `OwnedSshRelay` (the fixture's `port` is the relay port). The case types a shell command in its live Mosh terminal that publishes a receipt (`upload-control`) and waits; `tests/support/androidUploadRecovery.ts` then closes only the app's SSH stream through the server-attributed `closeOwnedServer`, requires the same Mosh shell, UDP daemon and socket afterwards, and releases the shell. The explicit Upload then shows the closed-control error and **Reconnect uploads** with the destination and draft intact. Manual private-key authentication restores the upload connection: the host requires the destination to stay absent until the first reconnection and for 1.5 s after it (the device waits longer), the device shows one tab and the same terminal element, and a separate explicit Upload creates the file (size and SHA-256 are compared on the host with the instrumentation's receipt). A repeated Upload is refused by the existing file, whose inode, size and modification time must not change from the completed upload. The original terminal prints a fresh nonce proof, and the relay listener, owned processes and directory retire with the fixture. The witness is exercised by a real-daemon host test (`owned namespaced SSH upload recovery witness ...`) including its refusal cases.

The physical Galaxy S23+, the system file chooser and the camera are not part of this case (#1521), and the original cause of the Galaxy's SSH loss stays unknown.
## Terminal core inside the app (#2145)

`NativeTerminalCoreTest` runs the real terminal core (`lazysh-terminal-runtime`, libghostty-vt) inside the packaged app, the S1 blocker "the core has never run on Android" of the [migration plan](architecture/terminal-migration-plan.md). The page of the real `MainActivity` makes the renderer's own IPC calls: `save_host`, `connect` (refused once, which records the host key it saw), `trust_host_key`, `terminal_core_open` on a channel, `connect` again on that channel, then `terminal_core_text` until the shell prompt of an owned OpenSSH on the host is a row of the core's screen, `terminal_core_input` with a command, and `terminal_core_text` until that command's output is. The marker is printed only when the command runs, so the typed line never counts, and the WebView never receives the output: only the Rust core holds the rows it reads back. A library built without the `native-terminal` feature fails at `terminal_core_open`. No renderer, surface, keyboard or accessibility service is involved.

`bun run test:android-terminal-core` builds the x86_64 debug APK with the feature (`build:android:emulator:terminal-core`, which needs Zig 0.16.0 and the admitted Ghostty archives: `ZIG`, `ZIG_LOCAL_CACHE_DIR`, `ZIG_GLOBAL_CACHE_DIR` and `ANDROID_NDK_HOME` come from the environment, as the `native-android-terminal-core` job sets them), then `tests/support/androidTerminalCore.ts` starts a key-only OpenSSH fixture, reverses its port to the device, pushes the fixture file that `ownedSshFixture()` reads and runs only that class through Gradle with its own report namespace (`terminal-core-ui`). It passes only when the report holds that one case, passed. The CI job also builds the arm64 APK, which is compiled and linked and never run, and prints the size of each ABI's library in its summary (`.github/scripts/native-lib-size.sh`; [recorded sizes](architecture/terminal-runtime.md#size-of-the-app-library-on-android)). The shared `test:android` run excludes the class, because its APK has no core and its fixture is not started.

On Waydroid, take the shared lane lock (`mkdir /tmp/lazysh-waydroid-lane.lock`, `rmdir` it when done), start the session, `adb connect 192.168.240.112:5555` and run the same command with `ANDROID_SERIAL=192.168.240.112:5555` (`LAZYSH_WAYDROID_SERIAL` names another address); the harness accepts the guest only for this acceptance. No Waydroid run of this case is recorded (see the [lane runbook](architecture/waydroid-lane.md#known-blockers) for what blocks a run now): the evidence is the CI emulator's, which counts once `native-android-terminal-core` has passed on `main`.

## A native terminal session through the real UI (#2390)

`NativeTerminalSessionTest` is the first case that joins the pieces of the native engine on Android: the real page of the real `MainActivity` chooses **Native** in Settings, Terminal and accessibility (the radio is enabled only when the probe passed), adds a host and connects to an owned OpenSSH on the host (the fixture of [the terminal core case](#terminal-core-inside-the-app-2145), reached over `adb reverse`) through the page's own dialogs, trusting the host key as a user's tap does. It then asserts, in this order:

- the page shows the native pane (`.terminal-canvas[data-terminal-surface="native"]`, no `.xterm-screen`) and the core holds the shell's prompt (`terminal_core_text`);
- the surface holds the renderer's drawing of it: `PixelCopy` of the surface (not of the screen) has pixels that are not the pane's background in its first rows and none far below, and the composited screenshot is kept beside it (`native-session-screen-prompt.png`), which is what the transparent WebView ([surface host](architecture/android-native-surface-host.md#contract)) lets a user see;
- a command typed through the surface's own `InputConnection` (`TerminalInputView`, the keyboard side replayed in the process as `NativeTerminalInputTest` does) reaches the shell, its answer is a row of the core's screen and the surface changes;
- `seq 1 150` and a finger drag over the pane (`UiDevice.swipe`) move the core's viewport back through the output and the surface changes with it, and the drag back returns to the same pixels;
- stop and start of the window (`ActivityScenario.moveToState`): the window takes the surface, gives a new generation, and the session is drawn again from the core's state with identical pixels (the cursor is made steady first, `DECSCUSR 2`, so a blink phase cannot differ).

The page is driven with DOM events through a small `window.__lz` helper, not with touch: it is the real UI and not a real finger, and the case says so. It leaves `native-session.json` (the probe's answer, timings, ink counts) and the pictures in `/data/local/tmp/lazysh-evidence/`, which `tests/support/androidTerminalCore.ts` copies into the job's artifact (`native-session-evidence/`).

`bun run test:android-native-session` builds the x86_64 debug APK with the feature and runs only this class; `native-android-terminal-session` is the CI job (not a required check, its own verdict, selected by the Android project, the native terminal's own sources and the terminal runtime in `.github/scripts/native-changes.sh`). The CI emulator has no GPU the shipping policy accepts, so the job passes the instrumentation argument `lazyshSoftwareGpu=true`, which makes the case set the debug-only `LAZYSH_NATIVE_TERMINAL_SOFTWARE_GPU` (see [the GPU policy](architecture/android-native-surface-host.md#the-gpu-policy-and-the-debug-switch-for-the-ci-emulator)); Waydroid runs it without (`LAZYSH_ANDROID_SOFTWARE_GPU=0`). The shared `test:android` run excludes the class.

The same job then runs `NativeProcessRestartTest` ([#1327](https://github.com/mihazs/lazysh/issues/1327)): one `am instrument` per method, so the app's process is gone between them. The first chooses Native, connects and ends with the session open; the second asserts that no surface is held, that Native is still chosen, and connects the saved host with the trusted key to a native session that draws the prompt and answers a command. A live session does not survive its process, so this is a reconnect, not a restore. Run alone on a fresh install, the second method fails at the engine choice.

`NativeTerminalFailureTest` (also run by `native-android-terminal-session`) is the fallback of a native session that fails to start ([#2379](https://github.com/mihazs/lazysh/issues/2379)). The page cannot make the core refuse (Tauri defines `__TAURI_INTERNALS__.invoke` as non-writable), so a debug build on Android carries a JNI switch, `NativeCreateFailure.swap`, that makes `terminal_core_open` return an error; `software-gpu-switch.sh` checks that the release libraries do not have it. With the switch on, the case chooses Native and connects to the owned SSH host, then asserts that the session runs xterm.js (the shell's prompt in `.xterm-rows`, no placed surface, no native pane), that the engine line of Settings and the Terminal engine note (`#terminal-engine-native-failed`) name the failure, and, with the switch off, that choosing Native again places a native surface and clears the note. It does not assert that Auto skips native afterwards: Native is not `autoEligible`, so Auto never picks it (the registry's Vitest cases hold that rule).

After the soft keyboard step it checks the key bar ([#5270](https://github.com/mihazs/lazysh/issues/5270)) with one row of keys and with two, each with the keyboard closed, back from the background, rotated and back, the keyboard open and back from the background with it open: the surface ends at the bar's top (one pixel of rounding), the core's grid is the whole cells of that surface and the remote pty has the same size. It is emulator evidence and does not stand in for a phone.

The case ends with a multiplexer step (B10, the first native arm of the tmux terminal case): tmux started from the session's shell (the job installs the runner's tmux) runs a server and splits a window, the case reads `panes=2` back from the core's text, then attaches the client and asserts what the core holds of its screen: the border between the two panes and tmux's status line on the last row (the owned session uses a compact `[mux] ` prefix so `0:check` fits on a narrow grid). It also records the remote pty's size and the core's, which agree. It does not exercise the app's multiplexer UI (tmux discovery, window controls, Jump To, copy mode and OSC 52 consent), Zellij, Herdr, Mosh or the Appium terminal-io smoke on the native surface: those arms need their fixtures and the app's multiplexer pages driven on a native session, and are not built.

For the separate `NativeWorkspaceTest.ownedTmuxControlsWithNativeEngine` case, a failed run records `Owned native tmux copy buffer receipt` before the host fixture is retired (#4469); the same bounded receipt is retained in `package-exit.json`. The newest private tmux buffer is classified as `absent`, `different` or `exact` (the expected first-pane marker and its newline), or `unavailable` if the probe fails. No buffer text is emitted. An exact receipt proves host copy selection, not delivery of OSC 52 to the guest, and the normal exact clipboard acceptance remains required. The existing reporting-agent prompt and copy receipts (#3307, #3235) are also retained in the same failure artifact; this avoids waiting for the enclosing Actions run to finish before reading them.

When the original shell PID never shows before the engine handback (#3192), the case keeps the core's last rows (`screenTail`), whether the typed marker is among them (`typedMarkerOnScreen`) and whether a second marker sent once through `write_stdin` shows (`probeViaWriteStdinOnScreen`), so a recurrence tells input lost on the way in from output that does not draw. The assertions are unchanged and the output is bounded to 12 rows of 80 characters.

**Not covered:** the pane's size follows the 80 by 24 grid the core opens with, not the pane (A3); the renderer's look is the default theme (A2); rotation, a MiB-scale payload, links, selection and the IME matrix; the first frame of the opaque WebView between the page marking the pane and `place` returning; real GPUs, real touch and the arm64 build that ships.

## Restore after a force-stop (#1639, #1827)

A force-stop cannot happen inside one instrumentation method: the instrumentation runs in the app process, so killing the app kills the test runner. `tests/support/androidForceStopRestore.ts` therefore runs two methods of `NativeWorkspaceTest` in two `am instrument` processes and kills the app from the host between them. It runs in the `native-android-tmux` job (`bun run test:android-tmux`, owned emulator only) against the pinned tmux of that job, and a stock Herdr variant (below) runs in the `native-android-herdr-navigation` job.

1. **Install once.** `:app:installUniversalDebug` and `:app:installUniversalDebugAndroidTest` put both APKs on the emulator. The two instrumentation runs pass the arguments the Gradle task would (`waitForActivitiesToComplete=false`, the owned fixture path), and the host uninstalls both packages at the end.
2. **Phase 1, `ownedTmuxRestoreBeforeForceStop`.** Through the real UI it adds a host whose default multiplexer is the owned tmux session, connects with the fixture key, saves the credential and trusts the host key, then types a unique token into the pane. The pane runs a plain `sleep`, so the pane's tty echoes the token and tmux keeps it on screen. It then waits until the saved workspace intent (a random host UUID) appears in the WebView's `Local Storage` under the app's own data directory, because page memory alone does not survive a kill. A passing phase leaves the host and its open session in place.
3. **Host.** `am force-stop app.lazysh.client`; `pidof` must find no process. The pinned tmux server and both pane processes must be the original ones (their PID and start identity), no tmux client may be attached, and the pane must still show the token.
4. **Phase 2, `ownedTmuxRestoreAfterForceStop`, in a fresh process.** The "Restore previous workspace" offer must show once the saved hosts load, with no terminal and no dialog, and no tmux client may attach during five idle seconds. Only a click on it reconnects: the pane shows its first-window marker and the token, the host sees exactly one client and the same server and panes, no credential dialog appears and the offer is gone. Phase 2 then ends the session and deletes the host.

Each phase counts only when `am instrument -r` reports exactly that method started and passed and the instrumentation finished (`validateInstrumentationRun`); `am` exits 0 whatever the tests did. The raw output of both phases is kept under `app/build/outputs/androidTest-results/force-stop-restore-ui/` and uploaded with the job's artifact. The case belongs to the tmux job's selection and is excluded from the ordinary `test-android` task.

**Stock Herdr variant (#1827).** `ownedHerdrRestoreBeforeForceStop` and `ownedHerdrRestoreAfterForceStop` run through the same runner (`androidForceStopRestoreAcceptance('herdr')`) in the `native-android-herdr-navigation` job, as a second test of the same moon task (`client:test-android-herdr-navigation`) and against the same-run stock Herdr as the two-display navigation case: the three-receiver fixture, whose source display is the focused one. Differences from the tmux case:

- Phase 1 adds a host whose default multiplexer is the owned Herdr session, connects with the saved credential, waits until the source display's marker is on screen (input sent before Herdr has painted is not delivered) and types the unique token with the composer. The receiver records every byte it is sent and echoes none, so the evidence is the host's byte file: phase 1 waits for the host to report that the source receiver holds exactly the token and the composer's Enter, and that one display client is attached. Then it waits for the saved intent (`attached.kind` `herdr`) to reach the WebView's on-disk storage.
- The host counts Herdr display clients from `/proc`: processes whose executable is the fixture's own `herdr` and whose arguments are exactly `--session <name>`. The server (`... server`), an API call (`... pane list`) and another session are not clients. Every host sample also requires the original server and all three receivers (PID and start identity), no byte in the two receivers nobody types into, and nothing in the source receiver but the typed bytes, so a byte the restore itself sent fails the sample.
- After the force-stop the Herdr server and the receivers must be the originals, no client may be attached and the source receiver must hold exactly the typed bytes. Phase 2 shows the offer with no terminal and no dialog, no client appears over five idle seconds, and only a click on it brings back the source marker, exactly one client, the same typed bytes and no credential dialog.

**Zellij variant.** `ownedZellijRestoreBeforeForceStop` and `ownedZellijRestoreAfterForceStop` run through the same runner (`androidForceStopRestoreAcceptance('zellij')`) in the `native-android-zellij` job, as a second test of the same moon task (`client:test-android-zellij`) against the pinned Zellij of that job. The saved host names its default session `owned-zellij` before the fixture exists, so the fixture starts with that fixed name. Phase 1 uses Jump To to switch to the second tab, waits until the terminal shows that tab's marker, types the unique token and waits for the saved intent (`attached.kind` `zellij`) to reach the WebView's on-disk storage. After the force-stop the host checks that the original Zellij server and panes survived with no client attached and that the pane still holds the token. Phase 2 shows the offer with no terminal and no dialog, and only a click on it reattaches the same session on the jumped-to tab with the token and no credential dialog. Like the tmux and Herdr cases, both are excluded from the ordinary `test-android` task.

Limits: this is a force-stop of the app process, not an Android low-memory kill, a swipe from the recents list or a device reboot, and the descriptor is read from the WebView's on-disk storage of the guest's WebView version.

## Debug Activity creation phases

Debug builds emit three fixed `LazyshActivityCreate` messages: `onCreate:enter`,
`onCreate:afterEdgeToEdge` and `onCreate:afterSuper`. They contain no runtime IDs,
saved state, exception text, stack, DOM or user data. The existing per-case native
logcat artifact can distinguish which app-owned creation call returned. Lifecycle
calls, native cover hooks, assertions and deadlines keep their original order.
Missing messages remain inconclusive; these phases do not identify a native lock,
crash cause or a completed recreation.

The standard app JUnit test reads the actual compiled `MainActivity.class` without
loading an Activity. Both debug and release unit-test variants are scheduled in
the Android build job, with AGP's `android.onlyEnableUnitTestForTheTestedBuildType`
set to `false` for that test invocation only: debug requires the fixed logging
operands; release requires their absence. This compiled-class check is separate from the actual API36
recreation acceptance required by #373. The debug diagnostic does not close that
runtime issue or establish the later owned SSH/Herdr acceptance.

For the dedicated owned SSH/Herdr failure report, the existing one-second continuity probe also samples the selected emulator's single `adbd` PID and `/proc/<pid>/stat` start tick under one shared deadline. Only their combined SHA-256 is retained; denied, malformed, missing or oversized reads remain explicitly unavailable/unrecognized/overflow. A changed sample supports daemon replacement; equal samples cannot exclude identity reuse, a transient connection loss, or unrelated listener removal. No host ADB process or listener discovery is performed. The collector reports its observed close offset and Gradle start/end offsets from the same monotonic origin (integer milliseconds, capped at one hour). These are host observation times, not OS termination timestamps or cause attribution. Existing test/collector deadlines and acceptance assertions are unchanged.

The dedicated Herdr invocation alone uses AGP's `android.injected.androidTest.leaveApksInstalledAfterRun=true`: its fixed owned application and instrumentation packages remain installed until the existing bounded failure probe finishes. Pinned AGP otherwise uninstalls them in `afterAll`, and Android removes a package's historical exit records on removal. A bounded exact-ID package-presence snapshot distinguishes absent, unavailable and unrecognized output; presence is not proof of a particular installed binary. Finally cleanup attempts both fixed packages on the selected owned emulator, retaining the original acceptance failure if cleanup also fails. The ordinary SSH/default tasks keep their existing installation lifecycle. This preserves diagnostic opportunity, not a claim that uninstall caused the runtime failure.

The owned-case streaming classifier also reads ActivityManager info messages, retaining only an exact `app.lazysh.client` force-stop prefix within the original START/END window. It maps the reason to finished-instrumentation, start-instrumentation, external-request or other, plus timestamp; caller PID/name, app ID, user ID and raw reason are discarded. These package-scoped records share the existing eight-record/64KiB bounds with fatal records and do not identify an affected PID or authenticate a caller. No matching row means unknown. Android may force-stop a target when instrumentation finishes, so a reported reason can be teardown following an earlier failure rather than its cause.

The owned Herdr case at source 78d9ca1 reached the later remote challenge assertion
after passing the actual docked-IME/native WebView bounds, whole canvas/keys/Esc/Tab
visual containment and post-dismiss terminal expansion checks. This is owned API 36
emulator evidence, not Samsung hardware acceptance or a complete case pass.
While Compose is open, its sheet covers the terminal output and the key row, so the
docked-IME check bounds the sheet, editor, Send and Close controls instead of the
canvas and keys. Send closes the sheet and refocuses xterm, which can reopen the
keyboard; a separate real-xterm browser fixture demonstrates that correct output plus
a later prompt remain in the buffer but cannot both be rendered at one visible row.
The native flow therefore dismisses the refocused keyboard ordinarily and reasserts
xterm focus before the unchanged non-echoable output and later-prompt checks. The
native clipboard paste that follows is checked as literal input without Enter before
an ordinary native Enter returns the prompt. It never injects terminal bytes through
a backend shortcut.

The independent native chooser failure remains observable through the existing
single tap and phone dialog assertion. A passive, case/token-owned observer retains
only finite geometry and trusted/target flags for pointer down/up/click; counts
are capped at 2 with an overflow flag. It records no field values, text or event
objects, changes no event behavior, and removes only its own listeners. Capture
and cleanup failures remain separate from the original assertion.

An asynchronous `UiAutomation.injectInputEvent` returns true even for an event the
InputDispatcher then drops (no window under the point), so "Android accepted" says
nothing about delivery. The transport tap queues DOWN asynchronously and waits for
UP: `Android dispatched the owned transport tap` failing means the dispatcher
refused the tap, and the `InputDispatcher` lines in logcat name the reason. A tap
that passes it but never reaches the activity's window observer went to another
window. `ownedTransportTapReportsADropByTheInputDispatcher` holds that verdict.

Chromium's
[phone popup contract](https://github.com/chromium/chromium/blob/49ec12cc413ffec766028509968b31d7d65fa0b7/content/public/android/java/src/org/chromium/content/browser/input/SelectPopup.java#L137)
does not justify replacing the dialog matcher without an observed cause.


## Foreground Android clipboard (#523)

Explicit terminal Paste actions and attachment image Paste use app-private Android
mobile commands behind the main-window ACL and original native access lease. The
plugin explicitly rejects renderer plugin commands, preventing SDK mobile fallback. It reads only while its current Activity
is resumed and its current WebView is attached, shown and focused. Pause, focus,
document/Activity replacement, app locking and exact-owner cancellation invalidate
the read. No startup reads or clipboard listeners are installed. Other platforms
retain browser clipboard behavior; Android denial never falls back to browser reads.

One supervised provider worker has no queue and a five-second operation budget.
Cancellation signals the provider and closes its descriptor; an uncooperative provider
keeps the slot occupied until it actually exits. This cannot force termination of
arbitrary provider code. Errors contain closed categories, never clipboard contents,
URI strings or provider exception messages. Text uses the existing 64 KiB UTF-8
terminal input budget including bracketed-paste framing, without truncation or Enter.
Images require content URIs, PNG/JPEG signatures, 10 MiB actual stream bounds, at most
8192 pixels per dimension and eight megapixels.

`NativeWorkspaceTest` seeds synthetic ClipData and pastes a literal comment suffix
through the normal toolbar, retaining original native Enter and remote output checks.
Its plain SSH case uses an instrumentation-only UID-restricted synthetic provider
for PNG/JPEG preview, no automatic upload, non-content URI and oversize rejection.
The production APK contains no fixture provider or automation command. Original
deadlines and owned SSH shell lifetime are unchanged. The TS SSH fixture has no SFTP
subsystem/dispatch option; the separate Rust OpenSSH owner supports internal SFTP but
does not share that ForceCommand. This case does not add actual Android upload proof.
Explicit upload remains covered by existing attachment UI and Rust SFTP owners;
packaged Android upload and physical Samsung/SwiftKey behavior remain separate under
#20. Packaged clipboard behavior remains unverified until its owning run completes.

Clipboard admission uses the existing native-consent permit pattern rather than
relying on dispatch FIFO. Tauri 2.12.5 queues mobile commands through the Android
context; Wry 0.57.1 resolves its Activity/WebView when the JNI message is dequeued.
A delayed command therefore cannot establish ownership from whichever context is
current at that later point. Rust issues a private, single-use nonce bound to the
original access lease, request kind and document. Immediately before primary-clip
capture, Kotlin invokes one fixed JNI admission action; it cannot supply a renderer
callback. Cancellation and current-owner lifecycle/rebind events revoke the permit
synchronously. Provider work separately checks that original authority.

A cancelled slot remains occupied until native retirement acknowledges no admitted
worker or completed worker cleanup. Normal native completion retains the original
authority until Rust consumes the response, so closing a watch sender cannot turn
a successful response into cancellation. Late cancellation/retirement for A cannot
affect private permit B. The selector checks cancellation before polling native
dispatch. Regression owners cover cancel-before-admission, rebind before admission,
one-shot replay, original access/deadline, and successful response retirement.
Terminal reads also retire when their tab, connection or terminal context leaves,
including leave-and-return transitions. Browser fallback requires exactly boolean
false from the protected platform probe; malformed results never grant fallback.

At source `e3d3cfa9`, run40956660183/job123742295599 passed actual native literal
clipboard text, no-Enter and retained-focus checks in both owned SSH cases, then
failed the unchanged output-plus-later-prompt assertion. Artifact12936585942 SHA256
`03d5e00764ab93a75328078e94701aa533681824749f0003325b08c2ef336c97`
records an IME window at failure and hide-before-read followed by a later IME show
in both cases. Exact output-stage row geometry was not retained. The real-xterm
browser owner holds the native read and demonstrates that early dismissal can be
undone by delayed refocus; dismissing after completion restores the same visible
output/prompt oracle. The first fixture repair moved its same ordinary
dismissal after literal paste/focus acknowledgement and rechecked focus before its
unchanged native Enter. This was a test-precondition repair, not a production IME
policy change or proof of the precise failed row count. Image preview was not
reached in that run and remains unverified until the next owning runtime result.

At `3cf57504`, run40963042408/job123765068865 passed native text and the original
submission/output/prompt oracle in plain SSH, then failed before image reads because
the helper used `Attachments` while the real navigation caption is `Attach`. The
caption is corrected from the existing App/i18n/browser contract. Herdr stopped at
the earlier visible-literal acknowledgement with an IME window present; its data
does not distinguish clipping from a read failure. Artifact12938407687 SHA256 is
`20d771b4195ab8957d0cc972376d28d1b8a5c244d7f6dc3b0c9d74e8e3f6342b`.

The real Paste button now exposes its existing single-read ownership as `aria-busy`
and is disabled while pending. The native owner waits for client settlement and
focus, dismisses ordinarily, then checks the exact visible literal/no-Enter and
unchanged native Enter/output/prompt assertions. Idle cannot grant a pass, and no
payload or test-only completion API is exposed. Image reads remain unverified until
the case actually reaches them. Existing held-read tests cover current, stale/ABA
and unmounted completions; the isolated real-xterm clipping owner remains intact.

Source contracts: [Tauri mobile dispatch](https://docs.rs/crate/tauri/2.12.5/source/src/plugin/mobile.rs),
[Wry Android main pipe](https://docs.rs/crate/wry/0.57.1/source/src/android/main_pipe.rs).

Clipboard platform metadata is now preflighted after the existing native access
readiness acknowledgement, without reading clipboard data or blocking workspace
readiness. Only an exact boolean for the current access lease is cached. Unknown
or failed metadata fails closed; both Paste controls show localized checking/retry
labels. Retry checks metadata only and requires a new explicit Paste gesture. On
known non-Android and browser routes, text/image browser reads start synchronously
within that gesture, before any await. Android errors never fall back. Held probe,
lease replacement, malformed result, synchronous browser dispatch, and current/stale
read ownership are covered by the existing adapter/control/bootstrap owners.
This preserves the gesture required by WebKit's full DOM-paste access contract; it
is source-supported prevention, not a claim that a macOS runtime failure was seen.

At `4102aa6e`, run40972168595/job123795156355 passed the complete Herdr case
(61.591s), including literal clipboard text/no Enter, native Enter/output/prompt,
persistent-board lifecycle and guarded Chat; its host verified exact receiver bytes
and identity. Plain SSH reached first PNG setup only after its text assertions, then
the standalone instrumentation-provider process failed with
`NoClassDefFoundError: kotlin.jvm.internal.Intrinsics` at
`OwnedClipboardProvider.getType`. Artifact12943245679 SHA256 is
`fc8f378b56d7eb7c0488ab45181e005b855b425a8fa77b95d32cf0a7ee3a3f2a`.
The provider is now framework-only Java to avoid depending on the target app's
Kotlin runtime in its own process; URI/caller/content/size and file retirement checks
are preserved. No image preview was qualified by that aborted run. Host cleanup
reported no failure; the aborted SSH native finally remains unconfirmed. Manual
Android upload remains unexecuted; the next packaged case must qualify image reads.


The existing `test:android-ssh` owner also selects `ownedSshImeTransactionsThroughRealUi` through `LAZYSH_ANDROID_UI_IME=1`, with separate `ssh-ime-ui` reports. This opt-in case uses the current packaged app, ordinary hostkey/authentication UI, a source-bound raw receiver, and the test APK's fixed-operation InputMethodService. It never navigates to the separate Vite IME harness. In the closed `--ime-transactions NONCE` mode, the receiver emits a nonce-bound READY only after raw-mode/pid setup. After that genuine banner, native composing correction, tail extension, two ASCII deletions and an intentional repeat must produce exactly `there\x7f\x7fthe`, followed by seven SwiftKey-shaped transactions (a predictive word typed letter by letter, a gesture word committed whole, Backspace inside the composing region, autocorrect by erasing the previous word and committing its replacement, a Backspace after the toolbar Esc key, a word typed as letter commits and rewritten through a composing region, which is how SwiftKey edits a Chromium editor, and a composing word the keyboard erases whole before it types on, after which Chromium sends no `compositionend`) that must add exactly `owned swipe ten \x7f\x7f\x7f\x7ftan \x1b\x7fweb ls. `; a later current-connection marker must arrive once and a retained old connection must add nothing. Native waits for a distinct nonce-bound DELIVERED banner before the line-break steps; the receiver emits it only after writing and flushing the exact fixed wire stream. An earlier acknowledgement cannot hide later unexpected bytes. Commit return values and remote editor readbacks are not host-delivery acknowledgements: the host independently checks exact receiver bytes and the observed receiver PID/birth/executable hash.

This case requires the owned API36 AOSP emulator and the existing explicit receiver binary admission. It checks normal text/non-password EditorInfo and the absence of `NO_PERSONALIZED_LEARNING`, retaining existing suggestion/autocorrect hints, and logs the exact numeric `inputType` and `imeOptions` the framework gave the editor (`lazysh-ime-editor`) with Private keyboard off and on.

**Keyboard trace (debug builds only).** A debug build of the app wraps the focused terminal editor's `InputConnection` (`ImeTrace`, through the same `onCreateInputConnection` hook as the private keyboard setup) and logs every call the soft keyboard makes under the tag `lazysh-ime-trace`: the call, its offsets and counts, its result, and what `getTextBeforeCursor`, `getTextAfterCursor`, `getSelectedText` and `getExtractedText` returned. Text is never logged, only its length and shape with letters and digits masked (`a`, `0`) and spaces shown as `_`, so a dot, an autospace or a rewrite of a word stays visible. Release builds do not wrap the connection. To capture a SwiftKey session on a phone with the debug APK: `adb logcat -c; adb logcat -s lazysh-ime-trace:D`, type the words and the dot that stall, and compare the calls with the catalogue under "Typing stops until Backspace (#1505): InputConnection catalogue".

After the transactions and line breaks, the same case turns **Private keyboard in the terminal** on through the real Preferences switch (Android only, off by default, never synced) and focuses the terminal again. The shell then restarts the keyboard's input, and the test IME must be given a text editor with the visible-password variation, no suggestions, no autocorrect and `IME_FLAG_NO_PERSONALIZED_LEARNING`. The fixed text `owned-private-NONCE` is committed through that editor; the receiver emits a nonce-bound PRIVATE banner only when the whole earlier wire plus the two line breaks and exactly that text have arrived, and the host byte oracle then requires those exact bytes with nothing extra. Switching the setting off must restore the ordinary editor setup. The setting is applied by the focused terminal editor only (the Chat composer and other fields keep Chromium's setup), through a `onCreateInputConnection` override spliced into the generated `RustWebView` with `WRY_RUSTWEBVIEW_CLASS_EXTENSION` in `.cargo/config.toml`. This proves the setup and exact delivery on an AOSP emulator; it is not SwiftKey, Samsung or Gboard behavior. Fixture admission checks matched APK signers; provider access stays target-UID scoped with a fixed nonce, no arbitrary text arguments and only fixed transaction names. The original default/enabled IME state is restored before ordinary host cleanup; primary and cleanup failures remain distinct. No changed timeout, injected DOM value or replacement terminal wire is used. Local compilation/contracts do not establish native acceptance; physical SwiftKey/Samsung/Rex behavior, Unicode/non-tail edits and full IME parity remain unqualified.

Last, the same case composes CJK text into the **Chat composer** ([#1733](https://github.com/mihazs/lazysh/issues/1733), slice 2 of [#982](https://github.com/mihazs/lazysh/issues/982)). It opens the Transcript view of the same session, taps the empty draft with a real finger and waits for a new remote editor generation. The test APK's input method captures that connection and spells a Japanese kana reading as four `setComposingText` updates (U+306B, U+306B U+307B, U+306B U+307B U+3093 and U+306B U+307B U+3093 U+3054), then replaces it with one `commitText` of the word U+65E5 U+672C U+8A9E. The page must show the reading as the draft while composing (one `compositionstart`, at least two `compositionupdate`, no `compositionend`), and after the commit exactly the word with the caret after it and one `compositionend`: no repeated or dropped composition and no stray reading. The case then taps **Stage in terminal**, shows the terminal composer holding the word once, and uses the terminal's own Send. The receiver acknowledges that stage with a nonce-bound CHAT banner only when the whole earlier wire (including the Private keyboard text) is followed by exactly the word's UTF-8 bytes and one Enter; the host byte oracle then requires those bytes and nothing more, so the reading never reaches the receiver and the word arrives once. The case is backend-neutral: a plain SSH session has no tmux or Herdr destination, so Stage then the terminal Send is the only path from the composer. The desktop native-surface IME belongs to the terminal epic [#1334](https://github.com/mihazs/lazysh/issues/1334). Host checks: `cargo test -p lazysh-agent --example owned_terminal_receiver` (the CHAT stage is acknowledged once, only after the exact bytes), `tests/android-ssh.test.ts` (the byte oracle rejects a leaked reading, a repeated or dropped word and a lost or doubled Enter) and, with `LAZYSH_TEST_SSH_USER_NAMESPACE=1` and the receiver binary, `tests/android-ssh-host.test.ts` (the real receiver over real sshd). The Android part is added to the owned emulator case and has not yet run on `main`.


The existing `test:android-ssh` owner selects the D-pad checkpoint with `LAZYSH_ANDROID_UI_DPAD=1` and separate `ssh-dpad-ui` reports; the generic Android suite excludes its fixture-dependent method. The packaged app authenticates to the owned SSH server, uses normal Preferences → Keyboard and gestures → Toolbar keys and order → Add dpad, and restores that toolbar change afterward. A real native tap sends one Up; a separate trusted MotionEvent stream retains one pointer/downTime from DOWN through held Up, Left, Down, Right and neutral MOVE phases before one UP. No injected DOM events or replacement terminal are used.

The closed test-only receiver mode `DIRECTORY --dpad-pan NONCE` validates a 32-lowercase-hex nonce before output mutation. READY follows raw mode/PID setup. Bounded nonce-bound counts are emitted only after each complete arrow has been written/flushed; progress alone is not a quiescence barrier. Within a single ten-second gesture budget (hosted emulator readbacks take up to 430ms each), native checks the rendered neutral state, allows 240ms to settle, snapshots counts, then verifies no change across another 240ms neutral pause and a 240ms post-UP pause. Native adds the D-pad toolbar preference (restoring it on cleanup) and sends exactly `owned-dpad-NONCE` once through ordinary Compose/Insert without Enter and waits for the real server DELIVERED banner before Disconnect. A fresh private count-only receipt is read using the existing retained-APK/run-as pattern; independent host PID/birth/executable/ancestor checks and final exact raw bytes must match that snapshot. Extra, malformed or reordered bytes remain failures even after an earlier progress/DELIVERED banner. Default silent receiver and IME mode behavior, hard 16KiB bound, private no-overwrite files and original timeouts remain intact. Local compilation/contracts are not actual Android execution, physical-device, keyboard or performance qualification.

The same raw-navigation case has a separately named `verifyPastBottomKeyboardDismiss` checkpoint after D-pad stop snapshots and before its unchanged drain marker. If an earlier D-pad assertion fails, this checkpoint is not reached and must not be counted as passed. It closes the pad normally and keeps the ordinary admitted AOSP LatinIME selected; the one-pixel owned test IME is never enabled or used for visibility. Real native IME insets, positive keyboard height and the resized WebView prove visibility before each attempt. The default-off upward stroke must leave that keyboard visible. After explicit normal-UI opt-in, Preferences is closed and the keyboard is freshly reopened/proved visible before another trusted physical finger-UP stroke (56 CSS pixels, positive wheel/toward bottom) must make the native IME hidden. Settings focus changes cannot satisfy that outcome.

The controlled shell/raw receiver never enables alternate-screen or mouse reporting. Each stroke uses one native DOWN, two monotonic upward MOVE events and one UP, with the original focused/resumed Activity, WebView/document/session retained. A nonce-owned passive capture receipt on the original scroll owner is registered after the app listeners; only bounded counts/trust/contact/retention/focus/direction booleans are read. Within the same five-second stroke budget, each actual DOM MOVE must be received before the next injection, and actual END receipt precedes keyboard outcomes; Window dispatch alone cannot qualify a coalesced or unprocessed move. The default-off editor must remain focused and the enabled editor must actually blur. The passive observer is removed independently without replacing the original failure. Geometry must fit the visible terminal above the real keyboard; insufficient 48-CSS-pixel room refuses admission. Keyboard readiness and each stroke retain the existing five-second bounds. No DOM input setter, fake touch event, keyboard-hide call, IME selection/flags change, new receiver protocol or CI flag is added. The existing final host byte oracle still requires the pre-overscroll stopped counts plus the fixed marker, so delayed extra input also fails. Normal UI restores the opt-in preference and toolbar; CANCEL/window-observer and preference cleanup preserve the primary failure. Named `checkpoint=reached`, `defaultOffVisible=true` and `nativeVerified=true hostByteOracle=pending` observations distinguish the native substage from later host-byte acceptance. Only the native `ssh-dpad-ui` run establishes Android emulator acceptance; local compilation and embedded-source models do not, and neither covers physical devices, other keyboards or performance.
The two packaged raw-input cases explicitly request `ownedReceiverRoot` in the
existing private-TTY SSH fixture. This reuses the protected owned root and private
NSS-home mounts already used by the Herdr fixture; it does not weaken the receiver's
ancestor ownership checks. Other SSH/Mosh/companion callers retain their prior
namespace. The option rejects tool, companion, Mosh, shared-navigation or non-private
TTY combinations before starting a process. The existing host owner includes an
`owned namespaced SSH raw receiver root` negative/positive control selected by
`LAZYSH_TEST_SSH_USER_NAMESPACE=1` and `LAZYSH_TEST_RECEIVER_BIN`: the old root must
reject before receiver output creation, while the owned root must deliver the exact
fixed IME wire through the same source-bound receiver. This host check is not an
Android input or gesture acceptance result.

The existing Linux namespaced-SSH CI selector includes this host control. Its source
image may retain Cargo executable permissions: admission requires an owned regular
non-link file (including Cargo hardlinks), owner execute and no group/other write. The actual
private execution copy remains single-link mode0500 with byte equality and ancestry checks.

### Recorded Conversation through owned SSH

The existing uncached `test:android-ssh` owner selects `ownedRecordedConversationsThroughRealUi` in its separate `recorded-conversation-ui` report namespace. It uses the current source-built host companion from `LAZYSH_TEST_AGENT_BIN`, ordinary packaged-app SSH authentication and small shared synthetic Codex/OpenCode V1/V2 records. The public specification is reused by the Rust reader tests; it is not an official CLI capture. Private official-corpus compatibility evidence is kept separately. After those records it opens eight pages built from `apps/agent/tests/fixtures/interaction-cards` (`tests/support/recordedCards.ts`): Claude waiting on a question and then answered with a proposed plan, a Claude turn with Markdown and collapsed thinking, Codex working, stopped and idle turns, Codex recorded plan and question cards, and OpenCode V1 todos with a multiple-choice question. Each page must render the exact card, status and Markdown text the fixture names. The Linux native GUI suite (`apps/client/native-e2e/ssh.spec.ts`) runs the same records and pages in `native-linux`.

The case requires exact selected messages, real reader overflow, Home/Refresh reading position and draft retention, return to the original terminal, explicit Stage without Send, and a fresh non-echo SSH challenge. Host checks retain the readonly corpus and companion hashes and original cleanup. Ordinary Android tests exclude this fixture-requiring method; its guarded host owner supplies the fixture and requires the exact executed JUnit case without skips. Compilation alone does not qualify this native flow, Android/vendor keyboards, or full platform parity.

## Glass chrome in the WebView (#1723)

Playwright's Chromium and the Linux GUI's WebKitGTK sample the glass material of the dialogs; the Android WebView composites `backdrop-filter` with its own renderer. `NativeWorkspaceTest.webViewCompositesTheGlassMaterialOfItsDialogsOrKeepsTheOpaqueFallback` runs in `native-android-runtime` (through `test-android`) and samples the Workspace tools dialog and Preferences of the real app in its default theme.

For each dialog it reads the computed `backdrop-filter`, the background alpha and whether the WebView can render glass at all (`backdrop-filter` and `color-mix` supported, no reduced transparency, increased contrast or forced colours, and a window wider than 600 CSS px for Preferences, which is an opaque page on a phone). A glass dialog must be translucent and blurred, any other must be opaque and unblurred. It then lays a black and white underlay beneath the dialog, hides the dialog's content so only its own material remains, and measures the device screenshot (`UiAutomation.takeScreenshot` after a committed WebView frame) along a row across the underlay's edge:

- the underlay must show through by what the alpha leaves (255 minus the alpha, within 8 levels), which an opaque dialog shows as none;
- a blurred dialog turns the hard edge into a gradient: it must take at least 15 CSS px to go from 10% to 90% (a blur of `n` px takes about `2.56 n`), a solid one at most 3.

The compositor presents a changed page a frame or two after its frame commit, so the material has to hold in two captures in a row, at least a second after the underlay is laid (a first capture was the page as it was on Waydroid). The case restores the page afterwards. It samples the default theme only; Playwright covers the others.

Run it locally on Waydroid under the shared device lock (`apps/client/mobile-e2e/support/device.ts` `acquireDevice`, which also restores the window size and density) at a phone size (`wm size 1080x2340`, `wm density 420`) and at the guest's own 1920x1080 at 180 dpi: install the x86_64 debug APK and the androidTest APK, then `adb shell am instrument -w -e class app.lazysh.client.NativeWorkspaceTest#webViewCompositesTheGlassMaterialOfItsDialogsOrKeepsTheOpaqueFallback app.lazysh.client.test/androidx.test.runner.AndroidJUnitRunner`. The measured values are logged under the `lazysh-glass` tag. On 2026-11-15 (WebView 153.0.8010.36) the phone showed a translucent, blurred tools sheet (alpha 212, `blur(16px)`, edge 41 CSS px) over an opaque Preferences page, and the wide window showed glass for both (alpha 219, `blur(20px)`, edge 52 and 53 CSS px); a blur or translucency removed after the computed read made the case fail. The CI emulator (software GL, API 36) has its own WebView; its first run is the run of the pull request that added the case.

## Gesture navigation and Samsung One UI (#1380)

The phone gestures (side menu, bottom menu, Agent view switch) start from handles and from swipe bands beside them, whose position comes from the live window insets. Android's own Back and Home gestures are detected from the screen edge, so a swipe that starts at the edge is the system's and the app never sees it. The app therefore does not compete for the edge: on gesture navigation a swipe starts in a band that begins just outside the system zone, `[system inset + 4 dp, system inset + zone width]` (default zone width 40 dp, so about 36 to 76 dp from the edge under the default Back sensitivity, 44 to 84 dp with the widest; Preferences allows 16 to 96 dp). The part of the band below the system inset is never claimed, the swipe must still travel inward past the 4 px slop with the direction lock, and the typing and selection guard still applies. On three-button navigation the system keeps no zone, so the band starts at the edge. The Edge swipes style (advanced) still starts at the physical edge and asks Android to exclude the handle rows. The Android shell reads `WindowInsetsCompat.Type.systemGestures()` and `Type.mandatorySystemGestures()` (and the `navigation_mode` setting as a hint), subtracts the padding the WebView already has, and hands the web layer the part of each system zone that reaches into the viewport: `{left, right, bottom, mandatoryBottom, navigation}` in dp. The web layer asks for it with the `edge_gesture_insets` command at start and hears every change as a `lazysh-gesture-insets` window event.

What each layer proves:

| Layer | Proves | Where |
| --- | --- | --- |
| JVM unit test | Exclusion rows are at most 200 dp, the bottom zone is never thinner than the launcher's swipe-up strip, stay above the bottom gesture zone and inside the window, for every navigation overlay (three buttons, `gestural`, `gestural_wide_back`, `gestural_extra_wide_back`), density and zone width; a zone counts only where it reaches past the padding; the JSON the shell sends | `EdgeGestureBandsTest` |
| Instrumented test | The real WebView keeps the claimed rects within its bounds and releases them; the reported insets are never negative and never exceed the window's own gesture insets (`NativeEdgeGestureExclusionTest`). Under each navigation overlay (`cmd overlay enable-exclusive`, restored in `finally`) the zones are the system's, the Home zone reaches the launcher's swipe-up strip, the claimed bands stay within the view, 200 dp and above the mandatory zone and follow a layout change; the IPC refuses a row over 200 dp or a zone outside 1 to 96 dp; after the activity is recreated the claims and the insets belong to the window in front and Back closes an open page first, 100 cycles (#1435, #1449); the launcher icon, soft keyboard and private keyboard commands run through the page after a recreation, and the file exchange and background session plugins read the activity in front (#1462) | `NativeEdgeGestureExclusionTest`, `NativeGestureNavigationTest` |
| Vitest and Playwright | The band follows the simulated insets (gesture navigation against three buttons, narrow and wide Back sensitivity, zone width): a touch at 0 dp or inside the system inset is ignored, inside the band it fires, beyond the band it is ignored; the typing and selection guard still applies The overlay matrix (`src/test/gestureOverlays.ts`, the geometry written out independently of the engine) tries 0 dp, inside the system zone, both ends of the band, its middle and just beyond it on each edge for every overlay, zone width (16, 40, 96 dp) and gesture style; Escape, the close buttons, the scrim and the opposite swipe close the navigation page and the bottom menu, and a Back handler exists whenever one is open, 100 cycles | `gestureInsets.test.tsx`, `gesture-matrix.spec.ts`, `App.navigation.test.tsx`, `TerminalPane.test.tsx`, `edgeGestures.test.tsx`, `edge-gestures.spec.ts`, `bottom-menu.spec.ts`, `view-swipe.spec.ts`, `side-menu.spec.ts`, `gesture-test.spec.ts` |
| Manual, real device | Home, Recents and Back are not triggered, and the menus open every time | the script below |

The CI emulator image carries `threebutton` and `gestural` but not the wide Back overlays: the instrumented test and the Appium spec (`1380-edge-gestures-beside-android-navigation`) cover those two there. Waydroid covers the wider ones: its Android 13 image carries the AOSP gestural overlays and the Quickstep launcher (see "Waydroid verification" below). Real-device validation on a gesture-navigation Samsung One UI phone is still a required acceptance gate for #1380 and has not been run; record every run in the table at the end.

### Automated run on Waydroid or an emulator with navigation overlays

`bun run test:android-gestures` (moon task `client:test-android-gestures`, `tests/android-gestures.test.ts` with `tests/support/androidGestures.ts`) repeats the manual Waydroid run below as a regression suite. It needs the x86_64 debug APK (`bun run build:android:emulator`; `LAZYSH_ANDROID_APK` overrides the path), `ANDROID_SERIAL` (default `192.168.240.112:5555`) and `LAZYSH_ANDROID_GESTURES=1`, which the moon task sets. Without that variable only the hermetic cases run: the harness against a fake `adb`, the dumpsys parser and the deterministic jitter.

For each navigation overlay the device has (`threebutton`, `gestural_wide_back`, `gestural_extra_wide_back`; an overlay the image lacks is skipped) it switches the overlay with `cmd overlay enable-exclusive`, installs the app, connects an owned `SshFixture` session through the real UI (the guest reaches the host through `adb reverse`) and then:

- reads the zones the shell reports and compares them with the system's own (`EdgeBackGestureHandler` `mEdgeWidthLeft/Right`, `mBottomGestureHeight` from dumpsys);
- injects `LAZYSH_GESTURE_REPS` (default 10) swipes with `adb shell input touchscreen swipe` from the screen edge, inside the system zone, at the start, the middle and the end of the band and beyond it, on the left, right and bottom edges. In the band the page must open (side menu, Agent view, bottom menu), the app must stay in front and the next Back key must close it first; beyond the band nothing opens and the page gets the touch; at the edge and inside the system zone the page sees a `touchcancel` and no gesture of the app starts (the swipe is measured with the bottom menu open, so the system Back it triggers does not leave the app; a swipe up from inside the Home strip is taken by the launcher and is tried three times);
- runs `LAZYSH_GESTURE_CYCLES` (default 100) band swipes (left, bottom, right in turn), each followed by Back, with seeded timing jitter and the activity replaced or reconfigured every tenth cycle in turn by an app restart with "Don't keep activities" (`always_finish_activities`), a navigation overlay switch to another overlay and back (the case behind #1449) and a rotation (the manifest handles it without recreating the activity, so it only moves the zones); Back must close the page and never leave the app (#1435);
- runs `LAZYSH_GESTURE_SWIPES` (default 100) swipes from the left band at the claimed row; every one must open the side menu, and a miss is reported with the touches the page saw (`touchstart`, `touchend`, `touchcancel`), the foreground activity and the matching log lines (#1435, observation 2). `LAZYSH_GESTURE_SWIPES=300` is the run that issue asks for.

The terminal's text input is blurred after the calibration tap: a focused input raises the soft keyboard again when a page opens over it, and the first Back is then the keyboard's, as in any Android app, so a Back that is meant for the page would not reach it.

The run takes the device through `acquireDevice` of `apps/client/mobile-e2e/support/device.ts` (the Appium suite's own module, so the two suites never share the guest): the per-serial advisory lock under `/tmp/lazysh-mobile-e2e-<uid>/`, a journal and the recorded baseline (navigation overlay, window size, density, rotation lock, IME, animation scales, the app's runtime permissions), which it restores on release even when a case fails. It also removes its adb forwards and reverses and uninstalls the app unless the device had it already. `LAZYSH_DEVICE_WAIT_MS` (default 10 minutes) is how long it queues for the lock while an Appium run holds it, and `LAZYSH_E2E_RECOVER=1` restores the journal a dead run left instead of refusing. It is report-only: it has no job in `checks.yml` yet because the CI emulator image has not been shown to carry the overlays; the Appium job of #1412 is where it joins CI.

The bottom system zone is measured from the screen's edge with the system's own `mBottomGestureHeight` (84 px, 32 dp): on this image the launcher takes a swipe up that starts in the bottom 84 px and none above y 2256, although the shell keeps clear of the whole 48 dp strip (`navigation_bar_frame_height`), which is the conservative side. The suite therefore tries the screen edge and half of that height as the system zone, and the band above it.

Recorded run (2026-11-13 and 14, Waydroid Android 13 x86_64, debug build of `main` at `66504270` with #1472, 1080 x 2340 at 420 dpi, injected `input touchscreen swipe`; the page's touches logged over DevTools):

| Overlay | Zones the shell reports | Swipe matrix, 10 per position | 100 band swipes each followed by Back, the activity replaced every tenth cycle (4 restarts, 3 overlay switches, 3 rotations) | Left-band swipes at the claimed row |
| --- | --- | --- | --- | --- |
| `threebutton` | none, band 0 to 40 dp | edge, band start, band end open; beyond the band does not: 120/120 | 100/100 in 2 of 3 runs; 1 run left the app at cycle 16, see #1578 | 300/300 opened, 300 `touchstart`, 0 `touchcancel` |
| `gestural_wide_back` | 32 dp sides, 24 dp bottom | system takes the edge and the zone (3 swipes up on the bottom, the launcher leaves the app), the band opens, beyond it nothing: 166/166 | 100/100 in 2 of 2 runs | 300/300, 0 `touchcancel` |
| `gestural_extra_wide_back` | 40 dp sides, 24 dp bottom | as above: 166/166 | 100/100 in 2 of 2 runs | 300/300, 0 `touchcancel` |

About 715 open and Back cycles in all, one Back that left the app (`threebutton`, cycle 16, not the first cycle after a replacement): the guest log shows the Back handled on the app's main thread in the same millisecond as the first `registerListener` of that page, about 380 ms after the page opened instead of the usual 5 to 10 ms, with `Choreographer: Skipped 47 frames` right before it. That is a Back arriving before the page's native Back listener is registered; see #1578 (related: #1435). Left-band swipes not opening the side menu: 0 in 900. On this guest the WebView renderer sometimes fails to start under host load (`sandboxed_process0 ... start timeout`; a session restart cures it for a while); the suite restarts the app up to three times and prints the count (`rendererRestarts`), which is 0 or 1 in the runs above.

### Waydroid verification

Run on the local Waydroid session (Android 13, x86_64, AOSP SystemUI with the Quickstep launcher) with the debug emulator build and `wm size 1080x2340; wm density 420` (a 411 x 815 dp phone viewport, density 2.625). The app connected over SSH to a throwaway `sshd` on the host (the guest reaches it at 192.168.240.1) with a throwaway key. Swipes are `adb shell input touchscreen swipe` (a real DOWN, MOVEs about 8 ms apart, UP; the system gesture monitors see them as they would a finger). State is read from the page over the WebView DevTools socket (`adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`): the side menu, the bottom menu, the session view and every touch the page received (`touchstart`, `touchend`, `touchcancel`). "Reached the app" counts a `touchstart` in the page; a count below ten means the system took the touch.

Navigation is switched with `cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton` or `...navbar.gestural_wide_back`, then `settings get secure navigation_mode` (0 or 2) and the launcher check `cmd package resolve-activity -a android.intent.action.MAIN -c android.intent.category.HOME` (`com.android.launcher3.uioverrides.QuickstepLauncher`). Gesture style was set in the Preferences UI.

Handle build (before the swipe bands, see the band table below for the final build), ten tries each, every figure is opened (or closed) / tries:

| Navigation | Gesture style | Gesture | Result |
| --- | --- | --- | --- |
| 3-button | Automatic (edge swipes) | Left edge swipe, side menu | 10/10 (4/10 before the slop fix below) |
| 3-button | Automatic (edge swipes) | Bottom edge swipe, bottom menu | 10/10 |
| 3-button | Automatic (edge swipes) | Right edge swipe, Agent view | 10/10 |
| 3-button | Automatic (edge swipes) | Back key closes the side menu / the bottom menu | 10/10, 10/10 |
| 3-button | Handles | Drag the left / bottom / right handle | 10/10, 10/10, 10/10 |
| 3-button | Handles | Tap the left / bottom / right handle | 10/10, 10/10, 10/10 |
| 3-button | Handles | Back key closes the side menu / the bottom menu | 10/10, 10/10 |
| Gesture (`gestural_wide_back`) | Handles | Drag the left / bottom / right handle | 10/10, 10/10, 10/10 |
| Gesture | Handles | Tap the left / bottom / right handle | 10/10, 10/10, 10/10 |
| Gesture | Handles | Back key closes the side menu / the bottom menu | 10/10, 10/10 |
| Gesture | Handles | System Back gesture (edge swipe from x=2) closes the bottom menu / side menu / Agent view | 10/10, 10/10, 10/10 (0/10 before the scrim fix below: the app exited) |
| Gesture | Handles | Tap on the bottom menu scrim closes it | 10/10 |
| Gesture | Edge swipes | Left / right edge swipe at the claimed row | 29/30 (one of the first thirty went to the system), 10/10 |
| Gesture | Edge swipes | Bottom swipe from just above the Home zone | 10/10 |
| Gesture | Edge swipes | Left edge swipe outside the claimed row, bottom menu open | 10/10 taken by the system as Back (menu closed, side menu not opened), the page got `touchstart` then `touchcancel` |
| Gesture | Edge swipes | Swipe up from inside the Home zone (y 2300) | 3/3 taken by the system (the launcher came to the front) |

Swipe bands (the final build, ten tries each unless stated; band geometry as in the introduction, gesture style Automatic, zone width 40 dp). A swipe is `adb shell input touchscreen swipe x y x' y' 200` and `x` is in screen px (2.625 px per dp). "Taken by the system" is measured with the bottom menu open, so the system Back that ends the swipe does not leave the app: the menu closes, the side menu does not open, the app stays in front.

| Navigation | Start of the swipe | Expected | Result |
| --- | --- | --- | --- |
| `gestural_wide_back` (inset 32 dp, band 36 to 76 dp) | left, x=100 / 131 / 195 px (38 / 50 / 74 dp) | side menu opens | 10/10, 10/10, 10/10 |
| | right, x=930 px (57 dp from the right edge) | Agent view opens | 10/10 |
| | bottom, y=2150 px (48 dp above the viewport bottom; the band is 28 to 68 dp) | bottom menu opens | 10/10 |
| | left x=2 px (0.8 dp) and x=60 px (23 dp, inside the inset) | taken by the system | 10/10, 10/10 |
| | right x=1078 px and x=1030 px | taken by the system | 10/10, 10/10 |
| | left x=230 / 262 px (88 / 100 dp, beyond the band), right x=830 px, bottom y=2050 px (86 dp) | nothing opens, the page gets the touch | 10/10 each |
| | up from y=2300 px (inside the Home strip) | taken by the launcher | 3/3 |
| | vertical swipe, tap, selection active, toolbar swipes and taps inside the band | nothing opens; the toolbar still pages (10/10) and its keys still click (10/10); with a selection the band swipe is ignored 5/5 and opens again 5/5 once the selection is cleared | as listed |
| | drag / tap the left, bottom and right handle | menus open | 10/10 each (six rows) |
| | system Back gesture from x=2 closes the bottom menu / the Agent view | menu closed, app kept | 10/10, 10/10 |
| `gestural_extra_wide_back` (inset 40 dp, `mEdgeWidthLeft=105`, band 44 to 84 dp) | left x=120 / 168 / 215 px (46 / 64 / 82 dp) | side menu opens | 10/10 each |
| | right x=900 px, bottom y=2150 px | Agent view / bottom menu opens | 10/10, 10/10 |
| | left x=2 px and x=90 px (34 dp: outside the Wide setting's inset, inside this one), right x=1078 px and x=990 px | taken by the system | 10/10 each |
| | left x=250 / 300 px (95 / 114 dp), right x=830 px, bottom y=2050 px | nothing opens | 10/10 each |
| | zone width 96 dp: left x=350 px (133 dp) / x=400 px (152 dp) | opens / does not | 10/10, 0/5 |
| | zone width 16 dp: left x=150 px (57 dp) / x=190 px (72 dp) | opens / does not | 10/10, 0/5 |
| 3-button (no system zone, band 0 to 40 dp) | left x=2 px (edge) and x=90 px (34 dp), right x=1078 px, bottom y=2205 px | menus open | 10/10 each |
| | left x=150 px (57 dp, beyond the band) | nothing opens | 10/10 |

The same swipe is taken by the system or by the app depending only on the inset the shell reports, which follows the Back sensitivity overlay: the Wide and Extra wide overlays gave `{"left":32,...}` and a 40 dp inset (`mEdgeWidthLeft=84` and `105`), and the band followed with no setting changed. Test gestures (Preferences) printed `Swipe from the swipe area beside the left edge reached the app (194 px)` for x=131 and `Swipe from the left edge was taken by the system` for x=40, with `System zones: left 32 dp, right 32 dp, bottom 24 dp, Home 24 dp`.

Gesture navigation as the system reports it (`dumpsys activity service com.android.systemui/.SystemUIService`, `EdgeBackGestureHandler`): `mIsGesturalModeEnabled=true`, `mEdgeWidthLeft=84`, `mEdgeWidthRight=84` (32 dp), `mBottomGestureHeight=84.0`, `mExcludeRegion=SkRegion()` with the app in Handles mode (no exclusion claimed). `dumpsys window`: `ITYPE_LEFT_GESTURES frame=[0,0][84,2340]`, `ITYPE_RIGHT_GESTURES frame=[996,0][1080,2340]`, `ITYPE_BOTTOM_MANDATORY_GESTURES frame=[0,2256][1080,2340]`, `system_gesture_exclusion_limit_dp=200`, `mSystemGestureExclusion=SkRegion()`. In Edge swipes mode the app claims exactly its rows: `mSystemGestureExclusion=SkRegion((0,1478,63,2003)(1017,1478,1080,2003))` (24 dp wide, 200 dp tall, ending 104 dp above the bottom edge of the viewport). The Quickstep touch region (`dumpsys activity service com.android.launcher3/com.android.quickstep.TouchInteractionService`): `currentTouchableRotations=RectF(0.0, 2214.0, 1080.0, 2340.0)`, `mNavBarGesturalHeight=126`. The app's reported insets (the `lazysh-gesture-insets` event): `{"left":32,"right":32,"bottom":24,"mandatoryBottom":24,"navigation":"gesture"}` (and `bottom: 0` with the keyboard open), `{"left":0,"right":0,"bottom":0,"mandatoryBottom":0,"navigation":"buttons"}` with three buttons. Screenshots from the run: `/tmp/gw-16-3btn-terminal.png`, `gw-17-left-edge-3btn.png`, `gw-20-3btn-bottom-menu-open.png`, `gw-30-3btn-handles.png`, `gw-33-gestural-handles.png`, `gw-37-gestural-handles-fixed.png`, `gw-40-gestural-bottom-menu.png`, `gw-44-gestural-edges-mode.png` (kept on the author's machine, not in the repository).

What the run found, all fixed in this change:

1. **The edge recogniser never saw the swipe (left edge 4/10 on three-button navigation).** The engine waited for 10 CSS px of movement before deciding, but Chrome sends the first `touchmove` once the finger has crossed its own touch slop (8 dp) and that move is the last cancelable one; the following moves are not, and the page scrolls. The failing tries had a cancelable first move at dx 8 to 9 and then only non-cancelable ones. The decision slop is now 4 px (`edgeGestures.ts`), so the first move decides. 10/10 afterwards, on all three edges.
2. **The bottom handle sat inside the Home strip (0/10 on gesture navigation).** The insets report the 32 dp mandatory gesture zone, but the launcher takes any touch that starts in the bottom `navigation_bar_frame_height` (48 dp, `mNavBarGesturalHeight=126`), and the navigation bar window already covers 24 dp of that. The app reported 8 dp, so the handle (and the side rows) were drawn 8 dp above the screen's bottom padding and every drag from it went Home. Swipes began to reach the app at y 2214 (screen px) and above, exactly the launcher region. `EdgeGesturePlugin.kt` now never reports less than that strip when `navigation_mode` is gesture (`EdgeGestureBands.homeZone`, unit-tested); the handle moved up 16 dp and opens the menu 10/10, by drag and by tap.
3. **The system Back gesture exited the app instead of closing the bottom menu.** The bottom menu's scrim closed it on `pointerdown`. The Back gesture's finger lands on the scrim first (the system takes the touch a few milliseconds later), so the menu was already closed, the app had no Back handler registered any more and Back left the app (the logcat shows `Tauri/Plugin: app, command: removeListener` one millisecond after the gesture monitor stole the touch). The scrim now closes on `click`, which a touch the system took never produces, like the side menu's scrim.
4. **The left side-menu handle was not wired** now that the side menu (#1360) is on `main`: `App.tsx` renders `<GestureHandle edge="left" gesture="leftMenu">` while the menu is closed and the left swipe is enabled.

Left unverified on Waydroid, to be run on the real One UI phone below: One UI's own gesture hint strip, Back gesture sensitivity, the Edge panel and Samsung's gesture area (Quickstep's 48 dp region is the AOSP value; One UI's launcher may use another), a physical finger instead of injected events, rotation, the display cutout, predictive back animations, and `systemGestureExclusionRects` being honoured by the Samsung gesture handler. Two observations without a cause: one of thirty left-edge swipes in the Edge swipes style at the claimed row did not open the menu (the page saw `touchstart` then `touchcancel`; twenty more opened it), and twice, right after the activity was recreated by switching the navigation overlay and reconnecting, the first Back key after opening the side menu left the app instead of closing the menu (the app then showed its start page; it did not recur in the many Back presses before and after, and it is outside the gesture code, which only calls `onBackButtonPress`'s handler).

### Manual One UI script

Use a release or debug build with the gesture style left on **Automatic** (Preferences → Keyboard and gestures → Terminal touch gestures → Gesture style). Connect a session so the bottom bar and the Agent view are available. Repeat the whole script for each Settings → Display → Navigation bar combination:

1. **Swipe gestures** → **Swipe from sides and bottom**, with Back gesture sensitivity at its default, then at its highest.
2. **Swipe gestures** → **Swipe from bottom** only.
3. **Navigation buttons** (three-button navigation). Here **Automatic** must pick edge swipes.

For each combination:

1. Open Preferences → Keyboard and gestures → **Test gestures**. Write down the navigation line, the system zones (left, right, bottom, Home) and whether the diagram draws a red band on every side the system owns. Rotate the phone and write the zones again; they must change with the window. Open the Edge panel handle (if enabled) and note whether the zones change.
2. On that page swipe in from the left edge, the right edge and up from the bottom edge, ten times each. Under gesture navigation the system is expected to take most of these (the page then says so); write down how many of the ten it took on each edge, and whether any of them triggered Back, Home or Recents. That shows which edges the app cannot rely on.
3. Go back to the terminal. Swipe up from the band just above the system's Home zone ten times in a row (close the menu with the grip, Back or a swipe down between attempts). The menu must open all ten times without Home or Recents appearing. Tap **Open bottom menu** (compact action strip, or **Workspace tools**) ten times: it must open every time. No gesture line may be drawn.
4. Swipe left from the right band (just inside the system's Back zone) ten times: the Agent view must open each time without Back firing. Return with a swipe from the middle of the screen to the right, or the Terminal button.
5. Swipe bands, with the gesture style on **Automatic**. Read the system zones from **Test gestures** (say 32 dp left and right, 24 dp bottom). Swipe inward, ten times each, from just beyond the zone (zone + 8 dp), from the middle of the band (zone + 28 dp) and from the far end of the band (zone + 36 dp, with the default 40 dp width): each opens its menu (left: the side menu, right: the Agent view, bottom: the bottom menu), and none triggers Back or Home. From inside the zone (zone - 4 dp) and from the edge itself the system must take the swipe (Back), never the app; from 20 dp beyond the end of the band nothing happens. Change Back gesture sensitivity and repeat: the band moves with the zone, with no app setting changed. Then raise the zone width in Preferences (up to 96 dp) and check the band follows it. Swipe up the screen's left band, tap in it, and select terminal text next to it: scrolling, taps and selection must keep working.
6. Press Back with the bottom menu open: it must close the menu and stay in the session. Press Back again: normal Back behaviour (nothing is trapped).
7. With the keyboard open, repeat step 3: the swipe band sits above the keyboard and still opens the menu.
8. Switch Gesture style to **Edge swipes (advanced)**. Swipe from the left and right edges low on each edge, and up from just above the Home bar, ten times each. Outside the claimed rows the Back gesture must still work (swipe in from the left edge near the top: Back). Switch to **Off**: the visible buttons are the only way in.
9. Start typing and, while the keyboard is composing a word, swipe from a band: nothing opens. Select text and swipe from a band: nothing opens. Two-finger swipes bound to **Open the bottom menu** or **Switch between the terminal and the Agent view** (Preferences → two-finger swipe bindings) follow the same rule.

Record: device model, One UI version, Android version, navigation mode, back sensitivity, results per step (n/10), and any swipe that triggered Back, Home or Recents. A step passes at 10/10. A failing combination blocks closing #1380.

| Date | Device | One UI / Android | Navigation | Result |
| --- | --- | --- | --- | --- |
| not yet run | | | | |

Known unverified points (Android documents none of them): whether the 200 dp exclusion cap applies per edge or per window, whether a WebView honours exclusion rects set on it for every touch, and what the Edge panel and back-sensitivity settings do to the reported zones. The script records the evidence for each.

## Appium suite in CI (#1412)

The `native-android-appium` job of `checks.yml` runs the Appium and WebdriverIO suite ([ADR 0002](architecture/adr-0002-appium-webdriverio-android-e2e.md))
on the same API 36 x86_64 emulator, runner action and Rust, Gradle and download caches as `native-android-runtime`. It builds the
x86_64 debug APK first (`bun run build:android:emulator`), so the emulator's minutes go to the suite, starts the owned SSH host
and the same-run stock Herdr with the real companion, and runs `bun run test:mobile-e2e:ci` (`moon run client:test-mobile-e2e-ci`).

| Event | Tiers | Jobs |
| --- | --- | --- |
| Pull request | `smoke`, `regression` | `native-android-appium`, only when `native-changes.sh` sets `android_appium`: client, Android, agent, Herdr and `mobile-e2e` paths, and the shared SSH, Herdr and tmux fixtures; documentation alone runs nothing |
| Push to `main` | plus `journeys` | the same job, plus `native-android-appium-quarantine` while a spec carries `@flaky` |
| Nightly (03:41 UTC) | plus `journeys` | the same jobs, and nothing else from `checks.yml` (`client` and `agent` skip it); the nightly has its own concurrency group, so a push to `main` neither cancels it nor waits for it |

- **Selection.** `LAZYSH_E2E_TIERS` (`smoke,regression[,journeys]`), `LAZYSH_E2E_FLAKY` (`exclude` for the gating run, `only` for the
  quarantine run, unset for everything) and `LAZYSH_E2E_SHARD` (`x/y`, one-based) choose what a run covers; `bun run test:mobile-e2e:ci` reads them.
  The gating run never sees a `@flaky` test and the quarantine run sees nothing else.
- **Retries.** `specFileRetries` is 1 when `CI` is set (a fresh session for the failed spec file) and 0 otherwise; Mocha `retries` is always 0.
  A spec file that fails and then passes is written to the job summary under "passed only on retry"; open or update its flaky-test
  issue the same day. A file that fails twice is a failure, not a flake. Emulator boot, adb, ntfy, biometric, D-pad, notification, apt DNS and
  artifact-upload hiccups are handled by this retry and the summary, never by loosening an assertion.
- **Artifacts.** Every run uploads `lazysh-appium-gating-<shard index>` (or `lazysh-appium-quarantine`) for seven days: `reports/junit/`,
  `reports/artifacts/<spec>/<test>/` (native and WebView screenshots and sources, a logcat tail, the Appium log; nothing is captured while a
  key or password is on screen), `reports/wdio-appium.log` and the emulator's system diagnostics.
- **Quarantine.** A `@flaky` test links an issue, runs only in `native-android-appium-quarantine` (`continue-on-error`, so it never decides
  a merge), and is capped at five tests and 14 days ([policy](reference/mobile-e2e-conventions.md#flake-quarantine)). With no tagged spec the job does not start.
- **Sharding.** The job is a matrix over `shard: ['1/2', '2/2']` (`LAZYSH_E2E_SHARD`), because one shard did not finish its 20
  specs in 38 minutes (#3114). The sorted spec files are dealt out in turn (`shardSpecs`), not cut into contiguous halves as `wdio --shard`
  does, which gave shard 1 every slow regression spec and shard 2 the fast smoke specs and ran shard 1 out of its time (#3868). Each shard is its own job with its own
  emulator; list more shards in the matrix (and the job counts in `tests/native-changes.test.ts`) when the wall time grows again. The required check names carry the
  shard, `native-android-appium (1/2)` and `(2/2)` today.
- **Timeout.** 50 minutes, below the ceiling of `native-android-runtime`; a cancelled job retains no verdict. The x86_64 debug APK build takes up to 12.5 minutes of it on a loaded runner,
  before the emulator boots (#3868).

### Promotion to a required check

The job starts **report-only**: it is not a [required check](../CONTRIBUTING.md#required-checks), so a red run is visible but does not block a merge. It becomes required after
20 consecutive concluded runs on `main` are green. Cancelled runs (a busy trunk cancels pending ones) do not count, which is why the nightly exists.
List the latest outcomes of the gating job:

```sh
gh run list --workflow checks.yml --branch main --limit 100 --json databaseId -q '.[].databaseId' |
  while read -r id; do gh run view "$id" --json jobs -q '.jobs[] | select(.name | startswith("native-android-appium (")) | .conclusion | select(. == "success" or . == "failure")'; done | head -20
```

Twenty `success` lines promote it. Adding `native-android-appium (1/2)` and `(2/2)` to the PR driver's required list ([Required checks](../CONTRIBUTING.md#required-checks)) stays a maintainer
action, as for every required check. A failure after promotion is fixed forward or the check is demoted in the same change; it is never
made green by retrying an assertion.

### Run the same thing locally

```sh
export ANDROID_HOME=<sdk> JAVA_HOME=<jdk 21> ANDROID_SERIAL=<serial>
LAZYSH_E2E_APK=<x86_64 debug apk> LAZYSH_E2E_TIERS=smoke,regression,journeys LAZYSH_E2E_FLAKY=exclude bun run test:mobile-e2e:ci
```

## Typing stops until Backspace (#1505): InputConnection catalogue

Typing in the terminal with SwiftKey stopped producing output until Backspace was pressed, and a dot triggered it. The cause
was found on a real Android 13 WebView (Waydroid, x86_64), not in Chromium on a desktop: Blink **ends a composition without
a `compositionend`** when `deleteSurroundingText` removes all of the composing text. The terminal bridge
(`apps/client/src/terminalIme.ts`) stays in its composing state until `compositionend`, and while it is composing it holds back
every `input` event, so each later key went nowhere (the editor kept the text, the terminal got none of it). Backspace as a key
event (`keydown` 8, which SwiftKey sends when it believes the editor is empty) flushed the held text, and the next
`compositionstart` cleared the editor, which is the "Backspace deletes what the terminal never received" the report describes.
The bridge now treats a key 229 or a plain `insertText` with `isComposing === false` while it is composing as the missing end,
finishes the composition from the editor's text and goes on.

Recorded on the guest with a scripted `InputMethodService` that replays fixed `InputConnection` calls against the real
`TerminalPane` loaded from the dev server (`adb reverse`), through the WebView's DevTools socket (raw CDP): what each call
becomes in the DOM.

| InputConnection call | DOM events (Android 13 WebView) |
|---|---|
| `commitText(ch, 1)` | `keydown` 229, `beforeinput`/`input` `insertText`, `keyup` 229 |
| `setComposingRegion(a, b)` | `compositionstart` (empty data) and `compositionupdate` with the text, no key bracket, no input |
| `setComposingText(t, 1)` | `keydown` 229 (`isComposing`), `compositionupdate`, `beforeinput`/`input` `insertCompositionText` |
| `finishComposingText()` | `compositionend` only |
| `commitText(t, 1)` over a composing region | the `insertCompositionText` pair, then `compositionend` |
| `deleteSurroundingText(n, 0)` | `keydown` 229, `beforeinput`/`input` `deleteContentBackward` (`isComposing` false even while the composition lives) |
| `deleteSurroundingText` over **all** of the composing text | as above, and **no `compositionend`**; the next `keydown` 229 and `insertText` have `isComposing` false |
| `getTextBeforeCursor`, `getExtractedText` | always the textarea's text and caret, equal to the editor at every step recorded |

Replay and fuzz coverage: `apps/client/e2e/terminal-swiftkey.spec.ts` replays three recorded event traces
(`e2e/fixtures/swiftkeyTraces.ts`) and drives Chromium through CDP with the same transactions;
`e2e/terminal-swiftkey-fuzz.spec.ts` runs 1000 seeded sessions (letters, word ends with dots and punctuation, autospace,
autocorrect, Backspace, erased composing words, swipes) and requires the terminal line, the editor and the keyboard's model to be
equal; the emulator case adds a `dropWord` transaction to `OwnedImeService`. Without the fix 4 of the 14 swiftkey specs and the
fuzz fail with a terminal line that stays behind the editor.

**Real SwiftKey traces.** `e2e/fixtures/swiftkeyRealTraces.json` holds the same event tuples recorded while SwiftKey
9.13.18.4 itself typed into the terminal: an x86_64 Android 15 emulator (WebView 124), the debug app's WebView pointed at a
page that mounts `TerminalImeHarness` from the dev server with a `$ ` prompt written first, key taps and swipes injected with
`adb shell input`, and the DOM listeners registered on `window` in the capture phase before the terminal opens. Only
synthetic words were typed. `lazysh-ime-trace` shows how SwiftKey drops a composition: after Backspace has emptied the
editor, the next dot is `setComposingRegion(0, 0)`, `setComposingText("")`, `finishComposingText()`, `commitText(".")`.
Blink starts a composition for the empty region and never ends it. With the fix disabled, 4 of the 8 real traces fail: the
two that erase everything with Backspace (`long`, `eraseall`) lose or skip text, and `suggest` and `swipe` repeat words.
Typing words and a dot without erasing first did not stall. Print the prompt first: xterm.js leaves the editor zero pixels
wide until the cursor has moved, and Blink then keeps the caret at the start of it, so the text arrives reversed.

Run the same probe on a local guest: a scratch IME that executes a fixed script of `InputConnection` calls and logs
`getTextBeforeCursor`/`getExtractedText` (not part of the repository), the Vite dev server for `apps/client` forwarded with
`adb reverse tcp:PORT tcp:PORT`, and a debuggable WebView host driven through its DevTools socket.

Real-phone check, which only the owner can make: install the build with this fix, open a terminal session on a phone whose
keyboard is SwiftKey, type words with spaces and a dot, erase words with Backspace, type again, and confirm that every key
reaches the shell and that the first Backspace after a dot erases exactly one character.

## Sign-in through the tunnel with a fake provider (#1515)

`apps/client/mobile-e2e/specs/journeys/auth-signin-through-the-tunnel.e2e.ts` runs the whole sign-in of [ADR 0004](architecture/adr-0004-sso-localhost-tunnel-and-guest-browser.md) in the packaged debug app against an owned SSH host. It is in the `journeys` tier, so it runs on `main` and nightly, not on every pull request. What each layer proves is in [Sign-in tunnel validation](reference/auth-tunnel-validation.md).

| Case | In the app and on the guest | On the host |
| --- | --- | --- |
| Deny | the banner asks for `localhost:PORT`; no guest socket listens on PORT before or after Deny; the banner goes | the fake CLI prints its authorize URL, gets no callback, gives up with "Timed out waiting for the browser" and writes no result |
| Allow once | nothing listens before the tap; after it the tunnel listens on PORT; tapping the printed link opens the guest browser, which follows the provider's redirect to the guest loopback; back in lazysh the banner says the sign-in finished and the tunnel is closed, and PORT no longer listens | the CLI finishes; the token request carried exactly `http://127.0.0.1:PORT/oauth/callback`, the unchanged redirect URI on the banner's port |

**The fixtures.** `tests/support/auth-signin/fake_idp.py` (authorize and token with PKCE and an exact `redirect_uri` check) and `fake_cli.py` (an `aws sso login` shape: a callback server on all interfaces, a random port, the printed authorize URL) are the same files the Rust whole-sign-in test embeds. The provider listens on host loopback and reaches the guest through `adb reverse --no-rebind`; the CLI runs in the owned `sshd` shell as the person's typed command. `support/authSignin.ts` starts them and reads the guest's listening sockets from `/proc/net/tcp` and `tcp6`; its Bun test (`support/authSignin.test.ts`) completes a sign-in between the two scripts with a plain HTTP client as the browser.

**Limits.** Both cases passed once on an owned AOSP API 36 emulator; no Waydroid run is recorded. It does not cover Mosh (UDP cannot cross `adb reverse`, [#1493](https://github.com/mihazs/lazysh/issues/1493)), a host that denies forwarding (the engine's OpenSSH tests), real `aws sso login` and `gcloud auth login`, or a physical phone; the manual steps are in [Sign-in tunnel validation](reference/auth-tunnel-validation.md#manual-gates-for-real-tools). The link tap assumes the xterm.js renderer's DOM rows. Run it like any Appium spec:

```sh
LAZYSH_E2E_APK=<x86_64 debug apk built by bun run build:android:emulator> LAZYSH_E2E_TIERS=journeys bun run --cwd apps/client mobile-e2e -- --spec mobile-e2e/specs/journeys/auth-signin-through-the-tunnel.e2e.ts
```

## Encrypted sync against an owned WebDAV server (#1540)

`apps/client/mobile-e2e/specs/regression/sync/1540-encrypted-sync-webdav.e2e.ts` drives the real Encrypted sync panel in the
packaged debug app against an owned HTTPS WebDAV server, as part of the [Appium suite](#appium-suite-in-ci-1412). It is the
Android half of the [#17](https://github.com/mihazs/lazysh/issues/17) acceptance; the Rust layer is exercised separately by the
`sync.rs` tests.

| Case | Asserts in the UI | Asserts on the server |
| --- | --- | --- |
| Enroll | the panel reports "Nothing has been uploaded", shows a generated `LAZYSH-SYNC-V1-` recovery key, keeps credentials upload and preview disabled, and after the app is stopped and started again "Show recovery key" shows the same key from the native credential store | no request at all, so nothing was uploaded by enrolling or by restarting |
| Upload, reset, apply | uploading settings reports success; a second install (the app's data cleared) enrolled with the recovery key previews the saved host, applies it, and lists it among the hosts | one `age` scrypt ciphertext for settings and no credentials resource; the bytes contain neither the host's name, address or user, nor the recovery key, nor the app password; exactly one `PUT` in the whole run |
| Trust | the same preview fails with "Cannot fetch encrypted sync data" until the owned root is given, then reaches the server | no request while the root is missing, one `GET` after |

**The server.** `support/webdav.ts` serves what the app sends and nothing else: `GET` and conditional `PUT` of two fixed resource
names behind HTTP Basic, strong ETags, `If-Match` and `If-None-Match: *` preconditions and an 8 MiB limit. It is not a general
WebDAV provider (no `PROPFIND`, locks or collections), so the case does not stand in for a hosted provider. It listens on
`127.0.0.1` with a certificate for that address, issued by a CA generated with `openssl` for the run, and the guest reaches it
through `adb reverse --no-rebind` like the owned SSH hosts. Its own tests (`support/webdav.test.ts`) cover authentication, the
preconditions, the size limit, refusal of a client holding another CA, teardown and the staging helpers.

**The trust.** Production sync requires HTTPS with the web PKI roots, and a private CA is refused. The `client:build-android-emulator`
task builds with the `sync-tls-acceptance` Cargo feature (`sync.rs`). That build adds one root, read from `sync-test-ca.pem` in the
app's private config directory (left through `run-as`), and only for the literal `127.0.0.1`. The test clears the disposable app's
data to remove it. A published build does not
compile the feature, so every real endpoint keeps the web PKI roots. The `sync.rs` test
`an_extra_root_is_trusted_for_the_loopback_literal_only` holds the loopback-only rule, and the third case above shows the app
refusing the same server until it is given the root.

**Limits.** The earlier version was run on a Waydroid guest, but the current test refuses local and shared guests because it clears
app data. Local default runs explicitly report that they skip this case; selecting it directly fails before device setup. It runs only
in the GitHub-hosted API 36 job after attesting the nominated emulator process, and assumes the hosted runner and its emulator are
isolated from other users. This restriction has not yet been exercised on API 36. No physical device, Samsung or other OEM keystore behaviour and
no hosted WebDAV provider were exercised. The credentials category is shown to stay off and unused, but uploading saved credentials
needs a saved vault entry and is not part of this case. Run it like any Appium spec; it needs `openssl` on the host:

```sh
LAZYSH_E2E_APK=<x86_64 debug apk built by bun run build:android:emulator> bun run --cwd apps/client mobile-e2e -- --spec mobile-e2e/specs/regression/sync/1540-encrypted-sync-webdav.e2e.ts
```
