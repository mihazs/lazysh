import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The pinned Bun must retry a tarball response cut short and still reject altered bytes (#3378).
const temporary: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true });
});

type Reply = 'exact' | 'short' | 'altered';

async function scenario(frozenReplies: Reply[]) {
  let replies: Reply[] = ['exact'];
  const root = await mkdtemp(join(tmpdir(), 'lazysh-bun-integrity-'));
  temporary.push(root);
  await mkdir(join(root, 'package'));
  await writeFile(join(root, 'package/package.json'), '{"name":"fixture-pkg","version":"1.0.0"}');
  // Large enough to span many reads, like a real package tarball.
  await writeFile(join(root, 'package/blob.bin'), crypto.getRandomValues(new Uint8Array(700_000)));
  Bun.spawnSync(['tar', '-czf', join(root, 'fixture.tgz'), '-C', root, 'package']);
  const tarball = Buffer.from(await Bun.file(join(root, 'fixture.tgz')).arrayBuffer());
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const altered = Buffer.from(tarball);
  altered[altered.length - 12] ^= 0xff;
  let tarballRequests = 0;
  const server = createServer((request, response) => {
    if (request.url !== '/fixture-pkg/-/fixture-pkg-1.0.0.tgz') {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${'/fixture-pkg/-/fixture-pkg-1.0.0.tgz'}`;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ name: 'fixture-pkg', 'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: 'fixture-pkg', version: '1.0.0', dist: { tarball: url, integrity } } } }));
      return;
    }
    const reply = replies[Math.min(tarballRequests++, replies.length - 1)];
    const body = reply === 'altered' ? altered : tarball;
    response.writeHead(200, { 'content-length': body.length });
    if (reply === 'short') { response.write(body.subarray(0, body.length - 20)); response.socket?.end(); } else response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(join(project, 'package.json'), '{"name":"project","private":true,"dependencies":{"fixture-pkg":"1.0.0"}}');
  await writeFile(join(project, 'bunfig.toml'), `[install]\nregistry = "http://127.0.0.1:${(server.address() as { port: number }).port}/"\n`);
  // Async: the registry lives in this process, so a blocking spawn would starve it.
  const install = async (args: string[], cache: string) => {
    const child = Bun.spawn([process.execPath, 'install', ...args], {
      cwd: project, stdout: 'pipe', stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', HOME: root, BUN_INSTALL_CACHE_DIR: join(root, cache) },
    });
    const [stdout, stderr, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { status, output: stderr + stdout };
  };
  // Write the lockfile from a clean response, then install it frozen from an empty cache and node_modules.
  expect((await install([], 'seed-cache')).status).toBe(0);
  await rm(join(project, 'node_modules'), { recursive: true, force: true });
  replies = frozenReplies;
  tarballRequests = 0;
  return { ...(await install(['--frozen-lockfile'], 'frozen-cache')), tarballRequests };
}

test('a frozen install recovers when the first tarball response ends short of its content length', async () => {
  const { status, output, tarballRequests } = await scenario(['short', 'exact']);
  expect({ status, output }).toMatchObject({ status: 0 });
  expect(tarballRequests).toBe(2);
});

test('a frozen install rejects a full-length tarball with one changed byte', async () => {
  const { status, output } = await scenario(['altered']);
  expect(status).not.toBe(0);
  expect(output).toContain('Integrity check failed');
});
