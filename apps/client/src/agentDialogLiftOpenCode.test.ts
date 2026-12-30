// @vitest-environment jsdom
import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {liftOpenCodeDialog} from './agentDialogLiftOpenCode';
import {keysFor, readDialog} from './agentDialogModel';
import {fixtures, isStyled} from './test/agentDialogFixtures';
import {screenOf, styledScreen} from './test/openCodeScreens';

/** OpenCode 2.3.2 screens (tmux `capture-pane -e`) replayed into the xterm.js backend and read the way the Agent view reads them. */
const read = async (name: string, styles = true) => {const {rows, styled} = screenOf(await styledScreen(name), styles); return readDialog('OpenCode', rows, styled);};
const styledEntries = fixtures.filter(entry => entry.agent === 'OpenCode' && isStyled(entry));

describe('OpenCode modals and question prompt read from cell attributes', () => {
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

  it('reads a question with its rows, the text field row left in the terminal, and the answers of several before they are sent', async () => {
    const found = (await read('opencode-2.6.7-question.ansi'))!;
    expect(found).toMatchObject({title: 'Questions', body: ['Which database should the importer use?'], cancel: true});
    expect(found.options.map(option => [option.label, option.detail])).toEqual([['SQLite', 'One file on disk, no server to run'], ['Postgres', 'A server with concurrent writers'], ['Keep JSON files', 'No change']]);
    expect((await read('opencode-2.6.7-question-narrow-moved.ansi'))!.options[1]).toMatchObject({label: 'Postgres', detail: 'A server with concurrent writers'});
    expect((await read('opencode-2.6.7-question-tabs-answered-moved.ansi'))!.options.map(option => option.label)).toEqual(['Keep', 'Delete']);
    expect(await read('opencode-2.6.7-question-tabs-review.ansi')).toMatchObject({body: ['Database: SQLite', 'Old files: Delete'], options: [{label: 'Submit'}]});
  });

  // The host compares the card's rows with `capture-pane -p` before each key: the same moment, read without styles.
  it('reads rows of the question that the plain capture of the pane holds', async () => {
    const found = (await read('opencode-2.6.7-question.ansi'))!;
    const plain = readFileSync('src/test/agentDialogs/opencode-2.6.7-question.txt', 'utf8').split('\n').map(row => row.trimEnd()).join('\n');
    expect(plain.split(found.rows.join('\n'))).toHaveLength(2);
  });
});

describe('OpenCode 2.6.7 rewind modals, whose search box is in the title row', () => {
  it('names the prompts of /timeline newest first, at 100 and 46 columns', async () => {
    for (const [name, cols] of [['timeline', 100], ['timeline-narrow', 46]] as const) {
      const {rows, styled} = screenOf(await styledScreen(`opencode-2.6.7-${name}.ansi`, cols));
      const found = readDialog('OpenCode', rows, styled)!;
      expect(found.title).toBe('Timeline');
      expect(found.options.map(option => option.label)).toEqual(['third prompt charlie', 'please change the file', 'first prompt alpha']);
    }
  });

  it('marks Revert, which restores files, as a choice that takes one more tap', async () => {
    const found = (await read('opencode-2.6.7-message-actions.ansi'))!;
    expect(found.options.map(option => [option.label, option.danger])).toEqual([['Jump to', 'none'], ['Revert', 'caution'], ['Copy', 'none'], ['Fork', 'none']]);
    expect(found.options[1].detail).toBe('undo messages and file changes');
  });

  it('gives the host a block of three rows with text for a list of one prompt', () => {
    const panel = 'rgb(20,20,20)', run = (text: string, background = panel) => [{text, background, bold: false}];
    const styled = [run('  earlier reply', ''), run(''.padEnd(30)), run('    Search timeline        esc'), run(''.padEnd(30)),
      [{text: '┃', background: panel, bold: false}, {text: '   only prompt   12:00 PM', background: 'rgb(35,52,75)', bold: false}]];
    const found = liftOpenCodeDialog(styled.map(row => row.map(cell => cell.text).join('')), styled);
    expect(found).toMatchObject({kind: 'dialog', dialog: {options: [{label: 'only prompt'}], highlighted: 0}});
    expect(found.kind === 'dialog' && found.dialog.rows.filter(row => row.trim()).length).toBe(3);
  });
});
