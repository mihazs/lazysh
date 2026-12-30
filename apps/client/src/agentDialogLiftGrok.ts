import {lastWhere, limits, none, unliftable, type Lift} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

/** A read-only lift of the `ask_user_question` panel of Grok Build, captured from 1.0.116 in a real tmux pane (`src/test/agentDialogs/grok-1.0.116-*`).
 *
 * The panel is a block of rows behind a `┃` gutter: the question, the numbered rows, a `Type your answer here` row and a footer that says what Enter does.
 * The row the arrows are on is marked by its background alone, so it is read from the styled rows; a backend without styles gets `unliftable`, never a guess.
 * A list taller than its window draws a scrollbar (reverse video cells) and is `unliftable`, as are check boxes, previews, a typed answer and a clipped question.
 * The permission prompt of Grok Build is not read: its footer does not say what Enter does. */
const footerRow = /^\s*┃\s+(?:\[\d+\/\d+\] )?↑\/↓ .*\sEnter:(\w+)$/;
const optionRow = /^ {2}([1-9a-y]) \([○●]\) (\S.*)$/;
const typeRow = /^ {2}z \([○●]\) /;
/** The row keys in order; `z` is the typed answer. */
const rowKeys = '123456789abcdefghijklmnopqrstuvwxy';

/** The background of the cell at `column` (the gutter and the row keys are single-width, so a character is a cell there). */
const background = (runs: readonly StyledRun[], column: number) => {
  let end = 0;
  return runs.find(run => (end += run.text.length) > column)?.background;
};

export function liftGrokDialog(screen: readonly string[], styled?: readonly (readonly StyledRun[])[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  const footer = lastWhere(lines, line => footerRow.test(line));
  if (footer < 0) return none;
  // `Enter:edit`: the keyboard is in the typed answer.
  if (!['select', 'submit'].includes(footerRow.exec(lines[footer])![1])) return unliftable;
  // Under a live panel: the keys bar, then at most a multiplexer's status row.
  const below = lines.slice(footer + 1).filter(line => line.trim() && line.trim() !== '┃');
  if (!below[0]?.trim().startsWith('Tab:') || below.length > 2) return none;
  const gutter = lines[footer].indexOf('┃');
  let top = footer;
  while (top > 0 && lines[top - 1].indexOf('┃') === gutter) top--;
  const content = lines.slice(top, footer).map(line => line.slice(gutter + 1));
  const first = content.findIndex(row => optionRow.exec(row)?.[1] === '1'), typed = lastWhere(content, row => typeRow.test(row));
  if (first < 0 || typed < first || content.slice(typed + 1).some(row => row.trim())) return unliftable;
  const question = content.slice(0, first).join('\n').trim();
  // A second block above the rows is a preview, which changes as the highlight moves; `+N lines` is a question cut short.
  if (!question || /\n\s*\n|… \+\d+ lines/.test(question)) return unliftable;
  const title = question.split('\n').map(row => row.trim()).join(' ');
  const options: {label: string; detail?: string}[] = [], at: number[] = [];
  for (let index = first; index < typed; index++) {
    const row = optionRow.exec(content[index]), last = options.at(-1);
    if (row) {
      if (row[1] !== rowKeys[options.length]) return unliftable;
      const [label, ...detail] = row[2].split(/ {2,}/);
      options.push({label, ...detail.length ? {detail: detail.join(' ')} : {}});
      at.push(top + index);
    } else if (last && /^ {5,}\S/.test(content[index])) {
      last.detail = [last.detail, content[index].trim()].filter(Boolean).join(' ');
    } else return unliftable;
  }
  if (!styled || title.length > limits.text || styled.slice(top, footer + 1).some(runs => runs.some(run => run.inverse))) return unliftable;
  // The highlighted row's key sits on another background than the gutter of its row.
  const picked = [...at, top + typed].filter(index => background(styled[index], gutter + 3) !== background(styled[index], gutter));
  const highlighted = picked.length === 1 ? at.indexOf(picked[0]) : -1;
  if (highlighted < 0) return unliftable;
  const hint = [lines[footer].slice(gutter + 1).trim().replace(/\s{2,}/g, ' · ')];
  // Esc leaves the panel for the scrollback and does not dismiss the question, so the card offers no Cancel.
  return {kind: 'dialog', dialog: Object.freeze({title, body: [], options: Object.freeze(options), highlighted, hint, noCancel: true as const,
    signature: JSON.stringify([title, options, hint]), rows: Object.freeze(lines.slice(top, footer + 1))})};
}
