import {expect, test} from 'bun:test';

/** Runs `script` in its own process, so its module mocks reach no other test file, and returns the JSON it prints. */
function isolated(script: string): unknown {
  const result = Bun.spawnSync([process.execPath, '-e', script], {cwd: import.meta.dir});
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.toString());
}

test('the app is reset after a wait that left the WebView selected (#5726)', () => {
  expect(isolated(`
    import {mock} from 'bun:test';
    // Clearing the app ends the WebView's ChromeDriver session; only switching to the WebView again attaches a new one.
    let context = 'WEBVIEW_app', attached = true;
    const stored = [];
    mock.module('@wdio/globals', () => ({browser: {
      options: {},
      getContext: async () => context,
      switchContext: async target => { context = typeof target === 'string' ? target : 'WEBVIEW_app'; attached ||= context !== 'NATIVE_APP'; },
      execute: async script => {
        if (script === 'mobile: clearApp') { attached = false; return; }
        if (context === 'NATIVE_APP' || !attached) throw new Error('invalid session id');
        stored.push('tour-seen');
      },
      activateApp: async () => {},
      waitUntil: async condition => { await condition(); },
    }}));
    const {resetApp} = await import('./app');
    await resetApp();
    console.log(JSON.stringify(stored));
  `)).toEqual(['tour-seen']);
});

test('the host setup card is declined for the saved host before it connects (#5726)', () => {
  expect(isolated(`
    import {mock} from 'bun:test';
    const values = new Map();
    globalThis.localStorage = {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)};
    // The editor's save reaches the host list a moment after the tap, so the first read finds only another host.
    let reads = 0;
    globalThis.window = {__TAURI_INTERNALS__: {invoke: async (command, args, options) => {
      if (command === 'app_lock_status') return {nonce: 'owned'};
      if (options.headers['X-Lazysh-Access'] !== 'owned') throw new Error('locked');
      return [{id: 'other', name: 'other'}, ...(reads++ ? [{id: 'saved', name: 'owned-host'}] : [])];
    }}, dispatchEvent: () => true};
    let atConnect;
    const {setupConsent} = await import('../../src/hostSetup');
    mock.module('@wdio/globals', () => ({browser: {
      options: {},
      getContext: async () => 'WEBVIEW_app',
      execute: async (script, ...args) => script(...args),
      waitUntil: async condition => { while (!await condition()); },
    }}));
    const done = {default: {fill: async () => {}, useTransport: async () => {}, saveHost: async () => {}, signIn: async () => {},
      shownFingerprint: async () => 'print', trustHostKey: async () => {}, connectTo: async () => { atConnect = [setupConsent.read('saved'), setupConsent.read('other')]; }}};
    for (const page of ['home.page', 'components/connect-dialog.component', 'components/host-editor.component', 'components/hosts-list.component'])
      mock.module('../pageobjects/' + page, () => done);
    mock.module('./app', () => ({grantPermission: async () => {}}));
    mock.module('./hosts', () => ({hostName: label => label, readEndpoint: async () => ({})}));
    const {fillAndConnect} = await import('../pageobjects/connect-owned-host');
    await fillAndConnect('owned-host', {kind: 'ssh', host: 'h', port: 22, username: 'u', privateKey: 'k', fingerprint: 'print'});
    console.log(JSON.stringify(atConnect));
  `)).toEqual(['never', null]);
});
