import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { gitFixtureRoots, project } from './support/gitFixture';
import { document, executedSteps, interpolate, type Context } from './support/workflowGraph';
import { moonJson, plannedTargets } from './support/moon';

const script = join(project, '.github', 'scripts', 'pinned-download.sh');
const pinned = 'pinned fixture bytes';
const sha = createHash('sha256').update(pinned).digest('hex');
const roots = gitFixtureRoots('lazysh-pinned-download-test-');
afterAll(() => roots.cleanup());
const read = (path: string) => readFile(path, 'utf8').catch(() => undefined);

/** A fixture root whose fake curl records its argv and writes `SERVED` to its -o target. */
async function fakeCurl(cached?: string, cacheName = 'cache') {
  const { root: directory } = await roots.create();
  const bin = join(directory, 'bin'), calls = join(directory, 'calls'), cache = join(directory, cacheName);
  await mkdir(bin);
  await writeFile(join(bin, 'curl'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$CALLS"\nif [ "${1:-}" = --write-out ] && [ -n "${HTTP_STATUS:-}" ]; then\n  printf \'%s\' "$HTTP_STATUS"\n  [ "$HTTP_STATUS" = 200 ] || exit 22\nfi\nfor target; do :; done\nprintf \'%s\' "$SERVED" > "$target"\ncase "$*" in *"${UNAVAILABLE_URL:-https://unused.invalid}"*) exit 22;; esac\nexit "$CURL_EXIT"\n', { mode: 0o700 });
  if (cached !== undefined) { await mkdir(cache); await writeFile(join(cache, sha), cached); }
  const run = async (argv: string[], env: Record<string, string>, { served = pinned, curlExit = 0 } = {}) => {
    const child = Bun.spawn(argv, { cwd: project, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, SERVED: served, CURL_EXIT: String(curlExit), ...env } });
    const exit = await child.exited;
    return { exit, calls: (await read(calls))?.trim().split('\n') ?? [], cached: await read(join(cache, sha)) };
  };
  return { directory, cache, run };
}

/** Run the helper with a fake curl, optionally over a restored cache entry. */
async function download({ cached, served = pinned, curlExit = 0 }: { cached?: string; served?: string; curlExit?: number } = {}) {
  const { directory, cache, run } = await fakeCurl(cached);
  const output = join(directory, 'fixture.tar.gz');
  const result = await run(['sh', script, sha, output, '--fail', '--max-filesize', '64', 'https://example.invalid/fixture.tar.gz'],
    { LAZYSH_PINNED_DOWNLOADS: cache }, { served, curlExit });
  return { ...result, path: output, output: await read(output) };
}

test('a cache miss downloads with the caller curl arguments and caches only the matching bytes', async () => {
  const result = await download();
  expect(result).toMatchObject({ exit: 0, output: pinned, cached: pinned });
  expect(result.calls).toEqual([`--fail --max-filesize 64 https://example.invalid/fixture.tar.gz -o ${result.path}`]);
});

test('a matching cached copy is used without contacting the host', async () => {
  expect(await download({ cached: pinned, served: 'never served' })).toMatchObject({ exit: 0, output: pinned, cached: pinned, calls: [] });
});

test('a cached copy that no longer matches the pin is downloaded again and replaced', async () => {
  const result = await download({ cached: 'stale or tampered bytes' });
  expect(result).toMatchObject({ exit: 0, output: pinned, cached: pinned });
  expect(result.calls).toHaveLength(1);
});

test('bytes that do not match the pin reach the caller for rejection but are never cached', async () => {
  const result = await download({ served: 'changed upstream bytes' });
  expect(result).toMatchObject({ exit: 0, output: 'changed upstream bytes', cached: undefined });
  expect(result.calls).toHaveLength(1);
});

test('a failed download fails the step', async () => {
  const result = await download({ curlExit: 22 });
  expect(result.exit).toBe(22);
  expect(result.cached).toBeUndefined();
});

const releaseUrl = 'https://github.com/gotify/server/releases/download/v3.1.1/gotify-linux-amd64.zip';
const releaseApi = 'https://api.github.com/repos/gotify/server/releases/assets/566290671';
async function downloadRelease(httpStatus: string, served = pinned, curlExit = 0) {
  const {directory, cache, run} = await fakeCurl();
  const output = join(directory, 'fixture.zip');
  const result = await run(['sh', script, sha, output, '--github-release-fallback', releaseUrl, releaseApi,
    '--fail', '--max-filesize', '64'], { LAZYSH_PINNED_DOWNLOADS: cache, HTTP_STATUS: httpStatus }, { served, curlExit });
  return {...result, output: await read(output)};
}

test('a pinned GitHub release falls back to the public asset API only after HTTP 403', async () => {
  const fallback = await downloadRelease('403');
  expect(fallback).toMatchObject({exit: 0, output: pinned, cached: pinned});
  expect(fallback.calls).toHaveLength(2);
  expect(fallback.calls[0]).toContain(releaseUrl);
  expect(fallback.calls[1]).toContain(`--max-filesize 64 --header Accept: application/octet-stream ${releaseApi}`);
  const success = await downloadRelease('200');
  expect(success).toMatchObject({exit: 0, output: pinned, cached: pinned});
  expect(success.calls).toHaveLength(1);
  const missing = await downloadRelease('404');
  expect(missing).toMatchObject({exit: 22, output: undefined, cached: undefined});
  expect(missing.calls).toHaveLength(1);
});

test('a failed or unpinned GitHub asset API response cannot seed the cache', async () => {
  expect(await downloadRelease('403', '{"asset":"metadata"}')).toMatchObject({exit: 1, cached: undefined});
  expect(await downloadRelease('403', pinned, 22)).toMatchObject({exit: 22, cached: undefined});
});

test('a pinned archive can resume a partial transfer before it enters the cache', async () => {
  const { root: directory } = await roots.create();
  const output = join(directory, 'fixture.tar.gz'), cache = join(directory, 'cache');
  await writeFile(join(directory, 'curl'), `#!/bin/sh
resume=0
if [ "$1" = --continue-at ] && [ "$2" = - ]; then resume=1; fi
for target; do :; done
if [ "$resume" = 1 ]; then printf 'fixture bytes' >> "$target"; exit 0; fi
printf 'pinned ' > "$target"
exit 28
`, {mode: 0o700});
  const child = Bun.spawn(['sh', script, sha, output, 'https://example.invalid/fixture.tar.gz'], {env:{
    ...process.env, PATH:`${directory}:${process.env.PATH}`, LAZYSH_PINNED_DOWNLOADS:cache, LAZYSH_RESUME_PINNED_DOWNLOAD:'1',
  }});
  expect(await child.exited).toBe(0);
  expect(await read(output)).toBe(pinned);
  expect(await read(join(cache, sha))).toBe(pinned);
});

test('a slow pinned download keeps resuming while it makes progress and stops when it stalls', async () => {
  for (const [chunk, exit, calls] of [['printf x', 0, 4], [':', 28, 2]] as const) {
    const { root: directory } = await roots.create();
    const output = join(directory, 'fixture.tar.gz'), count = join(directory, 'calls');
    await writeFile(join(directory, 'curl'), `#!/bin/sh
for target; do :; done
printf . >> ${count}
if [ "$(wc -c < ${count})" -ge 4 ]; then printf 'pinned fixture bytes' > "$target"; exit 0; fi
if [ "$(wc -c < ${count})" = 1 ]; then printf x > "$target"; else ${chunk} >> "$target"; fi
exit 28
`, {mode: 0o700});
    const child = Bun.spawn(['sh', script, sha, output, 'https://example.invalid/fixture.tar.gz'], {env:{
      ...process.env, PATH:`${directory}:${process.env.PATH}`, LAZYSH_PINNED_DOWNLOADS:join(directory, 'cache'), LAZYSH_RESUME_PINNED_DOWNLOAD:'1',
    }});
    expect(await child.exited).toBe(exit);
    expect((await read(count))?.length).toBe(calls);
  }
});

test('the tmux fixture retries on Ubuntu and rejects a corrupt fallback archive', async () => {
  const primary = 'https://github.com/tmux/tmux/releases/download/3.4/tmux-3.4.tar.gz';
  const mirror = 'https://archive.ubuntu.com/ubuntu/pool/main/t/tmux/tmux_3.4.orig.tar.gz';
  const checks = await document('.github/workflows/checks.yml');
  const step = checks.jobs['native-linux'].steps.find((entry: any) => entry.name === 'Build the pinned official tmux fixture outside the checkout');
  const download = step.run.split('\ntar --extract')[0].split('\n').slice(1).join('\n')
    .replaceAll('551ab8dea0bf505c0ad6b7bb35ef567cdde0ccb84357df142c254f35a23e19aa', sha)
    .replaceAll('707213', String(pinned.length));
  for (const [served, exit] of [[pinned, 0], [pinned.toUpperCase(), 1]] as const) {
    const { directory, run } = await fakeCurl();
    const result = await run(['bash', '-e', '-c', download], { UNAVAILABLE_URL: primary, RUNNER_TEMP: directory }, { served });
    expect(result.exit).toBe(exit);
    expect(result.calls.map(call => call.match(/https:\/\/\S+/)?.[0])).toEqual([primary, mirror]);
  }
});

test('the Mosh fixture falls back after a release download failure and still checks the pin', async () => {
  const checks = await document('.github/workflows/checks.yml');
  const step = checks.jobs['native-android-runtime'].steps.find((entry: any) => entry.name === 'Build the pinned official Mosh fixture outside the checkout');
  const download = step.run.split('\ntar --extract')[0].replaceAll('872e4b134e5df29c8933dff12350785054d2fd2839b5ae6b5587b14db1465ddd', sha);
  for (const [unavailable, served, exit] of [[true, pinned, 0], [true, 'wrong bytes', 1], [false, pinned, 0]] as const) {
    const { directory, run } = await fakeCurl();
    const result = await run(['bash', '-e', '-c', download], { UNAVAILABLE_URL: unavailable ? 'https://github.com/mobile-shell/mosh/' : '', RUNNER_TEMP: directory }, { served });
    expect(result.calls).toHaveLength(unavailable ? 2 : 1);
    expect(result.calls[0]).toContain('https://github.com/mobile-shell/mosh/releases/download/');
    if (unavailable) expect(result.calls[1]).toContain('https://deb.debian.org/debian/pool/main/m/mosh/mosh_1.4.0.orig.tar.gz');
    expect(result.exit).toBe(exit);
  }
});

test('both pinned rmux workflows recover a 403 only with their matching asset bytes', async () => {
  const checks = await document('.github/workflows/checks.yml');
  const step = checks.jobs['native-linux-runtimes'].steps.find((entry: any) => entry.name === 'Install the pinned official rmux 0.11.0 release outside the checkout');
  const download = step.run.split('\ntar --extract')[0]
    .replace(/sha256=[0-9a-f]{64} size=\d+/g, `sha256=${sha} size=${pinned.length}`);
  for (const [version, asset] of [['0.10.0', '501527632'], ['0.11.0', '817164936']]) {
    const primary = `https://github.com/Helvesec/rmux/releases/download/v${version}/rmux-${version}-linux-x86_64.tar.gz`;
    for (const [served, exit] of [[pinned, 0], ['pinned fixture bytez', 1]] as const) {
      const { directory, cache, run } = await fakeCurl();
      const result = await run(['bash', '-e', '-c', download], {
        RUNNER_TEMP: directory, LAZYSH_PINNED_DOWNLOADS: cache, HTTP_STATUS: '403', UNAVAILABLE_URL: primary, LAZYSH_RMUX_FIXTURE_RELEASE: version,
      }, { served });
      expect(result.exit).toBe(exit);
      expect(result.calls).toHaveLength(2);
      expect(result.calls[0]).toContain(primary);
      expect(result.calls[1]).toContain(`--header Accept: application/octet-stream https://api.github.com/repos/Helvesec/rmux/releases/assets/${asset}`);
    }
  }
});

test('both Zig downloads allow slow progress and still verify the archive before extraction', async () => {
  const linux = (await document('.github/actions/ghostty-zig/action.yml')).runs.steps;
  const windows = await readFile(join(project, '.github/scripts/windows-terminal-zig.sh'), 'utf8');
  const linuxStep = linux.find((step: any) => step.name === 'Provision checksum-verified Zig 0.16.0 outside the checkout');
  const windowsDownload = windows.split('\n').findIndex(line => line.startsWith('LAZYSH_RESUME_PINNED_DOWNLOAD=1'));
  expect(windowsDownload).toBeGreaterThan(0);
  const checks = (await document('.github/workflows/checks.yml')).jobs['terminal-windows'].steps;
  const app = (await document('.github/workflows/windows-surface-probe.yml')).jobs['terminal-windows-app-host'].steps;
  for (const steps of [checks, app]) {
    expect(steps.some((step: any) => step.run?.includes('sh .github/scripts/windows-terminal-zig.sh'))).toBe(true);
  }
  for (const [download, verify, extract] of [
    linuxStep.run.trim().split('\n').slice(1, 4),
    windows.split('\n').slice(windowsDownload, windowsDownload + 3),
  ]) {
    expect(download).toContain('LAZYSH_RESUME_PINNED_DOWNLOAD=1');
    expect(download).toContain("--proto '=https' --tlsv1.2 --connect-timeout 20");
    expect(download).toContain('--speed-limit 1024 --speed-time 30 --max-time 720');
    expect(verify).toContain('sha256sum --check --strict');
    expect(extract).toMatch(/tar -xJf|Expand-Archive/);
  }
});

// The Parakeet build script otherwise downloads the pinned Linux x64 ORT archive from GitHub.
const ortAction = './.github/actions/parakeet-onnxruntime';
const parakeetAction = await document(`${ortAction.slice(2)}/action.yml`);
const parakeetSteps = parakeetAction.runs.steps;
const ortStep = parakeetSteps.find((step: any) => step.run);
const eigenStep = parakeetSteps.find((step: any) => step.id === 'eigen');
const ortEnvironment = (platform: string): Record<string, string> =>
  Object.fromEntries(Object.entries(ortStep.env).map(([key, value]) => [key, String(interpolate(value, { inputs: { platform } }))]));

test('the Parakeet action supplies Eigen over bounded verified HTTP/1.1 and rejects incorrect bytes', async () => {
  expect(eigenStep).toBeDefined();
  const { directory, run } = await fakeCurl(undefined, 'lazysh-parakeet-onnxruntime-cache');
  const githubEnv = join(directory, 'github-env');
  const env = { ...eigenStep.env, RUNNER_TEMP: directory, GITHUB_ENV: githubEnv,
    EIGEN_SHA256: sha, EIGEN_SIZE: String(pinned.length), EIGEN_URL: 'https://example.invalid/eigen.tar.gz' };
  const command = ['bash', '-e', '-c', eigenStep.run];
  expect((await run(command, env, { served: 'pinned fixture bytez' })).exit).not.toBe(0);
  expect(await read(githubEnv)).toBeUndefined();
  const result = await run(command, env);
  expect(result).toMatchObject({ exit: 0, cached: pinned });
  expect(result.calls.at(-1)?.split(' ')).toEqual(expect.arrayContaining([
    '--http1.1', '--retry', '3', '--retry-all-errors', '--proto', '=https', '--tlsv1.2', 'https://example.invalid/eigen.tar.gz',
  ]));
  expect(await read(githubEnv)).toBe(`LAZYSH_PARAKEET_EIGEN_ARCHIVE=${join(directory, 'lazysh-parakeet-onnxruntime', eigenStep.env.EIGEN_NAME)}\n`);
});

async function localHttps(reply: RequestListener) {
  const { root: directory } = await roots.create();
  const key = join(directory, 'key.pem'), cert = join(directory, 'cert.pem');
  const openssl = Bun.spawn(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdout: 'ignore', stderr: 'ignore' });
  expect(await openssl.exited).toBe(0);
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, reply).listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  return { directory, cert, server, origin: `https://localhost:${(server.address() as AddressInfo).port}` };
}

