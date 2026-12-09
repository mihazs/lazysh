import {clip, limits, type LiftedDialog} from './agentDialogLift';

const header = '• Queued follow-up inputs';
const openHint = /^(?:shift\+←|⇧←) to answer$/;
const countRow = /^\? ([1-9]\d?) (question|questions)$/;
const footer = /^enter submit (?:\^\]|ctrl\+\]|⌃\]) skip (?:shift\+→|⇧→) (?:main prompt|prev question)(?: (?:shift\+←|⇧←) (?:next question|queued messages))?$/;
const choice = /^ {2}([› ]) (\d{1,2})\. (\S.*)$/;

type Rows = Readonly<{rows: readonly string[]; signature: string}>;
export type CodexAsyncScreen = Readonly<
  | ({kind: 'queue'; count: number} & Rows)
  | ({kind: 'text'; title: string; body: readonly string[]; value?: string} & Rows)
  | {kind: 'choice'; dialog: LiftedDialog}
  | {kind: 'unknown'; rows: readonly string[]}
>;

/** Codex's async prompt stack is not a blocking request_user_input list. The queue has no question text in its live block;
 * Shift+Left opens it. The expanded form has its own confirmed footer, not the ordinary question's Enter/Esc footer. */
export function readCodexAsyncScreen(screen: readonly string[]): CodexAsyncScreen | undefined {
  const lines = screen.map(line => line.trimEnd());
  const headers = lines.flatMap((row, index) => row === header ? [index] : []);
  if (!headers.length) return undefined;
  const start = headers.at(-1)!;
  let last = lines.length - 1;
  while (last >= 0 && !lines[last]) last--;
  let rows = lines.slice(start, last + 1);
  const unknown = {kind: 'unknown' as const, rows: rows.slice(0, 40)};
  if (headers.length !== 1 || rows.length > 60) return unknown;
  const count = countRow.exec(rows[1]?.trim() ?? '');
  if (count && (Number(count[1]) === 1 ? count[2] === 'question' : count[2] === 'questions') &&
      openHint.test(rows[2]?.trim() ?? '') && rows.slice(3).filter(Boolean).length <= 8) {
    const seen = rows.slice(0, 3);
    return {kind: 'queue', count: Number(count[1]), rows: seen, signature: JSON.stringify(seen)};
  }
  // The captured expanded footer can wrap at phone width; accept only the observed complete key sequence.
  let foot = rows.length - 1;
  while (foot >= 0 && !/^ {2}enter submit\b/.test(rows[foot])) foot--;
  if (foot < 3) return unknown;
  let end = -1;
  for (let index = foot + 1; index <= rows.length; index++) {
    if (rows[index - 1] && rows.slice(index).filter(Boolean).length <= 2 &&
      footer.test(rows.slice(foot, index).map(row => row.trim()).join(' ').replace(/\s+/g, ' '))) end = index;
  }
  if (end < 0) return unknown;
  rows = rows.slice(0, end);
  const body = rows.slice(1, foot);
  const firstChoice = body.findIndex(row => choice.test(row));
  if (firstChoice < 0) {
    // A blank row separates the question and the one visible input line. A wrapped or ambiguous answer stays in the terminal.
    let field = body.length - 1;
    while (field >= 0 && !body[field]) field--;
    if (field < 2 || body[field - 1] || !/^ {2}\S/.test(body[field])) return unknown;
    const question = body.slice(0, field).map(row => row.trim()).filter(Boolean);
    const progress = /^\d+ of \d+$/.test(question[0] ?? '') ? question.shift() : undefined;
    if (!question.length) return unknown;
    const title = clip(question.join(' ')), details = progress ? [progress] : [];
    const value = body[field].slice(2);
    return {kind: 'text', title, body: details, ...(value === 'Type your answer' ? {} : {value}), rows,
      signature: JSON.stringify([question, details, rows.slice(foot)])};
  }
  const prompt = body.slice(0, firstChoice).map(row => row.trim()).filter(Boolean);
  const progress = /^\d+ of \d+$/.test(prompt[0] ?? '') ? prompt.shift() : undefined;
  if (!prompt.length) return unknown;
  const items: {label: string; marked: boolean; number: number}[] = [];
  for (const row of body.slice(firstChoice)) {
    if (!row) continue;
    const match = choice.exec(row);
    if (match) items.push({marked: match[1] === '›', number: Number(match[2]), label: match[3]});
    else if (/^ {7,}\S/.test(row) && items.length) items[items.length - 1].label += ' ' + row.trim();
    else return unknown;
  }
  if (items.length < 2 || items.length > limits.options || items.some((item, index) => item.number !== index + 1) ||
      items.filter(item => item.marked).length !== 1) return unknown;
  const options = items.map(item => ({label: clip(item.label)}));
  const title = clip(prompt.join(' ')), details = progress ? [progress] : [];
  return {kind: 'choice', dialog: {title, body: details, options, highlighted: items.findIndex(item => item.marked), hint: [],
    noCancel: true, asyncQuestion: true, signature: JSON.stringify([prompt, details, items.map(item => item.label), rows.slice(foot)]), rows}};
}
