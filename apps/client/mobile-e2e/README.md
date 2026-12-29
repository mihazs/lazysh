# Mobile end-to-end suite (Appium + WebdriverIO)

Drives the packaged Android app through its native layer and its WebView. Decisions are in
[ADR 0002](../../../docs/architecture/adr-0002-appium-webdriverio-android-e2e.md), the lookup tables in the
[conventions reference](../../../docs/reference/mobile-e2e-conventions.md) and the steps in
[Write and run Appium tests](../../../docs/how-to/write-and-run-appium-tests.md).

```
wdio.conf.ts          shared: Mocha, reporters, timeouts, the browser.pause guard, failure artifacts
wdio.android.conf.ts  Appium service, UiAutomator2 capabilities, device lock and baseline
specs/{smoke,regression,journeys}/   the tier is the directory; files are *.e2e.ts
pageobjects/          one object per screen or component, no assertions; connect-owned-host.ts signs in for `before` hooks
support/              device.ts (the only module that changes device state), hosts.ts (owned hosts), webdav.ts (owned HTTPS WebDAV for
                      the sync case), authSignin.ts (fake identity provider and CLI for the sign-in journey), app.ts (lifecycle), contexts.ts, artifacts.ts, guards.ts, data.ts, setup.ts
data/                 static inputs with a {nonce} placeholder, no secrets, no keys
reports/  .appium/    generated and git-ignored (JUnit, failure artifacts, Appium log; Appium home)
```

## Run

```sh
export ANDROID_HOME=<android sdk> ANDROID_SERIAL=<adb serial>     # both required; the serial is never guessed
bun run --cwd apps/client mobile-e2e:setup                         # once: pinned UiAutomator2 driver into .appium
LAZYSH_E2E_APK=<x86_64 debug apk> bun run test:mobile-e2e         # needs JAVA_HOME; omit the variable to test the installed build
bun run --cwd apps/client mobile-e2e -- --suite smoke
```

Before the first spec the launcher starts owned hosts from `tests/support` and forwards their ports to the guest with
`adb reverse` (pinned to the serial, removed afterwards). `LAZYSH_E2E_HOSTS` picks them: `ssh` (default; `ssh,herdr,herdr-agents` when the three Herdr variables below are set, which the Agent view smoke journey needs), `herdr`, `herdr-agents` (a stock Herdr host with a Codex conversation on a pane that records every byte it is sent, a Codex agent that waits for an answer, a Claude agent, a tab with no agent and a recorded account report; see `agentsFixture` in `tests/support/androidHerdr.ts`), `tmux`, `rmux`, `zellij` and `sftp` (plain SSH with the file-transfer subsystem the Files view reads)
(these need `LAZYSH_TEST_HERDR`, `LAZYSH_TEST_AGENT_BIN` and `LAZYSH_TEST_RECEIVER_BIN`, or `LAZYSH_TEST_TMUX`, `LAZYSH_TEST_RMUX` (the `bin/rmux` of its install tree) or
`LAZYSH_TEST_ZELLIJ` (Zellij 0.45.1)), or empty for none. Set `LAZYSH_TEST_HERDR_GUARDED` to add the separate `herdr-guarded` host. That host also needs the companion and receiver
binaries. Appium CI verifies both Herdr artifacts from the same run and starts the stock and guarded endpoints independently.
Set `LAZYSH_NATIVE_MOSH_SERVER` to the absolute path of the installed Mosh server to add the owned `mosh` host (CI sets it).
Its SSH bootstrap and UDP stream go directly through the explicitly selected Android emulator’s host loopback address
(`10.0.2.2`); no TCP reverse is created for it. The Mosh keyboard-resize spec requires that host, not a physical or Waydroid guest.
The endpoint, fingerprint and private key are in a mode-0600 file in a per-run mode-0700 directory
(`LAZYSH_E2E_ENDPOINTS`); they are never logged, and the Appium log filters redact clipboard content and key blocks.

