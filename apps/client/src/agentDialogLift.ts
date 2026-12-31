import {liftFolderTrust} from './agentDialogLiftTrust';
import {liftClaudeHooks} from './agentDialogLiftHooks';
import {liftClaudeChangelog} from './agentDialogLiftChangelog';
import {liftGithubApp} from './agentDialogLiftGithubApp';
import {claudeSettingsTabs, readClaudeSettings, type ClaudeConfig, type ClaudeStats} from './claudeSettingsScreen';
import {claudePermissionTabs, readClaudePermissions, readClaudeRuleDelete} from './claudePermissionsScreen';
import type {StyledRun} from './terminalAdapter';
import {claudeAskHeader} from './agentQuestionPage';

/** A read-only lift of the list dialog Claude Code has open, from the rows of the terminal screen.
 *
 * Display only, and fail closed: a screen that is not one whole, simple list dialog (a second list, tabs, check boxes, a text
 * field, a footer this profile does not know, another agent's dialog) is `unliftable` and can be shown read-only. The shapes were captured from Claude Code 2.1.318 in a real tmux pane (`src/test/agentDialogs`). */
type MemoryFile = Readonly<{label:string;detail?:string}>;
export type MemoryFocus = Readonly<{focus:'files'|'toggle';value:'on'|'off';files:readonly MemoryFile[];selectedFile:number;clipped:boolean;identity:string}>;
export type LiftedDialog = Readonly<{
  title: string;
  /** Text between the title and the options, such as the folder a trust prompt asks about. */
  body: readonly string[];
  /** `remember`: choosing it keeps a permission rule the agent will not ask about again, so a tap needs its own confirmation. */
  options: readonly Readonly<{label: string; detail?: string; remember?: true; /** Choosing it installs a new version of the agent, so a tap needs its own confirmation. */ installs?: true; /** Shown, never chosen from the card. */ unavailable?: true; /** Not a row of the TUI: choosing it presses this key on the highlighted row. */ key?: 't' | 'Space'; /** Set by the dock from `agentDialogModel`: a choice that needs a second tap naming its consequence. */ danger?: 'caution' | 'dangerous'}>[];
  /** A typed profile may name its dialog; otherwise the model and dock classify it with `danger`. */ id?: string;
  /** The option the TUI highlights now. */
  highlighted: number;
  /** What the dialog says about its keys, the footer last. */
  hint: readonly string[];
  /** Esc does nothing useful here (it interrupts the agent's turn in a Codex question, and a first-run page has nowhere to go back to), so the card offers no Cancel. */
  noCancel?: true;
  /** A Claude Settings card the pane cuts off: Close still works, whatever `noCancel` says about its tabs. */
  clipped?: 'list' | 'card';
  /** A Codex async queue question: only a host with exact screen-guarded keys may answer it. */
  asyncQuestion?: true;
  /** The options sit side by side (OpenCode's buttons): Left and Right move the highlight, where a list takes Up and Down. */
  across?: true;
  /** A focused memory switch: Space requests this new value, never Enter. */
  toggle?: 'on' | 'off';
  /** Both focus groups remain visible; a clipped file path never grants a select/toggle action. */
  memory?: MemoryFocus;
  /** Claude Settings, Config tab: its rows and where the keyboard is, for the switches the card offers. */
  settingsConfig?: ClaudeConfig;
  /** Claude's Allow, Ask or Deny rules as listed: `current` is the row `❯` is on (-1: none), `hidden` the pane's "N more" rows. */
  permissionRules?: Readonly<{intro: readonly string[]; labels: readonly string[]; current: number; hidden: readonly string[]}>;
  /** Choosing a row only moves the highlight there, which shows its details; the key options act on it. */
  browse?: true;
  settingsStats?: ClaudeStats;
  /** Horizontal movement activates a status tab immediately, without Enter. */
  statusTabs?: true;
  /** More rows exist than the list shows (Codex draws `↑` and `↓` rows around a window of its list): the card can indicate that the visible list is partial. */
  more?: true;
  /** A recognized list that can move into additional rows without choosing an option. */
  listScroll?: Readonly<{previous: boolean; next: boolean}>;
  /** Same title, body, options and footer: the dialog a person saw is the dialog an answer is sent to. */
  signature: string;
  /** The dialog's own rows, from its text down to its footer, as the screen drew them: what the host compares the pane with before a key. */
  rows: readonly string[];
}>;
/** `none`: no dialog footer on the screen. `unliftable`: a dialog is open that this profile cannot read exactly. */
export type Lift = Readonly<{kind: 'none' | 'unliftable'} | {kind: 'dialog'; dialog: LiftedDialog}>;
export const none: Lift = {kind: 'none'}, unliftable: Lift = {kind: 'unliftable'};

