// @vitest-environment jsdom
import {expect, it} from 'vitest';
import {readClaudeSettings} from './claudeSettingsScreen';
import {screenOf, styledScreen} from './test/openCodeScreens';

const settings = (name: string, cols: number) => styledScreen(`claude-settings/claude-2.1.326-settings-${name}.ansi`, cols);

it.each([
  ['status', 100, 'Status', /Version:.*2\.1\.326/],
  ['config', 40, 'Config', /Search settings/],
  ['usage', 40, 'Usage', /Estimated cost:.*\$0\.0000/],
  ['stats', 100, 'Stats', /No stats yet/],
  ['stats-wrapped', 40, 'Stats', /No stats yet/],
  ['stats-populated', 100, 'Stats', /Total tokens: 0/],
] as const)('reads the actual selected Claude %s tab at %s columns', async (name, width, tab, body) => {
  const {rows, styled} = screenOf(await settings(name, width));
  const found = readClaudeSettings(rows, styled);
  expect(found).toMatchObject({tab, navigationReady: true});
  expect(found?.body.join(' ')).toMatch(body);
  expect(readClaudeSettings(rows)).toEqual(found);
  expect(readClaudeSettings([...rows, '❯ a new prompt'], styled)).toBeUndefined();
});

it('does not offer navigation from a clipped status pane with no verified tail', async () => {
  const {rows, styled} = screenOf(await settings('status-clipped', 40));
  expect(readClaudeSettings(rows, styled)?.navigationReady).toBe(false);
  expect(readClaudeSettings(rows)).toBeUndefined();
});

it('requires one styled tab and matching plain and styled snapshots', async () => {
  const {rows, styled} = screenOf(await settings('status', 100));
  expect(readClaudeSettings(rows, styled?.slice(1))).toBeUndefined();
  const ambiguous = styled?.map((runs, index) => index === 0
    ? [...runs, {text: ' Stats ', bold: true, background: 'palette:153'}]
    : runs);
  expect(readClaudeSettings(rows, ambiguous)).toBeUndefined();
});

it.each([
  ['config-tabs', 'tabs', 0, false],
  ['config-search', 'search', 0, false],
  ['config-list', 'list', 1, true],
] as const)('reads the wide Config list with the keyboard in %s', async (name, focus, current, changeable) => {
  const {rows, styled} = screenOf(await settings(name, 100));
  const found = readClaudeSettings(rows, styled);
  expect(found?.config).toMatchObject({focus, current, changeable});
  expect(found?.config?.rows.slice(0, 4)).toMatchObject([
    {label: 'Auto-compact', value: 'on'}, {label: 'Idle compaction', value: 'on'},
    {label: 'Continue automatically at usage limit', value: 'on'}, {label: 'Switch models when a message is flagged', value: 'Switch automatically ›'},
  ]);
  expect(found?.navigationReady).toBe(focus === 'tabs');
  expect(readClaudeSettings(rows)?.config?.focus).toBe(focus === 'tabs' ? 'tabs' : undefined);
});

it('offers no Config rows from a narrow pane that wraps every value', async () => {
  const {rows, styled} = screenOf(await settings('config', 40));
  expect(readClaudeSettings(rows, styled)?.config).toBeUndefined();
});

const current = (name: string) => styledScreen(`claude-settings/claude-2.1.354-settings-${name}.ansi`);

it.each([
  ['config-tabs', 'tabs', 0, false],
  ['config-search', 'search', 0, false],
  ['config-list', 'list', 2, true],
] as const)('reads the Claude Code 2.1.354 Config list from %s', async (name, focus, row, changeable) => {
  const {rows, styled} = screenOf(await current(name));
  const found = readClaudeSettings(rows, styled);
  expect(found?.config).toMatchObject({focus, current: row, changeable});
  expect(found?.config?.rows.slice(0, 3)).toMatchObject([
    {label: 'Auto-compact', value: 'on'}, {label: 'Auto-compact window', value: 'auto (400k tokens) ›'}, {label: 'Idle compaction', value: 'on'},
  ]);
  expect(found?.navigationReady).toBe(focus === 'tabs');
});

it.each([['status', 'Status'], ['usage', 'Usage'], ['stats', 'Stats']] as const)('offers tab navigation from the Claude Code 2.1.354 %s tab', async (name, tab) => {
  const {rows, styled} = screenOf(await current(name));
  expect(readClaudeSettings(rows, styled)).toMatchObject({tab, navigationReady: true});
  expect(readClaudeSettings(rows)).toMatchObject({tab});
});
