import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { project } from './support/gitFixture';
import { document } from './support/workflowGraph';

const script = join(project, '.github', 'scripts', 'apt-install.sh');
const temporary: string[] = [];
afterAll(() => Promise.all(temporary.map(path => rm(path, { recursive: true, force: true }))));

const config = 'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::ftp::Timeout "30";\nAcquire::Retries "5";\n';
const oneLine = 'deb http://azure.archive.ubuntu.com/ubuntu/ jammy main\ndeb http://security.ubuntu.com/ubuntu jammy-security main\ndeb http://ports.ubuntu.com/ubuntu-ports/ jammy main\n';
const deb822 = 'Types: deb\nURIs: http://azure.archive.ubuntu.com/ubuntu/\nSuites: noble noble-updates\nComponents: main universe\n';
const microsoft = 'deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n';
const mirrors = 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://archive.ubuntu.com/ubuntu/\tpriority:3\n';
const mirrored = (text: string) => archived(text).replaceAll('https://archive.ubuntu.com/ubuntu/', 'https://mirrors.mit.edu/ubuntu/')
  .replaceAll('http://security.ubuntu.com/ubuntu', 'https://mirrors.mit.edu/ubuntu/').replaceAll('http://ports.ubuntu.com/ubuntu-ports/', 'https://mirrors.mit.edu/ubuntu-ports/');
const archived = (text: string) => text.replaceAll('azure.archive.ubuntu.com', 'archive.ubuntu.com').replaceAll('http://archive.ubuntu.com', 'https://archive.ubuntu.com');

/**
 * A fake root whose apt-get records each call, refuses to run before the bounded network
 * configuration exists, and behaves per `APT_BEHAVIOUR`: `hang` stalls while any source still
 * names the Azure mirror, `regional` while any source names a regional EC2 mirror, `stall` always stalls, `canonical` fails while any source names ubuntu.com, `fail` fails every call, `fail-install` every
 * install and `fail-install-once` only the first install.
 */