/** The Claude Code 2.1.x profile is data: Esc leaves the dialog, and one of these footers says Enter takes the highlighted row.
 * 2.1.354 writes its key names in lower case, so every footer is matched in either case. */
export const escape = /\bEsc to (?:cancel|close|go back|dismiss|clear|reject(?: all)?)\b|\bctrl\+g to edit in\b/i;
const editorHint = /\bctrl\+g to edit in\b/g;
const enterTakesRow = [/\bEnter to (?:select|confirm|continue|set as default|save)\b/i, /\bType to search\b/i, /\bctrl\+g to edit in\b/];
// These belong to a question dialog, which has its own card.
const questionRows = /Type something|Chat about this/;
// 2.1.354 replaces "Type something" with the typed text and has no "Chat about this": its header still says whose dialog this is.
const isQuestion = (rows: readonly string[]) => rows.some(row => questionRows.test(row) || claudeAskHeader.test(row));
// Claude Code 2.1.326 draws the top of a dialog as a row of ▔ (older versions: ─), and a tip drawn over it leaves one ▔ at the end.
export const rule = /^(?:[─▔]{20,}|.*\S ▔)$/;
const marker = /^ {0,3}❯ \S/;
// A number may be followed by more than one space (`4.  Sonnet`); the row's own number and a `▸` (More models) are not part of its label.
const numberedMark = /^ {0,3}❯ \d\.\s+\S/;
const rowPrefix = /^(?:\d\.|▸)\s+/;
const checkbox = /^(?:\[.?\]|[☐☑☒])/;
// An unnumbered row wraps under its own column, so a narrow pane draws it like two rows: these known rows are put back together, or the arrow count would be wrong.
const wrappable = ['Use this and all future MCP servers in this project', 'Continue without using this MCP server'];
const continues = (row: string, text: string) => wrappable.some(label => label.startsWith(`${row} ${text}`));
/** First-run pages of Claude Code 2.1.326 that have no rule and no footer (`src/test/agentDialogs/claude-2.1.326-firstrun-theme.txt`): the row its title starts on (a narrow terminal wraps it over
 * more rows, up to the row `body` starts on), then a list of unnumbered rows (`❯` before the highlighted one, `✔` before the saved one) that Enter chooses from. Esc has no page to go back to. */
// The sign-in method page numbers its rows and wraps a long one under its label. A phone's pane wraps its title before "with your Claude".
const firstRunPages = [{title: /^ {1,2}Choose the text style\b/, body: /^ {1,2}To change this later\b/, numbered: false},
  {title: /^ {1,2}Claude Code can be used\b/, body: /^ {1,2}Select login method:$/, numbered: true}];
export const limits = {options: 12, body: 12, hint: 4, text: 300};
const indent = (line: string) => line.length - line.trimStart().length;
export const lastWhere = <T>(items: readonly T[], test: (item: T, index: number) => boolean) => { let index = items.length; while (--index >= 0 && !test(items[index], index)); return index; };
export const clip = (text: string) => text.length > limits.text ? `${text.slice(0, limits.text - 1)}…` : text;

/** The list dialog, or one of the read-only list panes that the list reader does not take. */
export const liftDialog = (screen: readonly string[], styled?: readonly (readonly StyledRun[])[]): Lift => {
  const trust = liftFolderTrust('claude', screen);
  if (trust) return trust;
  const pane = liftClaudeHooks(screen) ?? liftClaudeChangelog(screen) ?? liftGithubApp(screen);
  if (pane) return pane;
  const settings = readClaudeSettings(screen, styled);
  if (settings) return {kind: 'dialog', dialog: {
    id: 'claude-settings', title: 'Settings', body: settings.body,
    options: claudeSettingsTabs.map(label => ({label})), highlighted: claudeSettingsTabs.indexOf(settings.tab), across: true,
    hint: [], rows: settings.rows, signature: JSON.stringify([settings.tab, settings.rows]),
    ...settings.navigationReady || settings.config || settings.stats ? {} : {noCancel: true}, ...settings.clipped && {clipped: settings.clipped},
    ...settings.config && {settingsConfig: settings.config}, ...settings.stats && {settingsStats: settings.stats},
  }};
  const permissions = readClaudePermissions(screen);
  if (permissions) return {kind: 'dialog', dialog: {
    id: 'claude-permissions', title: 'Permissions', body: permissions.body,
    options: claudePermissionTabs.map(label => ({label})), highlighted: permissions.tab, across: true,
    hint: [], rows: permissions.rows, signature: JSON.stringify([permissions.tab, permissions.rows]), ...permissions.rules && {permissionRules: permissions.rules},
  }};
  const removal = readClaudeRuleDelete(screen);
  if (removal) return {kind: 'dialog', dialog: {
    id: 'claude-permission-delete', title: removal.title, body: removal.body, options: removal.options.map(label => ({label})), highlighted: removal.highlighted,
    hint: [removal.hint], rows: removal.rows, signature: JSON.stringify([removal.title, removal.body]),
  }};
  const lifted = liftList(screen);
  return lifted.kind === 'unliftable' || screen.some(row => memoryFooter.test(row)) ? liftPane(screen) ?? lifted : lifted;
};

