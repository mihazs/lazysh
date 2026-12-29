import {randomBytes} from 'node:crypto';
import {chmod, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {HerdrFixture, herdrTools} from '../../../../tests/support/androidHerdr';
import {TmuxFixture} from '../../../../tests/support/androidTmux';
import {ZellijFixture} from '../../../../tests/support/androidZellij';
import {SshFixture} from '../../../../tests/support/sshFixture';
import type {Adb} from './device';
import {startFreshCodexHost} from './freshCodexHost';

// Owned SSH, Mosh, Herdr, tmux, rmux and Zellij hosts for the suite: the fixtures of the instrumented and desktop suites, started in onPrepare
// and reached from the guest through `adb reverse` (Mosh needs the emulator host address for UDP). Nothing here touches a personal server.

export type HostKind = 'ssh' | 'mosh' | 'herdr' | 'herdr-guarded' | 'herdr-agents' | 'herdr-fresh-codex' | 'tmux' | 'tmux-launch' | 'rmux' | 'zellij' | 'sftp';
export const HOST_KINDS: readonly HostKind[] = ['ssh', 'mosh', 'herdr', 'herdr-guarded', 'herdr-agents', 'herdr-fresh-codex', 'tmux', 'tmux-launch', 'rmux', 'zellij', 'sftp'];
/** What a spec needs to reach one owned host. `privateKey` is a secret: never log it or put it on a screen that is captured. */
export interface Endpoint {kind: HostKind; host: string; port: number; username: string; fingerprint: string; privateKey: string; prompt: string; directory: string}
export interface Fixture {ssh: Pick<SshFixture, 'port' | 'username' | 'fingerprint' | 'privateKey' | 'prompt' | 'directory'>; stop(): Promise<void>; history?(offset?: number): ReturnType<HerdrFixture['history']>; historyDiagnostic?(): ReturnType<HerdrFixture['historyDiagnostic']>}
export type FixtureFactories = Partial<Record<HostKind, () => Promise<Fixture>>>;

// Variables that point at a live Herdr or tmux. They are removed from this process while the fixtures run, so no child can inherit them.
const LIVE_VARIABLES = ['HERDR_SOCKET_PATH', 'HERDR_ENV', 'HERDR_PANE_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID', 'TMUX', 'TMUX_PANE'] as const;

const herdrFixture = (herdr: HerdrFixture): Fixture => ({
  ssh: herdr.ssh, stop: () => herdr.stop(), history: offset => herdr.history(offset, true), historyDiagnostic: () => herdr.historyDiagnostic(true),
});

async function startHerdr(binaryVariable?: 'LAZYSH_TEST_HERDR_GUARDED'): Promise<Fixture> {
  return herdrFixture(await HerdrFixture.start(herdrTools(binaryVariable)));
}

export const defaultFixtures: FixtureFactories = {
  ssh: async () => { const ssh = await SshFixture.start(); return {ssh, stop: () => ssh.stop()}; },
  mosh: async () => {
    const moshBinary = process.env.LAZYSH_NATIVE_MOSH_SERVER;
    if (!moshBinary?.startsWith('/')) throw new Error('An explicit owned Mosh server executable is required');
    const ssh = await SshFixture.start(undefined, {privateTtyGroup: true, moshBinary, observeMoshBootstraps: true});
    return {ssh, stop: () => ssh.stop()};
  },
  herdr: startHerdr,
  'herdr-guarded': () => startHerdr('LAZYSH_TEST_HERDR_GUARDED'),
  // Stock Herdr with a Codex conversation, a blocked and a Claude agent, and a recorded account report (see `agentsFixture`).
  'herdr-agents': async () => {
    const herdr = await HerdrFixture.start(herdrTools(), undefined, false, true);
    try { await herdr.startAgents(); } catch (error) { await herdr.stop().catch(() => undefined); throw error; }
    return herdrFixture(herdr);
  },
  'herdr-fresh-codex': startFreshCodexHost,
  tmux: async () => { const tmux = await TmuxFixture.start(undefined, process.env.LAZYSH_TEST_AGENT_BIN || undefined); return {ssh: tmux.ssh, stop: () => tmux.stop()}; },
  'tmux-launch': async () => { const tmux = await TmuxFixture.start(undefined, process.env.LAZYSH_TEST_AGENT_BIN || undefined, 'tmux', false, true); return {ssh: tmux.ssh, stop: () => tmux.stop()}; },
  rmux: async () => { const rmux = await TmuxFixture.start(undefined, undefined, 'rmux'); return {ssh: rmux.ssh, stop: () => rmux.stop()}; },
  // A fixed session name: a spec has only the endpoint, not the fixture that would otherwise derive one.
  zellij: async () => { const zellij = await ZellijFixture.start(undefined, 'owned-zellij'); return {ssh: zellij.ssh, stop: () => zellij.stop()}; },
  // The plain loopback sshd with the file-transfer subsystem the Files view needs; the other kinds do not offer it.
  sftp: async () => { const ssh = await SshFixture.start(undefined, {sftp: true, shellSeconds: 600}); return {ssh, stop: () => ssh.stop()}; },
};

export interface OwnedHosts {
  /** Per-run mode-0700 directory; holds the mode-0600 endpoint file. */
  directory: string;
  endpointFile: string;
  nonce: string;
  fixtures: Partial<Record<HostKind, Fixture>>;
  ensureForwards(): Promise<void>;
  /** Removes owned forwards unless device ownership was lost; always stops fixtures and restores the local environment. */
  stop(options?: {removeForwards?: boolean}): Promise<void>;
}

export const OWNED_FORWARDS_READY_ENV = 'LAZYSH_E2E_OWNED_FORWARDS_READY';
export function requireOwnedForwards(env: NodeJS.ProcessEnv = process.env) {
  if (env[ENDPOINTS_ENV] && (!env.WDIO_WORKER_ID || env[OWNED_FORWARDS_READY_ENV] !== env.WDIO_WORKER_ID))
    throw new Error('Owned SSH reverse preflight unavailable');
}

const historyKinds = ['herdr-guarded', 'herdr-agents'] as const;
const isHistorySpec = (specs: readonly string[]) => specs.some(path => basename(path) === '1402-herdr-finger-history.e2e.ts');
export const HERDR_HISTORY_READY_ENV = 'LAZYSH_E2E_HERDR_HISTORY_READY';
export function requireHerdrHistoryBaseline(specs: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  if (isHistorySpec(specs) && (!env.WDIO_WORKER_ID || env[HERDR_HISTORY_READY_ENV] !== env.WDIO_WORKER_ID))
    throw new Error('Owned Herdr history baseline unavailable');
}

/** A retry shares the host, not the worker. Reset only the owned fixture before a new reader attaches. */
export async function prepareHerdrHistory(hosts: OwnedHosts | undefined, specs: readonly string[]) {
  if (!isHistorySpec(specs)) return;
  const receipts = [];
  for (const kind of historyKinds) {
    const fixture = hosts?.fixtures[kind];
    if (!fixture?.history) throw new Error('Owned Herdr history baseline unavailable');
    const before = await fixture.history();
    const after = before.offset === 0 && before.newTail ? before : await fixture.history(0);
    if (after.offset !== 0 || !after.newTail) throw new Error('Owned Herdr history did not return to its newest tail');
    receipts.push({kind, previousOffset: before.offset, previousTail: before.newTail, offset: after.offset, newTail: after.newTail});
  }
  return receipts;
}

/** Bounded host evidence after a failed history worker; it may have changed during its teardown. */
export async function failedHerdrHistory(hosts: OwnedHosts | undefined, exitCode: number, specs: readonly string[]) {
  if (!exitCode || !isHistorySpec(specs)) return;
  const receipts = [];
  for (const kind of historyKinds) {
    const fixture = hosts?.fixtures[kind];
    if (fixture?.historyDiagnostic) {
      const receipt = await fixture.historyDiagnostic().catch(() => ({state: 'unavailable', stage: 'post-worker'}));
      receipts.push({kind, receipt});
    }
  }
  return receipts;
}

export interface StartOptions {
  adb: Adb;
  serial?: string;
  kinds: readonly HostKind[];
  fixtures?: FixtureFactories;
}

export async function startHosts({adb, serial, kinds, fixtures = defaultFixtures}: StartOptions): Promise<OwnedHosts> {
  const saved = Object.fromEntries(LIVE_VARIABLES.map(name => [name, process.env[name]]));
  for (const name of LIVE_VARIABLES) delete process.env[name];
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-mobile-e2e-run-'));
  const nonce = randomBytes(4).toString('hex');
  const started: [HostKind, Fixture][] = [], reversed: string[] = [];
  const reverseTargets = async () => {
    const rows = (await adb('reverse', '--list')).trim().split(/\r?\n/);
    const targets = new Map<string, string>();
    for (const row of rows) {
      const [, source, target] = row.trim().split(/\s+/);
      if (source && target) targets.set(source, target);
    }
    return targets;
  };
  const forward = (endpoint: string) => adb('reverse', '--no-rebind', endpoint, endpoint);
  const ensureForwards = async () => {
    if (!reversed.length) return;
    const targets = await reverseTargets();
    // ADB discards all reverse mappings when it reconnects the guest transport.
    if (reversed.some(endpoint => targets.has(endpoint) && targets.get(endpoint) !== endpoint))
      throw new Error('Owned SSH reverse has a different destination');
    for (const endpoint of reversed) {
      if (!targets.has(endpoint)) await forward(endpoint);
    }
  };
  const stop = async ({removeForwards = true}: {removeForwards?: boolean} = {}) => {
    const failures: unknown[] = [];
    const attempt = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { failures.push(error); } };
    if (removeForwards && reversed.length) await attempt(async () => {
      const targets = await reverseTargets();
      for (const endpoint of reversed.splice(0)) {
        if (targets.get(endpoint) === endpoint) await attempt(() => adb('reverse', '--remove', endpoint));
      }
    });
    for (const [, fixture] of started.splice(0).reverse()) await attempt(() => fixture.stop());
    await attempt(() => rm(directory, {recursive: true, force: true}));
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    if (failures.length) throw new Error(`Owned host teardown failed (${failures.length}): ${failures.map(error => (error as Error).message).join('; ')}`);
  };
  try {
    await chmod(directory, 0o700);
    const endpoints: Partial<Record<HostKind, Endpoint>> = {};
    for (const kind of kinds) {
      // An adb reverse is TCP-only; Mosh's SSH bootstrap and UDP datagrams need the actual emulator host.
      if (kind === 'mosh' && !/^emulator-[0-9]{4,5}$/.test(serial ?? '')) throw new Error('Mosh acceptance requires an explicitly selected owned Android emulator');
      const start = fixtures[kind];
      if (!start) throw new Error(`No fixture for the ${kind} host`);
      const fixture = await start();
      started.push([kind, fixture]);
      const {ssh} = fixture;
      if (kind !== 'mosh') {
        // --no-rebind: never replace a forward somebody else owns.
        const endpoint = `tcp:${ssh.port}`;
        await forward(endpoint);
        reversed.push(endpoint);
      }
      endpoints[kind] = {kind, host: kind === 'mosh' ? '10.0.2.2' : '127.0.0.1', port: ssh.port, username: ssh.username, fingerprint: ssh.fingerprint, privateKey: ssh.privateKey, prompt: ssh.prompt, directory: ssh.directory};
    }
    const endpointFile = join(directory, 'endpoints.json');
    await writeFile(endpointFile, JSON.stringify({nonce, endpoints}), {mode: 0o600});
    return {directory, endpointFile, nonce, fixtures: Object.fromEntries(started) as OwnedHosts['fixtures'], ensureForwards, stop};
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
}

/** Worker side: where the launcher put the endpoints. */
export const ENDPOINTS_ENV = 'LAZYSH_E2E_ENDPOINTS';

export async function readEndpoint(kind: HostKind = 'ssh', file = process.env[ENDPOINTS_ENV]): Promise<Endpoint> {
  if (!file) throw new Error(`No owned hosts: the launcher did not start any (${ENDPOINTS_ENV} is unset; see LAZYSH_E2E_HOSTS)`);
  const endpoint = (JSON.parse(await readFile(file, 'utf8')) as {endpoints: Partial<Record<HostKind, Endpoint>>}).endpoints[kind];
  if (!endpoint) throw new Error(`The run did not start an owned ${kind} host (LAZYSH_E2E_HOSTS)`);
  return endpoint;
}

/** The per-run nonce the launcher chose; it makes host names and typed text unique to this run. */
export const runNonce = (nonce = process.env.LAZYSH_E2E_NONCE) => {
  if (!nonce) throw new Error('LAZYSH_E2E_NONCE is unset: owned hosts were not started');
  return nonce;
};

/** A per-run unique host name, so tests never collide with each other or with a leftover from an earlier run. */
export const hostName = (label: string, nonce = runNonce()) => `e2e-${nonce}-${label}`;

/** The hosts a run starts when LAZYSH_E2E_HOSTS is unset: SSH and SFTP, plus Herdr (stock, and the guarded build when given) when its owned binaries are given (the Agent view journey needs it) the tmux launcher when its owned binaries are provided, and one tmux, rmux and Zellij session host per pinned multiplexer. */
export const defaultHostKinds = (env: NodeJS.ProcessEnv = process.env) => {
  const kinds: HostKind[] = ['ssh', 'sftp'];
  if (env.LAZYSH_NATIVE_MOSH_SERVER) kinds.push('mosh');
  if (env.LAZYSH_TEST_AGENT_BIN && env.LAZYSH_TEST_RECEIVER_BIN) {
    if (env.LAZYSH_TEST_HERDR) kinds.push('herdr', 'herdr-agents');
    if (env.LAZYSH_TEST_HERDR_GUARDED) kinds.push('herdr-guarded');
  }
  if (env.LAZYSH_TEST_TMUX && env.LAZYSH_TEST_AGENT_BIN) kinds.push('tmux-launch');
  if (env.LAZYSH_TEST_TMUX) kinds.push('tmux');
  if (env.LAZYSH_TEST_RMUX) kinds.push('rmux');
  if (env.LAZYSH_TEST_ZELLIJ) kinds.push('zellij');
  return kinds.join(',');
};

export function hostKinds(value = process.env.LAZYSH_E2E_HOSTS ?? defaultHostKinds()): HostKind[] {
  const kinds = value.split(',').map(kind => kind.trim()).filter(Boolean);
  const unknown = kinds.filter(kind => !(HOST_KINDS as readonly string[]).includes(kind));
  if (unknown.length) throw new Error(`Unknown LAZYSH_E2E_HOSTS entries: ${unknown.join(', ')} (use ${HOST_KINDS.join(', ')})`);
  return kinds as HostKind[];
}
