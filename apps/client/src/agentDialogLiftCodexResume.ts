import {clip, unliftable, type Lift} from './agentDialogLift';

/** Codex's `/resume` table (`codex-0.180.0-resume*.txt`): a title, the filter row, the search box, one row for each session (age, then the first prompt, `›` before the
 * highlighted one) between `↑ more` and `↓ more`, a rule that counts the position, and two rows of keys. Only the one-line rows are read: the comfortable layout (Ctrl+O)
 * and an expanded session (Ctrl+E) draw more rows for each, and an empty result has nothing to take; those stay read-only. The ages are fixed when the table loads. */
const title = /^ Resume a previous session$/, filter = /^ Filter:/, search = /^ (?:Type to search|Search: \S.*)$/;
const above = /^ {2}↑ more$/, below = /^ {2}↓ more$/, session = /^ {2}([› ]) (\d+[smhd] ago) +(\S.*)$/;
const position = /^─+ \d+ \/ \d+ · \d+% ─$/, keys = /^ enter resume\b.* esc (?:exit|clear)\b/, moreKeys = /^ \^o (?:comfy|dense)\b/;

export function liftCodexResume(screen: readonly string[]): Lift | undefined {
  const lines = screen.map(line => line.trimEnd());
  const text = lines.flatMap((line, index) => line ? [index] : []);
  const top = text.filter(index => title.test(lines[index])).pop();
  if (top === undefined) return;
  const rows = text.filter(index => index > top);
  const rule = rows.findIndex(index => position.test(lines[index]));
  const [first, last] = [rows[rule + 1], rows[rule + 2]];
  // A multiplexer's status row or two may follow the table; anything more means it is history.
  if (rule < 3 || last === undefined || rows.length - rule > 5 || !keys.test(lines[first]) || !moreKeys.test(lines[last])) return unliftable;
  const [filterRow, searchRow, ...list] = rows.slice(0, rule).map(index => lines[index]);
  if (!filter.test(filterRow) || !search.test(searchRow)) return unliftable;
  const previous = above.test(list[0] ?? ''), next = below.test(list.at(-1) ?? '');
  const found = list.slice(previous ? 1 : 0, next ? -1 : undefined).map(row => session.exec(row));
  if (!found.length || found.some(row => !row) || found.filter(row => row![1] === '›').length !== 1) return unliftable;
  const options = found.map(row => ({label: clip(row![3]), detail: row![2]}));
  const body = searchRow.startsWith(' Search: ') ? [searchRow.trim()] : [], hint = [lines[first].trim()], listScroll = {previous, next};
  return {kind: 'dialog', dialog: Object.freeze({id: 'codex-resume', title: lines[top].trim(), body, options: Object.freeze(options), highlighted: found.findIndex(row => row![1] === '›'), hint,
    listScroll, signature: JSON.stringify([body, options, hint, listScroll]), rows: Object.freeze(lines.slice(top, last + 1))})};
}