/** Run a Parakeet step with real curl against a local HTTPS server whose first connections are reset. */
async function fetchParakeetThroughDroppedConnections(step: string, dropped: number, served = pinned) {
  const versions: string[] = [];
  const { directory, cert, server, origin } = await localHttps((request, response) => {
    versions.push(request.httpVersion);
    response.setHeader('Content-Length', served.length);
    if (versions.length <= dropped) {
      response.write(served.slice(0, 5), () => request.socket.destroy());
    } else response.end(served);
  });
  const bin = join(directory, 'bin');
  await mkdir(bin);
  // Trust only the fixture certificate and skip the pinned 5 s retry delay; every other flag is the action's own.
  await writeFile(join(bin, 'curl'), `#!/bin/sh\nexec "${Bun.which('curl')}" "$@" --cacert "${cert}" --retry-delay 0\n`, { mode: 0o700 });
  try {
    const githubEnv = join(directory, 'github-env');
    const githubOutput = join(directory, 'github-output');
    const eigen = step === 'eigen';
    const assetEnv: Record<string, string> = eigen
      ? { ...eigenStep.env, EIGEN_SHA256: sha, EIGEN_SIZE: String(pinned.length), EIGEN_URL: `${origin}/eigen.tar.gz` }
      : { ...ortEnvironment(step), ORT_SHA256: sha, ORT_SIZE: String(pinned.length), ORT_ORIGIN: origin };
    const child = Bun.spawn(['bash', '-e', '-c', eigen ? eigenStep.run : ortStep.run], { stdout: 'pipe', stderr: 'pipe', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: directory, GITHUB_ENV: githubEnv, GITHUB_OUTPUT: githubOutput, ...assetEnv,
    } });
    const exit = await child.exited;
    const archive = join(directory, 'lazysh-parakeet-onnxruntime', eigen ? assetEnv.EIGEN_NAME : assetEnv.ORT_NAME);
    return { exit, versions, archive: await read(archive), env: await read(githubEnv), output: await read(githubOutput) };
  } finally { server.close(); }
}

