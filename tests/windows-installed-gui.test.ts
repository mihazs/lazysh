import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { digestFile } from '../.changeset/release-artifacts';
import { project } from './support/gitFixture';
import { document, evaluate, executedSteps } from './support/workflowGraph';
import { exactlyOne, windowsNsisBinaryDigest } from '../.changeset/release-platform';
import { assertCargoReceipt, descendantsOf, displayRequests, edgeDriverVersion, freePorts, hostState, installWebViewArguments, launch, mainWindow, parseHostState,
  parseProcessTable, pinnedTools, powershell, processTable, protocolHandlerImage, quote, registeredProtocolHandler, removeWebViewArguments, requireOwnedWindowsRunner, sameImage, showWindow, killOwned, until,
  WebDriver, WebDriverError, type HostState, type ProcessRow } from './support/windowsGui';
import { startOwnedSshServer, type OwnedSshServer } from './support/windowsSshServer';

const root = join(import.meta.dir, '..');
const results = join(root, 'test-results/windows-gui');

// Only the owned synthetic SSH challenge is observed; other keys are never retained.
const challengeTraceStart = `
  const rows = [];
  const listener = event => {
    if (rows.length >= 64) return;
    const key = 'set /a 1234*5678'.includes(event.key) && event.key.length === 1 ? event.key : event.key === 'Enter' ? 'Enter' : 'other';
    rows.push({ key, trusted: event.isTrusted, terminal: !!event.target?.classList?.contains('xterm-helper-textarea') });
  };
  document.addEventListener('keydown', listener, true);
  window.__lazyshChallengeTrace = { rows, listener };
`;
const challengeTraceFinish = `
  const trace = window.__lazyshChallengeTrace;
  if (!trace) return [];
  document.removeEventListener('keydown', trace.listener, true);
  delete window.__lazyshChallengeTrace;
  return trace.rows;
`;

test('owned challenge trace is bounded, redacts unrelated keys and removes its listener', () => {
  let listener: ((event: unknown) => void) | undefined;
  const doc = {
    addEventListener: (_type: string, fn: (event: unknown) => void) => { listener = fn; },
    removeEventListener: (_type: string, fn: (event: unknown) => void) => { expect(fn).toBe(listener); listener = undefined; },
  };
  const state: Record<string, unknown> = {};
  new Function('document', 'window', challengeTraceStart)(doc, state);
  for (let i = 0; i < 70; i++) listener!({ key: i === 0 ? 'private' : '1', isTrusted: true, target: { classList: { contains: () => true } } });
  const rows = new Function('document', 'window', challengeTraceFinish)(doc, state);
  expect(rows).toHaveLength(64);
  expect(rows[0]).toEqual({ key: 'other', trusted: true, terminal: true });
  expect(listener).toBeUndefined();
  expect(state).toEqual({});
});

test('Windows installer dispatches only build the requested profile', async () => {
  const { jobs } = await document('.github/workflows/windows-surface-probe.yml');
  const job = jobs['terminal-windows-app-host'];
  for (const [event_name, installer_engine, anchor, installer, gui] of [
    ['pull_request', undefined, true, false, false],
    ['push', undefined, true, false, false],
    ['workflow_dispatch', 'skip', true, false, false],
    ['workflow_dispatch', 'on', false, true, true],
    ['workflow_dispatch', 'off', false, true, true],
  ] as const) {
    const context = { github: { event_name }, inputs: { installer_engine } };
    expect(evaluate(job['timeout-minutes'], context)).toBe(installer ? 90 : 60);
    const names = (await executedSteps(job.steps, context))
      .map(({ step }) => step.name);
    expect(names.includes('Build the native-enabled app and run the Windows anchor test')).toBe(anchor);
    expect(names.includes('Build and verify the unsigned native terminal test installer')).toBe(installer);
    expect(names.includes('Verify xterm.js fallback in the installed build')).toBe(gui);
    expect(names.includes('Verify the NVDA fallback in the installed native build')).toBe(installer_engine === 'on');
  }
});

test('Windows installed GUI acceptance refuses any job it does not own', () => {
  const owned = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_TEMP: 'C:\\Temp' };
  expect(() => requireOwnedWindowsRunner(owned, 'win32')).not.toThrow();
  for (const [env, platform] of [[owned, 'linux'], [{ ...owned, RUNNER_ENVIRONMENT: 'self-hosted' }, 'win32'],
    [{ ...owned, GITHUB_ACTIONS: undefined }, 'win32'], [{ ...owned, RUNNER_TEMP: '' }, 'win32']] as const)
    expect(() => requireOwnedWindowsRunner(env, platform)).toThrow('owned GitHub-hosted Windows job');
});

test('the powercfg report yields only the display requests', () => {
  const report = (display: string) => ['DISPLAY:', display, '', 'SYSTEM:', '[DRIVER] Audio', 'An audio stream is in use.', '', 'AWAYMODE:', 'None.'].join('\r\n');
  const owner = '[PROCESS] \\Device\\HarddiskVolume4\\Installed\\lazysh.exe';
  expect(displayRequests(report('None.'))).toEqual([]);
  expect(displayRequests(report(`${owner}\r\nSupervising agents in lazysh`))).toEqual([[owner, 'Supervising agents in lazysh']]);
  expect(() => displayRequests('This command requires administrator privileges')).toThrow('Unrecognized powercfg');
});

test('process ownership follows real parent chains and ignores recycled parent identifiers', () => {
  const rows = [
    { pid: 10, parent: 1, path: 'C:\\tauri-driver.exe', created: 100 }, { pid: 11, parent: 10, path: 'C:\\msedgedriver.exe', created: 110 },
    { pid: 12, parent: 11, path: 'C:\\Installed\\lazysh.exe', created: 120 }, { pid: 13, parent: 12, path: null, created: 130 },
    { pid: 20, parent: 10, path: 'C:\\Stale\\lazysh.exe', created: 50 }, { pid: 30, parent: 2, path: 'C:\\Other\\lazysh.exe', created: 120 },
  ];
  expect(descendantsOf(rows, { pid: 10, created: 100 }).map(row => row.pid).sort()).toEqual([11, 12, 13]);
  expect(descendantsOf(rows, { pid: 99, created: 0 })).toEqual([]);
  expect(sameImage('c:/installed/LAZYSH.exe', 'C:\\Installed\\lazysh.exe')).toBe(true);
  expect(sameImage('C:\\Installed\\other\\lazysh.exe', 'C:\\Installed\\lazysh.exe')).toBe(false);
  expect(sameImage(null, 'C:\\Installed\\lazysh.exe')).toBe(false);
  expect(parseProcessTable(JSON.stringify(rows))).toEqual(rows);
  for (const bad of ['{}', '[{"pid":"1","parent":1,"path":null,"created":1}]', '[{"pid":1,"parent":1,"path":5,"created":1}]'])
    expect(() => parseProcessTable(bad)).toThrow('Invalid Windows process table');
});

