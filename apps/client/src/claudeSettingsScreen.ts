import {clip, lastWhere, rule} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

export const claudeSettingsTabs = ['Status', 'Config', 'Usage', 'Stats'] as const;
const claudeSettingsHeader = /^ {2,3}Settings +Status +Config +Usage(?: +Stats)?$/;
type SettingsTab = typeof claudeSettingsTabs[number];

export type ConfigRow = Readonly<{label: string; value: string; current: boolean}>;
/** The Config list as Claude Code 2.1.326 draws it in a wide pane: `tabs`, `search` and `list` are the three places the keyboard focus can be (the search box is never typed into). */
export type ClaudeConfig = Readonly<{focus: 'tabs' | 'search' | 'list'; rows: readonly ConfigRow[]; current: number; changeable: boolean; hidden: number}>;

export type ClaudeSettingsScreen = Readonly<{
  tab: SettingsTab;
  body: readonly string[];
  rows: readonly string[];
  navigationReady: boolean;
  /** Only an unfiltered, wide Config list with every row on one line. */
  config?: ClaudeConfig;
}>;

/** A row Enter flips: Claude Code draws every such setting as exactly `on` or `off`. */
export const isConfigSwitch = (row?: ConfigRow) => row?.value === 'on' || row?.value === 'off';

const configFooters = {
  tabs: '←/→/tab to switch · ↓ to return · Esc to close',
  search: 'Type to filter · Enter/↓ to select · ↑ to tabs · Esc to clear',
} as const;

function readConfig(lines: readonly string[], box: number, footer: string): ClaudeConfig | undefined {
  const focus = footer === configFooters.tabs ? 'tabs' : footer === configFooters.search ? 'search'
    : /^(?:Enter\/Space to change · )?\/ to search · Esc to close$/.test(footer) ? 'list' : undefined;
  const rows = lines.slice(box + 1, -1).flatMap<ConfigRow>(line => {
    const row = /^ {3}(?:(❯)| ) (\S.*)$/.exec(line);
    const [label, value, ...extra] = row?.[2].split(/ {2,}/) ?? [];
    return value && !extra.length ? [{label, value, current: !!row![1]}] : [];
  });
  const current = rows.findIndex(row => row.current);
  // A short pane draws part of the list and counts the rest above and below it.
  const hidden = lines.slice(box + 1, -1).reduce((sum, line) => sum + Number(/^ {3,5}[↑↓] (\d+) more\b/.exec(line)?.[1] ?? 0), 0);
  return focus && current >= 0 && rows.filter(row => row.current).length === 1
    ? {focus, rows, current, changeable: footer.startsWith('Enter/Space'), hidden} : undefined;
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
  const escapeFooter = end === 'Esc to cancel';
  const starts = (label: string) => content.some(row => row.startsWith(label));
  const overview = [
    escapeFooter && /^Version: +\d+\.\d+\.\d+\b/.test(joined) && starts('Session ID:') && starts('Model:'),
    joined.endsWith('←/→/tab to switch · ↓ to return · Esc to close') && joined.includes('⌕ Search settings…'),
    escapeFooter && ['Session', 'Current session'].includes(content[0]) && starts('Estimated cost:') && starts('Total duration (wall):') && starts('Usage:'),
    joined === 'No stats yet Stats appear after your first conversation' || (end === '↓ stats' && joined.includes('Total tokens:') && joined.includes('Less ░')),
  ];
  const verified = claudeSettingsTabs.filter((_, index) => overview[index]);
  // Text-only host captures identify a tab only from a complete, distinctive body.
  if (verified.length > 1 || (highlighted && verified.length && highlighted !== verified[0])) return undefined;
  const tab = highlighted ?? verified[0];
  if (!tab) return undefined;
  const navigationReady = verified.length === 1;
  const body = content.slice(0, escapeFooter ? -1 : undefined).map(clip);
  const box = lines.findIndex((row, index) => index > top && row.trim().startsWith('╰') && lines[index - 2]?.trim().startsWith('╭'));
  const config = tab === 'Config' && end && box > top && joined.includes('⌕ Search settings…')
    ? readConfig(lines.slice(0, last + 1), box, end) : undefined;
  return {tab, body, rows: lines.slice(top, last + 1), navigationReady, ...config && {config}};
}
