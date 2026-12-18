import {clip, lastWhere, rule} from './agentDialogLift';
import type {StyledRun} from './terminalAdapter';

export const claudeSettingsTabs = ['Status', 'Config', 'Usage', 'Stats'] as const;
const claudeSettingsHeader = /^ {2,3}Settings +Status +Config +Usage(?: +Stats)?$/;
type SettingsTab = typeof claudeSettingsTabs[number];

export type ClaudeSettingsScreen = Readonly<{
  tab: SettingsTab;
  body: readonly string[];
  rows: readonly string[];
  navigationReady: boolean;
}>;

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
  const selected = tabRows?.flatMap(runs => runs.filter(run => run.bold && run.background && run.text.trim()));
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
  return {tab, body, rows: lines.slice(top, last + 1), navigationReady};
}
