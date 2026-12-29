import {clip, lastWhere, rule, unliftable, type Lift} from './agentDialogLift';

/** Claude Code's `/install-github-app` wizard as 2.1.326 and 2.1.354 draw it (`src/test/agentDialogs/claude-*-github-app-*`): a rule, `Install GitHub App`, the page's name, its text or rows and a footer.
 * Only the recorded pages are answered (the repository field, a `Continue`, a two-row list, the workflow check list); any other page of the wizard is `unread` and stays as the terminal draws it. */
export type GithubPage = Readonly<{body: readonly string[]; hint: string; rows: readonly string[]}> & Readonly<
  | {kind: 'choice'; options: readonly string[]; highlighted: number}
  | {kind: 'multi'; options: readonly Readonly<{label: string; detail?: string; checked: boolean}>[]; selected: number; back?: true; /** 2.1.326: confirming writes to the repository with no further question. */ writes?: true}
  | {kind: 'input'; label: string}>;

export const githubAppTitle = 'Install GitHub App';
const footers = {
  next: /^(?:↑\/↓ to (?:navigate|select) · )?enter to continue · esc to cancel$/i,
  check: /^(?:↑\/↓ to navigate · )?space to toggle · enter to (?:continue|confirm) · esc to (?:go back|cancel)$/i,
  confirm: /^(?:↑\/↓ to navigate · )?enter to confirm · esc to cancel$/i,
  exit: /^Press any key to exit$/,
};
const numberedRow = /^ {2}([❯ ]) \d\. (\S.*)$/, checkRow = /^ {2}([❯ ]) (\[[✔ ]\] \S.*)$/, confirmRow = /^ {2}([❯ ]) (No, cancel|Yes, make these changes)$/;
const joined = (rows: readonly string[]) => rows.map(row => row.trim()).join(' ');

/** The rows that `row` starts, each with its wrapped rows, exactly one of them marked, and the other text of the page. */
function list(content: readonly string[], row: RegExp) {
  const items: {marked: boolean; parts: string[]}[] = [], rest: string[] = [];
  let inside = false;
  for (const line of content) {
    const start = row.exec(line);
    if (start) items.push({marked: start[1] === '❯', parts: [start[2]]});
    else if (inside && /^ {6,}\S/.test(line)) items[items.length - 1].parts.push(line.trim());
    else {inside = false; if (line) rest.push(line.trim()); continue;}
    inside = true;
  }
  const marked = items.findIndex(item => item.marked);
  return items.length > 1 && items.filter(item => item.marked).length === 1 && !rest.some(text => text.startsWith('❯')) ? {items, rest, marked} : undefined;
}

export function readGithubApp(screen: readonly string[]): GithubPage | 'unread' | undefined {
  const lines = screen.map(line => line.trimEnd());
  const top = lastWhere(lines, (line, index) => line === `  ${githubAppTitle}` && rule.test(lines[index - 1]?.trim() ?? ''));
  if (top < 0 || lines.slice(top + 1).some(line => rule.test(line.trim()))) return undefined;
  // The footer is the last run of rows that reads as one; only a multiplexer's status rows may be drawn under it.
  const blocks: {start: number; rows: string[]}[] = [];
  for (let index = top + 1; index < lines.length; index++) {
    if (!lines[index]) continue;
    const last = blocks.at(-1);
    if (last && last.start + last.rows.length === index) last.rows.push(lines[index]); else blocks.push({start: index, rows: [lines[index]]});
  }
  const at = lastWhere(blocks, block => Object.values(footers).some(footer => footer.test(joined(block.rows))));
  if (at < 0 || blocks.slice(at + 1).reduce((count, block) => count + block.rows.length, 0) > 2) return 'unread';
  const {start, rows: footerRows} = blocks[at], hint = joined(footerRows);
  const content = lines.slice(top + 1, start), text = content.filter(Boolean).map(row => row.trim()), page = text[0] ?? '';
  const shared = {hint, rows: Object.freeze(lines.slice(top, start + footerRows.length))};
  if (footers.exit.test(hint)) return {...shared, kind: 'choice', body: text, options: [], highlighted: -1};
  const choose = (row: RegExp): GithubPage | 'unread' => {
    const found = list(content, row);
    return found ? {...shared, kind: 'choice', body: found.rest, options: found.items.map(item => item.parts.join(' ')), highlighted: found.marked} : 'unread';
  };
  if (footers.check.test(hint) && /^(?:workflows|Select GitHub workflows to install)$/.test(page)) {
    const found = list(content, checkRow);
    if (!found) return 'unread';
    const options = found.items.map(({parts: [first, ...wrapped]}) => {
      // 2.1.354 puts the description under the label, 2.1.326 after a dash.
      const name = first.slice(4), [label, ...rest] = name.includes(' - ') ? [name, ...wrapped].join(' ').split(' - ') : [name, wrapped.join(' ')];
      return {label: clip(label), ...(rest.join(' - ') ? {detail: clip(rest.join(' - '))} : {}), checked: first[1] !== ' '};
    });
    return {...shared, kind: 'multi', body: found.rest, options, selected: found.marked, ...(/go back$/i.test(hint) ? {back: true as const} : {}), ...(/enter to confirm/i.test(hint) ? {writes: true as const} : {})};
  }
  if (footers.confirm.test(hint) && page === 'last check') return choose(confirmRow);
  if (!footers.next.test(hint)) return 'unread';
  if (/^(?:Set up )?GitHub Actions$/.test(page)) return choose(numberedRow);
  if (page === 'repository') {
    // Only the empty field: a line sent into one that holds text would be appended to it.
    return text.includes('> owner/repo') ? {...shared, kind: 'input', body: text.filter(row => row !== '> owner/repo'), label: 'owner/repo'} : 'unread';
  }
  return /^(?:setup warnings|app installation|Install the Claude GitHub App)$/i.test(page) && !text.some(row => row.startsWith('❯'))
    ? {...shared, kind: 'choice', body: text, options: ['Continue'], highlighted: 0} : 'unread';
}

/** The wizard's list pages as a dialog card; its field, its check list and an unrecorded page are left to the typed model. */
export function liftGithubApp(screen: readonly string[]): Lift | undefined {
  const page = readGithubApp(screen);
  if (!page) return undefined;
  if (page === 'unread' || page.kind !== 'choice') return unliftable;
  const body = page.body.map(clip);
  return {kind: 'dialog', dialog: Object.freeze({id: 'github-app', title: githubAppTitle, body, options: Object.freeze(page.options.map(label => ({label: clip(label)}))), highlighted: page.highlighted,
    hint: [page.hint], signature: JSON.stringify([body, page.options]), rows: page.rows})};
}
