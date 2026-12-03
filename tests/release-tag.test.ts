import { expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidate, initialCandidate, candidateRecipe, createStableTag, releaseEnabled, requireCleanSourceScan,
  requireCurrentRelease, reserveCandidate, type ReleasePolicy } from '../.changeset/release-tag';
import { androidMetadataPath, androidVersionCode, ownedWorkspaces, synchronizeWorkspaceVersions, verifyRelease } from '../.changeset/bun-lock';

const sha = 'a'.repeat(40);
const policy: ReleasePolicy = await Bun.file(new URL('../.changeset/release-policy.json', import.meta.url)).json();
const active = { ...policy, enabled: true, fossPushAccepted: true, officialSubmissionPrerequisitesAccepted: true };
const input = { sha, ref: 'refs/heads/main', event: 'push', version: '0.14.0', parentVersion: '0.13.0', pending: [] as string[] };
const next = candidate(input);
const template = await Bun.file(new URL('../fdroid/metadata/app.lazysh.client.yml', import.meta.url)).text();
const ref = (target = sha, type = 'commit') => ({ ref: `refs/tags/${next.tag}`, object: { sha: target, type } });
const response = (data: unknown, status = 200) => Response.json(data, { status });
function requests(replies: Response[]) {
  const calls: { path: string; body?: unknown }[] = [];
  return { calls, request: async (path: string, body?: unknown) => {
    calls.push({ path, body });
    const reply = replies.shift();
    if (!reply) throw new Error('Unexpected request');
    return reply;
  } };
}
const main = () => response({ object: { sha } });

test('GitHub publication is enabled independently of pending official F-Droid acceptance', async () => {
  expect(releaseEnabled(policy)).toBe(true);
  expect(policy.fossPushAccepted).toBe(false);
  expect(policy.officialSubmissionPrerequisitesAccepted).toBe(false);
  const disabled = { ...policy, enabled: false };
  expect(releaseEnabled(disabled)).toBe(false);
  const api = requests([]);
  await expect(createStableTag(next, disabled, 'success', api.request)).rejects.toThrow('disabled');
  expect(api.calls).toEqual([]);
});

