import {afterEach, expect, test} from 'bun:test';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {adbFor} from './device';
import {createFakeAdb} from './fakeAdb';
import {installFakeCli, listeningPorts, startFakeIdp, type FakeIdp} from './authSignin';

let idp: FakeIdp | undefined, cli: ChildProcess | undefined, directory: string | undefined, fake: Awaited<ReturnType<typeof createFakeAdb>> | undefined;
afterEach(async () => {
  cli?.kill(); cli = undefined;
  await idp?.stop(); idp = undefined;
  if (directory) await rm(directory, {recursive: true, force: true});
  if (fake) await rm(fake.directory, {recursive: true, force: true});
  directory = fake = undefined;
});

test('listeningPorts reads only sockets in the listening state, IPv4 and IPv6', () => {
  const table = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0',
    '   1: 0100007F:C350 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1000        0 2 1 0',
    '   0: 00000000000000000000000001000000:2328 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  0 0 3 1 0',
  ].join('\n');
  expect([...listeningPorts(table)].sort()).toEqual([0x1f90, 0x2328].sort());
  expect(listeningPorts('').size).toBe(0);
});

test('the fake provider and CLI complete a sign-in when the browser follows the redirect, and the provider refuses a changed redirect URI', async () => {
  fake = await createFakeAdb();
  idp = await startFakeIdp(adbFor('fake:5555', fake.binary));
  expect((await fake.read()).reverses).toEqual([`tcp:${idp.port}`]);
  directory = await mkdtemp(join(tmpdir(), 'lazysh-auth-signin-test-'));
  const script = await installFakeCli(directory), result = join(directory, 'result.json');
  expect(idp.browserUrl).toBe(`http://idp.localhost:${idp.port}`);
  cli = spawn('python3', ['-I', script, 'web', idp.url, result, '20', idp.browserUrl], {stdio: ['ignore', 'pipe', 'inherit']});
  let printed = '';
  const authorize = await new Promise<string>(resolve => cli!.stdout!.on('data', (data: Buffer) => {
    printed += data.toString();
    const url = /(http:\/\/\S+\/authorize\?\S+)/.exec(printed)?.[1];
    if (url) resolve(url);
  }));
  const guestAuthorize = new URL(authorize);
  expect(guestAuthorize.origin).toBe(idp.browserUrl);
  // Exercise the same provider endpoint without requiring the host resolver to support .localhost.
  const localAuthorize = new URL(guestAuthorize.pathname + guestAuthorize.search, idp.url);
  const redirect = await fetch(localAuthorize, {redirect: 'manual'});
  expect(redirect.status).toBe(302);
  const callback = redirect.headers.get('location')!;
  expect((await fetch(callback)).status).toBe(200);
  await new Promise<void>(resolve => cli!.once('exit', () => resolve()));
  const done = JSON.parse(await readFile(result, 'utf8')) as {access_token: string; redirect_uri: string};
  expect(done.access_token).toStartWith('TOKEN-');
  expect(callback.startsWith(done.redirect_uri)).toBe(true);
  // The same code with another redirect URI is refused (RFC 6749 4.1.3).
  const again = await fetch(localAuthorize, {redirect: 'manual'});
  const code = new URL(again.headers.get('location')!).searchParams.get('code');
  const refused = await fetch(`${idp.url}/token`, {method: 'POST', body: JSON.stringify({code, redirect_uri: 'http://127.0.0.1:1/oauth/callback', code_verifier: 'x'})});
  expect(refused.status).toBe(400);
  await idp.stop(); idp = undefined;
  expect((await fake.read()).reverses).toEqual([]);
});
