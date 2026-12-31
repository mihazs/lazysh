import {clip, limits, none, unliftable, type Lift} from './agentDialogLift';
import {readCodexAsyncScreen} from './agentDialogLiftCodexAsync';
import {liftCodexHooks} from './agentDialogLiftCodexHooks';
import {liftCodexResume} from './agentDialogLiftCodexResume';
import {liftFolderTrust} from './agentDialogLiftTrust';

/** A read-only lift of the list dialog Codex has open, from the rows of the terminal screen (the Codex profile of `liftDialog`).
 *
 * Codex draws its dialogs inline at the bottom of the screen: a title, the text that explains it, numbered options with `›` before the
 * highlighted one, and a footer. The shapes were captured from Codex 0.167.0 in a real tmux pane (`src/test/agentDialogs/codex-*.txt`).
 * Fail closed like the Claude profile: a footer that was not captured, a list that does not number 1, 2, 3… or has not exactly one
 * highlighted row is `unliftable`, and the caller points to the terminal.
 *
 * A `request_user_input` question is the same list with its own footer: a `Question 1/2` row, the question, the options with `›` two columns
 * in, and `tab to add notes | enter to submit answer | esc to interrupt`. Enter submits the highlighted option and goes on to the next question;
 * Esc interrupts the turn instead of closing the dialog, so the card offers no Cancel. The notes box (Tab) is a text field and stays in the terminal. */
/** Each captured footer says Enter takes the highlighted row and what Esc does; another footer (a question with notes, a full-screen table) is not read.
 * On the `enter/esc` one (the new-model startup page, `codex-0.180.0-new-model*.txt`) Esc takes the highlighted row too, so there is nothing to cancel. */
const footers = [/^ {2}enter select · esc back$/, /^ {2}enter default · s session · esc back$/, /^ {2}Press enter to confirm or esc to cancel$/, /^ {2}enter continue · esc back · \^c quit$/, /^ {2}enter continue · esc skip$/, /^ {2}enter confirm · esc skip$/, /^ {2}enter\/esc confirm · \^c quit$/];
/** Codex 0.174.0's sign-in pages (`codex-0.174.0-signin*.txt`): `Welcome to Codex ...`, a question, options drawn as `> 1. Sign in with ChatGPT` (a `›` in some builds) with their description a row
 * below and a blank row between them, and `Press ...` footers. Only a page whose footer says Enter continues with the highlighted row is a list; the link and key pages take text or a browser. */
const welcome = /^ {2}Welcome to Codex\b/, pressRow = /^ {2}Press (?:enter|esc) to \S.*$/, welcomeOption = /^([>›] | {2})(\d)\. (\S.*)$/;
const signInGreeting = "Welcome to Codex, OpenAI's command-line coding agent";
const signInPages = [
  {title: 'Choose how you want to use Codex.', back: false, choices: [
    ['Sign in with ChatGPT', 'Usage included with Plus, Pro, Business, and Enterprise plans'],
    ['Sign in with Device Code', 'Sign in from another device with a one-time code'],
    ['Sign in another way', 'Use an API key or another provider'],
  ]},
  {title: 'Sign in another way', back: true, choices: [
    ['Use an OpenAI API key', 'Pay for what you use'],
    ['Use Amazon Bedrock', 'Connect using your AWS credentials'],
    ['Use Google Cloud Vertex AI', 'Connect using your Google Cloud credentials'],
    ['Use a custom provider or gateway', 'Choose a saved configuration or create a new one'],
  ]},
] as const;
/** The update prompt of Codex 0.174.0 (`codex-0.174.0-update.txt`) is a numbered list under `Update available · 0.174.0 → 0.175.0` with its own footer (`enter continue · esc skip`); the first option names the command it runs.
 * Codex 0.174.0's `/theme` picker (`codex-0.174.0-theme.txt`) is an unnumbered list: a title, a hint, a `Type to filter themes...` row, a window of theme names (`›` before the highlighted one, ` (current)` after the saved one)
 * between `↑` and `↓` rows when more exist, and a syntax preview drawn in a column to the right of every row, which is not read. A filter typed into the box is not drawn like the placeholder, so that page stays in the terminal. */