test('the pinned rmux fixture recovers from HTTP 503 within its retry bound and still refuses invalid bytes', async () => {
  const checks = await document('.github/workflows/checks.yml');
  const step = checks.jobs['native-linux'].steps.find((entry: any) => entry.name?.startsWith('Install the pinned official rmux 0.10.0 release'));
  const prefix = step.run.split('\ntar --extract')[0]
    .replace('8b3c08853b36360843121597c26d5a0bec92f3649700e807b8eea7a2f4c79388', sha)
    .replace('size=19804406', `size=${pinned.length}`);
  for (const [failures, served, expectedExit, expectedRequests] of [
    [1, pinned, 0, 2],
    [3, pinned, 22, 3],
    [1, 'pinned fixture bytez', 1, 2],
  ] as const) {
    let requests = 0;
    const { directory, cert, server, origin } = await localHttps((_request, response) => {
      if (++requests <= failures) return response.writeHead(503).end();
      response.setHeader('Content-Length', served.length).end(served);
    });
    const cache = join(directory, 'cache');
    try {
      const command = prefix.replace('https://github.com/Helvesec/rmux/releases/download/v$version/$archive.tar.gz', `${origin}/fixture.tar.gz`);
      const result = Bun.spawn(['bash', '-e', '-c', command], { cwd: project, stdout: 'pipe', stderr: 'pipe',
        env: { ...process.env, RUNNER_TEMP: directory, LAZYSH_PINNED_DOWNLOADS: cache, LAZYSH_RMUX_FIXTURE_RELEASE: '0.11.0', CURL_CA_BUNDLE: cert } });
      expect({exit:await result.exited,requests}).toEqual({exit:expectedExit,requests:expectedRequests});
      expect(await read(join(cache, sha))).toBe(expectedExit === 0 ? pinned : undefined);
    } finally { server.close(); }
  }
}, 30_000);

