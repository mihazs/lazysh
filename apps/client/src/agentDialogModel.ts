import {clip, lastWhere, liftDialog, type Lift, type LiftedDialog, type MemoryFocus} from './agentDialogLift';
import {liftClineDialog} from './agentDialogLiftCline';
import {liftCodexDialog} from './agentDialogLiftCodex';
import {liftGeminiDialog} from './agentDialogLiftGemini';
import {liftGrokDialog} from './agentDialogLiftGrok';
import {liftOpenCodeDialog} from './agentDialogLiftOpenCode';
import {githubAppTitle, readGithubApp} from './agentDialogLiftGithubApp';
import {liftKimiDialog} from './agentDialogLiftKimi';
import type {StyledRun} from './terminalAdapter';
import {dialogCopy} from './agentDialogScreen';

/** A typed description of the dialog an agent has open, read from the rows of its terminal screen. It renders nothing: a container (the dialog card today, a dock that
 * replaces the composer next) draws it, and `keysFor` says which keys choose an option. A screen no reader takes exactly is `unknown` and carries the terminal's own text,
 * so the container can show it with a way to the terminal and nothing is ever hidden. Recorded screens per agent and version are in `src/test/agentDialogs`. */
/** OpenCode marks its highlighted row by colour alone: it is read from the styled rows (`readDialog`'s third argument), and a screen read without them is `unknown`, never a guess. */
export type DialogAgent = 'Claude Code' | 'Codex' | 'OpenCode' | 'Gemini CLI' | 'Grok Build' | 'Cline CLI' | 'Kimi Code';
/** `caution`: the choice changes what the agent may do or load (trust a folder, use an API key, keep a rule). `dangerous`: it removes a safeguard or runs unreviewed code
 * (bypass permissions, full access, every future MCP server). A container asks one more tap that names the consequence for either, and never preselects it. */
export type Danger = 'none' | 'caution' | 'dangerous';
export type DialogOption = Readonly<{label: string; detail?: string; danger: Danger; /** Not a row of the TUI: a key pressed on the highlighted row. */ key?: 't' | 'Space'; /** A check box row (`multi`): whether the TUI shows it ticked. */ checked?: boolean}>;
export type AgentDialog = Readonly<{
  agent: DialogAgent;
  /** `choice`: one list, Enter takes the highlighted row (Space for a focused switch). `multi`: check boxes and a row that confirms them. `input`: a text box. `unknown`: shown as the terminal draws it. */
  kind: 'choice' | 'multi' | 'input' | 'tabs' | 'unknown';
  /** Which dialog it is (`folder-trust`, `bypass-permissions`, `permissions`, ...); `list` for a list no rule names, `input` for a text box, `unknown` for `unknown`. */
  id: string;
  title: string;
  body: readonly string[];
  /** The rows to tap (a `multi` dialog's check boxes; its confirming row is `submit`). */
  options: readonly DialogOption[];
  /** The row the TUI highlights now: an index into `options`, `options.length` for `submit`, -1 when none is read. */
  selected: number;
  submit?: Readonly<{label: string; danger: Danger}>;
  /** A `multi` dialog with no confirming row: Enter confirms from any check box. */
  enterSubmits?: true;
  /** Esc goes back a page. */
  back?: true;
  /** The text box of an `input` dialog. `secret`: a key, token or code, which is typed in the terminal and never here. */
  input?: Readonly<{label: string; secret: boolean}>;
  /** The options sit side by side: Left and Right move the highlight, where a list takes Up and Down. */
  across?: true;
  /** A row is chosen by moving to it alone. */
  browse?: true;
  toggle?: 'on' | 'off';
  memory?: MemoryFocus;
  /** Esc leaves the dialog. */
  cancel: boolean;
  /** The highest danger of any row. */
  danger: Danger;
  /** What the dialog says about its keys, the footer last. */
  hint: readonly string[];
  /** The dialog's own rows as the terminal draws them: the read-only fallback. */
  text: string;
  /** The rows the host compares the pane with before a key (empty for `unknown`: nothing is sent for it). */
  rows: readonly string[];
  signature: string;
}>;

/** Naming and danger are data. `when` is tested (per line) against the dialog's title, body and option labels; the first rule of the agent that matches names it, and `danger`
 * maps option label patterns to a level. */