const themeTitle = /^ {2}Select Syntax Theme$/, themeFilter = /^ {2}Type to filter themes\.\.\.(?: {2,}\S.*)?$/, themeRow = /^([› ]) (\S.*?)(?: {2,}\S.*)?$/, themeArrows = /^[↑↓](?: {2,}\S.*)?$/, previewOnly = /^ {20,}\S/;
const narrowThemePreview = /^ {2,5}\d+(?: {2,}| [+-] +)\S/;
/** Any row that offers Enter and Esc, so that a dialog this profile does not know shows the banner instead of nothing. */
export const keyRow = /^ {1,2}(?:Press )?enter\b.*\besc\b/i;
const numbered = /^( {0,2})([› ]) (\d{1,2})\. (\S.*)$/;
/** Codex 0.172 numbers only the first nine rows of a long list and leaves the number of the others blank (`›     GPT-5.6-Luna`). */
const option = /^( {0,2})([› ]) (?:(\d{1,2})\. | {4})(\S.*)$/;
/** The rows Codex draws above and below a window of a list that has more rows. */
const hiddenAbove = /^↑$/, hiddenBelow = /^↓$/;
/** The footers of a question, whole or wrapped over rows by a narrow terminal (which drops the bar where it breaks), compared without their spaces and bars. `notes` is the open notes box. */
const squash = (text: string) => text.replace(/[\s|]+/g, '');
const questionFooters = ['answer', 'all'].flatMap(submit => ['', ' | ←/→ to navigate questions'].map(navigate => squash(`tab to add notes | enter to submit ${submit}${navigate} | esc to interrupt`)));
const notesFooter = /^ {2}tab or esc to clear notes\b/;
const questionStart = /^ {2}tab to add notes\b/;
const progress = /^Question \d+\/\d+ \(\d+ unanswered\)$/;
const rowsBelowFooter = 2;
/** Codex's approval options that add a rule ("Yes, and don't ask again for commands that start with …"). */
const remembers = /\bdon't ask again\b/i;

/** A sign-in page, from the row that greets to the footer rows (`Press ...`, a multiplexer's status row below them is not read). */
function liftWelcome(lines: readonly string[], text: readonly number[]): Lift {
  let last = text.length - 1;
  while (last >= 0 && text.length - 1 - last < rowsBelowFooter && !pressRow.test(lines[text[last]])) last--;
  if (last < 0 || !pressRow.test(lines[text[last]])) return none;
  let first = last;
  while (first > 0 && pressRow.test(lines[text[first - 1]])) first--;
  const hint = text.slice(first, last + 1).map(index => lines[index].trim());
  if (!hint.includes('Press enter to continue')) return unliftable;
  const rows = text.filter(index => index < text[first]);
  const items: {number: number; marked: boolean; row: number; detail: string[]}[] = [];
  let wrappedOption = false;
  for (const index of rows) {
    const row = lines[index];
    const found = welcomeOption.exec(row);
    const item = items.at(-1);
    if (found) items.push({number: Number(found[2]), marked: found[1] !== '  ', row: index, detail: [found[3]]});
    else if (item && /^ {5}\S/.test(row)) item.detail.push(row.trim());
    else if (item && /^\S/.test(row) && lines[index - 1]) {
      // On narrow screens a choice label or description can continue at column zero.
      if (item.detail.length === 1) item.detail[0] += ' ' + row;
      else item.detail.push(row);
      wrappedOption = true;
    } else if (item) return unliftable;
  }
  const head = rows.filter(index => index < (items[0]?.row ?? 0)).map(index => lines[index].trim());
  if (items.length < 2 || items.length > limits.options || items.some((item, index) => item.number !== index + 1) || items.filter(item => item.marked).length !== 1 || head.length < 2 || head.length > limits.body + 2) return unliftable;
  const [, ...about] = head;
  let title = about.pop()!;
  const heading = head.join(' ');
  const page = signInPages.find(({title}) => heading === `${signInGreeting} ${title}`);
  if (wrappedOption || (about.length > 0 && page)) {
    if (!page || hint.length !== (page.back ? 2 : 1) || (page.back && hint[1] !== 'Press esc to go back') ||
      items.length !== page.choices.length || items.some(({detail: [label, ...detail]}, index) =>
        label !== page.choices[index][0] || detail.join(' ') !== page.choices[index][1])) return unliftable;
    title = page.title;
    about.length = 0;
  }
  const options = items.map(({detail: [label, ...detail]}) => ({label: clip(label), ...(detail.length ? {detail: clip(detail.join(' '))} : {})}));
  return {kind: 'dialog', dialog: Object.freeze({title: clip(title), body: about.map(clip), options: Object.freeze(options), highlighted: items.findIndex(item => item.marked), hint,
    ...(hint.some(row => /\besc\b/.test(row)) ? {} : {noCancel: true as const}), signature: JSON.stringify([title, about, options, hint]), rows: Object.freeze(lines.slice(text[0], text[last] + 1))})};
}

