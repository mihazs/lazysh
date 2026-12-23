import { spawnSync } from 'node:child_process';
import {once} from 'node:events';
import {access, mkdtemp, rm} from 'node:fs/promises';
import {createConnection, createServer} from 'node:net';
import { join } from 'node:path';
import {createInterface} from 'node:readline';
import { expect, it, vi } from 'vitest';
import {captureThermal, thermalWindows} from './androidNativeBench';

it('accepts complete thermal windows and rejects partial or inconsistent accounting', () => {
  const line = (value: unknown) => `INSTRUMENTATION_STATUS: lazyshNativeThermalWindow=${JSON.stringify(value)}\n`;
  const first = {elapsedMs: 1000, windowMs: 1000, streams: 2, bytes: 8};
  const second = {elapsedMs: 2100, windowMs: 1100, streams: 1, bytes: 4};
  expect(thermalWindows(line(first) + line(second), 2000, 4)).toEqual([first, second]);
  expect(() => thermalWindows(line(first), 2000, 4)).toThrow('Incomplete');
  expect(() => thermalWindows(line(first) + line({...second, bytes: 5}), 2000, 4)).toThrow('Invalid');
  expect(() => thermalWindows(line(first) + line({...second, elapsedMs: 500}), 2000, 4)).toThrow('Invalid');
  expect(() => thermalWindows(line(first) + line({...second, windowMs: 100}), 2000, 4)).toThrow('Invalid');
  expect(() => thermalWindows('', 2000, 4)).toThrow('Missing');
});

it.each(['done', 'disconnect'] as const)('removes the sustained-stream gate after %s', async outcome => {
  const directory = await mkdtemp(join(import.meta.dirname, '.thermal-test-'));
  const gate = join(directory, 'gate');
  let completed!: Promise<unknown>;
  const server = createServer(socket => { completed = captureThermal(socket, gate).catch(error => error); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test listener');
  const peer = createConnection(address.port, '127.0.0.1');
  const input = createInterface({input: peer})[Symbol.asyncIterator]();
  try {
    expect((await input.next()).value).toBe('go');
    peer.write('start\n');
    await vi.waitFor(async () => expect(await access(gate).then(() => true, () => false)).toBe(true));
    if (outcome === 'done') {
      // The packaged xterm loop asks for one step file per `next`, in order.
      peer.write('next\n');
      await vi.waitFor(async () => expect(await access(`${gate}-0`).then(() => true, () => false)).toBe(true));
      await expect(access(`${gate}-1`)).rejects.toThrow();
      peer.write('next\ndone\n');
      expect((await input.next()).value).toBe('verified');
      expect(await completed).toBeUndefined();
      await access(`${gate}-1`);
    } else {
      peer.end();
      expect(await completed).toBeInstanceOf(Error);
    }
    await expect(access(gate)).rejects.toThrow();
  } finally {
    peer.destroy();
    server.close();
    await rm(directory, {recursive: true, force: true});
  }
});

it('rejects a malformed Android package ID before calling adb', () => {
  const result = spawnSync('bun', [join(import.meta.dirname, 'androidNativeBench.ts')], {
    encoding: 'utf8',
    env: { ...process.env, LAZYSH_LANE_PACKAGE: 'app.lazysh; invalid' },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Invalid Android benchmark package ID');
});

it('rejects an out-of-range packaged xterm column cap before calling adb', () => {
  const result = spawnSync('bun', [join(import.meta.dirname, 'androidNativeBench.ts'), 'unused.json', '--xterm-streams'], {
    encoding: 'utf8',
    env: { ...process.env, LAZYSH_BENCH_ANDROID: 'unused-guest', LAZYSH_LANE_RUN_ID: 'test', LAZYSH_BENCH_COLUMNS: '201' },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('LAZYSH_BENCH_COLUMNS must be 20–200');
});

it('rejects an unsafe thermal duration before calling adb', () => {
  const result = spawnSync('bun', [join(import.meta.dirname, 'androidNativeBench.ts'), 'unused.json', '--check-thermal'], {
    encoding: 'utf8',
    env: {...process.env, LAZYSH_BENCH_ANDROID: 'unused-guest', LAZYSH_LANE_RUN_ID: 'test', LAZYSH_BENCH_THERMAL_MS: '1800001'},
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('LAZYSH_BENCH_THERMAL_MS must be 1000–1800000');
});

it('refuses an existing thermal result before calling adb', () => {
  const result = spawnSync('bun', [join(import.meta.dirname, 'androidNativeBench.ts'), import.meta.filename, '--check-thermal'], {
    encoding: 'utf8',
    env: {...process.env, LAZYSH_BENCH_ANDROID: 'unused-guest', LAZYSH_LANE_RUN_ID: 'test', LAZYSH_BENCH_THERMAL_MS: '2000'},
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Native thermal output already exists');
});
