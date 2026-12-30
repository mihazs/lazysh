import {liftDialog, rule, type Lift} from './agentDialogLift';
import {liftCodexDialog} from './agentDialogLiftCodex';
import type {ScreenSource} from './AgentPickerDock';

/** A read-only lift of the text in an agent's own input box, from the rows of the terminal screen.
 *
 * Fail closed: anything but one whole box between two rules, or Codex's box with no rules (see `bareBox`) (a dialog is open, no rule, a row that is not part of a box, wide
 * characters in a wrapped box, a box that is not the last thing drawn) is `unknown`, and the caller keeps what it has. The shapes were
 * captured from Claude Code 2.1.326, Codex 0.174.0, OpenCode 2.3.2, Gemini CLI 0.72.0, Grok Build 1.0.116 and Cline CLI 3.0.77 in a real tmux pane (`src/test/agentDialogs/*-input-*.txt`). The caret
 * is not in the rows: it is the terminal cursor, taken when the caller passes it (`caret`, an offset in `text`), else the caller takes it to be at the end. */
/** `history`: the box's keys would not edit this text (a recalled entry, or the focus is elsewhere), so it is read and never written over. */
export type InputBox = Readonly<{kind: 'text'; text: string; caret?: number; history?: true} | {kind: 'empty'} | {kind: 'unknown'}>;
/** The terminal cursor cell on the screen the rows were read from: Claude Code, Codex, OpenCode, Gemini CLI, Grok Build and Cline CLI park it on the caret of their box. */
export type Cursor = Readonly<{x: number; y: number}>;
const unknown: InputBox = {kind: 'unknown'};
const profiles: Readonly<Record<string, {mark: string; dialog: (screen: readonly string[]) => Lift; placeholder: RegExp; suggests?: true; bare?: true; below?: number}>> = {
  'Claude Code': {mark: '❯ ', dialog: liftDialog, placeholder: /^Try "/, suggests: true},
  Codex: {mark: '› ', dialog: liftCodexDialog, placeholder: /^(?:Ask Codex to do anything|Ask a follow-up question)$/, bare: true,
    // Codex wraps its status line onto up to four rows in a narrow pane, above its hint row and the host's status bar.
    below: 6},
};
/** Rows the agent may draw below the box: its mode line, a status line of the host, a warning. */
const belowBox = 3;
/** The row length (columns) of a printable-ASCII/Latin row is its string length; anything else could take two columns. */
const hidden = /\[(?:Pasted text|Pasted image|Image) #\d+|\[Pasted ~\d+ lines\]|\[Pasted Content \d+ chars\]|\[Pasted: \d+ lines\]|\.\.\. Pasted \+\d+ lines\]/;
/** The top rule while a history entry is recalled with Up (`─── History 2/2 ───…`), and the hint Claude Code draws for a long box. */
const historyRule = /^─{3} History \d+\/\d+ ─{20,}$/;
const clippedRule = /^─── [↑↓] [1-9]\d* more ─+$/;
const editorHint = /\s*ctrl\+g to edit in\b.*$/;
const narrow = /^[ -ɏ]*$/;
const codexShortcuts = (row: string | undefined) => row === '? for shortcuts' || row === '← for agents · ? for shortcuts';
/** The hint row under a Codex status line: the shortcuts, with or without a warning count, which in a narrow pane takes their place. */
const codexHint = (row: string | undefined) => {
  if (!row?.includes('⚠')) return codexShortcuts(row);
  const left = row.slice(0, row.indexOf('⚠')).trimEnd();
  return row.endsWith('· f2 to view') && (!left || left === '← for agents' || codexShortcuts(left));
};

/** The cursor on a row of the box is the caret, a column per character (a row of wide characters is not read). `row` is the cursor row less the box's first text row, `column` its column less the text's first. */
const caretAt = (parts: readonly string[], starts: readonly number[], row: number, column: number) =>
  row >= 0 && row < parts.length && column >= 0 && narrow.test(parts[row]) ? starts[row] + Math.min(column, parts[row].length) : undefined;
const withCaret = (text: string, caret?: number): InputBox => caret === undefined ? {kind: 'text', text} : {kind: 'text', text, caret};

/** A row the next word would not have fitted on was wrapped by the box, and the wrap took one space; any other break is a new line. */
const joinRows = (parts: readonly string[], lengths: readonly number[], width: number) => {
  let text = '';
  const starts = parts.map((part, index) => {
    if (index > 0) text += lengths[index - 1] + 1 + (part.split(' ')[0]?.length ?? 0) > width ? ' ' : '\n';
    const start = text.length;
    text += part;
    return start;
  });
  return {text, starts};
};
/** The `╹▀▀▀` row that closes OpenCode's box, -1 when there is none. */
const openCodeFloor = (lines: readonly string[]) => lines.flatMap((line, index) => /^ *╹▀{10,}$/.test(line) ? [index] : []).at(-1) ?? -1;

const viewportLines = (screen: ScreenSource) => {
  const {length, rows} = screen.viewport();
  return (screen.readRows?.(length - rows, rows) ?? []).map(line => line.trimEnd());
};

/** The model row of OpenCode's box, above `╹▀▀▀` and under a blank `┃` row: `Build · Big Pickle OpenCode · high`, or `Big Pickle · high` in a narrow pane.
 * It follows a `/models` pick at once, which the session records only with the next message. */
export function readOpenCodeModelRow(screen: ScreenSource): string | undefined {
  const lines = viewportLines(screen), bottom = openCodeFloor(lines);
  if (bottom < 2) return;
  const bar = `${' '.repeat(lines[bottom].indexOf('╹'))}┃`;
  return lines[bottom - 2] === bar && lines[bottom - 1].startsWith(`${bar} `) ? lines[bottom - 1].slice(bar.length).trim() : undefined;
}

/** The row closing Gemini CLI's box, directly over its footer's `workspace …` headings; -1 when there is none. A phone-wide pane drops the other columns and at times the `(/directory)` heading. */
const geminiFloor = (lines: readonly string[]) => {
  const bottom = lines.flatMap((line, index) => /^▀{20,}$/.test(line) ? [index] : []).at(-1) ?? -1;
  return bottom >= 0 && /^ workspace(?: |$)/.test(lines[bottom + 1] ?? '') ? bottom : -1;
};

/** The model Gemini CLI's footer names under `/model`: `Auto`, or an id. It follows a `/model` pick at once, which the chat file records only with the next reply.
 * A footer cut short by a narrow pane names none. */
export function readGeminiFooterModel(screen: ScreenSource): string | undefined {
  const lines = viewportLines(screen), bottom = geminiFloor(lines);
  const value = bottom < 0 || !lines[bottom + 1].endsWith('/model') ? undefined : lines[bottom + 2]?.split(/ {2,}/).at(-1);
  return value && /^(?:Auto|[a-z][\w.:/-]*-[\w.:/-]+)$/.test(value) ? value : undefined;
}

/** The right end of the footer under `agy`'s prompt box: `auto · Gemini 3.8 Flash · medium`, the model by its name or its id.
 * It follows a `/model` pick at once, which the hooks report only with the next prompt. A narrow pane drops the model. */
export function readAgyFooter(screen: ScreenSource): string | undefined {
  const lines = viewportLines(screen);
  const bottom = lines.flatMap((line, index) => /^─{24,}$/.test(line) ? [index] : []).at(-1) ?? -1;
  const value = bottom < 0 ? undefined : lines[bottom + 1]?.split(/ {2,}/).at(-1);
  return value?.includes(' · ') ? value : undefined;
}

/** OpenCode 2.3.2 draws its box as the last run of `┃` rows above a `╹▀▀▀` row: a blank row, the text rows (at least one), a blank row and the
 * agent and model row (`Build · Big Pickle OpenCode`). The slash list is rows above it that also end in `┃`. A row holds as many columns as the `╹▀▀▀`
 * row has less two (measured on the session box and the narrower start screen box). Its placeholder shows on the start screen only. */
function liftOpenCodeBox(screen: readonly string[], cursor?: Cursor): InputBox {
  const lines = screen.map(line => line.trimEnd());
  const bottom = openCodeFloor(lines);
  if (bottom < 0 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return unknown;
  const margin = lines[bottom].indexOf('╹'), bar = `${' '.repeat(margin)}┃`;
  let top = bottom;
  while (top > 0 && lines[top - 1].startsWith(bar) && (lines[top - 1].length === bar.length || !lines[top - 1].endsWith('┃'))) top--;
  const rows = lines.slice(top, bottom).map(row => row.slice(margin));
  const [first, ...rest] = rows, mode = rest.pop();
  if (rows.length < 4 || first !== '┃' || rest.pop() !== '┃' || !/^┃ {2}[^ ·][^·]* · \S/.test(mode ?? '') || rest.some(row => row !== '┃' && !row.startsWith('┃  '))) return unknown;
  if (rest.some(row => hidden.test(row))) return unknown;
  const parts = rest.map(row => row.slice(3));
  while (parts.at(-1) === '') parts.pop();
  if (!parts.length || parts.length === 1 && /^Ask anything…(?: ".*")?$/.test(parts[0])) return {kind: 'empty'};
  if (parts.length > 1 && !parts.every(part => narrow.test(part))) return unknown;
  const {text, starts} = joinRows(parts, rest.map(row => row.length), lines[bottom].length - margin - 2);
  return withCaret(text, cursor && caretAt(parts, starts, cursor.y - top - 1, cursor.x - margin - 3));
}

/** Gemini CLI 0.72.0 draws its box between a `▄` row and a `▀` row: ` > ` (` * ` in YOLO mode), and continuation rows indented three columns. Its footer is the row
 * directly under the box (` workspace …`; a phone-wide pane drops the other columns and at times the `(/directory)` heading): a submitted prompt is echoed in the same box without it, and the slash and `@` lists sit between the two, so both are not read. Shell mode (`!`) is not text.
 * A row holds the columns of the box less six; a row that wraps also counts the space after its last word. A full row is a split word or an exact fit, which look the same. */
function liftGeminiBox(screen: readonly string[], cursor?: Cursor): BoxReading {
  const lines = screen.map(line => line.trimEnd());
  const bottom = geminiFloor(lines);
  if (bottom < 0 || lines.slice(bottom + 1).filter(Boolean).length > belowBox) return {box: unknown};
  let top = bottom - 1;
  while (top >= 0 && !/^▄{20,}$/.test(lines[top])) top--;
  const rows = lines.slice(top + 1, bottom), width = lines[bottom].length;
  if (top < 0 || lines[top].length !== width || !/^ [>*](?: |$)/.test(rows[0] ?? '') || rows.slice(1).some(row => row !== '' && !row.startsWith('   '))) return {box: unknown};
  if (rows.some(row => hidden.test(row) || /\[Pasted Text: /.test(row))) return {box: unknown};
  const parts = rows.map(row => row.slice(3));
  // The box shows ten rows of a longer draft and scrolls: ten rows may not be the whole text.
  if (rows.length >= 10) return {box: unknown, clipped: screen.slice(top, bottom + 1)};
  if (parts.length === 1 && (!parts[0] || parts[0] === '  Type your message or @path/to/file')) return {box: {kind: 'empty'}};
  if (parts.length > 1 && (!parts.every(part => narrow.test(part)) || parts.slice(0, -1).some(part => part.length >= width - 6))) return {box: unknown};
  const {text, starts} = joinRows(parts, rows.map((row, index) => row.length + (parts[index + 1]?.trim().includes(' ') ? 1 : 0)), width - 3);
  return {box: withCaret(text, cursor && caretAt(parts, starts, cursor.y - top - 1, cursor.x - 3))};
}

/** The rows of a Grok Build or Cline box as text. Trailing blank rows are the caret's. A full row before another one is a split word or an exact fit, which look the same, so neither is read. */
function joinedBox(rows: readonly string[], width: number, first: number, column: number, cursor?: Cursor): InputBox {
  const parts = [...rows];
  while (parts.at(-1) === '') parts.pop();
  if (parts.length > 1 && (!parts.every(part => narrow.test(part)) || parts.slice(0, -1).some(part => part.length >= width))) return unknown;
  const {text, starts} = joinRows(parts, parts.map(part => part.length), width);
  return text ? withCaret(text, cursor && caretAt(parts, starts, cursor.y - first, cursor.x - column)) : {kind: 'empty'};
}

/** Grok Build 1.0.116 draws its box as a rounded frame two columns in: ` ❯ ` on the first row, continuation rows indented three columns, and the model on the bottom border. Its lists and history panel sit above it,
 * and a dialog is drawn over the frame. Shell mode has `!` for a mark and is not text. A box that scrolls draws a scroll bar. The suggested next prompt is in the box, in a colour the faint cells do not tell, with
 * `Tab/→:accept suggestion` under it. The argument hint and completion of a slash command look the same way, so a slash command is read only with the caret at its end. */
function liftGrokBox(screen: readonly string[], cursor?: Cursor): InputBox {
  const lines = screen.map(line => line.trimEnd());
  const bottom = lines.flatMap((line, index) => /^ {2}╰─+ [^─].* ─╯$/.test(line) ? [index] : []).at(-1) ?? -1;
  const below = lines.slice(bottom + 1);
  if (bottom < 0 || below.filter(Boolean).length > belowBox) return unknown;
  let top = bottom - 1;
  while (top >= 0 && /^ {2}│.*│$/.test(lines[top])) top--;
  const rows = lines.slice(top + 1, bottom);
  if (top < 0 || !/^ {2}╭─+╮$/.test(lines[top]) || lines[top].length !== lines[bottom].length || !/^ {2}│ ❯ /.test(rows[0] ?? '') || rows.slice(1).some(row => !row.startsWith('  │   '))) return unknown;
  if (rows.some(row => hidden.test(row) || /[▀▄█] │$/.test(row))) return unknown;
  if (below.some(row => row.startsWith('  Tab/→:accept suggestion'))) return {kind: 'empty'};
  const parts = rows.map(row => row.slice(6, -2).trimEnd());
  if (parts.length === 1 && parts[0] === 'Build anything') return {kind: 'empty'};
  const box = joinedBox(parts, lines[bottom].length - 8, top + 1, 6, cursor);
  if (box.kind !== 'text') return box;
  if (box.text.startsWith('/') && box.caret !== box.text.length) return unknown;
  // With the history panel or the scrollback focused the box is drawn the same, but Ctrl+E and Ctrl+U act there: only a box with `Enter:send` or `Enter:queue` under it is written to.
  return below.some(row => /^ {2}Enter:(?:send|queue)\b/.test(row)) ? box : {...box, history: true};
}

/** The first row under Cline's box names its mode (a blank row comes before it on the start screen). */
const clineFooter = (lines: readonly string[], below: number) => /[○●] Plan [○●] Act \(Tab\)$/.test(lines.slice(below).find(Boolean) ?? '');
/** Cline CLI 3.0.77 draws its box between two rules of one width and indent (centred and narrower on its start screen): `❯ ` on the first row, continuation rows indented two columns, and its mode under it.
 * Its overlays (menu, settings, model, theme) leave the box drawn: they take the cursor out of it and end in an `Esc` row above it. The box shows at most five rows with no mark that it scrolled, so five rows are not read. */
function liftClineBox(screen: readonly string[], cursor?: Cursor): InputBox {
  const lines = screen.map(line => line.trimEnd());
  const [top, bottom] = lines.flatMap((line, index) => /^ *─{20,}$/.test(line) ? [index] : []).slice(-2);
  // A narrow pane wraps the mode row, so four rows may follow the box.
  if (bottom === undefined || lines[top] !== lines[bottom] || !clineFooter(lines, bottom + 1) || lines.slice(bottom + 1).filter(Boolean).length > belowBox + 1) return unknown;
  if (cursor && (cursor.y <= top || cursor.y >= bottom) || /\bEsc (?:to )?(?:close|cancel)$/.test(lines.slice(0, top).filter(Boolean).at(-1) ?? '')) return unknown;
  const indent = lines[bottom].indexOf('─'), margin = ' '.repeat(indent), rows = lines.slice(top + 1, bottom);
  if (!rows.length || rows.length >= 5 || !`${rows[0]} `.startsWith(`${margin}❯ `) || rows.slice(1).some(row => row !== '' && !row.startsWith(`${margin}  `))) return unknown;
  if (rows.some(row => hidden.test(row))) return unknown;
  const parts = rows.map(row => row.slice(indent + 2));
  if (parts.length === 1 && /^(?:Ask anything\.\.\.|Plan something\.\.\.|What can I do for you\?)$/.test(parts[0])) return {kind: 'empty'};
  return joinedBox(parts, lines[bottom].length - indent - 2, top + 1, indent + 2, cursor);
}

/** What the box holds, and the next prompt the agent suggests when the box is empty and it draws one in faint text (a suggestion is not typed text: the box is `empty`). */
export type BoxReading = Readonly<{box: InputBox; suggestion?: string; collapsedPaste?: true; clipped?: readonly string[]; subagent?: true}>;
/** Codex's terminal shows one of its sub-agents: the box says so while empty, else the status row ends in the sub-agent's path (MultiAgentV2; recorded on 0.174.0 and 0.180.0).
 * The box is that thread's, not the conversation's, so nothing is read from it or sent to it. */
const codexSubagent = (row: string, below: readonly string[]) => row.startsWith('› Viewing sub-agent') || below.some(line => /· `\/root\/[^`]*(?:`|…)/.test(line));
export const liftInputBox = (agent: string, screen: readonly string[], cursor?: Cursor): InputBox => readInputBox(agent, screen, undefined, cursor).box;

/** `faint` says per screen row whether its text after the prompt mark is all faint (`TerminalAdapter.readFaintRows`); without it a suggestion reads as typed text. */
export function readInputBox(agent: string, screen: readonly string[], faint?: readonly boolean[], cursor?: Cursor, columns?: number): BoxReading {
  if (agent === 'OpenCode') return {box: liftOpenCodeBox(screen, cursor)};
  if (agent === 'Gemini CLI') return liftGeminiBox(screen, cursor);
  if (agent === 'Grok Build') return {box: liftGrokBox(screen, cursor)};
  if (agent === 'Cline CLI') return {box: liftClineBox(screen, cursor)};
  const profile = profiles[agent];
  if (!profile) return {box: unknown};
  // Claude Code draws a no-break space after its prompt mark.
  const lines = screen.map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  if(agent==='Claude Code'){
    const clipped=claudeClippedBox(lines);
    if(clipped)return {box:unknown,clipped:screen.slice(clipped.top,clipped.footer+1)};
  }
  const found = ruledBox(lines, profile.below) ?? (profile.bare ? bareBox(lines, profile.mark, columns) : undefined);
  // Cline's box reads as Claude Code's but for the mode row under it.
  if (!found || clineFooter(lines, found.below)) return {box: unknown};
  const {first, rows, width, below, history} = found;
  // The editor hint on the status row under a multi-line box is not a dialog footer (a dialog has no rule under its rows).
  if (profile.dialog(screen.map((line, index) => index >= below ? line.replace(editorHint, '') : line)).kind !== 'none') return {box: unknown};
  // An empty box is the bare mark: its trailing space is not on the screen.
  if (!rows.length || !(rows[0].startsWith(profile.mark) || rows[0] === profile.mark.trimEnd()) || rows.slice(1).some(row => !row.startsWith('  ') && row !== '')) return {box: unknown};
  // A paste or image token inside the editor hides its contents.
  if (rows.some(row => hidden.test(row))) return {box: unknown, collapsedPaste: true};
  if (agent === 'Codex' && codexSubagent(rows[0], lines.slice(below))) return {box: unknown, subagent: true};
  const parts = rows.map(row => row.slice(2));
  // Claude Code draws its suggested next prompt in the box in faint text, as the text of a draft would look but for that.
  const reading = (text: string, caret?: number): BoxReading => profile.suggests && faint && rows.every((_, index) => faint[first + index]) ? {box: {kind: 'empty'}, suggestion: text} : {box: {kind: 'text', text, ...caret !== undefined && {caret}, ...history && {history: true as const}}};
  if (parts.length === 1 && (!parts[0] || profile.placeholder.test(parts[0]))) return {box: {kind: 'empty'}};
  if (parts.length > 1 && (!parts.every(part => narrow.test(part)) || !width)) return {box: unknown};
  // Claude wraps at or before the last two columns of its full-width rule (measured on 2.1.326), Codex before the last one (0.180.0).
  const {text, starts} = joinRows(parts, rows.map(row => row.length), Math.max(0,(width ?? 0)-(agent==='Claude Code'?3:1)));
  return reading(text, cursor && caretAt(parts, starts, cursor.y - first, cursor.x - 2));
}

/** The rows of a box found on the screen: where its first row is, the row the rows under it start at, and the columns a row wraps at (`undefined` when not known). */
type Found = Readonly<{first: number; rows: string[]; width?: number; below: number; history?: true}>;
function claudeClippedBox(lines:readonly string[]) {
  const rules=lines.flatMap((line,index)=>rule.test(line)||clippedRule.test(line)?[index]:[]);
  if(rules.length<2)return;
  const [top,bottom]=rules.slice(-2);
  const above=clippedRule.test(lines[top])&&lines[top].includes('↑');
  const below=clippedRule.test(lines[bottom])&&lines[bottom].includes('↓');
  if((!above&&!below)||(!above&&!rule.test(lines[top]))||(!below&&!rule.test(lines[bottom]))
    ||lines[top].length!==lines[bottom].length||bottom<=top+1)return;
  const body=lines.slice(top+1,bottom);
  const footer=bottom+1;
  if(!body.every((line,index)=>(index===0&&!above?/^❯ /:/^ {2}/).test(line)&&!hidden.test(line))
    ||!lines[footer]?.trim()||lines.slice(footer+1).some(Boolean))return;
  return {top,footer};
}
/** The box between the last two rules (a rule is as wide as the pane), with at most `belowBox` rows under it. */
function ruledBox(lines: readonly string[], limit = belowBox): Found | undefined {
  const rules = lines.flatMap((line, index) => rule.test(line.trim()) || historyRule.test(line.trim()) ? [index] : []);
  const [top, bottom] = rules.slice(-2);
  if (rules.length < 2 || lines.slice(bottom + 1).filter(Boolean).length > limit) return undefined;
  return {first: top + 1, rows: lines.slice(top + 1, bottom), width: lines[bottom].length, below: bottom + 1, ...historyRule.test(lines[top].trim()) && {history: true as const}};
}
/** Codex 0.174.0 draws no rules when the terminal has no color (`NO_COLOR`, or a `TERM` such as `xterm` without 256 colors): the box is the `› ` row and the rows that follow it, a blank row,
 * the model row (`GPT-6.2-Sol medium · ~/work`) and the footer row (`← for agents · ? for shortcuts`, or only its warnings). The model row is the last one that follows a blank row and starts with a word. A row wraps at the
 * columns of the pane, which the rows do not say: without `columns`, a box of several rows is not read. */
function bareBox(lines: readonly string[], mark: string, columns?: number): Found | undefined {
  const model = lines.flatMap((line, index) => index > 1 && lines[index - 1] === '' && /^ {2}\w.* · \S/.test(line) ? [index] : []).at(-1) ?? -1;
  if (model < 0 || lines.slice(model).filter(Boolean).length > belowBox) return undefined;
  let first = model - 2;
  while (first >= 0 && !lines[first].startsWith(mark) && (lines[first] === '' || lines[first].startsWith('  '))) first--;
  return first >= 0 && lines[first].startsWith(mark) ? {first, rows: lines.slice(first, model - 1), width: columns, below: model} : undefined;
}

const claudeModes: Readonly<Record<string, string>> = {'manual mode on': 'default', 'accept edits on': 'acceptEdits', 'plan mode on': 'plan', 'auto mode on': 'auto', 'bypass permissions on': 'bypassPermissions'};
const claudeModeRow = new RegExp(`^ *[⏸⏵]+ +(${Object.keys(claudeModes).join('|')})(?![a-z])`);

/** The permission mode Claude Code's status line under its box names. It follows Shift+Tab at once, which the transcript records only with the next prompt. */
export function readClaudeModeRow(screen: ScreenSource): string | undefined {
  const {length, rows} = screen.viewport();
  const lines = (screen.readRows?.(length - rows, rows) ?? []).map(line => line.replace(/\u00a0/g, ' ').trimEnd());
  const found = ruledBox(lines), cursor = screen.cursor?.();
  // In split panes the lowest box can be another pane's: the terminal cursor sits in the box of the focused one.
  if (!found || cursor && (cursor.y < found.first || cursor.y >= found.below - 1)) return;
  const modes = new Set(lines.slice(found.below).flatMap(line => claudeModeRow.exec(line)?.[1] ?? []));
  return modes.size === 1 ? claudeModes[[...modes][0]] : undefined;
}

/** The agent's input box on the live screen of `screen`, read with the faint cells where the backend has them: the one way to read the box, so a suggestion is never taken for typed text. */
export function readScreenBox(screen: ScreenSource, agent: string): BoxReading {
  const {length, rows} = screen.viewport(), first = length - rows;
  return readInputBox(agent, screen.readRows?.(first, rows) ?? [], screen.readFaintRows?.(first, rows, {start: profiles[agent]?.mark.length ?? 0, end: 1 << 20}), screen.cursor?.(), screen.size?.().columns);
}

/** Candidate rows only. The host proves the exact styled draft, including line breaks and wrap spaces. */
export function claudeMirroredPromptSeen(screen: ScreenSource, expected: string): readonly string[] | undefined {
  if (!expected.split('\n').every(line => /^[ -~]+$/.test(line) && line.trim() === line)) return;
  const {length,rows}=screen.viewport(), start=length-rows;
  const raw=screen.readRows?.(start,rows)??[];
  const {box,clipped}=readInputBox('Claude Code',raw,screen.readFaintRows?.(start,rows,{start:2,end:1<<20}),screen.cursor?.(),screen.size?.().columns);
  if(clipped)return clipped;
  if(box.kind!=='text'||box.history)return;
  const found=ruledBox(raw.map(row=>row.replace(/\u00a0/g,' ').trimEnd()));
  if(!found||!raw[found.below]?.trim())return;
  // The same screen can depict a hard newline, a soft wrap, or multiple wrap spaces.
  let remaining=expected;
  for(const row of found.rows){
    const text=row.slice(2);
    if(!text||!remaining.startsWith(text))return;
    remaining=remaining.slice(text.length).replace(/^(?: +|\n)/,'');
  }
  if(remaining)return;
  return raw.slice(found.first-1,found.below+1);
}

// Claude shows at most twenty rows of its editor; a taller draft is clipped behind the ↑ more rule.
export function claudeBoxViewport(screen:ScreenSource):{columns:number;rows:number}|undefined {
  const {length,rows}=screen.viewport();
  const found=ruledBox((screen.readRows?.(length-rows,rows)??[]).map(row=>row.trimEnd()));
  return found?.width?{columns:found.width,rows:Math.min(20,Math.max(0,rows-4))}:undefined;
}

/** Current fully visible Claude editor for an explicit discard. Its rows do not prove hidden text identity. */
export function claudeDiscardSeen(screen:ScreenSource):readonly string[]|undefined {
  const {length,rows}=screen.viewport(),raw=screen.readRows?.(length-rows,rows)??[];
  const lines=raw.map(row=>row.replace(/\u00a0/g,' ').trimEnd()),found=ruledBox(lines);
  if(!found||found.history||found.rows.length<1||found.rows.length>40||found.first<1||!/^─{24,400}$/.test(lines[found.first-1])||lines[found.first-1]!==lines[found.below-1])return;
  const footer=lines[found.below]?.trim();
  if(!footer||!/^([⏸⏵ ]*)(manual mode on|auto mode on|accept edits on|plan mode on|bypass permissions on)(?:$|[ (·])/.test(footer)||footer.includes('esc to interrupt'))return;
  if(!/^❯(?: [ -~]*)?$/.test(found.rows[0])||found.rows.slice(1).some(row=>row!==''&&!/^ {2}[ -~]+$/.test(row)))return;
  if(emptyAgentPromptSeen(screen,'Claude Code'))return;
  if(screen.readFaintRows?.(length-rows+found.first,found.rows.length,{start:2,end:1<<20}).some(Boolean))return;
  return lines.slice(found.first-1,found.below+1);
}

/** Only a strictly shorter visible prefix can continue a confirmed discard; final emptiness is verified separately. */
export function claudeDiscardProgress(before:readonly string[],after:readonly string[]):boolean {
  const body=(seen:readonly string[])=>seen.slice(1,-2).map(row=>row.slice(2)).join('\n');
  const previous=body(before),next=body(after);
  return before[0]===after[0]&&before.at(-1)===after.at(-1)&&next.length<previous.length&&previous.startsWith(next);
}

/** The one empty input row of Gemini CLI 0.74.1 and Grok Build 1.0.116: the caret column, then the top edge, row and bottom edge. Read apart from
 * the mirrored boxes: a phone-width Gemini footer names no model, and streaming also takes a box that shows a suggested prompt only with the caret at its start. */
const oneRowBoxes: Readonly<Record<string, readonly [number, ...RegExp[]]>> = {
  'Gemini CLI': [3, /^▄{10,}$/, /^ [>*] {3}Type your message or @path\/to\/file$/, /^▀{10,}$/],
  'Grok Build': [6, /^ {2}╭─.*─╮$/, /^ {2}│ ❯.*│$/, /^ {2}╰─.*─╯$/],
};

/** Candidate normal empty editor; the host checks style, cursor, program and the exact block again before committing a streamed prompt. */
export function emptyAgentPromptSeen(screen: ScreenSource, agent: string): readonly string[]|undefined {
  const {length,rows}=screen.viewport(), start=length-rows;
  const raw=screen.readRows?.(start,rows)??[];
  const oneRow=oneRowBoxes[agent];
  if(oneRow){
    const [x,...edges]=oneRow,cursor=screen.cursor?.();
    if(cursor?.x!==x||cursor.y<1)return;
    const seen=raw.slice(cursor.y-1,cursor.y+2);
    return seen.length===3&&edges.every((edge,index)=>edge.test(seen[index].trimEnd()))?seen:undefined;
  }
  const columns=screen.size?.().columns;
  if(readInputBox(agent,raw,screen.readFaintRows?.(start,rows,{start:2,end:1<<20}),screen.cursor?.(),columns).box.kind!=='empty')return;
  const lines=raw.map(row=>row.replace(/\u00a0/g,' ').trimEnd());
  if(agent==='OpenCode'){
    const bottom=lines.flatMap((row,index)=>/^ {2}╹▀{10,}$/.test(row)?[index]:[]).at(-1)??-1;
    if(bottom>=4&&lines.slice(bottom-4,bottom-1).every(row=>row==='  ┃')&&/^  ┃  Build · \S/.test(lines[bottom-1])&&lines[bottom+1]?.endsWith('ctrl+p commands'))return raw.slice(bottom-4,bottom+2);
    return;
  }
  const profile=profiles[agent],ruled=ruledBox(lines,profile.below), found=ruled??(profile.bare?bareBox(lines,profile.mark,columns):undefined);
  if(!found||found.history||found.rows.length!==1)return;
  // The terminal display can include its own status bar; the host captures only pane rows.
  const footer=raw[found.below]?.trim();
  if(!footer)return;
  let end=found.below+1;
  if(agent==='Codex'&&!codexShortcuts(footer)){
    // A status line wraps onto indented rows; the hint row ends the block, and the host expects every row of it.
    let hint=end;
    while(hint<found.below+4&&!codexHint(lines[hint]?.trim())&&/^ {2}\S/.test(lines[hint]??''))hint++;
    const ended=codexHint(lines[hint]?.trim());
    if(!/^.+ · .+/.test(lines.slice(found.below,ended?hint:end).map(row=>row.trim()).join(' ')))return;
    if(ended)end=hint+1;
  }
  return raw.slice(ruled?found.first-1:found.first,end);
}


/** The full visible current rejection editor; the character count is not hidden-text identity. */
export type RejectedCodexInput=Readonly<{seen:readonly string[];provided:number;x:number;y:number;width:number}>;
/** A real Codex rejection, not the app imposing a guessed size cap. Show only a matching visible count. */
export function codexPromptLengthRefusal(screen:ScreenSource,provided:number):number|undefined{
  const {length,rows}=screen.viewport();
  return codexPromptLengthRefusalRows(screen.readRows?.(length-rows,rows)??[],provided,screen.size?.().columns);
}
/** The same reading from rows a host observed, for a display this client cannot read itself. */
export function codexPromptLengthRefusalRows(raw:readonly string[],provided:number,columns?:number):number|undefined{
  const lines=raw.map(row=>row.trimEnd()),ruled=ruledBox(lines);
  return refusalLimit(lines,provided,ruled,ruled?.width)??refusalLimit(lines,provided,bareBox(lines,profiles.Codex.mark),columns,true);
}
function refusalLimit(lines:readonly string[],provided:number,box:Found|undefined,columns?:number,bare=false):number|undefined{
  if(!box||box.history||box.rows.length!==1||box.rows[0]!==`› [Pasted Content ${provided} chars]`)return;
  const before=lines.slice(0,box.first-(bare?0:1));
  let last=before.length-1;
  while(last>=0&&!before[last].trim())last--;
  const warning=/^■ Message exceeds the maximum length of (\d+) characters \((\d+) provided\)\.$/;
  const matches=before.flatMap((row,start)=>{
    if(!row.trimStart().startsWith('■ '))return [];
    let parts=[row.trim()];
    for(let end=start;end<=last&&end-start<4;end++){
      const match=parts.map(part=>warning.exec(part)).find(Boolean);
      if(match)return [{match,end}];
      const next=before[end+1]?.trim();
      if(!next||next.startsWith('■ '))break;
      // Only a full physical row can split a word; a shorter row always leaves a space.
      parts=parts.flatMap(part=>[part+' '+next,...(columns===[...before[end]].length?[part+next]:[])]);
    }
    return [];
  });
  if(matches.length!==1||Number(matches[0].match[2])!==provided||bare&&matches[0].end!==last)return;
  const limit=Number(matches[0].match[1]);
  return Number.isSafeInteger(limit)&&limit>0&&limit<provided?limit:undefined;
}
/** Full physical viewport and caret for the user's explicit discard. The host independently verifies styles and current target.
 * The visible token cannot identify its hidden text, even when its character count matches the earlier prompt. */
export function rejectedCodexInput(screen:ScreenSource,provided:number):RejectedCodexInput|undefined{
  const {length, rows, top, following} = screen.viewport(), size = screen.size?.(), cursor = screen.cursor?.();
  if (!size || !cursor || size.rows !== rows || rows > 100 || size.columns > 400) return;
  const seen = screen.readRows?.(length - rows, rows).map(row => row.trimEnd()) ?? [];
  if (seen.length !== rows) return;

  const ruled = ruledBox(seen);
  let box = refusalLimit(seen, provided, ruled) ? ruled : undefined;
  if (!box && following && top === length - rows && Number.isSafeInteger(cursor.x) && cursor.x < size.columns) {
    const bare = bareBox(seen, profiles.Codex.mark, size.columns);
    // A live borderless editor ends with its model and at most the known shortcuts row.
    // The warning must be the last output above its token, as checked by refusalLimit.
    if (bare && seen.slice(bare.below + 1).every((row, index) => !row || index === 0 && codexShortcuts(row.trim())) &&
        refusalLimit(seen, provided, bare, size.columns, true)) box = bare;
  }
  if (!box || cursor.y !== box.first || cursor.x < 2 || cursor.x > box.rows[0].length) return;
  return {seen, provided, x: cursor.x, y: cursor.y, width: size.columns};
}
