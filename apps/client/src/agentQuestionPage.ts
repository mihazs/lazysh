import type {ScreenSource} from './AgentPickerDock';

/** The page a multi-page question dialog shows: a question's index, or `review` (Claude Code's "Submit answers" page). Undefined when the screen shows no such dialog. */
export type QuestionPage = number | 'review';
const normal = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[.:?]$/, '');
const optionRow = /^\s*[❯›]?\s*\d{1,2}\.\s/;
type QuestionText = Readonly<{question:string; header?:string}>;
const singleFooter = 'Enter to select · ↑/↓ to navigate · Esc to cancel';
/** The single-question page has no tabs. Its own header, question and footer must all match the recorded shape. */
function singleQuestionBlock(rows: readonly string[], question: QuestionText): readonly string[] | undefined {
  if (!question.header) return undefined;
  const end = rows.map(row => !!row.trim()).lastIndexOf(true);
  const footer = rows.map(row=>row.trim().startsWith('Enter to select · ↑/↓')).lastIndexOf(true);
  // At 42 columns the real footer wraps onto a second line. Match all its text, never a partial footer.
  if (footer < 0 || rows.slice(footer,end+1).map(row=>row.trim()).join(' ') !== singleFooter) return undefined;
  const start = rows.slice(0,footer).map(row=>row.trim()).lastIndexOf(`☐ ${question.header.trim()}`);
  if (start < 0) return undefined;
  const body = rows.slice(start + 1,footer), first = body.findIndex(row=>optionRow.test(row));
  if (first < 0 || normal(body.slice(0,first).join(' ')) !== normal(question.question)) return undefined;
  return rows.slice(start,end+1);
}


/** Reads which page the agent's question dialog is on, from the rows the terminal draws. Codex titles each page `Question n/m`; Claude Code draws a tab row
 * (`←  ☐ Color  ☐ Size  ✔ Submit  →`) that does not mark the open tab, so the page is the question whose text sits under it, or the "Review your answers" page. */
export function questionPage(agent: 'claude' | 'codex', screen: readonly string[], questions: readonly QuestionText[]): QuestionPage | undefined {
  const rows = screen.map(row => row.trimEnd());
  if (agent === 'codex') {
    const found = [...rows].reverse().map(row => /^\s*Question (\d+)\/(\d+)\b/.exec(row)).find(Boolean);
    if (!found || Number(found[2]) !== questions.length) return undefined;
    const page = Number(found[1]);
    return page >= 1 && page <= questions.length ? page - 1 : undefined;
  }
  const tabs = rows.map(row => /^←\s.*✔ Submit\s+→$/.test(row.trim())).lastIndexOf(true);
  if (tabs < 0) return questions.length === 1 && singleQuestionBlock(rows, questions[0]) ? 0 : undefined;
  const body = rows.slice(tabs + 1);
  if (normal(body.find(Boolean) ?? '') === 'Review your answers') return 'review';
  const end = body.findIndex(row => optionRow.test(row));
  const text = normal(body.slice(0, end < 0 ? body.length : end).join(' '));
  const page = questions.findIndex(question => normal(question.question) === text);
  return page < 0 ? undefined : page;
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

const tabRow = /^←\s.*✔ Submit\s+→$/;
const footerRow = /Esc to cancel$/;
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

/** The answers Claude Code lists on its review page (`● Question` over `→ Answer`), one `Question → Answer` line each; empty when the screen is not that page. */
export function reviewAnswers(screen: readonly string[]): readonly string[] {
  const rows = screen.map(row => row.trim());
  const start = rows.findIndex(row => normal(row) === 'Review your answers');
  if (start < 0) return [];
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
