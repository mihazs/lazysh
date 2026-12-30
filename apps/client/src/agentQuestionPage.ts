import type {ScreenSource} from './AgentPickerDock';

/** The page a multi-page question dialog shows: a question's index, or `review` (Claude Code's "Submit answers" page). Undefined when the screen shows no such dialog. */
export type QuestionPage = number | 'review';
const normal = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[.:?]$/, '');
const optionRow = /^\s*[❯›]?\s*\d{1,2}\.\s/;
/** Claude Code's tab row over a dialog of several pages: `←  ☐ Color  ✔ Submit  →`, and from 2.1.354 `Ask  Color ✔   Size   Submit`. */
const tabRow = /^(?:←\s.*✔ Submit\s+→|Ask\s{2,}\S.*\s{2,}Submit)$/;
/** What Claude Code heads a question dialog with: the tab row, or `Ask · Color` over a single question (2.1.354). */
export const claudeAskHeader = /^\s*(?:(?:←\s.*✔ Submit\s+→|Ask\s{2,}\S.*\s{2,}Submit)\s*$|Ask · \S)/;
// 2.1.354 draws `│ ` before each row of a question that wraps.
const questionText = (rows: readonly string[]) => normal(rows.map(row => row.replace(/^\s*│/, '')).join(' '));
type QuestionText = Readonly<{question:string; header?:string}>;
const singleFooter = 'Enter to select · ↑/↓ to navigate · Esc to cancel';
const askHeader = /^\s*Ask(?:\s{2,}\S.*\s{2,}Submit\s*$| · \S)/;
/** Claude Code 2.1.354's question dialog on the screen, from its `Ask` header to its footer (`… esc to cancel`, which wraps in a narrow pane). */
export function askBlock(screen: readonly string[]): readonly string[] | undefined {
  let start = screen.length;
  while (--start >= 0 && !askHeader.test(screen[start]));
  if (start < 0) return undefined;
  let end = screen.length;
  while (--end > start && !/esc to cancel$/.test(`${screen[end - 1].trim()} ${screen[end].trim()}`));
  return end > start ? screen.slice(start, end + 1) : undefined;
}

/** The single-question page has no tabs. Its own header, question and footer must all match the recorded shape. */
function singleQuestionBlock(rows: readonly string[], question: QuestionText): readonly string[] | undefined {
  if (!question.header) return undefined;
  const ask = askBlock(rows);
  if (ask?.[0].trim() === `Ask · ${question.header.trim()}`) {
    const first = ask.findIndex(row => optionRow.test(row));
    return first > 0 && questionText(ask.slice(1, first)) === normal(question.question) ? ask : undefined;
  }
  const end = rows.map(row => !!row.trim()).lastIndexOf(true);
  const footer = rows.map(row=>row.trim().startsWith('Enter to select · ↑/↓')).lastIndexOf(true);
  // At 42 columns the real footer wraps onto a second line. Match all its text, never a partial footer.
  if (footer < 0 || rows.slice(footer,end+1).map(row=>row.trim()).join(' ') !== singleFooter) return undefined;
  const start = rows.slice(0,footer).map(row=>row.trim()).lastIndexOf(`☐ ${question.header.trim()}`);
  if (start < 0) return undefined;
  const body = rows.slice(start + 1,footer), first = body.findIndex(row=>optionRow.test(row));
  if (first < 0 || questionText(body.slice(0,first)) !== normal(question.question)) return undefined;
  return rows.slice(start,end+1);
}


const reviewHeading = 'Review your answers';
const submitRow = /^\s*[❯›]?\s*1\.\s+Submit answers$/;

/** Reads which page the agent's question dialog is on, from the rows the terminal draws. Codex titles each page `Question n/m` over its question; Claude Code draws a tab row
 * that does not mark the open tab, so the page is the question whose text sits under it, or the review page (its "Submit answers" row). */
