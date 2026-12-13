import {join} from 'node:path';
import {appendFile} from 'node:fs/promises';
import {SevereServiceError} from 'webdriverio';
import {acquireDevice, adbFor, ensurePhoneScreen, ensureThreeButtonNavigation, restoreFromJournal, type DeviceSession} from './support/device';
import {ENDPOINTS_ENV, HERDR_HISTORY_READY_ENV, OWNED_FORWARDS_READY_ENV, failedHerdrHistory, hostKinds, prepareHerdrHistory, requireHerdrHistoryBaseline, requireOwnedForwards, startHosts, type OwnedHosts} from './support/hosts';
import {config as shared, here, reports} from './wdio.conf';
import {failClosedBeforeSession, prepareSyncDevice} from './support/owned-sync-emulator';

const serial = process.env.ANDROID_SERIAL;
if (!serial) throw new Error('Set ANDROID_SERIAL to the one device the suite may use (adb devices); it is never guessed.');
if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) throw new Error('Set ANDROID_HOME to the Android SDK: Appium needs it to find adb and build-tools.');
if (process.env.LAZYSH_E2E_APK && !process.env.JAVA_HOME) throw new Error('Set JAVA_HOME to a JDK: Appium needs it to verify the signature of LAZYSH_E2E_APK.');
// Appium and its driver live in a git-ignored home created by `bun run mobile-e2e:setup`, never in a global install.
process.env.APPIUM_HOME ??= join(here, '.appium');

// The driver passes -P explicitly, while fixture adb commands honor ADB_SERVER_SOCKET instead.
if (process.env.ADB_SERVER_SOCKET !== undefined)
  throw new Error('ADB_SERVER_SOCKET is not supported by the Appium fixture; use ANDROID_ADB_SERVER_PORT');
const adbPort = process.env.ANDROID_ADB_SERVER_PORT;
if (adbPort !== undefined && (!/^[1-9][0-9]{0,4}$/.test(adbPort) || Number(adbPort) > 65535))
  throw new Error('ANDROID_ADB_SERVER_PORT must be an integer from 1 to 65535');

const port = Number(process.env.LAZYSH_E2E_APPIUM_PORT ?? 4723); // override when another Appium already listens on 4723
const chromedriver = process.env.LAZYSH_E2E_CHROMEDRIVER;
let device: DeviceSession | undefined;
let hosts: OwnedHosts | undefined;
let emulator: Awaited<ReturnType<typeof prepareSyncDevice>>['emulator'];
let workerEmulator: typeof emulator;

