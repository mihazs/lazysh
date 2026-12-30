# Real ntfy encrypted-challenge and event-display acceptance

This opt-in native fixture targets the enrollment and bound-event display
interoperability left unverified by the parser/Keystore tests. It enrolls through
real ntfy, then delivers one finite owned event to one private generic
notification, and a second one while the app has no process and the device is in
deep Doze. It does not establish physical-device, vendor, signed-release or
reboot delivery. Source preparation and compilation alone are not a passing
runtime receipt; observed results must identify their exact checkout and artifacts.

The separate `native-android-ntfy` job owns a fresh API36 emulator and its own
35-minute budget. The original Android runtime job and order are unchanged; its
limit is 40 minutes. Its imagefile camera arguments are used only to reuse the existing
exact emulator-process attestation; this test never opens a camera or physical
device. No app subscription or paid provider account is required.

## Pinned upstream software

[ntfy-provenance.json](../apps/client/src-tauri/fixtures/ntfy-provenance.json)
pins the official ntfy2.34.0 Linux archive and ntfy Android1.25.2 F-Droid release,
their SHA256 digests and the documented Android signing certificate. Both upstream
sources use Apache-2.0. The fixture verifies archive/member type, whole artifact
hashes, APK identity/signature and a complete bounded dex scan for Google/Firebase
components before installation. The existing app artifact oracle independently
checks lazysh's variant-specific native dependency graph. No upstream Go code is authored or
modified; the unmodified official server is an external test dependency.

The pinned F-Droid APK retains an inert Firebase action and notification-icon
metadata for its upstream dummy `android.app.Service` implementation. Only those
exact manifest tag shapes are admitted; Google push classes, components,
permissions and altered declarations remain rejected. This is not a namespace
exemption for executable Firebase code.

The selected distributor uses the connector SDK's supported older Android
protocol compatibility path. This is not a claim that ntfy1.25.2 implements every
AND_3.1.0 feature or enforces the application's VAPID key at registration.

## Ownership and trust

