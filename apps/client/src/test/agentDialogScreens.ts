import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ScreenSource} from '../AgentPickerDock';
import {rewindRestoreCapture} from './claudeRewindFrames';
const testDirectory = dirname(fileURLToPath(import.meta.url));
export const sharedGuardDialogCaptures = join(testDirectory, '../../../../packages/herdr-guard/fixtures');
/** The recorded screens that live with the Herdr guard fixtures and are read by both test suites. */
export const sharedGuardDialogName = /^codex-0\.(?:174\.0-update|180\.0-update-standalone)(?:-narrow)?$/;
/** The sign-in method page as Claude Code 2.1.354 draws it in a 32 column pane. Held here: the in-session `/login` recording repeats most of these words. */
export const claudeSignInMethodNarrow: readonly string[] = [
  'Welcome to Claude Code v2.1.354',
  '',
  ' Claude Code can be used with',
  ' your Claude subscription or',
  ' billed based on API usage',
  ' through your Console account.',
  '',
  ' Select login method:',
  '',
  ' ❯ 1. Claude account with',
  '      subscription · Individual,',
  '      Team, or Enterprise',
  '   2. Anthropic Console account',
  '      · API usage billing',
  '   3. 3rd-party platform ·',
  '      Bedrock, Microsoft',
  '      Foundry, Google Vertex AI',
];
/** Kimi Code's approval, recorded with the companion's model tests and read by both suites. */
export const sharedAgentDialogName = 'kimi-code-2.11.0-approval';
/** Captured terminal rows shared by the renderer and guard tests. */
const capturedRows = (name: string) => {
  const directory = sharedGuardDialogName.test(name) ? sharedGuardDialogCaptures : join(testDirectory, 'agentDialogs');
  const file = name === sharedAgentDialogName ? join(testDirectory, '../../../agent/tests/fixtures/kimi-2.11.0-approval.txt') : join(directory, `${name}.txt`);
  return readFileSync(file, 'utf8').split('\n');
};
export function dialogScreen(name: string): string[] {
  const rewind = rewindRestoreCapture(name);
  if (rewind) return rewind;
  const rows = capturedRows(name);
  if (name.startsWith('claude-2.1.326-memory-toggle-')) {
    // Actual 2.1.326 captures differ from the recorded file pane only in the divider, indent and these rows.
    // Keep the deltas instead of duplicating the unchanged lines in three fixture files.
    const base = dialogScreen('claude-2.1.326-memory').map(row => row && ` ${row}`);
    if (name.endsWith('-narrow')) {
      base[0] = '▔'.repeat(44); [base[5], base[6]] = rows;
      base.splice(9, 3, rows[2], '   https://code.claude.com/docs/en/memory', '', rows[3]);
    } else {
      base[0] = '▔'.repeat(100); [base[3], base[11]] = rows;
    }
    return base;
  }
  // A compact capture can reuse unchanged vendor text from an earlier capture: @rows FILE FIRST-LAST
  // (one-based inclusive). An optional INDENT:WORD_COUNTS encodes the *recorded* wrapping, not a guessed reflow.
  return rows.flatMap(row => {
    const ref = /^@rows ([\w.-]+) (\d+)-(\d+)(?: (\d+):([\d,]+))?$/.exec(row);
    if (!ref) return [row];
    const reused = dialogScreen(ref[1]).slice(Number(ref[2])-1, Number(ref[3]));
    if (!ref[5]) return reused;
    const tokens = reused.map(line => line.trim()).join(' ').split(/ +/), counts = ref[5].split(',').map(Number);
    if (counts.reduce((sum,count)=>sum+count,0) !== tokens.length) throw new Error(`Capture ${name}: reused text has changed`);
    return counts.map(count => ' '.repeat(Number(ref[4]))+tokens.splice(0,count).join(' '));
  });
}
/** What tmux draws for a pane that fills a 100x40 window: the program's rows from the top, then the status row at the bottom. */
export const onTmux = (rows: string[]) => [...rows, ...Array(39 - rows.length).fill(''), ' [work] 0:node*                                     "host" 12:34 12-Nov-26'];
/** The /model picker with the highlight on option `to` (1 to 5), as the TUI redraws it after an arrow key. */
export const modelScreen = (to: number) => onTmux(dialogScreen('model')).map(row => row.replace(/^ {2}❯ (\d)\./, '    $1.').replace(new RegExp(`^ {4}${to}\\.`), `  ❯ ${to}.`));
/** The two pointers persist when focus moves to Auto-memory; the live 2.1.326 capture changes the key hint to Space. */
export const memoryToggleScreen = (enabled = true) => dialogScreen(enabled ? 'claude-2.1.326-memory-toggle-on' : 'claude-2.1.326-memory-toggle-off');
/** Actual 100×30 (Git project) and 40×24 memory captures: arrows move the file pointer, but only the footer says which group has focus. */
export function memoryFocusScreen(focus:'files'|'toggle', selected=0, narrow=false) {
  const rows=memoryToggleScreen();
  // The fixture was captured in a Git project; at 40 columns both descriptions and the link are cropped/wrapped.
  rows[6]=rows[6].replace('Saved in','Checked in at');
  if(narrow){
    rows[0]=" tmux focus-events off · add 'set -g … ▔";
    rows[5]='   ❯ User instructi…   Saved in ~/.c…';
    rows[6]='     Project instru…   Checked in at…';
    rows.splice(9,1,'   Learn more: https://code.claude.co','   m/docs/en/memory');
  }
  return rows.map((row,index)=>index>=5&&index<=7?row.replace(/^ {3}(?:❯ |  )/,index===5+selected?'   ❯ ':'     '):row.includes('Space to toggle')?`   ${narrow?'':'↑/↓ to navigate · '}${focus==='toggle'?'Space to toggle':'Enter to select'} · Esc to close`:row);
}
/** How many times `block` is on `screen` as one run of rows, compared without trailing blanks: what the host asks of a pane before it presses a key. */
export const runsOn = (screen: readonly string[], block: readonly string[]) => {
  const rows = screen.map(row => row.trimEnd());
  return rows.filter((_, start) => block.length > 0 && block.every((row, offset) => rows[start + offset] === row.trimEnd())).length;
};
/** A terminal whose screen a test controls; `set` redraws it like the agent's output would. */
export function fakeTerminal(initial: string[]) {
  let rows = initial;
  const listeners = new Set<() => void>();
  const terminal: ScreenSource = {readRows: (first, count) => Array.from({length: count}, (_, row) => rows[first + row] ?? ''), viewport: () => {const height = Math.max(40, rows.length); return {top: 0, rows: height, length: height, following: true};},
    subscribe: listener => {const notify = () => listener({type: 'output'}); listeners.add(notify); return {dispose: () => {listeners.delete(notify);}};}};
  return {terminal, set: (next: string[], notify = true) => {rows = next; if (notify) listeners.forEach(listener => listener());}};
}
/** An input as the keys it presses: a `pick` or `dismiss` without the dialog rows it was read from. */
export const withoutSeen = (input: object) => {const {seen, ...key} = input as {seen?: unknown}; return key;};
/** Codex 0.172.0's `/model` list: ten rows, a window of eight in view from row `first` with the highlight on row `at`, a `↑` or `↓` row where rows are hidden, and no number
 * after the ninth. The last window is the real screen (`codex-0.172.0-model-scrolled`); the others move over the same rows (the lift test checks the two agree). */
