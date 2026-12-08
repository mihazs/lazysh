/** A read-only lift of the list dialog Claude Code has open, from the rows of the terminal screen.
 *
 * Display only, and fail closed: a screen that is not one whole, simple list dialog (a second list, tabs, check boxes, a text
 * field, a footer this profile does not know, another agent's dialog) is `unliftable`, and the caller points to the terminal
 * instead of guessing. The shapes were captured from Claude Code 2.1.318 in a real tmux pane (`src/test/agentDialogs`). */
export type LiftedDialog = Readonly<{
  title: string;
  /** Text between the title and the options, such as the folder a trust prompt asks about. */
  body: readonly string[];
  /** `remember`: choosing it keeps a permission rule the agent will not ask about again, so a tap needs its own confirmation. */
  options: readonly Readonly<{label: string; detail?: string; remember?: true; /** Set by the dock from `agentDialogModel`: a choice that needs a second tap naming its consequence. */ danger?: 'caution' | 'dangerous'}>[];
  /** Which dialog the model names (`bypass-permissions`, `folder-trust`, ...), set by the dock with `danger`. */ id?: string;
  /** The option the TUI highlights now. */
  highlighted: number;
  /** What the dialog says about its keys, the footer last. */
  hint: readonly string[];
  /** Esc does nothing useful here (it interrupts the agent's turn in a Codex question, and a first-run page has nowhere to go back to), so the card offers no Cancel. */
  noCancel?: true;
  /** More rows exist than the list shows (Codex draws `↑` and `↓` rows around a window of its list): the card says the rest are in the terminal. */
  more?: true;
  /** Same title, body, options and footer: the dialog a person saw is the dialog an answer is sent to. */
  signature: string;
  /** The dialog's own rows, from its text down to its footer, as the screen drew them: what the host compares the pane with before a key. */
  rows: readonly string[];
}>;
/** `none`: no dialog footer on the screen. `unliftable`: a dialog is open that this profile cannot read exactly. */
export type Lift = Readonly<{kind: 'none' | 'unliftable'} | {kind: 'dialog'; dialog: LiftedDialog}>;
export const none: Lift = {kind: 'none'}, unliftable: Lift = {kind: 'unliftable'};

/** The Claude Code 2.1.x profile is data: Esc leaves the dialog, and one of these footers says Enter takes the highlighted row. */
export const escape = /\bEsc to (?:cancel|close|go back|dismiss|clear|reject all)\b|\bctrl\+g to edit in\b/i;
const editorHint = /\bctrl\+g to edit in\b/g;
const enterTakesRow = [/\bEnter to (?:select|confirm|continue|set as default)\b/, /\bType to search\b/, /\bctrl\+g to edit in\b/];
// These belong to a question dialog, which has its own card.
const questionRows = /Type something|Chat about this/;
// Claude Code 2.1.326 draws the top of a dialog as a row of ▔ (older versions: ─), and a tip drawn over it leaves one ▔ at the end.
export const rule = /^(?:[─▔]{20,}|.*\S ▔)$/;
const marker = /^ {0,3}❯ \S/;
// A number may be followed by more than one space (`4.  Sonnet`); the row's own number and a `▸` (More models) are not part of its label.
const numberedMark = /^ {0,3}❯ \d\.\s+\S/;
const rowPrefix = /^(?:\d\.|▸)\s+/;
const checkbox = /^(?:\[.?\]|[☐☑☒])/;
/** First-run pages of Claude Code 2.1.326 that have no rule and no footer (`src/test/agentDialogs/claude-2.1.326-firstrun-theme.txt`): the row its title starts on (a narrow terminal wraps it over
 * more rows, up to the row `body` starts on), then a list of unnumbered rows (`❯` before the highlighted one, `✔` before the saved one) that Enter chooses from. Esc has no page to go back to. */
