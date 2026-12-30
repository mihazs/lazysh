import {clip, lastWhere, none, unliftable, type Lift} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

/** The two panels of Grok Build 1.0.116's `/rewind` (`src/test/agentDialogs/grok-1.0.116-rewind*.ansi.txt`): the list of turns and the confirmation. Each is a run of rows behind `┃` in the
 * message box's place. The list marks its highlighted turn by background colour alone, so it needs the styled rows; the confirmation marks it with `●`. No other Grok dialog is read: any other
 * screen is `none`, and a rewind panel of another shape is `unliftable`. This version rewinds the conversation only, so there is no code restore to choose.
 * shortcut: only the turns on screen are listed (Grok draws no mark for the ones scrolled out), so older ones stay in the terminal; upgrade when a version tells them. */
const panel = /^ {2}┃/, turn = /^· (\S.*)$/, choice = /^[yan] \(([●○])\) (\S.*)$/;
const turns = 40;

/** The background of the cell at `column` of a styled row. */
const background = (runs: readonly StyledRun[] | undefined, column: number) => runs?.flatMap(run => Array<string>(run.text.length).fill(run.background))[column];

export function liftGrokDialog(screen: readonly string[], styled?: readonly (readonly StyledRun[])[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  const bottom = lastWhere(lines, line => panel.test(line));
  // The panel takes the message box's place, over Grok's key hints and a multiplexer's status row.
  if (bottom < 0 || lines.slice(bottom + 1).some(line => /^ {2}[╭│╰]/.test(line)) || lines.slice(bottom + 1).filter(Boolean).length > 3) return none;
  const top = lastWhere(lines, (line, index) => index < bottom && !panel.test(line)) + 1;
  const rows = lines.slice(top, bottom + 1).flatMap((line, index) => line.slice(3).trim() ? [{text: line.slice(3).trim(), at: top + index, column: line.length - line.slice(3).trimStart().length}] : []);
  const [head, ...items] = rows;
  const list = head?.text === 'Rewind to which turn?';
  if (!list && !/^Rewind conversation to “.*”\?$/.test(head?.text ?? '')) return none;
  const found = items.map(item => (list ? turn : choice).exec(item.text));
  if (!items.length || items.length > turns || found.some(match => !match)) return unliftable;
  const colour = background(styled?.[head.at], head.column);
  const marked = items.flatMap((item, index) => (list ? colour !== undefined && background(styled?.[item.at], item.column) !== colour : found[index]![1] === '●') ? [index] : []);
  if (marked.length !== 1) return unliftable;
  // Turning the confirmation off is kept for every later rewind, so it takes its own tap.
  const options = found.map(match => ({label: clip(match![list ? 1 : 2]), ...match![0].includes('don\'t ask again') ? {remember: true as const} : {}}));
  const title = clip(head.text);
  return {kind: 'dialog', dialog: Object.freeze({title, body: [], options: Object.freeze(options), highlighted: marked[0], hint: [], signature: JSON.stringify([title, options]), rows: Object.freeze(lines.slice(top, bottom + 1))})};
}