const codexModelRows = (() => {
  const recorded = dialogScreen('codex-0.172.0-model-scrolled');
  return ['  1. GPT-6.2-Sol (current)  Fast, go-to model for coding and everyday work.', '  2. GPT-6.2-Astra          Our most capable model for complex coding and professional work.',
    ...recorded.slice(4, 12).map(row => row.replace(/^›/, ' '))];
})();
export const codexModelWindow = (first: number, at: number) => ['', '  Select Model and Effort', '', first > 1 ? '↑' : '',
  ...codexModelRows.slice(first - 1, first + 7).map((row, index) => first + index === at ? `›${row.slice(1)}` : row),
  first + 7 < codexModelRows.length ? '↓' : '', '  enter select · esc back'];

/** `dialogScreen(name)` as a TUI redraws it in a pane `cols` wide: the rule cut to it, longer rows word-wrapped under their own indent. */
export function wrappedScreen(name: string, cols: number): string[] {
  return dialogScreen(name).flatMap(row => {
    if (/^─+$/.test(row)) return [row.slice(0, cols)];
    const indent = row.length - row.trimStart().length;
    return row.length <= cols ? [row] : row.trim().match(new RegExp(`\\S.{0,${cols - indent - 1}}(?= |$)`, 'g'))!.map(part => ' '.repeat(indent) + part);
  });
}