test('host state and pinned tool receipts reject anything that is not exactly the owned fixture', () => {
  const state = { runtime: '130.0.2849.80', paths: { roaming: 'C:\\Users\\runner\\AppData\\Roaming\\app.lazysh.client' }, present: ['roaming', 'webViewArguments'] };
  expect(parseHostState(JSON.stringify(state))).toEqual(state);
  for (const bad of [{ ...state, runtime: '' }, { ...state, present: ['unknown'] }, { ...state, paths: { roaming: 'relative' } }])
    expect(() => parseHostState(JSON.stringify(bad))).toThrow('Invalid Windows host state');
  const receipt = (version_req: string, bins: string[]) => JSON.stringify({ installs: {
    'tauri-driver 2.1.0 (registry+https://github.com/rust-lang/crates.io-index)': { version_req, bins } } });
  expect(() => assertCargoReceipt(receipt('=2.1.0', ['tauri-driver.exe']), 'tauri-driver', '2.1.0', 'tauri-driver.exe')).not.toThrow();
  for (const bad of [receipt('^2.1.0', ['tauri-driver.exe']), receipt('=2.1.0', ['other.exe']), '{"installs":{}}'])
    expect(() => assertCargoReceipt(bad, 'tauri-driver', '2.1.0', 'tauri-driver.exe')).toThrow('pinned Cargo');
  expect(edgeDriverVersion('Microsoft Edge WebDriver 130.0.2849.80 (a8a1f9c)\r\n')).toBe('130.0.2849.80');
  expect(() => edgeDriverVersion('ChromeDriver 130.0.0.0')).toThrow('Unrecognized');
});

test('a protocol registration is trusted only when it starts one absolute image with the link as a single argument', () => {
  const registration = (command: string, urlProtocol = true) => JSON.stringify({ urlProtocol, command });
  expect(protocolHandlerImage(registration('"C:\\Installed\\lazysh.exe" "%1"'))).toBe('C:\\Installed\\lazysh.exe');
  for (const bad of [registration('"C:\\Installed\\lazysh.exe" %1'), registration('C:\\Installed\\lazysh.exe "%1"'), registration('"lazysh.exe" "%1"'),
    registration('"C:\\Installed\\lazysh.exe" "%1" --extra'), registration(''), registration('"C:\\Installed\\lazysh.exe" "%1"', false)])
    expect(() => protocolHandlerImage(bad)).toThrow('Invalid lazysh:// protocol registration');
});

type Reply = (status: number, value: unknown) => void;
/** A loopback WebDriver endpoint that records every request; `answer` decides the reply, and not replying hangs the request. */
async function recordingDriver(answer: (request: { method: string; url: string }, reply: Reply) => void) {
  const calls: { method: string; url: string; body: any }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    calls.push({ method: request.method!, url: request.url!, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined });
    answer({ method: request.method!, url: request.url! }, (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify({ value })); });
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  return { calls, driver: new WebDriver(`http://127.0.0.1:${(server.address() as { port: number }).port}`), close: () => server.close() };
}

test('the WebDriver client sends the Tauri application capability and reports driver errors', async () => {
  const { calls, driver, close } = await recordingDriver(({ method, url }, reply) => {
    if (url === '/session') reply(200, { sessionId: 'abc', capabilities: {} });
    else if (url.endsWith('/element')) reply(404, { error: 'no such element', message: 'absent' });
    else if (url.endsWith('/url')) reply(500, { error: 'unknown error', message: 'x'.repeat(2000) });
    else if (method === 'DELETE') reply(200, null);
    else if (!url.endsWith('/hang')) reply(200, 'tauri://localhost');
  });
  try {
    await driver.create('C:\\Installed\\lazysh.exe');
    expect(calls[0].body).toEqual({ capabilities: { alwaysMatch: { 'tauri:options': { application: 'C:\\Installed\\lazysh.exe' } } } });
    expect(await driver.find('.absent')).toBeUndefined();
    const failure = await driver.url().catch(error => error);
    expect(failure).toBeInstanceOf(WebDriverError);
    expect(failure.message.length).toBeLessThan(500);
    await expect(driver.request('GET', '/hang', undefined, 100)).rejects.toThrow();
    await driver.quit();
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/session/abc' });
  } finally { close(); }
});

test('the installed WebView waits for the app origin after the native window opens', async () => {
  const startup = ['about:blank', 'http://tauri.localhost.example/', 'http://tauri.localhost/'];
  const { calls, driver, close } = await recordingDriver((_request, reply) => reply(200, startup.shift()));
  try {
    await driver.waitForAppOrigin();
    expect(calls).toHaveLength(3);
  } finally { close(); }
});

test('the WebDriver client searches below an element, types into controls and sends real key presses', async () => {
  const { calls, driver, close } = await recordingDriver(({ url }, reply) =>
    reply(200, url.endsWith('/element') ? { 'element-6066-11e4-a52e-4f735466cecf': 'e2' } : url.endsWith('/displayed') ? true : 'secret'));
  try {
    driver.session = 's';
    expect(await driver.find(".//button[normalize-space()='Cancel']", 'e1', 'xpath')).toBe('e2');
    await driver.type('e2', 'secret');
    await driver.replace('e2', 'other');
    expect(await driver.property('e2', 'value')).toBe('secret');
    expect(await driver.displayed('e2')).toBe(true);
    await driver.keys('c\uE007');
    expect(calls.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      { method: 'POST', url: '/session/s/element/e1/element', body: { using: 'xpath', value: ".//button[normalize-space()='Cancel']" } },
      { method: 'POST', url: '/session/s/element/e2/value', body: { text: 'secret' } },
      { method: 'POST', url: '/session/s/element/e2/clear', body: {} },
      { method: 'POST', url: '/session/s/element/e2/value', body: { text: 'other' } },
      { method: 'GET', url: '/session/s/element/e2/property/value', body: undefined },
      { method: 'GET', url: '/session/s/element/e2/displayed', body: undefined },
      { method: 'POST', url: '/session/s/actions', body: { actions: [{ type: 'key', id: 'keyboard', actions: [
        { type: 'keyDown', value: 'c' }, { type: 'keyUp', value: 'c' }, { type: 'keyDown', value: '\uE007' }, { type: 'keyUp', value: '\uE007' }] }] } },
    ]);
  } finally { close(); }
});

