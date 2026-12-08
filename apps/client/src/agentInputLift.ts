import {liftDialog, rule, type Lift} from './agentDialogLift';
import {liftCodexDialog} from './agentDialogLiftCodex';

/** A read-only lift of the text in an agent's own input box, from the rows of the terminal screen.
 *
 * Fail closed: anything but one whole box between two rules (a dialog is open, no rule, a row that is not part of a box, wide
 * characters in a wrapped box, a box that is not the last thing drawn) is `unknown`, and the caller keeps what it has. The shapes were
 * captured from Claude Code 2.1.326 and Codex 0.174.0 in a real tmux pane (`src/test/agentDialogs/*-input-*.txt`). The caret is not on the
 * screen, so it is taken to be at the end. */
export type InputBox = Readonly<{kind: 'text'; text: string} | {kind: 'empty'} | {kind: 'unknown'}>;
const unknown: InputBox = {kind: 'unknown'};
const profiles: Readonly<Record<string, {mark: string; dialog: (screen: readonly string[]) => Lift; placeholder: RegExp}>> = {
  'Claude Code': {mark: '❯ ', dialog: liftDialog, placeholder: /^Try "/},
  Codex: {mark: '› ', dialog: liftCodexDialog, placeholder: /^(?:Ask Codex to do anything|Ask a follow-up question)$/},
};
/** Rows the agent may draw below the box: its mode line, a status line of the host, a warning. */
const belowBox = 3;
/** The row length (columns) of a printable-ASCII/Latin row is its string length; anything else could take two columns. */
const hidden = /\[(?:Pasted text|Pasted image|Image) #\d+/;
/** The top rule while a history entry is recalled with Up (`─── History 2/2 ───…`), and the hint Claude Code draws for a long box. */
const historyRule = /^─{3} History \d+\/\d+ ─{20,}$/;
const editorHint = /\s*ctrl\+g to edit in\b.*$/;
const narrow = /^[ -ɏ]*$/;

export function liftInputBox(agent: string, screen: readonly string[]): InputBox {
  const profile = profiles[agent];
  if (!profile) return unknown;
  // Claude Code draws a no-break space after its prompt mark.
  const lines = screen.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  const rules = lines.flatMap((line, index) => rule.test(line.trim()) || historyRule.test(line.trim()) ? [index] : []);
  const [top, bottom] = rules.slice(-2);
  // The editor hint on the status row under a multi-line box is not a dialog footer (a dialog has no rule under its rows).
  if (profile.dialog(screen.map((line, index) => index > bottom ? line.replace(editorHint, '') : line)).kind !== 'none') return unknown;
  if (rules.length < 2 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return unknown;
  const rows = lines.slice(top + 1, bottom);
  // A paste or an image the box shows as a token (`[Pasted text #1 +20 lines]`) hides its text: it is not the text a person typed.
  if (rows.some(row => hidden.test(row))) return unknown;
  if (!rows.length || !rows[0].startsWith(profile.mark) || rows.slice(1).some(row => !row.startsWith('  ') && row !== '')) return unknown;
  const parts = rows.map(row => row.slice(2));
  if (parts.length === 1) return !parts[0] || profile.placeholder.test(parts[0]) ? {kind: 'empty'} : {kind: 'text', text: parts[0]};
  if (!parts.every(part => narrow.test(part))) return unknown;
  // A row that the next word would not have fitted on was wrapped by the box, and the wrap took one space; any other break is a new line.
  const width = lines[bottom].length;
  const text = parts.reduce((joined, part, index) => index === 0 ? part
    : `${joined}${rows[index - 1].length + 1 + (part.split(' ')[0]?.length ?? 0) > width ? ' ' : '\n'}${part}`, '');
  return {kind: 'text', text};
}
