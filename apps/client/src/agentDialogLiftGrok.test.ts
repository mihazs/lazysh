// @vitest-environment jsdom
import {describe, expect, it} from 'vitest';
import {keysFor} from './agentDialogModel';
import {fixtures, isStyled} from './test/agentDialogFixtures';
import {readStyled} from './test/openCodeScreens';

/** Grok Build 1.0.116 screens (tmux `capture-pane -e`) replayed into the xterm.js backend and read the way the Agent view reads them. */
const read = (name: string, styles = true) => readStyled('Grok Build', name, styles, name.includes('narrow') ? 44 : 100);
const recorded = fixtures.filter(entry => entry.agent === 'Grok Build' && isStyled(entry));

describe('Grok Build question panel read from cell attributes', () => {
  it.each(recorded)('reads $file as the model the registry expects, and never a guess without the styles', async entry => {
    const found = await read(entry.file);
    expect(found?.kind).toBe(entry.kind === 'none' ? undefined : entry.kind);
    if (entry.kind === 'choice') {
      expect(found).toMatchObject({id: entry.id, danger: entry.danger, selected: entry.selected, cancel: false});
      expect(found?.options).toHaveLength(entry.options);
    }
    expect((await read(entry.file, false))?.kind).toBe(entry.kind === 'none' ? undefined : 'unknown');
  });

  it('names the rows by their labels, joins a wrapped description, and moves with the arrows before Enter', async () => {
    const found = (await read('grok-1.0.116-question-long.ansi'))!;
    expect(found.title).toContain('needs it empty. How should the agent continue');
    expect(found.options.map(option => option.label)).toEqual(['Keep the files (Recommended)', 'Delete them', 'Stop']);
    expect(found.options[0].detail).toBe('Leave every file where it is and write the new output into a second directory next to it, which uses more disk space.');
    expect(keysFor(found, 2)).toEqual(['Down', 'Down', 'Enter']);
  });
});
