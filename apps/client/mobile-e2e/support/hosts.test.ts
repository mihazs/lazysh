import {afterEach, beforeEach, expect, test} from 'bun:test';
import {access, readFile, stat} from 'node:fs/promises';
import {rm} from 'node:fs/promises';
import {OwnedProcess} from '../../../../tests/support/ownedProcess';
import {SshFixture, listening} from '../../../../tests/support/sshFixture';
import {adbFor} from './device';
import {createFakeAdb} from './fakeAdb';
import {defaultHostKinds, ENDPOINTS_ENV, failedHerdrHistory, hostKinds, hostName, HERDR_HISTORY_READY_ENV, OWNED_FORWARDS_READY_ENV, prepareHerdrHistory, requireHerdrHistoryBaseline, requireOwnedForwards, readEndpoint, startHosts, type Fixture} from './hosts';

const SERIAL = 'fake:5555';
const LIVE: Record<string, string> = {HERDR_SOCKET_PATH: '/live/herdr.sock', HERDR_ENV: '1', HERDR_PANE_ID: 'p-live', HERDR_TAB_ID: 't-live', HERDR_WORKSPACE_ID: 'w-live', TMUX: '/live/tmux,1,0'};
let fake: Awaited<ReturnType<typeof createFakeAdb>>;
const exists = (path: string) => access(path).then(() => true, () => false);
const reverses = async () => (await fake.read()).reverses;

beforeEach(async () => { fake = await createFakeAdb(); Object.assign(process.env, LIVE); });
afterEach(async () => { for (const name of Object.keys(LIVE)) delete process.env[name]; await rm(fake.directory, {recursive: true, force: true}); });

const stub = (port: number, events: string[], name: string, failure?: string): Fixture => ({
  ssh: {port, username: 'tester', fingerprint: 'SHA256:x', privateKey: 'KEY', prompt: 'P>', directory: '/tmp/fixture'},
  stop: async () => { events.push(`${name}:stop reverses=${(await reverses()).length}`); if (failure) throw new Error(failure); },
});

const startReversePair = () => startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['ssh', 'sftp'], fixtures: {
  ssh: async () => stub(4211, [], 'ssh'),
  sftp: async () => stub(4212, [], 'sftp'),
}});

test('worker startup restores only missing owned forwards after an ADB disconnect', async () => {
  const hosts = await startReversePair();
  try {
    const state = await fake.read();
    await fake.write({...state, reverses: ['tcp:4211', 'tcp:4300']});
    await hosts.ensureForwards();
    expect(await reverses()).toEqual(['tcp:4211', 'tcp:4300', 'tcp:4212']);
    expect((await fake.read()).calls.slice(state.calls.length)).toEqual([
      `-s ${SERIAL} reverse --list`, `-s ${SERIAL} reverse --no-rebind tcp:4212 tcp:4212`,
    ]);
  } finally { await hosts.stop(); }
  expect(await reverses()).toEqual(['tcp:4300']);
});

test('a worker requires its own forward check when the launcher provided owned hosts', () => {
  const env = {WDIO_WORKER_ID: '0-1', [ENDPOINTS_ENV]: '/owned/endpoints.json'};
  expect(() => requireOwnedForwards({})).not.toThrow();
  expect(() => requireOwnedForwards(env)).toThrow('Owned SSH reverse preflight unavailable');
  expect(() => requireOwnedForwards({...env, [OWNED_FORWARDS_READY_ENV]: '0-0'})).toThrow('preflight unavailable');
  expect(() => requireOwnedForwards({...env, [OWNED_FORWARDS_READY_ENV]: '0-1'})).not.toThrow();
});

test('a conflicting reverse is left alone and an already-missing reverse does not block cleanup', async () => {
  const hosts = await startReversePair();
  try {
    const state = await fake.read();
    await fake.write({...state, reverses: ['tcp:4212'], reverseTargets: {'tcp:4212': 'tcp:4300'}});
    await expect(hosts.ensureForwards()).rejects.toThrow('Owned SSH reverse has a different destination');
    expect(await reverses()).toEqual(['tcp:4212']);
  } finally { await hosts.stop(); }
  expect((await fake.read()).reverseTargets).toEqual({'tcp:4212': 'tcp:4300'});
});

