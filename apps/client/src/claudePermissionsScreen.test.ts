import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {claudePermissionTabs, readClaudePermissions, readClaudeRuleDelete} from './claudePermissionsScreen';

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

describe('Claude Code /permissions rules and their delete page', () => {
  it.each(['2.1.326-permissions-allow-narrow', '2.1.354-permissions-allow', '2.1.354-permissions-allow-narrow'])('lists the rules of %s apart from the add row', name => {
    expect(read(name)!.rules).toMatchObject({labels: ['Bash(git status:*)', 'Bash(npm run build)', 'Read(~/notes/**)'], current: -1});
  });
  it('marks the rule the pane points at, joins a wrapped one, counts hidden rows apart and lists nothing on the other tabs', () => {
    expect(read('2.1.354-permissions-allow-list')!.rules!.current).toBe(0);
    const rows = screen('2.1.354-permissions-allow-list');
    const at = rows.findIndex(row => row.includes('Bash(npm run build)'));
    const long = [...rows.slice(0, at), '    ↑ 2 more', '  ❯ Bash(docker compose logs api-gateway', '      scheduler)', ...rows.slice(at + 1)];
    long[long.indexOf('  ❯ Bash(git status:*)')] = '    Bash(git status:*)';
    expect(readClaudePermissions(long)!.rules).toMatchObject({
      labels: ['Bash(git status:*)', 'Bash(docker compose logs api-gateway scheduler)', 'Read(~/notes/**)'], current: 1, hidden: ['↑ 2 more']});
    expect(readClaudePermissions(rows.map(row => row.replace('    Read(', '  Read(')))!.rules).toBeUndefined();
    for (const tab of ['recent', 'auto', 'workspace']) expect(read(`2.1.354-permissions-${tab}`)!.rules).toBeUndefined();
  });
  it.each([['2.1.326', 'No', 'Yes'], ['2.1.354', 'No, cancel', 'Yes, delete']])('reads Claude Code %s asking before it deletes a rule', (version, no, yes) => {
    const rows = screen(`${version}-permissions-delete-allow-narrow`);
    expect(readClaudeRuleDelete(rows)).toMatchObject({options: [yes, no], highlighted: 1});
    expect(readClaudeRuleDelete(rows)!.body).toContain('From user settings');
    expect(readClaudeRuleDelete([...rows, '[work] 0:claude*'])).toEqual(readClaudeRuleDelete(rows));
    expect(readClaudeRuleDelete([...rows, '─'.repeat(36), '❯ '])).toBeUndefined();
    expect(readClaudeRuleDelete(rows.map(row => row.replace(yes, 'Maybe')))).toBeUndefined();
    expect(readClaudeRuleDelete(rows.slice(1))).toBeUndefined();
  });
});