// The runner validates a composite manifest when it loads the action and rejects the step before anything runs, and a
// `continue-on-error` caller then reports that step as a success. Only these keys are accepted on a composite step.
test('every composite action step uses only keys the runner accepts', async () => {
  const accepted = new Set(['id', 'if', 'name', 'run', 'shell', 'uses', 'with', 'env', 'continue-on-error', 'working-directory']);
  const manifests = [...new Bun.Glob('.github/actions/*/action.yml').scanSync({ cwd: project, dot: true })].sort();
  expect(manifests).toContain('.github/actions/windows-installed-gui/action.yml');
  for (const manifest of manifests) {
    const steps: any[] = (await document(manifest)).runs.steps ?? [];
    expect(steps.map(step => ({ manifest, step: step.name, unknown: Object.keys(step).filter(key => !accepted.has(key)) })))
      .toEqual(steps.map(step => ({ manifest, step: step.name, unknown: [] })));
  }
});

// ---- Actual Windows acceptance: exactly one installed image, driven through the real WebView2 window. ----

async function exists(path: string) { return lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; }); }
function runToExit(program: string, args: string[], milliseconds = 120_000, cwd?: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { stdio: 'ignore', windowsHide: true, cwd });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${program} exceeded its ${milliseconds}ms deadline`)); }, milliseconds);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`${program} exited with ${code}`)); });
  });
}
/** Remove one application-specific root that was absent before the test, refusing links and non-directories. */
async function removeOwnedRoot(path: string) {
  const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Owned Windows application root was replaced by a link or file');
  await rm(path, { recursive: true, maxRetries: 10, retryDelay: 500 });
}
async function uninstall(directory: string, before: HostState) {
  const installed = join(directory, 'lazysh.exe'), uninstaller = join(directory, 'uninstall.exe');
  if (await exists(uninstaller)) {
    await runToExit(uninstaller, ['/S', `_?=${directory}`]);
    expect(await exists(installed)).toBe(false);
    expect(await readdir(directory)).toEqual(['uninstall.exe']);
    await unlink(uninstaller);
  }
  await rmdir(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
  // Only the key the installer wrote for this exact directory; the roots below were absent in `before`.
  await powershell(String.raw`
$key = 'HKCU:\Software\lazysh\lazysh'
if (Test-Path -LiteralPath $key) {
  if ((Get-Item -LiteralPath $key).GetValue('') -ne ${quote(directory)}) { throw 'Foreign lazysh installation key' }
  Remove-Item -LiteralPath $key
}`);
  for (const name of ['roaming', 'local', 'localLegacy'] as const) await removeOwnedRoot(before.paths[name]);
  await removeWebViewArguments();
}

const needEnv = (name: string) => process.env[name] || (() => { throw new Error(`${name} is required`); })();

/** What a scenario may touch: the one running installed application, a second launch of it, and a loopback target that must stay unused. */
interface InstalledGui {
  browser: WebDriver;
  app: ProcessRow;
  installed: string;
  version: string;
  revision: string;
  image: { sha256: string };
  hwnd: number;
  /** A second launch of the installed image, the way a shortcut or a shell starts it; it must hand over and exit. */
  secondary(args: string[], cwd?: string): Promise<void>;
  /** Connections the loopback target (the saved hosts' address) has accepted. */
  connections(): number;
  owned(): Promise<ProcessRow[]>;
}

/**
 * Install the packaged application into a fresh directory, start exactly one of it below pinned tauri-driver and run `scenario`
 * against it, then require bounded shutdown, uninstall and a host that matches its initial state again.
 */
async function withInstalledGui(name: string, scenario: (gui: InstalledGui) => Promise<void>, options: { savedHosts?: boolean } = {}) {
  requireOwnedWindowsRunner();
  await mkdir(results, { recursive: true });
  const driverTool = needEnv('LAZYSH_WINDOWS_GUI_DRIVER'), edgeDriver = needEnv('LAZYSH_WINDOWS_GUI_EDGEDRIVER');
  const revision = needEnv('LAZYSH_EXPECTED_SOURCE_REVISION');
  expect(revision).toMatch(/^[0-9a-f]{40}$/);
  const { version } = await Bun.file(join(root, 'apps/client/package.json')).json();
  const release = join(process.env.CARGO_TARGET_DIR || join(root, 'target'), 'release');
  const installer = await exactlyOne('nsis/*.exe', join(release, 'bundle'));
  const binary = join(release, 'lazysh.exe');
  const predicted = await windowsNsisBinaryDigest(binary, await digestFile(binary));

  // Ambient installations and application data are rejected, never adopted or removed.
  const before = await hostState();
  // Name what is there: an earlier step of the job that leaves application data behind shows up here, not in its own result.
  if (before.present.length) {
    const listing = await Promise.all(before.present.filter(name => name in before.paths).map(async name => `${name} ${before.paths[name]}\n` +
      await powershell(`Get-ChildItem -Force -Recurse -Depth 3 -LiteralPath ${quote(before.paths[name])} -ErrorAction SilentlyContinue | Select-Object -First 60 | ForEach-Object { '{0} {1} {2:o}' -f $_.FullName, $_.Length, $_.LastWriteTimeUtc }`).catch(() => 'listing unavailable')));
    throw new Error(`The Windows host holds state this case does not own: ${before.present.join(', ')}\n${listing.join('\n')}`);
  }
  await pinnedTools(driverTool, edgeDriver, before.runtime);

  const directory = join(process.env.RUNNER_TEMP!, `lazysh-installed-gui-${crypto.randomUUID()}`);
  const installed = join(directory, 'lazysh.exe');
  const alive = async (identity: Pick<ProcessRow, 'pid' | 'created'>) =>
    (await processTable()).some(row => row.pid === identity.pid && row.created === identity.created);
  let accepted = 0;
  const target = createNetServer(socket => { accepted++; socket.destroy(); });
  let driver: ReturnType<typeof launch> | undefined;
  let owner: ProcessRow | undefined;
  let browser: WebDriver | undefined;
  let app: ProcessRow | undefined;
  let failed = false;
  try {
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    if (options.savedHosts) {
      const { port } = target.address() as { port: number };
      await mkdir(before.paths.roaming, { recursive: true });
      await writeFile(join(before.paths.roaming, 'hosts.json'), JSON.stringify([
        { id: 'gui-first', name: 'Primary GUI host', hostname: '127.0.0.1', port, username: 'owned' },
        { id: 'gui-selected', name: 'Selected GUI host', hostname: '127.0.0.1', port, username: 'owned' },
      ]));
    }
    await mkdir(directory);
    await installWebViewArguments();
    await runToExit(installer, ['/S', '/NS', `/D=${directory}`]);
    const image = await digestFile(installed);
    expect(image).toEqual(predicted);
    expect((await processTable()).filter(row => sameImage(row.path, installed))).toEqual([]);

    const [port, nativePort] = await freePorts(2);
    driver = launch(driverTool, ['--port', String(port), '--native-port', String(nativePort), '--native-driver', edgeDriver]);
    owner = await until('driver process identity', async () => (await processTable()).find(row => row.pid === driver!.child.pid));
    browser = new WebDriver(`http://127.0.0.1:${port}`);
    await until('driver readiness', async () => browser!.request('GET', '/status', undefined, 5000).then(() => true, () => undefined));
    await browser.create(installed);

    // The only application image in the driver's process tree is the installed one, with a real native window.
    const rows = await processTable();
    const images = descendantsOf(rows, owner).filter(row => sameImage(row.path, installed));
    expect(images).toHaveLength(1);
    app = images[0];
    expect(rows.filter(row => sameImage(row.path, binary))).toEqual([]);
    const hwnd = await until('native window handle', async () => { const handle = await mainWindow(app!.pid); return handle > 0 ? handle : undefined; });
    await browser.waitForAppOrigin();

    const tree = owner;
    await scenario({ browser, app, installed, version, revision, image, hwnd,
      secondary: (args, cwd) => runToExit(installed, args, 30_000, cwd), connections: () => accepted,
      owned: async () => descendantsOf(await processTable(), tree).filter(row => sameImage(row.path, installed)) });
    expect(await alive(app)).toBe(true);

    // Bounded shutdown: closing the session retires the application, then the driver and its whole tree.
    const closing = performance.now();
    await browser.quit();
    browser = undefined;
    await until('application retirement', async () => (await alive(app!)) ? undefined : true, 15_000);
    driver.child.kill();
    await until('driver tree retirement', async () => {
      const now = await processTable();
      return now.some(row => row.pid === owner!.pid && row.created === owner!.created) || descendantsOf(now, owner!).length ? undefined : true;
    }, 15_000);
    console.info(`Windows installed GUI evidence (${name}): image sha256=${image.sha256}; app pid=${app.pid} start=${app.created} hwnd=${hwnd}; shutdown in ${Math.round(performance.now() - closing)}ms`);
  } catch (error) {
    failed = true;
    await writeFile(join(results, `${name}-tauri-driver.log`), driver?.output() ?? '');
    console.error(`Windows installed GUI failure (${name}); driver output:\n${driver?.output().slice(-6000)}`);
    if (browser?.session) console.error(`Windows installed GUI page: ${JSON.stringify(await browser.script(
      'return {url: location.href, title: document.title, text: document.body.innerText.slice(0, 1500)}').catch(() => null))}`);
    if (browser?.session) await browser.screenshot().then(png => writeFile(join(results, `${name}-window.png`), Buffer.from(png, 'base64'))).catch(() => undefined);
    const tree = owner ? descendantsOf(await processTable().catch(() => []), owner) : [];
    console.error(`Windows installed GUI driver tree: ${JSON.stringify(tree)}`);
    throw error;
  } finally {
    target.close();
    if (owner) await killOwned(owner);
    else driver?.child.kill();
    if (app) await until('retired application', async () => (await alive(app!)) ? undefined : true, 15_000).catch(() => undefined);
    try { await uninstall(directory, before); }
    catch (error) { if (!failed) throw error; console.error(`Windows installed GUI cleanup failed: ${error}`); }
  }
  expect((await hostState()).present).toEqual([]);
}