function liftList(screen: readonly string[]): Lift {
  const lines = screen.map(line => line.trimEnd());
  // The row that tells how to leave is the last of the screen except for a status row a multiplexer draws below it (and a wrapped footer).
  // A footer wrapped at the pane width (`... Esc to` / `cancel`) is one footer: it ends on the row that completes it.
  // The editor hint alone (`ctrl+g to edit in Micro`) is the status row of a composer holding several lines; it ends a dialog only under a numbered list (the plan dialog).
  const at = lastWhere(lines, line => numberedMark.test(line));
  const leaves = (text: string) => escape.test(at >= 0 ? text : text.replace(editorHint, ''));
  const wraps = (index: number) => !leaves(lines[index]) && leaves(`${lines[index]} ${lines[index + 1]?.trim() ?? ''}`);
  const found = lastWhere(lines, (line, index) => leaves(line) || wraps(index));
  const last = found >= 0 && wraps(found) ? found + 1 : found;
  const esc = found >= 0 && lines.slice(last + 1).filter(Boolean).length <= 2 ? last : undefined;
  // A screen that ends in a numbered list with a highlighted row and has no footer is still a dialog (the page after a choice, such as
  // /rewind's confirmation): the terminal has it. A numbered prompt echoed in the history is followed by other output.
  const below = at < 0 ? [] : lines.slice(at + 1).filter(Boolean);
  if (esc === undefined) {
    const first = liftFirstRun(lines);
    if (first) return first;
  }
  if (esc === undefined) return at >= 0 && below.slice(0, -1).every(line => /^ {2,4}\d\.\s+\S/.test(line)) && !rule.test(below.at(-1)?.trim() ?? '') ? unliftable : none;
  // The dialog opens under the nearest full-width rule that has a highlighted row below it, and that is its only rule.
  const rules = lines.map((line, index) => rule.test(line.trim()) && index < esc ? index : -1).filter(index => index >= 0);
  const marks = (from: number) => lines.map((line, index) => index > from && index < esc && marker.test(line) ? index : -1).filter(index => index >= 0);
  const top = rules[lastWhere(rules, index => marks(index).length > 0)] ?? -1, mark = marks(top)[0];
  if (top < 0 || marks(top).length !== 1 || rules.some(index => index > top)) return unliftable;
  const footer = lastWhere(lines, (line, index) => index < esc && !line) + 1;
  const labelColumn = indent(lines[mark]) + 2;
  // The option block: the highlighted row and the rows around it that sit under its label column; a blank row may separate items.
  const member = (index: number) => index > top && index < footer && !!lines[index].trim() && indent(lines[index]) >= labelColumn;
  let start = mark, end = mark;
  for (let index = mark - 1; index > top && (!lines[index] || member(index)); index--) if (member(index)) start = index;
  for (let index = mark + 1; index < footer && (!lines[index] || member(index)); index++) if (member(index)) end = index;
  const titleRow = lines.findIndex((line, index) => index > top && line);
  if (titleRow >= start) return unliftable;
  // The marker and a check mark each take two columns that the other rows leave blank.
  const block = lines.slice(start, end + 1).map((line, index) => (index + start === mark ? line.replace('❯', ' ') : line).replace(/^( *)✔ /, '$1  '));
  const column = Math.min(...block.filter(line => line.trim()).map(indent));
  const grouped = block.includes('');
  const items: {rows: string[]; marked: boolean}[] = [];
  let inside = false;
  for (const [index, line] of block.entries()) {
    const text = line.trim();
    if (!text) {inside = false; continue;}
    const wrapped = !grouped && items.length && indent(line) === column && continues(items[items.length - 1].rows.join(' '), text);
    if (wrapped) items[items.length - 1].rows[0] += ` ${text}`;
    else if (grouped ? !inside : indent(line) === column) items.push({rows: [text], marked: false});
    else if (items.length) items[items.length - 1].rows.push(text);
    else return unliftable;
    inside = true;
    if (index + start === mark) items[items.length - 1].marked = true;
  }
  // Another indented row apart from the block is part of a list this lift does not hold.
  if (lines.some((line, index) => index > titleRow && index < footer && (index < start || index > end) && line.trim() && indent(line) >= labelColumn)) return unliftable;
  const body = lines.slice(titleRow + 1, start).map(line => line.replace(/^[\s╭╰│]+|[\s╮╯│─]+$/g, '')).filter(Boolean);
  let highlighted = items.findIndex(item => item.marked);
  // A list that groups its items under a heading (one line, where every other item takes two or more) keeps the heading out of the options.
  // The last item is not checked (a long list can be cut by the screen), except in a list of one item under its heading.
  if (grouped && items.length >= 2 && highlighted > 0 && items[0].rows.length === 1 && items.slice(1, items.length === 2 ? undefined : -1).every(item => item.rows.length >= 2)) {
    body.push(items.shift()!.rows[0]);
    highlighted--;
  }
  const options = items.map(({rows}) => {
    const [label, ...columns] = grouped ? [rows[0].replace(rowPrefix, '')] : rows[0].replace(rowPrefix, '').split(/ {2,}/);
    const detail = [...columns, ...rows.slice(1)].join(' ');
    return {label: clip(label), ...(detail ? {detail: clip(detail)} : {})};
  });
  const hint = lines.slice(footer, esc + 1).map(line => line.trim()).filter(Boolean);
  const title = clip(lines[titleRow].trim());
  // Twice the usual body: a phone's pane wraps the Bypass Permissions warning to 16 rows. The extra footer is Claude Code 2.1.354's lower-case /rewind picker.
  if (options.length < 2 || options.length > limits.options || options.some(option => checkbox.test(option.label)) || body.length > 2 * limits.body
    || hint.length > limits.hint || ![...enterTakesRow, /\benter to continue · esc to cancel$/].some(pattern => pattern.test(hint.join(' '))) || isQuestion(lines.slice(top, esc))) return unliftable;
  return {kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted, hint: hint.map(clip),
    signature: JSON.stringify([title, body, options, hint]), rows: Object.freeze(lines.slice(titleRow, esc + 1))})};
}

