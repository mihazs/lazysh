import {chromium, expect, test, type Page} from '@playwright/test';
import {type ChildProcessWithoutNullStreams, execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {mountHostBrowser} from './fixtures/HostBrowserHarness';

/**
 * The Host browser tool (docs/host-browser.md, "Viewer"): the real tool and canvas, a real headless Chromium that shows
 * a fixture page, and the real relay between them, `lazysh-agent host-browser serve`. The spec stands in for the app's
 * Tauri bridge (apps/client/src-tauri/src/host_browser.rs): it frames the commands onto the relay's standard input
 * and hands the relay's messages back, one pull at a time.
 * Not covered: the Rust bridge and a real SSH channel (their tests are in src-tauri) and a real device.
 */
declare global {interface Window {hostBrowser: ReturnType<typeof mountHostBrowser>}}

const agent = process.env.LAZYSH_TEST_AGENT_BIN ?? fileURLToPath(new URL('../../../target/debug/lazysh-agent', import.meta.url));
const chrome = [process.env.LAZYSH_TEST_CHROME, chromium.executablePath()].find(path => path && existsSync(path));
const available = existsSync(agent) && !!chrome;
// With CI set a missing relay or browser fails the spec instead of skipping it.
test.skip(!available && !process.env.CI, `needs the companion binary (LAZYSH_TEST_AGENT_BIN, here ${agent}) and a Chromium`);

const fixture = `<!doctype html><meta charset=utf-8><title>Fixture &lt;b&gt;page&lt;/b&gt;</title>
<style>html,body{margin:0;height:100%}#top{height:50%;background:#d00}#bottom{height:50%;background:#00d}</style>
<div id=top></div><div id=bottom></div>
<script>
// Every 120 ms the top half changes, so frames keep coming while the page is shown.
let on = false;
setInterval(() => { on = !on; top_.style.background = on ? '#0a0' : '#d00'; }, 120);
const top_ = document.getElementById('top');
</script>`;

/**
 * A page for the input: a click, an exact text and a scroll each turn one of three marks at the top green; a button
 * and an input sit below them, and the page is tall enough to scroll. Sizes are percentages, whatever the tool's size.
 */
const inputFixture = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>input</title>
<style>
html,body{margin:0}body{height:4000px;background:#00d}
#marks{position:fixed;top:0;left:0;right:0;height:6%;display:flex}#marks i{flex:1;background:#888}
#tap{position:fixed;top:6%;left:0;right:0;height:24%;border:0;background:#fa0;font-size:40px}
#t{position:fixed;left:0;right:0;bottom:0;height:20%;width:100%;box-sizing:border-box;font-size:40px}
</style>
<div id=marks><i id=m0></i><i id=m1></i><i id=m2></i></div><button id=tap>tap</button><input id=t autocomplete=off>
<script>
const mark = n => { document.getElementById('m' + n).style.background = '#0a0'; };
tap.addEventListener('click', () => mark(0));
t.addEventListener('input', () => { if (t.value === 'héllo 😀') mark(1); });
addEventListener('scroll', () => { if (scrollY > 100) mark(2); });
</script>`;

const message = (value: object) => {
  const body = Buffer.from(JSON.stringify(value));
  const out = Buffer.alloc(5 + body.length);
  out.writeUInt32BE(1 + body.length, 0);
  out[4] = 1;
  body.copy(out, 5);
  return out;
};

/** What the Rust bridge does for the tool, on top of a real relay process. */
function relayBridge(state: string, url: string, browser: 'chrome' | 'firefox' = 'chrome', binary = chrome) {
  let relay: ChildProcessWithoutNullStreams | undefined;
  let pending = Buffer.alloc(0);
  const queue: Buffer[] = [];
  const wake: (() => void)[] = [];
  const tally = {frames: 0, controls: [] as boolean[], inputs: 0, exitCode: undefined as number | null | undefined};
  const push = (answer: Buffer) => { queue.push(answer); wake.splice(0).forEach(resume => resume()); };
  const send = (value: object) => new Promise<void>((resolve, reject) => {
    const input = relay?.stdin;
    if (!input?.writable) {
      reject(new Error('The host browser ended'));
      return;
    }
    input.write(message(value), error => error ? reject(error) : resolve());
  });
  return {
    tally,
    get running() { return relay !== undefined && tally.exitCode === undefined; },
    async handle(command: string, args: {viewport?: {width: number; height: number; scale?: number}; on?: boolean; input?: object}) {
      if (command === 'host_browser_start') {
        relay = spawn(agent, ['host-browser', 'serve', '--no-sandbox', ...binary ? ['--binary', binary] : []], {env: {...process.env, LAZYSH_STATE_DIR: state}});
        // The write callback rejects the bridge command. The same stream error must not crash the worker.
        relay.stdin.on('error', () => {});
        relay.stdout.on('data', (chunk: Buffer) => {
          pending = Buffer.concat([pending, chunk]);
          for (;;) {
            const length = pending.length >= 4 ? pending.readUInt32BE(0) : 0;
            if (!length || pending.length < 4 + length) return;
            const answer = pending.subarray(4, 4 + length);
            pending = pending.subarray(4 + length);
            if (answer[0] === 2) tally.frames++;
            push(Buffer.from(answer));
          }
        });
        relay.on('exit', code => { tally.exitCode = code; wake.splice(0).forEach(resume => resume()); });
        await send({type: 'open', browser, viewport: args.viewport, url});
        return 'browser-1';
      }
      if (command === 'host_browser_next') {
        if (!queue.length && tally.exitCode === undefined) await Promise.race([new Promise<void>(resume => wake.push(resume)), new Promise(resume => setTimeout(resume, 15_000))]);
        const answer = queue.shift();
        if (answer) return {base64: answer.toString('base64')};
        if (tally.exitCode !== undefined) throw new Error('The host browser ended');
        return {base64: Buffer.from([0]).toString('base64')};
      }
      if (command === 'host_browser_ack') await send({type: 'ack', sequence: (args as {sequence: number}).sequence, decodeMs: (args as {decodeMs?: number}).decodeMs});
      // A frame queued before a pause is dropped, as the bridge does.
      if (command === 'host_browser_pause') { await send({type: 'pause'}); queue.splice(0, queue.length, ...queue.filter(answer => answer[0] !== 2)); }
      if (command === 'host_browser_resume') await send({type: 'resume'});
      if (command === 'host_browser_control') { tally.controls.push(args.on!); await send({type: 'control', on: args.on}); }
      if (command === 'host_browser_input') { tally.inputs++; await send(args.input!); }
      if (command === 'host_browser_stop') await this.stop();
      return undefined;
    },
    async stop() {
      if (!relay || tally.exitCode !== undefined) return;
      if (!relay.stdin.writableEnded) relay.stdin.end();
      for (let waited = 0; tally.exitCode === undefined && waited < 8000; waited += 50) await new Promise(resume => setTimeout(resume, 50));
      if (tally.exitCode === undefined) {
        relay.kill('SIGKILL');
        throw new Error(`Host browser relay did not exit during cleanup. Fixture state retained at ${state}`);
      }
    },
  };
}

type Run = {page: Page; state: string; bridge: ReturnType<typeof relayBridge>; fixtureUrl: string};
async function withHostBrowser(page: Page, body: (run: Run) => Promise<void>, html = fixture, browser: 'chrome' | 'firefox' = 'chrome', binary = chrome) {
  const state = mkdtempSync(join(tmpdir(), 'lazysh-host-browser-viewer-'));
  let server: Server | undefined;
  let bridge: ReturnType<typeof relayBridge> | undefined;
  try {
    server = createServer((_, response) => response.writeHead(200, {'content-type': 'text/html'}).end(html));
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    const fixtureUrl = `http://127.0.0.1:${(server.address() as {port: number}).port}/`;
    execFileSync(agent, ['settings', 'host-browser', 'update', '--expected-revision', '0', '--host-browser-enabled', 'true'], {env: {...process.env, LAZYSH_STATE_DIR: state}});
    bridge = relayBridge(state, fixtureUrl, browser, binary);
    await page.exposeFunction('hostBrowserRelay', (command: string, args: never) => bridge!.handle(command, args));
    await page.goto('/');
    await page.evaluate(async () => {
      const {mountHostBrowser: mount} = await import('/e2e/fixtures/HostBrowserHarness.tsx');
      window.hostBrowser = mount();
    });
    const run = {page, state, bridge, fixtureUrl};
    await body(run);
    return run;
  } finally {
    try {
      await bridge?.stop();
    } finally {
      await new Promise(done => (server ? server.close(done) : done(undefined)));
    }
    rmSync(state, {recursive: true, force: true});
  }
}

