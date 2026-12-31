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

/** Kimi Code's input box as the last thing on the screen, only its status rows under it: the block the host compares before a key, and the draft in it.
 * `text` is `undefined` for a draft the box folds into a `[paste #1 +11 lines]` token. A box scrolled past its rows or in shell mode (`!`) has another
 * border and is not read at all. Text wraps at the box's columns less its margins (2.6.3); a row the next word would not have fitted on reads as wrapped. */
export function readKimiBox(screen: readonly string[]): Readonly<{rows: readonly string[]; text: string | undefined}> | undefined {
  const lines = screen.map(line => line.trimEnd());
  const bottom = lastWhere(lines, line => /^╰─+╯$/.test(line.trim()));
  if (bottom < 0 || lines.slice(bottom + 1).filter(Boolean).length > 3) return;
  const top = lastWhere(lines, (line, index) => index < bottom && /^╭─+╮$/.test(line.trim()));
  const inside = top < 0 ? [] : lines.slice(top + 1, bottom).map(line => line.trim());
  if (!inside.length || !inside.every((row, index) => row.startsWith(index ? '│  ' : '│ >') && row.endsWith('│'))) return;
  const parts = inside.map(row => row.slice(4, -1).trimEnd()), width = lines[bottom].trim().length - 8;
  const text = parts.reduce((joined, part, index) => {
    if (!index) return part;
    const last = parts[index - 1], fill = last.length + 1 + part.split(' ')[0].length + (part.includes(' ') ? 1 : 0);
    // A word longer than the box is split with nothing between its parts.
    // shortcut: a word that exactly fills its row looks the same; the composer shows this reading before anything is written from it.
    return joined + (last.length === width && !last.includes(' ') ? '' : fill > width ? ' ' : '\n') + part;
  }, '').replace(/\n+$/, '');
  return {rows: lines.slice(top, bottom + 1), text: /\[paste #\d+ (?:\+\d+ lines|\d+ chars)\]/.test(text) ? undefined : text};
}
