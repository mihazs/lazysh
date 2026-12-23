import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('../.github/scripts/apk-symbols.sh', import.meta.url).pathname;
const run = async (command: string[], cwd: string) => {
  const child = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { exit: await child.exited, stderr: await new Response(child.stderr).text() };
};

test.skipIf(process.platform !== 'linux')('a release APK passes only when no packaged library carries debug data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lazysh-apk-symbols-'));
  try {
    await mkdir(join(directory, 'lib/arm64-v8a'), { recursive: true });
    await writeFile(join(directory, 'a.c'), 'int lazysh(void) { return 0; }\n');
    const check = async (name: string, flags: string[]) => {
      expect((await run(['cc', '-shared', '-fPIC', ...flags, '-o', `lib/arm64-v8a/${name}.so`, 'a.c'], directory)).exit).toBe(0);
      expect((await run(['python3', '-m', 'zipfile', '-c', `${name}.apk`, 'lib'], directory)).exit).toBe(0);
      return run(['sh', script, `${name}.apk`], directory);
    };
    expect(await check('stripped', ['-s'])).toMatchObject({ exit: 0 });
    const unstripped = await check('debug', ['-g']);
    expect(unstripped.exit).toBe(1);
    expect(unstripped.stderr).toContain('unstripped: lib/arm64-v8a/debug.so');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
