import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute } from './support/fakeBuild';
import { project } from './support/gitFixture';
import { document } from './support/workflowGraph';
import { gradleRunnable, repository, resolveProbe } from './support/gradleProbe';

const initScript = await readFile(join(import.meta.dir, '../.github/gradle/maven-mirror.init.gradle'), 'utf8');

/** Resolves through a stand-in for Maven Central that `central` controls and a stand-in mirror that `mirror` controls. */
async function resolveThrough(central: (count: number) => Response | undefined, mirror: (count: number) => Response | undefined, installed = true) {
  const [centralRepo, mirrorRepo] = [repository(central), repository(mirror)];
  try {
    const result = await resolveProbe({
      repositories: `maven{url='${centralRepo.url}';allowInsecureProtocol=true}`,
      home: installed ? { 'init.d/maven-mirror.init.gradle': initScript } : {},
      env: { LAZYSH_MAVEN_MIRROR_URL: mirrorRepo.url },
    });
    return { ...result, central: centralRepo.state.requests, mirror: mirrorRepo.state.requests };
  } finally { centralRepo.stop(); mirrorRepo.stop(); }
}

const throttled = () => new Response('Too Many Requests', { status: 429 });
const missing = () => new Response('', { status: 404 });

test.skipIf(!gradleRunnable)('release builds resolve from the mirror while Maven Central answers 429, and fail without it', async () => {
  const control = await resolveThrough(throttled, () => undefined, false);
  expect(control.code).not.toBe(0);
  expect(control.out).toContain('429');
  expect(control.mirror).toBe(0);

  const mirrored = await resolveThrough(throttled, () => undefined);
  expect(mirrored.out).toContain('RESOLVED 1');
  expect(mirrored.code).toBe(0);
  expect(mirrored.central).toBe(0);
}, 180_000);

test.skipIf(!gradleRunnable)('what the mirror does not have is still resolved from Maven Central', async () => {
  const result = await resolveThrough(() => undefined, missing);
  expect(result.out).toContain('RESOLVED 1');
  expect(result.code).toBe(0);
  expect(result.mirror).toBeGreaterThan(0);
  expect(result.central).toBeGreaterThan(0);
}, 180_000);

test('the F-Droid source job hands the init script to the container Gradle home as its own user', async () => {
  const step = (await document('.github/workflows/release-tag.yml')).jobs['source-build'].steps.find((candidate: any) => candidate.name === 'Install the Maven Central mirror in the container Gradle home');
  // The stand-in docker reports its arguments on stderr and echoes the piped init script on stdout.
  const docker = 'docker() { echo "$*" >&2; cat; }';
  const result = await execute(['bash', '-e', '-c', `${docker}\n${step.run}`], project, { BUILD_CONTAINER: 'owned' });
  expect(result.exit).toBe(0);
  expect(result.stdout).toBe(initScript);
  expect(result.stderr).toContain('exec --interactive --user vagrant owned sh -c mkdir -p /home/vagrant/.gradle/init.d && cat > /home/vagrant/.gradle/init.d/maven-mirror.init.gradle');
});

test('the Android toolchains action installs the init script into the runner Gradle home only when asked', async () => {
  const action = Bun.YAML.parse(await Bun.file(join(project, '.github/actions/android-toolchains/action.yml')).text()) as any;
  const step = action.runs.steps.find((candidate: any) => candidate.if === "inputs.maven-mirror == 'true'");
  expect(action.inputs['maven-mirror'].default).toBe('false');
  const home = await mkdtemp(join(tmpdir(), 'lazysh-mirror-home-'));
  try {
    expect(await execute(['bash', '-e', '-c', step.run], home, { HOME: home, GITHUB_WORKSPACE: project })).toMatchObject({ exit: 0 });
    expect(await readFile(join(home, '.gradle/init.d/maven-mirror.init.gradle'), 'utf8')).toBe(initScript);
  } finally { await rm(home, { recursive: true, force: true }); }
});
