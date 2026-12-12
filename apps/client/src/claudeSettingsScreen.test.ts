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