test('the endpoint file is private, the real sshd is forwarded through adb and everything is gone after stop', async () => {
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['ssh'], fixtures: {ssh: async () => { const ssh = await SshFixture.start(); return {ssh, stop: () => ssh.stop()}; }}});
  const endpoint = await readEndpoint('ssh', hosts.endpointFile);
  expect((await stat(hosts.directory)).mode & 0o777).toBe(0o700);
  expect((await stat(hosts.endpointFile)).mode & 0o777).toBe(0o600);
  expect(endpoint).toMatchObject({kind: 'ssh', host: '127.0.0.1', fingerprint: expect.stringMatching(/^SHA256:/), privateKey: expect.stringContaining('PRIVATE KEY')});
  expect(await reverses()).toEqual([`tcp:${endpoint.port}`]);
  expect(await listening(endpoint.port)).toBe(true);
  await hosts.stop();
  expect(await listening(endpoint.port)).toBe(false);
  expect(await exists(hosts.directory)).toBe(false);
  expect(await reverses()).toEqual([]);
});

test('only a failed Herdr scroll worker reads bounded owned host history, even if one read fails', async () => {
  const events: string[] = [];
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['herdr-guarded', 'herdr-agents'], fixtures: {
    'herdr-guarded': async () => ({...stub(4111, events, 'guarded'), historyDiagnostic: async () => {
      events.push('guarded:observe'); return {scope: 'pane', state: 'unavailable', stage: 'focus-read'};
    }}),
    'herdr-agents': async () => ({...stub(4112, events, 'stock'), historyDiagnostic: async () => { throw new Error('private fixture error'); }}),
  }});
  try {
    const file = '/owned/specs/1402-herdr-finger-history.e2e.ts';
    expect(await failedHerdrHistory(hosts, 0, [file])).toBeUndefined();
    expect(await failedHerdrHistory(hosts, 1, ['/owned/other.e2e.ts'])).toBeUndefined();
    expect(events).toEqual([]);
    expect(await failedHerdrHistory(hosts, 1, [file])).toEqual([
      {kind: 'herdr-guarded', receipt: {scope: 'pane', state: 'unavailable', stage: 'focus-read'}},
      {kind: 'herdr-agents', receipt: {state: 'unavailable', stage: 'post-worker'}},
    ]);
    expect(events).toEqual(['guarded:observe']);
  } finally { await hosts.stop(); }
});

