# Install and update lazysh

Use the signing status and availability recorded for the particular release.
Actions debug APKs and simulator apps are development artifacts, not production
installation downloads. Pipeline activation and outstanding distribution
requirements are tracked separately in #423 and #424.
The automatic release set includes Android, Linux and Windows applications and
the separate companion CLI targets below. macOS, iOS and watchOS application
packages are deferred and are not included. Companion availability does not enable
those application packages or establish full native parity.

When a verified release is available, use the assets on the repository's
[Releases page](https://github.com/mihazs/lazysh/releases). Check the version,
operating system, architecture and signing channel against `release.json`, then
verify the download using `SHA256SUMS`. Checksums detect corruption; trust the
repository/release identity as well. Never install a file whose checksum differs.

## Remote companion executables

Releases produced after the companion distribution change include raw executable
assets identified in `release.json` as `linux-agent-x64`, `linux-agent-arm64`,
`macos-agent-x64`, `macos-agent-arm64` and `windows-agent-x64`. Linux binaries use
static musl linkage; this does not change the Linux desktop application's runtime
requirements. macOS binaries are built with deployment targets 10.15 for Intel
and 11.0 for ARM64 and checked on matching macOS 15 runners; those build targets
do not establish execution on every older OS release. Windows uses the x64 MSVC
target. Other architectures need a source build until explicitly supported.

Use the matching version, target, size and SHA256 from the same source-bound
release manifest, and check `SHA256SUMS`. Each companion is capped at 64 MiB. On
Unix, mark the verified file executable before running it; downloads do not
preserve executable mode. Install it only on the intended remote account and
ensure `lazysh-agent` is available on its noninteractive SSH PATH for a manual
installation. These artifacts
do not install hooks, enable publishing or change existing companion settings.

Starting with 1.2.0, connect to the intended Linux or macOS account and open
**Agents → Install companion** (or **Update companion**). This action is available
even when the helper is missing; on phones, open Agents through **More**.
The app verifies a stable published release's metadata and sends the host a pin
(version, size and SHA-256); the host downloads that executable itself over HTTPS,
checks it, replaces the managed copy atomically and keeps the previous one. The
phone does not download the companion. A host that cannot reach GitHub gets a
separate **Install through this device** button that uploads it through the
existing SSH connection instead.
It prefers a valid managed executable without changing PATH; an absent managed
installation keeps legacy PATH behavior. Installation never starts automatically
or changes host permissions or hooks. See [companion setup](https://github.com/mihazs/lazysh/blob/main/docs/companion.md) for the
explicit action and uncertain-result semantics.

The companion also has `lazysh-agent update` to check for, install and roll back a release from
the host itself ([reference](reference/companion-update.md)); automatic updates are planned
([#1446](https://github.com/mihazs/lazysh/issues/1446)). A Windows companion
(`lazysh-<version>-windows-agent-x64.exe`) is installed from the app onto a
Windows x64 OpenSSH host through the host route. The host downloads it,
checks its size and SHA-256 against the pin the app verified and runs it as
`update --ensure-managed`. The upload through the phone is not offered for
Windows, and x86 and ARM64 Windows hosts stay unsupported until a companion is
published for them. See [ADR 0003](architecture/adr-0003-host-side-companion-update.md)
and [the release asset contract](release-artifacts.md#companion-assets-are-an-updater-contract).

Mac companion signatures are ad hoc, not Developer ID signatures or notarization.
Do not disable host security policies to run one. Source SHA/version, content
hashes, native executable identity and an owned CLI/database roundtrip are checked
before release staging. Candidate PR checks run the same byte acceptance but
produce no publication receipt. No Apple account is used by these CLI builds.

Published v0.23.0 has no companion binary assets, and earlier versions are not
backfilled. Broader in-app installation coverage is tracked in
[issue #476](https://github.com/mihazs/lazysh/issues/476).

## Android

### Preferred: Obtainium

[Obtainium](https://github.com/ImranR98/Obtainium) installs and tracks APK updates
from release pages. It is the preferred Android installation method for lazysh.
It uses the same GitHub APKs as manual downloads, not a separate signing channel.
This recommendation does not claim that installation or cross-version updates
through Obtainium have been device-tested in this documentation change.

1. Install Obtainium from its [official project](https://github.com/ImranR98/Obtainium#installation).
2. In Obtainium, add the source URL `https://github.com/mihazs/lazysh` using its
   GitHub source. Leave prerelease inclusion **off** for the published release
   channel.
3. Choose **one** APK flavor using the APK/link regular-expression filter
   (wording varies by Obtainium version). Use `lazysh-.*-android-foss-arm64\.apk$`
   for FOSS, or `lazysh-.*-android-google-arm64\.apk$` for Google. These expressions
   match APK asset names and download URLs. Do not use the release-title filter.
4. Before installing, check that the selected release has the intended version,
   ARM64 architecture and flavor. Review its `release.json`, `SHA256SUMS`, release
   notes and signing status. If there is no matching APK, stop and check the
   release; do not install a debug/CI artifact as a fallback.
5. Allow Android's **Install unknown apps** permission for Obtainium when prompted,
   then confirm installation. Restrict that permission when it is no longer
   needed; later updates may require granting it again. Keep normal Android
   package/signature checks and explicit user confirmation.
6. Let Obtainium check that same source for future releases and review updates
   before installing. Keep the chosen flavor and certificate. Back up/export
   important data before an upgrade. A signature mismatch is not fixed safely
   by blindly uninstalling; uninstalling can remove local data and credentials.

The FOSS and Google builds share an application ID and cannot coexist. Switching
flavors can change notification setup and is not a promised compatible migration,
even if Android accepts the certificate. A future F-Droid-signed build is a
separate channel. Do not enable root/silent installers or bypass signature
verification to follow this guide. GitHub API rate limiting may delay Obtainium
checks; wait or follow its [source troubleshooting](https://wiki.obtainium.imranr.dev/sources/)
rather than sharing a repository token in a report.

### Manual APK installation and verification

Use the ARM64 release APK for a compatible Android 7.0/API24 or newer device.
The Google and FOSS builds use the same application ID and cannot coexist.
The FOSS build excludes Firebase/GMS; a compatible UnifiedPush distributor and
self-hosted service are separate setup requirements. It must not be described as
complete remote-notification parity while #344 remains open.

For a manually downloaded APK, save `SHA256SUMS` from the **same release** and
check the exact file before opening it. For example, on Linux use
`sha256sum lazysh-1.4.1-android-foss-arm64.apk`, on macOS use
`shasum -a 256 lazysh-1.4.1-android-foss-arm64.apk`, or in PowerShell use
`Get-FileHash .\lazysh-1.4.1-android-foss-arm64.apk -Algorithm SHA256`.
Replace the example version/flavor with your downloaded file and compare the
complete result with that file's SHA256SUMS entry and release manifest. This
manual comparison is not a claim that Obtainium automatically enforces the
release's SHA256SUMS. A matching hash verifies bytes against the published hash;
it does not independently establish publisher identity or native correctness.

Allow installation from the browser/file manager used to open the APK, install,
then turn that permission off if no longer needed. Future APK updates must have
the same application ID and signing certificate; installing over the existing
app preserves its Android application data. Back up/export important data before
updating. Do not uninstall to resolve a signing mismatch without first exporting
data: uninstalling can remove local data and Keystore credentials.

Official F-Droid releases will be installed/updated through F-Droid after first
inclusion is approved. They are built and signed by F-Droid, independently of
GitHub. Do not assume an F-Droid APK can update a developer-signed GitHub APK or
vice versa. Choose one signing channel and follow its migration instructions.
No F-Droid.org listing or automatic update is claimed at present; see #333/#424.

### Maintainers: a release without the native terminal engine

Both Android APKs published on GitHub (Google and FOSS) carry the native terminal engine, and so do the Linux
deb and AppImage and the Windows NSIS installer; on Linux and Windows Auto still picks xterm.js and Native is an opt-in. If a release must
stop users reaching the engine, build the next one with the kill switch ([#1342](https://github.com/mihazs/lazysh/issues/1342)),
which needs no code change. The release builds then refuse the engine in the client and leave it out of the Android, Linux and Windows apps: Native shows as
disabled ("the native engine is disabled in this build") in Settings, Terminal engine, and every new session runs xterm.js whatever a user chose.

1. Set the repository variable: `gh variable set LAZYSH_NATIVE_TERMINAL --body off --repo mihazs/lazysh`. Only `on` and `off` are accepted; the
   release stops before building on anything else.
2. Optional rehearsal that publishes nothing: `gh workflow run release-artifacts.yml --ref main -f platform=android -f native-terminal=off`
   (the input beats the variable for that run). The android job builds both flavors and fails when an APK does not carry what its flavor and the
   switch call for. For the Linux and Windows packages, use `-f platform=desktop`; the jobs then build without the `native-terminal` feature.
   That run installs nothing. To check the installed Windows app, run
   `gh workflow run windows-surface-probe.yml --ref main -f installer_engine=off`: it builds an unsigned test installer with the switch off,
   installs it on `windows-latest` and asserts that a saved Native choice is shown disabled with that reason while a local shell runs in xterm.js. For macOS, use
   `-f platform=macos`: no macOS package is published, so this builds the release app, uploads nothing and fails when its executable does not
   carry what the switch calls for.
3. Release a version. A release is cut by the Changesets version pull request, so merge a user-facing fragment first, for example
   `fix(terminal): the native terminal engine is switched off in this release`. The release workflow reads the variable.
4. Verify the published APKs before saying the rollback is done: download them with `SHA256SUMS`, check the sums, and for each run
   `bun .github/scripts/apk-engine.ts <apk> google off` and `bun .github/scripts/apk-engine.ts <apk> foss off`. Both must exit 0. The same script with `google on` exits 0
   only for an APK that carries the engine (the surface host's JNI entry points and the renderer's strings in `lib/arm64-v8a/liblazysh_lib.so`).
   No script inspects the Linux deb or AppImage or the Windows installer for the engine: check their sums, run one per platform, and confirm
   Settings, Terminal engine shows Native disabled with that reason.
5. To go back, delete the variable (`gh variable delete LAZYSH_NATIVE_TERMINAL --repo mihazs/lazysh`) and release another version; the next
   release builds the engine again, and the same check with `google on` confirms it.

A macOS source build takes the same switch from the environment: `LAZYSH_NATIVE_TERMINAL=off bun run --cwd apps/client tauri build` (without
`--features native-terminal`). An iOS source build does too, with `tauri ios build`; no iOS package is published. The `terminal-ios` CI job
rehearses it: it builds the simulator app a second time with the switch off and asserts that a session which asks for Native runs in xterm.js
over SSH and that Settings shows Native disabled (`gh workflow run checks --ref main -f areas=terminal_ios`).

The pull request job `native-android-release-core` builds the Google release APK with the switch on and off and runs the same check, so a change to the
release build configuration cannot silently break either side. It is a rehearsal of the build, not of a device: no APK runs anywhere in it.

The release job also holds the Linux binary it packages to the switch, and fails when it carries the wgpu renderer with the switch off or lacks it
with the switch on. A deb and an AppImage built from main with the switch off (the release job's build command, run in an Ubuntu 24.04 container, not
downloaded from a release; commit 40e9628b0, 2026-12-24) showed Native disabled with "the native engine is disabled in this build" and ran a local
shell in xterm.js under Xvfb ([#2411](https://github.com/mihazs/lazysh/issues/2411)).

## Linux

Use the Debian package with your package manager, or make the downloaded
AppImage executable and launch it. Match the machine architecture. Updating
replaces the application binary, not its user configuration directory. Retain
backups; do not delete the configuration directory as an update step. AppImages
may require the distribution's FUSE compatibility package. Desktop WebKit and
other runtime dependencies are checked by the native package/build acceptance.
Both packages carry the `lazysh-agent` companion for this device next to the
application (`/usr/bin/lazysh-agent` in the Debian package); the release check
unpacks each package and requires the published companion, so a fresh install
needs no separate companion install for local sessions.

## Windows

Use the x64 installer and keep the existing application/data location when
updating. An unsigned installer can show an unknown-publisher/SmartScreen warning;
unsigned does not establish publisher identity. Only proceed after independently
verifying the source and checksum. A later signed channel must document its
publisher certificate. Never disable system-wide security protection to install.
The installer also places `lazysh-agent.exe` beside the application, the
published Windows companion byte for byte, which the release acceptance checks after
the install and after the same-version repair.

### Verify the installer checksum

Save `SHA256SUMS` from the **same release** next to the installer; the
same-release rule and what a matching hash does not prove are in
[Manual APK installation and verification](#manual-apk-installation-and-verification).
In PowerShell, from that folder, set `$name` to the installer you downloaded
(`lazysh-<version>-windows-x64.exe`) and run:

```powershell
$name = 'lazysh-1.62.0-windows-x64.exe'
$entry = @(Get-Content .\SHA256SUMS | Where-Object { $_.EndsWith("  $name") })
if ($entry.Count -ne 1) { throw "SHA256SUMS must list $name exactly once" }
$expected = $entry[0].Split(' ')[0]
$actual = (Get-FileHash -LiteralPath ".\$name" -Algorithm SHA256).Hash
if ($actual -eq $expected) { "MATCH: $actual" } else { "MISMATCH: expected $expected, got $actual" }
```

`Get-FileHash` prints upper-case hex and `SHA256SUMS` lower-case; `-eq` ignores
case, so use it instead of comparing by eye. The `throw` means the saved file is
not this release's `SHA256SUMS` or `$name` is misspelled.

A **mismatch** means the file is not the one this release published under that
name: an incomplete or corrupted download, a file or `SHA256SUMS` from a
different version, or a modified installer. Do not run it. Delete it, download
the installer and `SHA256SUMS` again from the same release page and repeat. If
the hashes still differ, do not install; open an issue with the version and both
hashes, and never include a token. A **match** shows the bytes equal the
published hash. The installer is unsigned, so it does not show who published it.

## macOS

Public macOS application packages are currently deferred; use a source build.
macOS companion executables are separate host tools, not a desktop app installer.
The following DMG guidance applies only if a future release explicitly provides
that verified package and its signing status.

Choose Apple Silicon or Intel as appropriate. Open the DMG and copy the app into
Applications, replacing the previous app while preserving its user data. An
ad-hoc signature is not an Apple Developer ID signature or notarization. macOS
may require an explicit per-app approval in Privacy & Security. Do not disable
Gatekeeper globally or remove quarantine recursively from unrelated files.

## iPhone, iPad and Apple Watch

A simulator bundle or unsigned IPA cannot be installed as a normal release.
An exported release-testing IPA is limited to devices included in its valid
Apple provisioning profiles and expires with those profiles/certificates. It is
not an App Store/TestFlight distribution. Use the documented Apple device
installation tools for an authorized device; preserve backups and the existing
application identity when updating. Watch/Live Activity/widget targets require
their own correctly entitled profiles in addition to the main application.

Public iOS distribution requires a separately configured Apple distribution route,
account and review where applicable. No public iOS installation, automatic OTA
installation or physical-device acceptance is claimed before it is executed.

## Current native acceptance status

Active phone terminals use one compact header; tool navigation, the restore prompt
and single-session tab actions remain reachable through More. Expanded tool rows
keep complete buttons and 44px minimum touch targets. Candidate `0e97f0ce` passed
436 phone/desktop browser cases with four existing skips
([client evidence](https://github.com/mihazs/lazysh/actions/runs/41049046930/job/124040257924)).
This is browser layout evidence, not physical Samsung/SwiftKey acceptance. Direct
finger scrolling still needs its separate native Herdr viewport check in #20.

The same candidate passed actual companion Install → Update/reuse through the
packaged API36 x86_64 Android UI and Linux native GUI. Both retained the original
shell and independently verified the installed public 1.1.7 helper's bytes,
version and staging cleanup; Linux also checked unchanged reuse inode identity
([Android](https://github.com/mihazs/lazysh/actions/runs/41049046930/job/124042197045),
[Linux](https://github.com/mihazs/lazysh/actions/runs/41049046930/job/124042197000)).
These flows used a Linux x64 SSH host. They do not qualify a public ARM64 APK's
installer UI, physical Samsung hardware or every desktop/remote-host combination.
Separate OpenSSH lifecycle tests passed on Windows x64 under cmd.exe and Windows
PowerShell using the [v2.44.3 release source](https://github.com/mihazs/lazysh/releases/tag/v2.44.3).
They cover install, reuse, update with the previous executable still running,
rollback, and refusal of tampered and interrupted downloads.
[Windows OpenSSH test results](https://github.com/mihazs/lazysh/actions/runs/48932997513/job/150499813415).

Attachment uploads use SSH even when the terminal uses Mosh. The real owned
Mosh/OpenSSH check passed an image-sized relative-path upload, reproduced a closed
SSH channel while the UDP terminal stayed live, and uploaded successfully through
a fresh verified connection. Direct Mosh sessions also offer **Reconnect uploads**
after a confirmed closed upload connection. Explicit authentication reuses the
original verified saved host, keeps the Mosh terminal and attachment edits, and
requires a separate manual Upload retry. It does not save credentials or restore
other SSH tools. Recovery protocol and cancellation tests passed against owned
Mosh/OpenSSH. At source `2b27ad6f`, the actual Linux native GUI recovery case
passed in 23.804s: explicit reauthentication and a separate upload transferred
462,702 exact bytes, verified the file hash, preserved the existing file on a
duplicate upload, and retained the original Mosh terminal and native identity
([native GUI evidence](https://github.com/mihazs/lazysh/actions/runs/41122854261/job/124297329551)).
This follows the retained `fc14fc82` failure where a shared error-code collision
replaced file-transfer guidance with host-tools guidance; the distinct-purpose
repair was reproduced and tested before this passing run
([earlier failure](https://github.com/mihazs/lazysh/actions/runs/41109166988/job/124249758232)).
Android manual upload
and physical Samsung recovery remain unexecuted; the original Galaxy connection-loss
cause is unproven. See [attachment recovery](https://github.com/mihazs/lazysh/blob/main/docs/attachments.md).

Versions 1.1.0 and 1.1.1 omitted the native permission grants for upload recovery
and host companion settings, so their visible recovery action could be rejected
before reaching its handler. The 1.1.2 patch adds those grants for the local main
window, preserving unlocked access, host verification, authentication and settings
revision checks. Generated native policy tests verify local access and deny other
windows and remote origins; handler tests verify companion settings access and
lock/reunlock guards. These checks do not qualify the full native upload recovery
UI or explain why the original SSH upload connection closed.

The 1.1.4 patch uses protected foreground Android clipboard reads for explicit
terminal Paste and PNG/JPEG attachment preview. The owned packaged Android
x86_64 emulator [runtime job](https://github.com/mihazs/lazysh/actions/runs/40977583196/job/123811760981)
passed literal text without Enter, native Enter with exact remote output and a
later prompt over SSH and Herdr. Its SSH case also passed PNG/JPEG preview without
automatic upload and rejection of non-content URIs and oversized images, with
normal native and host cleanup. Images still require a separate manual Upload
action. This does not qualify manual Android upload, public ARM64 APK runtime,
physical Samsung/SwiftKey behavior or the separate companion installation flow.

Exact public v1.1.0 Google and FOSS signed ARM64 APKs passed native UI host save,
relaunch and identical-byte reinstall with preserved data on admitted translated
ARM64 guests ([qualification](https://github.com/mihazs/lazysh/actions/runs/40958281779)).
This does not qualify this later release's APKs, cross-version migration or
physical Samsung hardware automatically.

Both exact public 1.1.7 APK flavors also passed install, host save/readback,
relaunch and identical-byte reinstall with preserved data on translated API35
guests ([qualification](https://github.com/mihazs/lazysh/actions/runs/41055735317)).
The driver change in that run adds only bounded wrapper nesting depth. A prior
1.1.7 run passed Google but reached the original create-command deadline on FOSS
([mixed run](https://github.com/mihazs/lazysh/actions/runs/41047565031)). Its last
READBACK exit could belong to a nested lookup, so it does not prove outer readback
completion or a timeout cause. The later pass does not explain that failure;
[issue #555](https://github.com/mihazs/lazysh/issues/555) remains open. Neither sample
automatically qualifies later APKs, cross-version upgrades or native ARM64 hardware.

Public [v1.2.0](https://github.com/mihazs/lazysh/releases/tag/v1.2.0), source
`277a066a98fe356ff838f8c21e89f7ae3773d45e`, passed an independent audit of all
14 published assets, their release manifests, applicable signatures, package identities and
source-derived installation guide and notes
([audit evidence](https://github.com/mihazs/lazysh/issues/497#issuecomment-6527133931)).
Both exact public Google and FOSS ARM64 APKs then passed host save/readback,
relaunch and identical-byte reinstall with preserved data and owned cleanup on
admitted API35 x86_64 guests using ARM64 translation
([qualification](https://github.com/mihazs/lazysh/actions/runs/41086094864)).
This qualifies those public bytes and that bounded flow; it does not qualify
physical Samsung hardware, native ARM64 execution, cross-version migration or
all features. It does not explain the earlier failed qualification samples.

Candidate `fc14fc82` passed final tested companion validation for Linux x64/ARM64,
macOS x64/ARM64 and Windows x64, including exact source-pinned MIT, adapter notice
and Apache license bodies from each executable's `licenses` command
([companion jobs](https://github.com/mihazs/lazysh/actions/runs/41109166988)).
Linux and macOS also executed the packaged built-in account-usage worker with all
31 providers and context monitoring explicitly disabled in an isolated owned profile, verified an empty
ready report and preserved that profile. Windows passed the process-ownership
regression for suspended-process admission into an owned job and descendant cleanup
([Windows source checks](https://github.com/mihazs/lazysh/actions/runs/41109166988/job/124247237456)).
Windows packaged provider execution remains unqualified: its known-folder APIs
ignore the profile overrides used by that isolated Linux/macOS check. These are
candidate checks, not acceptance of future published binaries or live provider
accounts. Android, Windows and macOS source checks passed at the same candidate
([Android](https://github.com/mihazs/lazysh/actions/runs/41109166988/job/124247237281),
[macOS](https://github.com/mihazs/lazysh/actions/runs/41109166988/job/124247237204));
the overall run failed, including the earlier Linux attachment recovery case.

Source `2b27ad6f` also passed the exact native SSH quota-cancellation case across
channel close, EOF, HUP, TERM, INT and lease revocation. Its native GUI suite passed
12 tests across three files. The overall Linux job later failed a separate
published-companion check at public GitHub metadata admission; no network or API
cause was established, and that failure remains recorded separately.

Candidate `4184ff814bfb0c1e448a0aba639c5d68effd99d8` passed the owned packaged Android
emulator Mosh background-session case with notification permission granted: initial
notification publication within ten seconds, more than 35 seconds on Home, a
fresh terminal response after returning, and service/notification/wake-lock cleanup
while the Activity was stopped after the last worker
([runtime evidence](https://github.com/mihazs/lazysh/actions/runs/41135414019/job/124339562337)).
The case XML records one pass and no failures (89.679 seconds); the independent
host witness retained the same shell birth and UDP session with one bootstrap.
The whole runtime job was later cancelled at its 30-minute limit, so this is a
passing named case, not a passing job; the later QR case retained no verdict and
the agent inventory step was not reached. It does not qualify physical Samsung
hardware, Doze, Activity recreation or denied-notification-permission behavior.

An earlier qualification installed both public v1.1.0 APKs, but their
host-creation driver commands reached the existing 45-second deadline
([failed qualification](https://github.com/mihazs/lazysh/actions/runs/40955241164)).
That sample did not verify host creation, relaunch, reinstall or persistence;
owned cleanup passed. The later pass does not explain the earlier timeout. The
external driver now preserves only bounded
stage entry/exit observations on failure, without changing APKs, actions, deadlines
or success requirements. A progress boundary does not establish a failure cause.

This release does not establish full Android/desktop parity. Owned packaged Android
SSH and guarded Herdr Chat passed on the API36 x86_64 emulator, including native
keep-awake hide/reveal acknowledgement ([runtime evidence](https://github.com/mihazs/lazysh/actions/runs/40894669216/job/123524957621)).
That is scoped emulator evidence, not proof of installing this release's published
ARM64 APK or testing the physical Samsung Galaxy S23+. First-Activity focus/runtime
reliability (#352), SystemUI/ANR startup health (#379), and free-software notification
acceptance (#344/#459) retain their separate outstanding gates.

Linux candidate `0e97f0ce` passed all ten owned baseline GUI cases, including
authenticated SSH, exact binary identity and singleton/network isolation
([GUI evidence](https://github.com/mihazs/lazysh/actions/runs/41049046930/job/124042197000)).
Supported tmux 3.4 has passed all six cases in a later owned run
([passing sample](https://github.com/mihazs/lazysh/actions/runs/40911475774/job/123587208815)),
but fresh-SSH server retirement remains intermittent and unresolved in #7
([five-of-six sample](https://github.com/mihazs/lazysh/actions/runs/40896489309/job/123529437350)). Windows installer checks
cover installation, same-version repair and uninstall; installed GUI acceptance
(#457), version upgrade and data migration remain pending. Concurrent Windows
companion startup has intermittently returned SQLite busy errors
([#552](https://github.com/mihazs/lazysh/issues/552)); this remains under investigation.
Unpublished 1.3.0 candidate `f5186cf2` passed Windows companion binary validation,
then its CLI/settings/WAL/installation acceptance owner exited 101 and blocked
publication. Its finite SQLite phase records do not identify the failing testcase
([retained result](https://github.com/mihazs/lazysh/issues/552#issuecomment-6535511340)).
The diagnostic follow-up retains only source-known failed-test names; it changes
neither storage behavior nor acceptance expectations and does not establish a cause.
An earlier ntfy run rejected an event as before its issued time,
before writing a receipt or posting a notification. Permissions were enabled;
the relevant push source was unchanged. The underlying clock cause remains open
in [#459](https://github.com/mihazs/lazysh/issues/459), and overall CI is not described
as green merely because the installer checks passed.
At candidate `4184ff81`, ntfy instead failed native distributor-menu admission
while its owned permission dialog remained foreground; notification delivery
was not established ([retained result](https://github.com/mihazs/lazysh/issues/459#issuecomment-6535058083)).
The same candidate's iOS standalone test discovery exceeded its existing
45-second bound before protocol assertions; separate XCTest and workspace UI
checks passed ([retained result](https://github.com/mihazs/lazysh/issues/45#issuecomment-6535058428)).
Neither failure's underlying cause is established.
Rex compatibility
requires authorized beta access that is not available. Apple distribution is
deferred. These limits remain explicit even when source builds, signatures and
installer checks pass. Consult the linked issues for current acceptance evidence.

## What updates automatically

The release pipeline published 1.0.0 through its reviewed allowlist and an explicit,
source-bound dispatch after the source-recipe correction. Each future individually
merged Changesets version requires verified source builds and installation artifacts. It does not
backfill historical versions or silently replace a running desktop/mobile app.
Every gate rebuilds the exact acknowledged source. The published 0.23.0 remains
immutable; pending Changesets remain for the next version during allowlisted publication.
Use the platform installer or your chosen distribution channel to apply updates.
All lazysh features remain free and open-source; external Apple signing/account
requirements are platform constraints, not a lazysh subscription or feature gate.