Run `bun run test:android-ntfy` only on the explicitly selected owned Linux/x86_64
emulator. The original task builds the current FOSS native app and native Rust test
fixture through moon/Cargo. CI retains that route and adds an independent Google
variant of the same three native cases. The Google matrix job first builds the
current Google emulator APK with `bun run build:android:emulator`, then invokes
`bun run test:android-ntfy:google`, which fixes `LAZYSH_NTFY_ANDROID_VARIANT=google`.
It deliberately avoids the FOSS build dependency of `test:android-ntfy`: both builds
write `app-universal-debug.apk`, so that dependency would replace the Google APK under test. Only `google` and
`fdroid` are accepted; absent input preserves the FOSS route. The fixture-only CA
requires the matching explicit distribution/provider project and only the original
debug acceptance tasks. Ordinary debug/release artifacts must still exclude it.
Variant-labelled finite receipts retain APK/native-library/source bindings; the
Google app may contain its optional FCM classes, while the pinned ntfy distributor
must remain Firebase-free. A Google result exists only when CI actually executes enrollment, authenticated
notification/replay and cleanup for that source; see
[#810](https://github.com/mihazs/lazysh/issues/810) for the scoped qualification. The existing PID/start identity/UID/executable/AVD,
unique port and imagefile/front-none attestation runs before commands and cleanup.
All three fixture packages must initially be absent; no personal app data is
cleared to make that precondition pass.

The fixture owns loopback TLS listeners, exact no-rebind adb reverse mappings,
private temporary files and foreground child processes. A nonce-bound input file
is transferred over stdin into the debug app's private namespace with mode0600;
credentials never become command-line arguments or WebView inputs. Android reads
it without following a final symlink, checks its owner/type/size/mode and removes
it. Native credential values enter the actual secure dialog's fields; this is
programmatic native-field entry, not a physical keyboard accuracy test.
The transfer creates or secures only the run-as app's same-UID private files
directory, rejects a directory symlink, and cannot overwrite an existing nonce
receipt. Input bytes are erased after both process teardown and writable-stream
settlement, including asynchronous pipe failure; only finite errors are reported.

The native Gradle property `lazyshUnifiedPushAcceptanceCa` is accepted only for
an explicit small debug-task allowlist with the exact selected Google/FOSS provider project. The Google route must supply `lazyshUnifiedPushAcceptanceVariant=google`; absent input retains the FOSS guard. Unknown or mismatched distributions fail closed.
It generates a debug resource overlay containing one owned bounded CA and
Android's `debug-overrides`; the base network policy is preserved. The CA is not
an IPC/preference/environment HTTP override. Enrollment uses its unchanged
production HTTP constructor with certificate and hostname validation enabled.
The unknown-CA case must preserve the fixed redacted production failure; the
owned peer independently observes a rejected TLS handshake and zero HTTP calls.
The generated CA has a distinct subject from its localhost leaf, so both
OpenSSL/curl and the native client can build the intended signed chain. An
optional native Bun preflight, selected with `LAZYSH_NTFY_SERVER_ARCHIVE`, verifies
the pinned official archive and starts its HTTPS server using the actual Rust
fixture configuration without an emulator. Startup failures expose only finite
exit/TLS categories; this preflight does not establish distributor enrollment.
Ntfy trusts its exact owned server certificate through its supported certificate
review UI, after matching the full SHA256 fingerprint. System trust is untouched.

The normal artifact gate checks both the fixture CA filename and decoded XML for
absence. The acceptance APK must contain exactly the owned CA, remain debuggable
and retain the current canonical native library byte-for-byte. Afterward the
fixture rebuilds ordinary debug and release resource artifacts without the
property and checks absence again. That release resource check skips native Rust
release compilation and is not full release-build/runtime proof. The fixture APK
is private test output and is never included in the job's artifacts.

## Actual oracles and limits

The native test opens real ntfy settings, recreates the lazysh Activity and opens
the native credential dialog on the new Activity. It verifies the old Activity was
destroyed and the secure dialog is attached to the live window (#1550), then uses
the ordinary registration and relay code. A test-only relay gate waits
until the Activity is backgrounded before sending its real encrypted challenge.
The SDK must decrypt it and the native state must bind the original device and
generation. The server independently observes an accepted confirmation with an
active exact-generation subscription.

The distributor hands out an endpoint before its stream for the new topic is open
and subscribes with `since=none`, so a challenge published in between is never
delivered. The relay resends an unconfirmed challenge, and the receipt's
`confirmedAfterRedelivery` says whether the confirmation arrived 2 s or more after
the first copy was sent.

The test then recreates the Activity again and opens the separate secure native
display-consent dialog on the live window. It accepts it; consent alone must not
post a notification. The production relay worker, with
a `bound-v3` destination and an owned source capability, sends one finite event
through real ntfy while the Activity is backgrounded. The app must post exactly one
private generic notification on its owned channel, with an immutable own-app intent
and no remote actions, and keep one durable receipt. A replayed event wire must
reach bound admission without replacing that notification or receipt. After the follow-up
below, the app pauses through protected IPC, and native cleanup, removal of its own notification,
retired display consent and authenticated server revocation must complete.

## The tap reaches the originating pane (#2666)

After the inbox tap, the same instrumentation adds an owned OpenSSH host and attaches
its owned tmux session through the real UI. A command typed in that pane runs the
current `lazysh-agent`: it pins a second relay source, reports an agent in its own
pane, flushes the outbox and opens another tmux window. The relay sends that event
through real ntfy. Tapping the posted notification must resolve the owner through the
companion over SSH and select the first pane again, without opening the inbox. The
host needs `sshd`, `tmux` and `bwrap`; the task builds `lazysh-agent`.

The first recorded runs passed on 2026-12-24 with the FOSS and Google debug builds on
an owned API 36 x86_64 emulator. The notification's intent is sent by the
instrumentation, not by a finger on the shade, and no physical phone took part.

Distributor first launch retains the original combined six-second permission/menu
budget. It permits one explicit Allow attempt only on the system controller's
notification prompt naming the pinned ntfy app, then requires its foreground menu.
Failure receipts contain only an enumerated foreground kind and finite control
presence/attempt flags. A separate named native policy case checks the unchanged
deadline and one-attempt admission; both native cases must pass without skips.
Synchronous accessibility queries/clicks may themselves consume time; no retry or
additional wait budget is granted to compensate for that overhead.
Every subsequent fixed native selector label maps to a finite receipt stage;
a source-coverage regression rejects missing mappings. Unknown failure text is
never copied into the receipt. This diagnostic does not scroll, retry a click or
increase any selector deadline.
The Default server preference lookup retains its five-second budget and permits
at most two downward scrolls only on ntfy's verified foreground Settings toolbar
and single preference RecyclerView. It performs no coordinate fallback or click
retry. Its failure receipt retains only surface/list/target flags and scroll count;
the named native policy case checks ownership, deadline and exhausted allowance.
Topic subscription selects the pinned toolbar action resource only after it is
enabled by native validation, within its unchanged five-second lookup budget.

The original encrypted wire is replayed through real ntfy while confirmed and
after pause. The bounded observation requires only one server confirmation and
no restored native authority. Transport acceptance of a replay is not proof that
every replay callback ran, nor a universal exactly-once guarantee. The Activity
background case alone is not Doze or process-death acceptance. After a pause, replayed challenge and event wires
must restore neither enrollment nor the notification; the fixture then disables its
relay destination.

## Delivery without an app process, in Doze (#344)

The first instrumentation removes its own notification and ends with enrollment
and display consent in place, which also ends the app process. The host then
checks that no process and no lazysh notification exist, forces deep Doze
(`dumpsys deviceidle force-idle deep`; AOSP emulator images ship with deep Doze
disabled, so the fixture enables it and restores the original setting), asks the
relay for one more event and waits up to 15 seconds for the notification in
`cmd notification list`. A second instrumentation, in a new process, then checks
that the enrollment survived, that exactly three receipts were admitted, and runs
the authenticated pause and the paused replays described above.

Android ends the instrumented process without setting the package's force-stopped
state, so this stands for a process the system reclaimed, not for **Force stop**
in Settings: Android delivers nothing to a force-stopped app until the user opens
it. Forced Doze on an emulator exercises Android's platform rules only, not a
phone vendor's battery manager, and reboot is not covered. The first recorded
runs passed on 2026-12-23 with the FOSS debug build on an owned API 36 x86_64
emulator, ntfy server 2.34.0 and distributor 1.25.2.

When the original 15-second challenge confirmation fails, the same failure also
retains the closed `challengeDelivery` receipt field. The app counts, in memory
only and never with any value from the message, what became of each pushed message
as `zero`, `one` or `many`: `other` (not a challenge), `error` (private storage
failed), `gate` (registration not current for that instance), `state`, `binding`
(another device, generation or instance), `phase`, `buffered` (arrived before the
subscription answer and replayed afterwards), `busy`, `challenge` (not the awaited
challenge) or `confirming`. Every count `zero` means no message reached the app,
which places the loss at the distributor or the relay's push; a non-zero drop
outcome places it in the app. This observation does not change the deadline,
confirm or retry anything, and a successful run does not execute it.

The receipts also retain `relayStream`, read from the owned ntfy server's log for
UnifiedPush (`up…`) topics only: how many pushed messages it cached (`published`),
how many of those it forwarded to a subscriber (`forwarded`), how many streams
were opened for such a topic (`streamsOpened`), each as `zero`, `one` or `many`,
and whether one was still open (`streamOpen`). `published=many` with
`forwarded=zero` means the distributor held no stream when the relay's copies
arrived; `forwarded` above zero with `distributorHandoff.received=false` places the
loss after ntfy sent the message. A passing receipt records `relayStream` and
`distributorHandoff` too, as the control for both readings.

Framework reports/logcat may contain upstream registration metadata. They remain
in the private temporary directory and are removed during owned cleanup. Only
finite JSON stage/exit/pass/ownership/provenance receipts are uploaded; raw
credential, endpoint, message, private error or screenshot output is excluded.
Cleanup preserves the primary failure and reports a separate finite cleanup
failure. Normal native JUnit/Cargo/Bun checks and independent security review are
required before the PR hook; real hosted native execution is required for a
runtime claim.

Primary references: [UnifiedPush Android specification](https://unifiedpush.org/developers/spec/android/),
[ntfy distributor/self-hosting](https://docs.ntfy.sh/subscribe/phone/#unifiedpush),
[ntfy private server UnifiedPush ACLs](https://docs.ntfy.sh/config/#example-unifiedpush),
[Android debug trust overrides](https://developer.android.com/privacy-and-security/security-config#debug-overrides),
[Android14+ Conscrypt trust store](https://source.android.com/docs/core/ota/modular-system/conscrypt),
and [APK Analyzer resource commands](https://developer.android.com/tools/apkanalyzer).
