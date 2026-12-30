import {clip, lastWhere, limits, none, unliftable, type Lift} from './agentDialogLift';

/** Cline CLI 3.0.77 (`src/test/agentDialogs`): the folder trust and sign-in screens of a first run, the tool approval and the question. Display only, and fail closed:
 * a dialog must end the screen (only Cline's own status rows, or a multiplexer's, under it), and one that is not read whole is `unliftable`. */
const dialog = (title: string, body: readonly string[], options: readonly {label: string; detail?: string}[], highlighted: number, hint: string, rows: readonly string[]): Lift =>
  !title || options.length < 2 || options.length > limits.options || body.length > limits.body ? unliftable : {kind: 'dialog', dialog: Object.freeze({
    title: clip(title), body: body.map(clip), options: Object.freeze(options.map(({label, detail}) => ({label: clip(label), ...detail ? {detail: clip(detail)} : {}}))),
    highlighted, hint: hint ? [hint] : [], signature: JSON.stringify([title, body, options, hint]), rows: Object.freeze([...rows])})};

const filled = (rows: readonly string[]) => rows.map(row => row.trim()).filter(Boolean);
/** The rows a chat screen keeps under an open approval or question: the model and mode row first, the auto-approve row among the next ones. */
const statusUnder = (rows: readonly string[]) => {
  const under = filled(rows);
  return under.length <= 6 && /[○●] Plan [○●] Act \(Tab\)$/.test(under[0] ?? '') && under.some(row => /^Auto-approve all (?:disabled|enabled) \(Shift\+Tab\)$/.test(row));
};

function trustOf(lines: readonly string[]): Lift {
  const end = lines.lastIndexOf('└'), hint = lines[end - 1]?.replace(/^│\s+/, '') ?? '';
  if (end < 0 || filled(lines.slice(end + 1)).length > 2 || hint !== '↑/↓ to navigate • Enter: confirm') return none;
  const ask = lastWhere(lines, (line, index) => index < end && line.startsWith('◆'));
  const first = lines.findIndex((line, index) => index > ask && /^│\s+[●○] /.test(line));
  if (ask < 0 || first < 0 || first >= end) return none;
  const title = filled(lines.slice(ask, first).map(line => line.slice(1))).join(' ');
  if (title !== 'Do you trust the files in this folder?') return none;
  // The folder the question is about is on the top row: without it there is nothing to decide on.
  const top = lastWhere(lines, (line, index) => index < ask && line.startsWith('┌'));
  const found = lines.slice(first, end - 1).map(line => /^│\s+([●○]) (\S.*)$/.exec(line));
  if (top < 0 || found.some(row => !row) || found.filter(row => row![1] === '●').length !== 1) return unliftable;
  return dialog(title, filled(lines.slice(top, ask).map(line => line.replace(/^[┌│]/, ''))), found.map(row => ({label: row![2]})), found.findIndex(row => row![1] === '●'), hint,
    lines.slice(top, end + 1));
}

const signInHint = '↑/↓ navigate, Enter to select, Ctrl+C to exit';
function signInOf(lines: readonly string[]): Lift {
  const top = lastWhere(lines, line => line.trim() === 'Welcome to Cline');
  const foot = lastWhere(lines, (line, index) => index > top && line.trim().startsWith('↑/↓ navigate'));
  // A narrow pane wraps the footer.
  if (top < 0 || foot < 0 || filled(lines.slice(foot)).length > 4 || !filled(lines.slice(foot)).join(' ').startsWith(signInHint)) return none;
  const cards: string[][] = [], body: string[] = [];
  let card: string[] | undefined;
  for (const row of filled(lines.slice(top + 1, foot))) {
    if (/^╭─+╮$/.test(row)) cards.push(card = []);
    else if (/^╰─+╯$/.test(row)) card = undefined;
    else if (card) card.push(row.replace(/^│|│$/g, '').trim());
    else if (!cards.length) body.push(row);
    else return unliftable;
  }
  const marked = cards.flatMap((rows, index) => rows.some(row => row.endsWith('→')) ? [index] : []);
  if (card || marked.length !== 1) return unliftable;
  // Each card draws an icon beside its middle row and `→` on the highlighted one.
  const options = cards.map(rows => {
    const [label = '', ...detail] = rows.map(row => row.replace(/→$/, '').trim().replace(/^[^\p{L}\p{N}\s(]\s+/u, ''));
    return {label, detail: detail.join(' ')};
  });
  return dialog('Welcome to Cline', body, options, marked[0], signInHint, lines.slice(top, foot + 1));
}

function approvalOf(lines: readonly string[]): Lift {
  const keys = lastWhere(lines, line => /^\[y\] Approve\s+\[n\] Deny$/.test(line.trim()));
  if (keys < 0 || !statusUnder(lines.slice(keys + 1))) return none;
  const top = lastWhere(lines, (line, index) => index < keys && line.trim() === 'Cline needs permission');
  if (top < 0) return unliftable;
  const [title = '', ...body] = filled(lines.slice(top + 1, keys));
  if (title !== 'Approve tool call?' || !body.length) return unliftable;
  // No row is highlighted: `y` and `n` answer.
  return dialog(title, body, [{label: 'Approve', detail: 'y'}, {label: 'Deny', detail: 'n'}], -1, lines[keys].trim(), lines.slice(top, keys + 1));
}

const answerRow = /^ {2}([> ]) (\S.*)$/;
function questionOf(lines: readonly string[]): Lift {
  const top = lastWhere(lines, line => line.trim() === 'Cline is asking a question');
  if (top < 0) return none;
  const first = lines.findIndex((line, index) => index > top && answerRow.test(line));
  let end = first;
  while (end >= 0 && answerRow.test(lines[end] ?? '')) end++;
  if (first < 0 || !statusUnder(lines.slice(end))) return none;
  const found = lines.slice(first, end).map(line => answerRow.exec(line)!);
  const marked = found.findIndex(row => row[1] === '>');
  if (marked < 0 || found.filter(row => row[1] === '>').length !== 1) return unliftable;
  return dialog(filled(lines.slice(top + 1, first)).join(' '), [], found.map(row => ({label: row[2]})), marked, '', lines.slice(top, end));
}

export function liftClineDialog(screen: readonly string[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  for (const read of [trustOf, signInOf, approvalOf, questionOf]) {
    const lift = read(lines);
    if (lift.kind !== 'none') return lift;
  }
  return none;
}