const actual = test.skipIf(process.env.LAZYSH_TEST_WINDOWS_GUI !== '1');

/** A saved Native preference stays saved, and Preferences shows it disabled for `reason`. */
async function expectNativeRefused(browser: WebDriver, reason: string | RegExp) {
  await browser.script(`
    localStorage.setItem('lazysh.preferences.v1', JSON.stringify({version: 1, terminalEngine: 'native'}));
    localStorage.setItem('lazysh.terminal.backend', 'native');
  `);
  await browser.request('POST', `/session/${browser.session}/refresh`, {});
  await until('application shell after setting Native', () => browser.find('button.about-button'));
  await browser.click(await until('Workspace tools', () => browser.find('button.workspace-tools-trigger')));
  const menu = await until('Application tools', () => browser.find('#workspace-tools-page-application:not([aria-hidden="true"])'));
  await browser.click(await until('Preferences in Workspace tools', () =>
    browser.find(".//button[normalize-space()='Preferences']", menu, 'xpath')));
  await browser.click(await until('Terminal and accessibility settings', () => browser.find('button[data-settings-target="terminal"]')));
  const refusal = await browser.text(await until('disabled native engine reason', () => browser.find('#terminal-engine-native-off')));
  expect(refusal).toMatch(reason);
  const native = await until('Native engine radio', () => browser.find('input[name="terminal-engine"][value="native"]'));
  expect(await browser.property(native, 'checked')).toBe(true);
  expect(await browser.property(native, 'disabled')).toBe(true);
  await browser.click(await until('Close Preferences', () => browser.find('button[aria-label="Close Preferences"]')));
  return refusal;
}

// ---- Screen reader (#1335): a running NVDA keeps the native engine off and speaks what the xterm.js fallback prints. ----

/** What NVDA said: at log level 12 (input and output) it logs every utterance as a `Speaking [...]` line. */
const nvdaSpeech = (log: string) => log.split(/\r?\n/).filter(line => line.startsWith('Speaking '));

test('NVDA speech is read from the utterance lines of its log only', () => {
  const log = "IO - inputCore.InputManager.executeGesture (10:00:00):\r\nInput: kb(desktop):enter\r\nIO - speech.speech.speak (10:00:01):\r\nSpeaking ['7006652']\r\nDEBUG - 7006652";
  expect(nvdaSpeech(log)).toEqual(["Speaking ['7006652']"]);
});

/** A task-owned portable copy of the NVDA installer `LAZYSH_TEST_WINDOWS_NVDA` names, running for the length of `scenario`. */
async function withNvda(scenario: (speech: () => Promise<string[]>) => Promise<void>) {
  requireOwnedWindowsRunner();
  const directory = join(process.env.RUNNER_TEMP!, `lazysh-nvda-${crypto.randomUUID()}`);
  const program = join(directory, 'portable', 'nvda.exe'), log = join(directory, 'nvda.log');
  await mkdir(directory);
  await runToExit(process.env.LAZYSH_TEST_WINDOWS_NVDA!, ['--create-portable-silent', `--portable-path=${join(directory, 'portable')}`, '--minimal'], 300_000);
  await until('portable NVDA', async () => (await exists(program)) || undefined, 60_000);
  const reader = launch(program, ['--minimal', '--disable-addons', '--log-level=12', `--log-file=${log}`, `--config-path=${join(directory, 'config')}`]);
  const read = () => Bun.file(log).text().catch(() => '');
  try {
    await until('NVDA startup', async () => (await read()).includes('NVDA initialized') || undefined, 120_000);
    await scenario(async () => nvdaSpeech(await read()));
  } finally {
    await mkdir(results, { recursive: true });
    await writeFile(join(results, 'nvda-speech.log'), nvdaSpeech(await read()).join('\n'));
    await runToExit(program, ['-q'], 60_000).catch(error => console.error(`NVDA quit failed: ${error}`));
    reader.child.kill();
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }).catch(error => console.error(`NVDA cleanup failed: ${error}`));
  }
}