The `journeys/connect-time-session-choice` spec needs the `tmux`, `rmux`, `herdr` and `zellij` hosts: it ticks the choice in the
connection dialog, checks that the listed session has no client yet, attaches it and counts exactly one client on the host.

`tmux-launch` runs the New agent journey with a pinned tmux and current-source companion (`LAZYSH_TEST_TMUX` and
`LAZYSH_TEST_AGENT_BIN`). It offers SFTP and a reporting stand-in in an owned filesystem namespace; its Git worktree lives
under the namespace's `~/dev/.worktrees/`, backed by the disposable fixture. It joins the default hosts when both binaries are set.

`herdr-fresh-codex` is opt-in and needs a pinned Codex and a `lazysh-managed` Herdr build: see
[#5016](../../../docs/regression-tests/5016.md#run-the-opt-in-case).

The phone layout (side menu, no top bar) needs a portrait window narrower than 600 dp, so a tablet-shaped guest such as the
Waydroid one gets a 1080x2400 window at 420 dpi before each session; the baseline is restored with the rest of the device state.
A phone-shaped emulator is left as it is. The smoke specs (`specs/smoke/`, one reason to fail each) are: launch, add host and
connect, app lifecycle, terminal input and output, toolbar pages, side menu, disconnect and reconnect, and the Agent view.

The run clears the app's data at the start of every spec file (`appium:noReset: false`). It takes an advisory lock for the
serial, records window size, density, navigation mode, IME, animation scale, rotation and the app's runtime permissions, and
restores them after each spec file and at the end. After a crashed run the next one refuses until you restore the device
or set `LAZYSH_E2E_RECOVER=1`. A lock still held after `LAZYSH_E2E_LOCK_TIMEOUT_S` seconds (default 600) fails the run at once, naming the holder. Set `LAZYSH_E2E_CHROMEDRIVER` to pin a ChromeDriver instead of the automatic download, and `LAZYSH_E2E_APPIUM_PORT` when port 4723 is taken. For a private ADB server set `ANDROID_ADB_SERVER_PORT`; the driver and fixtures use the same port. `ADB_SERVER_SOCKET` is rejected because it would direct fixture commands and the driver to different servers.

`capture/` holds the one spec that is not a test: it records the README screenshots and clips on the Waydroid guest (`bench/readme-capture-run.sh`, [how to](../../../docs/how-to/capture-readme-media.md)). It is never part of a tier.

## Select what runs

`LAZYSH_E2E_TIERS` (`smoke,regression` by default, add `journeys`), `LAZYSH_E2E_FLAKY` (`exclude` leaves out `@flaky` tests, `only` runs just those)
and `LAZYSH_E2E_SHARD` (`x/y`, one-based) choose a run; `bun run test:mobile-e2e:ci` is the CI entry point and sets nothing itself. With `CI` set a
failed spec file is retried once in a fresh session and, if that passes, listed as flaky in the GitHub job summary. The emulator job is described in
[Android instrumentation](../../../docs/android-testing.md#appium-suite-in-ci-1412).

The edge-navigation regression (#1406) changes only the owned emulator's navigation overlay through `support/device.ts`.
It compares the app's insets with the live Android window-manager gesture sources, starts swipes in the actual app band,
and verifies that Android Back closes an open menu and leaves the app at rest. Persistent gesture lines must stay hidden.
The wider AOSP Back overlays are skipped when they are not installed. The runner restores navigation mode and window geometry
even on failure; One UI physical-device acceptance remains tracked separately in #1380.

## Check without a device

```sh
bun run --cwd apps/client mobile-e2e:check   # strict tsc for the suite and for the Bun unit tests
bun run --cwd apps/client mobile-e2e:lint    # typescript-eslint no-floating-promises + eslint-plugin-wdio, this directory only
bun run --cwd apps/client mobile-e2e:unit    # device lock, baseline and restore, and the owned hosts, against a fake adb
```
