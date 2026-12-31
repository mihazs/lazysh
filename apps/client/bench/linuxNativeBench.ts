// Linux desktop half of the renderer shootout (#1323): xterm.js against the native engine in one packaged app, same run,
// same workloads (W0, W2 to W4, W9), decided by the rules of androidCompare.ts.
// Usage: bun bench/linuxNativeBench.ts <app binary> <tauri-driver> <out.json> [repetitions]
// Needs kwin_wayland, WebKitWebDriver, dbus-run-session and python3; everything runs in a private headless KWin with its own HOME.
// W9_QUIET=1 sends no output before W9 (no W2 to W4), to tell what a pane costs from what output left free in a page.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { compareRecords, renderVerdict } from './androidCompare';
import { fromMemoryCheckpoints, perRun, type Arm, type EvidenceRecord, type Measurement, type MemoryCheckpoint, type MetricId } from './androidEvidence';
import { ansiColor, fullScreenRedraw, plainText, type Geometry, type Workload } from './workloads';

export const ENGINES = { xterm: 'xterm', native: 'native-wgpu' } as const;
type Engine = keyof typeof ENGINES;
const STREAMS = [
  ['W2', (g: Geometry) => plainText({ bytes: 4 << 20, ...g, seed: 20 })],
  ['W3', (g: Geometry) => ansiColor({ bytes: 2 << 20, ...g, seed: 30 })],
  ['W4', (g: Geometry) => fullScreenRedraw({ frames: 1500, ...g, seed: 40 })],
] as const;
/** Both engines draw this grid; their cells differ in size, so each gets the window that fits it. */
const GRID: Geometry = { cols: 100, rows: 26 };
const IDLE_MS = 30_000;
const TICK_MS = 10; // USER_HZ is 100 on Linux

/** Where the cursor ends after the workload's bytes, 1-based row and column: the last visible row, after its text. */
export const expectedCursor = (workload: Workload, { rows }: Geometry) => [rows, workload.screen[rows - 1].length + 1];

/** One measurement per (adapter, workload, variant, metric) over the repetitions; a repetition that was wrong marks it wrong. */
export function fold(measurements: Measurement[]): Measurement[] {
  const groups = new Map<string, Measurement[]>();
  for (const m of measurements) {
    const key = [m.adapter, m.workload, m.variant, m.metric].join('\0');
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return [...groups.values()].map(([first, ...rest]) => {
    const all = [first, ...rest];
    return perRun({ adapter: first.adapter, workload: first.workload, variant: first.variant, metric: first.metric, correct: all.every(m => m.correct) }, all.flatMap(m => m.values))!;
  });
}

/** The app's own processes (app, WebKit, companion); the shells it runs and what they start are not the terminal engine. */
function processes(root: number): number[] {
  const children = readdirSync(`/proc/${root}/task`).flatMap(task => read(`/proc/${root}/task/${task}/children`).trim().split(' ')).filter(Boolean).map(Number);
  return [root, ...[...new Set(children)].filter(pid => /^(WebKit|lazysh|bwrap|xdg-dbus)/.test(comm(pid))).flatMap(processes)];
}
const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
const comm = (pid: number) => read(`/proc/${pid}/comm`).trim();
const cpuMs = (pids: number[]) => pids.reduce((sum, pid) => {
  const fields = read(`/proc/${pid}/stat`).split(') ').pop()!.split(' ');
  return sum + (Number(fields[11] ?? 0) + Number(fields[12] ?? 0)) * TICK_MS;
}, 0);
const wakeups = (pids: number[]) => pids.reduce((sum, pid) => sum + readdirSync(`/proc/${pid}/task`).reduce((n, task) =>
  n + Number(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(read(`/proc/${pid}/task/${task}/status`))?.[1] ?? 0), 0), 0);
const pssKiB = (pids: number[]) => pids.reduce((sum, pid) => sum + Number(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0), 0);

async function until<T>(stage: string, probe: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await delay(100)) {
    const value = await probe();
    if (value) return value;
  }
  throw new Error(`timed out: ${stage}`);
}

