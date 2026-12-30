import {clip, lastWhere, rule} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

export const claudeSettingsTabs = ['Status', 'Config', 'Usage', 'Stats'] as const;
const claudeSettingsHeader = /^ {2,3}Settings +Status +Config +Usage(?: +Stats)?$/;
type SettingsTab = typeof claudeSettingsTabs[number];

export type ConfigRow = Readonly<{label: string; value: string; current: boolean}>;
/** The Config list as Claude Code 2.1.326 (boxed search) and 2.1.354 draw it in a wide pane: `tabs`, `search` and `list` are the three places the keyboard focus can be (the search box is never typed into). */
export type ClaudeConfig = Readonly<{focus: 'tabs' | 'search' | 'list'; rows: readonly ConfigRow[]; current: number; changeable: boolean; hidden: number}>;

export type ClaudeSettingsScreen = Readonly<{
  tab: SettingsTab;
  body: readonly string[];
  rows: readonly string[];
  navigationReady: boolean;
  /** The pane cuts the card off before its footer: `list` when the Config list's own cut footer shows the keyboard is in it. */
  clipped?: 'list' | 'card';
  /** Only an unfiltered, wide Config list with every row on one line. */
  config?: ClaudeConfig;
}>;

/** A row Enter flips: Claude Code draws every such setting as exactly `on` or `off`. */
export const isConfigSwitch = (row?: ConfigRow) => row?.value === 'on' || row?.value === 'off';

/** 2.1.354 in a narrow pane: every setting takes two rows there, so these footers come with no rows to offer. */
const narrowFooters = {tabs: '←/→ to switch · esc to close', search: '↑ to switch tabs · esc to go back'};
/** What 2.1.354 writes under Config and under Stats with its overview, and under Config with the keyboard in the search box. */
const tabsFooter = '↓ to navigate · ←/→ to switch · esc to close', searchFooter = '↓ to navigate · ↑ to switch tabs · esc to go back';
/** Each pair is what 2.1.326 and 2.1.354 write. */
const configFooters = {
  tabs: ['←/→/tab to switch · ↓ to return · Esc to close', tabsFooter, narrowFooters.tabs],
  search: ['Type to filter · Enter/↓ to select · ↑ to tabs · Esc to clear', searchFooter, narrowFooters.search],
};
const listFooter = /^(?:(?:Enter\/Space to change · )?\/ to search · Esc to close|↑\/↓ to navigate · (?:space to toggle · |enter to open · )?\/ to search · esc to close)$/;
const exitFooters = ['Esc to cancel', '←/→ to switch · esc to close'];
/** How Claude Code 2.1.354 ends a card a narrow pane cuts off: more below (or, scrolled, above), or the Config list's footer cut short. */
const cutListFooter = /^(?:space to toggle · \/ to search|\/ to search · enter to open) · esc(?: to(?: close)?)?$/;
const moreBelow = /^↓ \d+ more$| ↓$/;

function readConfig(lines: readonly string[], search: number, footer: string): ClaudeConfig | undefined {
  const focus = configFooters.tabs.includes(footer) ? 'tabs' : configFooters.search.includes(footer) ? 'search'
    : listFooter.test(footer) ? 'list' : undefined;
  const rows = lines.slice(search + 1, -1).flatMap<ConfigRow>(line => {
    const row = /^ {2,3}(?:(❯)| ) (\S.*)$/.exec(line);
    const [label, value, ...extra] = row?.[2].split(/ {2,}/) ?? [];
    return value && !extra.length ? [{label, value, current: !!row![1]}] : [];
  });
  const current = rows.findIndex(row => row.current);
  // A short pane draws part of the list and counts the rest above and below it.
  const hidden = lines.slice(search + 1, -1).reduce((sum, line) => sum + Number(/^ {3,5}[↑↓] (\d+) more\b/.exec(line)?.[1] ?? 0), 0);
  if (focus && !rows.length && Object.values(narrowFooters).includes(footer)) return {focus, rows, current: -1, changeable: false, hidden: 0};
  return focus && current >= 0 && rows.filter(row => row.current).length === 1
    ? {focus, rows, current, changeable: footer.startsWith('Enter/Space') || footer.includes('space to toggle'), hidden} : undefined;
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
  // Text-only host captures identify a tab only from a complete, distinctive body.
  if (verified.length > 1 || (highlighted && named && highlighted !== named)) return undefined;
  const tab = highlighted ?? named;
  if (!tab) return undefined;
  // A cut card has no footer to say where the keyboard is: only the tab strip's highlight, filled there and inverse elsewhere, does.
  const navigationReady = clipped ? !!selected?.[0].background && !selected[0].inverse : verified.length === 1 && !searching;
  const body = shown.map(clip);
  const search = lines.findIndex((row, index) => index > top && row.includes('⌕ Search settings…'));
  const config = tab === 'Config' && end && search > top ? readConfig(lines.slice(0, last + 1), search, end) : undefined;
  return {tab, body, rows: lines.slice(top, last + 1), navigationReady, ...clipped && {clipped}, ...config && {config}};
}
