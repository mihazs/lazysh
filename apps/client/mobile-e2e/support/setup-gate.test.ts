import {expect, test} from 'bun:test';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

test('a failed Android worker setup stops the spec and retains the WebView error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lazysh-wdio-setup-'));
  const marker = join(dir, 'spec-ran');
  let webview = false;
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST' && request.url === '/session') response.end(JSON.stringify({value: {sessionId: 'owned', capabilities: {platformName: 'Android', 'appium:automationName': 'UiAutomator2'}}}));
    else if (request.method === 'GET' && request.url === '/session/owned/context') response.end(JSON.stringify({value: webview ? 'WEBVIEW_owned' : 'NATIVE_APP'}));
    else if (request.method === 'POST' && request.url === '/session/owned/context') { response.statusCode = 500; response.end(JSON.stringify({value: {error: 'unknown error', message: 'no WebView', stacktrace: ''}})); }
    else response.end(JSON.stringify({value: null}));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const root = resolve(import.meta.dir, '../../../..'), configPath = pathToFileURL(resolve(import.meta.dir, '../wdio.android.conf.ts')).href;
  try {
    const spec = join(dir, 'spec.e2e.js'), config = join(dir, 'wdio.conf.mts');
    await writeFile(spec, `import {writeFileSync} from 'node:fs'; describe('setup gate', () => { it('must not run', () => writeFileSync(${JSON.stringify(marker)}, 'ran')); });`);
    await writeFile(config, `import {config as android} from ${JSON.stringify(configPath)};\nexport const config = {...android, services: [], onPrepare: undefined, beforeSession: undefined, after: undefined, onComplete: undefined,
      hostname: '127.0.0.1', port: ${(server.address() as {port:number}).port}, path: '/', capabilities: [{platformName: 'Android', 'appium:automationName': 'UiAutomator2'}], specs: [${JSON.stringify(spec)}],
      reporters: ['spec'], logLevel: 'error', connectionRetryCount: 0, waitforTimeout: 50, waitforInterval: 10, specFileRetries: 0};`);
    const run = async (extra: NodeJS.ProcessEnv = {}) => {
      const child = spawn(join(root, 'node_modules/.bin/wdio'), ['run', config], {cwd: root, env: {...process.env, ANDROID_SERIAL: 'owned', ANDROID_HOME: dir, ...extra}, stdio: ['ignore', 'pipe', 'pipe']});
      let output = '';
      child.stdout.on('data', data => { output += String(data); });
      child.stderr.on('data', data => { output += String(data); });
      const code = await new Promise<number | null>((done, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('WDIO setup test timed out')); }, 30_000);
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('close', value => { clearTimeout(timer); done(value); });
      });
      return {code, output};
    };
    const failed = await run();
    expect(await readFile(marker, 'utf8').catch(() => '')).toBe('');
    expect(failed.code).not.toBe(0);
    expect(failed.output).toContain('The app WebView titled "lazysh" did not appear');
    webview = true;
    expect((await run()).code).toBe(0);
    expect(await readFile(marker, 'utf8')).toBe('ran');

    // Real WDIO must stop on an owned-host setup failure and release the acquired device lock.
    const serial = `owned-setup-${process.pid}`, state = join('/tmp', `lazysh-mobile-e2e-${process.getuid?.() ?? 'user'}`);
    const lock = join(state, `lazysh-mobile-e2e-${serial}.lock`), journal = join(state, `lazysh-mobile-e2e-${serial}.journal.json`);
    const adb = join(dir, 'adb');
    await writeFile(adb, '#!/bin/sh\nprintf "null\\n"\n'); await chmod(adb, 0o700);
    await rm(marker);
    await writeFile(config, `import {config as android} from ${JSON.stringify(configPath)};\nexport const config = {...android, services: [], beforeSession: undefined, after: undefined, onComplete: undefined,
      hostname: '127.0.0.1', port: ${(server.address() as {port:number}).port}, path: '/', capabilities: [{platformName: 'Android', 'appium:automationName': 'UiAutomator2'}], specs: [${JSON.stringify(spec)}],
      reporters: ['spec'], logLevel: 'error', connectionRetryCount: 0, waitforTimeout: 50, waitforInterval: 10, specFileRetries: 0};`);
    try {
      const failedHost = await run({ANDROID_SERIAL: serial, ADB: adb, LAZYSH_E2E_HOSTS: 'invalid-host'});
      expect(failedHost.code).not.toBe(0);
      expect(failedHost.output).toContain('invalid-host');
      expect(await readFile(marker, 'utf8').catch(() => '')).toBe('');
      expect(await readFile(lock, 'utf8').catch(() => '')).toBe('');
      expect(await readFile(journal, 'utf8').catch(() => '')).toBe('');
    } finally { await rm(lock, {force:true}); await rm(journal, {force:true}); }
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await rm(dir, {recursive: true, force: true});
  }
}, 75_000);
