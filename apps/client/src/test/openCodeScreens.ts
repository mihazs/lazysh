import {readFileSync} from 'node:fs';
import {fixtureAdapter} from '../xterm/fixtureAdapter';
import {readDialog, type DialogAgent} from '../agentDialogModel';
import type {ScreenSource} from '../AgentPickerDock';

/** A styled screen of OpenCode (`src/test/agentDialogs/NAME.txt`, named `….ansi`, tmux `capture-pane -e`, 100 columns) replayed into the xterm.js backend, as the Agent view reads it. Needs the jsdom environment. */
export const styledScreen = async (name: string, cols = 100, edit = (text: string) => text): Promise<ScreenSource> => {
  const rows = edit(readFileSync(`src/test/agentDialogs/${name}.txt`, 'utf8')).replace(/\n$/, '').split('\n');
  return fixtureAdapter({id: name, cols, rows: rows.length, scrollback: 0, write: rows.join('\r\n')});
};
/** What the dialog lift is given: the rows of the live screen, and their styles when the backend reads them. */
export const screenOf = (source: ScreenSource, styles = true) => {
  const {length, rows} = source.viewport(), first = length - rows;
  return {rows: source.readRows!(first, rows), styled: styles ? source.readStyledRows?.(first, rows, true) : undefined};
};
/** A recorded styled screen read the way the Agent view reads it; without `styles` as a backend with no cell styles does. */
export const readStyled = async (agent: DialogAgent, name: string, styles = true, cols = 100) => {
  const {rows, styled} = screenOf(await styledScreen(name, cols), styles);
  return readDialog(agent, rows, styled);
};
