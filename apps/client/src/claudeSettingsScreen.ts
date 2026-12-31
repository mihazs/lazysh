import {clip, lastWhere, rule} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

export const claudeSettingsTabs = ['Status', 'Config', 'Usage', 'Stats'] as const;
const claudeSettingsHeader = /^ {2,3}Settings +Status +Config +Usage(?: +Stats)?$/;
type SettingsTab = typeof claudeSettingsTabs[number];

export type ConfigRow = Readonly<{label: string; value: string; current: boolean}>;
/** The Config list as Claude Code 2.1.326 (boxed search) and 2.1.354 draw it. `focus` is where the keyboard is: the tabs, the search box or the list.
 * A short pane draws a window of the list: `above` rows are scrolled off the top, `hidden` above and below together.
 * `arrows`: this version changes a multi-value row with Left and Right (2.1.354); `adjusts`: the footer offers that on the highlighted row. */
export type ClaudeConfig = Readonly<{focus: 'tabs' | 'search' | 'list'; query: string; rows: readonly ConfigRow[]; current: number; above: number; hidden: number; changeable: boolean; opens: boolean; arrows: boolean; adjusts: boolean}>;

export const claudeStatsRanges = ['All time', 'Last 7 days', 'Last 30 days'] as const;
/** The Stats tab: `body` means the keyboard is below the tab strip, where Left and Right switch views and `r` cycles the dates. A clipped pane may not show the dates. */
export type ClaudeStats = Readonly<{focus: 'tabs' | 'body'; view: 'overview' | 'models'; range?: number}>;

export type ClaudeSettingsScreen = Readonly<{
  tab: SettingsTab;
  body: readonly string[];
  rows: readonly string[];
  navigationReady: boolean;
  /** The pane cuts the card off before its footer: `list` when the Config list's own cut footer shows the keyboard is in it. */
  clipped?: 'list' | 'card';
  config?: ClaudeConfig;
  stats?: ClaudeStats;
}>;

/** A row Enter flips: Claude Code draws every such setting as exactly `on` or `off`. */
export const isConfigSwitch = (row?: ConfigRow) => row?.value === 'on' || row?.value === 'off';
/** A row Enter opens into its own list. */
export const isConfigSubmenu = (row?: ConfigRow) => !!row?.value.endsWith(' ›');
/** A row with several values that Left and Right step through: neither a switch nor a list. */
export const isConfigChoice = (row?: ConfigRow) => !!row && !isConfigSwitch(row) && !isConfigSubmenu(row);

/** 2.1.354 in a narrow pane: every setting takes two rows there, which text alone does not join, so these footers come with no rows to offer. */
const narrowFooters = {tabs: '←/→ to switch · esc to close', search: '↑ to switch tabs · esc to go back'};
/** What 2.1.354 writes under Config and under Stats with its overview, and under Config with the keyboard in the search box. */
const tabsFooter = '↓ to navigate · ←/→ to switch · esc to close', searchFooter = '↓ to navigate · ↑ to switch tabs · esc to go back';
/** Each pair is what 2.1.326 and 2.1.354 write; a filtered or narrow 2.1.354 pane shortens them. */
const configFooters = {
  tabs: ['←/→/tab to switch · ↓ to return · Esc to close', tabsFooter, narrowFooters.tabs],
  search: ['Type to filter · Enter/↓ to select · ↑ to tabs · Esc to clear', searchFooter, narrowFooters.search, '↑ to switch tabs · esc to clear'],
};
const listFooter = /\/ to search · (?:Esc to close|esc(?: to(?: close)?)?)$/;
const exitFooters = ['Esc to cancel', '←/→ to switch · esc to close'];
/** How Claude Code 2.1.354 ends a card a narrow pane cuts off: more below (or, scrolled, above), or the Config list's footer cut short. */
const cutListFooter = /^(?:space to toggle · \/ to search|\/ to search · enter to open|←\/→ to adjust · \/ to search) · esc(?: to(?: close)?)?$/;
const moreBelow = /^↓ \d+ more$| ↓$/;

/** 2.1.326 draws the search row inside a box, 2.1.354 bare. */
const searchBox = /^ {2,3}(?:│ )?⌕ (.*?)\s*│?$/;

