import {liftDialog, rule, type Lift} from './agentDialogLift';
import {liftCodexDialog} from './agentDialogLiftCodex';

/** A read-only lift of the text in an agent's own input box, from the rows of the terminal screen.
 *
 * Fail closed: anything but one whole box between two rules (a dialog is open, no rule, a row that is not part of a box, wide
 * characters in a wrapped box, a box that is not the last thing drawn) is `unknown`, and the caller keeps what it has. The shapes were
 * captured from Claude Code 2.1.326 and Codex 0.174.0 in a real tmux pane (`src/test/agentDialogs/*-input-*.txt`). The caret is not in the
 * rows: it is the terminal cursor, taken when the caller passes it (`caret`, an offset in `text`), else the caller takes it to be at the end. */
export type InputBox = Readonly<{kind: 'text'; text: string; caret?: number} | {kind: 'empty'} | {kind: 'unknown'}>;
/** The terminal cursor cell on the screen the rows were read from: Claude Code and Codex park it on the caret of their box. */
export type Cursor = Readonly<{x: number; y: number}>;
const unknown: InputBox = {kind: 'unknown'};
const profiles: Readonly<Record<string, {mark: string; dialog: (screen: readonly string[]) => Lift; placeholder: RegExp}>> = {
  'Claude Code': {mark: '❯ ', dialog: liftDialog, placeholder: /^Try "/},
  Codex: {mark: '› ', dialog: liftCodexDialog, placeholder: /^(?:Ask Codex to do anything|Ask a follow-up question)$/},
};
/** Rows the agent may draw below the box: its mode line, a status line of the host, a warning. */
const belowBox = 3;
/** The row length (columns) of a printable-ASCII/Latin row is its string length; anything else could take two columns. */
const hidden = /\[(?:Pasted text|Pasted image|Image) #\d+/;
const narrow = /^[ -ɏ]*$/;

export function liftInputBox(agent: string, screen: readonly string[], cursor?: Cursor): InputBox {
  const profile = profiles[agent];
  if (!profile || profile.dialog(screen).kind !== 'none') return unknown;
  // Claude Code draws a no-break space after its prompt mark.
  const lines = screen.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  const rules = lines.flatMap((line, index) => rule.test(line.trim()) ? [index] : []);
  const [top, bottom] = rules.slice(-2);
  if (rules.length < 2 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return unknown;
  const rows = lines.slice(top + 1, bottom);
  // A paste or an image the box shows as a token (`[Pasted text #1 +20 lines]`) hides its text: it is not the text a person typed.
  if (rows.some(row => hidden.test(row))) return unknown;
  if (!rows.length || !rows[0].startsWith(profile.mark) || rows.slice(1).some(row => !row.startsWith('  ') && row !== '')) return unknown;
  const parts = rows.map(row => row.slice(2));
  if (parts.length === 1 && (!parts[0] || profile.placeholder.test(parts[0]))) return {kind: 'empty'};
  if (parts.length > 1 && !parts.every(part => narrow.test(part))) return unknown;
  // A row that the next word would not have fitted on was wrapped by the box, and the wrap took one space; any other break is a new line.
  const width = lines[bottom].length;
  let text = '';
  const starts = parts.map((part, index) => {
    if (index > 0) text += rows[index - 1].length + 1 + (part.split(' ')[0]?.length ?? 0) > width ? ' ' : '\n';
    const start = text.length;
    text += part;
    return start;
  });
  // The cursor on a row of the box is the caret, a column per character (a row of wide characters is not read).
  const row = cursor ? cursor.y - top - 1 : -1;
  const caret = row >= 0 && row < parts.length && cursor!.x >= 2 && narrow.test(parts[row]) ? starts[row] + Math.min(cursor!.x - 2, parts[row].length) : undefined;
  return caret === undefined ? {kind: 'text', text} : {kind: 'text', text, caret};
}
