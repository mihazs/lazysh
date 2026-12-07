import {liftDialog, rule, type Lift} from './agentDialogLift';
import {liftCodexDialog} from './agentDialogLiftCodex';
import type {ScreenSource} from './AgentPickerDock';

/** A read-only lift of the text in an agent's own input box, from the rows of the terminal screen.
 *
 * Fail closed: anything but one whole box between two rules (a dialog is open, no rule, a row that is not part of a box, wide
 * characters in a wrapped box, a box that is not the last thing drawn) is `unknown`, and the caller keeps what it has. The shapes were
 * captured from Claude Code 2.1.326 and Codex 0.174.0 in a real tmux pane (`src/test/agentDialogs/*-input-*.txt`). The caret is not on the
 * screen, so it is taken to be at the end. */
export type InputBox = Readonly<{kind: 'text'; text: string} | {kind: 'empty'} | {kind: 'unknown'}>;
const unknown: InputBox = {kind: 'unknown'};
const profiles: Readonly<Record<string, {mark: string; dialog: (screen: readonly string[]) => Lift; placeholder: RegExp; suggests?: true}>> = {
  'Claude Code': {mark: '❯ ', dialog: liftDialog, placeholder: /^Try "/, suggests: true},
  Codex: {mark: '› ', dialog: liftCodexDialog, placeholder: /^(?:Ask Codex to do anything|Ask a follow-up question)$/},
};
/** Rows the agent may draw below the box: its mode line, a status line of the host, a warning. */
const belowBox = 3;
/** The row length (columns) of a printable-ASCII/Latin row is its string length; anything else could take two columns. */
const hidden = /\[(?:Pasted text|Pasted image|Image) #\d+/;
const narrow = /^[ -ɏ]*$/;

/** What the box holds, and the next prompt the agent suggests when the box is empty and it draws one in faint text (a suggestion is not typed text: the box is `empty`). */
export type BoxReading = Readonly<{box: InputBox; suggestion?: string}>;
export const liftInputBox = (agent: string, screen: readonly string[], faint?: readonly boolean[]): InputBox => readInputBox(agent, screen, faint).box;

/** `faint` says per screen row whether its text after the prompt mark is all faint (`TerminalAdapter.readFaintRows`); without it a suggestion reads as typed text. */
export function readInputBox(agent: string, screen: readonly string[], faint?: readonly boolean[]): BoxReading {
  const profile = profiles[agent];
  if (!profile || profile.dialog(screen).kind !== 'none') return {box: unknown};
  // Claude Code draws a no-break space after its prompt mark.
  const lines = screen.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  const rules = lines.flatMap((line, index) => rule.test(line.trim()) ? [index] : []);
  const [top, bottom] = rules.slice(-2);
  if (rules.length < 2 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return {box: unknown};
  const rows = lines.slice(top + 1, bottom);
  // A paste or an image the box shows as a token (`[Pasted text #1 +20 lines]`) hides its text: it is not the text a person typed.
  if (rows.some(row => hidden.test(row))) return {box: unknown};
  if (!rows.length || !rows[0].startsWith(profile.mark) || rows.slice(1).some(row => !row.startsWith('  ') && row !== '')) return {box: unknown};
  const parts = rows.map(row => row.slice(2));
  // Claude Code draws its suggested next prompt in the box in faint text, as the text of a draft would look but for that.
  const reading = (text: string): BoxReading => profile.suggests && faint && rows.every((_, index) => faint[top + 1 + index]) ? {box: {kind: 'empty'}, suggestion: text} : {box: {kind: 'text', text}};
  if (parts.length === 1) return !parts[0] || profile.placeholder.test(parts[0]) ? {box: {kind: 'empty'}} : reading(parts[0]);
  if (!parts.every(part => narrow.test(part))) return {box: unknown};
  // A row that the next word would not have fitted on was wrapped by the box, and the wrap took one space; any other break is a new line.
  const width = lines[bottom].length;
  const text = parts.reduce((joined, part, index) => index === 0 ? part
    : `${joined}${rows[index - 1].length + 1 + (part.split(' ')[0]?.length ?? 0) > width ? ' ' : '\n'}${part}`, '');
  return reading(text);
}

/** The agent's input box on the live screen of `screen`, read with the faint cells where the backend has them: the one way to read the box, so a suggestion is never taken for typed text. */
export function readScreenBox(screen: ScreenSource, agent: string): BoxReading {
  const {length, rows} = screen.viewport(), first = length - rows;
  return readInputBox(agent, screen.readRows?.(first, rows) ?? [], screen.readFaintRows?.(first, rows, {start: profiles[agent]?.mark.length ?? 0, end: 1 << 20}));
}
