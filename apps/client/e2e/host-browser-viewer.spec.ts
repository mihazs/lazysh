import {chromium, expect, test, type Page} from '@playwright/test';
import {type ChildProcessWithoutNullStreams, execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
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

// Changing blocks make JPEG frames large enough for the shaped slow link to matter.
const noise = `<!doctype html><title>Noise</title><style>body{margin:0}canvas{display:block}</style>
<canvas width=412 height=915></canvas><script>
const context=document.querySelector('canvas').getContext('2d');
function draw(){for(let i=0;i<400;i++){context.fillStyle=\`rgb(\${Math.random()*255|0},\${Math.random()*255|0},\${Math.random()*255|0})\`;context.fillRect(Math.random()*412,Math.random()*915,60,60);}requestAnimationFrame(draw)}draw();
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

type Link = {mbps:number; roundTripMs:number};

/** What the Rust bridge does for the tool, on top of a real relay process. */
function relayBridge(state: string, url: string, link?: Link, browser: 'chrome' | 'firefox' = 'chrome', binary = chrome) {
  let relay: ChildProcessWithoutNullStreams | undefined;
  let pending = Buffer.alloc(0);
  const queue: Buffer[] = [];
  const wake: (() => void)[] = [];
  const tally = {frames: 0, commands: [] as string[], controls: [] as boolean[], inputs: 0, exitCode: undefined as number | null | undefined, started:0, acks:0, rungs:[] as {rung:string;at:number}[]};
  const startup = {page:false, paused:false, running:0, pinnedMinimal:false, loadFailures:0, refusals:0, closed:false, framesPulled:0};
  let linkFree=0;
  const timers=new Set<ReturnType<typeof setTimeout>>();
  const later=(fn:()=>void,ms:number)=>{const timer=setTimeout(()=>{timers.delete(timer);fn();},ms);timers.add(timer);};
  const cancelDelayed=()=>{for(const timer of timers)clearTimeout(timer);timers.clear();};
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
    startup,
    get running() { return relay !== undefined && tally.exitCode === undefined; },
    get pid() { return relay?.pid; },
    async handle(command: string, args: {viewport?: {width: number; height: number; scale?: number}; on?: boolean; input?: object; url?: string; attach?: {id: string; kind: string}}) {
      if (command === 'host_browser_discover') return JSON.parse(execFileSync(agent, ['host-browser', 'discover'], {env: {...process.env, LAZYSH_STATE_DIR: state}}).toString());
      if (command === 'host_browser_start') {
        // A start after a stop is a new relay: what the old one left is not the new one's.
        tally.exitCode = undefined; pending = Buffer.alloc(0); queue.length = 0;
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
            if (answer[0] === 2) {
              tally.frames++;tally.started ||= Date.now();
              if(link) {linkFree=Math.max(linkFree,Date.now())+answer.length*8/(link.mbps*1000);later(()=>push(Buffer.from(answer)),Math.max(0,linkFree+link.roundTripMs/2-Date.now()));continue;}
            } else if(answer[0] === 1) {
              const value=JSON.parse(answer.subarray(1).toString());
              if(value.type==='quality') {
                tally.rungs.push({rung:value.rung,at:Date.now()});
                startup.pinnedMinimal ||= value.rung==='minimal' && value.pinned===true;
              }
              if(value.type==='page' && value.url===url)startup.page=true;
              if(value.type==='state' && value.state==='paused')startup.paused=true;
              if(value.type==='state' && value.state==='running')startup.running++;
              if(value.type==='loadFailed')startup.loadFailures++;
              if(value.type==='refused')startup.refusals++;
              if(value.type==='closed')startup.closed=true;
            }
            push(Buffer.from(answer));
          }
        });
        const started = relay;
        relay.on('exit', code => { if (relay === started) tally.exitCode = code; wake.splice(0).forEach(resume => resume()); });
        // The address the tool asked for, as the native command passes it on; a spec that asks for none gets the fixture page.
        await send(args.attach
          ? {type: 'open', browser: args.attach.kind, viewport: args.viewport, attach: {id: args.attach.id, acknowledged: true}}
          : {type: 'open', browser, viewport: args.viewport, url: args.url ?? url});
        return 'browser-1';
      }
      if (command === 'host_browser_next') {
        if (!queue.length && tally.exitCode === undefined) await Promise.race([new Promise<void>(resume => wake.push(resume)), new Promise(resume => setTimeout(resume, 15_000))]);
        const answer = queue.shift();
        if (answer) {
          if(answer[0]===2)startup.framesPulled++;
          return {base64: answer.toString('base64')};
        }
        if (tally.exitCode !== undefined) throw new Error('The host browser ended');
        return {base64: Buffer.from([0]).toString('base64')};
      }
      if (command === 'host_browser_navigate') await send((args as {action: object}).action);
      if (command === 'host_browser_ack') {const ack=()=>{tally.acks++;void send({type: 'ack', sequence: (args as {sequence: number}).sequence, decodeMs: (args as {decodeMs?: number}).decodeMs}).catch(()=>{});};if(link)later(ack,link.roundTripMs/2);else ack();}
      // A frame queued before a pause is dropped, as the bridge does.
      if (command === 'host_browser_pause') { tally.commands.push('pause'); await send({type: 'pause'}); queue.splice(0, queue.length, ...queue.filter(answer => answer[0] !== 2)); }
      if (command === 'host_browser_quality') { const dataSaver = (args as {dataSaver: boolean}).dataSaver; tally.commands.push(dataSaver ? 'minimal' : 'auto'); await send({type: 'quality', rung: dataSaver ? 'minimal' : 'auto'}); }
      if (command === 'host_browser_resume') { tally.commands.push('resume'); await send({type: 'resume'}); }
      if (command === 'host_browser_control') { tally.controls.push(args.on!); await send({type: 'control', on: args.on}); }
      if (command === 'host_browser_input') { tally.inputs++; await send(args.input!); }
      if (command === 'host_browser_stop') await this.stop();
      return undefined;
    },
    async stop() {
      cancelDelayed();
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
async function withHostBrowser(page: Page, body: (run: Run) => Promise<void>, dataSaver = false, link?: Link, html = fixture, browser: 'chrome' | 'firefox' = 'chrome', binary = chrome, asked?: (fixtureUrl: string) => string) {
  const state = mkdtempSync(join(tmpdir(), 'lazysh-host-browser-viewer-'));
  let server: Server | undefined;
  let bridge: ReturnType<typeof relayBridge> | undefined;
  try {
    server = createServer((_, response) => response.writeHead(200, {'content-type': 'text/html'}).end(link ? noise : html));
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    const fixtureUrl = `http://127.0.0.1:${(server.address() as {port: number}).port}/`;
    execFileSync(agent, ['settings', 'host-browser', 'update', '--expected-revision', '0', '--host-browser-enabled', 'true'], {env: {...process.env, LAZYSH_STATE_DIR: state}});
    bridge = relayBridge(state, fixtureUrl, link, browser, binary);
    await page.exposeFunction('hostBrowserRelay', (command: string, args: never) => bridge!.handle(command, args));
    await page.goto('/');
    if(dataSaver) await page.evaluate(()=>localStorage.setItem('lazysh.hostBrowserDataSaver.v1','true'));
    const first = asked?.(fixtureUrl);
    await page.evaluate(async first => {
      const {mountHostBrowser: mount} = await import('/e2e/fixtures/HostBrowserHarness.tsx');
      window.hostBrowser = mount(first ? {url: first, id: 1} : undefined);
    }, first);
    const run = {page, state, bridge, fixtureUrl};
    await body(run);
    return run;
  } finally {
    try {
      await bridge?.stop();
    } finally {
      await new Promise(done => (server ? server.close(done) : done(undefined)));
    }
    // The relay exits before Chromium has finished writing its profile, and a profile removed under it comes back (ENOTEMPTY).
    for (let waited = 0; browserRunning(state) && waited < 10_000; waited += 100) await new Promise(resume => setTimeout(resume, 100));
    rmSync(state, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
}

const viewState = (page: Page) => page.locator('.host-browser-fixture .host-browser-state');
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
    await expect(page.locator('.host-browser-page').getByText('Fixture <b>page</b>')).toBeVisible();
    await expect(page.locator('.host-browser-page').getByText(fixtureUrl)).toBeVisible();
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
  }, false, undefined, fixture, 'firefox', firefox);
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

    const hiddenAt = Date.now();
    await setVisibility('hidden');
    await expect(viewState(page)).toHaveText('Paused', {timeout: 1000});
    const stopped = bridge.tally.frames;
    // Frames already queued in the relay or the pipe may still land under load: wait until the count holds across two samples.
    const sampleMs = 250;
    let sample = -1;
    let changedAt = hiddenAt;
    await expect.poll(() => {
      const unchanged = bridge.tally.frames === sample;
      sample = bridge.tally.frames;
      if (!unchanged) changedAt = Date.now();
      return unchanged;
    }, {intervals: [sampleMs], timeout: 5000, message: 'the relay stops sending frames after the pause'}).toBe(true);
    expect(changedAt - hiddenAt, 'the frames stopped within a second of the pause').toBeLessThanOrEqual(1000);
    // At most the frames the relay had already sent when it heard the pause arrive after it.
    expect(bridge.tally.frames - stopped).toBeLessThanOrEqual(2);
    const quiet = bridge.tally.frames;
    await page.waitForTimeout(sampleMs);
    expect(bridge.tally.frames).toBe(quiet);

    await setVisibility('visible');
    await expect(viewState(page)).toHaveText('Live', {timeout: 10_000});
    await expect.poll(() => bridge.tally.frames, {timeout: 10_000}).toBeGreaterThan(quiet + 2);
    await expect.poll(async () => isTopHalf(await colorAt(page, 0.5, 0.2)), {timeout: 10_000}).toBe(true);
  });
  expect(bridge.tally.exitCode).toBe(0);
  // An acknowledgement after the exit is swallowed by design; a command the caller awaits is not.
  await expect(bridge.handle('host_browser_pause', {})).rejects.toThrow('The host browser ended');
  expect(existsSync(state)).toBe(false);
});