/** A wide pane draws a setting as `label  value`; a narrow one wraps the label and puts the value on the next row, further in. */
function readConfigRows(lines: readonly string[]) {
  const rows: {label: string; value: string; current: boolean}[] = [];
  let pending: {label: string; current: boolean} | undefined, wrapped = false, narrow = false, above = 0, hidden = 0;
  for (const line of lines) {
    const more = /^ {3,5}([↑↓]) (\d+) more\b/.exec(line);
    if (more) {hidden += Number(more[2]); if (more[1] === '↑') above = Number(more[2]); pending = undefined; wrapped = false; continue;}
    const head = /^ {2,3}(?:(❯)| ) (\S.*)$/.exec(line);
    if (head) {
      const [label, value, ...extra] = head[2].split(/ {2,}/);
      wrapped = false;
      if (value) {if (!extra.length) rows.push({label, value, current: !!head[1]}); pending = undefined;}
      else if (pending && !head[1]) pending.label += ` ${label}`;
      else pending = {label, current: !!head[1]};
      continue;
    }
    const below = /^ {6,7}(\S.*)$/.exec(line)?.[1];
    if (below && pending) {rows.push({...pending, value: below}); pending = undefined; wrapped = narrow = true;}
    else if (below && wrapped) rows[rows.length - 1].value += ` ${below}`;
    else {pending = undefined; wrapped = false;}
  }
  // The highlighted row of a setting with several values is drawn as `‹ value ›`; a narrow pane cuts its end off.
  return {rows: rows.map(row => ({...row, value: row.value.replace(/^‹ (.*?)(?: ›)?$/, '$1')})), above, hidden, narrow};
}

function readConfig(lines: readonly string[], search: number, tail: string, headerFocused?: boolean, styled?: readonly (readonly StyledRun[])[]): ClaudeConfig | undefined {
  const box = searchBox.exec(lines[search])?.[1].trim();
  if (box === undefined) return undefined;
  const ends = (footers: readonly string[]) => footers.some(footer => tail.endsWith(footer));
  // Styles say where the keyboard is even when a narrow pane pushes the footer off the screen; text alone needs the footer.
  const focus = styled ? headerFocused ? 'tabs' : styled[search].some(run => run.inverse) ? 'search' : 'list'
    : ends(configFooters.tabs) ? 'tabs' : ends(configFooters.search) ? 'search' : listFooter.test(tail) ? 'list' : undefined;
  const read = readConfigRows(lines.slice(search + 1)), {above, hidden, narrow} = read;
  // shortcut: wrapped rows are read on 2.1.354 only; 2.1.326 (boxed search) was never driven in a narrow pane.
  if (narrow && lines[search].includes('│')) return undefined;
  const rows = narrow && !styled ? [] : read.rows;
  const current = rows.findIndex(row => row.current);
  const none = !rows.length && (lines.slice(search + 1).some(row => row.trim().startsWith('No settings match'))
    || Object.values(narrowFooters).some(footer => tail.endsWith(footer)));
  return focus && (none || rows.filter(row => row.current).length === 1) ? {
    focus, query: box === 'Search settings…' ? '' : box, rows, current, above, hidden,
    changeable: tail.includes('Enter/Space to change') || tail.includes('space to toggle'),
    opens: tail.includes('Enter/Space to change') || tail.includes('enter to open'),
    arrows: !lines[search].includes('│'), adjusts: tail.includes('←/→ to adjust'),
  } : undefined;
}

function readStats(lines: readonly string[], top: number, firstBody: number, headerFocused: boolean, styled: readonly (readonly StyledRun[])[]): ClaudeStats | undefined {
  // 2.1.326 ends the pane in `↓ stats`; what its keys do below the tabs was never recorded.
  if (!/^\s+Overview\s+Models$/.test(lines.slice(firstBody).find(Boolean) ?? '') || lines.at(-1)?.trim() === '↓ stats') return undefined;
  const dates = lines.findIndex((row, index) => index > top && row.trim().startsWith(claudeStatsRanges[0]));
  const chosen = dates < 0 ? '' : styled.slice(dates, dates + (lines[dates].includes(claudeStatsRanges[2]) ? 1 : 2))
    .flatMap(runs => runs.filter(run => run.bold).map(run => run.text.trim())).join(' ').trim();
  const range = (claudeStatsRanges as readonly string[]).indexOf(chosen);
  return {focus: headerFocused ? 'tabs' : 'body', view: lines.slice(top).some(row => row.trim() === 'Tokens per day') ? 'models' : 'overview', ...range >= 0 && {range}};
}

