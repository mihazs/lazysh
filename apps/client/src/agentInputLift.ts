import {liftDialog, rule, type Lift} from './agentDialogLift';
import {liftCodexDialog} from './agentDialogLiftCodex';
import type {ScreenSource} from './AgentPickerDock';

/** A read-only lift of the text in an agent's own input box, from the rows of the terminal screen.
 *
 * Fail closed: anything but one whole box between two rules (a dialog is open, no rule, a row that is not part of a box, wide
 * characters in a wrapped box, a box that is not the last thing drawn) is `unknown`, and the caller keeps what it has. The shapes were
 * captured from Claude Code 2.1.326, Codex 0.174.0 and OpenCode 2.3.2 in a real tmux pane (`src/test/agentDialogs/*-input-*.txt`). The caret
 * is not in the rows: it is the terminal cursor, taken when the caller passes it (`caret`, an offset in `text`), else the caller takes it to be at the end. */
export type InputBox = Readonly<{kind: 'text'; text: string; caret?: number; history?: true} | {kind: 'empty'} | {kind: 'unknown'}>;
/** The terminal cursor cell on the screen the rows were read from: Claude Code, Codex and OpenCode park it on the caret of their box. */
export type Cursor = Readonly<{x: number; y: number}>;
const unknown: InputBox = {kind: 'unknown'};
const profiles: Readonly<Record<string, {mark: string; dialog: (screen: readonly string[]) => Lift; placeholder: RegExp; suggests?: true}>> = {
  'Claude Code': {mark: '❯ ', dialog: liftDialog, placeholder: /^Try "/, suggests: true},
  Codex: {mark: '› ', dialog: liftCodexDialog, placeholder: /^(?:Ask Codex to do anything|Ask a follow-up question)$/},
};
/** Rows the agent may draw below the box: its mode line, a status line of the host, a warning. */
const belowBox = 3;
/** The row length (columns) of a printable-ASCII/Latin row is its string length; anything else could take two columns. */
const hidden = /\[(?:Pasted text|Pasted image|Image) #\d+|\[Pasted ~\d+ lines\]/;
/** The top rule while a history entry is recalled with Up (`─── History 2/2 ───…`), and the hint Claude Code draws for a long box. */
const historyRule = /^─{3} History \d+\/\d+ ─{20,}$/;
const editorHint = /\s*ctrl\+g to edit in\b.*$/;
const narrow = /^[ -ɏ]*$/;

/** The cursor on a row of the box is the caret, a column per character (a row of wide characters is not read). `row` is the cursor row less the box's first text row, `column` its column less the text's first. */
const caretAt = (parts: readonly string[], starts: readonly number[], row: number, column: number) =>
  row >= 0 && row < parts.length && column >= 0 && narrow.test(parts[row]) ? starts[row] + Math.min(column, parts[row].length) : undefined;
const withCaret = (text: string, caret?: number): InputBox => caret === undefined ? {kind: 'text', text} : {kind: 'text', text, caret};

/** A row the next word would not have fitted on was wrapped by the box, and the wrap took one space; any other break is a new line. */
const joinRows = (parts: readonly string[], lengths: readonly number[], width: number) => {
  let text = '';
  const starts = parts.map((part, index) => {
    if (index > 0) text += lengths[index - 1] + 1 + (part.split(' ')[0]?.length ?? 0) > width ? ' ' : '\n';
    const start = text.length;
    text += part;
    return start;
  });
  return {text, starts};
};
/** OpenCode 2.3.2 draws its box as the last run of `┃` rows above a `╹▀▀▀` row: a blank row, the text rows (at least one), a blank row and the
 * agent and model row (`Build · Big Pickle OpenCode`). The slash list is rows above it that also end in `┃`. A row holds as many columns as the `╹▀▀▀`
 * row has less two (measured on the session box and the narrower start screen box). Its placeholder shows on the start screen only. */
function liftOpenCodeBox(screen: readonly string[], cursor?: Cursor): InputBox {
  const lines = screen.map(line => line.trimEnd());
  const bottom = lines.flatMap((line, index) => /^ *╹▀{10,}$/.test(line) ? [index] : []).at(-1) ?? -1;
  if (bottom < 0 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return unknown;
  const margin = lines[bottom].indexOf('╹'), bar = `${' '.repeat(margin)}┃`;
  let top = bottom;
  while (top > 0 && lines[top - 1].startsWith(bar) && (lines[top - 1].length === bar.length || !lines[top - 1].endsWith('┃'))) top--;
  const rows = lines.slice(top, bottom).map(row => row.slice(margin));
  const [first, ...rest] = rows, mode = rest.pop();
  if (rows.length < 4 || first !== '┃' || rest.pop() !== '┃' || !/^┃ {2}[^ ·][^·]* · \S/.test(mode ?? '') || rest.some(row => row !== '┃' && !row.startsWith('┃  '))) return unknown;
  if (rest.some(row => hidden.test(row))) return unknown;
  const parts = rest.map(row => row.slice(3));
  while (parts.at(-1) === '') parts.pop();
  if (!parts.length || parts.length === 1 && /^Ask anything…(?: ".*")?$/.test(parts[0])) return {kind: 'empty'};
  if (parts.length > 1 && !parts.every(part => narrow.test(part))) return unknown;
  const {text, starts} = joinRows(parts, rest.map(row => row.length), lines[bottom].length - margin - 2);
  return withCaret(text, cursor && caretAt(parts, starts, cursor.y - top - 1, cursor.x - margin - 3));
}

/** What the box holds, and the next prompt the agent suggests when the box is empty and it draws one in faint text (a suggestion is not typed text: the box is `empty`). */
export type BoxReading = Readonly<{box: InputBox; suggestion?: string}>;
export const liftInputBox = (agent: string, screen: readonly string[], cursor?: Cursor): InputBox => readInputBox(agent, screen, undefined, cursor).box;

/** `faint` says per screen row whether its text after the prompt mark is all faint (`TerminalAdapter.readFaintRows`); without it a suggestion reads as typed text. */
export function readInputBox(agent: string, screen: readonly string[], faint?: readonly boolean[], cursor?: Cursor): BoxReading {
  if (agent === 'OpenCode') return {box: liftOpenCodeBox(screen, cursor)};
  const profile = profiles[agent];
  if (!profile) return {box: unknown};
  // Claude Code draws a no-break space after its prompt mark.
  const lines = screen.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  const rules = lines.flatMap((line, index) => rule.test(line.trim()) || historyRule.test(line.trim()) ? [index] : []);
  const [top, bottom] = rules.slice(-2);
  // The editor hint on the status row under a multi-line box is not a dialog footer (a dialog has no rule under its rows).
  if (profile.dialog(screen.map((line, index) => index > bottom ? line.replace(editorHint, '') : line)).kind !== 'none') return {box: unknown};
  if (rules.length < 2 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return {box: unknown};
  const rows = lines.slice(top + 1, bottom);
  // A paste or an image the box shows as a token (`[Pasted text #1 +20 lines]`) hides its text: it is not the text a person typed.
  if (rows.some(row => hidden.test(row))) return {box: unknown};
  // An empty box is the bare mark: its trailing space is not on the screen.
  if (!rows.length || !(rows[0].startsWith(profile.mark) || rows[0] === profile.mark.trimEnd()) || rows.slice(1).some(row => !row.startsWith('  ') && row !== '')) return {box: unknown};
  const parts = rows.map(row => row.slice(2));
  // Claude Code draws its suggested next prompt in the box in faint text, as the text of a draft would look but for that.
  const reading = (text: string, caret?: number): BoxReading => profile.suggests && faint && rows.every((_, index) => faint[top + 1 + index]) ? {box: {kind: 'empty'}, suggestion: text} : {box: {kind: 'text', text, ...caret !== undefined && {caret}, ...historyRule.test(lines[top].trim()) && {history: true as const}}};
  if (parts.length === 1 && (!parts[0] || profile.placeholder.test(parts[0]))) return {box: {kind: 'empty'}};
  if (parts.length > 1 && !parts.every(part => narrow.test(part))) return {box: unknown};
  const {text, starts} = joinRows(parts, rows.map(row => row.length), lines[bottom].length);
  return reading(text, cursor && caretAt(parts, starts, cursor.y - top - 1, cursor.x - 2));
}

/** The agent's input box on the live screen of `screen`, read with the faint cells where the backend has them: the one way to read the box, so a suggestion is never taken for typed text. */
export function readScreenBox(screen: ScreenSource, agent: string): BoxReading {
  const {length, rows} = screen.viewport(), first = length - rows;
  return readInputBox(agent, screen.readRows?.(first, rows) ?? [], screen.readFaintRows?.(first, rows, {start: profiles[agent]?.mark.length ?? 0, end: 1 << 20}), screen.cursor?.());
}
