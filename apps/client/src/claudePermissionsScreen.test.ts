import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {claudePermissionTabs, readClaudePermissions} from './claudePermissionsScreen';

const file = (name: string) => readFileSync(`src/test/agentDialogs/${name}.txt`, 'utf8').split('\n');
const screen = (name: string) => file(`claude-${name}`);
const read = (name: string) => readClaudePermissions(screen(name));

// The wide 2.1.326 Allow tab repeats `permissions-tabs` line for line, so its narrow capture stands for it.
describe.each([['2.1.326', 'allow-narrow'], ['2.1.354', 'allow']])('Claude Code %s /permissions', (version, allow) => {
  const tab = (name: string) => read(`${version}-permissions-${name}`);
  it('names each tab from its own text and lists its rules without the add controls', () => {
    expect(['recent', allow, 'ask', 'deny', 'auto', 'workspace'].map(name => claudePermissionTabs[tab(name)!.tab])).toEqual(claudePermissionTabs);
    expect(tab(allow)!.body.slice(-3)).toEqual(['Bash(git status:*)', 'Bash(npm run build)', 'Read(~/notes/**)']);
    expect(tab(allow)!.body.join('\n')).not.toMatch(/Add a new rule|Search|❯/);
  });
  it('reads nothing from the numbered drawing of an older version', () => {
    expect(readClaudePermissions(file('permissions-tabs'))).toBeUndefined();
  });
  it('reads nothing from a pane with another footer, newer output below it, or an unknown tab body', () => {
    const rows = screen(`${version}-permissions-deny`);
    expect(readClaudePermissions([...rows, '─'.repeat(40), '❯ '])).toBeUndefined();
    expect(readClaudePermissions(rows.map(row => row.replace('always reject', 'sometimes reject')))).toBeUndefined();
    expect(readClaudePermissions(rows.map(row => row.replace('←/→ to switch', 'Type to filter').replace('/ to search', 'Type to filter')))).toBeUndefined();
    expect(readClaudePermissions([...rows, '[work] 0:claude*'])).toEqual(readClaudePermissions(rows));
  });
});
