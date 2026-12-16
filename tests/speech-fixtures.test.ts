import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitFixtureRoots, project } from './support/gitFixture';

const script = join(project, '.github', 'scripts', 'speech-fixtures.sh');
const roots = gitFixtureRoots('lazysh-speech-fixtures-test-');
afterAll(() => roots.cleanup());

/** Run the script with a fake curl that writes `served` to its -o target and exits with `curlExit`. */
async function fetchFixture(name: string, { served = 'replaced bytes', curlExit = 0 } = {}) {
  const { root } = await roots.create();
  const bin = join(root, 'bin'), calls = join(root, 'calls'), directory = join(root, 'fixtures');
  await mkdir(bin);
  await writeFile(join(bin, 'curl'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$CALLS"\nfor target; do :; done\nprintf \'%s\' "$SERVED" > "$target"\nexit "$CURL_EXIT"\n');
  await chmod(join(bin, 'curl'), 0o700);
  const child = Bun.spawn(['sh', script, directory, name], { cwd: project, stdout: 'pipe', stderr: 'inherit',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, SERVED: served, CURL_EXIT: String(curlExit) } });
  const [exit, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  const called = await Bun.file(calls).text().catch(() => '');
  return { exit, stdout, called, file: await Bun.file(join(directory, name)).exists() };
}

test('an unknown fixture is refused before anything is downloaded', async () => {
  expect(await fetchFixture('other.bin')).toMatchObject({ exit: 2, called: '', file: false, stdout: '::error::Unknown speech fixture other.bin\n' });
});

test('a download that no longer matches its pinned size and digest fails naming the fixture', async () => {
  const result = await fetchFixture('jfk.wav');
  expect(result.exit).toBe(1);
  expect(result.stdout).toContain('::error::jfk.wav: https://raw.githubusercontent.com/ggml-org/whisper.cpp/');
  expect(result.stdout).toContain('no longer matches its pinned 352078 bytes and SHA-256 59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e');
  expect(result.called).toContain('--max-filesize 352078 https://raw.githubusercontent.com/ggml-org/whisper.cpp/');
});

test('a publisher that serves more bytes than the pin is reported against the pinned size', async () => {
  const result = await fetchFixture('jfk.wav', { curlExit: 63 });
  expect(result.exit).toBe(63);
  expect(result.stdout).toContain('::error::jfk.wav: https://raw.githubusercontent.com/ggml-org/whisper.cpp/');
  expect(result.stdout).toContain('is larger than its pinned 352078 bytes');
});

const kaldiSource = join(project, 'packages', 'parakeet-runtime', 'native', 'kaldi-source.cmake');
const kaldiHash = '257fea639585ca6ee00860493bb9d7ab32488b8a5407ffe434c1f361ea545fae';
const kaldiFixture = [
  'set(kaldi_native_fbank_URL "https://github.com/csukuangfj/kaldi-native-fbank/archive/refs/tags/v1.22.4.tar.gz")',
  `set(kaldi_native_fbank_HASH "SHA256=${kaldiHash}")`,
  'FetchContent_Declare(kaldi_native_fbank',
  '    URL ${kaldi_native_fbank_URL}',
  '    URL_HASH          ${kaldi_native_fbank_HASH}',
  ')',
].join('\n');

async function rewriteKaldiRecipe(contents: string) {
  const {root} = await roots.create();
  const recipe = join(root, 'kaldi.cmake');
  await writeFile(recipe, contents);
  const result = Bun.spawnSync(['cmake', `-Dkaldi_recipe=${recipe}`, '-P', kaldiSource]);
  return {exit: result.exitCode, stderr: result.stderr.toString(), contents: await Bun.file(recipe).text()};
}

test.skipIf(!Bun.which('cmake'))('the Kaldi build uses the direct archive URL with its existing hash and verified TLS', async () => {
  const result = await rewriteKaldiRecipe(kaldiFixture);
  expect(result.exit).toBe(0);
  expect(result.contents).toContain('https://codeload.github.com/csukuangfj/kaldi-native-fbank/tar.gz/refs/tags/v1.22.4');
  expect(result.contents).toContain('DOWNLOAD_NAME "kaldi-native-fbank-1.22.4.tar.gz"');
  expect(result.contents).toContain('TLS_VERIFY ON');
  expect(result.contents).toContain(`SHA256=${kaldiHash}`);
  expect(result.contents).toContain('URL_HASH          ${kaldi_native_fbank_HASH}');
});

test.skipIf(!Bun.which('cmake'))('a changed Kaldi URL, archive pin or hash handler is refused before patching', async () => {
  for (const anchor of ['v1.22.4.tar.gz', kaldiHash, 'URL_HASH']) {
    const changed = kaldiFixture.replace(anchor, 'changed');
    const result = await rewriteKaldiRecipe(changed);
    expect(result.exit).not.toBe(0);
    expect(result.stderr).toContain('Pinned kaldi-native-fbank download recipe changed');
    expect(result.contents).toBe(changed);
  }
});

test.skipIf(!Bun.which('cmake'))('the Android arm64 ORT handoff stages only a matching archive with an unchanged upstream recipe', async () => {
  const { root } = await roots.create();
  const archive = join(root, 'verified.zip');
  const filename = 'onnxruntime-android-arm64-v8a-static_lib-1.28.2.zip';
  const fixture = 'owned Android ORT fixture';
  const pin = createHash('sha256').update(fixture).digest('hex');
  const source = join(project, 'packages', 'parakeet-runtime', 'native', 'onnxruntime-archive.cmake');
  const handoff = (await readFile(source, 'utf8')).replace('bc68410f35f13df82c260830bf476ee5565f5efd0ec7622297829a929613c6c0', pin);
  const invocation = join(root, 'stage.cmake');
  await writeFile(invocation, handoff);
  await mkdir(join(root, 'cmake'));
  const recipe = join(root, 'cmake', 'onnxruntime-android-aarch64-static.cmake');
  const recipeContents = [
    'set(onnxruntime_URL "https://example.invalid/' + filename + '")',
    'set(onnxruntime_HASH "SHA256=' + pin + '")',
    'set(possible_file_locations ${CMAKE_BINARY_DIR}/' + filename + ')',
    'FetchContent_Declare(onnxruntime URL ${onnxruntime_URL} URL_HASH          ${onnxruntime_HASH})',
  ].join('\n');

  const stage = async (name: string, contents: string, bytes: string, processor = 'aarch64') => {
    await writeFile(recipe, contents);
    await writeFile(archive, bytes);
    const build = join(root, name);
    await mkdir(build);
    const result = Bun.spawnSync(['cmake', '-DCMAKE_SYSTEM_NAME=Android', '-DCMAKE_SYSTEM_PROCESSOR=' + processor,
      '-Dupstream=' + root, '-P', invocation], { cwd: build, env: { ...process.env, LAZYSH_PARAKEET_ORT_ARCHIVE: archive } });
    return { exit: result.exitCode, error: result.stderr.toString(), staged: await Bun.file(join(build, filename)).text().catch(() => undefined) };
  };

  expect(await stage('verified', recipeContents, fixture)).toMatchObject({ exit: 0, staged: fixture });
  expect(await stage('invalid', recipeContents, fixture + '!')).toMatchObject({ exit: 1, staged: undefined,
    error: expect.stringContaining('archive checksum mismatch') });
  for (const [name, changed] of [
    ['pin', recipeContents.replace(pin, 'changed')],
    ['location', recipeContents.replace('CMAKE_BINARY_DIR', 'CMAKE_CURRENT_BINARY_DIR')],
    ['handler', recipeContents.replace('URL_HASH', 'URL')],
  ]) {
    expect(await stage(name, changed, fixture)).toMatchObject({ exit: 1, staged: undefined,
      error: expect.stringContaining('Upstream no longer pins or locates') });
  }
  expect(await stage('x86', recipeContents, fixture, 'x86_64')).toMatchObject({ exit: 1, staged: undefined,
    error: expect.stringMatching(/Android arm64\s+only/) });
});
