import type {ScreenSource} from './AgentPickerDock';

/** The page a multi-page question dialog shows: a question's index, or `review` (Claude Code's "Submit answers" page). Undefined when the screen shows no such dialog. */
export type QuestionPage = number | 'review';
const normal = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[.:?]$/, '');
const optionRow = /^\s*[❯›]?\s*\d{1,2}\.\s/;

/** Reads which page the agent's question dialog is on, from the rows the terminal draws. Codex titles each page `Question n/m`; Claude Code draws a tab row
 * (`←  ☐ Color  ☐ Size  ✔ Submit  →`) that does not mark the open tab, so the page is the question whose text sits under it, or the "Review your answers" page. */
export function questionPage(agent: 'claude' | 'codex', screen: readonly string[], questions: readonly Readonly<{question: string}>[]): QuestionPage | undefined {
  const rows = screen.map(row => row.trimEnd());
  if (agent === 'codex') {
    const found = [...rows].reverse().map(row => /^\s*Question (\d+)\/(\d+)\b/.exec(row)).find(Boolean);
    return found && Number(found[2]) === questions.length ? Number(found[1]) - 1 : undefined;
  }
  const tabs = rows.map(row => /^←\s.*✔ Submit\s+→$/.test(row.trim())).lastIndexOf(true);
  if (tabs < 0) return undefined;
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
