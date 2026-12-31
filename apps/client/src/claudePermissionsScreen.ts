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
/** The last row of the pane: a multiplexer draws its status row under it. */
const lastRow = (lines: readonly string[]) => lastWhere(lines, row => !!row && !/^ ?\[[^\]]+\] +\d/.test(row));

/** The Allow, Ask or Deny list under its search box: the rules it shows and the one `❯` is on (-1: none). Fail closed: any other row gives no list. */
function readRules(lines: readonly string[], base: number) {
  const search = lastWhere(lines, row => /^\s*[⌕╰]/.test(row));
  if (search < 0) return undefined;
  const intro = lines.slice(0, search).map(row => row.trim()).filter(row => row && !/^[╭│]|⌕/.test(row));
  const row = new RegExp(`^ {${base}}(❯ |  )(\\S.*)$`), wrapped = new RegExp(`^ {${base + 4},}(\\S.*)$`);
  const labels: string[] = [], hidden: string[] = [];
  let current = -1, open = false;
  for (const line of lines.slice(search + 1).filter(Boolean)) {
    const more = open ? wrapped.exec(line) : null, found = row.exec(line);
    if (more) labels[labels.length - 1] = clip(`${labels.at(-1)} ${more[1]}`);
    else if (!found) return undefined;
    else if (/^[↑↓] \d+ more/.test(found[2])) {hidden.push(found[2]); open = false;}
    else if (found[2] === 'Add a new rule…') open = false;
    else {
      if (found[1] === '❯ ') current = labels.length;
      labels.push(clip(found[2])); open = true;
    }
  }
  return labels.length ? {intro, labels, current, hidden} : undefined;
}

export function readClaudePermissions(screen: readonly string[]) {
  const lines = screen.map(row => row.trimEnd());
  const top = lastWhere(lines, row => /^ {2,3}Permissions +Recently\b/.test(row));
  const firstBody = lines.indexOf('', top);
  const last = lastRow(lines);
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
  const list = tab >= 1 && tab <= 3 ? readRules(lines.slice(firstBody, footer), lines[top].search(/\S/)) : undefined;
  return {tab, body, rows: lines.slice(top, last + 1), ...list && {rules: list}};
}

const deleteTitle = /^ {2,3}Delete (?:(?:allow|ask|deny) rule|(?:allowed|ask|denied) tool)\?$/;
/** What Claude Code 2.1.354 and 2.1.326 ask before they delete a rule, under the rule's own text. */
const deletePages = [
  {question: 'Claude Code stops applying this rule.', options: ['Yes, delete', 'No, cancel'], footer: 'enter to confirm · esc to cancel'},
  {question: 'Are you sure you want to delete this permission rule?', options: ['Yes', 'No'], footer: 'Enter to confirm · Esc to cancel'},
];

export function readClaudeRuleDelete(screen: readonly string[]) {
  const lines = screen.map(row => row.trimEnd());
  const top = lastWhere(lines, (row, index) => deleteTitle.test(row) && rule.test(lines[index - 1]?.trim() ?? ''));
  if (top < 0) return undefined;
  const end = lastRow(lines);
  const [about, question, choices, footer, ...more] = lines.slice(top + 1, end + 1).join('\n').trim().split(/\n{2,}/).map(block => block.split('\n'));
  if (!footer || more.length) return undefined;
  const page = deletePages.find(each => words(question) === each.question && words(footer) === each.footer);
  // The first row lost its indent to the trim above.
  const rows = choices.map(row => /^\s*(❯)? *(\S.*)$/.exec(row)!);
  if (!page || rows.map(row => row[2]).join('\n') !== page.options.join('\n') || rows.filter(row => row[1]).length !== 1) return undefined;
  return {title: lines[top].trim(), body: [...about.map(row => row.trim()), page.question].map(clip), options: page.options,
    highlighted: rows.findIndex(row => row[1]), hint: page.footer, rows: lines.slice(top, end + 1)};
}