test('each owned history worker starts at the newest tail, including retries on the same hosts', async () => {
  const events: string[] = [];
  const offsets = {guarded: 0, stock: 0};
  let refusesReset = false;
  function fixture(port: number, name: keyof typeof offsets): Fixture {
    return {...stub(port, events, name), history: async offset => {
      if (offset !== undefined) {
        events.push(name + ':' + offset);
        if (!refusesReset) offsets[name] = offset;
      }
      const current = offsets[name];
      return {offset: current, max: 512, rows: 22, oldRows: 20, newTail: current === 0,
        synthetic: {oldMin: 480, oldMax: 501, newestRow: current === 0 ? 20 : -1}};
    }};
  }
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['herdr-guarded', 'herdr-agents'], fixtures: {
    'herdr-guarded': async () => fixture(4111, 'guarded'),
    'herdr-agents': async () => fixture(4112, 'stock'),
  }});
  try {
    const spec = ['/owned/specs/1402-herdr-finger-history.e2e.ts'];
    const env = {WDIO_WORKER_ID: '0-1'};
    expect(() => requireHerdrHistoryBaseline(spec, env)).toThrow('baseline unavailable');
    expect(() => requireHerdrHistoryBaseline(spec, {...env, [HERDR_HISTORY_READY_ENV]: '0-0'})).toThrow('baseline unavailable');
    expect(() => requireHerdrHistoryBaseline(['/owned/other.e2e.ts'], env)).not.toThrow();
    expect(await prepareHerdrHistory(hosts, spec)).toHaveLength(2);
    expect(() => requireHerdrHistoryBaseline(spec, {...env, [HERDR_HISTORY_READY_ENV]: '0-1'})).not.toThrow();
    expect(events).toEqual([]);
    offsets.guarded = offsets.stock = 12;
    expect(await prepareHerdrHistory(hosts, ['/owned/other.e2e.ts'])).toBeUndefined();
    expect(events).toEqual([]);
    expect(await prepareHerdrHistory(hosts, spec)).toEqual([
      {kind: 'herdr-guarded', previousOffset: 12, previousTail: false, offset: 0, newTail: true},
      {kind: 'herdr-agents', previousOffset: 12, previousTail: false, offset: 0, newTail: true},
    ]);
    expect(events).toEqual(['guarded:0', 'stock:0']);
    offsets.guarded = 12;
    refusesReset = true;
    await expect(prepareHerdrHistory(hosts, spec)).rejects.toThrow('did not return to its newest tail');
  } finally { await hosts.stop(); }
});

test('owned Mosh uses the emulator host address without a TCP reverse and retires only its fixture', async () => {
  const events: string[] = [];
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), serial: 'emulator-5580', kinds: ['ssh', 'mosh'], fixtures: {
    ssh: async () => stub(4211, events, 'ssh'), mosh: async () => stub(4212, events, 'mosh'),
  }});
  expect(await readEndpoint('mosh', hosts.endpointFile)).toMatchObject({kind: 'mosh', host: '10.0.2.2', port: 4212});
  expect(await reverses()).toEqual(['tcp:4211']);
  await hosts.stop();
  expect(await reverses()).toEqual([]);
  expect(events).toEqual(['mosh:stop reverses=0', 'ssh:stop reverses=0']);
});

test('owned Mosh refuses a non-emulator serial before starting the host', async () => {
  const events: string[] = [];
  await expect(startHosts({adb: adbFor(SERIAL, fake.binary), serial: 'physical-phone', kinds: ['mosh'],
    fixtures: {mosh: async () => { events.push('started'); return stub(4212, events, 'mosh'); }}}))
    .rejects.toThrow('explicitly selected owned Android emulator');
  expect(events).toEqual([]);
  expect(await reverses()).toEqual([]);
});

test('no live Herdr or tmux variable reaches a fixture child, and the caller gets them back', async () => {
  let childKeys: string[] = [];
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['ssh'], fixtures: {ssh: async () => {
    const child = new OwnedProcess(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))']);
    childKeys = JSON.parse(await child.finish('environment probe', 5000)) as string[];
    return stub(4101, [], 'ssh');
  }}});
  expect(childKeys.length).toBeGreaterThan(0);
  expect(childKeys.filter(key => key in LIVE)).toEqual([]);
  expect(process.env.HERDR_SOCKET_PATH).toBeUndefined();
  await hosts.stop();
  expect(Object.fromEntries(Object.keys(LIVE).map(key => [key, process.env[key]]))).toEqual(LIVE);
});

test('teardown removes the forwards first, stops the last fixture first, keeps going after a failure and reports it', async () => {
  const events: string[] = [];
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['ssh', 'herdr'], fixtures: {
    ssh: async () => stub(4201, events, 'ssh'), herdr: async () => stub(4202, events, 'herdr', 'herdr did not retire'),
  }});
  expect(await reverses()).toEqual(['tcp:4201', 'tcp:4202']);
  await expect(hosts.stop()).rejects.toThrow('Owned host teardown failed (1): herdr did not retire');
  expect(events).toEqual(['herdr:stop reverses=0', 'ssh:stop reverses=0']);
  expect(await exists(hosts.directory)).toBe(false);
});

