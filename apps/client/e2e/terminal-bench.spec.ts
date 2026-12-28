import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { androidDevice, androidFocused, androidProbe, androidSerial, benchUrl, cost, devicePower, git, read, require, root, setUpBenchSpec, snapshot, test } from './fixtures/benchEnvironment';
import { medianOf, rng } from '../bench/workloads';

// Baseline benchmark of the current xterm.js pipeline (docs/architecture/terminal-benchmarks.md).
// Smoke mode (default, runs with the e2e suite) uses tiny workloads and asserts only that every workload completes
// correctly and reports finite numbers: it has no timing thresholds. `bun run bench:terminal` sets LAZYSH_BENCH=full.
// With LAZYSH_BENCH_ANDROID the page is the benchmark page in that device's Android System WebView (the Waydroid lane) and every
// workload also records the guest's own counters (`android`: CPU, thread wakeups, presented frames, process PSS), which
// bench/androidEngineBench.ts folds into the same-run comparison record with the native engine.
const full = process.env.LAZYSH_BENCH === 'full';
// The renderer candidate on the same xterm.js terminal: dom (the baseline), canvas or webgl (the shootout, #1323).
const candidate = process.env.LAZYSH_BENCH_RENDERER ?? 'dom';
const grid = process.env.LAZYSH_BENCH_GRID;
const dimensions = grid?.match(/^([1-9][0-9]{0,2})x([1-9][0-9]{0,2})$/);
const fixedGrid = dimensions ? { cols: Number(dimensions[1]), rows: Number(dimensions[2]) } : undefined;
if (grid !== undefined && (!fixedGrid || fixedGrid.cols < 20 || fixedGrid.cols > 200 || fixedGrid.rows < 5 || fixedGrid.rows > 100))
  throw new Error('LAZYSH_BENCH_GRID must be COLSxROWS within 20–200 columns and 5–100 rows');
// Extra Chromium switches, recorded in the environment block (for example to pick a GL backend).
const launchArgs = setUpBenchSpec(full);
// Where the bytes enter the terminal: xterm's own write (the recorded baseline) or XtermTerminalAdapter.write (what App.tsx calls).
// A full run measures the one LAZYSH_BENCH_WRITE names; the smoke run checks both, so the adapter path is held to the same correctness bar.
const writePaths = full ? [process.env.LAZYSH_BENCH_WRITE === 'adapter' ? 'adapter' : 'direct'] : ['direct', 'adapter'];
const scale = full
  ? { runs: 5, plain: 4 << 20, ansi: 2 << 20, frames: 1500, shell: 300, idleMs: androidSerial ? 30_000 : 10_000, idleRuns: 3, keys: 200, sessionKeys: androidSerial ? 40 : 200, repeat: 150, scrollLines: 20_000, scrollback: 20_000, defaultScrollback: 5000, fillLines: 5000, sessions: [5, 10] }
  : { runs: 1, plain: 64 << 10, ansi: 32 << 10, frames: 30, shell: 12, idleMs: 300, idleRuns: 1, keys: 6, sessionKeys: 6, repeat: 6, scrollLines: 400, scrollback: 300, defaultScrollback: 100, fillLines: 120, sessions: [2] };


type Result = { workload: string; title: string; variant: string | null; runs: unknown[]; median: unknown; correct: boolean; notes?: string };
const results: Result[] = [];

let geometry: Awaited<ReturnType<Page['evaluate']>> & Record<string, unknown> = {};
let fixtures: Record<string, unknown> = {};