/** The first-run page on screen, if any: its title, the rows under it up to the list, and the list as the run of rows that start ` ❯ ✔ ` with either mark or two blanks in its place. */
const firstRunOption = /^ ([❯ ]) ([✔ ]) (\S.*)$/;
const numberedOption = /^ ([❯ ]) (\d)\. (\S.*)$/, numberedWrap = /^ {6}\S/;
function liftFirstRun(lines: readonly string[]): Lift | undefined {
  const at = lastWhere(lines, line => firstRunPages.some(page => page.title.test(line)));
  if (at < 0) return undefined;
  const page = firstRunPages.find(candidate => candidate.title.test(lines[at]))!;
  const option = page.numbered ? numberedOption : firstRunOption;
  const start = lines.findIndex((line, index) => index > at && option.test(line));
  let bodyRow = at + 1;
  while (bodyRow < start && lines[bodyRow].trim() && !page.body.test(lines[bodyRow])) bodyRow++;
  const titleText = lines.slice(at, bodyRow).map(line => line.trim()).join(' ');
  let end = start;
  while (start >= 0 && (option.test(lines[end + 1] ?? '') || page.numbered && numberedWrap.test(lines[end + 1] ?? ''))) end++;
  const items: {marked: boolean; label: string}[] = [];
  for (const line of start < 0 ? [] : lines.slice(start, end + 1)) {
    const found = option.exec(line);
    if (found) items.push({marked: found[1] === '❯', label: found[3]});
    else items[items.length - 1].label += ` ${line.trim()}`;
  }
  const body = lines.slice(bodyRow, start).map(line => line.trim()).filter(Boolean);
  if (items.length < 2 || items.length > limits.options || items.filter(item => item.marked).length !== 1 || body.length > limits.body) return unliftable;
  const title = clip(titleText), options = items.map(item => ({label: clip(item.label)}));
  return {kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted: items.findIndex(item => item.marked), hint: [], noCancel: true,
    signature: JSON.stringify([title, body, options, []]), rows: Object.freeze(lines.slice(at, end + 1))})};
}