export function questionPage(agent: 'claude' | 'codex', screen: readonly string[], questions: readonly QuestionText[]): QuestionPage | undefined {
  const rows = screen.map(row => row.trimEnd());
  if (agent === 'codex') {
    let at = rows.length;
    while (--at >= 0 && !/^\s*Question \d+\/\d+\b/.test(rows[at]));
    const [, page, total] = /Question (\d+)\/(\d+)/.exec(rows[at] ?? '') ?? [];
    if (Number(total) !== questions.length) return undefined;
    // `n/m` alone agrees across different calls, so the question under it must be the card's.
    const body = rows.slice(at + 1), end = body.findIndex(row => optionRow.test(row));
    const asked = questions[Number(page) - 1];
    return asked && end > 0 && questionText(body.slice(0, end)) === normal(asked.question) ? Number(page) - 1 : undefined;
  }
  const tabs = rows.map(row => tabRow.test(row.trim())).lastIndexOf(true);
  if (tabs < 0) return questions.length === 1 && singleQuestionBlock(rows, questions[0]) ? 0 : undefined;
  const body = rows.slice(tabs + 1);
  if (normal(body.find(Boolean) ?? '') === reviewHeading) return 'review';
  const end = body.findIndex(row => optionRow.test(row));
  const text = questionText(body.slice(0, end < 0 ? body.length : end));
  const page = questions.findIndex(question => normal(question.question) === text);
  return page >= 0 ? page : submitRow.test(body[end] ?? '') ? 'review' : undefined;
}

/** The rows of the live screen as last read. */
export function rowsNow(source: ScreenSource): readonly string[] {
  if (!source.readRows) return [];
  const {length, rows} = source.viewport();
  return source.readRows(length - rows, rows);
}
/** The rows of the live screen, after the host was asked to read them again. */
export async function readScreen(source: ScreenSource): Promise<readonly string[]> {
  await source.readAgain?.();
  return rowsNow(source);
}

const footerRow = /Esc to cancel$/i;
/** The rows of the page the dialog shows, from its tab row down to its footer (or its last row): what a guarded arrow or Escape is checked against.
 * For a single page, require its recorded header/question/footer shape. Undefined when the screen shows no matching Claude Code question dialog. */
export function pageBlock(screen: readonly string[], single?: QuestionText): readonly string[] | undefined {
  const rows = screen.map(row => row.trimEnd());
  const start = rows.map(row => tabRow.test(row.trim())).lastIndexOf(true);
  if (start < 0) return single ? singleQuestionBlock(rows, single) : undefined;
  const footer = rows.findIndex((row, index) => index > start && footerRow.test(row.trim()));
  let end = footer < 0 ? rows.length - 1 : footer;
  while (end > start && !rows[end].trim()) end--;
  return rows.slice(start, end + 1);
}

/** The answers Claude Code lists on its review page, one line each: `● Question` over `→ Answer` as `Question → Answer`, and 2.1.354's `Header:  Answer` rows
 * under the tab row as `Header: Answer`. Empty when the screen is not that page. */
export function reviewAnswers(screen: readonly string[]): readonly string[] {
  const rows = screen.map(row => row.trim());
  const start = rows.findIndex(row => normal(row) === reviewHeading);
  if (start < 0) return listedByHeader(screen);
  const answers: string[] = [];
  let question = '', answer: string | undefined;
  const flush = () => {if (question && answer) answers.push(`${question} → ${answer}`); question = ''; answer = undefined;};
  for (const row of rows.slice(start + 1)) {
    if (/^Ready to submit/.test(row) || optionRow.test(row)) break;
    if (row.startsWith('●')) {flush(); question = row.slice(1).trim();}
    else if (row.startsWith('→')) answer = row.slice(1).trim();
    else if (row) {if (answer === undefined) question = `${question} ${row}`.trim(); else answer = `${answer} ${row}`;}
  }
  flush();
  return answers;
}

function listedByHeader(screen: readonly string[]): readonly string[] {
  const rows = screen.map(row => row.trimEnd());
  const start = rows.map(row => tabRow.test(row.trim())).lastIndexOf(true);
  const submit = rows.findIndex((row, index) => index > start && submitRow.test(row));
  if (start < 0 || submit < 0) return [];
  const answers: string[] = [];
  let column = 0;
  for (const row of rows.slice(start + 1, submit)) {
    const entry = /^(\s*)(\S.*?):\s{2,}(\S.*)$/.exec(row), indent = row.length - row.trimStart().length;
    if (entry) {column = entry[1].length; answers.push(`${entry[2]}: ${entry[3]}`);}
    // A long answer wraps under its own column.
    else if (row.trim() && answers.length && indent > column) answers[answers.length - 1] += ` ${row.trim()}`;
  }
  return answers;
}