/** The `/theme` picker, from its title row to its footer. */
function liftTheme(lines: readonly string[], text: readonly number[], title: number, footer: number): Lift {
  const rows = text.filter(index => index > title && index < footer);
  const [about, filter, ...bodyRows] = rows;
  if (rows.length < 4 || previewOnly.test(lines[about]) || !themeFilter.test(lines[filter])) return unliftable;
  // At narrow widths the diff preview sits below the options with a blank row before its line numbers.
  const preview = bodyRows.findIndex((index, i) => i > 0 && index > bodyRows[i - 1] + 1 && narrowThemePreview.test(lines[index]));
  if (preview >= 0 && !bodyRows.slice(preview).every(index => narrowThemePreview.test(lines[index]))) return unliftable;
  const items: {label: string; marked: boolean}[] = [];
  let previous = false, next = false;
  for (const index of bodyRows.slice(0, preview < 0 ? undefined : preview)) {
    const row = lines[index], found = themeRow.exec(row);
    if (themeArrows.test(row)) {
      if (row.startsWith('↑') && !previous && !items.length) previous = true;
      else if (row.startsWith('↓') && !next && items.length) next = true;
      else return unliftable;
    }
    else if (!previewOnly.test(row) && found && !next) items.push({label: found[2], marked: found[1] === '›'});
    else if (!previewOnly.test(row)) return unliftable;
  }
  if (items.length < 2 || items.length > limits.options || items.filter(item => item.marked).length !== 1) return unliftable;
  const hint = [lines[footer].trim()], body = [lines[about].trim()], options = items.map(item => ({label: clip(item.label)}));
  const listScroll = {previous, next};
  return {kind: 'dialog', dialog: Object.freeze({title: lines[title].trim(), body, options: Object.freeze(options), highlighted: items.findIndex(item => item.marked), hint,
    listScroll, signature: JSON.stringify([lines[title].trim(), body, options, hint, listScroll]), rows: Object.freeze(lines.slice(title, footer + 1))})};
}

// Codex replaces the version with its copy result, and at a narrow width the result alone takes the title row.
const statusCopied = 'Sent Whole status · try pasting';
const statusTitle = new RegExp(`^ {2}(?:>_ Session status {2,}(?:v\\d+\\.\\d+\\.\\d+|${statusCopied})|${statusCopied})$`);
// A custom `model_provider` has no usage action in the footer and no Account field on the Session tab.
const statusFooters = ['  ←/→ tabs · ↑/↓/j/k select · c copy all · u usage settings · esc close', '  ←→  ↑/↓/j/k  c all  u usage  esc',
  '  ←/→ tabs · ↑/↓/j/k select · c copy all · esc close', '  ←→  ↑/↓/j/k  c all  esc'];
const statusTabs = ['Overview', 'Configuration', 'Session'];
const statusTabBar = /^\s*(?:Overview +Configuration +(?:Session|›)|‹ +Configuration +Session)\s*$/;
const statusField = /^ {2}([^ :][^:]*):(?: {2,}\S.*)?$/;