if (!full) test('the fixed benchmark grid survives a viewport resize', async ({ page, baseURL }) => {
  test.skip(androidSerial !== null, 'The Playwright viewport applies to desktop Chromium.');
  await page.goto(benchUrl(baseURL, 'renderer=dom&write=adapter'));
  await page.waitForFunction(() => !!window.terminalBench);
  const grid = { cols: 49, rows: 15 };
  expect(await page.evaluate(size => window.terminalBench.open(size), grid)).toMatchObject(grid);
  await page.setViewportSize({ width: 820, height: 520 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(() => window.terminalBench.open())).toMatchObject(grid);
});

if (!full) test('repeated streams render the live rows after clearing scrollback', async ({ page, baseURL }) => {
  test.skip(androidSerial !== null, 'The smoke check uses the desktop DOM renderer.');
  await page.goto(benchUrl(baseURL, 'renderer=dom&write=direct'));
  await page.waitForFunction(() => !!window.terminalBench);
  await page.evaluate(() => window.terminalBench.prepare('plain', 4 << 20));
  for (let sample = 0; sample < 5; sample++) {
    const result = await page.evaluate(() => window.terminalBench.stream());
    expect(result.renderThroughputMiBs ?? 0).toBeGreaterThan(0);
    const liveRows = await page.evaluate(() => window.terminalBench.screenLines());
    const visibleRows = await page.locator('.xterm-rows > div').evaluateAll(rows =>
      rows.map(row => (row.textContent ?? '').replaceAll('\u00a0', ' ').trimEnd()));
    expect(visibleRows).toEqual(liveRows);
  }
});

for (const writePath of writePaths) test(`terminal baseline, ${writePath} write path`, async ({ page, browser, browserName, baseURL }, info) => {
  const atStart = os.loadavg();
  const power = devicePower();
  test.skip(browserName !== 'chromium', 'CDP process metrics need Chromium.');
  // Reading the guest's counters over adb takes seconds per sample, which the smoke scale's default budget does not allow for.
  if (androidSerial) test.setTimeout(120 * 60_000);
  results.length = 0;
  await page.goto('about:blank');
  await page.goto(benchUrl(baseURL, `renderer=${candidate}&write=${writePath}`));
  await page.waitForFunction(() => !!window.terminalBench);
  // An Android WebView has no process list, so no browser session: the guest's counters come from the probe instead.
  const cdp = await page.context().newCDPSession(page), browserCdp = androidSerial ? null : await browser.newBrowserCDPSession();
  const probe = androidProbe();
  /** Total PSS of the host app and its renderer processes (null on a desktop run), after a forced GC. */
  const pssKiB = async () => { if (!probe) return null; await cdp.send('HeapProfiler.collectGarbage'); return probe.pssKiB(); };
  await cdp.send('Performance.enable');
  geometry = await page.evaluate(size => window.terminalBench.open(size), fixedGrid);
  if (fixedGrid) expect(geometry).toMatchObject(fixedGrid);
  await expect(page.locator('.terminal-canvas .xterm-screen')).toBeVisible();
  if (full) expect(geometry.build, 'Release builds only: run through bun run bench:terminal').toBe('production');
  // The candidate must really be drawing: canvas layers exist for the canvas and WebGL renderers and only for them.
  expect((geometry.canvases as number) > 0, `renderer ${candidate} must be active`).toBe(candidate !== 'dom');
  const nominal = await page.evaluate(() => window.terminalBench.calibrate());

  /** Runs `body` once per run with CDP counters around it; `runs` entries plus their median. */
  async function workload(id: string, title: string, runs: number, body: () => Promise<Record<string, unknown> & { correct: boolean }>, variant?: string, notes?: string, afterRun?: () => Promise<Record<string, unknown>>) {
    const collected: Array<Record<string, unknown>> = [];
    for (let run = 0; run < runs; run++) {
      const before = await snapshot(cdp, browserCdp), started = performance.now();
      const metrics = await (probe ? probe.measure(body) : body());
      const windowMs = performance.now() - started;
      // Another user of the shared guest bringing an app to the front pauses the page: the run is rejected, not recorded.
      expect(androidFocused(), 'the WebView host lost the window focus: the run is disturbed').toBe(true);
      const after = await snapshot(cdp, browserCdp);
      // Read outside the measured window: sampling the guest's memory over adb takes seconds and would count as the workload's own CPU.
      collected.push({ ...metrics, ...await afterRun?.(), cost: { windowMs, ...cost(before, after) } });
    }
    const correct = collected.every(entry => entry.correct === true);
    results.push({ workload: id, title, variant: variant ?? null, runs: collected, median: medianOf(collected as never), correct, notes });
    // A run on the guest takes the better part of an hour: say how far it is.
    if (androidSerial) console.log(`${new Date().toISOString()} ${id} ${variant ?? title} done (${runs} runs)`);
    if (!correct) console.log(JSON.stringify(collected.map(({ cost: _, ...rest }) => rest)));
    expect(correct, `${id}${variant ? ` ${variant}` : ''} must end on the expected screen`).toBe(true);
    // A missing number is recorded as null by the harness, never zero: reject NaN/Infinity in what was measured.
    expect(JSON.stringify(collected), 'metrics must be finite').not.toMatch(/NaN|Infinity/);
  }
  const streamed = (kind: 'plain' | 'ansi' | 'redraw', size: number) => async () => {
    const prep = await page.evaluate(([k, s]) => window.terminalBench.prepare(k, s), [kind, size] as const);
    fixtures[kind] = { bytes: prep.bytes, chunks: prep.chunks, sha256: prep.sha256, description: prep.description };
    return () => page.evaluate(() => window.terminalBench.stream());
  };

  for (const blink of [true, false])
    await workload('W0', 'Idle, session open, no output', scale.idleRuns, () => page.evaluate(([duration, b]) => window.terminalBench.idle(duration, b), [scale.idleMs, blink] as const), blink ? 'cursor blink on, focused' : 'cursor blink off, focused');
  await workload('W1', 'Small shell output (prompt, short commands)', scale.runs, () => page.evaluate(n => window.terminalBench.shell(n), scale.shell));
  for (const [id, title, kind, size] of [['W2', 'Sustained plain text', 'plain', scale.plain], ['W3', 'ANSI color heavy output', 'ansi', scale.ansi], ['W4', 'Cursor movement and full-screen redraw', 'redraw', scale.frames]] as const) {
    const run = await streamed(kind, size)();
    await workload(id, title, scale.runs, async () => {
      const sample = await run();
      expect(sample.renderThroughputMiBs ?? 0, `${id} must render after applying its final chunk`).toBeGreaterThan(0);
      return sample;
    });
  }

  // W12: real keyboard events through the page's input path, with the remote echoing at once.
  // Seeded jitter keeps keystrokes from phase-locking to the 60 Hz frame clock, which would pin every sample to one point of the frame.
  const jitter = rng(12);
  const press = async (count: number, pace: 'echo' | 'repeat') => {
    await page.evaluate(() => window.terminalBench.inputBegin('keydown'));
    for (let i = 0; i < count; i++) {
      const key = 'abcdefghij'[i % 10];
      if (pace === 'repeat') { await page.keyboard.down(key); await page.waitForTimeout(25 + jitter() * 16); } else { await page.keyboard.press(key); await page.waitForFunction(n => window.terminalBench.progress().echoed > n, i, { polling: 2 }); await page.waitForTimeout(jitter() * 34); }
    }
    if (pace === 'repeat') await page.keyboard.up('j');
    return page.evaluate(n => window.terminalBench.inputEnd(n), count);
  };
  await workload('W12', 'Keyboard input, one key at a time', scale.runs, () => press(scale.keys, 'echo'), 'idle terminal');
  await workload('W12', 'Keyboard auto-repeat, about 30 Hz with jitter', scale.runs, () => press(scale.repeat, 'repeat'), 'idle terminal');
  await streamed('plain', scale.plain)();
  await workload('W12', 'Keyboard input during sustained output', scale.runs, async () => {
    await page.evaluate(() => window.terminalBench.startFlood());
    const metrics = await press(scale.keys, 'echo');
    const flood = await page.evaluate(() => window.terminalBench.stopFlood());
    return { ...metrics, floodBytes: flood.bytes };
  }, 'visible terminal flooded with W2 text; echo queues behind it', 'The echo shares the write queue with the flood: head-of-line delay of a remote that answers instantly.');

  // W12 composition: Chromium's IME protocol commits a composed word.
  await workload('W12', 'IME composition commit', scale.runs, async () => {
    await page.evaluate(() => window.terminalBench.inputBegin('composition'));
    const words = Array.from({ length: Math.max(3, Math.floor(scale.keys / 4)) }, (_, i) => `word${i}`);
    for (const word of words) {
      await cdp.send('Input.imeSetComposition', { text: word, selectionStart: word.length, selectionEnd: word.length });
      await cdp.send('Input.insertText', { text: word });
    }
    return page.evaluate(n => window.terminalBench.inputEnd(n), words.length);
  }, 'CDP imeSetComposition + insertText', 'Latency is compositionend timestamp to the render showing the commit; correct means one remote write per commit, none duplicated.');

  // W10: scrollback at the app default and at the configured maximum (20000).
  for (const scrollback of [scale.defaultScrollback, scale.scrollback])
    await workload('W10', 'Large scrollback', scale.runs, () => page.evaluate(([lines, limit]) => window.terminalBench.scrollCost(lines, limit), [scale.scrollLines, scrollback] as const), `scrollback ${scrollback} lines`);

  // W9: memory per session and typing in the visible one while the others stream. On the Android WebView the streaming sessions leave the page's
  // main thread so busy that each key takes about two seconds to reach it (the latency being measured), so a run types 40 keys there, not 200.
  await streamed('plain', scale.plain)();
  for (const count of scale.sessions) {
    await page.evaluate(() => window.terminalBench.disposeSessions());
    await page.evaluate(() => window.terminalBench.sessions(1, 1)); // visible terminal cleared and settled
    const pssBaselineKiB = await pssKiB();
    const before = await snapshot(cdp, browserCdp);
    const filled = await page.evaluate(([n, lines]) => window.terminalBench.sessions(n, lines), [count, scale.fillLines] as const);
    const after = await snapshot(cdp, browserCdp);
    const perSessionHeapMiB = (after.metrics.JSHeapUsedSize - before.metrics.JSHeapUsedSize) / 1048576 / count;
    const perSessionRssMiB = before.rssKiB === null || after.rssKiB === null ? null : (after.rssKiB - before.rssKiB) / 1024 / count;
    await workload('W9', `${count} simultaneous sessions`, scale.runs, async () => {
      await page.evaluate(n => window.terminalBench.startBackground(n), count - 1);
      const typing = await press(scale.sessionKeys, 'echo');
      await page.evaluate(() => window.terminalBench.stopBackground());
      return { ...typing, sessions: filled.sessions, linesPerSession: filled.linesPerSession, perSessionHeapMiB, perSessionRssMiB, correct: typing.correct && filled.correct };
    }, `${count} sessions, ${scale.fillLines} lines each, others streaming`, 'Background sessions are opened xterm terminals in display:none panes, as App.tsx keeps inactive sessions; per-session figures are the JS-heap and resident-set growth after forced GC divided by sessions; xterm keeps its cell buffers in typed arrays, so RSS is the figure that includes them.', async () => ({ pss: { baselineKiB: pssBaselineKiB, kiB: await pssKiB() } }));
  }
  await page.evaluate(() => window.terminalBench.disposeSessions());
  // Memory across session churn (the acceptance of a candidate): open five filled sessions and close them again, five times, and read what is kept.
  if (probe) await workload('W9', 'Session churn: five sessions opened and closed five times', 1, async () => {
    const churn: number[] = [];
    let correct = true;
    for (let cycle = 0; cycle < 5; cycle++) {
      correct = (await page.evaluate(([n, lines]) => window.terminalBench.sessions(n, lines), [5, scale.fillLines] as const)).correct && correct;
      await page.evaluate(() => window.terminalBench.disposeSessions());
      await page.evaluate(() => window.terminalBench.sessions(1, 1));
      churn.push((await pssKiB())!);
    }
    return { churn: { pssKiB: churn }, correct };
  }, 'churn', 'Total PSS of the app and its renderer processes after each cycle, after a forced GC.');

  expect(await page.evaluate(() => window.terminalBench.contextLosses()), 'a lost WebGL context falls back to the DOM renderer and invalidates the run').toBe(0);
  if (fixedGrid) expect(await page.evaluate(() => window.terminalBench.open())).toMatchObject(fixedGrid);
  const seams = await page.evaluate(() => window.terminalBench.seams());
  if (candidate === 'dom') expect(seams.customBoldColor, 'the baseline renderer supports the custom bold color seam').toBe('applied');
  const adapterWrites = await page.evaluate(() => window.terminalBench.adapterWrites());
  expect(adapterWrites > 0, `${writePath} mode: ${adapterWrites} writes went through the adapter`).toBe(writePath === 'adapter');
  const loadAfter = os.loadavg();
  const environment = {
    schema: 1,
    candidate: `xterm-${candidate}`,
    mode: full ? 'full' : 'smoke',
    writePath, adapterWrites,
    host: { loadAverage: { atStart, atEnd: loadAfter }, cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, ramGiB: Math.round(os.totalmem() / 2 ** 30), os: `${os.type()} ${os.release()}`, arch: os.arch(), cpuGovernor: read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor') },
    toolchain: { bun: (() => { try { return execFileSync('bun', ['--version'], { encoding: 'utf8' }).trim(); } catch { return null; } })(), node: process.versions.node, playwright: JSON.parse(readFileSync(require.resolve('@playwright/test/package.json'), 'utf8')).version, chromium: androidSerial ? null : browser.version(), headless: !androidSerial, xterm: JSON.parse(readFileSync(require.resolve('@xterm/xterm/package.json'), 'utf8')).version },
    source: { commit: git('rev-parse', 'HEAD'), dirty: (git('status', '--porcelain') ?? '').length > 0 },
    page: { project: info.project.name, ...geometry, refreshNominalMs: nominal },
    fixtures,
    launchArgs,
    seams,
    android: androidDevice(),
    power: power.finish(),
    limits: `${androidSerial ? 'The benchmark page in the Android System WebView of the device with that adb serial (the Waydroid lane): not a phone, no per-process CPU from the browser (the guest probe reads /proc).' : 'Headless Chromium on a desktop host: not an Android WebView.'}${geometry.gl ? ` WebGL context: ${JSON.stringify(geometry.gl)}.` : ''}`,
  };
  const document = { ...environment, results };
  const out = process.env.LAZYSH_BENCH_OUT ?? path.resolve(root, `apps/client/bench-results/${full ? 'terminal-baseline' : 'terminal-smoke'}${candidate === 'dom' ? '' : `-${candidate}`}-${writePath}-${info.project.name}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(document, null, 2) + '\n');
  await info.attach('terminal-benchmark.json', { path: out });
  expect(results.length).toBeGreaterThan(8);
});

test('W13 sustained terminal output', async ({ page, browser, browserName, baseURL }, info) => {
  test.skip(browserName !== 'chromium', 'Matches the terminal baseline: Chromium only.');
  test.skip(full && process.env.LAZYSH_BENCH_THERMAL !== '1', 'The 30-minute workload is opt-in.');
  const durationMs = full ? 30 * 60_000 : 2000;
  test.setTimeout(durationMs + 10 * 60_000);
  await page.goto(benchUrl(baseURL, `renderer=${candidate}&write=adapter`));
  await page.waitForFunction(() => !!window.terminalBench);
  const geometry = await page.evaluate(size => window.terminalBench.open(size), fixedGrid);
  if (full) expect(geometry.build, 'Release build required').toBe('production');
  expect((geometry.canvases as number) > 0).toBe(candidate !== 'dom');
  const fixture = await page.evaluate(() => window.terminalBench.prepare('plain', 4 << 20));
  const samples: Array<{ elapsedMs: number; windowMs: number; streams: number; bytes: number; throughputMiBs: number }> = [];
  const power = devicePower();
  const started = performance.now();
  let windowStart = started, bytes = 0, streams = 0;
  do {
    const run = await page.evaluate(() => window.terminalBench.stream());
    expect(run.correct, 'every repeated stream must end on its expected screen').toBe(true);
    expect(run.renderThroughputMiBs ?? 0, 'the final chunk must render').toBeGreaterThan(0);
    expect(Number.isFinite(run.throughputMiBs) && run.throughputMiBs > 0 && Number.isFinite(run.wallMs) && run.wallMs > 0).toBe(true);
    bytes += run.bytes; streams++;
    const now = performance.now();
    if (now - windowStart >= (full ? 30_000 : 1000) || now - started >= durationMs) {
      expect(androidFocused(), 'the Android WebView host lost focus').toBe(true);
      const windowMs = now - windowStart;
      samples.push({ elapsedMs: now - started, windowMs, streams, bytes, throughputMiBs: bytes / 1048576 / (windowMs / 1000) });
      power.sample();
      windowStart = performance.now(); bytes = 0; streams = 0;
    }
  } while ((samples.at(-1)?.elapsedMs ?? 0) < durationMs);
  expect(await page.evaluate(() => window.terminalBench.contextLosses())).toBe(0);
  expect(await page.evaluate(() => window.terminalBench.adapterWrites())).toBeGreaterThan(0);
  const document = {
    schema: 1, workload: 'W13', durationMs, candidate: `xterm-${candidate}`, writePath: 'adapter',
    source: { commit: git('rev-parse', 'HEAD'), dirty: (git('status', '--porcelain') ?? '').length > 0 },
    host: { os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model, chromium: androidSerial ? null : browser.version() },
    android: androidDevice(), page: geometry, fixture, samples, power: power.finish(),
    limits: 'Repeated unpaced W2 streams with a reset between streams. Android focus is sampled at each window boundary. The `power` block says what battery, thermal and energy readings the device exposed; desktop and emulator results are not physical-device evidence.',
  };
  const out = process.env.LAZYSH_BENCH_W13_OUT ?? path.resolve(root, `apps/client/bench-results/terminal-w13-${full ? 'full' : 'smoke'}-${candidate}-${androidSerial ? 'android' : info.project.name}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(document, null, 2) + '\n');
  await info.attach('terminal-w13.json', { path: out });
});

// A shared host drifts more between two full runs than the adapter's per-chunk Promise can add, so this loads the page once per
// stream and alternates the two write paths (direct, adapter, adapter, direct, direct, ...): neighbouring streams share the load.
const pairedRounds = Number(process.env.LAZYSH_BENCH_PAIRED_ROUNDS) || (full ? 12 : 1), pairedKinds = process.env.LAZYSH_BENCH_PAIRED_KINDS?.split(',');
test('terminal write paths, paired streams', async ({ page, browser, browserName }, info) => {
  test.skip(browserName !== 'chromium', 'Matches the baseline: Chromium only.');
  test.skip(androidSerial !== null, 'The paired write-path comparison is a desktop Chromium measurement.');
  test.skip(full && !process.env.LAZYSH_BENCH_PAIRED, 'The full paired comparison is opt-in (LAZYSH_BENCH_PAIRED=1): it adds minutes to bench:terminal.');
  const atStart = os.loadavg(), kinds = ([['plain', scale.plain], ['ansi', scale.ansi], ['redraw', scale.frames]] as const).filter(([kind]) => !pairedKinds || pairedKinds.includes(kind));
  const streams: Record<string, Record<string, { MiBs: number; ackP99Ms: number }[]>> = {};
  for (const [kind, size] of kinds) for (let i = 0; i < pairedRounds * 2; i++) {
    const writePath = (i + (i >> 1)) % 2 === 0 ? 'direct' : 'adapter';
    await page.goto(`/bench/terminal-bench.html?renderer=${candidate}&write=${writePath}`);
    await page.waitForFunction(() => !!window.terminalBench);
    await page.evaluate(async ([k, s]) => { window.terminalBench.open(); await window.terminalBench.calibrate(); await window.terminalBench.prepare(k, s); }, [kind, size] as const);
    const run = await page.evaluate(() => window.terminalBench.stream()), writes = await page.evaluate(() => window.terminalBench.adapterWrites());
    expect(run.correct, `${kind} over the ${writePath} write path must end on the expected screen`).toBe(true);
    expect(writes > 0, `${kind}: ${writes} writes went through the adapter`).toBe(writePath === 'adapter');
    ((streams[kind] ??= {})[writePath] ??= []).push({ MiBs: run.throughputMiBs, ackP99Ms: run.ackMs.p99 });
  }
  const medians = Object.fromEntries(Object.entries(streams).map(([kind, byPath]) => [kind, Object.fromEntries(Object.entries(byPath).map(([writePath, runs]) => [writePath, medianOf(runs)]))]));
  expect(JSON.stringify(streams), 'metrics must be finite').not.toMatch(/NaN|Infinity/);
  const document = {
    schema: 1, kind: 'write-path-paired', candidate: `xterm-${candidate}`, mode: full ? 'full' : 'smoke', order: 'direct, adapter, adapter, direct, repeated; one stream per page load', rounds: pairedRounds,
    host: { loadAverage: { atStart, atEnd: os.loadavg() }, cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, os: `${os.type()} ${os.release()}`, chromium: browser.version() },
    source: { commit: git('rev-parse', 'HEAD'), dirty: (git('status', '--porcelain') ?? '').length > 0 },
    medians, streams,
  };
  const out = process.env.LAZYSH_BENCH_PAIRED_OUT ?? path.resolve(root, `apps/client/bench-results/${full ? 'terminal-write-paired' : 'terminal-write-paired-smoke'}-${info.project.name}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(document, null, 2) + '\n');
  await info.attach('terminal-write-paired.json', { path: out });
});