const viewState = (page: Page) => page.locator('.host-browser-fixture').getByRole('status');
const profiles = (state: string) => readdirSync(join(state, 'host-browser'), {withFileTypes: true}).filter(entry => entry.isDirectory()).map(entry => join(state, 'host-browser', entry.name));
const browserRunning = (profile: string) => spawnSync('pgrep', ['-f', profile]).status === 0;
type Rgb = {r: number; g: number; b: number};
const colorAt = (page: Page, x: number, y: number) => page.evaluate(({x, y}) => {
  const canvas = document.querySelector('canvas')!;
  const [r, g, b] = canvas.getContext('2d')!.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data;
  return {r, g, b};
}, {x, y});
const isGreen = ({r, g, b}: Rgb) => g > 120 && r < 90 && b < 90;
const isBlue = ({r, g, b}: Rgb) => b > 150 && r < 90 && g < 90;
const isTopHalf = ({r, g, b}: Rgb) => (r > 150 && g < 90 && b < 90) || (g > 100 && r < 90 && b < 90);

test('shows the fixture page through the real relay and leaves no browser or profile behind when it is stopped', async ({page}) => {
  test.setTimeout(120_000);
  await withHostBrowser(page, async ({page, state, bridge, fixtureUrl}) => {
    await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
    // A blank canvas is transparent black: the fixture's red or green top and blue bottom are what it must show.
    await expect.poll(async () => isTopHalf(await colorAt(page, 0.5, 0.2)) && isBlue(await colorAt(page, 0.5, 0.8)), {timeout: 15_000, message: 'the fixture page is drawn'}).toBe(true);
    // The page's title and address are the relay's, drawn as text and never as markup.
    await expect(page.getByText('Fixture <b>page</b>')).toBeVisible();
    await expect(page.getByText(fixtureUrl)).toBeVisible();
    expect(await page.locator('.host-browser-page b').count()).toBe(0);
    // The picture fits the tool whatever the layout: no sideways scroll, and the canvas inside the viewport.
    const canvas = (await page.locator('canvas').boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(canvas.x).toBeGreaterThanOrEqual(0);
    expect(canvas.x + canvas.width).toBeLessThanOrEqual(viewport.width);
    expect(canvas.y + canvas.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const [profile] = profiles(state);
    expect(profile).toBeTruthy();
    expect(browserRunning(profile)).toBe(true);

    await page.getByRole('button', {name: 'Stop browser'}).click();
    await expect(viewState(page)).toHaveText('Closed');
    await expect(page.getByText('The browser was stopped.')).toBeVisible();
    await expect.poll(() => bridge.tally.exitCode, {timeout: 15_000}).toBe(0);
    await expect.poll(() => browserRunning(profile), {timeout: 10_000}).toBe(false);
    expect(existsSync(profile)).toBe(false);
    expect(profiles(state)).toEqual([]);
  });
});

test('the real Firefox relay explains input limits without offering page zoom', async ({page}) => {
  const firefox = process.env.LAZYSH_TEST_FIREFOX;
  test.skip(!firefox || !existsSync(firefox), 'set LAZYSH_TEST_FIREFOX to a supported Firefox binary');
  await withHostBrowser(page, async () => {
    await expect(page.getByText('This browser cannot apply zoom to the page. You can still zoom the view on this device.')).toBeVisible();
    await expect(page.getByText('This browser cannot send text composition; finish composing on this device before sending text.')).toBeVisible();
    await expect(page.getByRole('button', {name: 'Zoom page'})).toHaveCount(0);
    await expect(page.getByRole('switch', {name: 'Control'})).toBeVisible();
  }, fixture, 'firefox', firefox);
});

test('leaving the tool closes the channel, which ends the real browser and removes its profile', async ({page}) => {
  test.setTimeout(120_000);
  await withHostBrowser(page, async ({page, state, bridge}) => {
    await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
    const [profile] = profiles(state);
    await page.evaluate(() => window.hostBrowser.dispose());
    await expect.poll(() => bridge.tally.exitCode, {timeout: 15_000}).toBe(0);
    await expect.poll(() => browserRunning(profile), {timeout: 10_000}).toBe(false);
    expect(profiles(state)).toEqual([]);
  });
});

test('stops the real relay\'s frames within a second of the page being hidden and draws again when it is shown', async ({page}) => {
  test.setTimeout(120_000);
  const {bridge, state} = await withHostBrowser(page, async ({page, bridge}) => {
    await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
    const setVisibility = (state: 'visible' | 'hidden') => page.evaluate(state => {
      Object.defineProperty(document, 'visibilityState', {configurable: true, value: state});
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await expect.poll(() => bridge.tally.frames, {message: 'the animated fixture keeps sending frames'}).toBeGreaterThan(3);

    await setVisibility('hidden');
    await expect(viewState(page)).toHaveText('Paused', {timeout: 1000});
    const stopped = bridge.tally.frames;
    await page.waitForTimeout(1500);
    // At most the frames the relay had already sent when it heard the pause arrive after it.
    expect(bridge.tally.frames - stopped).toBeLessThanOrEqual(2);
    const quiet = bridge.tally.frames;
    await page.waitForTimeout(500);
    expect(bridge.tally.frames).toBe(quiet);

    await setVisibility('visible');
    await expect(viewState(page)).toHaveText('Live', {timeout: 10_000});
    await expect.poll(() => bridge.tally.frames, {timeout: 10_000}).toBeGreaterThan(quiet + 2);
    await expect.poll(async () => isTopHalf(await colorAt(page, 0.5, 0.2)), {timeout: 10_000}).toBe(true);
  });
  expect(bridge.tally.exitCode).toBe(0);
  await expect(bridge.handle('host_browser_ack', {})).rejects.toThrow('The host browser ended');
  expect(existsSync(state)).toBe(false);
});

test('Control is off at the start and a tap does nothing; with Control on the real relay taps, scrolls and types accents and an emoji', async ({page}) => {
  test.setTimeout(120_000);
  await withHostBrowser(page, async ({page, bridge}) => {
    await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
    const control = page.getByRole('switch', {name: 'Control'});
    const canvas = page.locator('canvas');
    const at = async (x: number, y: number) => { const box = (await canvas.boundingBox())!; return {x: box.x + box.width * x, y: box.y + box.height * y}; };
    const touch = async (x: number, y: number) => { const point = await at(x, y); await page.mouse.move(point.x, point.y); await page.mouse.down(); await page.mouse.up(); };
    const marked = (n: number) => expect.poll(async () => isGreen(await colorAt(page, 0.17 + 0.33 * n, 0.03)), {timeout: 15_000, message: `mark ${n} turned green`}).toBe(true);
    await expect.poll(async () => isBlue(await colorAt(page, 0.5, 0.5)), {timeout: 15_000, message: 'the fixture page is drawn'}).toBe(true);

    // Control is off at the start: the tap that works below leaves the page as it was, and nothing was sent.
    await expect(control).toHaveAttribute('aria-checked', 'false');
    await touch(0.5, 0.18);
    await page.waitForTimeout(600);
    expect(isGreen(await colorAt(page, 0.17, 0.03))).toBe(false);
    expect([bridge.tally.inputs, bridge.tally.controls]).toEqual([0, []]);

    await control.click();
    await touch(0.5, 0.18);
    await marked(0);

    // A one-finger drag scrolls the page, which its own scroll listener reports.
    const from = await at(0.5, 0.75);
    const to = await at(0.5, 0.4);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, (from.y + to.y) / 2, {steps: 6});
    await page.mouse.move(to.x, to.y, {steps: 6});
    await page.mouse.up();
    await marked(2);

    // Accents and an emoji reach the page's focused input exactly as typed.
    await touch(0.5, 0.92);
    await page.getByRole('button', {name: 'Keyboard'}).click();
    await page.keyboard.insertText('héllo 😀');
    await marked(1);

    await control.click();
    expect(bridge.tally.controls).toEqual([true, false]);
    const sent = bridge.tally.inputs;
    await touch(0.5, 0.18);
    await page.waitForTimeout(300);
    expect(bridge.tally.inputs).toBe(sent);
  }, inputFixture);
});