test('starts a real relay in Data saver before drawing the first frame', async ({page}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const draw=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(...args: Parameters<typeof draw>) {
      const state=window as unknown as {firstHostBrowserDraw?: boolean};
      state.firstHostBrowserDraw ??= document.querySelector('.host-browser')?.textContent?.includes('Quality: Minimal (fixed)') === true;
      return draw.apply(this,args);
    };
  });
  await withHostBrowser(page, async ({page, bridge}) => {
    try {
      await expect(page.getByText('Quality: Minimal (fixed)')).toBeVisible({timeout:30_000});
      await expect(viewState(page)).toHaveText('Live', {timeout:30_000});
    } catch(error) {
      console.info('Owned Data Saver startup',JSON.stringify({...bridge.startup, commands:bridge.tally.commands.slice(0,6),
        framesReceived:bridge.tally.frames,rendererAcks:bridge.tally.acks,relayRunning:bridge.running,exitCode:bridge.tally.exitCode}));
      throw error;
    }
    expect(bridge.tally.commands.slice(0,3)).toEqual(['pause','minimal','resume']);
    expect(await page.evaluate(()=>(window as unknown as {firstHostBrowserDraw?:boolean}).firstHostBrowserDraw)).toBe(true);
    expect(await page.locator('canvas').isVisible()).toBe(true);
    await page.evaluate(async()=>{ const settings=await import('/src/hostBrowserConfirmation.ts');settings.setHostBrowserDataSaver(false); });
    await expect.poll(()=>bridge.tally.commands.includes('auto')).toBe(true);
    await expect(page.getByText('Quality: High', {exact:true})).toBeVisible();
    await page.getByRole('button', {name:'Stop browser'}).click();
    await expect.poll(()=>bridge.tally.exitCode, {timeout:15_000}).toBe(0);
  }, true);
});

