import {expect, test} from 'bun:test';
import {resolve} from 'node:path';

test('Host Browser Playwright cases are discoverable without an agent override', () => {
  const env = {...process.env};
  delete env.LAZYSH_TEST_AGENT_BIN;
  const result = Bun.spawnSync(['bun', 'run', 'playwright', 'test', 'e2e/host-browser-viewer.spec.ts', '--list'], {
    cwd: resolve(import.meta.dir, '../apps/client'), env, stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.stderr.toString()).not.toContain('__dirname is not defined');
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain('host-browser-viewer.spec.ts');
});
