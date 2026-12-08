// @vitest-environment jsdom
import {describe, expect, it} from 'vitest';
import {keysFor, readDialog} from './agentDialogModel';
import {fixtures, isStyled} from './test/agentDialogFixtures';
import {screenOf, styledScreen} from './test/openCodeScreens';

/** OpenCode 2.3.2 screens (tmux `capture-pane -e`) replayed into the xterm.js backend and read the way the Agent view reads them. */
const read = async (name: string, styles = true) => {const {rows, styled} = screenOf(await styledScreen(name), styles); return readDialog('OpenCode', rows, styled);};
const styledEntries = fixtures.filter(isStyled);

describe('OpenCode 2.3.2 modals read from cell attributes', () => {
  it.each(styledEntries)('reads $file as the model the registry expects', async entry => {
    const found = await read(entry.file);
    expect(found?.kind).toBe(entry.kind === 'none' ? undefined : entry.kind);
    if (entry.kind === 'choice') {
      expect(found).toMatchObject({id: entry.id, danger: entry.danger, selected: entry.selected});
      expect(found?.options).toHaveLength(entry.options);
    }
    if (entry.kind === 'unknown') expect(found?.text.length).toBeGreaterThan(0);
  });

  it.each(styledEntries)('reads $file without the styles as unknown, never as a guess', async entry => {
    const found = await read(entry.file, false);
    // A screen with no modal has none, with styles or without.
    if (entry.kind === 'none') {expect(found).toBeUndefined(); return;}
    expect(found?.kind).toBe('unknown');
    expect(found?.selected).toBe(-1);
    expect(found?.options).toEqual([]);
  });

  it('shows Skip and Update on the update dialog, whose highlight is the one the TUI draws', async () => {
    const found = (await read('opencode-2.3.2-update.ansi'))!;
    expect(found).toMatchObject({title: 'Update available', across: true, cancel: true, selected: 1});
    expect(found.options.map(option => [option.label, option.danger])).toEqual([['Skip', 'none'], ['Update', 'caution']]);
    expect(found.body.join(' ')).toContain('An update is available');
    expect((await read('opencode-2.3.2-update-skip.ansi'))!.selected).toBe(0);
  });

  it('moves the highlight of a list with Up and Down, and of the buttons with Left and Right, then presses Enter', async () => {
    expect(keysFor((await read('opencode-2.3.2-models.ansi'))!, 3)).toEqual(['Down', 'Down', 'Down', 'Enter']);
    expect(keysFor((await read('opencode-2.3.2-models-moved.ansi'))!, 0)).toEqual(['Up', 'Up', 'Up', 'Enter']);
    expect(keysFor((await read('opencode-2.3.2-update.ansi'))!, 0)).toEqual(['Left', 'Enter']);
    expect(keysFor((await read('opencode-2.3.2-update-skip.ansi'))!, 1)).toEqual(['Right', 'Enter']);
    expect(keysFor((await read('opencode-2.3.2-help.ansi'))!, 0)).toEqual(['Enter']);
  });

  it('names the rows of a list by what they say, with the current model and the groups of a long list left out of the options', async () => {
    const models = (await read('opencode-2.3.2-models.ansi'))!;
    expect(models.options.slice(0, 2)).toEqual([{label: 'Big Pickle', detail: 'Free', danger: 'none'}, {label: 'DeepSeek V4.1 Flash Free', detail: 'Free', danger: 'none'}]);
    const connect = (await read('opencode-2.3.2-connect.ansi'))!;
    expect(connect.options.map(option => option.label)).not.toContain('Popular');
    expect(connect.options.map(option => option.label)).not.toContain('Services');
    expect(connect.options.map(option => option.label)).toContain('302.AI');
  });
});
