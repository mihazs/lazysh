import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm, rmdir, symlink, truncate, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregatePackages, artifactName, artifactTargets, companionMaximumBytes, packageBudgetsMiB, releaseTargets, digestFile, stagePackages,
  validateReceipt, releaseNotes, publishedTagVersions, type ArtifactTarget } from '../.changeset/release-artifacts';
import { signingProfiles, iosBundleIds } from '../.changeset/release-apple';
import { javaProperty } from '../.changeset/release-android';
import { publishInstallationSet } from '../.changeset/release-publish';
import { exactlyOne, native, windowsInstallation, windowsInstallerFailure, verifyWindowsTerminalEngine, verifyLinuxTerminalEngine, windowsNsisBinaryDigest } from '../.changeset/release-platform';
import type { ReleasePolicy } from '../.changeset/release-tag';
import { spawnText } from './support/gitFixture';

const identity = { sha: 'a'.repeat(40), version: '0.22.0' };
async function fixture(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'lazysh-release-artifacts-'));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
}
async function platform(root: string, target: ArtifactTarget) {
  const sources: string[] = [];
  for (const extension of artifactTargets[target]) {
    const path = join(root, `${target}.${extension}`);
    await Bun.write(path, `owned unit fixture ${target} ${extension}`);
    sources.push(path);
  }
  return stagePackages(identity, target, target.startsWith('macos-') ? 'ad-hoc'
    : target.startsWith('linux-') || target.startsWith('windows-') ? 'unsigned' : 'signed',
  sources, join(root, 'incoming', `release-${target}`));
}
test('aggregation requires every platform and preserves exact bytes with checksums', () => fixture(async root => {
  for (const target of releaseTargets) await platform(root, target);
  const output = join(root, 'complete');
  await aggregatePackages(identity, join(root, 'incoming'), output);
  const manifest = await Bun.file(join(output, 'release.json')).json();
  expect(manifest.sha).toBe(identity.sha);
  expect(manifest.platforms).toHaveLength(releaseTargets.length);
  for (const receipt of manifest.platforms) for (const file of receipt.files) {
    expect(await Bun.file(join(output, file.name)).text()).toBe(
      await Bun.file(join(root, 'incoming', `release-${receipt.target}`, file.name)).text());
  }
  const lines = (await Bun.file(join(output, 'SHA256SUMS')).text()).trim().split('\n');
  expect(lines).toHaveLength(releaseTargets.reduce((count, target) => count + artifactTargets[target].length, 1));
  for (const line of lines) {
    const [hash, name] = line.split('  ');
    expect((await digestFile(join(output, name))).sha256).toBe(hash);
  }
}));
test('download tampering and missing platforms cannot become a release', () => fixture(async root => {
  for (const target of releaseTargets) await platform(root, target);
  const source = join(root, 'incoming');
  const file = join(source, 'release-android-foss-arm64', artifactName(identity, 'android-foss-arm64', 'apk'));
  await Bun.write(file, 'tampered');
  await expect(aggregatePackages(identity, source, join(root, 'bad'))).rejects.toThrow('digest mismatch');
  await rm(join(source, 'release-android-foss-arm64'), { recursive: true });
  await expect(aggregatePackages(identity, source, join(root, 'missing'))).rejects.toThrow('missing or unexpected');
}));
test('source substitutions, unsigned mobile, duplicate packages and path traversal fail closed', () => fixture(async root => {
  const receipt = await platform(root, 'android-google-arm64');
  for (const changed of [
    { ...receipt, sha: 'b'.repeat(40) }, { ...receipt, version: '0.23.0' },
    { ...receipt, signing: 'unsigned' }, { ...receipt, files: [...receipt.files, ...receipt.files] },
    { ...receipt, files: [{ ...receipt.files[0], name: '../private.apk' }] },
    { ...receipt, files: [{ ...receipt.files[0], bytes: 0 }] },
    { ...receipt, files: [{ ...receipt.files[0], sha256: 'x'.repeat(64) }] },
  ]) expect(() => validateReceipt(changed, identity)).toThrow('Release artifacts:');
  expect(() => artifactName({ ...identity, version: '0.22.0\n' }, 'ios-arm64', 'ipa')).toThrow();
}));
test('extra files and substituted receipt targets are rejected', () => fixture(async root => {
  for (const target of releaseTargets) await platform(root, target);
  const directory = join(root, 'incoming', 'release-linux-x64');
  await Bun.write(join(directory, 'private-key'), 'not a release asset');
  await expect(aggregatePackages(identity, join(root, 'incoming'), join(root, 'extra'))).rejects.toThrow('unexpected package');
  await rm(join(directory, 'private-key'));
  await Bun.write(join(directory, 'receipt.json'), JSON.stringify(await platform(root, 'windows-x64')));
  await expect(aggregatePackages(identity, join(root, 'incoming'), join(root, 'substituted'))).rejects.toThrow('substitution');
}));
test('deferred Apple artifacts cannot enter the automatic release set', () => fixture(async root => {
  for (const target of releaseTargets) await platform(root, target);
  await platform(root, 'ios-arm64');
  await expect(aggregatePackages(identity, join(root, 'incoming'), join(root, 'output'))).rejects.toThrow('unexpected platform');
}));
test('linked, empty and missing native outputs cannot be staged', () => fixture(async root => {
  const source = join(root, 'source');
  const linked = join(root, 'linked');
  await Bun.write(source, 'owned fixture');
  await symlink(source, linked);
  for (const path of [linked, join(root, 'missing')]) await expect(digestFile(path)).rejects.toThrow();
  await Bun.write(source, '');
  await expect(digestFile(source)).rejects.toThrow('missing, linked or oversized');
  await mkdir(join(root, 'directory'));
  await expect(digestFile(join(root, 'directory'))).rejects.toThrow('missing, linked or oversized');
}));

