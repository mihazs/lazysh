import {clip, lastWhere, rule} from './agentDialogLift';

export const claudePermissionTabs = ['Recently blocked', 'Allow', 'Ask', 'Deny', 'Auto mode', 'Workspace'] as const;
/** The first sentence of each tab as Claude Code 2.1.326 and 2.1.354 write it, so a text-only capture names the tab. */
const intros = [['No recent blocks.'], ["Claude Code won't ask before using allowed tools.", "Claude Code won't ask to use these tools."],
  ['Claude Code will always ask for confirmation'], ['Claude Code will always reject requests'], ['Extra rules for auto mode.'], ['Claude Code can read files in the workspace']];
/** Every footer of the panes where Left and Right switch tabs; a search being typed has another one and is not read. */
const footers = [
  '↓ to navigate · ←/→ to switch · / to search · esc to close',
  '↑/↓ to navigate · ←/→ to switch · / to search · enter to select · esc to close',
  '↓ to navigate · ←/→ to switch · esc to close',
  '←/→ to switch · enter to select · esc to close',
  '←/→ to switch · esc to close',
  '/ to search · esc to close',
  '←/→ to switch · ↓ to select · Esc to cancel',
  '↑/↓ to navigate · Enter to select · ←/→ to switch · Esc to cancel',
];
const strip = ['Permissions', ...claudePermissionTabs].join(' ');
const words = (rows: readonly string[]) => rows.join(' ').trim().split(/\s+/).join(' ');

export function readClaudePermissions(screen: readonly string[]) {
  const lines = screen.map(row => row.trimEnd());
  const top = lastWhere(lines, row => /^ {2,3}Permissions +Recently\b/.test(row));
  const firstBody = lines.indexOf('', top);
  // A multiplexer draws its status row under the pane.
  const last = lastWhere(lines, row => !!row && !/^ ?\[[^\]]+\] +\d/.test(row));
  if (top < 0 || firstBody < 0 || words(lines.slice(top, firstBody)) !== strip) return undefined;
  if (lines.slice(firstBody, last + 1).some(row => row && (rule.test(row.trim()) || !/^ {2,}/.test(row)))) return undefined;
  const footer = lastWhere(lines, (row, index) => !row && index < last) + 1;
  if (footer <= firstBody || !footers.includes(words(lines.slice(footer, last + 1)))) return undefined;
  const content = lines.slice(firstBody, footer).map(row => row.trim()).filter(Boolean);
  // Older versions number the rows: only the recorded drawings are read.
  if (content.some(row => /^(?:❯ )?\d\. /.test(row))) return undefined;
  const shown = words(content);
  const tab = intros.findIndex(forms => forms.some(intro => shown.startsWith(intro)));
  if (tab < 0) return undefined;
  // The search box and the two rows that would add something are controls, which this read-only view does not offer.
  const body = content.filter(row => !/^[╭╰]|⌕|^(?:❯ )?Add (?:a new rule|directory)…$/.test(row)).map(row => clip(row.replace(/^❯ +/, '')));
  return {tab, body, rows: lines.slice(top, last + 1)};
}
