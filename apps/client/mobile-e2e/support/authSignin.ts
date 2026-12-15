import {spawn} from 'node:child_process';
import {copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {reversePort} from './webdav';
import type {Adb} from './device';

// The owned fixtures of the whole-app sign-in journey (#1515): the fake identity provider (loopback HTTP: authorize with PKCE,
// token with an exact redirect_uri check) and the fake `aws sso login`-shaped CLI. The Rust acceptance test of the same
// sign-in embeds the same two scripts, so the app is checked against one definition of what the provider and the CLI do.
// Nothing here uses a real account, a credential or a network beyond loopback.

const scripts = fileURLToPath(new URL('../../../../tests/support/auth-signin/', import.meta.url));

export interface FakeIdp {
  /** The CLI exchanges the code for a token on the host. */
  url: string;
  /** The browser's provider origin through adb reverse, separate from the callback address. */
  browserUrl: string;
  port: number;
  stop(): Promise<void>;
}

/** Starts the fake identity provider on a free host loopback port. Pass `adb` to forward that port to the guest. */
export async function startFakeIdp(adb?: Adb): Promise<FakeIdp> {
  const child = spawn('python3', ['-I', join(scripts, 'fake_idp.py')], {stdio: ['ignore', 'pipe', 'inherit']});
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  const stopProcess = async () => { child.kill('SIGTERM'); await exited; };
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The fake identity provider did not print its port')), 10_000);
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`The fake identity provider exited with ${code}`)));
      child.stdout.once('data', (data: Buffer) => { clearTimeout(timer); resolve(Number(data.toString().trim())); });
    });
    if (!Number.isInteger(port) || port < 1024) throw new Error('The fake identity provider reported an invalid port');
    const unforward = adb ? await reversePort(adb, port) : undefined;
    const url = `http://127.0.0.1:${port}`;
    // The reserved .localhost name reaches the guest loopback without looking like a callback the tunnel must own.
    const browserUrl = adb ? `http://idp.localhost:${port}` : url;
    return {url, browserUrl, port, stop: async () => { try { await unforward?.(); } finally { await stopProcess(); } }};
  } catch (error) {
    await stopProcess();
    throw error;
  }
}

/** Puts the fake CLI where the owned SSH host's shell can run it (`python3 <path> web <idp> <result> <seconds>`). Returns its path. */
export async function installFakeCli(directory: string) {
  const target = join(directory, 'fake_cli.py');
  await copyFile(join(scripts, 'fake_cli.py'), target);
  return target;
}

/** The TCP ports in the listening state (`0A`) in the text of `/proc/net/tcp` and `/proc/net/tcp6`. */
export function listeningPorts(procNetTcp: string) {
  const ports = new Set<number>();
  for (const row of procNetTcp.split('\n')) {
    const [, local, , state] = row.trim().split(/\s+/);
    if (state === '0A' && local) ports.add(parseInt(local.slice(local.lastIndexOf(':') + 1), 16));
  }
  return ports;
}

/** Ports with a listener on the guest, as `adb shell` sees them. A tunnel that is up shows here and one that has closed does not. */
export async function deviceListeners(adb: Adb) {
  return listeningPorts(await adb('shell', 'cat', '/proc/net/tcp', '/proc/net/tcp6'));
}