const firstRunPages = [{title: /^ {1,2}Choose the text style\b/, body: /^ {1,2}To change this later\b/}];
export const limits = {options: 12, body: 12, hint: 4, text: 300};
const indent = (line: string) => line.length - line.trimStart().length;
export const lastWhere = <T>(items: readonly T[], test: (item: T, index: number) => boolean) => { let index = items.length; while (--index >= 0 && !test(items[index], index)); return index; };
export const clip = (text: string) => text.length > limits.text ? `${text.slice(0, limits.text - 1)}…` : text;

export function liftDialog(screen: readonly string[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  // The row that tells how to leave is the last of the screen except for a status row a multiplexer draws below it (and a wrapped footer).
  // A footer wrapped at the pane width (`... Esc to` / `cancel`) is one footer: it ends on the row that completes it.
  // The editor hint alone (`ctrl+g to edit in Micro`) is the status row of a composer holding several lines; it ends a dialog only under a numbered list (the plan dialog).
  const at = lastWhere(lines, line => numberedMark.test(line));
  const leaves = (text: string) => escape.test(at >= 0 ? text : text.replace(editorHint, ''));
  const wraps = (index: number) => !leaves(lines[index]) && leaves(`${lines[index]} ${lines[index + 1]?.trim() ?? ''}`);
  const found = lastWhere(lines, (line, index) => leaves(line) || wraps(index));
  const last = found >= 0 && wraps(found) ? found + 1 : found;
  const esc = found >= 0 && lines.slice(last + 1).filter(Boolean).length <= 2 ? last : undefined;
  // A screen that ends in a numbered list with a highlighted row and has no footer is still a dialog (the page after a choice, such as
  // /rewind's confirmation): the terminal has it. A numbered prompt echoed in the history is followed by other output.
  const below = at < 0 ? [] : lines.slice(at + 1).filter(Boolean);
  if (esc === undefined) {
    const first = liftFirstRun(lines);
    if (first) return first;
  }
  if (esc === undefined) return at >= 0 && below.slice(0, -1).every(line => /^ {2,4}\d\.\s+\S/.test(line)) && !rule.test(below.at(-1)?.trim() ?? '') ? unliftable : none;
  // The dialog opens under the nearest full-width rule that has a highlighted row below it, and that is its only rule.
  const rules = lines.map((line, index) => rule.test(line.trim()) && index < esc ? index : -1).filter(index => index >= 0);
  const marks = (from: number) => lines.map((line, index) => index > from && index < esc && marker.test(line) ? index : -1).filter(index => index >= 0);
  const top = rules[lastWhere(rules, index => marks(index).length > 0)] ?? -1, mark = marks(top)[0];
  if (top < 0 || marks(top).length !== 1 || rules.some(index => index > top)) return unliftable;
  const footer = lastWhere(lines, (line, index) => index < esc && !line) + 1;
  const labelColumn = indent(lines[mark]) + 2;
  // The option block: the highlighted row and the rows around it that sit under its label column; a blank row may separate items.
  const member = (index: number) => index > top && index < footer && !!lines[index].trim() && indent(lines[index]) >= labelColumn;
  let start = mark, end = mark;
  for (let index = mark - 1; index > top && (!lines[index] || member(index)); index--) if (member(index)) start = index;
  for (let index = mark + 1; index < footer && (!lines[index] || member(index)); index++) if (member(index)) end = index;
  const titleRow = lines.findIndex((line, index) => index > top && line);
  if (titleRow >= start) return unliftable;
  // The marker and a check mark each take two columns that the other rows leave blank.
  const block = lines.slice(start, end + 1).map((line, index) => (index + start === mark ? line.replace('❯', ' ') : line).replace(/^( *)✔ /, '$1  '));
  const column = Math.min(...block.filter(line => line.trim()).map(indent));
  const grouped = block.includes('');
  const items: {rows: string[]; marked: boolean}[] = [];
  let inside = false;
  for (const [index, line] of block.entries()) {
    const text = line.trim();
    if (!text) {inside = false; continue;}
    if (grouped ? !inside : indent(line) === column) items.push({rows: [text], marked: false});
    else if (items.length) items[items.length - 1].rows.push(text);
    else return unliftable;
    inside = true;
    if (index + start === mark) items[items.length - 1].marked = true;
  }
  // Another indented row apart from the block is part of a list this lift does not hold.
  if (lines.some((line, index) => index > titleRow && index < footer && (index < start || index > end) && line.trim() && indent(line) >= labelColumn)) return unliftable;
  const body = lines.slice(titleRow + 1, start).map(line => line.replace(/^[\s╭╰│]+|[\s╮╯│─]+$/g, '')).filter(Boolean);
  let highlighted = items.findIndex(item => item.marked);
  // A list that groups its items under a heading (one line, where every other item takes two or more) keeps the heading out of the options.
  // The last item is not checked (a long list can be cut by the screen), except in a list of one item under its heading.
  if (grouped && items.length >= 2 && highlighted > 0 && items[0].rows.length === 1 && items.slice(1, items.length === 2 ? undefined : -1).every(item => item.rows.length >= 2)) {
    body.push(items.shift()!.rows[0]);
    highlighted--;
  }
  const options = items.map(({rows}) => {
    const [label, ...columns] = grouped ? [rows[0].replace(rowPrefix, '')] : rows[0].replace(rowPrefix, '').split(/ {2,}/);
    const detail = [...columns, ...rows.slice(1)].join(' ');
    return {label: clip(label), ...(detail ? {detail: clip(detail)} : {})};
  });
  const hint = lines.slice(footer, esc + 1).map(line => line.trim()).filter(Boolean);
  if (options.length < 2 || options.length > limits.options || options.some(option => checkbox.test(option.label)) || body.length > limits.body
    || hint.length > limits.hint || !enterTakesRow.some(pattern => pattern.test(hint.join(' '))) || questionRows.test(lines.slice(top, esc).join('\n'))) return unliftable;
  const title = clip(lines[titleRow].trim());
  return {kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted, hint: hint.map(clip),
    signature: JSON.stringify([title, body, options, hint]), rows: Object.freeze(lines.slice(titleRow, esc + 1))})};
}