test('lost emulator ownership stops local fixtures without changing device forwards', async () => {
  const events: string[] = [];
  const hosts = await startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['ssh'], fixtures: {ssh: async () => stub(4251, events, 'ssh')}});
  const calls = (await fake.read()).calls;
  await hosts.stop({removeForwards: false});
  expect((await fake.read()).calls).toEqual(calls);
  expect(events).toEqual(['ssh:stop reverses=1']);
  expect(await exists(hosts.directory)).toBe(false);
});

test('a fixture that fails to start leaves nothing behind', async () => {
  const events: string[] = [];
  const before = await readFile(fake.directory + '/device.json', 'utf8');
  await expect(startHosts({adb: adbFor(SERIAL, fake.binary), kinds: ['ssh', 'tmux'], fixtures: {
    ssh: async () => stub(4301, events, 'ssh'), tmux: async () => { throw new Error('tmux binary missing'); },
  }})).rejects.toThrow('tmux binary missing');
  expect(events).toEqual(['ssh:stop reverses=0']);
  expect(await reverses()).toEqual([]);
  expect(process.env.HERDR_SOCKET_PATH).toBe(LIVE.HERDR_SOCKET_PATH);
  expect(JSON.parse(before).reverses).toEqual([]);
});

test('host names carry the run nonce, and the kinds of a run are validated', () => {
  expect(hostName('smoke', 'a1b2')).toBe('e2e-a1b2-smoke');
  expect(() => hostName('smoke', undefined)).toThrow('LAZYSH_E2E_NONCE is unset');
  expect(hostKinds('ssh, tmux')).toEqual(['ssh', 'tmux']);
  expect(hostKinds('mosh')).toEqual(['mosh']);
  expect(hostKinds('tmux,sftp')).toEqual(['tmux', 'sftp']);
  expect(() => hostKinds('ssh,screen')).toThrow('Unknown LAZYSH_E2E_HOSTS entries: screen');
});

test('Herdr joins the default hosts only when all three of its binaries are given', () => {
  const tools = {LAZYSH_TEST_HERDR: '/h', LAZYSH_TEST_AGENT_BIN: '/a', LAZYSH_TEST_RECEIVER_BIN: '/r'};
  expect(defaultHostKinds({})).toBe('ssh,sftp');
  expect(defaultHostKinds({LAZYSH_NATIVE_MOSH_SERVER: '/mosh-server'})).toBe('ssh,sftp,mosh');
  expect(defaultHostKinds({...tools, LAZYSH_TEST_RECEIVER_BIN: ''})).toBe('ssh,sftp');
  expect(defaultHostKinds(tools)).toBe('ssh,sftp,herdr,herdr-agents');
  expect(defaultHostKinds({...tools, LAZYSH_TEST_TMUX: '/tmux'})).toBe('ssh,sftp,herdr,herdr-agents,tmux-launch,tmux');
  expect(defaultHostKinds({LAZYSH_TEST_TMUX: '/tmux'})).toBe('ssh,sftp,tmux');
  expect(defaultHostKinds({LAZYSH_TEST_RMUX: '/rmux', LAZYSH_TEST_ZELLIJ: '/zellij'})).toBe('ssh,sftp,rmux,zellij');
  const guarded = {...tools, LAZYSH_TEST_HERDR_GUARDED: '/guarded'};
  expect(defaultHostKinds(guarded)).toBe('ssh,sftp,herdr,herdr-agents,herdr-guarded');
  expect(defaultHostKinds({...guarded, LAZYSH_TEST_HERDR: ''})).toBe('ssh,sftp,herdr-guarded');
  expect(defaultHostKinds({...guarded, LAZYSH_TEST_RECEIVER_BIN: ''})).toBe('ssh,sftp');
  expect(defaultHostKinds({...guarded, LAZYSH_TEST_TMUX: '/tmux'})).toBe('ssh,sftp,herdr,herdr-agents,herdr-guarded,tmux-launch,tmux');
});