export function readClaudeSettings(
  screen: readonly string[],
  styled?: readonly (readonly StyledRun[])[],
): ClaudeSettingsScreen | undefined {
  const lines = screen.map(row => row.trimEnd());
  const top = lastWhere(lines, row => claudeSettingsHeader.test(row));
  if (top < 0 || (styled && styled.length !== lines.length)) return undefined;
  const wrapped = !lines[top].endsWith('Stats');
  if (wrapped && lines[top + 1]?.trim() !== 'Stats') return undefined;
  const firstBody = top + (wrapped ? 2 : 1);
  const tabRows = styled?.slice(top, firstBody);
  if (tabRows?.some((runs, index) => runs.map(run => run.text).join('').trimEnd() !== lines[top + index])) return undefined;
  const selected = tabRows?.flatMap(runs => runs.filter(run => run.bold && (run.background || run.inverse) && run.text.trim()));
  const highlighted = selected?.length === 1 ? claudeSettingsTabs.find(name => name === selected[0].text.trim()) : undefined;
  if (styled && !highlighted) return undefined;

  const last = lastWhere(lines, row => !!row && !/^ ?\[[^\]]+\] +\d/.test(row));
  const content = lines.slice(firstBody, last + 1).filter(Boolean).map(row => row.trim());
  if (!content.length || lines.slice(firstBody, last + 1).some(row => row && (rule.test(row.trim()) || !/^ {2,}/.test(row)))) return undefined;

  const joined = content.join(' ');
  const end = content.at(-1);
  const escapeFooter = !!end && exitFooters.includes(end);
  const shown = content.slice(0, escapeFooter ? -1 : undefined);
  const starts = (label: string) => content.some(row => row.startsWith(label));
  // Text alone names a 2.1.354 Config tab from its search box's footer too; the keyboard is then not on the tabs.
  const searching = [searchFooter, narrowFooters.search].some(footer => joined.endsWith(footer));
  const overview = [
    escapeFooter && /^Version: +\d+\.\d+\.\d+\b/.test(joined) && starts('Session ID:') && starts('Model:'),
    (searching || configFooters.tabs.some(footer => joined.endsWith(footer))) && joined.includes('⌕ Search settings…'),
    escapeFooter && ['Session', 'Current session'].includes(content[0]) && starts('Estimated cost:') && starts('Total duration (wall):') && (starts('Usage:') || starts('Usage by model:')),
    shown.join(' ') === 'No stats yet Stats appear after your first conversation' || ((shown.at(-1) === '↓ stats' || end === narrowFooters.tabs || end === tabsFooter) && joined.includes('Total tokens:') && joined.includes('Less ░')),
  ];
  const verified = claudeSettingsTabs.filter((_, index) => overview[index]);
  // Only a card under the pane's own top edge can be cut: its header alone, quoted in a transcript, is not one.
  const list = !!end && cutListFooter.test(end);
  const clipped = /^▔+$/.test(lines[top - 1] ?? '') && (list || moreBelow.test(end!) || content[0].endsWith(' ↑'))
    ? list ? 'list' as const : 'card' as const : undefined;
  const named = verified[0] ?? (!clipped ? undefined : content[0].startsWith('Version:') ? 'Status' : joined.includes('⌕ Search settings…') ? 'Config' : undefined);
  const tail = content.slice(-2).join(' ');
  // Text-only host captures identify a tab only from a complete, distinctive body.
  if (verified.length > 1 || (highlighted && named && highlighted !== named)) return undefined;
  const tab = highlighted ?? named;
  if (!tab) return undefined;
  // A cut card has no footer to say where the keyboard is: only the tab strip's highlight, filled there and inverse elsewhere, does.
  const navigationReady = clipped ? !!selected?.[0].background && !selected[0].inverse : verified.length === 1 && !searching;
  const body = shown.map(clip);
  // The focused tab strip paints the selected tab; with the keyboard below it, the tab is only in reverse video.
  const headerFocused = selected?.length === 1 ? !selected[0].inverse : undefined;
  const search = lines.findIndex((row, index) => index > top && searchBox.test(row));
  const config = tab === 'Config' && search > top ? readConfig(lines.slice(0, last + 1), search, tail, headerFocused, styled) : undefined;
  const stats = tab === 'Stats' && styled ? readStats(lines.slice(0, last + 1), top, firstBody, !!headerFocused, styled) : undefined;
  return {tab, body, rows: lines.slice(top, last + 1), navigationReady, ...clipped && {clipped}, ...config && {config}, ...stats && {stats}};
}