/** The first-run page on screen, if any: its title, the rows under it up to the list, and the list as the run of rows that start ` ❯ ✔ ` with either mark or two blanks in its place. */
const firstRunOption = /^ ([❯ ]) ([✔ ]) (\S.*)$/;
function liftFirstRun(lines: readonly string[]): Lift | undefined {
  const at = lastWhere(lines, line => firstRunPages.some(page => page.title.test(line)));
  if (at < 0) return undefined;
  const page = firstRunPages.find(candidate => candidate.title.test(lines[at]))!;
  const start = lines.findIndex((line, index) => index > at && firstRunOption.test(line));
  let bodyRow = at + 1;
  while (bodyRow < start && lines[bodyRow].trim() && !page.body.test(lines[bodyRow])) bodyRow++;
  const titleText = lines.slice(at, bodyRow).map(line => line.trim()).join(' ');
  let end = start;
  while (start >= 0 && firstRunOption.test(lines[end + 1] ?? '')) end++;
  const items = start < 0 ? [] : lines.slice(start, end + 1).map(line => firstRunOption.exec(line)!);
  const body = lines.slice(bodyRow, start).map(line => line.trim()).filter(Boolean);
  if (items.length < 2 || items.length > limits.options || items.filter(item => item[1] === '❯').length !== 1 || body.length > limits.body) return unliftable;
  const title = clip(titleText), options = items.map(item => ({label: clip(item[3])}));
  return {kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted: items.findIndex(item => item[1] === '❯'), hint: [], noCancel: true,
    signature: JSON.stringify([title, body, options, []]), rows: Object.freeze(lines.slice(at, end + 1))})};
}