type Rule = Readonly<{agent: DialogAgent; id: string; when: RegExp; danger?: readonly (readonly [RegExp, Danger])[]; /** A dialog whose text says this raises its `caution` rows to `dangerous`. */ raises?: RegExp}>;
export const rules: readonly Rule[] = [
  {agent: 'Kimi Code', id: 'kimi-undo', when: /^Select messages to undo$/, danger: [[/^/, 'caution']]},
  {agent: 'Kimi Code', id: 'approval', when: /^(?:Run this command|Write this file|Apply these edits)\?$/},
  {agent: 'Claude Code', id: 'bypass-permissions', when: /Bypass Permissions mode/, danger: [[/^Yes, I accept/, 'dangerous']]},
  {agent: 'Claude Code', id: 'folder-trust', when: /^Accessing workspace|a project you created or one you trust/, danger: [[/^Yes, I trust/, 'caution']], raises: /can run code without asking|\.claude\/settings(?:\.local)?\.json|runs commands|MCP servers|pre-approves \d+ tool permissions?|These will apply without asking/},
  {agent: 'Claude Code', id: 'mcp-approval', when: /MCP servers? found in this project/, danger: [[/all future MCP servers/, 'dangerous'], [/^Use this MCP server|^Enable selected/, 'caution']]},
  {agent: 'Claude Code', id: 'api-key', when: /custom API key in your environment/, danger: [[/^Yes\b/, 'caution']]},
  {agent: 'Claude Code', id: 'theme', when: /^Choose the text style|^Theme$/},
  {agent: 'Claude Code', id: 'sign-in', when: /^Select login method:$|^Browser didn't open\? Use the URL below to sign in\b/},
  {agent: 'Claude Code', id: 'model', when: /^Select model$/},
  {agent: 'Claude Code', id: 'resume', when: /^Resume session$/},
  {agent: 'Claude Code', id: 'rewind', when: /^Rewind$/},
  {agent: 'Claude Code', id: 'export', when: /^Export conversation$/},
  {agent: 'Claude Code', id: 'claude-settings', when: /^Settings$/},
  {agent: 'Claude Code', id: 'claude-permissions', when: /^Permissions$/},
  {agent: 'Claude Code', id: 'claude-permission-delete', when: /^Delete (?:(?:allow|ask|deny) rule|(?:allowed|ask|denied) tool)\?$/, danger: [[/^Yes\b/, 'caution']]},
  {agent: 'Claude Code', id: 'hooks', when: /^Hooks$/},
  {agent: 'Claude Code', id: 'claude-hook-events', when: /^Hook events$/},
  {agent: 'Claude Code', id: 'claude-hook-matchers', when: /^[A-Z][A-Za-z]+ - Matchers$/},
  {agent: 'Claude Code', id: 'release-notes', when: /^Release notes$/},
  {agent: 'Claude Code', id: 'claude-release-notes-version', when: /^Changelog \d+\.\d+\.\d+$/},
  {agent: 'Claude Code', id: 'memory', when: /^Memory$/},
  {agent: 'Claude Code', id: 'add-directory', when: /^Add directory to workspace$/},
  {agent: 'Claude Code', id: 'github-app', when: /^Install GitHub App$/, danger: [[/^Yes, make these changes$/, 'caution']]},
  {agent: 'Claude Code', id: 'add-directory-trust', when: /^Adding a new directory:$/, danger: [[/^Yes, add it/, 'dangerous']]},
  {agent: 'Codex', id: 'folder-trust', when: /^Trust this folder\?|^Folder access$/, danger: [[/^Trust and continue/, 'caution']]},
  {agent: 'Codex', id: 'sign-in', when: /^Choose how you want to use Codex|^Sign in another way$/},
  {agent: 'Codex', id: 'permissions', when: /^Update Model Permissions$/, danger: [[/^Full Access/, 'dangerous'], [/^Approve for me/, 'caution']]},
  {agent: 'Codex', id: 'model', when: /^Select Model and Effort$|^Select Reasoning Level/},
  {agent: 'Codex', id: 'approval', when: /^Would you like to run the following(?: command\b|$)/},
  {agent: 'Codex', id: 'review', when: /^Select a review preset$/},
  {agent: 'Codex', id: 'codex-resume', when: /^Resume a previous session$/},
  {agent: 'Codex', id: 'skills', when: /^Skills$/},
  {agent: 'Codex', id: 'theme', when: /^Select Syntax Theme$/},
  {agent: 'Codex', id: 'hooks-review', when: /^Hooks need review$/, danger: [[/^Trust all and continue/, 'dangerous']]},
  {agent: 'Codex', id: 'codex-hook-events', when: /^Hooks$/, danger: [[/^Trust all hooks$/, 'dangerous']]},
  {agent: 'Codex', id: 'codex-hook-list', when: /^[A-Z][A-Za-z]+ hooks$/, danger: [[/^Trust this hook$/, 'dangerous'], [/^Turn this hook off$/, 'caution']]},
  {agent: 'Codex', id: 'update', when: /^Update available\b/, danger: [[/^Update now/, 'caution']]},
  {agent: 'Cline CLI', id: 'folder-trust', when: /^Do you trust the files in this folder\?/, danger: [[/^Yes, I trust/, 'caution']]},
  {agent: 'Cline CLI', id: 'sign-in', when: /^Welcome to Cline$/},
  {agent: 'Cline CLI', id: 'approval', when: /^Approve tool call\?$/},
  {agent: 'Grok Build', id: 'rewind', when: /^Rewind to which turn\?$/},
  {agent: 'Grok Build', id: 'rewind-confirm', when: /^Rewind conversation to /},
  {agent: 'OpenCode', id: 'timeline', when: /^Timeline$/},
  {agent: 'OpenCode', id: 'message-actions', when: /^Message Actions$/, danger: [[/^Revert$/, 'caution']]},
  {agent: 'OpenCode', id: 'permission', when: /^Permission required$/},
  {agent: 'OpenCode', id: 'question', when: /^Questions$/},
  {agent: 'Gemini CLI', id: 'folder-trust', when: /^Do you trust the files in this folder\?/, danger: [[/^Trust /, 'caution']]},
  {agent: 'Gemini CLI', id: 'sign-in', when: /^Get started$/},
  {agent: 'Gemini CLI', id: 'model', when: /^Select Model$/},
  {agent: 'Gemini CLI', id: 'rewind', when: /^Rewind$/},
  {agent: 'Gemini CLI', id: 'rewind-confirm', when: /^Confirm Rewind$/, danger: [[/revert/i, 'caution']]},
  {agent: 'OpenCode', id: 'update', when: /^Update available$/, danger: [[/^Update$/, 'caution']]},
  {agent: 'OpenCode', id: 'model', when: /^Select model$/},
  {agent: 'OpenCode', id: 'connect', when: /^Connect an integration$/},
  {agent: 'OpenCode', id: 'sessions', when: /^Sessions for /},
  {agent: 'OpenCode', id: 'theme', when: /^Themes$/},
  {agent: 'OpenCode', id: 'agent', when: /^Select agent$/},
  {agent: 'OpenCode', id: 'mcp', when: /^MCP servers$/},
  {agent: 'OpenCode', id: 'help', when: /^Help$/},
];
const rank: Readonly<Record<Danger, number>> = {none: 0, caution: 1, dangerous: 2};
const worst = (levels: readonly Danger[]): Danger => levels.reduce((top, level) => rank[level] > rank[top] ? level : top, 'none');
function classify(agent: DialogAgent, title: string, body: readonly string[], labels: readonly string[], profileId?: string) {
  const lines = [title, ...body, ...labels].map(line => line.trim());
  // A narrow pane wraps a warning over two rows, so the naming rules also read the heading and body as one text.
  const texts = [...lines, [title, ...body].join(' ')];
  const rule = rules.find(candidate => candidate.agent === agent && (profileId ? candidate.id === profileId : texts.some(text => candidate.when.test(text))));
  const raised = !!rule?.raises && rule.raises.test(lines.join(' '));
  const level = (found: Danger): Danger => raised && found === 'caution' ? 'dangerous' : found;
  return {id: rule?.id, danger: (label: string, remember?: boolean): Danger => level(worst([remember ? 'caution' : 'none', ...(rule?.danger ?? []).filter(([pattern]) => pattern.test(label)).map(([, level]) => level)]))};
}

const lifters: Readonly<Record<DialogAgent, (screen: readonly string[], styled?: readonly (readonly StyledRun[])[]) => Lift>> = {'Claude Code': liftDialog, Codex: liftCodexDialog, OpenCode: liftOpenCodeDialog, 'Gemini CLI': liftGeminiDialog, 'Grok Build': liftGrokDialog, 'Cline CLI': liftClineDialog, 'Kimi Code': liftKimiDialog};
const trimmed = (screen: readonly string[]) => screen.map(line => line.trimEnd());
/** The dialog's own rows, or (a footer the copy does not know) the last rows of the screen: the fallback text is never empty while the screen shows something. */
const textOf = (agent: DialogAgent, screen: readonly string[]) => dialogCopy(agent, screen) || trimmed(screen).filter(Boolean).slice(-12).join('\n');
const frameRow = /^(?:[─▔]{20,}|.*\S ▔)$/;

function choiceOf(agent: DialogAgent, lifted: LiftedDialog, screen: readonly string[]): AgentDialog {
  const {id, danger} = classify(agent, lifted.title, lifted.body, lifted.options.map(option => option.label), lifted.id);
  const options = lifted.options.map(option => ({label: option.label, ...(option.detail ? {detail: option.detail} : {}), ...(option.key ? {key: option.key} : {}), danger: danger(option.label, option.remember)}));
  return {agent, kind: lifted.statusTabs || id === 'claude-settings' || id === 'claude-permissions' ? 'tabs' : 'choice', id: lifted.statusTabs ? 'codex-status' : id ?? 'list', title: lifted.title, body: lifted.body, options, selected: lifted.highlighted, cancel: !lifted.noCancel, danger: worst(options.map(option => option.danger)),
    hint: lifted.hint, ...(lifted.memory?{memory:lifted.memory}:{}), ...(lifted.toggle ? {toggle: lifted.toggle} : {}), ...(lifted.across ? {across: true as const} : {}), ...(lifted.browse ? {browse: true as const} : {}), text: textOf(agent, screen), rows: lifted.rows, signature: lifted.signature};
}

/** Claude Code's check list (project MCP approval): `❯ [✔] name` rows, a row under them that confirms (`Enable selected`) and a footer that says Space ticks and Esc leaves. */
const checkRow = /^ {0,3}(❯)? ?\[([✔ x])\] (\S.*)$/, checkFooter = /\bSpace to select\b.*\bEsc to /i;
function multiOf(agent: DialogAgent, screen: readonly string[]): AgentDialog | undefined {
  const lines = trimmed(screen);
  const footer = lastWhere(lines, line => checkFooter.test(line));
  const top = lastWhere(lines, (line, index) => index < footer && frameRow.test(line.trim()));
  if (agent !== 'Claude Code' || footer < 0 || top < 0) return undefined;
  const rows = lines.slice(top + 1, footer);
  const first = rows.findIndex(line => checkRow.test(line));
  let last = first;
  while (first >= 0 && checkRow.test(rows[last + 1] ?? '')) last++;
  const submitRow = rows.slice(last + 1).find(line => line.trim());
  const items = first < 0 ? [] : rows.slice(first, last + 1).map(line => checkRow.exec(line)!);
  const marked = items.findIndex(item => item[1]), onSubmit = !!submitRow?.trimStart().startsWith('❯');
  if (!items.length || items.length > 12 || !submitRow || (marked >= 0) === onSubmit) return undefined;
  const [title = '', ...body] = rows.slice(0, first).map(line => line.trim()).filter(Boolean);
  const submitLabel = submitRow.replace(/^\s*❯?\s*/, '').trim();
  const submit = clip(submitLabel);
  const {id, danger} = classify(agent, title, body, [...items.map(item => item[3]), submit]);
  const options = items.map(item => ({label: clip(item[3]), danger: 'none' as Danger, checked: item[2] !== ' '}));
  const hint = [lines[footer].trim()];
  return {agent, kind: 'multi', id: id ?? 'list', title: clip(title), body: body.map(clip), options, selected: marked >= 0 ? marked : options.length, submit: {label: submit, danger: danger(submit)}, cancel: true,
    danger: danger(submit), hint, text: textOf(agent, screen), rows: Object.freeze(lines.slice(top + 1, footer + 1)), signature: JSON.stringify([title, body, items.map(item => item[3]), submitLabel, hint])};
}

/** A text box (`╭──╮`, `│ text │`, `╰──╯`) under its heading, with the rows that say how to leave under it. `secret`: it takes a key, a token or a code. */
const boxText = /^\s*│(.*)│$/, secretWords = /\bAPI key\b|\btoken\b|\bsecret\b|\bpassword\b|\bpaste code\b/i;
function inputOf(agent: DialogAgent, screen: readonly string[]): AgentDialog | undefined {
  const lines = trimmed(screen);
  const top = lastWhere(lines, line => /^\s*╭.*╮$/.test(line));
  // A search box (`⌕ Search…`) filters a list; it is not a field to fill in.
  const field = top >= 0 && /^\s*╰/.test(lines[top + 2] ?? '') ? boxText.exec(lines[top + 1]) : null;
  const above = lines.slice(0, Math.max(top, 0)).map(line => line.trim());
  const from = lastWhere(above, line => frameRow.test(line)) + 1;
  const [title = '', ...body] = above.slice(from).filter(Boolean);
  const hint = lines.slice(top + 3).map(line => line.trim()).filter(Boolean).slice(0, 3);
  if (!field || /^\s*⌕/.test(field[1]) || !title || !hint.length) return undefined;
  const label = clip(field[1].trim());
  return {agent, kind: 'input', id: classify(agent, title, body, []).id ?? 'input', title: clip(title), body: body.map(clip), options: [], selected: -1, input: {label, secret: secretWords.test([title, ...body, label].join(' '))},
    cancel: hint.some(row => /\besc\b/i.test(row)), danger: 'none', hint, text: textOf(agent, screen),
    // From the heading, so a host asked to type a secret can check the heading that made it one.
    rows: Object.freeze(lines.slice(from + above.slice(from).findIndex(Boolean), top + 3)), signature: JSON.stringify([title, body, label])};
}

/** Claude Code's sign-in page has no box: the address to open, then `Paste code here if prompted` over an empty `>` and `esc to go back`. The code is a secret. */
function codeOf(agent: DialogAgent, screen: readonly string[]): AgentDialog | undefined {
  const lines = trimmed(screen);
  const prompt = lastWhere(lines, line => /^ Paste code here if prompted$/.test(line));
  // Only the question fits one row of a phone's pane.
  const from = lastWhere(lines, (line, index) => index < prompt && /^ Browser didn't open\?/.test(line));
  // A multiplexer draws its status row (or two) under the pane.
  const hintRow = lines.findIndex((line, index) => index > prompt + 1 && !!line);
  if (agent !== 'Claude Code' || prompt < 0 || from < 0 || lines[prompt + 1] !== ' >' || lines[hintRow]?.trim() !== 'esc to go back' || lines.slice(hintRow + 1).filter(Boolean).length > 2) return undefined;
  const [heading = [], address = []] = lines.slice(from, prompt).join('\n').split(/\n{2,}/).map(block => block.split('\n').map(row => row.trim()).filter(Boolean));
  if (!address[0]?.startsWith('https://')) return undefined;
  // The address wraps at the pane width and is one string; it is never clipped, since a cut one does not sign in.
  const title = clip(heading.join(' ')), body = [address.join('')], label = lines[prompt].trim();
  return {agent, kind: 'input', id: classify(agent, title, body, []).id ?? 'input', title, body, options: [], selected: -1, input: {label, secret: true},
    cancel: true, danger: 'none', hint: [lines[hintRow].trim()], text: textOf(agent, screen), rows: Object.freeze(lines.slice(from, hintRow + 1)), signature: JSON.stringify([title, body, label])};
}

/** The `/install-github-app` pages that are not a list: the repository field and the workflow check list, which Enter confirms from any box. */
function githubOf(agent: DialogAgent, screen: readonly string[]): AgentDialog | undefined {
  const page = agent === 'Claude Code' ? readGithubApp(screen) : undefined;
  if (!page || page === 'unread' || page.kind === 'choice') return undefined;
  const shared = {agent, id: 'github-app', title: githubAppTitle, body: page.body.map(clip), cancel: true, hint: [page.hint], text: textOf(agent, screen), rows: page.rows};
  if (page.kind === 'input') return {...shared, kind: 'input', options: [], selected: -1, input: {label: page.label, secret: false}, danger: 'none', signature: JSON.stringify([shared.body, page.label])};
  const danger: Danger = page.writes ? 'caution' : 'none';
  return {...shared, kind: 'multi', options: page.options.map(option => ({...option, danger: 'none' as Danger})), selected: page.selected, submit: {label: 'Continue', danger}, danger, enterSubmits: true,
    ...(page.back ? {back: true as const} : {}), signature: JSON.stringify([shared.body, page.options.map(option => option.label)])};
}

/** Claude Code 2.1.354's /add-dir draws a `>` field with no box. Its placeholder reads like typed text in plain rows, so a line is offered only while the field holds it: a line sent after
 * anything else would be appended to it, and the card then shows those rows (suggestions, a path that was not found) and only closes the dialog. */
const directoryFooter = /^(?:↑\/↓ to navigate · )?(?:tab to complete · )?enter to add · esc to cancel$/;
function directoryOf(agent: DialogAgent, screen: readonly string[]): AgentDialog | undefined {
  const lines = trimmed(screen);
  const field = lastWhere(lines, line => line === '  Directory path');
  if (agent !== 'Claude Code' || field < 0) return undefined;
  const top = lastWhere(lines, (line, index) => index < field && frameRow.test(line.trim()));
  // A narrow pane wraps the footer.
  const end = lastWhere(lines, (line, index) => index > field && (directoryFooter.test(line.trim()) || directoryFooter.test(`${lines[index - 1].trim()} ${line.trim()}`)));
  const footer = end >= 0 && !directoryFooter.test(lines[end].trim()) ? end - 1 : end;
  const [title, ...intro] = lines.slice(top + 1, field).map(line => line.trim()).filter(Boolean);
  if (top < 0 || title !== 'Add directory to workspace' || !lines[field + 1]?.startsWith('  > ') || footer < field + 2 || lines.slice(end + 1).filter(Boolean).length > 2) return undefined;
  const entered = lines.slice(field + 1, footer).map(line => line.trim()).filter(Boolean);
  const hint = [lines.slice(footer, end + 1).map(line => line.trim()).join(' ')];
  const empty = entered.join('\n') === '> ../other-project' && hint[0] === 'enter to add · esc to cancel';
  const body = (empty ? intro : [...intro, ...entered]).map(clip);
  return {agent, kind: 'input', id: 'add-directory', title, body, options: [], selected: -1, ...(empty ? {input: {label: 'Directory path', secret: false}} : {}),
    cancel: true, danger: 'none', hint, text: textOf(agent, screen), rows: Object.freeze(lines.slice(top + 1, end + 1)), signature: JSON.stringify([title, body])};
}

/** The dialog the agent has open on this screen, or `undefined` when none is. A dialog no reader takes exactly (tabs, a search box, a table, a footer not recorded) is `unknown`
 * with the terminal's own rows, never dropped; nothing is sent for it. */
export function readDialog(agent: DialogAgent, screen: readonly string[], styled?: readonly (readonly StyledRun[])[]): AgentDialog | undefined {
  const lifted = lifters[agent](screen, styled);
  if (lifted.kind === 'none') return undefined;
  if (lifted.kind === 'dialog') return choiceOf(agent, lifted.dialog, screen);
  const text = textOf(agent, screen);
  return githubOf(agent, screen) ?? multiOf(agent, screen) ?? directoryOf(agent, screen) ?? inputOf(agent, screen) ?? codeOf(agent, screen) ?? {agent, kind: 'unknown', id: 'unknown', title: '', body: [], options: [], selected: -1, cancel: false, danger: 'none', hint: [], text, rows: [], signature: JSON.stringify(['unknown', text])};
}

const moves = (from: number, to: number, across?: true) => Array<string>(Math.abs(to - from)).fill(to > from ? across ? 'Right' : 'Down' : across ? 'Left' : 'Up');
/** The keys that choose option `index` of a `choice` dialog: the arrows that move the highlight to it, then Enter (Space for a focused switch). None for another kind or an index outside the list. */
export const keysFor = (dialog: AgentDialog, index: number): readonly string[] =>
  dialog.kind === 'choice' && (!dialog.memory?.clipped || dialog.toggle) && dialog.selected >= 0 && index >= 0 && index < dialog.options.length
    ? dialog.options[index].key ? [dialog.options[index].key] : [...moves(dialog.selected, index, dialog.across), ...(dialog.browse ? [] : [dialog.toggle ? 'Space' : 'Enter'])] : [];
/** The keys that tick or untick check box `index` of a `multi` dialog: move to it, then Space. */
export const toggleKeys = (dialog: AgentDialog, index: number): readonly string[] =>
  dialog.kind === 'multi' && index >= 0 && index < dialog.options.length ? [...moves(dialog.selected, index), 'Space'] : [];
/** The keys that confirm the ticked set of a `multi` dialog: move to its confirming row, then Enter. */
export const submitKeys = (dialog: AgentDialog): readonly string[] => dialog.kind === 'multi' && dialog.submit ? [...dialog.enterSubmits ? [] : moves(dialog.selected, dialog.options.length), 'Enter'] : [];