// Bytes of every asset published with v1.62.0 (docs/release-artifacts.md, "Measured release size").
const measuredV162 = [['linux-x64', 'deb', 22_969_294], ['linux-x64', 'AppImage', 99_629_560], ['windows-x64', 'exe', 7_968_622],
  ['android-google-arm64', 'apk', 32_819_374], ['android-foss-arm64', 'apk', 32_333_758],
  ['linux-agent-x64', 'bin', 12_067_504], ['linux-agent-arm64', 'bin', 9_917_088], ['macos-agent-x64', 'bin', 11_035_248],
  ['macos-agent-arm64', 'bin', 9_222_720], ['windows-agent-x64', 'exe', 10_532_352]] as const;
function receiptWith(target: ArtifactTarget, extension: string, bytes: number) {
  const files = artifactTargets[target].map(each => ({ name: artifactName(identity, target, each),
    bytes: each === extension ? bytes : 1, sha256: 'b'.repeat(64) }));
  const signing = target.startsWith('macos-') ? 'ad-hoc' : target.startsWith('android-') ? 'signed' : 'unsigned';
  return { ...identity, schema: 1, target, signing, files };
}
test('the size budgets admit the measured public release and refuse a package past its ceiling', () => {
  for (const [target, extension, bytes] of measuredV162) validateReceipt(receiptWith(target, extension, bytes), identity);
  for (const [target, byExtension] of Object.entries(packageBudgetsMiB) as [ArtifactTarget, Record<string, number>][])
    for (const [extension, mebibytes] of Object.entries(byExtension)) {
      const ceiling = mebibytes * 1024 * 1024;
      validateReceipt(receiptWith(target, extension, ceiling), identity);
      expect(() => validateReceipt(receiptWith(target, extension, ceiling + 1), identity)).toThrow('malformed package receipt');
    }
});
test('an oversized native package is refused at staging and no receipt is written', () => fixture(async root => {
  const source = join(root, 'windows.exe');
  await Bun.write(source, 'x');
  await truncate(source, packageBudgetsMiB['windows-x64']!.exe * 1024 * 1024 + 1);
  const directory = join(root, 'incoming');
  await expect(stagePackages(identity, 'windows-x64', 'unsigned', [source], directory)).rejects.toThrow('oversized');
  expect(await Bun.file(join(directory, 'receipt.json')).exists()).toBe(false);
}));
// #2212: bytes of the release arm64 Google APK measured in #1819, which links ONNX Runtime and sherpa-onnx into that flavor only.
test('the Google APK with the Parakeet runtime stages, and a FOSS APK of that size is still refused', () => fixture(async root => {
  const source = join(root, 'app-universal-release.apk');
  await Bun.write(source, 'x');
  await truncate(source, 54_082_206);
  const receipt = await stagePackages(identity, 'android-google-arm64', 'signed', [source], join(root, 'google'));
  expect(receipt.files[0].bytes).toBe(54_082_206);
  await expect(stagePackages(identity, 'android-foss-arm64', 'signed', [source], join(root, 'foss'))).rejects.toThrow('oversized');
}));