test.skipIf(process.env.LAZYSH_TEST_WINDOWS_GUI !== '1' || !process.env.LAZYSH_TEST_WINDOWS_NVDA)(
  'actual Windows installed GUI falls back to xterm.js while NVDA runs, and NVDA speaks the shell output', () =>
    withNvda(speech => withInstalledGui('nvda', async ({ browser, secondary }) => {
      await until('application shell', () => browser.find('button.about-button'));
      expect(await browser.script("return window.__TAURI_INTERNALS__.invoke('screen_reader_active')")).toBe(true);
      expect(await browser.script("return window.__TAURI_INTERNALS__.invoke('terminal_core_available')")).toMatchObject({ available: true });
      await expectNativeRefused(browser, 'a screen reader is active and the native engine cannot be read by it');
      await secondary(['--dir', process.env.RUNNER_TEMP!]);
      const screen = await until('local terminal', () => browser.find('.terminal-canvas .xterm-screen'));
      await until('shell prompt', async () => (await browser.text(screen)).includes('>') || undefined, 30_000);
      await browser.click(screen);
      // The answer is never typed, so neither the echo nor NVDA reading the keys can satisfy the checks.
      await browser.keys('set /a 1234*5678\uE007');
      await until('result in the xterm accessibility tree', async () => (await browser.script(
        "return document.querySelector('.terminal-canvas .xterm-accessibility')?.textContent?.includes('7006652') === true")) || undefined, 30_000);
      const spoken = await until('NVDA speaks the result', async () => (await speech()).find(line => line.includes('7006652')), 60_000);
      console.info(`Windows NVDA pass: ${spoken}`);
    })), 900_000);

actual('actual Windows installed GUI owns the installed image, shows its bundled identity, shuts down in bounds and uninstalls cleanly', () =>
  withInstalledGui('identity', async ({ browser, app, version, revision, image, hwnd }) => {
    // Bundled About identity: the shown version and source revision are the ones this job built.
    const about = await until('About button', () => browser.find('button.about-button'));
    expect(await browser.text(about)).toBe(`About lazysh · ${version}`);
    await browser.click(about);
    const panel = await until('About panel', async () => (await browser.script(
      "const p=document.querySelector('.about-panel');return p?{description:p.querySelector('p')?.textContent??'',revision:p.querySelector('code')?.textContent??'',dirty:/uncommitted/.test(p.textContent??'')}:null")) ?? undefined);
    expect(panel.description).toContain(`Version ${version}`);
    expect(panel.revision).toBe(revision);
    console.info(`Windows installed GUI evidence: image sha256=${image.sha256}; app pid=${app.pid} hwnd=${hwnd}; about version=${version} revision=${panel.revision} dirty=${panel.dirty}`);
  }), 900_000);

const dialog = (host: string) => `[role="dialog"][aria-label="Connect to ${host}"]`;
const cancel = ".//button[normalize-space()='Cancel']";

actual('actual Windows installed GUI hands a secondary --host launch to the original window, keeps its manual dialog and opens the selected saved host', () =>
  withInstalledGui('singleton-host', async ({ browser, app, secondary, connections, owned }) => {
    await browser.click(await until('first saved host', () => browser.find('button[aria-label="Connect to Primary GUI host"]')));
    const manual = await until('manual connection dialog', () => browser.find(dialog('Primary GUI host')));
    const password = (await browser.find('input[type="password"]', manual))!;
    await browser.type(password, 'synthetic-manual-value');

    // A second launch of the installed image forwards its argv to the original window and exits; nothing else starts or moves.
    await secondary(['--host', 'gui-selected']);
    expect(await owned()).toEqual([app]);
    expect(await browser.displayed(manual)).toBe(true);
    expect(await browser.property(password, 'value')).toBe('synthetic-manual-value');
    await browser.click((await browser.find(cancel, manual, 'xpath'))!);

    // The forwarded request is admitted once the manual dialog is gone, with empty credentials; Connect is never pressed.
    const selected = await until('selected host dialog', () => browser.find(dialog('Selected GUI host')));
    expect(await browser.property((await browser.find('input[type="password"]', selected))!, 'value')).toBe('');
    expect(connections()).toBe(0);
    await browser.click((await browser.find(cancel, selected, 'xpath'))!);
    await until('selected host dialog closed', async () => (await browser.find(dialog('Selected GUI host'))) ? undefined : true);

    // A second explicit launch with a multiplexer selector opens another dialog, again handed to the original window.
    await secondary(['--host=gui-selected', '--mux=tmux:owned-gui-server']);
    const next = await until('next selected host dialog', () => browser.find(dialog('Selected GUI host')));
    expect(await browser.text(next)).toContain('Mux launches use SSH for their control connection. The saved host transport is unchanged.');
    expect(await owned()).toEqual([app]);
    expect(connections()).toBe(0);
  }, { savedHosts: true }), 900_000);

