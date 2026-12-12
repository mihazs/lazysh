import {expect, test} from 'bun:test';
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import {SshFixture} from '../../../../tests/support/sshFixture';
import {stageCjkRows} from './cjk-rows';

test.skipIf(process.platform !== 'linux' || process.env.LAZYSH_TEST_CJK_PTY !== '1')(
  'a short terminal command prints the exact CJK frame at the actual SSH PTY width',
  async () => {
    const host = await SshFixture.start();
    try {
      const payload = await stageCjkRows(host.directory);
      try {
        expect(payload.command).toMatch(/^sh \.\/cjk-[a-f0-9]{8}\.sh$/);
        for (const columns of [33, 61]) {
          const client = await host.client();
          client.child.stdin!.write(`stty -echo rows 24 cols ${columns}; ${payload.command}; exit\n`);
          const stdout = await client.finish('owned CJK font frame', 5_000);
          const red = (text: string) => `\x1b[31m${text}\x1b[0m`;
          expect(stdout).toContain([
            '\x1b[2J\x1b[H', '',
            `ab${red('あ')}c${red('漢字')}d${red('한Ａ')}e`,
            `${red('漢字')}ab${red('あ')}`,
            `${'a'.repeat(columns - 1)}${red('あ')}`, '',
          ].join('\r\n'));
        }
      } finally {
        await payload.remove();
      }
      await expect(access(join(host.directory, payload.command.slice('sh ./'.length)))).rejects.toMatchObject({code: 'ENOENT'});
    } finally {
      await host.stop();
    }
  },
);