/** Claude Code's read-only list panes (`/hooks`, `/release-notes`) whose footer says `Enter to view`: a title under the top rule, text, then rows of which exactly one carries `❯`.
 * Rows that are not options are headings (`/hooks` names the event over its hooks), kept as the detail of the options under them. Fail closed like `liftDialog`: any other row is `unliftable`.
 * `/memory` draws two pointers; its footer distinguishes the file list (Enter) from the toggle (Space). The focus footer determines which action is answerable. Tabbed panes keep the terminal text. */
type Pane = Readonly<{title: RegExp; option: RegExp}>;
const panes: readonly Pane[] = [{title: /^Hooks$/, option: /^(?:\[[^\]]+\] \S.*|All events)$/}, {title: /^Release notes$/, option: /^(?:Show all|Version \S+)\b.*$/}];
const paneFooter = /\bEnter to view\b.*\bEsc to close\b/i, paneRow = /^ {2}(❯)? ?(\S.*)$/, hiddenRows = /^[↑↓] \d+ more$/;
const memoryFooter = /^\s*(↑\/↓ to navigate · )?(Enter to select|Space to toggle) · Esc to close$/i;
const paneLimits = {options: 20, body: 4, below: 2};
const memoryFile = /^(?:(?:User|Project) instructions {2,}(?:Saved in|Checked in at) \S.*|(?:\/|~\/|\.\/)\S.*\/CLAUDE\.md|Open auto-memory folder)$/;
const memoryLink = 'https://code.claude.com/docs/en/memory';
const knownPrefix=(text:string,whole:string)=>text===whole||(text.length>=8&&text.endsWith('…')&&whole.startsWith(text.slice(0,-1)));

/** The narrow instruction rows are clipped prefixes. Claude can add or remove its full folder row after toggling. */
function narrowMemoryFiles(files:readonly MemoryFile[]):boolean {
  const folder=files[2];
  return (files.length===2||files.length===3&&folder.label==='Open auto-memory folder'&&!folder.detail)&&
    (['User','Project'] as const).every((owner,index)=>{
      const file=files[index], target=owner==='User'?'~/.claude/CLAUDE.md':'./CLAUDE.md';
      return knownPrefix(file.label,`${owner} instructions`)&&['Saved in','Checked in at'].some(prefix=>knownPrefix(file.detail??'',`${prefix} ${target}`));
    });
}

function liftMemory(lines:readonly string[], titleRow:number, end:number):Lift {
  const footer=memoryFooter.exec(lines[end]), column=indent(lines[titleRow]);
  if(!footer||column<2||column>3)return unliftable;
  const [toggle,...rest]=lines.slice(titleRow+1,end).filter(Boolean).map(row=>row.slice(column-2));
  const value=/^  ❯ Auto-memory {2,}(on|off)$/.exec(toggle??'')?.[1] as MemoryFocus['value']|undefined;
  const linkAt=rest.findIndex(row=>row.startsWith('  Learn more:'));
  if(!value||linkAt<0)return unliftable;
  const fileRows=rest.slice(0,linkAt), linkRows=rest.slice(linkAt);
  const url=linkRows.map((row,index)=>index===0?row.slice('  Learn more:'.length).trim():row.trim()).join('');
  const narrow=!footer[1];
  if(url!==memoryLink||linkRows.length>(narrow?2:1))return unliftable;
  const files:MemoryFile[]=[], identityRows:string[]=[];
  let selectedFile=-1;
  for(const row of fileRows){
    const file=/^ {2}(❯ |  )(\S.*)$/.exec(row);
    if(!file)return unliftable;
    if(file[1]==='❯ '){if(selectedFile>=0)return unliftable;selectedFile=files.length;}
    const [label,...detail]=file[2].split(/ {2,}/);
    identityRows.push(file[2]);
    files.push({label, ...(detail.length?{detail:detail.join(' · ')}:{})});
  }
  if(selectedFile<0||files.length<2||files.length>paneLimits.options||!(narrow?narrowMemoryFiles(files):identityRows.every(row=>memoryFile.test(row))))return unliftable;
  const clipped=narrow||identityRows.some(row=>row.includes('…')||row.length>limits.text);
  const focus=/^space/i.test(footer[2])?'toggle':'files';
  const identity=JSON.stringify([lines[titleRow],toggle,identityRows,linkRows,narrow]);
  const shownFiles=Object.freeze(files.map(file=>({label:clip(file.label),...(file.detail?{detail:clip(file.detail)}:{})})));
  const memory:MemoryFocus=Object.freeze({focus,value,files:shownFiles,selectedFile,clipped,identity});
  const toggleTarget=focus==='toggle'?(value==='on'?'off':'on'):undefined;
  return {kind:'dialog',dialog:Object.freeze({title:'Memory',body:[toggle.trim().slice(2),`Learn more: ${url}`],options:toggleTarget?[{label:`Turn Auto-memory ${toggleTarget}`}]:shownFiles,
    highlighted:toggleTarget?0:selectedFile,hint:[lines[end].trim()],memory,...toggleTarget?{toggle:toggleTarget}:{},
    signature:JSON.stringify([identity,focus,...focus==='toggle'?[selectedFile]:[]]),rows:Object.freeze(lines.slice(titleRow,end+1))})};
}

