import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute, runFakeBuild } from './support/fakeBuild';
import { project } from './support/gitFixture';
import { document } from './support/workflowGraph';

const script = join(project, '.github/scripts/retry-gradle-resolution.sh');
// Each fake Gradle run prints one line and exits as the plan says; LAZYSH_RETRY_UNIT=0 skips the backoff waits.
const retried = (plan: string[], env: Record<string, string> = {}) =>
  runFakeBuild(plan, 'gradle', build => ['sh', script, build, 'assembleUniversalRelease'], { LAZYSH_RETRY_UNIT: '0', ...env });

test.each([
  "Could not GET 'https://repo.maven.apache.org/maven2/org/codehaus/groovy/groovy/3.0.22/groovy-3.0.22.pom'. Received status code 429 from server: Too Many Requests",
  '> Could not find org.codehaus.groovy:groovy:3.0.22.',
  '> Could not resolve org.jetbrains.kotlin:kotlin-gradle-plugin:2.3.21.',
  "Plugin Repositories (could not resolve plugin artifact 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10')",
  '> Could not parse POM https://plugins.gradle.org/m2/org/jetbrains/kotlin/kotlin-gradle-plugin/2.3.21/kotlin-gradle-plugin-2.3.21.pom',
  'Could not GET https://dl.google.com/dl/android/maven2/x.pom. Received status code 502 from server: Bad Gateway',
  'Could not HEAD https://repo.maven.apache.org/maven2/x.pom. Received status code 503 from server: Service Unavailable',
  '> Read timed out', '> Connection reset', 'Premature end of Content-Length delimited message body (expected: 1234; received: 56)',
])('a Gradle dependency download failure (%s) is retried with the log kept', async failure => {
  const result = await retried([`1:${failure}`, '0:BUILD SUCCESSFUL']);
  expect(result).toMatchObject({ exit: 0, calls: ['assembleUniversalRelease', 'assembleUniversalRelease'] });
  expect(result.stdout).toContain(failure);
  expect(result.stdout).toMatch(/::warning::Gradle dependency resolution failed on attempt 1 of 5 \(\S.*\); retrying in 0 seconds/);
});

test('the retry warning names the attempt, the cleaned-up reason and the 1, 3, 6, 10 minute backoff', async () => {
  const failure = '1:   > Could not find org.jetbrains.kotlin:kotlin-stdlib:2.3.21.';
  // A stand-in sleep keeps the default waits from being served.
  const result = await runFakeBuild(Array(5).fill(failure).concat('0:never reached'), 'gradle',
    (build, bin) => { writeFileSync(join(bin, 'sleep'), '#!/bin/sh\n', { mode: 0o700 }); return ['sh', script, build, 'assemble']; });
  expect(result).toMatchObject({ exit: 1, calls: Array(5).fill('assemble') });
  const reason = 'Could not find org.jetbrains.kotlin:kotlin-stdlib:2.3.21.';
  expect(result.stdout.split('\n').filter(line => line.startsWith('::'))).toEqual([
    ...[60, 180, 360, 600].map((wait, index) => `::warning::Gradle dependency resolution failed on attempt ${index + 1} of 5 (${reason}); retrying in ${wait} seconds`),
    `::error::Gradle dependency resolution still failing after 5 attempts (${reason})`,
  ]);
});

test('an always-failing download is attempted exactly five times and keeps the build exit status', async () => {
  const failure = '17:Could not parse POM https://plugins.gradle.org/m2/x.pom';
  expect(await retried([...Array(5).fill(failure), '0:never reached'])).toMatchObject({ exit: 17, calls: Array(5).fill('assembleUniversalRelease') });
  expect(await retried([failure, '0:never reached'], { LAZYSH_RETRY_ATTEMPTS: '1' })).toMatchObject({ exit: 17, calls: ['assembleUniversalRelease'] });
});

test.each([
  ['a Kotlin compile error', 'e: file:///app/src/Main.kt:12:5 Unresolved reference: foo'],
  ['a lint failure', "Execution failed for task ':app:lintVitalAnalyzeUniversalRelease'. > Lint found errors in the project"],
  ['a dependency verification failure', "Dependency verification failed for configuration ':classpath' (org.jetbrains.kotlin:kotlin-stdlib:2.3.21)"],
  ['a build script error', 'Could not find method implementation() for arguments [foo] on object of type Project'],
  ['status-code lookalikes in compiler output', '2026-11-19T22:37:24.5503829Z compiled 429 files in 502ms with 503 warnings'],
])('%s is returned at once without a retry', async (_, failure) => {
  const result = await retried([`2:${failure}`, '0:never reached']);
  expect(result).toMatchObject({ exit: 2, calls: ['assembleUniversalRelease'] });
  expect(result.stdout).not.toContain('::');
});