export const config: WebdriverIO.Config = {
  ...shared,
  port,
  services: [['appium', {
    logPath: reports,
    appiumStartTimeout: 60_000,
    // The only insecure feature: lets Appium fetch the ChromeDriver that matches the guest WebView. adb_shell stays off.
    // Redacts clipboard contents and PEM blocks, so a pasted identity never reaches the log or the artifacts.
    args: {port, allowInsecure: 'uiautomator2:chromedriver_autodownload', logFilters: join(here, 'appium-log-filters.json')},
  }]],
  capabilities: [{
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    ...(adbPort === undefined ? {} : {'appium:adbPort': Number(adbPort)}),
    'appium:udid': serial,
    // Without LAZYSH_E2E_APK the already installed build is tested. Every debug build has the same version code, and Appium
    // skips the install of a package that is already there unless it is told to enforce it.
    ...(process.env.LAZYSH_E2E_APK ? {'appium:app': process.env.LAZYSH_E2E_APK, 'appium:enforceAppInstall': true} : {}),
    'appium:appPackage': 'app.lazysh.client',
    'appium:appActivity': '.MainActivity',
    'appium:noReset': false,
    'appium:autoGrantPermissions': false,
    'appium:language': 'en',
    'appium:locale': 'US',
    'appium:disableWindowAnimation': true,
    'appium:newCommandTimeout': 120,
    'appium:uiautomator2ServerLaunchTimeout': 120_000,
    'appium:ensureWebviewsHavePages': true,
    ...(chromedriver ? {'appium:chromedriverExecutable': chromedriver} : {'appium:chromedriverExecutableDir': join(here, '.appium/chromedriver')}),
  }],
  // wdio logs an onPrepare failure and starts the workers anyway, which then fail on missing hosts and hide the cause. Only a
  // SevereServiceError stops the run: an unavailable device (a busy lock, a dirty baseline) must end it here, non-zero, naming why.
  onPrepare: async (resolved) => {
    const requested = Number(process.env.LAZYSH_E2E_LOCK_TIMEOUT_S ?? 600), waitSeconds = Number.isFinite(requested) && requested >= 0 ? requested : 600;
    try {
      const selected = resolved as typeof resolved & {spec?: string[]; suite?: string[]; suites?: Record<string, string[]>};
      const prepared = await prepareSyncDevice(process.env, resolved.specs ?? [], process.argv,
        () => acquireDevice(serial, {recover: process.env.LAZYSH_E2E_RECOVER === '1', lockTimeoutMs: waitSeconds * 1000}), undefined, selected);
      emulator = prepared.emulator;
      device = prepared.device;
      // LAZYSH_E2E_HOSTS=ssh,herdr,tmux (default ssh; empty for none). Workers inherit these variables.
      const kinds = hostKinds();
      if (kinds.length) {
        hosts = await startHosts({adb: adbFor(serial), serial, kinds});
        process.env[ENDPOINTS_ENV] = hosts.endpointFile;
        process.env.LAZYSH_E2E_NONCE = hosts.nonce;
      }
    } catch (error) {
      let lost = false;
      try { await emulator?.check(); } catch { lost = true; }
      let cleanup = '';
      try { await device?.release({restore: !lost}); } catch (failure) { cleanup = `; device cleanup: ${(failure as Error).message}`; }
      device = undefined;
      throw new SevereServiceError(`${(error as Error).message}${cleanup}`);
    }
  },
  // Before the session starts the app, so it never sees the tablet-shaped window a Waydroid guest has or a gestural overlay left behind.
  beforeSession: async (_config, _capabilities, specs) => failClosedBeforeSession(async () => {
    requireOwnedForwards();
    requireHerdrHistoryBaseline(specs ?? []);
    const admitted = await prepareSyncDevice(process.env, specs ?? [], [], async () => undefined);
    workerEmulator = admitted.emulator;
    await workerEmulator?.check();
    await ensurePhoneScreen(adbFor(serial)); await ensureThreeButtonNavigation(adbFor(serial));
  }),
  // The first-run gesture tour opens over the first connected session and would cover the controls a test drives, so it is
  // marked seen before the first spec hook connects one.
  mochaOpts: {...shared.mochaOpts, require: [join(here, 'support/worker-setup.ts')]},
  before: undefined,
  // Every worker runs one spec file: put the device back to the recorded baseline between files, even after a failure.
  after: async () => { await workerEmulator?.check(); await restoreFromJournal(serial); },
  onWorkerStart: async (cid, caps, specs, args, execArgv) => {
    // WDIO logs onWorkerStart failures but still spawns the worker; bind positive preflight to this exact worker ID.
    delete process.env[HERDR_HISTORY_READY_ENV];
    delete process.env[OWNED_FORWARDS_READY_ENV];
    if (hosts) {
      await emulator?.check();
      await hosts.ensureForwards();
      process.env[OWNED_FORWARDS_READY_ENV] = cid;
    }
    if (typeof shared.onWorkerStart === 'function') await shared.onWorkerStart(cid, caps, specs, args, execArgv);
    const evidence = await prepareHerdrHistory(hosts, specs);
    if (evidence) {
      process.env[HERDR_HISTORY_READY_ENV] = cid;
      console.info(`Owned Herdr pre-worker history baseline: ${JSON.stringify(evidence)}`);
    }
  },
  onWorkerEnd: async (cid, exitCode, specs, retries) => {
    if (typeof shared.onWorkerEnd === 'function') await shared.onWorkerEnd(cid, exitCode, specs, retries);
    const evidence = await failedHerdrHistory(hosts, exitCode, specs);
    if (evidence) {
      const text = JSON.stringify(evidence);
      console.info(`Owned Herdr post-worker history evidence: ${text}`);
      await appendFile(join(reports, 'herdr-history-post-worker.jsonl'), text + '\n', {mode: 0o600})
        .catch(() => console.error('Owned Herdr history artifact unavailable'));
    }
  },
  // Hosts first (their forwards and processes), then the device baseline and lock, even when the first step fails.
  onComplete: async () => {
    let lost = false;
    try { await emulator?.check(); } catch { lost = true; }
    try { await hosts?.stop({removeForwards: !lost}); } finally { await device?.release({restore: !lost}); }
    if (lost) throw new Error('Owned emulator changed before device cleanup');
  },
};