/** `undefined`: the screen is not one of these panes. */
function liftPane(screen: readonly string[]): Lift | undefined {
  const lines = screen.map(line => line.trimEnd());
  const end = lastWhere(lines, line => paneFooter.test(line) || memoryFooter.test(line));
  const top = lastWhere(lines, (line, index) => index < end && rule.test(line.trim()));
  if (end < 0 || top < 0 || lines.slice(end + 1).filter(Boolean).length > paneLimits.below) return undefined;
  const titleRow = lines.findIndex((line, index) => index > top && line.trim());
  if(lines[titleRow]?.trim()==='Memory')return liftMemory(lines,titleRow,end);
  const pane=panes.find(candidate=>candidate.title.test(lines[titleRow]?.trim()??''));
  if(!pane)return undefined;
  if(!paneFooter.test(lines[end]))return unliftable;
  const title = clip(lines[titleRow].trim()), releaseNotes = title === 'Release notes';
  const inset = releaseNotes ? indent(lines[titleRow]) - 2 : 0;
  // A pick carries at most 100 exact rows through both tmux and managed Herdr.
  if (inset < 0 || inset > 1 || (releaseNotes && end - titleRow >= 100)) return unliftable;
  const body: string[] = [], options: {label: string; detail?: string}[] = [];
  const list = lines.slice(titleRow + 1, end);
  let heading = '', highlighted = -1, more = false;
  const listScroll = {previous: false, next: false};
  for (const line of list) {
    const row = line.slice(inset);
    const found = paneRow.exec(row.replace(/^ {4}(?=\S)/, '  '));
    if (!row.trim()) {heading = ''; continue;}
    if (!found || (releaseNotes && listScroll.next)) return unliftable;
    const text = found[2];
    if (hiddenRows.test(text)) {
      if (found[1]) return unliftable;
      if (releaseNotes) {
        const direction = text.startsWith('↑') ? 'previous' : 'next';
        if (!/^[↑↓] [1-9]\d* more$/.test(text) || listScroll[direction] || (direction === 'previous') === (options.length > 0)) return unliftable;
        listScroll[direction] = true;
      }
      more = true;
      continue;
    }
    if (!pane.option.test(text)) {
      // A heading sits at the option column, over the options up to the next blank row; text above the list sits at the title's.
      const heads = /^ {4}\S/.test(row);
      if (found[1] || (!heads && options.length)) return unliftable;
      if (heads) heading = text.split(/ {2,}/)[0]; else body.push(text);
      continue;
    }
    if (found[1]) {if (highlighted >= 0) return unliftable; highlighted = options.length;}
    const [label, ...columns] = text.split(/ {2,}/), detail = [heading, ...columns].filter(Boolean).join(' · ');
    options.push({label: clip(label), ...(detail ? {detail: clip(detail)} : {})});
  }
  if (options.length < 2 || (!releaseNotes && options.length > paneLimits.options) || body.length > paneLimits.body || highlighted < 0) return unliftable;
  const hint = [lines[end].trim()];
  return {kind: 'dialog', dialog: Object.freeze({title, body: body.map(clip), options: Object.freeze(options), highlighted, hint, ...(more ? {more: true as const} : {}),
    ...(releaseNotes ? {id: 'release-notes', listScroll} : {}), signature: JSON.stringify([title, body, options, hint, ...(releaseNotes ? [listScroll] : [])]), rows: Object.freeze(lines.slice(titleRow, end + 1))})};
}