test('the Eigen step recovers from reset HTTPS connections within its retry bound and fails once recovery is exhausted', async () => {
  const recovered = await fetchParakeetThroughDroppedConnections('eigen', 3);
  expect(recovered).toMatchObject({ exit: 0, archive: pinned, versions: ['1.1', '1.1', '1.1', '1.1'] });
  expect(recovered.env).toMatch(/^LAZYSH_PARAKEET_EIGEN_ARCHIVE=.*eigen-5\.0\.1\.tar\.gz\n$/);
  const exhausted = await fetchParakeetThroughDroppedConnections('eigen', 4);
  expect(exhausted.exit).not.toBe(0);
  expect(exhausted).toMatchObject({ env: undefined, versions: ['1.1', '1.1', '1.1', '1.1'] });
}, 60_000);

test('the required Android build recovers an interrupted ONNX Runtime download before compiling', async () => {
  const { steps } = (await document('.github/workflows/checks.yml')).jobs['native-android'];
  const build = steps.findIndex((step: any) => step.run === 'bun run build:android');
  const provider = steps.slice(0, Math.max(0, build)).find((step: any) => step.uses === ortAction);
  expect(provider?.with?.platform).toBe('android-arm64');
  const recovered = await fetchParakeetThroughDroppedConnections(provider.with.platform, 1);
  expect(recovered).toMatchObject({ exit: 0, archive: pinned, env: undefined, versions: ['1.1', '1.1'] });
  const archive = recovered.output?.match(/^archive=(.*onnxruntime-android-arm64-v8a-static_lib-1\.28\.2\.zip)\n$/)?.[1];
  expect(archive).toBeDefined();
  const actionOutput = interpolate(parakeetAction.outputs.archive.value, { steps: { [ortStep.id]: { outputs: { archive } } } });
  expect(interpolate(steps[build].env.LAZYSH_PARAKEET_ORT_ARCHIVE, { steps: { [provider.id]: { outputs: { archive: actionOutput } } } })).toBe(archive);
  const exhausted = await fetchParakeetThroughDroppedConnections(provider.with.platform, 4);
  expect(exhausted.exit).not.toBe(0);
  expect(exhausted).toMatchObject({ env: undefined, output: undefined, versions: ['1.1', '1.1', '1.1', '1.1'] });
  const corrupt = await fetchParakeetThroughDroppedConnections(provider.with.platform, 0, 'pinned fixture bytez');
  expect(corrupt.exit).not.toBe(0);
  expect(corrupt).toMatchObject({ env: undefined, output: undefined });
}, 60_000);