async function aptRoot(mirrorList = mirrors, overrides: Record<string, string | undefined> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lazysh-apt-install-test-'));
  temporary.push(root);
  const bin = join(root, 'bin'), etc = join(root, 'etc', 'apt');
  await mkdir(bin);
  await mkdir(join(etc, 'sources.list.d'), { recursive: true });
  await writeFile(join(etc, 'sources.list'), oneLine);
  await writeFile(join(etc, 'sources.list.d', 'ubuntu.sources'), deb822);
  await writeFile(join(etc, 'sources.list.d', 'microsoft-prod.list'), microsoft);
  await writeFile(join(etc, 'apt-mirrors.txt'), mirrorList);
  // With BOUNDS set, a recording `timeout` that runs the command at once: the bound it was given is the observable.
  if (overrides.BOUNDS) await writeFile(join(bin, 'timeout'), '#!/bin/sh\necho "bound $2" >> "$BOUNDS"\nshift 2\nexec "$@"\n', { mode: 0o700 });
  await writeFile(join(bin, 'sudo'), '#!/bin/sh\nexec "$@"\n', { mode: 0o700 });
  await writeFile(join(bin, 'bun'), '#!/bin/sh\n[ "$*" = "x --bun --no-install playwright install-deps chromium" ] || exit 97\napt-get install -y chromium-deps\n', { mode: 0o700 });
  await writeFile(join(bin, 'bunx'), '#!/bin/sh\ncase "$*" in\n  "playwright install --with-deps chromium") apt-get install -y chromium-deps || exit "$?" ;;\n  "--no-install playwright install chromium") ;;\n  *) exit 97 ;;\nesac\necho browser-install >> "$CALLS"\n', { mode: 0o700 });

  await writeFile(join(bin, 'dpkg'), '#!/bin/sh\necho "dpkg $*" >> "$CALLS"\n[ "$APT_BEHAVIOUR" != stall-dpkg ] || sleep 60\n[ "$APT_BEHAVIOUR" != fail-dpkg ]\n', { mode: 0o700 });
  await writeFile(join(bin, 'apt-get'), `#!/bin/sh
[ -f "$LAZYSH_APT_ROOT/etc/apt/apt.conf.d/99lazysh-bounded-network" ] || { echo unbounded >> "$CALLS"; exit 97; }
echo "$*" >> "$CALLS"
if [ "$1" = indextargets ]; then
  case "$APT_INDEX_BEHAVIOUR:$2" in
    configured:--no-release-info | cached:--no-release-info)
      printf '%s\\n' https://private.invalid/index-one https://private.invalid/index-two
      ;;
    cached:--format)
      printf x > "$LAZYSH_APT_ROOT/cached-index"
      touch "$LAZYSH_APT_ROOT/empty-index"
      printf '%s\\n' "$LAZYSH_APT_ROOT/cached-index" "$LAZYSH_APT_ROOT/empty-index" \
        "$LAZYSH_APT_ROOT/missing-index" "$LAZYSH_APT_ROOT/etc"
      ;;
    unavailable:--no-release-info)
      printf '%s\\n' https://private.invalid/partial-output
      printf '%s\\n' 'private index error' >&2
      exit 73
      ;;
  esac
  exit 0
fi
case $APT_BEHAVIOUR:$1 in
  hang:*) if grep -qr azure "$LAZYSH_APT_ROOT/etc/apt"; then sleep 60; fi ;;
  regional:install) if grep -qr 'ec2\.archive' "$LAZYSH_APT_ROOT/etc/apt"; then sleep 60; fi ;;
  stall:*) sleep 60 ;;
  canonical:*) if grep -qr 'ubuntu\.com' "$LAZYSH_APT_ROOT/etc/apt"; then exit 100; fi ;;
  microsoft-403:update) [ ! -f "$LAZYSH_APT_ROOT/etc/apt/sources.list.d/microsoft-prod.list" ] || exit 100 ;;
  fail:* | fail-install:install) exit 100 ;;
  fail-install-once:install | fail-dpkg:install | stall-dpkg:install) [ "$(grep -c '^install' "$CALLS")" -gt 1 ] || exit 100 ;;
esac
`, { mode: 0o700 });
  const read = (path: string) => readFile(join(etc, path), 'utf8').catch(() => undefined);
  const run = async (argv: string[], behaviour = 'ok', cwd = project) => {
    const started = performance.now();
    const env: Record<string, string | undefined> = { ...process.env, PATH: `${bin}:${process.env.PATH}`, LAZYSH_APT_ROOT: root,
      LAZYSH_APT_UPDATE_SECONDS: '1', LAZYSH_APT_INSTALL_SECONDS: '1', APT_BEHAVIOUR: behaviour, CALLS: join(root, 'calls'), ...overrides };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    const child = Bun.spawn(argv, { cwd, stdout: 'pipe', stderr: 'pipe', env: env as Record<string, string> });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const calls = (await readFile(join(root, 'calls'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
    return { exit, stdout, stderr, calls, seconds: (performance.now() - started) / 1000, config: await read('apt.conf.d/99lazysh-bounded-network'),
      sources: [await read('sources.list'), await read('sources.list.d/ubuntu.sources'), await read('apt-mirrors.txt')],
      microsoftSource: await read('sources.list.d/microsoft-prod.list'),
      disabledMicrosoftSource: await read('sources.list.d/microsoft-prod.list.disabled') };
  };
  return run;
}

const install = async (args: string[], behaviour?: string, mirrorList?: string, overrides?: Record<string, string | undefined>) =>
  (await aptRoot(mirrorList, overrides))(['sh', script, ...args], behaviour);

const indexProbes = [
  'indextargets --no-release-info --format $(FILENAME) Created-By: Packages',
  'indextargets --format $(FILENAME) Created-By: Packages',
];

describe.skipIf(process.platform !== 'linux')('bounded apt installer', () => {
  test('writes network timeouts, then updates and installs the exact packages from the configured mirror', async () => {
    const result = await install(['libssl-dev', 'pkg-config']);
    expect(result).toMatchObject({ exit: 0, config, calls: ['update', 'install -y libssl-dev pkg-config'], sources: [oneLine, deb822, mirrors] });
  });

  test('an unavailable Microsoft prod feed cannot block Ubuntu dependency installs', async () => {
    expect(await install(['tmux'], 'microsoft-403')).toMatchObject({
      exit: 0, calls: ['update', 'install -y tmux'], sources: [oneLine, deb822, mirrors],
      microsoftSource: undefined, disabledMicrosoftSource: microsoft,
    });
  });

  test('a stalled update is killed and retried against archive.ubuntu.com in both source formats', async () => {
    const result = await install(['strace'], 'hang');
    expect(result).toMatchObject({ exit: 0, calls: ['update', 'update', 'install -y strace'],
      sources: [archived(oneLine), archived(deb822), archived(mirrors)] });
    expect(result.stdout).toContain('::warning::apt-get update failed or timed out');
    expect(result.seconds).toBeLessThan(20);
  });

  test('a stalled regional EC2 mirror (the runner mirror list can name one) is replaced, not retried', async () => {
    const regional = 'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\n';
    const result = await install(['strace'], 'regional', regional);
    expect(result).toMatchObject({ exit: 0, calls: ['update', 'install -y strace', 'update', 'dpkg --configure -a', 'install -y strace'] });
    expect(result.sources[2]).toBe('https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n');
  });

  test('an install that stalls is cut after four minutes by default, not fifteen', async () => {
    const bounds = join(await mkdtemp(join(tmpdir(), 'lazysh-apt-install-bound-')), 'bounds');
    temporary.push(join(bounds, '..'));
    const run = await aptRoot(mirrors, { LAZYSH_APT_UPDATE_SECONDS: undefined, LAZYSH_APT_INSTALL_SECONDS: undefined, BOUNDS: bounds });
    expect((await run(['sh', script, 'strace'])).exit).toBe(0);
    expect((await readFile(bounds, 'utf8')).split('\n').filter(Boolean)).toEqual(['bound 300', 'bound 240']);
  });

  test('when Canonical hosts stay unreachable, sources move to a non-Canonical HTTPS mirror, ports included', async () => {
    const result = await install(['strace'], 'canonical');
    expect(result).toMatchObject({ exit: 0, calls: ['update', 'update', 'update', 'install -y strace'], sources: [mirrored(oneLine), mirrored(deb822), mirrored(mirrors)] });
    expect(result.sources[0]).toContain('https://mirrors.mit.edu/ubuntu-ports/ jammy main');
    expect(result.stdout).toContain('retrying against mirrors.mit.edu');
  });

  test('a failed install switches mirrors, refreshes the lists and installs once more', async () => {
    const result = await install(['strace'], 'fail-install-once');
    expect(result).toMatchObject({ exit: 0, calls: ['update', 'install -y strace', 'update', 'dpkg --configure -a', 'install -y strace'] });
    expect(result.sources).toEqual([archived(oneLine), archived(deb822), archived(mirrors)]);
  });

  test('exhausted update retries fail the step before any install', async () => {
    expect(await install(['strace'], 'fail')).toMatchObject({ exit: 100, calls: ['update', 'update', 'update', ...indexProbes] });
  });

  test.each([
    ['absent', '0', '0'],
    ['configured', '2', '0'],
    ['cached', '2', '1'],
    ['unavailable', 'unknown', '0'],
  ])('exhausted install retries report %s indexes and preserve the original failure', async (behaviour, configured, cached) => {
    const result = await install(['strace'], 'fail-install', mirrors, { APT_INDEX_BEHAVIOUR: behaviour });
    expect(result.stdout).toContain(`APT package indexes: configured=${configured} cached=${cached}`);
    expect(result.stdout + result.stderr).not.toMatch(/private\.invalid|private index error|cached-index/);
    expect(result).toMatchObject({
      exit: 100,
      calls: ['update', 'install -y strace', 'update', 'dpkg --configure -a', 'install -y strace',
        'update', 'dpkg --configure -a', 'install -y strace', ...indexProbes],
    });
  });

  test('failed dpkg recovery stops before retrying install', async () => {
    expect(await install(['strace'], 'fail-dpkg')).toMatchObject({ exit: 1, calls: ['update', 'install -y strace', 'update', 'dpkg --configure -a'] });
  });

  test('stalled dpkg recovery is bounded and stops before retrying install', async () => {
    const result = await install(['strace'], 'stall-dpkg');
    expect(result).toMatchObject({ exit: 124, calls: ['update', 'install -y strace', 'update', 'dpkg --configure -a'] });
    expect(result.seconds).toBeLessThan(20);
  });

  test('a mirror that stalls every attempt fails the step within its bound instead of hanging', async () => {
    const result = await install(['strace'], 'stall');
    expect(result).toMatchObject({ exit: 124, calls: ['update', 'update', 'update', ...indexProbes] });
    expect(result.seconds).toBeLessThan(30);
  });

  test('--no-update installs from the current lists, and alone only writes the configuration', async () => {
    expect(await install(['--no-update', 'tmux', 'bison'])).toMatchObject({ exit: 0, config, calls: ['install -y tmux bison'] });
    expect(await install(['--no-update'])).toMatchObject({ exit: 0, config, calls: [], sources: [oneLine, deb822, mirrors], microsoftSource: microsoft });
    expect(await install([])).toMatchObject({ exit: 0, config, calls: ['update'] });
  });

  test('Playwright system packages retry before installing the browser', async () => {
    const steps = (await document('.github/workflows/checks.yml')).jobs.client.steps;
    const run = steps.find((step: { id?: string }) => step.id === 'playwright-chromium').run;
    const cwd = join(project, 'apps', 'client');
    const execute = async (behaviour: string) => (await aptRoot())(['bash', '-e', '-c', `sudo sh ../../.github/scripts/apt-install.sh --no-update\n${run}`], behaviour, cwd);
    expect(await execute('fail-install-once')).toMatchObject({
      exit: 0, calls: ['install -y chromium-deps', 'update', 'dpkg --configure -a', 'install -y chromium-deps', 'browser-install'],
    });
    expect(await execute('fail-install')).toMatchObject({
      exit: 100, calls: ['install -y chromium-deps', 'update', 'dpkg --configure -a', 'install -y chromium-deps',
        'update', 'dpkg --configure -a', 'install -y chromium-deps', ...indexProbes],
    });
  });

  // Runner steps that use apt; the F-Droid container step needs Docker and is covered above
  // through the same script it feeds the container.
  const runnerAptSteps = async () => {
    const files = ['.github/workflows/*.yml', '.github/actions/*/action.yml'].flatMap(glob => [...new Bun.Glob(glob).scanSync({ cwd: project, dot: true })]).sort();
    const runs = new Set<string>();
    for (const file of files) {
      const parsed = await document(file);
      const steps = [...Object.values<any>(parsed.jobs ?? {}).flatMap(job => job.steps ?? []), ...(parsed.runs?.steps ?? [])];
      for (const step of steps) if (/apt-get|apt-install\.sh/.test(step.run ?? '') && !step.run.includes('docker exec')) runs.add(step.run);
    }
    return [...runs];
  };

  test('every runner apt step writes the bounded configuration before apt runs and installs its packages', async () => {
    const runs = await runnerAptSteps();
    // The inventory is pinned so a detector regression cannot make this pass vacuously.
    expect(runs).toHaveLength(18);
    for (const run of runs.filter(command => !command.includes("--command"))) {
      const result = await (await aptRoot())(['bash', '-e', '-c', run]);
      const packages = run.split(/\s+/).slice(run.split(/\s+/).indexOf('.github/scripts/apt-install.sh') + 1).filter(word => word !== '--no-update');
      const expected = [...(run.includes('--no-update') ? [] : ['update']), ...(packages.length ? [`install -y ${packages.join(' ')}`] : [])];
      expect({ run, exit: result.exit, calls: result.calls }).toEqual({ run, exit: 0, calls: expected });
    }
  });
});