for(const [mbps,roundTripMs,expected] of [[50,10,'high'],[20,40,'high'],[1.5,150,'minimal']] as const) {
  test(`the real viewer settles on ${expected} over ${mbps} Mbps`,async({page})=>{
    test.setTimeout(120_000);
    await page.setViewportSize({width:412,height:915});
    await withHostBrowser(page,async({bridge})=>{
      await expect.poll(()=>bridge.tally.started,{timeout:30_000}).toBeGreaterThan(0);
      await page.waitForTimeout(6500);
      const {rungs,started}=bridge.tally;
      expect(rungs.length).toBeGreaterThan(0);
      expect(bridge.tally.acks).toBeGreaterThan(0);
      await expect(page.getByText(`Quality: ${expected[0].toUpperCase()}${expected.slice(1)}`,{exact:true})).toBeVisible();
      expect(await page.locator('canvas').evaluate(canvas=>canvas.getContext('2d')!.getImageData(1,1,1,1).data[3])).toBeGreaterThan(0);
      expect(rungs.at(-1)?.rung,JSON.stringify(rungs)).toBe(expected);
      expect(rungs.at(-1)!.at-started,JSON.stringify(rungs)).toBeLessThanOrEqual(5000);
    },false,{mbps,roundTripMs});
  });
}