/** Run the action's provisioning step with fixture bytes pinned in place of the real archive's. */
async function provisionOrt({ cached, served = pinned }: { cached?: string; served?: string } = {}) {
  const { directory, run } = await fakeCurl(cached, 'lazysh-parakeet-onnxruntime-cache');
  const githubEnv = join(directory, 'github-env');
  const env = ortEnvironment('linux-x64');
  const result = await run(['bash', '-e', '-c', ortStep.run], { ...env, RUNNER_TEMP: directory, GITHUB_ENV: githubEnv,
    ORT_SHA256: sha, ORT_SIZE: String(pinned.length), ORT_ORIGIN: 'https://example.invalid' }, { served });
  const archive = join(directory, 'lazysh-parakeet-onnxruntime', env.ORT_NAME);
  return { ...result, archive, bytes: await read(archive), env: (await read(githubEnv)) ?? '' };
}

test('the ORT action downloads the pinned archive with bounded retries and points the build at the verified copy', async () => {
  const result = await provisionOrt();
  expect(result).toMatchObject({ exit: 0, bytes: pinned, cached: pinned, env: `LAZYSH_PARAKEET_ORT_ARCHIVE=${result.archive}\n` });
  expect(result.calls).toHaveLength(1);
  expect(result.calls[0].split(' ')).toEqual(expect.arrayContaining(['--fail', '--retry', '6', '--retry-all-errors',
    `https://example.invalid/${ortEnvironment('linux-x64').ORT_NAME}`]));
});

