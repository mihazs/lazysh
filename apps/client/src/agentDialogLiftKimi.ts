import {clip, lastWhere, none, type Lift} from './agentDialogLift';

/** Kimi Code's `/undo` picker (2.6.3, `src/test/agentDialogs/kimi-code-2.6.3-undo-*.txt`): a rule, `Select messages to undo`, the key hint, up to five
 * one-line prompts with `❯` before the highlighted one, and a closing rule. Enter undoes from that prompt on and puts it back in Kimi's input box.
 * It restores no files. Any other screen is `none`: this profile reads nothing else of Kimi Code. */
export function liftKimiDialog(screen: readonly string[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  const title = lastWhere(lines, line => line.trim() === 'Select messages to undo');
  if (title < 1 || !/^─{20,}$/.test(lines[title - 1].trim()) || !lines[title + 1]?.trim().startsWith('↑↓ navigate') || lines[title + 2] !== '') return none;
  const options: {label: string}[] = [];
  let at = title + 3, highlighted = -1;
  for (let row; (row = /^ {3}([❯ ]) (\S.*)$/.exec(lines[at] ?? '')); at++) {
    if (row[1] === '❯') highlighted = options.length;
    options.push({label: clip(row[2])});
  }
  // The closing rule, then only the status rows: anything else is an older picker left in the scrollback.
  if (highlighted < 0 || lines[at] !== '' || !/^─{20,}$/.test(lines[at + 1]?.trim() ?? '') || lines.slice(at + 2).filter(Boolean).length > 3) return none;
  const heading = lines[title].trim(), hint = [lines[title + 1].trim()];
  return {kind: 'dialog', dialog: Object.freeze({title: heading, body: [], options: Object.freeze(options), highlighted, hint,
    // No marker says whether more prompts exist: a full list can scroll, and the window keeps the highlight in its middle away from either end.
    ...options.length === 5 && {listScroll: {previous: highlighted >= 2, next: highlighted <= 2}},
    signature: JSON.stringify([heading, options]), rows: Object.freeze(lines.slice(title, at + 2))})};
}

/** The rows of Kimi Code's empty input box at the foot of the screen, which `/undo` is typed into; `draft` when it holds text, `other` when there is no box. */
export function readKimiBox(screen: readonly string[]): readonly string[] | 'draft' | 'other' {
  const lines = screen.map(line => line.trimEnd());
  const bottom = lastWhere(lines, line => /^╰─+╯$/.test(line.trim()));
  if (bottom < 2 || lines.slice(bottom + 1).filter(Boolean).length > 3) return 'other';
  const top = lastWhere(lines, (line, index) => index < bottom && /^╭─+╮$/.test(line.trim()));
  const inside = top < 0 ? [] : lines.slice(top + 1, bottom).map(line => line.trim());
  if (!inside[0]?.startsWith('│ >')) return 'other';
  return inside.length === 1 && /^│ >\s*│$/.test(inside[0]) ? lines.slice(top, bottom + 1) : 'draft';
}