function cpuSampler() {
  const ticks=Number(execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'}).trim());
  const snapshot=(root:number)=>{
    const rows=new Map<number,{parent:number;start:string;ticks:number}>();
    for(const name of readdirSync('/proc')) {
      if(!/^\d+$/.test(name))continue;
      try {const raw=readFileSync(`/proc/${name}/stat`,'utf8'),fields=raw.slice(raw.lastIndexOf(')')+2).split(' ');
        rows.set(Number(name),{parent:Number(fields[1]),start:fields[19],ticks:Number(fields[11])+Number(fields[12])});
      } catch { /* A process may exit between listing and reading /proc. */ }
    }
    const owned=new Set([root]);let grew=true;
    while(grew){grew=false;for(const [pid,row] of rows)if(owned.has(row.parent)&&!owned.has(pid)){owned.add(pid);grew=true;}}
    if(!rows.has(root)||owned.size<2)throw new Error('Owned browser process tree is unavailable');
    return new Map([...rows].filter(([pid])=>owned.has(pid)));
  };
  return async(root:number,duration:number)=>{
    const started=performance.now();let before=snapshot(root),cpu=0;
    while(performance.now()-started<duration){
      await new Promise(resolve=>setTimeout(resolve,250));const after=snapshot(root);
      for(const [pid,row] of after){const old=before.get(pid);if(old?.start===row.start)cpu+=Math.max(0,row.ticks-old.ticks);}
      before=after;
    }
    return Math.round(100*cpu/ticks/((performance.now()-started)/1000));
  };
}

// Optional host measurement; process-tree snapshots can miss short-lived children.
test('measures host CPU while the viewer hides and resumes',async({page})=>{
  const workload=process.env.LAZYSH_MEASURE_BROWSER_CPU;
  test.skip(process.platform!=='linux' || !['1','busy'].includes(workload??''),'manual Linux CPU measurement');
  test.setTimeout(120_000);
  const sample=cpuSampler();
  await page.setViewportSize({width:412,height:915});
  await withHostBrowser(page,async({bridge})=>{
    await expect(viewState(page)).toHaveText('Live',{timeout:30_000});
    await expect(page.getByText('Quality: High',{exact:true})).toBeVisible();
    await expect.poll(()=>bridge.tally.frames).toBeGreaterThan(3);
    const pid=bridge.pid!;expect(pid).toBeGreaterThan(0);
    const active=await sample(pid,3000);
    await expect(page.getByText('Quality: High',{exact:true})).toBeVisible();
    await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
    await expect(viewState(page)).toHaveText('Paused',{timeout:1000});
    const before=bridge.tally.frames,hiddenFirst:number[]=[];
    for(let i=0;i<4;i++)hiddenFirst.push(await sample(pid,500));
    const quiet=bridge.tally.frames,hiddenNext=await sample(pid,2000);
    expect(quiet-before).toBeLessThanOrEqual(2);expect(bridge.tally.frames).toBe(quiet);
    // Idle: no more than half the same run's active CPU, or 10% of a core on a light page. The page itself keeps running when hidden, so zero is not the bar.
    const idle=Math.max(10,active/2),settled=(hiddenFirst[2]+hiddenFirst[3])/2;
    expect(settled,'the host CPU is idle between 1 and 2 seconds after the pause').toBeLessThanOrEqual(idle);
    expect(hiddenNext,'the host CPU stays idle in the following 2 seconds').toBeLessThanOrEqual(idle);
    await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});
    await expect(viewState(page)).toHaveText('Live',{timeout:10_000});
    const resumed=await sample(pid,3000);
    console.info('Owned relay and browser CPU, percent of one core',JSON.stringify({active,hiddenFirst,hiddenNext,resumed}));
  },false,workload==='busy'?{mbps:50,roundTripMs:10}:undefined);
});