test('the ORT action reuses a matching restored archive without contacting GitHub', async () => {
  expect(await provisionOrt({ cached: pinned, served: 'never served' })).toMatchObject({ exit: 0, bytes: pinned, calls: [] });
});

test('the ORT action fails and exports nothing when the archive does not match its pin', async () => {
  // Same length as the pinned fixture, so only the checksum can reject these bytes.
  const result = await provisionOrt({ served: 'pinned fixture bytez' });
  expect(result.exit).not.toBe(0);
  expect(result).toMatchObject({ cached: undefined, env: '' });
});

// Resolve `bun run` to package scripts and `moon run` to moon's own resolved task graph, then find
// Cargo or Tauri invocations that compile the Linux client or the Parakeet runtime and so run its
// native build script.
const workspaces = new Map<string, { dir: string; scripts: Record<string, string> }>();
for (const dir of ['.', ...[...new Bun.Glob('{apps,packages}/*/package.json').scanSync(project)].map(path => path.slice(0, -'/package.json'.length))]) {
  const manifest = await Bun.file(join(project, dir, 'package.json')).json();
  workspaces.set(manifest.name, { dir, scripts: manifest.scripts ?? {} });
}
const parakeetCrates = new Set(['apps/client/src-tauri', 'packages/parakeet-runtime']);

