import { afterAll, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { releaseTargets } from '../.changeset/release-artifacts';
import { desktopCompanions, type DesktopTarget } from '../.changeset/release-bundle';
import { gitFixtureRoots, project, spawnText } from './support/gitFixture';
import { document, evaluate, executedSteps, interpolate, releasePush, runnerJobs, type Context, type RunnerJob } from './support/workflowGraph';

const tag = '.github/workflows/release-tag.yml';
const release = await runnerJobs(tag, releasePush);
const named = (id: string) => release.find(entry => entry.id === id)!;
const roots = gitFixtureRoots('lazysh-release-workflow-test-');
afterAll(() => roots.cleanup());

// The success path: admission enabled the source; cache lookups are worst-case misses.
async function steps(entry: RunnerJob, row: Context, engine = 'on') {
  return executedSteps(entry.job.steps, { ...entry.context, matrix: row, env: { LAZYSH_NATIVE_TERMINAL: engine }, steps: { prepare: { outputs: { enabled: 'true' } } } });
}

// The desktop builds wait for the verified companions they bundle, so the critical path has three entries.
test('a release push queues three runner entries on its critical path and twelve runner slots', () => {
  const slots = release.map(entry => [`${entry.file.split('/').pop()}#${entry.id}`, entry.rows.length, entry.queueEntry]);
  expect(slots.sort()).toEqual([
    ['companion-artifacts.yml#binary', 5, 1],
    ['release-artifacts.yml#android', 1, 1],
    ['release-artifacts.yml#desktop', 2, 2],
    ['release-artifacts.yml#herdr', 1, 1],
    ['release-tag.yml#publish', 1, 3],
    ['release-tag.yml#reserve', 1, 1],
    ['release-tag.yml#source-build', 1, 1],
  ]);
  expect(Math.max(...release.map(entry => entry.queueEntry))).toBe(3);
  expect(release.reduce((total, entry) => total + entry.rows.length, 0)).toBe(12);
});

test('publication waits for the admitted source build and every verified platform installation', async () => {
  const workflow = await document(tag);
  const publish = workflow.jobs.publish;
  expect(publish.needs).toEqual(['source-build', 'artifacts', 'reserve']);
  const passed = { 'source-build': { result: 'success', outputs: { enabled: 'true' } }, artifacts: { result: 'success' },
    reserve: { result: 'success' } };
  expect(evaluate(publish.if, { needs: passed })).toBe(true);
  for (const result of ['failure', 'cancelled', 'skipped']) {
    expect(evaluate(publish.if, { needs: { ...passed, 'source-build': { ...passed['source-build'], result } } })).toBe(false);
    expect(evaluate(publish.if, { needs: { ...passed, artifacts: { result } } })).toBe(false);
    expect(evaluate(publish.if, { needs: { ...passed, reserve: { result } } })).toBe(false);
  }
  for (const enabled of ['false', '']) {
    expect(evaluate(publish.if, { needs: { ...passed, 'source-build': { result: 'success', outputs: { enabled } } } })).toBe(false);
  }
  // Every release target is uploaded exactly once by the jobs that a release push runs.
  const uploads: string[] = [];
  for (const entry of release) for (const row of entry.rows) for (const { step, context } of await steps(entry, row)) {
    if (step.uses === 'actions/upload-artifact@v4') uploads.push(String(interpolate(step.with.name, context)));
  }
  expect(uploads.filter(name => name !== 'verified-tag-build-receipts').sort())
    .toEqual(releaseTargets.map(target => `release-${target}`).sort());
});

test('each desktop build stages the verified companion its own platform uploaded before the Tauri build, and verifies against the same directory', async () => {
  const uploaded = new Set<string>();
  const companion = named('binary');
  for (const row of companion.rows) for (const { step, context } of await steps(companion, row)) {
    if (step.uses === 'actions/upload-artifact@v4') uploaded.add(String(interpolate(step.with.name, context)));
  }
  const desktop = named('desktop');
  expect((await document('.github/workflows/release-artifacts.yml')).jobs.desktop.needs).toBe('companion');
  expect(desktop.rows.map(row => row.target)).toEqual(['linux-x64', 'windows-x64']);
  for (const row of desktop.rows) {
    const executed = await steps(desktop, row);
    const at = (matches: (step: any) => boolean) => executed.findIndex(({ step }) => matches(step));
    const download = at(step => step.uses === 'actions/download-artifact@v4');
    const stage = at(step => step.run?.includes('release-bundle.ts stage'));
    const build = at(step => step.run?.includes('tauri build'));
    const validate = at(step => step.run?.includes('release-platform.ts'));
    expect([download, stage, build, validate].every(index => index >= 0) && download < stage && stage < build && build < validate).toBe(true);
    const wanted = `release-${desktopCompanions[row.target as DesktopTarget].companion}`;
    expect(interpolate(executed[download].step.with.name, executed[download].context)).toBe(wanted);
    expect(uploaded.has(wanted)).toBe(true);
    const directory = interpolate(executed[download].step.with.path, executed[download].context);
    const staged = interpolate(executed[stage].step.run, executed[stage].context);
    expect(staged).toContain(`stage ${row.target} "${directory}"`);
    expect(interpolate(executed[validate].step.env.LAZYSH_COMPANION_DIR, executed[validate].context)).toBe(directory);
    expect(executed[build].step.run).toContain('--config src-tauri/tauri.bundled-agent.conf.json');
    expect(executed[build].step.run).toContain('--features native-terminal');
    const provision = at(step => step.run?.includes('windows-terminal-zig.sh'));
    const zig = at(step => step.uses === './.github/actions/ghostty-zig');
    if (row.target === 'windows-x64') {
      expect(provision).toBeGreaterThanOrEqual(0);
      expect(provision).toBeLessThan(build);
      expect(zig).toBe(-1);
    } else {
      expect(provision).toBe(-1);
      expect(zig).toBeGreaterThanOrEqual(0);
      expect(zig).toBeLessThan(build);
      expect(executed[zig].step.with).toEqual({ 'link-source': 'true', 'restore-only': 'true' });
    }
  }
});

test('the Herdr job compiles the release profile on the glibc-floor runner before it stages and uploads both receipts', async () => {
  const herdr = named('herdr');
  expect(herdr.job['runs-on']).toBe('ubuntu-22.04');
  const executed = (await steps(herdr, {})).map(({ step }) => step);
  const at = (matches: (step: any) => boolean) => executed.findIndex(matches);
  const zig = at(step => step.uses === './.github/actions/ghostty-zig');
  const build = at(step => step.run?.includes('cargo +1.96.1 build --locked --release --features lazysh-managed --bin herdr'));
  const stage = at(step => step.run?.includes('release-herdr.ts stage'));
  const upload = executed.flatMap((step, index) => step.uses === 'actions/upload-artifact@v4' ? [index] : []);
  expect([zig, build, stage].every(index => index >= 0) && zig < build && build < stage && upload.every(index => index > stage)).toBe(true);
  expect(executed[zig].with).toEqual({ 'link-source': 'true', 'restore-only': 'true' });
  expect(upload.map(index => executed[index].with.name)).toEqual(['release-linux-herdr-x64', 'release-linux-herdr-notices-x64']);
});

test('desktop rollback builds without the terminal feature or its toolchain', async () => {
  const desktop = named('desktop');
  for (const row of desktop.rows) {
    const off = (await steps(desktop, row, 'off')).map(({step}) => step);
    expect(off.some(step => step.uses === './.github/actions/ghostty-zig')).toBe(false);
    expect(off.some(step => step.run?.includes('windows-terminal-zig.sh'))).toBe(false);
    const build = off.find(step => step.run?.includes('tauri build'));
    const command = interpolate(build.run, {matrix: row});
    for (const mode of ['on', 'off']) {
      const result = await spawnText(project, ['bash', '-e', '-c', ['bun() { printf "%s\\n" "$@"; }', command].join('\n')], {
        ...process.env, LAZYSH_NATIVE_TERMINAL: mode,
      });
      expect(result.code).toBe(0);
      const args = result.stdout.trim().split('\n');
      expect(args.includes('--features')).toBe(mode === 'on');
      expect(args.includes('native-terminal')).toBe(mode === 'on');
      expect(args.at(-1)).toBe('--locked');
    }
  }
});

test('only the reservation and publication jobs can write, and only their ref and publish steps receive the token', async () => {
  for (const file of [tag, '.github/workflows/release-artifacts.yml', '.github/workflows/companion-artifacts.yml']) {
    expect((await document(file)).permissions).toEqual({ contents: 'read' });
  }
  for (const entry of release) {
    expect(entry.job.permissions).toEqual(['publish', 'reserve'].includes(entry.id) ? { contents: 'write' } : undefined);
  }
  for (const entry of release) for (const row of entry.rows) for (const { step } of await steps(entry, row)) {
    const token = Object.values(step.env ?? {}).some(value => String(value).includes('github.token'));
    // The post-publication Herdr check also takes it: its read-only API requests are rate limited when anonymous (#3018).
    expect(token).toBe(['publish', 'reserve'].includes(entry.id) && /release-(tag\.ts (tag|reserve)|publish\.ts|herdr\.ts verify-published)/.test(step.run ?? ''));
  }
  const publish = (await steps(named('publish'), {})).map(({ step }) => step);
  const aggregate = publish.findIndex(step => step.run?.includes('release-artifacts.ts verify'));
  const tagged = publish.findIndex(step => step.env?.GH_TOKEN);
  expect(aggregate).toBeGreaterThan(-1);
  expect(aggregate).toBeLessThan(tagged);
  expect(publish.slice(tagged).map(step => step.run)).toEqual(['bun .changeset/release-tag.ts tag',
    'bun .changeset/release-publish.ts "$RUNNER_TEMP/verified-release"',
    'bun .changeset/release-herdr.ts verify-published "v$(bun -p "require(\'./package.json\').version")" "$GITHUB_SHA"']);
  // The reservation job runs no build or third-party step: checkout, Bun and the one token step.
  expect((await steps(named('reserve'), {})).map(({ step }) => step.run ?? step.uses))
    .toEqual(['actions/checkout@v4', 'oven-sh/setup-bun@v2', 'bun .changeset/release-tag.ts reserve']);
});

test('release jobs bind the exact event source and restore dependency downloads without saving or restoring builds', async () => {
  const restored = new Set<string>();
  for (const entry of release) for (const row of entry.rows) for (const { step } of await steps(entry, row)) {
    const uses = String(step.uses ?? '');
    if (uses.startsWith('actions/checkout@')) {
      expect(step.with).toMatchObject({ ref: '${{ github.sha }}', 'persist-credentials': false, 'fetch-depth': 0 });
    }
    expect(uses).not.toMatch(/^(actions\/cache(\/save)?@|Swatinem\/rust-cache@)/);
    if (uses.startsWith('actions/cache/restore@')) {
      for (const path of String(step.with.path).split('\n').filter(Boolean)) {
        expect(path).not.toMatch(/target|\/build\b|registry\/src/);
        restored.add(path.trim());
      }
    }
  }
  expect([...restored].sort()).toEqual(['${{ runner.temp }}/lazysh-herdr-native/zig-global/p', '${{ runner.temp }}/lazysh-parakeet-onnxruntime-cache', '~/.bun/install/cache',
    '~/.cargo/git/db/', '~/.cargo/registry/cache/', '~/.cargo/registry/index/', '~/.gradle/caches/modules-2', '~/.gradle/wrapper/dists']);
});

test('only main companion candidates seed crate downloads; pull requests never save', async () => {
  const companion = await document('.github/workflows/companion-artifacts.yml');
  const binary = companion.jobs.binary;
  const run = async (github: Context) => (await executedSteps(binary.steps, { github, inputs: { stage: false } }))
    .map(({ step, context }) => ({ uses: String(step.uses ?? ''), save: interpolate(step.with?.['save-if'], context) }));
  const main = await run({ event_name: 'push', ref: 'refs/heads/main' });
  expect(main.filter(step => step.uses.startsWith('actions/cache/save@'))).toHaveLength(1);
  const pull = await run({ event_name: 'pull_request', ref: 'refs/pull/1/merge' });
  expect(pull.filter(step => /^actions\/cache(\/save)?@/.test(step.uses))).toEqual([]);
  expect(pull.find(step => step.uses.startsWith('Swatinem/rust-cache@'))?.save).toBe(false);
});

test('the combined Android job builds each flavor from fresh Gradle outputs and validates it before the next', async () => {
  const android = named('android');
  const step = android.job.steps.find((item: any) => item.run?.includes('tauri android build'));
  const { root, env } = await roots.create();
  const bin = join(root, 'bin'), log = join(root, 'calls.log'), workspace = join(root, 'workspace');
  await mkdir(bin);
  await mkdir(workspace);
  // A stand-in Bun records each build and validation, failing if a stale APK is visible to a build.
  await writeFile(join(bin, 'bun'), `#!/bin/sh
apk=apps/client/src-tauri/gen/android/app/build/outputs/apk/universal/release/app.apk
case "$*" in
  *"tauri android build"*)
    [ ! -e "$apk" ] || { echo stale >> "$LOG"; exit 9; }
    case "$LAZYSH_NATIVE_TERMINAL:$*" in
      on:*"--features fdroid,native-terminal "*|off:*"--features fdroid "*) flavor=foss ;;
      on:*"--features parakeet-android,native-terminal "*|off:*"--features parakeet-android "*) flavor=google ;;
      *) exit 4 ;;
    esac
    [ "$flavor" = "$FAIL" ] && exit 7
    mkdir -p "$(dirname "$apk")" && echo "$flavor" > "$apk"
    echo "build $flavor" >> "$LOG" ;;
  .changeset/release-platform.ts*) echo "validate $2 $3 $(cat "$apk")" >> "$LOG" ;;
  .github/scripts/apk-engine.ts*)
    echo "engine $3 switch=$4 apk=$(cat "$2")" >> "$LOG"
    [ "$3" != "$FAIL_ENGINE" ] || exit 8 ;;
  *) exit 3 ;;
esac
`, { mode: 0o755 });
  const execute = (fail: string, killSwitch = 'on', failEngine = '') => spawnText(workspace, ['bash', '-e', '-c', step.run], {
    ...env, PATH: `${bin}:${process.env.PATH}`, LOG: log, FAIL: fail, FAIL_ENGINE: failEngine, LAZYSH_NATIVE_TERMINAL: killSwitch, NDK_HOME: '/ndk', RUNNER_TEMP: '/owned', GITHUB_WORKSPACE: project });
  // Each flavor's own APK is held to the engine its flavor and the resolved kill switch call for before the next build, and never reads a stale one.
  for (const killSwitch of ['on', 'off']) {
    await writeFile(log, '');
    expect((await execute('', killSwitch)).code).toBe(0);
    expect((await Bun.file(log).text()).trim().split('\n')).toEqual([
      'build foss', 'validate android-foss-arm64 /owned/installation-files/android-foss-arm64 foss', `engine foss switch=${killSwitch} apk=foss`,
      'build google', 'validate android-google-arm64 /owned/installation-files/android-google-arm64 google', `engine google switch=${killSwitch} apk=google`,
    ]);
  }
  await writeFile(log, '');
  expect((await execute('foss')).code).not.toBe(0);
  expect(await Bun.file(log).text()).toBe('');
  // An APK that does not carry what it should stops the release before the other flavor builds, let alone uploads.
  expect((await execute('', 'on', 'foss')).code).toBe(8);
  expect((await Bun.file(log).text()).trim().split('\n')).toEqual([
    'build foss', 'validate android-foss-arm64 /owned/installation-files/android-foss-arm64 foss', 'engine foss switch=on apk=foss']);
  // Each flavor's validated bytes are uploaded under its own target receipt name.
  for (const mode of ['on', 'off']) {
    const executed = await steps(android, {}, mode);
    expect(executed.some(({step}) => step.uses === './.github/actions/ghostty-zig')).toBe(mode === 'on');
  }
  const uploads = android.job.steps.filter((item: any) => item.uses === 'actions/upload-artifact@v4')
    .map((item: any) => [item.with.name, item.with.path]);
  expect(uploads).toEqual(['foss', 'google'].map(flavor => [`release-android-${flavor}-arm64`,
    `\${{ runner.temp }}/installation-files/android-${flavor}-arm64`]));
});

// Windows and macOS release runners check out onto case-insensitive file systems. There two
// tracked paths that differ only in case are one file, and an extensionless module import such
// as './CommandPalette' also opens 'commandPalette.ts' (#1011 broke the Windows build this way).
const moduleExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/;
function caseCollisions(paths: string[]) {
  const groups = new Map<string, Set<string>>();
  const add = (key: string, path: string) => groups.set(key, (groups.get(key) ?? new Set()).add(path));
  for (const path of paths) {
    const parts = path.split('/');
    for (let length = 1; length <= parts.length; length++) add(`path:${parts.slice(0, length).join('/').toLowerCase()}`, parts.slice(0, length).join('/'));
    if (moduleExtension.test(path)) add(`module:${path.replace(moduleExtension, '').toLowerCase()}`, path.replace(moduleExtension, ''));
  }
  return [...groups.values()].filter(group => group.size > 1).map(group => [...group].sort());
}

test('tracked paths and module specifiers stay distinct on case-insensitive release runners', async () => {
  expect(caseCollisions(['src/CommandPalette.tsx', 'src/commandPalette.ts', 'src/CommandPalette.css']))
    .toEqual([['src/CommandPalette', 'src/commandPalette']]);
  expect(caseCollisions(['Docs/a.md', 'docs/b.md'])).toEqual([['Docs', 'docs']]);
  expect(caseCollisions(['src/Palette.tsx', 'src/Palette.css', 'src/palette-model.ts'])).toEqual([]);
  const listed = await spawnText(join(import.meta.dir, '..'), ['git', 'ls-files', '-z']);
  expect(listed.code).toBe(0);
  expect(caseCollisions(listed.stdout.split('\0').filter(Boolean))).toEqual([]);
});

test('the version editor is compiled once on main and restored everywhere else', async () => {
  const outcomes = async (ref: string, cacheHit: string) => {
    const context = { github: { event_name: ref === 'refs/heads/main' ? 'push' : 'pull_request', ref }, inputs: {}, steps: { editor: { outputs: { 'cache-hit': cacheHit } } },
      runner: { os: 'Linux', arch: 'X64', temp: '/tmp' } };
    const run = await executedSteps([{ uses: './.github/actions/setup-release' }], context);
    return run.flatMap(({ step }) => step.uses?.startsWith('actions/cache/') ? [step.uses.split('/')[2].split('@')[0]] : /cargo install cargo-edit/.test(step.run ?? '') ? ['compile'] : []);
  };
  expect(await outcomes('refs/heads/main', '')).toEqual(['restore', 'compile', 'save']);
  expect(await outcomes('refs/heads/main', 'true')).toEqual(['restore']);
  expect(await outcomes('refs/pull/9/merge', '')).toEqual(['restore', 'compile']);
  expect(await outcomes('refs/pull/9/merge', 'true')).toEqual(['restore']);
});

// GitHub rejects a whole workflow file when a job-level env value reads a context that does not exist there; the run then
// fails with no jobs and nothing publishes (#2941). Job env may read these contexts only, never `runner` or `steps`.
test('job-level env in the release workflows reads only the contexts GitHub provides at that position', async () => {
  const available = new Set(['github', 'needs', 'strategy', 'matrix', 'vars', 'secrets', 'inputs']);
  const misplaced: string[] = [];
  for (const file of ['release-tag.yml', 'release-artifacts.yml', 'companion-artifacts.yml']) {
    const workflow = await document(`.github/workflows/${file}`);
    for (const [id, job] of Object.entries<any>(workflow.jobs ?? {})) {
      for (const [name, value] of Object.entries(job.env ?? {})) {
        for (const [, expression] of String(value).matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
          for (const [, context] of expression.matchAll(/(?<![\w.'"-])([a-z]+)\./g)) {
            if (!available.has(context)) misplaced.push(`${file}#${id} env.${name} reads the ${context} context`);
          }
        }
      }
    }
  }
  expect(misplaced).toEqual([]);
});