/** A Chromium the spec runs itself with a debug port, as a user would: the relay neither started it nor may stop it. */
async function ownedBrowser(url = 'about:blank') {
  const profile = mkdtempSync(join(tmpdir(), 'lazysh-browser-owned-'));
  const child = spawn(chrome!, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-networking', '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', url], {stdio: 'ignore'});
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  const until = async (done: () => boolean, tries: number) => { for (let i = 0; !done() && i < tries; i++) await new Promise(resolve => setTimeout(resolve, 100)); };
  const close = async () => {
    if (!exited()) child.kill('SIGTERM');
    await until(exited, 80);
    if (!exited()) { child.kill('SIGKILL'); await until(exited, 30); }
    if (!exited()) throw new Error('Owned browser did not exit');
    await until(() => !browserRunning(profile), 80);
    if (browserRunning(profile)) throw new Error('Owned browser children did not exit');
    rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  };
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    await expect.poll(() => existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n'), {timeout: 15_000}).toBe(true);
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
    expect(port).toBeGreaterThan(0);
    return {child, port, close, exited};
  } catch (error) {
    await close();
    throw error;
  }
}

// Compare the same page without a screencast in a separately owned Chromium profile.
test('measures the busy page without a screencast',async()=>{
  test.skip(process.platform!=='linux'||process.env.LAZYSH_MEASURE_BROWSER_CPU!=='baseline','manual Linux CPU baseline');
  test.setTimeout(120_000);
  const server=createServer((_,response)=>response.writeHead(200,{'content-type':'text/html'}).end(noise));
  let owned:Awaited<ReturnType<typeof ownedBrowser>>|undefined;
  let browser:Awaited<ReturnType<typeof chromium.connectOverCDP>>|undefined;
  try {
    await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
    const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/`;
    owned=await ownedBrowser();
    browser=await chromium.connectOverCDP(`http://127.0.0.1:${owned.port}`);
    const page=await browser.contexts()[0].newPage();
    await page.setViewportSize({width:412,height:915});await page.goto(url);
    await page.waitForTimeout(1000);
    const cpu=await cpuSampler()(owned.child.pid!,3000);
    console.info('Owned Chromium without screencast, percent of one core',cpu);
  } finally {
    try {await browser?.close();} finally {
      try {await owned?.close();} finally {await new Promise<void>(done=>server.close(()=>done()));}
    }
  }
});

// The process scan that finds a browser with its own profile folder is Linux only.
test('attaches to a browser the user runs only after the warning is acknowledged, and leaves it and its tabs running', async ({page}) => {
  test.skip(process.platform !== 'linux', 'discovery of a custom profile folder needs /proc');
  test.setTimeout(120_000);
  const theirs = createServer((_, response) => response.writeHead(200, {'content-type': 'text/html'}).end('<title>Their page</title><body style="background:#0a0">'));
  let owned: Awaited<ReturnType<typeof ownedBrowser>> | undefined;
  try {
    await new Promise<void>(done => theirs.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(theirs.address() as {port: number}).port}/`;
    owned = await ownedBrowser(url);
    const {port, exited} = owned;
    const tabs = async () => ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {type: string; url: string}[]).filter(target => target.type === 'page').map(target => target.url);
    await expect.poll(tabs).toEqual([url]);
    await withHostBrowser(page, async ({page, state, bridge}) => {
      await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
      // Only this spec's browser is offered: the machine may run other debuggable browsers of the same user.
      const handle = bridge.handle.bind(bridge);
      bridge.handle = async (command, args) => {
        const answer = await handle(command, args);
        return command === 'host_browser_discover' ? {...answer as object, browsers: (answer as {browsers: {id: string}[]}).browsers.filter(browser => browser.id === `chrome-${port}`)} : answer;
      };
      await page.getByRole('button', {name: 'Attach to your browser'}).click();
      await expect(page.getByRole('note')).toContainText('Cookies and signed-in sessions');
      await expect(page.getByRole('radio')).toBeChecked();
      const attach = page.getByRole('button', {name: 'Attach', exact: true});
      await expect(attach).toBeDisabled();
      await page.getByRole('checkbox', {name: 'I understand what attaching exposes'}).check();
      await attach.click();
      await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
      await expect(page.locator('.host-browser-page').getByText('Their page')).toBeVisible();
      await expect.poll(async () => isGreen(await colorAt(page, 0.5, 0.5)), {timeout: 15_000, message: 'their page is drawn'}).toBe(true);
      // Attaching started no browser of the relay's own.
      expect(profiles(state)).toEqual([]);
      await page.getByRole('button', {name: 'Detach'}).click();
      await expect(page.getByText('Detached. Your browser and its tabs were left as they were.')).toBeVisible();
      await expect.poll(() => bridge.tally.exitCode, {timeout: 15_000}).toBe(0);
      expect(exited()).toBe(false);
      expect(await tabs()).toEqual([url]);
    });
  } finally {
    try {await owned?.close();} finally {await new Promise(done => theirs.close(done));}
  }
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
  }, false, undefined, inputFixture);
});

test('navigates and switches tabs through the real relay', async ({page}) => {
  test.setTimeout(120_000);
  await withHostBrowser(page, async ({page, fixtureUrl}) => {
    await expect(viewState(page)).toHaveText('Live', {timeout:30_000});
    const controls=page.getByRole('region',{name:'Browser navigation'});
    const address=controls.getByRole('textbox',{name:'Address'});
    await expect(address).toHaveValue(fixtureUrl);
    await address.fill(`${fixtureUrl}next`); await address.press('Enter');
    await expect(address).toHaveValue(`${fixtureUrl}next`);
    await controls.getByRole('button',{name:'Back',exact:true}).click();
    await expect(address).toHaveValue(fixtureUrl);
    await controls.getByRole('button',{name:'Reload',exact:true}).click();
    await expect(address).toHaveValue(fixtureUrl);
    await controls.getByRole('button',{name:'New tab'}).click();
    await expect(address).toHaveValue('about:blank');
    await controls.getByRole('button',{name:/Fixture/}).first().click();
    await expect(address).toHaveValue(fixtureUrl);
  });
});

test('opens the address it was asked for, and shows that page and its title instead of a blank one', async ({page}) => {
  test.setTimeout(120_000);
  await withHostBrowser(page, async ({page, fixtureUrl}) => {
    await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
    await expect(page.locator('.host-browser-page').getByText(`${fixtureUrl}asked?first=1`)).toBeVisible();
    await expect(page.locator('.host-browser-page').getByText('Fixture <b>page</b>')).toBeVisible();
    await expect.poll(async () => isTopHalf(await colorAt(page, 0.5, 0.2)) && isBlue(await colorAt(page, 0.5, 0.8)), {timeout: 15_000}).toBe(true);
    await expect(page.getByText('No page is open.', {exact: false})).toHaveCount(0);
  }, false, undefined, fixture, 'chrome', chrome, fixtureUrl => `${fixtureUrl}asked?first=1`);
});

test('says why an unreachable address did not load, and loads it when Try again finds the page', async ({page}) => {
  test.setTimeout(120_000);
  // A port that nothing listens on yet.
  const probe = createServer();
  await new Promise<void>(done => probe.listen(0, '127.0.0.1', done));
  const port = (probe.address() as {port: number}).port;
  await new Promise(done => probe.close(done));
  const address = `http://127.0.0.1:${port}/later`;
  await withHostBrowser(page, async ({page}) => {
    const card = page.getByRole('alert');
    await expect(card).toContainText('Nothing answered at this address, or it refused the connection.', {timeout: 30_000});
    await expect(card).toContainText(address);
    const late = createServer((_, response) => response.writeHead(200, {'content-type': 'text/html'}).end(fixture));
    await new Promise<void>(done => late.listen(port, '127.0.0.1', done));
    try {
      await card.getByRole('button', {name: 'Try again'}).click();
      await expect(viewState(page)).toHaveText('Live', {timeout: 30_000});
      await expect(page.locator('.host-browser-page').getByText('Fixture <b>page</b>')).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally {
      await new Promise(done => late.close(done));
    }
  }, false, undefined, fixture, 'chrome', chrome, () => address);
});

for (const address of ['file:///etc/passwd', 'javascript:alert(1)']) {
  test(`refuses ${address.split(':')[0]}: as an address before any page loads`, async ({page}) => {
    test.setTimeout(120_000);
    await withHostBrowser(page, async ({page, bridge}) => {
      await expect(viewState(page)).toHaveText('Closed', {timeout: 30_000});
      await expect(page.getByRole('alert')).toContainText('refused the address');
      await expect.poll(() => bridge.tally.exitCode, {timeout: 15_000}).not.toBeUndefined();
      expect(bridge.tally.frames).toBe(0);
    }, false, undefined, fixture, 'chrome', chrome, () => address);
  });
}
