// @vitest-environment jsdom
import {describe, expect, it} from 'vitest';
import {keysFor, readDialog} from './agentDialogModel';
import {fixtures, isStyled} from './test/agentDialogFixtures';
import {readStyled, screenOf, styledScreen} from './test/openCodeScreens';

/** Grok Build 1.0.116 screens (tmux `capture-pane -e`) replayed into the xterm.js backend and read the way the Agent view reads them. */
const readQuestion = (name: string, styles = true) => readStyled('Grok Build', name, styles, name.includes('narrow') ? 44 : 100);
const recorded = fixtures.filter(entry => entry.agent === 'Grok Build' && isStyled(entry) && !entry.file.includes('-rewind'));

describe('Grok Build question panel read from cell attributes', () => {
  it.each(recorded)('reads $file as the model the registry expects, and never a guess without the styles', async entry => {
    const found = await readQuestion(entry.file);
    expect(found?.kind).toBe(entry.kind === 'none' ? undefined : entry.kind);
    if (entry.kind === 'choice') {
      expect(found).toMatchObject({id: entry.id, danger: entry.danger, selected: entry.selected, cancel: false});
      expect(found?.options).toHaveLength(entry.options);
    }
    expect((await readQuestion(entry.file, false))?.kind).toBe(entry.kind === 'none' ? undefined : 'unknown');
  });

  it('names the rows by their labels, joins a wrapped description, and moves with the arrows before Enter', async () => {
    const found = (await readQuestion('grok-1.0.116-question-long.ansi'))!;
    expect(found.title).toContain('needs it empty. How should the agent continue');
    expect(found.options.map(option => option.label)).toEqual(['Keep the files (Recommended)', 'Delete them', 'Stop']);
    expect(found.options[0].detail).toBe('Leave every file where it is and write the new output into a second directory next to it, which uses more disk space.');
    expect(keysFor(found, 2)).toEqual(['Down', 'Down', 'Enter']);
  });
});

const read = async (name: string, {styles = true, edit = (rows: readonly string[]) => rows} = {}) => {
  // The narrow capture is a 60 column pane, the others 120.
  const {rows, styled} = screenOf(await styledScreen(`grok-1.0.116-rewind${name}.ansi`, name === '-narrow' ? 60 : 120), styles);
  return readDialog('Grok Build', edit(rows), styled);
};

describe('Grok Build rewind', () => {
  it.each(fixtures.filter(entry => entry.agent === 'Grok Build' && isStyled(entry) && entry.file.includes('-rewind')))('reads $file as the model the registry expects', async entry => {
    const found = await read(entry.file.replace(/^grok-1\.0\.116-rewind|\.ansi$/g, ''));
    expect(found).toEqual(entry.kind === 'choice' ? expect.objectContaining({kind: 'choice', id: entry.id, danger: entry.danger, selected: entry.selected}) : undefined);
    if (entry.kind === 'choice') expect(found!.options).toHaveLength(entry.options);
  });
  it('lists the turns on screen, finds the highlight by its colour and moves to one with arrows', async () => {
    const list = (await read(''))!, moved = (await read('-moved'))!;
    expect(list.title).toBe('Rewind to which turn?');
    expect(list.options.slice(0, 2).map(option => option.label)).toEqual(['a very long prompt that will certainly not fit in a narro...', 'turn number 16 of the long list']);
    expect([list.selected, moved.selected]).toEqual([0, 1]);
    expect(moved.signature).toBe(list.signature);
    expect(keysFor(list, 2)).toEqual(['Down', 'Down', 'Enter']);
    expect(list.cancel).toBe(true);
  });
  it('offers the confirmation, with a second tap to stop being asked', async () => {
    const confirm = (await read('-confirm'))!;
    expect(confirm.title).toBe('Rewind conversation to “turn number 16 of the long list”?');
    expect(confirm.options.map(option => [option.label, option.danger])).toEqual([['Yes', 'none'], ["Yes, and don't ask again", 'caution'], ['No', 'none']]);
    expect((await read('-confirm-moved', {styles: false}))!.selected).toBe(1);
  });
  it('reads no options without the colours or from a panel it does not know, and nothing under the message box', async () => {
    expect((await read('', {styles: false}))!.kind).toBe('unknown');
    expect((await read('-confirm', {edit: rows => rows.map(row => row.replace('n (○) No', 'what is this'))}))!.kind).toBe('unknown');
    expect(await read('-idle')).toBeUndefined();
    expect(await read('', {edit: rows => [...rows, '  ╭────╮', '  │ ❯  │', '  ╰────╯']})).toBeUndefined();
  });
});