// Every task moon can run, with its project directory and shell-visible command line.
const moonSources = new Map<string, string>(((await moonJson(['query', 'projects'])).projects as any[]).map(entry => [entry.id, entry.source]));
const moonTasks = new Map<string, { dir: string; line: string }>();
for (const [id, tasks] of Object.entries<Record<string, any>>((await moonJson(['query', 'tasks'])).tasks))
  for (const task of Object.values(tasks)) moonTasks.set(task.target, { dir: moonSources.get(id)!, line: task.script ?? [task.command, ...(task.args ?? [])].join(' ') });
const moonTargets = (words: string) => words.split(/\s+/).filter(word => /^[#\w-]*:[\w-]+$/.test(word));
// The tasks a `moon run` or `moon ci` command line schedules, dependencies included, planned up front by moon itself.
const moonPlans = new Map<string, string[]>();
const moonInvocations = [await Bun.file(join(project, 'package.json')).text(), ...await Promise.all(
  [...new Bun.Glob('.github/workflows/*.yml').scanSync({ cwd: project, dot: true })].map(path => Bun.file(join(project, path)).text()))].join('\n');
await Promise.all([...new Set([...moonInvocations.matchAll(/\bmoon (?:run|ci) ([^\n&|;"']+)/g)].map(match => moonTargets(match[1]).join(' ')).filter(Boolean))]
  .map(async targets => { moonPlans.set(targets, await plannedTargets(...targets.split(' '))); }));

/** Whether running `script` from package directory `dir` executes a named script that compiles Parakeet. */
function runsScript(dir: string, name: string, seen: Set<string>) {
  const key = `${dir}#${name}`;
  const body = [...workspaces.values()].find(entry => entry.dir === dir)?.scripts[name];
  return body !== undefined && !seen.has(key) && compilesParakeet(body, dir, new Set([...seen, key]));
}

function compilesParakeet(command: string, dir: string, seen = new Set<string>()): boolean {
  return command.split(/&&|\|\||[;|\n]/).some(part => {
    const words = part.trim().split(/\s+/);
    const at = (flag: string) => { const index = words.indexOf(flag); return index < 0 ? undefined : words[index + 1]; };
    if (/\btauri build\b/.test(part)) return true;
    const bun = /\bbun run (?:--cwd (\S+) )?([\w:.-]+)/.exec(part);
    if (bun) return runsScript(bun[1] ? join(dir, bun[1]) : dir, bun[2], seen);
    const moon = /\bmoon (?:run|ci) (.+)/.exec(part);
    if (moon) {
      const planned = moonPlans.get(moonTargets(moon[1]).join(' '));
      if (planned === undefined) throw new Error(`Unplanned moon command: ${part}`);
      return planned.some(target => compilesParakeet(moonTasks.get(target)!.line, moonTasks.get(target)!.dir, seen));
    }
    const cargo = words.indexOf('cargo');
    if (cargo < 0 || /android|ios/.test(at('--target') ?? '')) return false;
    const subcommand = words.slice(cargo + 1).find(word => !word.startsWith('+'));
    if (!['build', 'test', 'check', 'clippy', 'run'].includes(subcommand ?? '')) return false;
    const manifest = at('--manifest-path'), crate = at('-p') ?? at('--package');
    if (manifest) return parakeetCrates.has(relative(project, resolve(project, dir, manifest, '..')));
    if (crate) return crate === 'lazysh' || crate === 'lazysh-parakeet-runtime';
    return dir === '.' || dir === 'apps/client' || parakeetCrates.has(dir);
  });
}

/** Every Linux x64 runner row of `file`'s jobs with its executed steps on a main push. */
async function linuxRows(file: string) {
  const rows: { name: string; steps: { step: any }[] }[] = [];
  for (const [id, job] of Object.entries<any>((await document(file)).jobs)) {
    if (!job.steps) continue;
    const matrix = job.strategy?.matrix;
    for (const row of matrix?.include ?? (Array.isArray(matrix?.os) ? matrix.os.map((os: string) => ({ os })) : [{}])) {
      const label = String(interpolate(job['runs-on'], { matrix: row }));
      if (!label.startsWith('ubuntu-') || label.endsWith('-arm')) continue;
      const context: Context = { github: { event_name: 'push', ref: 'refs/heads/main' }, inputs: {}, matrix: row, runner: { os: 'Linux', arch: 'X64' } };
      rows.push({ name: `${file.split('/').pop()}#${id}${row.target ? `[${row.target}]` : ''}`, steps: await executedSteps(job.steps, context) });
    }
  }
  return rows;
}

test('every Linux x64 job that compiles the Parakeet runtime reads the verified ORT archive before its first build', async () => {
  const builders: string[] = [];
  for (const file of ['.github/workflows/checks.yml', '.github/workflows/release-artifacts.yml']) {
    for (const { name, steps } of await linuxRows(file)) {
      const first = steps.findIndex(({ step }) => step.run && step['working-directory'] === undefined && compilesParakeet(step.run, '.'));
      if (first < 0) continue;
      builders.push(name);
      const provider = steps.findIndex(({ step }) => step.uses === ortAction);
      expect({ name, provided: provider >= 0 && provider < first }).toEqual({ name, provided: true });
    }
  }
  // The inventory is pinned so a detector regression cannot make this pass vacuously.
  expect(builders.sort()).toEqual(['checks.yml#native-linux', 'checks.yml#native-linux-runtimes', 'checks.yml#native-terminal-bridge', 'release-artifacts.yml#desktop[linux-x64]']);
});