test('real disabled CLI only reports blocked admission, tolerates the early reservation and rejects the tag command', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-tag-disabled-'));
  try {
    await mkdir(join(directory, '.changeset'));
    await Bun.write(join(directory, '.changeset/release-policy.json'), JSON.stringify({ ...policy, enabled: false }));
    const output = join(directory, 'output');
    const run = (mode: string) => Bun.spawnSync(['bun', new URL('../.changeset/release-tag.ts', import.meta.url).pathname, mode], {
      cwd: directory, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, GITHUB_OUTPUT: output, LAZYSH_RELEASE_DIRECTORY: join(directory, 'candidate') },
    });
    expect(run('prepare').exitCode).toBe(0);
    expect(await Bun.file(output).text()).toBe('enabled=false\n');
    expect(await Bun.file(join(directory, 'candidate/metadata/app.lazysh.client.yml')).exists()).toBe(false);
    expect(run('reserve').exitCode).toBe(0);
    expect(await Bun.file(output).text()).toBe('enabled=false\n');
    expect(run('tag').exitCode).not.toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('admits a version transition with an empty test Changeset', () => {
  expect(candidate({ ...input, pending: ['---\n---\n'] })).toEqual(next);
});

test.each(['---\n"@lazysh/client": patch\n---\n', '---\nmissing closing delimiter'])(
  'rejects a nonempty or malformed pending fragment: %j', fragment => {
    expect(() => candidate({ ...input, pending: [fragment] })).toThrow('pending Changesets');
  },
);

test.each([
  { ref: 'refs/heads/feature' }, { event: 'pull_request' }, { sha: 'main' },
  { version: '0.14.0-beta.1' }, { parentVersion: '0.14.0' }, { parentVersion: '0.15.0' },
  { pending: ['pending.md'] }, { version: '0.13.1000' },
])('rejects candidate that lacks the exact stable main transition: %j', invalid => {
  expect(() => candidate({ ...input, ...invalid })).toThrow();
});

test('initial publication alone admits unchanged version and retains pending Changesets', () => {
  const version = policy.initialPublication.version;
  const bootstrap = { ...input, event: 'workflow_dispatch', version, parentVersion: version, pending: ['retained.md'] };
  const ancestry = [sha, policy.initialPublication.ancestor];
  expect(initialCandidate(bootstrap, policy, sha, ancestry)).toEqual({ sha, version, versionCode: androidVersionCode(version), tag: `v${version}` });
  expect(() => candidate(bootstrap)).toThrow('transition');
  for (const change of [{ event: 'push' }, { ref: 'refs/heads/topic' }, { version: '0.24.0' }, { sha: 'main' }]) {
    expect(() => initialCandidate({ ...bootstrap, ...change }, policy, sha, ancestry)).toThrow();
  }
  for (const acknowledgement of ['', 'false', 'b'.repeat(40), `${sha}\n`]) {
    expect(() => initialCandidate(bootstrap, policy, acknowledgement, ancestry)).toThrow('exact source');
  }
  for (const ancestors of [[sha], [sha, 'b'.repeat(40)], [policy.initialPublication.ancestor, sha]]) {
    expect(() => initialCandidate(bootstrap, policy, sha, ancestors)).toThrow('first-parent');
  }
  for (const ancestor of ['', 'not-a-sha', sha]) {
    expect(() => initialCandidate(bootstrap, { ...policy, initialPublication: { version, ancestor } }, sha, ancestry)).toThrow('first-parent');
  }
});

test('candidate-only recipe substitution preserves every build input and scan rule', () => {
  const text = candidateRecipe(template, policy, next);
  const data = Bun.YAML.parse(text) as any;
  expect(data.Builds[0]).toMatchObject({ commit: sha, versionName: '0.14.0', versionCode: 14000 });
  expect(data).toMatchObject({ CurrentVersion: '0.14.0', CurrentVersionCode: 14000,
    AutoUpdateMode: 'None', UpdateCheckMode: 'None' });
  expect(() => candidateRecipe(text, policy, next)).toThrow('unreviewed');
});

test('unreviewed recipe changes cannot enter the candidate build', () => {
  for (const text of [template + '\n', template.replace('--locked', '--force'),
    template.replace('    build:', '    novcheck: true\n    build:')]) {
    expect(() => candidateRecipe(text, policy, next)).toThrow('unreviewed');
  }
});

test.each([{}, { 'app.lazysh.client': {} }, { 'app.lazysh.client': { '14000': {} } },
  { 'app.lazysh.client': { '14000': { errors: [['static library', 'input.a']] } } }])(
  'scanner exit success without a clean exact-version receipt is rejected: %j', data => {
    expect(() => requireCleanSourceScan(data, '14000')).toThrow('source scan');
  });
test('clean exact-version scan retains warnings without hiding errors', () => {
  requireCleanSourceScan({ 'app.lazysh.client': { '14000': { errors: [], warnings: [['font', 'retained.ttf']] } } }, '14000');
});

test.each(['failure', 'cancelled', 'skipped', ''])('failed or absent build never accesses refs: %s', async result => {
  const api = requests([]);
  await expect(createStableTag(next, active, result, api.request)).rejects.toThrow('successful source build');
  expect(api.calls).toEqual([]);
});

test('create-only tag uses the exact validated source SHA', async () => {
  const api = requests([main(), response({}, 404), response(ref(), 201)]);
  expect(await createStableTag(next, active, 'success', api.request)).toBe('created');
  expect(api.calls).toEqual([
    { path: 'git/ref/heads/main', body: undefined }, { path: `git/ref/tags/${next.tag}`, body: undefined },
    { path: 'git/refs', body: { ref: `refs/tags/${next.tag}`, sha } },
  ]);
});
test('a refused tag names GitHub\'s reason and request, bounded and without secrets or forged commands, and is not retried', async () => {
  const refused = response({ message: `Resource not accessible by integration\n::error::forged ghs_PRIVATE123 ${'x'.repeat(500)}`,
    token: 'PRIVATE_TOKEN' }, 403);
  refused.headers.set('X-GitHub-Request-Id', '5411:E21BD:26359A3');
  refused.headers.set('X-Private', 'PRIVATE_RESPONSE_HEADER');
  const api = requests([main(), response({}, 404), refused]);
  const failure = await createStableTag(next, active, 'success', api.request).then(() => 'unexpected success', error => error.message);
  expect(failure).toStartWith('Release gate: tag creation failed (HTTP 403: Resource not accessible by integration');
  expect(failure).toContain('request 5411:E21BD:26359A3');
  for (const hidden of ['PRIVATE_TOKEN', 'PRIVATE_RESPONSE_HEADER', 'ghs_PRIVATE123', '\n']) expect(failure).not.toContain(hidden);
  expect(failure.length).toBeLessThan(400);
  expect(api.calls).toHaveLength(3);
});
const reserved = `refs/heads/release-candidate/${sha}`;
test('the reservation is a create-only branch at the exact candidate and needs no build result', async () => {
  const api = requests([main(), response({}, 404), response({ ref: reserved, object: { sha, type: 'commit' } }, 201)]);
  expect(await reserveCandidate(next, active, api.request)).toBe('created');
  expect(api.calls).toEqual([
    { path: 'git/ref/heads/main', body: undefined }, { path: `git/ref/${reserved.slice(5)}`, body: undefined },
    { path: 'git/refs', body: { ref: reserved, sha } },
  ]);
});
test('the reservation is idempotent for its commit and refuses a moved branch, an advanced main or a disabled release', async () => {
  const same = requests([main(), response({ ref: reserved, object: { sha, type: 'commit' } })]);
  expect(await reserveCandidate(next, active, same.request)).toBe('existing');
  expect(same.calls.every(call => !call.body)).toBe(true);
  const moved = requests([main(), response({ ref: reserved, object: { sha: 'b'.repeat(40), type: 'commit' } })]);
  await expect(reserveCandidate(next, active, moved.request)).rejects.toThrow('reservation collision');
  const advanced = requests([response({ object: { sha: 'b'.repeat(40) } })]);
  await expect(reserveCandidate(next, active, advanced.request)).rejects.toThrow('main advanced');
  const disabled = requests([]);
  await expect(reserveCandidate(next, { ...policy, enabled: false }, disabled.request)).rejects.toThrow('disabled');
  expect(disabled.calls).toEqual([]);
});
test.each([false, true])('same-commit retry is idempotent, including concurrent create: %s', async race => {
  const api = requests([main(), ...(race ? [response({}, 404), response({}, 422)] : []), response(ref())]);
  expect(await createStableTag(next, active, 'success', api.request)).toBe('existing');
  expect(api.calls.filter(call => call.body).length).toBe(Number(race));
});
test.each([ref('b'.repeat(40)), ref(sha, 'tag')])('different or annotated target is a collision: %j', async collision => {
  const api = requests([main(), response(collision)]);
  await expect(createStableTag(next, active, 'success', api.request)).rejects.toThrow('collision');
  expect(api.calls.every(call => !call.body)).toBe(true);
});
test('advanced main, inaccessible refs and failed writes cannot be treated as success', async () => {
  for (const replies of [[response({ object: { sha: 'b'.repeat(40) } })],
    [main(), response({}, 403)], [main(), response({}, 404), response({}, 500)],
    [main(), response({}, 404), response({}, 422), response(ref('b'.repeat(40)))]]) {
    const api = requests(replies);
    await expect(createStableTag(next, active, 'success', api.request)).rejects.toThrow();
    expect(api.calls.filter(call => call.body).length).toBeLessThanOrEqual(1);
  }
});

test('current-main admission accepts same-version first-parent progress, rejects side ancestry and admits later versions', async () => {
  const parent = join(homedir(), 'dev/.worktrees');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'lazysh-release-admission-'));
  const source = fileURLToPath(new URL('../', import.meta.url));
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'absent-config'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  try {
    const paths = ['package.json', 'Cargo.toml', 'Cargo.lock', 'bun.lock', '.changeset/config.json',
      'apps/client/android-version.properties', 'fdroid/metadata/app.lazysh.client.yml', ...Object.keys(ownedWorkspaces).flatMap(path =>
        [`${path}/package.json`, `${path === 'apps/client' ? `${path}/src-tauri` : path}/Cargo.toml`]),
      ...new Bun.Glob('apps/client/src-tauri/tauri*.conf.json').scanSync({ cwd: source })];
    for (const path of paths) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await copyFile(join(source, path), join(root, path));
    }
    git('init', '-b', 'main');
    git('config', 'user.name', 'Owned Release Fixture');
    git('config', 'user.email', 'release-fixture@example.invalid');
    git('remote', 'add', 'origin', root);
    git('add', '.'); git('commit', '-m', 'test: create synchronized version candidate');
    const version = (await Bun.file(join(root, 'package.json')).json()).version;
    const bound = { sha: git('rev-parse', 'HEAD'), version, versionCode: androidVersionCode(version), tag: `v${version}` };
    await Bun.write(join(root, 'ordinary-change'), 'same version');
    git('add', '.'); git('commit', '-m', 'test: advance without changing version');
    const advanced = git('rev-parse', 'HEAD');
    // The push trigger names the version-derived file: unchanged versions never queue release work.
    const trigger = (Bun.YAML.parse(await Bun.file(join(source, '.github/workflows/release-tag.yml')).text()) as any).on.push;
    expect(trigger).toEqual({ branches: ['main'], paths: [androidMetadataPath] });
    const touched = () => git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').split('\n');
    expect(touched()).not.toContain(androidMetadataPath);
    await Bun.write(join(root, '.changeset/release-policy.json'), JSON.stringify(policy));
    const output = join(root, 'release-output');
    const prepare = Bun.spawnSync(['bun', join(source, '.changeset/release-tag.ts'), 'prepare'], {
      cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env,
        GITHUB_SHA: advanced, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_OUTPUT: output },
    });
    expect(prepare.exitCode, prepare.stderr.toString()).toBe(0);
    expect(await Bun.file(output).text()).toBe('enabled=false\n');
    // An unchanged version reserves nothing and needs no credentials: the job passes without calling GitHub.
    const reserve = Bun.spawnSync(['bun', join(source, '.changeset/release-tag.ts'), 'reserve'], {
      cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env,
        GITHUB_SHA: advanced, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_OUTPUT: output },
    });
    expect(reserve.exitCode, reserve.stderr.toString()).toBe(0);
    expect(await Bun.file(output).text()).toBe('enabled=false\n');
    await rm(output);
    await Bun.write(join(root, '.changeset/release-policy.json'), JSON.stringify({ ...policy,
      initialPublication: { version, ancestor: bound.sha } }));
    await Bun.write(join(root, '.changeset/retained.md'), '---\n"@lazysh/client": patch\n---\nRetain this pending change.\n');
    const dispatch = (selection: string, expectedSha = advanced, event = 'workflow_dispatch') => Bun.spawnSync(
      ['bun', join(source, '.changeset/release-tag.ts'), 'prepare'], { cwd: root, stdout: 'pipe', stderr: 'pipe',
        env: { ...process.env, GITHUB_SHA: advanced, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: event,
          GITHUB_OUTPUT: output, LAZYSH_RELEASE_DIRECTORY: join(root, 'initial-output'),
          LAZYSH_RELEASE_INITIAL: selection, LAZYSH_RELEASE_EXPECTED_SHA: expectedSha } });
    for (const [selection, acknowledgement, event] of [['false', advanced, 'workflow_dispatch'],
      ['yes', advanced, 'workflow_dispatch'], ['true', '', 'workflow_dispatch'], ['true', advanced, 'push']]) {
      const rejected = dispatch(selection, acknowledgement, event);
      expect(rejected.exitCode).not.toBe(0);
      expect(await Bun.file(output).exists()).toBe(false);
    }
    const ordinary = dispatch('false', '');
    expect(ordinary.exitCode, ordinary.stderr.toString()).toBe(0);
    expect(await Bun.file(output).text()).toBe('enabled=false\n');
    await rm(output);
    const initial = dispatch('true');
    expect(initial.exitCode, initial.stderr.toString()).toBe(0);
    expect(await Bun.file(output).text()).toBe(`enabled=true\nversionCode=${bound.versionCode}\n`);
    expect(await Bun.file(join(root, '.changeset/retained.md')).text()).toContain('Retain this pending change.');
    await rm(output);
    await rm(join(root, '.changeset/retained.md'));
    await rm(join(root, '.changeset/release-policy.json'));
    await requireCurrentRelease(root, bound, advanced);
    const api = requests([response({ object: { sha: advanced } }), response({}, 404),
      response({ ref: `refs/tags/${bound.tag}`, object: { sha: bound.sha, type: 'commit' } }, 201)]);
    expect(await createStableTag(bound, active, 'success', api.request,
      current => requireCurrentRelease(root, bound, current))).toBe('created');
    expect(api.calls.at(-1)?.body).toEqual({ ref: `refs/tags/${bound.tag}`, sha: bound.sha });
    git('switch', '-c', 'test/side');
    await Bun.write(join(root, 'side'), 'second-parent-only candidate');
    git('add', '.'); git('commit', '-m', 'test: create side candidate');
    const side = git('rev-parse', 'HEAD');
    git('switch', 'main');
    await Bun.write(join(root, 'main-change'), 'first parent stays on main');
    git('add', '.'); git('commit', '-m', 'test: retain main first parent');
    git('merge', '--no-ff', 'test/side', '-m', 'test: merge second-parent candidate');
    await expect(requireCurrentRelease(root, { ...bound, sha: side }, git('rev-parse', 'HEAD'))).rejects.toThrow('first-parent');
    // A synchronized newer version must not discard this verified release.
    const later = `${version.split('.').slice(0, 2).join('.')}.${Number(version.split('.')[2]) + 1}`;
    const names: string[] = [];
    for (const path of ['.', ...Object.keys(ownedWorkspaces)]) {
      const file = join(root, path, 'package.json');
      const pkg = await Bun.file(file).json();
      pkg.version = later;
      await Bun.write(file, JSON.stringify(pkg));
      if (path !== '.') names.push((Bun.TOML.parse(await Bun.file(join(root,
        path === 'apps/client' ? `${path}/src-tauri/Cargo.toml` : `${path}/Cargo.toml`)).text()) as any).package.name);
    }
    const cargo = join(root, 'Cargo.toml');
    await Bun.write(cargo, (await Bun.file(cargo).text()).replace(`version = "${version}"`, `version = "${later}"`));
    await Bun.write(join(root, 'Cargo.lock'), names.map(name => `[[package]]\nname = "${name}"\nversion = "${later}"\n`).join('\n'));
    await synchronizeWorkspaceVersions(root);
    await verifyRelease(root);
    git('add', '.'); git('commit', '-m', 'test: advance synchronized release version');
    expect(touched()).toContain(androidMetadataPath);
    await requireCurrentRelease(root, bound, git('rev-parse', 'HEAD'));
    git('checkout', '--orphan', 'test/replaced-history');
    git('commit', '-m', 'test: replace history');
    await expect(requireCurrentRelease(root, bound, git('rev-parse', 'HEAD'))).rejects.toThrow('first-parent');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('source build frees only unused host toolchains before pulling the pinned container', async () => {
  const workflow = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/release-tag.yml', import.meta.url)).text()) as any;
  const job = workflow.jobs['source-build'], steps = job.steps;
  const cleanup = steps.find((step: any) => step.name === 'Reclaim unused host toolchains for container build');
  expect(job['runs-on']).toBe('ubuntu-24.04');
  expect(cleanup?.run?.split('\n').map((line: string) => line.trim()).filter((line: string) => line && !line.startsWith('#'))).toEqual([
    'df -h /',
    'sudo rm -rf -- /usr/local/lib/android /usr/share/dotnet /usr/local/.ghcup',
    'df -h /',
  ]);
  const provision = steps.find((step: any) => step.name === 'Provision owned official buildserver container');
  expect(steps.indexOf(cleanup)).toBe(steps.indexOf(provision) - 1);
  expect(provision.run).toContain('registry.gitlab.com/fdroid/fdroidserver@sha256:1ea8bef1820bff06c2974e31b4fc4c79c364cd24231b86e71fa4b926797e0dac');
  expect(provision.run).toContain('--env ANDROID_HOME=/opt/android-sdk');
  expect(provision.run).toContain('sdkmanager "platforms;android-36" "platforms;android-37.0" "build-tools;36.0.0" "ndk;29.0.14206865" "cmdline-tools;latest"');
});