/** The active tab is styled, but its own field labels distinguish the panes even in a plain SSH capture. */
function liftStatus(lines: readonly string[], text: readonly number[]): Lift | undefined {
  const footer = text.slice(-2).find(index => statusFooters.includes(lines[index]));
  if (footer === undefined || text.some(index => index > footer && !/^ \[.+\] /.test(lines[index]))) return;
  const top = text.filter(index => index < footer && statusTitle.test(lines[index])).pop();
  if (top === undefined || footer - top > 26) return unliftable;
  const [tabs, ...body] = lines.slice(top + 1, footer).filter(Boolean);
  if (!tabs || !statusTabBar.test(tabs)) return unliftable;
  const fields = new Set<string>();
  for (const line of body) {
    const name = statusField.exec(line)?.[1];
    if (name && !fields.has(name)) fields.add(name);
    else if (name || !fields.size || !/^ {4,}\S/.test(line)) return unliftable;
  }
  const present = [
    fields.has('Token usage') && fields.has('Limits'),
    fields.has('Permissions') && fields.has('Directory'),
    fields.has('Session') && (fields.has('Account') || fields.has('Collaboration mode')),
  ];
  if (present.filter(Boolean).length !== 1) return unliftable;
  const highlighted = present.indexOf(true), rows = lines.slice(top, footer + 1);
  return {kind: 'dialog', dialog: {id: 'codex-status', title: 'Session status', body, options: statusTabs.map(label => ({label})),
    across: true, statusTabs: true, highlighted, hint: [], rows, signature: JSON.stringify(rows)}};
}

