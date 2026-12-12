import {randomBytes} from 'node:crypto';
import {unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const redText = (text: string) => `\\033[31m${Array.from(Buffer.from(text), byte => `\\${byte.toString(8).padStart(3, '0')}`).join('')}\\033[0m`;

/** Stage font-test setup in the owned host directory. The script reads the actual terminal's PTY width. */
export async function stageCjkRows(directory: string) {
  const filename = `cjk-${randomBytes(4).toString('hex')}.sh`;
  const path = join(directory, filename);
  const first = `ab${redText('あ')}c${redText('漢字')}d${redText('한Ａ')}e`;
  const second = `${redText('漢字')}ab${redText('あ')}`;
  const script = [
    'set -- $(stty size)',
    `printf '\\033[2J\\033[H\\n\\n${first}\\n${second}\\n'`,
    `printf '%*s' "$(($2-1))" '' | tr ' ' a`,
    `printf '${redText('あ')}\\n'`,
    '',
  ].join('\n');
  await writeFile(path, script, {flag: 'wx', mode: 0o600});
  return {command: `sh ./${filename}`, remove: () => unlink(path)};
}