test('Java signing properties preserve separators, whitespace, controls and surrogate pairs', () => {
  const original = ' 🔐=a:b\\c\n\r\t#! é ';
  const encoded = javaProperty(original);
  expect(encoded).not.toMatch(/[\r\n]/);
  expect(encoded.replace(/\\u([0-9a-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))).toBe(original);
  expect(encoded).toContain('\\ud83d\\udd10');
});
test('Apple export requires exactly four bounded canonical profile encodings', () => {
  const valid = Object.fromEntries(iosBundleIds.map(id => [id, Buffer.from(id).toString('base64')]));
  expect(signingProfiles(valid)).toEqual(valid);
  for (const value of [null, [], {}, { ...valid, extra: 'aA==' }, { ...valid, [iosBundleIds[0]]: 'aA==\n' },
    { ...valid, [iosBundleIds[0]]: 'a'.repeat(524_292) }]) expect(() => signingProfiles(value)).toThrow();
});

const policy: ReleasePolicy = await Bun.file(new URL('../.changeset/release-policy.json', import.meta.url)).json();
const next = { ...identity, tag: `v${identity.version}`, versionCode: 22_000 };
async function installationSet(root: string) {
  for (const target of releaseTargets) await platform(root, target);
  const destination = join(root, 'installation-set');
  await mkdir(destination);
  for (const name of ['release-notes.md', 'INSTALL-AND-UPDATE.md']) await Bun.write(join(destination, name), `owned ${name}`);
  await aggregatePackages(identity, join(root, 'incoming'), destination);
  return destination;
}
async function publication(root: string, failure?: string, enabled = true) {
  const directory = await installationSet(root);
  const calls: { path: string; method: string; body?: unknown }[] = [];
  let tagReads = 0;
  const request = async (path: string, method: string, body?: unknown) => {
    calls.push({ path, method, body });
    if (path === 'git/ref/heads/main') return Response.json({ object: { sha: identity.sha } });
    if (path === `git/ref/tags/${next.tag}`) return Response.json({ ref: `refs/tags/${next.tag}`,
      object: { type: 'commit', sha: failure === 'tag' || failure === 'changed-tag' && tagReads++ > 0 ? 'b'.repeat(40) : identity.sha } });
    if (path === `releases/tags/${next.tag}`) return Response.json({}, { status: failure === 'existing' ? 200 : 404 });
    if (path === `git/ref/heads/release-candidate/${identity.sha}`) return failure === 'no-reservation' ? Response.json({}, { status: 404 })
      : Response.json({ ref: `refs/heads/release-candidate/${identity.sha}`, object: { type: 'commit',
        sha: failure === 'moved-reservation' ? 'c'.repeat(40) : identity.sha } });
    if (method === 'DELETE') {
      if (failure === 'delete') throw new Error('network down');
      return new Response(null, { status: 204 });
    }
    if (path === 'releases' && failure === 'refused') {
      const refused = Response.json({ message: 'Resource not accessible by integration', token: 'PRIVATE_TOKEN' }, { status: 403 });
      refused.headers.set('x-github-request-id', '5411:E21BD:26359A3');
      return refused;
    }
    if (path === 'releases') return Response.json({ id: 8, draft: true, tag_name: next.tag }, { status: 201 });
    if (method === 'UPLOAD') {
      if (failure === 'upload') return Response.json({}, { status: 500 });
      const file = body as Blob;
      const hash = new Bun.CryptoHasher('sha256').update(await file.arrayBuffer()).digest('hex');
      return Response.json({ name: new URL(`https://uploads.github.com/${path}`).searchParams.get('name'),
        state: 'uploaded', size: file.size, digest: `sha256:${failure === 'digest' ? '0'.repeat(64) : hash}` }, { status: 201 });
    }
    if (method === 'PATCH') return Response.json({ id: 8, draft: false, tag_name: next.tag });
    throw new Error('Unexpected fixture API call');
  };
  const result = publishInstallationSet(next, enabled ? { ...policy, enabled: true, fossPushAccepted: true,
    officialSubmissionPrerequisitesAccepted: true } : { ...policy, enabled: false }, directory, request, async sha => {
    expect(sha).toBe(identity.sha);
    if (failure === 'main') throw new Error('superseded');
  });
  return { calls, result };
}
test('initial notes include current development changes without backfill and no native acceptance status', () => fixture(async root => {
  const version = policy.initialPublication.version;
  await mkdir(join(root, 'apps/client'), { recursive: true });
  await mkdir(join(root, '.changeset'));
  await mkdir(join(root, 'docs'));
  await Bun.write(join(root, 'docs/install-and-update.md'), '# Install\n\n## Current native acceptance status\n\nNative gaps #352 #344 #379 #306 #459 #457 #458; same-version repair does not establish full parity.\n\n## Historical status\n\nOld native status.\n');
  await Bun.write(join(root, '.changeset/release-policy.json'), JSON.stringify(policy));
  await Bun.write(join(root, 'apps/client/CHANGELOG.md'), `# Client\n\n## ${version}\n\nPrepared release.\n\n## 0.22.0\n\nHistorical release.\n`);
  await Bun.write(join(root, 'CHANGELOG.md'), '# Changes\n\n## [Unreleased]\n\nCurrent source change.\n\n## [0.22.0]\n\nOld source change.\n');
  const initial = await releaseNotes(root, version, true);
  expect(initial).toContain('Prepared release.');
  expect(initial).toContain('Current source change.');
  expect(initial).toMatch(/\nSee the attached installation guide and release\.json for architecture, signing and channel limitations\.\n$/);
  expect(initial).not.toMatch(/native acceptance|#352|same-version repair/i);
  expect(initial).not.toContain('Historical release.');
  expect(initial).not.toContain('Old source change.');
  const ordinary = await releaseNotes(root, version);
  expect(ordinary).not.toContain('Current source change.');
  expect(ordinary).not.toMatch(/native acceptance|#352|Old native status\./i);
  await expect(releaseNotes(root, '0.22.0', true)).rejects.toThrow('not allowlisted');
  await Bun.write(join(root, 'CHANGELOG.md'), '# Empty');
  await expect(releaseNotes(root, version, true)).rejects.toThrow('development changes');
  for (const guide of ['# Missing', '## Current native acceptance status\n\n## Next\nEmpty',
    '## Current native acceptance status\nOne\n## Current native acceptance status\nTwo']) {
    await Bun.write(join(root, 'docs/install-and-update.md'), guide);
    expect(await releaseNotes(root, version)).toContain('Prepared release.');
  }
  await rm(join(root, 'docs/install-and-update.md'));
  expect(await releaseNotes(root, version)).toContain('Prepared release.');
}));

test('notes carry the changes of prepared versions that were never published since the last published tag', () => fixture(async root => {
  await mkdir(join(root, 'apps/client'), { recursive: true });
  await Bun.write(join(root, 'apps/client/CHANGELOG.md'), '# Client\n\n## 1.21.0\n\n### Minor Changes\n\n- 1111111: Toolbar pages.\n\n'
    + '## 1.20.1\n\n### Patch Changes\n\n- 2222222: Fix a skipped patch.\n\n## 1.20.0\n\n### Minor Changes\n\n- 3333333: Skipped minor.\n\n'
    + '## 1.19.0\n\n- 4444444: Published earlier.\n\n## 1.18.0\n\n- 5555555: Older release.\n');
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' } });
    expect(result.exitCode).toBe(0);
  };
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'chore: release history');
  for (const tag of ['v1.18.0', 'v1.19.0', 'v1.21.0', 'not-a-version', 'v2.0.0-rc.1']) git('tag', tag);
  expect(publishedTagVersions(root).sort()).toEqual(['1.18.0', '1.19.0', '1.21.0']);
  const notes = await releaseNotes(root, '1.21.0', false, publishedTagVersions(root));
  const order = ['Includes the unpublished versions 1.20.0 and 1.20.1.', '## New', 'Toolbar pages', 'Skipped minor', '## Fixed', 'Fix a skipped patch',
    'See the attached installation guide'].map(text => notes.indexOf(text));
  expect(order.every(index => index >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  for (const text of ['Published earlier.', 'Older release.']) expect(notes).not.toContain(text);
  // A release directly after a published version, or without any tags, keeps only its own section.
  expect(await releaseNotes(root, '1.21.0', false, ['1.20.1'])).not.toContain('Includes the unpublished');
  expect(await releaseNotes(root, '1.21.0')).not.toContain('Includes the unpublished');
}));

test('publication uploads a complete digest-acknowledged draft before making it public', () => fixture(async root => {
  const { calls, result } = await publication(root);
  await result;
  const uploads = calls.filter(call => call.method === 'UPLOAD');
  expect(uploads).toHaveLength(releaseTargets.reduce((count, target) => count + artifactTargets[target].length, 4));
  expect(calls.find(call => call.path === 'releases')?.body).toMatchObject({ draft: true, target_commitish: identity.sha });
  expect(calls.find(call => call.method === 'PATCH')).toEqual({ path: 'releases/8', method: 'PATCH', body: { draft: false, make_latest: 'legacy' } });
  // Only after publication is the candidate's reservation branch removed.
  expect(calls.at(-1)).toEqual({ path: `git/refs/heads/release-candidate/${identity.sha}`, method: 'DELETE', body: undefined });
}));
test.each(['no-reservation', 'moved-reservation', 'delete'])('a missing, moved or undeletable reservation never blocks or alters a published release: %s',
  failure => fixture(async root => {
    const { calls, result } = await publication(root, failure);
    await result;
    expect(calls.filter(call => call.method === 'PATCH')).toHaveLength(1);
    expect(calls.filter(call => call.method === 'DELETE')).toHaveLength(failure === 'delete' ? 1 : 0);
  }));
test('a refused draft names GitHub\'s reason and request without secrets, uploads nothing and is not retried', () => fixture(async root => {
  const { calls, result } = await publication(root, 'refused');
  const failure = await result.then(() => 'unexpected success', error => error.message);
  expect(failure).toStartWith('Release publication: cannot create draft release (HTTP 403: Resource not accessible by integration; request 5411:E21BD:26359A3');
  expect(failure).not.toContain('PRIVATE_TOKEN');
  expect(calls.filter(call => call.path === 'releases')).toHaveLength(1);
  expect(calls.some(call => ['UPLOAD', 'PATCH', 'DELETE'].includes(call.method))).toBe(false);
}));
test.each(['tag', 'changed-tag', 'existing', 'upload', 'digest', 'main'])(
  'uncertain or invalid release state cannot publish or overwrite: %s', failure => fixture(async root => {
    const { calls, result } = await publication(root, failure);
    await expect(result).rejects.toThrow();
    expect(calls.some(call => call.method === 'PATCH')).toBe(false);
    expect(calls.every(call => !['DELETE', 'PUT'].includes(call.method))).toBe(true);
  }));
test('disabled policy rejects all publication APIs', () => fixture(async root => {
  const { calls, result } = await publication(root, undefined, false);
  await expect(result).rejects.toThrow('disabled');
  expect(calls).toEqual([]);
}));

const nativeWindows = process.env.LAZYSH_TEST_WINDOWS_INSTALLER === '1';
test.skipIf(process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true'
  && process.env.RUNNER_ENVIRONMENT === 'github-hosted')('installer acceptance refuses ambient local execution before reading installer files', async () => {
  await expect(windowsInstallation('missing-installer', 'missing-binary', '0.0.0'))
    .rejects.toThrow('owned GitHub-hosted Windows job');
});
test.skipIf(!nativeWindows)('actual Windows NSIS rejects wrong identity and preserves colliding data and junctions, then installs, repairs and uninstalls', async () => {
  const installer = await exactlyOne('nsis/*.exe', join(import.meta.dir, '../target/release/bundle'));
  const binary = join(import.meta.dir, '../target/release/lazysh.exe');
  const { version } = await Bun.file(join(import.meta.dir, '../apps/client/package.json')).json();
  await expect(windowsInstallation(installer, binary, '0.0.0')).rejects.toMatchObject({
    message: 'Release validation failed: pwsh.exe (identity:VERSION_MISMATCH)',
  });
  const data = join(process.env.APPDATA!, 'app.lazysh.client');
  for (const linked of [false, true]) await fixture(async root => {
    if (linked) await symlink(root, data, 'junction');
    else await mkdir(data);
    const marker = join(data, 'existing-data');
    try {
      await Bun.write(marker, 'preexisting application data must survive rejection');
      await expect(windowsInstallation(installer, binary, version)).rejects.toMatchObject({
        message: `Release validation failed: pwsh.exe (paths:${linked ? 'REPARSE_POINT' : 'EXISTING_PATH'})`,
      });
      expect(await Bun.file(marker).text()).toBe('preexisting application data must survive rejection');
    } finally {
      await rm(marker);
      if (linked) await unlink(data);
      else await rmdir(data);
    }
  });
  console.info(await windowsInstallation(installer, binary, version));
}, 500_000);

// The local companion cases the Windows runner passes against the installed bundle, as `cargo test` names them.
const installedBundleCases = [
  'companion::local::tests::real_local_companion_serves_the_board_transcripts_and_settings_without_a_shell',
  'companion::local::tests::real_local_hook_setup_on_windows_is_template_only',
];
test.skipIf(process.env.LAZYSH_TEST_WINDOWS_INSTALLED_COMPANION !== '1')('actual installed Windows bundle runs the local companion cases, and a bundle without the companion fails them', () => fixture(async root => {
  const repository = join(import.meta.dir, '..');
  const cargo = Bun.which('cargo')!;
  const cargoTest = (...extra: string[]) => ['test', '--manifest-path', join(repository, 'apps/client/src-tauri/Cargo.toml'), '--locked', '--lib', ...extra];
  // A renamed case must not turn the installed run into a pass that ran nothing.
  for (const name of installedBundleCases) {
    const listed = await spawnText(repository, [cargo, ...cargoTest(name, '--', '--list', '--ignored', '--exact')]);
    expect(listed.stdout.split(/\r?\n/)).toContain(`${name}: test`);
  }
  const withoutCompanion = join(root, 'bundle-without-companion');
  await mkdir(withoutCompanion);
  const refused = await spawnText(repository, [cargo, ...cargoTest('--', '--ignored', '--exact', ...installedBundleCases)],
    { ...process.env, LAZYSH_TEST_BUNDLE_DIR: withoutCompanion });
  expect(refused.code).not.toBe(0);
  expect(refused.stdout).toContain('0 passed; 2 failed');

  const installer = await exactlyOne('nsis/*.exe', join(repository, 'target/release/bundle'));
  const binary = join(repository, 'target/release/lazysh.exe');
  const file = join(repository, 'target/release/lazysh-agent.exe');
  const { version } = await Bun.file(join(repository, 'apps/client/package.json')).json();
  const log = join(root, 'installed-bundle-cases.log');
  const logged = async (path: string) => await Bun.file(path).exists() ? Bun.file(path).text() : '';
  try {
    console.info(await windowsInstallation(installer, binary, version,
      { target: 'windows-agent-x64', file, ...await digestFile(file, companionMaximumBytes) },
      { file: cargo, args: cargoTest('--', '--ignored', '--exact', '--test-threads=1', ...installedBundleCases), log }));
  } finally {
    console.info(await logged(log), await logged(`${log}.error`));
  }
  const output = await logged(log);
  expect(output).toContain('running 2 tests');
  expect(output).toContain('2 passed; 0 failed');
}), 1_200_000);

test.each([
  ['private stdout\nLAZYSH_WINDOWS_INSTALLER:preflight:VERSION_MISMATCH\r\nprivate stderr', 'preflight:VERSION_MISMATCH'],
  ['LAZYSH_WINDOWS_INSTALLER:repair:REPAIR_MARKER\nLAZYSH_WINDOWS_INSTALLER:cleanup:UNINSTALL_OWNERSHIP', 'repair:REPAIR_MARKER; cleanup:UNINSTALL_OWNERSHIP'],
  ['LAZYSH_WINDOWS_INSTALLER:install:UNEXPECTED', 'install:UNEXPECTED'],
  ['LAZYSH_WINDOWS_INSTALLER:probe:PROBE_EXIT\nLAZYSH_WINDOWS_INSTALLER:cleanup:UNINSTALL_BINARY', 'probe:PROBE_EXIT; cleanup:UNINSTALL_BINARY'],
  ['LAZYSH_WINDOWS_INSTALLER:probe:PROBE_TIMEOUT', 'probe:PROBE_TIMEOUT'],
  ['LAZYSH_WINDOWS_INSTALLER:identity:SOURCE_HASH_MISMATCH', 'identity:SOURCE_HASH_MISMATCH'],
  [Array(3).fill('LAZYSH_WINDOWS_INSTALLER:cleanup:UNEXPECTED').join('\n'), undefined],
  ['LAZYSH_WINDOWS_INSTALLER:preflight:PRIVATE_VALUE', undefined],
  ['LAZYSH_WINDOWS_INSTALLER:private-stage:VERSION_MISMATCH', undefined],
  ['LAZYSH_WINDOWS_INSTALLER:cleanup:UNEXPECTED private-path', undefined],
  ['private-prefix LAZYSH_WINDOWS_INSTALLER:install:INSTALLER_EXIT', undefined],
  ['LAZYSH_WINDOWS_INSTALLER:repair:REPAIR_MARKER\nLAZYSH_WINDOWS_INSTALLER:cleanup:PRIVATE_VALUE', undefined],
  [null, undefined],
])('Windows installer diagnostics expose only closed labels: %j', (output, expected) => {
  expect(windowsInstallerFailure(output)).toBe(expected);
});
test('native failures never expose raw output or exception details from other tools', async () => {
  const failure = await native(process.execPath, ['-e',
    "console.log('LAZYSH_WINDOWS_INSTALLER:install:UNEXPECTED');console.error('private-native-secret');process.exit(1)"])
    .then(() => 'unexpected success', error => error.message);
  expect(failure).toBe(`Release validation failed: ${process.execPath.split(/[\\/]/).at(-1)}`);
});

test.skipIf(process.platform === 'win32')('owned PowerShell failure decoding redacts native output and rejects unknown markers', () => fixture(async root => {
  const tool = join(root, 'pwsh.exe');
  await symlink(process.execPath, tool);
  for (const [marker, label] of [
    ['LAZYSH_WINDOWS_INSTALLER:preflight:EXISTING_PATH', ' (preflight:EXISTING_PATH)'],
    ['LAZYSH_WINDOWS_INSTALLER:preflight:PRIVATE_VALUE', ''],
  ]) {
    const failure = await native(tool, ['-e',
      `console.log(${JSON.stringify(marker)});console.log('private-stdout');console.error('private-stderr');process.exit(1)`])
      .then(() => 'unexpected success', error => error.message);
    expect(failure).toBe(`Release validation failed: pwsh.exe${label}`);
  }
}));

test.skipIf(process.env.LAZYSH_TEST_WINDOWS_HASH !== '1')('actual Windows SHA256 matches independent large-file vectors before installation', () => fixture(async root => {
  expect(process.platform).toBe('win32');
  const vectors = [
    { name: 'million-a', bytes: Buffer.alloc(1_000_000, 0x61),
      sha256: 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0' },
    // Independently checked with Python hashlib and OpenSSL, across nonuniform stream boundaries.
    { name: 'nonuniform', bytes: Uint8Array.from({ length: 8 * 1024 * 1024 + 17 }, (_, index) => index % 251),
      sha256: '485a584410e070b9d289cb2a75ee695b20860585e15736e6871364f3680e6526' },
  ];
  for (const vector of vectors) {
    const path = join(root, vector.name);
    await Bun.write(path, vector.bytes);
    expect(await digestFile(path)).toEqual({ bytes: vector.bytes.length, sha256: vector.sha256 });
    const actual = await native('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'; (Get-FileHash -LiteralPath $env:LAZYSH_HASH_FILE -Algorithm SHA256).Hash"],
    { ...process.env, LAZYSH_HASH_FILE: path }, 30_000);
    expect(actual.toLowerCase()).toBe(vector.sha256);
  }
}), 65_000);


const rawBundleMarker = '__TAURI_BUNDLE_TYPE_VAR_UNK';
const nsisBundleMarker = '__TAURI_BUNDLE_TYPE_VAR_NSS';
test.each([0, 65_536 - 1, 65_536 - rawBundleMarker.length + 1, 65_536])(
  'NSIS image prediction changes only the unique marker across stream boundary %i', offset => fixture(async root => {
    const leading = Buffer.alloc(offset, 0x5a), trailing = Buffer.alloc(73, 0x42);
    const source = join(root, 'raw.exe');
    await Bun.write(source, Buffer.concat([leading, Buffer.from(rawBundleMarker), trailing]));
    const expected = Buffer.concat([leading, Buffer.from(nsisBundleMarker), trailing]);
    expect(await windowsNsisBinaryDigest(source, await digestFile(source))).toEqual({ bytes: expected.length,
      sha256: new Bun.CryptoHasher('sha256').update(expected).digest('hex') });
    expect(await Bun.file(source).bytes()).toEqual(Buffer.concat([leading, Buffer.from(rawBundleMarker), trailing]));
  }));
test.each(['missing marker', rawBundleMarker + rawBundleMarker, nsisBundleMarker, '__TAURI_BUNDLE_TYPE_VAR_XYZ'])(
  'NSIS image prediction refuses unsupported layout %s', contents => fixture(async root => {
    const source = join(root, 'raw.exe');
    await Bun.write(source, contents);
    await expect(windowsNsisBinaryDigest(source, await digestFile(source))).rejects.toThrow('unsupported Windows NSIS bundle marker');
  }));
test('NSIS image prediction binds the entire source including bytes outside the marker', () => fixture(async root => {
  const source = join(root, 'raw.exe');
  await Bun.write(source, `before:${rawBundleMarker}:after`);
  const baseline = await digestFile(source), expected = await windowsNsisBinaryDigest(source, baseline);
  await Bun.write(source, `BEFORE:${rawBundleMarker}:after`);
  await expect(windowsNsisBinaryDigest(source, baseline)).rejects.toThrow('source identity mismatch');
  expect((await windowsNsisBinaryDigest(source, await digestFile(source))).sha256).not.toBe(expected.sha256);
}));

test('NSIS image prediction preserves the runtime bundle-comparison constants byte for byte', () => fixture(async root => {
  const source = join(root, 'raw.exe');
  const raw = `${['DEB', 'RPM', 'APP', 'MSI', 'NSS', 'XYZ', ''].map(kind => `__TAURI_BUNDLE_TYPE_VAR_${kind}`).join('|')}|${rawBundleMarker}`;
  await Bun.write(source, raw);
  const expected = raw.replace(rawBundleMarker, nsisBundleMarker);
  expect(await windowsNsisBinaryDigest(source, await digestFile(source))).toEqual({ bytes: Buffer.byteLength(expected),
    sha256: new Bun.CryptoHasher('sha256').update(expected).digest('hex') });
}));

test('Windows release verifies the packaged engine matches the kill switch', () => fixture(async root => {
  const binary = join(root, 'lazysh.exe');
  await Bun.write(binary, Buffer.from('LazyshNativeTerminalSurface\0', 'utf16le'));
  await expect(verifyWindowsTerminalEngine(binary, 'on')).resolves.toBeUndefined();
  await expect(verifyWindowsTerminalEngine(binary, 'off')).rejects.toThrow('Windows native terminal engine mismatch');
  await Bun.write(binary, 'no native window class');
  await expect(verifyWindowsTerminalEngine(binary, 'off')).resolves.toBeUndefined();
  await expect(verifyWindowsTerminalEngine(binary, 'on')).rejects.toThrow('Windows native terminal engine mismatch');
  await expect(verifyWindowsTerminalEngine(binary, undefined)).rejects.toThrow('Invalid native terminal release switch');
}));

test('Linux release verifies the packaged engine matches the kill switch', () => fixture(async root => {
  const binary = join(root, 'lazysh');
  // The marker straddles the reader's 64 KiB chunk boundary.
  await Bun.write(binary, `${'\0'.repeat(65_534)}wgpu-core`);
  await expect(verifyLinuxTerminalEngine(binary, 'on')).resolves.toBeUndefined();
  await expect(verifyLinuxTerminalEngine(binary, 'off')).rejects.toThrow('Linux native terminal engine mismatch');
  await Bun.write(binary, 'no renderer strings');
  await expect(verifyLinuxTerminalEngine(binary, 'off')).resolves.toBeUndefined();
  await expect(verifyLinuxTerminalEngine(binary, 'on')).rejects.toThrow('Linux native terminal engine mismatch');
}));