export function liftCodexDialog(screen: readonly string[]): Lift {
  const async = readCodexAsyncScreen(screen);
  if (async) return async.kind === 'choice' ? {kind: 'dialog', dialog: async.dialog} : unliftable;
  const own = liftFolderTrust('codex', screen) ?? liftCodexHooks(screen) ?? liftCodexResume(screen);
  if (own) return own;
  const lines = screen.map(line => line.trimEnd());
  const text = lines.flatMap((line, index) => line ? [index] : []);
  const status = liftStatus(lines, text);
  if (status) return status;
  // A sign-in page greets on its first row and is not a dialog of the inline kind below.
  if (text.length && welcome.test(lines[text[0]])) return liftWelcome(lines, text);
  // A question's footer is spelled out from its first row to the row that completes it (a narrow terminal wraps it); a multiplexer's status row may follow.
  const asked = text.slice(-1 - 2 * rowsBelowFooter).find(index => notesFooter.test(lines[index]) || questionStart.test(lines[index]));
  let footer = asked, last = asked, question = false;
  if (asked !== undefined) {
    if (notesFooter.test(lines[asked])) return unliftable;
    let spelled = '', complete: number | undefined;
    for (const index of text.filter(row => row >= asked)) {
      spelled += squash(lines[index]);
      if (questionFooters.includes(spelled)) {complete = index; break;}
    }
    if (complete === undefined || text.filter(row => row > complete).length > rowsBelowFooter) return unliftable;
    question = true;
    last = complete;
  } else {
    // The footer is the last row of the screen except for a status row a multiplexer draws below it.
    footer = text.slice(-1 - rowsBelowFooter).find(index => keyRow.test(lines[index]));
    if (footer === undefined) return none;
    if (!footers.some(pattern => pattern.test(lines[footer!]))) return unliftable;
    last = footer;
    const themed = text.filter(index => index < footer! && themeTitle.test(lines[index])).pop();
    if (themed !== undefined) return liftTheme(lines, text, themed, footer);
  }
  // The options end above the footer and a blank row, and run up as numbered rows with deeper-indented continuations.
  let end = footer! - 1;
  while (end >= 0 && !lines[end]) end--;
  // A list with more rows than its window shows has a `↓` row under the window.
  const below = hiddenBelow.test(lines[end]?.trim() ?? '');
  if (below) end--;
  // Rows without a number are read only in a list whose ninth row is numbered, so a wrapped description is never taken for one.
  let block = end;
  while (block >= 0 && lines[block]) block--;
  const longList = lines.slice(block + 1, end + 1).some(row => /^ {0,2}[› ] 9\. \S/.test(row));
  const items: {number: number; marked: boolean; margin: number; labelRow: string; wrapped: string[]}[] = [];
  let top = end, wrapped: string[] = [];
  for (; top >= 0 && lines[top]; top--) {
    const found = (longList ? option : numbered).exec(lines[top]);
    if (found) {items.unshift({number: found[3] ? Number(found[3]) : 0, marked: found[2] === '›', margin: found[1].length, labelRow: lines[top], wrapped}); wrapped = [];}
    else if (/^ {4,}\S/.test(lines[top])) wrapped.unshift(lines[top]);
    else break;
  }
  // `top` is now the row above the block; a description row left over has no option above it.
  if (wrapped.length) return unliftable;
  // ... or the `↑` row of a window that is scrolled down: its first row is not the first of the list.
  const above = hiddenAbove.test(lines[top]?.trim() ?? '');
  if (above) top--;
  // A row without a number follows the row before it.
  for (const [index, item] of items.entries()) if (!item.number) item.number = index > 0 ? items[index - 1].number + 1 : 0;
  const base = items[0]?.number;
  const sequence = items.length > 0 && items.every((item, index) => item.number === base + index && item.margin === items[0].margin) && (base === 1) === !above && base > 0;
  if (!sequence || items.length < 2 || items.length > limits.options || items.filter(item => item.marked).length !== 1) return unliftable;
  // Above the options: the explaining text in paragraphs a blank row apart, up to the first gap of two blank rows (the history is above it).
  const about: string[] = [];
  let first = top, start = top;
  while (first >= 0 && !lines[first]) first--;
  if (top - first > 2) return unliftable;
  let gap = 0;
  for (let index = first; index >= 0 && gap < 2; index--) {
    if (lines[index]) {about.unshift(lines[index].trim()); gap = 0; start = index;} else gap++;
    if (about.length > limits.body + 1) return unliftable;
  }
  const [head, ...rest] = about;
  if (!head) return unliftable;
  // A question's first row counts its place among the questions; the question itself is the title.
  if (question && (!progress.test(head) || !rest.length)) return unliftable;
  const [title, ...body] = question ? [rest.join(' '), head] : about;
  const options = items.map(({labelRow, wrapped: more}) => {
    const prefix = labelRow.length - labelRow.replace(option, '$4').length;
    const [label, ...columns] = labelRow.slice(prefix).split(/ {2,}/);
    // Where the description starts: a wrapped row that starts left of it continues the label (a narrow terminal wraps both columns).
    const gapAt = / {2,}(?=\S)/.exec(labelRow.slice(prefix)), detailAt = gapAt ? prefix + gapAt.index + gapAt[0].length : undefined;
    let name = label;
    const detail = [...columns];
    for (const row of more) {
      const [piece, ...tail] = row.trim().split(/ {2,}/);
      // An option with no description column that wraps (the update command on a phone's width) is a longer label.
      // ... and the standalone installer's address wraps after a slash, where there is no space to restore.
      if (detailAt === undefined) name += /\S\/$/.test(name) ? row.trim() : ` ${row.trim()}`;
      else if (row.length - row.trimStart().length < detailAt) {name += ` ${piece}`; detail.push(...tail);}
      else detail.push(row.trim().replace(/ {2,}/g, ' '));
    }
    const note = detail.join(' ');
    return {label: clip(name), ...(note ? {detail: clip(note)} : {}), ...(remembers.test(name) ? {remember: true as const} : {})};
  });
  const hint = question ? [] : [lines[footer!].trim()];
  const noCancel = question || hint[0].startsWith('enter/esc ');
  const listScroll = title === 'Select Model and Effort' && hint[0] === 'enter select · esc back' ? {previous: above, next: below} : undefined;
  return {kind: 'dialog', dialog: Object.freeze({title: clip(title), body: body.map(clip), options: Object.freeze(options), highlighted: items.findIndex(item => item.marked), hint,
    ...(noCancel ? {noCancel: true as const} : {}), ...(above || below ? {more: true as const} : {}), ...(listScroll ? {listScroll} : {}), signature: JSON.stringify([title, body, options, hint, question, listScroll]), rows: Object.freeze(lines.slice(start, last! + 1))})};
}