test('a clean build runs once without a warning', async () => {
  const result = await retried(['0:BUILD SUCCESSFUL']);
  expect(result).toMatchObject({ exit: 0, calls: ['assembleUniversalRelease'] });
  expect(result.stdout).not.toContain('::');
});

const flaky = 'Could not find org.codehaus.groovy:groovy:3.0.22.';
const stepNamed = async (file: string, name: string) => (await document(file)).jobs[file.includes('tag') ? 'source-build' : 'android'].steps.find((step: any) => step.name === name);

test('the release Android build retries one flavor on a dependency failure and still validates each APK', async () => {
  const step = await stepNamed('.github/workflows/release-artifacts.yml', 'Build each release flavor with the configured signer, validating each APK before the next build');
  const result = await runFakeBuild([`1:${flaky}`, ...Array(6).fill('0:')], 'bun', () => ['bash', '-e', '-c', step.run],
    { GITHUB_WORKSPACE: project, LAZYSH_RETRY_UNIT: '0', NDK_HOME: '/ndk', RUNNER_TEMP: '/owned', LAZYSH_NATIVE_TERMINAL: 'on' });
  const label = (call: string) => call.includes('tauri android build') ? `build ${call.includes('--features fdroid') ? 'foss' : 'google'}`
    : call.includes('apk-engine.ts') ? `engine ${call.split(' ').slice(-2).join(' ')}` : `validate ${call.split(' ')[1]}`;
  expect(result.exit).toBe(0);
  expect(result.calls.map(label)).toEqual(['build foss', 'build foss', 'validate android-foss-arm64', 'engine foss on', 'build google', 'validate android-google-arm64', 'engine google on']);
});

test('the source job seeds only the Gradle modules cache into its owned container when available', async () => {
  const step = await stepNamed('.github/workflows/release-tag.yml', 'Seed the container Gradle dependency cache');
  const temp = await mkdtemp(join(tmpdir(), 'lazysh-gradle-seed-'));
  try {
    const docker = `docker() {
      case "$*" in
        'exec --user vagrant owned mkdir -p /home/vagrant/.gradle/caches') ;;
        'exec --interactive --user vagrant owned tar -xf - -C /home/vagrant/.gradle/caches') tar -tf - ;;
        *) return 1 ;;
      esac
    }`;
    const run = () => execute(['bash', '-eo', 'pipefail', '-c', `${docker}\n${step.run}`], temp,
      { HOME: temp, BUILD_CONTAINER: 'owned' });
    expect(await run()).toMatchObject({ exit: 0, stdout: '' });
    const cache = join(temp, '.gradle/caches/modules-2');
    await mkdir(cache, { recursive: true });
    await Promise.all(['dependency.pom', 'modules-2.lock', 'gc.properties'].map(name => writeFile(join(cache, name), '')));
    expect(await run()).toMatchObject({ exit: 0, stdout: 'modules-2/\nmodules-2/dependency.pom\n' });
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('the release source build retries only the fdroid build on a dependency failure, not the scans before it', async () => {
  const step = await stepNamed('.github/workflows/release-tag.yml', 'Source scan exact candidate, then build with binary scans');
  const temp = await mkdtemp(join(tmpdir(), 'lazysh-source-build-'));
  try {
    // Three docker runs (readmeta, lint, scanner) pass, then the build fails once and succeeds on retry.
    const result = await runFakeBuild(['0:', '0:', '0:', `1:${flaky}`, '0:'], 'docker',
      (_, bin) => { writeFileSync(join(bin, 'bun'), '#!/bin/sh\n', { mode: 0o700 }); return ['bash', '-e', '-c', step.run]; },
      { GITHUB_WORKSPACE: project, LAZYSH_RETRY_UNIT: '0', RUNNER_TEMP: temp, BUILD_CONTAINER: 'owned', VERSION_CODE: '1080004' });
    expect(result.exit).toBe(0);
    expect(result.calls.map(call => call.match(/fdroid (\w+)/)![1])).toEqual(['readmeta', 'lint', 'scanner', 'build', 'build']);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('the F-Droid emulator APK task retries a Maven 429 with the same Tauri build arguments', async () => {
  const moon = Bun.YAML.parse(await Bun.file(join(project, 'apps/client/moon.yml')).text()) as {
    tasks: Record<string, { command: string }>;
  };
  const command = moon.tasks['build-android-fdroid-emulator'].command.split(' ')
    .map(arg => arg.startsWith('../') ? join(project, 'apps/client', arg) : arg);
  const failure = 'Could not GET kotlin-stdlib-jdk8-1.6.21.pom. Received status code 429 from server: Too Many Requests';
  const result = await runFakeBuild([`1:${failure}`, '0:BUILD SUCCESSFUL'], 'tauri', () => command, { LAZYSH_RETRY_UNIT: '0' });
  const args = 'android build --target x86_64 --debug --apk --ci --features fdroid';
  expect(result).toMatchObject({ exit: 0, calls: [args, args] });
  expect(result.stdout).toContain(failure);
});