actual('actual Windows installed GUI opens a caller-relative literal directory in the original window and observes the real shell cwd', async () => {
  const caller = join(process.env.RUNNER_TEMP ?? '', `lg-${crypto.randomUUID().slice(0, 8)}`);
  const name = "workspace é '$(printf NO);";
  const path = join(caller, name);
  await mkdir(path, { recursive: true });
  try {
    await withInstalledGui('singleton-dir', async ({ browser, app, secondary, connections, owned }) => {
      await until('application shell', () => browser.find('button.about-button'));
      const engineBuild = process.env.LAZYSH_NATIVE_TERMINAL;
      if (engineBuild === 'off' || engineBuild === 'on') {
        const refusal = await expectNativeRefused(browser, engineBuild === 'off' ? 'disabled in this build'
          : /no hardware GPU, only a software rasterizer|no adapter the policy accepts could create a device/);
        console.info(`Windows installed terminal rollback (${engineBuild}): ${refusal}`);
      }
      await secondary(['--dir', name], caller);
      const screen = await until('local terminal', () => browser.find('.terminal-canvas .xterm-screen'));
      expect(await owned()).toEqual([app]);

      // The shell's own prompt names its working directory; `cd` prints it again after real keyboard input reaches the ConPTY.
      const shown = async () => (await browser.text(screen)).replaceAll(/\s*\n\s*/g, '');
      await until('prompt in the requested directory', async () => (await shown()).includes(path) ? true : undefined, 30_000);
      await browser.click(screen);
      await browser.keys('cd');
      await until('cd output', async () => (await shown()).split(path).length > 3 ? true : undefined, 30_000);
      expect(connections()).toBe(0);
    });
  } finally { await rm(caller, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
}, 900_000);

// ---- Theme import (#995 gap group 26): the image scan and the OS link dispatch the Linux GUI suite also drives. ----

const fixtures = join(root, 'apps/client/src-tauri/fixtures');
const element = (tag: string, text: string) => `.//${tag}[normalize-space()=${JSON.stringify(text)}]`;

async function openPreferences(browser: WebDriver) {
  // Above 600 px wide the header keeps only the Workspace tools button; Preferences is a tool in its sheet.
  await browser.click(await until('Workspace tools button', () => browser.find('button[aria-label="Workspace tools"]')));
  const tools = await until('Workspace tools sheet', () => browser.find('[role="dialog"][aria-label="Workspace tools"]'));
  // With a connection the sheet has pages and Preferences is on the application one.
  const tab = await browser.find('#workspace-tools-tab-application', tools);
  if (tab) await browser.click(tab);
  await browser.click(await until('Preferences tool', () => browser.find(element('button', 'Preferences'), tools, 'xpath')));
  return until('Preferences dialog', () => browser.find('[role="dialog"][aria-label="Preferences"]'));
}

/** Preferences, Appearance and the "Import and share theme" section; the app theme is `custom` only once a theme has been applied. */
async function enterThemeImport(browser: WebDriver) {
  const preferences = await openPreferences(browser);
  await browser.click(await until('Appearance category', () => browser.find('button[data-settings-target="appearance"]', preferences)));
  const page = await until('Appearance page', async () => {
    const found = await browser.find('[data-settings-page="appearance"]', preferences);
    return found && await browser.displayed(found) ? found : undefined;
  });
  await browser.click(await until('Import and share theme', () => browser.find(element('summary', 'Import and share theme'), page, 'xpath')));
  const appTheme = async () => (await browser.script('return document.documentElement.dataset.appTheme')) as string | null;
  expect(await appTheme()).not.toBe('custom');
  return { page, appTheme, find: (tag: string, text: string, within?: string) => browser.find(element(tag, text), within, 'xpath'),
    appears: (stage: string, tag: string, text: string, within?: string) => until(stage, () => browser.find(element(tag, text), within, 'xpath')),
    applied: (stage: string) => until(stage, async () => (await appTheme()) === 'custom' ? true : undefined, 10_000) };
}

actual('actual Windows installed GUI scans a QR image chosen in Preferences, decodes it natively and applies the theme only on request', () =>
  withInstalledGui('theme-qr', async ({ browser }) => {
    const { page, appTheme, find, appears, applied } = await enterThemeImport(browser);
    const file = await until('QR image input', () => browser.find('.theme-qr-panel input[type="file"]', page));
    // The WebDriver sets the file the chooser would return from the checkout's owned fixtures; the app reads it and the native decoder scans it.
    await browser.type(file, join(fixtures, 'theme-qr-camera-cropped.png'));
    await appears('report of an image without a code', 'p', 'No decodable QR code was found in this image.', page);
    expect(await find('h3', 'QR fixture', page)).toBeUndefined();
    await browser.type(file, join(fixtures, 'theme-qr.png'));
    await appears('preview of the scanned theme', 'h3', 'QR fixture', page);
    expect(await appTheme()).not.toBe('custom');
    await browser.click((await find('button', 'Apply to app and terminal', page))!);
    await applied('the scanned theme applied on request');
  }), 900_000);

const linked = { v: 1, name: 'Linked by the OS', mode: 'light', colors: { background: '#fafafa', foreground: '#121212' } };

actual('actual Windows installed GUI opens a lazysh:// theme link through the shell with the installer registration and applies it only on request', () =>
  withInstalledGui('theme-link', async ({ browser, app, installed }) => {
    const { appTheme, find, appears, applied } = await enterThemeImport(browser);
    expect(await find('button', 'Review linked theme')).toBeUndefined();
    // Nothing is registered by the test: the handler is the one the NSIS installer wrote for this installation.
    expect(sameImage(await registeredProtocolHandler(), installed)).toBe(true);
    await runToExit('rundll32.exe', ['url.dll,FileProtocolHandler', `lazysh://theme?data=${Buffer.from(JSON.stringify(linked)).toString('base64url')}`], 30_000);
    const review = await appears('offer to review the linked theme', 'button', 'Review linked theme');
    expect(await appTheme()).not.toBe('custom');
    await browser.click(review);
    await appears('preview of the linked theme', 'h2', 'Linked by the OS');
    expect(await appTheme()).not.toBe('custom');
    await browser.click((await find('button', 'Apply linked theme'))!);
    await applied('the linked theme applied on request');
    // The link reached the running window through the single-instance channel: the shell's own launch exited and no second image remains.
    await until('only the original image', async () => {
      const images = (await processTable()).filter(row => sameImage(row.path, installed));
      return images.length === 1 && images[0].pid === app.pid && images[0].created === app.created ? true : undefined;
    });
  }), 900_000);

const button = (label: string) => element('button', label);
const need = async (browser: WebDriver, selector: string, within?: string, using?: 'xpath') => (await browser.find(selector, within, using))!;
const hostName = 'Owned SSH GUI host';
const hostEditor = '[role="dialog"][aria-label="Add a host"]';
const connectionAlert = '[role="dialog"] .inline-error[role="alert"]';

/** Add the owned server as a saved SSH host through the Add host editor, the way a user does; nothing about it is injected. */
async function addOwnedSshHost(browser: WebDriver, server: OwnedSshServer) {
  await browser.click(await until('Add host', () => browser.find('button[aria-label="Add host"]')));
  const editor = await until('host editor', () => browser.find(hostEditor));
  await browser.type(await need(browser, 'input[placeholder="Home workstation"]', editor), hostName);
  await browser.type(await need(browser, 'input[placeholder="workstation.local"]', editor), '127.0.0.1');
  await browser.replace(await need(browser, 'label.port-field input', editor), String(server.port));
  await browser.type(await need(browser, 'input[placeholder="Your SSH username"]', editor), server.username);
  await browser.click(await need(browser, '[data-testid="host-transport-open"]', editor));
  await browser.click(await need(browser, ".//label[contains(., 'Preferred transport')]//option[@value='ssh']", editor, 'xpath'));
  await browser.click(await need(browser, '[data-testid="host-transport-back"]', editor));
  await browser.click(await need(browser, button('Save host'), editor, 'xpath'));
  await until('host editor closed', async () => (await browser.find(hostEditor)) ? undefined : true).catch(async error => {
    throw new Error(`${error.message}: ${JSON.stringify(await browser.script("return Array.from(document.querySelectorAll('[role=dialog] input,[role=dialog] select')).map(e=>({p:e.placeholder||e.type,v:e.value,invalid:!e.checkValidity()}))"))}`);
  });
}

/** Open the saved host's connection dialog, paste `privateKey` (it is never remembered) and press Connect. */
async function connectWithKey(browser: WebDriver, privateKey: string) {
  await browser.click(await until('saved host', () => browser.find(`button[aria-label="Connect to ${hostName}"]`)));
  const connect = await until('connection dialog', () => browser.find(`[role="dialog"][aria-label="Connect to ${hostName}"]`));
  await browser.click(await need(browser, button('Private key'), connect, 'xpath'));
  const key = await need(browser, 'textarea', connect);
  await browser.type(key, privateKey);
  expect((await browser.property(key, 'value') as string).replaceAll('\r\n', '\n')).toBe(privateKey);
  await browser.click(await need(browser, button('Connect'), connect, 'xpath'));
  return connect;
}

/** Trust is explicit: the verification dialog must show exactly the server's own fingerprint before the user accepts it. */
async function trustHostKey(browser: WebDriver, fingerprint: string) {
  const trust = await until('host verification', () => browser.find('[role="dialog"][aria-label="Verify this host"]'), 60_000);
  const shown = await browser.text(await need(browser, '[data-testid="host-key-fingerprint"]', trust));
  expect(shown).toBe(fingerprint);
  await browser.click(await need(browser, button('Trust key and connect'), trust, 'xpath'));
  return shown;
}

/** The text a refused connection leaves in its dialog, which stays open and has no terminal behind it. */
async function refusal(browser: WebDriver) {
  const alert = await until('connection refusal', () => browser.find(connectionAlert), 60_000);
  expect(await browser.find(`.terminal-canvas[aria-label="Terminal for ${hostName}"]`)).toBeUndefined();
  return browser.text(alert);
}

/** The connected host's terminal; a refused connection fails at once with what its dialog says. */
const sshScreen = (browser: WebDriver) => until('SSH terminal', async () => {
  const alert = await browser.find(connectionAlert);
  if (alert) throw new Error(`SSH connection failed: ${(await browser.text(alert)).slice(0, 200)}`);
  return browser.find(`.terminal-canvas[aria-label="Terminal for ${hostName}"] .xterm-screen`);
}, 60_000);

/** The Hooks panel, reached the way a user does: Preferences, the Agents page, "Agent hook setup". */
async function openHooksPanel(browser: WebDriver) {
  const preferences = await openPreferences(browser);
  await browser.click(await until('Agents page', () => browser.find('button[data-settings-target="agents"]', preferences)));
  const panel = await until('hooks panel', () => browser.find('details[aria-label="Agent hook setup"]', preferences));
  await browser.click(await need(browser, 'summary', panel));
  return panel;
}

/** Inspect, install and remove OpenCode's hooks in `profile`, each confirmed by the panel's status and by the plugin file on the host. */
async function inspectInstallRemove(browser: WebDriver, panel: string, profile: string, companion: string) {
  // Typing first scrolls the two fields into view; an option of a select below the fold cannot be clicked.
  await browser.type(await need(browser, './/label[contains(., "Host profile directory")]/input', panel, 'xpath'), profile);
  await browser.click(await need(browser, './/label[contains(., "Hook provider")]//option[@value="opencode"]', panel, 'xpath'));
  const press = async (label: string) => browser.click(await until(label, async () => {
    const found = await browser.find(button(label), panel, 'xpath');
    return found && !await browser.property(found, 'disabled') ? found : undefined;
  }));
  const status = (text: string) => until(text, async () => {
    const alert = await browser.find('[role="alert"]', panel);
    if (alert) throw new Error(`Hooks panel: ${(await browser.text(alert)).slice(0, 300)}`);
    return browser.find(element('p', text), panel, 'xpath');
  }, 60_000);
  const unconfigured = 'Hooks need setup or repair.', configured = 'Hooks configured. Live reporting has not been verified.';
  const plugin = join(profile, 'plugins', 'lazysh.js');

  await press('Inspect setup');
  await status(unconfigured);
  expect(await exists(plugin)).toBe(false);
  await press('Install or update hooks');
  await status(configured);
  // The plugin starts the companion that wrote it, by its full path on the host.
  expect((await readFile(plugin, 'utf8')).toLowerCase()).toContain(`[${JSON.stringify(companion)}, 'ingest', '--agent', 'opencode']`.toLowerCase());
  await press('Remove lazysh hooks');
  await status(unconfigured);
  expect(await exists(plugin)).toBe(false);
}

/** Only the job user and SYSTEM hold access, the ACL the companion and the app admit (a data volume grants more by inheritance). */
const restrict = (path: string) => powershell(String.raw`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls.exe ${quote(path)} /inheritance:r /grant:r "*$($sid):(OI)(CI)F" /grant:r '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE) { throw 'icacls failed' }`);

actual('actual Windows installed GUI inspects, installs and removes a Windows profile root on an SSH host through the real companion', async () => {
  let server: OwnedSshServer | undefined = await startOwnedSshServer();
  // Below LOCALAPPDATA, which is a long path; TEMP on the hosted image is an 8.3 name.
  const scratch = await mkdtemp(join(process.env.LOCALAPPDATA!, 'Temp', 'lazysh-hooks-'));
  try {
    await restrict(scratch);
    const profile = join(scratch, 'opencode profile é');
    await mkdir(profile);
    await withInstalledGui('ssh-hooks', async ({ browser, app, installed, owned }) => {
      // The host runs the companion this installer carries, from the managed place the app prefers over PATH. The
      // whole %LOCALAPPDATA%\lazysh root was absent before this case and the uninstall removes it.
      const managed = join(process.env.LOCALAPPDATA!, 'lazysh');
      await mkdir(managed, { recursive: true });
      await restrict(managed);
      const companion = join(managed, 'companion', 'lazysh-agent.exe');
      await mkdir(dirname(companion));
      await copyFile(join(dirname(installed), 'lazysh-agent.exe'), companion);

      await addOwnedSshHost(browser, server!);
      await connectWithKey(browser, server!.privateKey);
      await trustHostKey(browser, server!.fingerprint);
      await sshScreen(browser);
      await inspectInstallRemove(browser, await openHooksPanel(browser), profile, companion);
      expect(server!.output()).toContain(`Accepted publickey for ${server!.username}`);
      console.info(`Windows installed GUI hooks evidence: server=${server!.banner}; profile=${profile}; companion=${companion}; inspected, installed and removed OpenCode hooks over SSH`);
      expect(await owned()).toEqual([app]);
      // Ends whatever the host still runs from the companion, so the uninstall can remove it.
      await server!.stop();
      server = undefined;
    });
  } finally {
    await server?.stop();
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}, 900_000);

actual('actual Windows installed GUI saves a host, trusts the exact host key of an owned Windows OpenSSH server and runs a typed command in its SSH terminal', async () => {
  const server = await startOwnedSshServer();
  try {
    await withInstalledGui('ssh', async ({ browser, app, owned }) => {
      await addOwnedSshHost(browser, server);
      await connectWithKey(browser, server.privateKey);
      const shownFingerprint = await trustHostKey(browser, server.fingerprint);

      const screen = await sshScreen(browser);
      const shown = async () => (await browser.text(screen)).replaceAll(/\s*\n\s*/g, ' ');
      await until('remote shell prompt', async () => (await shown()).toLowerCase().includes(`${server.username.toLowerCase()}>`) ? true : undefined, 30_000);

      // The Windows shell computes the answer, so it is not in the text typed.
      await browser.click(screen);
      await browser.script(challengeTraceStart);
      try {
        await browser.keys('set /a 1234*5678\uE007');
        await until('challenge answer', async () => (await shown()).includes('7006652') ? true : undefined, 30_000);
      } catch (error) {
        const trace = await browser.script(challengeTraceFinish).catch(() => 'unavailable');
        console.error('Owned Windows SSH challenge keydown trace:', JSON.stringify(trace));
        throw error;
      } finally {
        await browser.script(challengeTraceFinish).catch(() => undefined);
      }
      expect(server.output()).toContain(`Accepted publickey for ${server.username}`);
      console.info(`Windows installed GUI SSH evidence: server=${server.banner}; fingerprint shown=${shownFingerprint}; typed 'set /a 1234*5678', the shell answered 7006652 on the terminal screen; log: Accepted publickey for ${server.username}`);
      expect(await owned()).toEqual([app]);
    });
  } finally { await server.stop(); }
}, 900_000);

actual('actual Windows installed GUI refuses a key the owned server rejects and, once the host key is trusted, refuses a replacement server that offers another one', async () => {
  let server: OwnedSshServer | undefined = await startOwnedSshServer();
  try {
    await withInstalledGui('ssh-refused', async ({ browser, app, owned }) => {
      const { port, fingerprint } = server!;
      await addOwnedSshHost(browser, server!);

      // A key the server does not authorize: trusted host key, rejected credential, no terminal.
      const connect = await connectWithKey(browser, (await server!.unauthorizedKey()).privateKey);
      await trustHostKey(browser, fingerprint);
      const rejected = await refusal(browser);
      expect(rejected).toContain('Authentication rejected Check the username and credentials, then try again.');
      // The server saw the attempt and refused it: the log names the failed key for the job user.
      const rejectedLog = server!.output();
      expect(rejectedLog).toContain(`Failed publickey for ${server!.username}`);
      expect(rejectedLog).not.toContain('Accepted');
      await browser.click(await need(browser, button('Cancel'), connect, 'xpath'));
      await until('connection dialog closed', async () => (await browser.find(`[role="dialog"][aria-label="Connect to ${hostName}"]`)) ? undefined : true);

      // The pinned key is all the application trusts: another server at the same address, with the right credential, is refused before it sees one.
      await server!.stop();
      server = undefined;
      server = await startOwnedSshServer({ port });
      expect(server.fingerprint).not.toBe(fingerprint);
      await connectWithKey(browser, server.privateKey);
      const refused = await refusal(browser);
      expect(refused).toContain('The host key changed. Connection blocked.');
      expect(refused).not.toContain(server.fingerprint);
      expect(await browser.find('[role="dialog"][aria-label="Verify this host"]')).toBeUndefined();
      expect(server.output()).not.toMatch(/Accepted|Failed/);
      console.info(`Windows installed GUI SSH refusal evidence: server=${server.banner}; rejected key: ${JSON.stringify(rejected)} (server log tail ${JSON.stringify(rejectedLog.slice(-1200))}); changed host key (${fingerprint} pinned, ${server.fingerprint} offered): ${JSON.stringify(refused)}`);
      expect(await owned()).toEqual([app]);
    });
  } finally { await server?.stop(); }
}, 900_000);

/** The reason the native adapter attaches to its power request (packages/display-idle). */
const awakeReason = 'Supervising agents in lazysh';

actual('actual Windows installed GUI holds a Windows display power request only while the opted-in Agent board is shown', async () => {
  const server = await startOwnedSshServer();
  try {
    await withInstalledGui('keep-awake', async ({ browser, hwnd }) => {
      const appear = (selector: string, using?: 'xpath') => until(selector, () => browser.find(selector, undefined, using));
      const press = async (selector: string, using?: 'xpath') => browser.click(await appear(selector, using));
      // What Windows itself lists, not what the application reports.
      const held = async () => displayRequests(await powershell('powercfg.exe /requests')).filter(entry => entry.includes(awakeReason));
      const holds = (count: number) => until(`${count} display power request(s)`, async () => (await held()).length === count ? true : undefined);
      const stays = async (count: number) => {
        await new Promise(resolve => setTimeout(resolve, 1_500));
        expect(await held()).toHaveLength(count);
      };

      await addOwnedSshHost(browser, server);
      await connectWithKey(browser, server.privateKey);
      await trustHostKey(browser, server.fingerprint);
      // The connected window opens on Connections, where the header still has Workspace tools; the wide Agent board covers it.
      const control = '[data-settings-page="agents"]:not([hidden]) .keep-awake-control';
      const openAgentPreferences = async () => {
        await press('button[aria-label="Workspace tools"]');
        const tools = await appear('[role="dialog"][aria-label="Workspace tools"]');
        await browser.click(await until('Preferences tool', () => browser.find(button('Preferences'), tools, 'xpath')));
        await press('[role="dialog"][aria-label="Preferences"] button[data-settings-target="agents"]');
      };
      /** Flip the switch in Preferences > Agents, which must have been `from`, and close Preferences again. */
      const toggle = async (from: boolean) => {
        await openAgentPreferences();
        const box = await appear(`${control} input[type="checkbox"]:not([disabled])`);
        expect(await browser.property(box, 'checked')).toBe(from);
        await browser.click(box);
        await press('button[aria-label="Close Preferences"]');
        await until('Preferences closed', async () => (await browser.find(control)) ? undefined : true);
      };
      const board = () => press('button[data-workspace-mode="agents"]:not([disabled])');
      const connections = () => press('button[data-workspace-mode="connections"]');

      await appear('button[data-workspace-mode="agents"]:not([disabled])');
      await stays(0);
      await toggle(false);
      await stays(0);
      await board();
      await holds(1);
      const [[owner]] = await held();
      expect(owner).toMatch(/^\[PROCESS\] .*\\lazysh\.exe$/i);

      await showWindow(hwnd, 6);
      await holds(0);
      await stays(0);
      await showWindow(hwnd, 9);
      await holds(1).catch(async error => {
        // Why nothing was asked again shows only in the document and in Preferences.
        const page = await browser.script('return [document.hasFocus(), document.visibilityState]');
        await connections();
        await openAgentPreferences();
        const status = await browser.script(`return window.document.querySelector('.keep-awake-control')?.textContent`);
        console.error(`Windows installed GUI keep-awake after restore: ${JSON.stringify({ page, status })}`);
        throw error;
      });

      await connections();
      await holds(0);
      await board();
      await holds(1);

      await connections();
      await holds(0);
      await toggle(true);
      await board();
      await stays(0);
      console.info(`Windows installed GUI keep-awake evidence: powercfg listed one DISPLAY request for ${owner} only while the opted-in board was shown`);
    });
  } finally { await server.stop(); }
}, 900_000);