test('the admitted source build keeps its exact scans and gates every build step on admission', async () => {
  const workflow = Bun.YAML.parse(await Bun.file(new URL('../.github/workflows/release-tag.yml', import.meta.url)).text()) as any;
  const steps = workflow.jobs['source-build'].steps;
  const prepare = steps.findIndex((step: any) => step.id === 'prepare');
  expect(steps.slice(0, prepare).map((step: any) => step.uses)).toEqual(['actions/checkout@v4', 'oven-sh/setup-bun@v2']);
  expect(steps[prepare].run).toContain('bun .changeset/release-tag.ts prepare');
  // Every build, scan, receipt and cleanup step runs only after admission enabled this exact source.
  for (const step of steps.slice(prepare + 1)) expect(step.if).toMatch(/^(always\(\) && )?steps\.prepare\.outputs\.enabled == 'true'$/);
  const build = steps.filter((step: any) => step.run).map((step: any) => step.run).join('\n');
  expect(build).toContain('release-tag.ts scan');
  expect(build).toContain('build --test --stop --scan-binary');
  expect(build).toContain('tests/android-push-artifact.test.ts');
  const fdroidCommands = build.split('\n').filter((line: string) => line.includes('/bin/fdroid ')).join('\n');
  expect(fdroidCommands).not.toMatch(/--force|--skip-scan|novcheck/);
});