async function main(binary: string, driver: string, out: string, repetitions: number) {
  const root = mkdtempSync('/tmp/lzb.'), port = 40000 + Math.floor(Math.random() * 9000);
  for (const name of ['home', 'rt', 'config', 'data', 'cache']) mkdirSync(join(root, name), { mode: 0o700 });
  const script = (name: string, body: string) => { const path = join(root, name); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path; };
  // The app also runs $SHELL with arguments (environment probes); only a bare start is a terminal.
  const shell = script('shell.sh', `[ $# -gt 0 ] && exec /bin/sh "$@"\nexec python3 -I ${join(import.meta.dirname, 'linuxNativePty.py')} ${root}`);
  const session = script('session.sh', `kwin_wayland --virtual --width 1280 --height 900 --no-lockscreen --no-global-shortcuts --socket lzb >${root}/kwin.log 2>&1 &
for i in $(seq 100); do [ -S ${root}/rt/lzb ] && break; sleep 0.1; done
export WAYLAND_DISPLAY=lzb GDK_BACKEND=wayland
exec ${resolve(driver)} --port ${port} --native-port ${port + 1} --native-driver /usr/bin/WebKitWebDriver >${root}/driver.log 2>&1`);
  // Only the accessibility bus is activatable: without it the app cannot rule out a screen reader and refuses native, and with the
  // system's service files portals and gvfs would mount FUSE file systems under the temporary runtime directory.
  mkdirSync(join(root, 'services'));
  copyFileSync('/usr/share/dbus-1/services/org.a11y.Bus.service', join(root, 'services', 'org.a11y.Bus.service'));
  writeFileSync(join(root, 'bus.conf'), `<busconfig><type>session</type><listen>unix:tmpdir=${root}/rt</listen><auth>EXTERNAL</auth><servicedir>${root}/services</servicedir><policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>`);
  const desktop = spawn('dbus-run-session', [`--config-file=${join(root, 'bus.conf')}`, '--', session], {
    detached: true, stdio: 'ignore',
    env: { PATH: '/usr/bin:/bin', HOME: join(root, 'home'), XDG_RUNTIME_DIR: join(root, 'rt'), XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'), XDG_CACHE_HOME: join(root, 'cache'),
      SHELL: shell, LANG: 'C.UTF-8', ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}) },
  });
  const webdriver = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}/session${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const { value } = await response.json() as { value: any };
    if (!response.ok) throw new Error(`WebDriver ${method} ${path}: ${JSON.stringify(value)}`);
    return value;
  };
  let sent = 0, id = '';
  const js = (code: string, ...args: unknown[]) => webdriver('POST', `/${id}/execute/sync`, { script: code, args });
  const click = (selector: string, text = '') => js(`[...document.querySelectorAll(arguments[0])].find(e => e.innerText.includes(arguments[1])).click()`, selector, text);
  const agents = () => read(join(root, 'agents')).split('\n').filter(Boolean).map(Number).filter(pid => existsSync(`/proc/${pid}`));
  async function ask(agent: number, command: object): Promise<any> {
    const answer = join(root, `answer.${++sent}`);
    writeFileSync(join(root, `cmd.${agent}`), JSON.stringify({ ...command, out: answer }) + '\n');
    const result = JSON.parse(await until(`answer to ${JSON.stringify(command)}`, () => read(answer), 300_000));
    if (result.error) throw new Error(result.error);
    return result;
  }
  async function open() {
    const before = agents();
    await click('button', 'Open local terminal');
    return until('a local terminal', () => agents().find(pid => !before.includes(pid)));
  }
  async function close(count: number) {
    for (let i = 0; i < count; i++) {
      const before = agents().length;
      await js(`document.querySelector('button[aria-label="Disconnect Local terminal"]').click()`);
      await until('the closed shell', () => agents().length < before);
    }
  }
  async function launch(engine: Engine, blink: boolean) {
    id = (await webdriver('POST', '', { capabilities: { alwaysMatch: { 'tauri:options': { application: resolve(binary) } } } })).sessionId;
    await js(`localStorage.clear(); localStorage.setItem('lazysh.terminal.backend', arguments[0]); localStorage.setItem('lazysh.preferences.v1', JSON.stringify({cursorBlink: arguments[1]})); location.reload()`, engine, blink);
    await delay(3000);
    const agent = await open();
    await delay(3000);
    const [xterms, status] = await js(`return [document.querySelectorAll('.xterm').length, document.body.innerText]`);
    if (engine === 'native' ? xterms !== 0 || !/^Native$/m.test(status) : xterms !== 1) throw new Error(`the ${engine} engine is not the one drawing`);
    let grid: Geometry = await ask(agent, { cmd: 'size' });
    for (let tries = 0; grid.cols !== GRID.cols || grid.rows !== GRID.rows; tries++) {
      if (tries === 40) throw new Error(`${engine}: the grid stayed ${grid.cols}×${grid.rows}`);
      const rect = await webdriver('GET', `/${id}/window/rect`);
      await webdriver('POST', `/${id}/window/rect`, { width: rect.width + (GRID.cols - grid.cols) * 8, height: rect.height + (GRID.rows - grid.rows) * 16 });
      await delay(700);
      grid = await ask(agent, { cmd: 'size' });
    }
    const app = readdirSync('/proc').map(Number).find(pid => pid && read(`/proc/${pid}/cmdline`).split('\0')[0] === resolve(binary))!;
    const window = await webdriver('GET', `/${id}/window/rect`);
    return { agent, app, page: { ...grid, windowWidth: window.width, windowHeight: window.height } };
  }
  const quit = async () => { await webdriver('DELETE', `/${id}`); await until('the app to exit', () => agents().length === 0); };

  const startedAt = new Date().toISOString(), measurements: Measurement[] = [], arms = new Map<Engine, Arm>(), load: number[][] = [];
  let gpu = '';
  try {
    await until('tauri-driver', () => fetch(`http://127.0.0.1:${port}/status`).then(r => r.ok, () => false));
    for (let rep = 0; rep < repetitions; rep++) {
      // Alternate which engine goes first, so drift on a shared host does not favour one.
      for (const engine of (rep % 2 ? ['native', 'xterm'] : ['xterm', 'native']) as Engine[]) {
        const adapter = ENGINES[engine], base = (workload: string, variant: string | null, metric: MetricId, correct = true) => ({ adapter, workload, variant, metric, correct });
        const add = (workload: string, variant: string | null, metric: MetricId, value: number, correct = true) => measurements.push(perRun(base(workload, variant, metric, correct), [value])!);
        load.push(loadavg());
        const { agent, app, page } = await launch(engine, true);
        const grid = GRID;
        if (/libvulkan_radeon|libnvidia|libvulkan_intel/.test(read(`/proc/${app}/maps`))) gpu ||= /\/[^ \n]*lib(vulkan_radeon|nvidia|vulkan_intel)[^ \n]*/.exec(read(`/proc/${app}/maps`))![0];
        const fixtures: Record<string, string> = {};
        for (const [workload, make] of process.env.W9_QUIET ? [] : STREAMS) {
          const stream = make(grid), file = join(root, `${workload}.bin`);
          writeFileSync(file, stream.data);
          fixtures[workload] = createHash('sha256').update(stream.data).digest('hex');
          const pids = processes(app), before = cpuMs(pids);
          const { ms, bytes, cursor } = await ask(agent, { cmd: 'stream', file });
          await delay(1000); // let the last frames be drawn before the CPU is read
          const correct = String(cursor) === String(expectedCursor(stream, grid));
          add(workload, null, 'throughputMiBs', bytes / 1048576 / (ms / 1000), correct);
          add(workload, null, 'cpuMsPerMiB', (cpuMs(pids) - before) / (bytes / 1048576), correct);
          console.log(`rep ${rep} ${engine} ${workload}: ${ms.toFixed(0)} ms, ${(cpuMs(pids) - before)} ms CPU, correct ${correct}`);
        }
        arms.set(engine, { adapter, engine, host: 'released Linux app', gpu: gpu || null, page, stream: { ...grid, fixtures },
          notes: 'throughputMiBs runs until the terminal answered a cursor report sent after the last byte (parse completion, not presentation); cpuMsPerMiB includes 1 s after it; correct is the reported cursor position, not the pixels.' });
        await ask(agent, { cmd: 'idle' });

        // W9: one, five and ten sessions, then five cycles of five sessions opened and closed.
        const checkpoints: MemoryCheckpoint[] = [];
        const checkpoint = async (sessions: number, cycle: number) => { await delay(3000); checkpoints.push({ sessions, cycle, pssKiB: pssKiB(processes(app)) }); };
        await checkpoint(1, 0);
        add('W9', 'sessions-1', 'pssMiB', checkpoints[0].pssKiB / 1024);
        for (const sessions of [5, 10]) { while (agents().length < sessions) await open(); await checkpoint(sessions, 0); }
        await close(10);
        for (let cycle = 1; cycle <= 5; cycle++) { for (let i = 0; i < 5; i++) await open(); await close(5); await checkpoint(0, cycle); }
        measurements.push(...fromMemoryCheckpoints(checkpoints, adapter));
        await quit();

        // W0: three repetitions, each in a fresh app, with the cursor blinking and steady.
        if (rep < 3) for (const blink of [true, false]) {
          const idle = await launch(engine, blink);
          await delay(5000);
          const pids = processes(idle.app), cpu = cpuMs(pids), woken = wakeups(pids), from = Date.now();
          await delay(IDLE_MS);
          const seconds = (Date.now() - from) / 1000, variant = blink ? 'blink-on' : 'blink-off';
          add('W0', variant, 'idleCpuMsPerSecond', (cpuMs(pids) - cpu) / seconds);
          add('W0', variant, 'idleWakeupsPerSecond', (wakeups(pids) - woken) / seconds);
          await quit();
        }
      }
    }
  } catch (error) {
    console.error(read(join(root, 'driver.log')).slice(-2000));
    throw error;
  } finally {
    try { process.kill(-desktop.pid!, 'SIGKILL'); } catch { /* already gone */ }
    rmSync(root, { recursive: true, force: true });
  }

  const tool = (...args: string[]) => { try { return execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim(); } catch { return null; } };
  const record: EvidenceRecord = {
    schema: 1, kind: 'android-engine-comparison', runId: `linux-${startedAt}`, label: `Linux desktop, packaged app, private headless KWin${process.env.W9_QUIET ? ', no output before W9' : ''}`,
    startedAt, finishedAt: new Date().toISOString(),
    source: { commit: tool('git', 'rev-parse', 'HEAD'), dirty: tool('git', 'status', '--porcelain') !== '' },
    environment: {
      device: { serial: 'linux-desktop', cpu: cpus()[0].model, threads: cpus().length, kernel: release() },
      appSha256: createHash('sha256').update(readFileSync(binary)).digest('hex'), gpuDriver: gpu || null,
      compositor: tool('kwin_wayland', '--version'), webkit: tool('pkg-config', '--modversion', 'webkit2gtk-4.1'), window: '1280×900 virtual output, scale 1', loadAverage: load,
    },
    limits: 'No input or output latency, frame pacing, idle frames, presentation time, energy or pixel check. A virtual output has no physical refresh. The host is shared with other work (see loadAverage).',
    acceptedRisk: [], arms: [...arms.values()], measurements: fold(measurements),
  };
  writeFileSync(out, JSON.stringify(record, null, 1) + '\n');
  console.log(renderVerdict(compareRecords([record])));
}

if (import.meta.main) {
  const [binary, driver, out, repetitions = '5'] = process.argv.slice(2);
  if (!binary || !driver || !out) { console.error('usage: bun bench/linuxNativeBench.ts <app binary> <tauri-driver> <out.json> [repetitions]'); process.exit(2); }
  await main(binary, driver, out, Number(repetitions));
}
