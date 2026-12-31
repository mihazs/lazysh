import {lastWhere, liftDialog, rule as claudeRule, type Lift, type LiftedDialog} from './agentDialogLift';
import {liftGeminiDialog} from './agentDialogLiftGemini';
import {liftKimiDialog, readKimiBox} from './agentDialogLiftKimi';
import {readInputBox} from './agentInputLift';
import type {DialogAnswer} from './ChatTerminalInput';

/** Codex's rewind (0.174.0, `src/test/agentDialogs/codex-0.174.0-rewind-*.txt`): Esc on an idle, empty input box shows `esc again to edit previous message`; Esc again opens its transcript
 * (`Browsing transcript · ←→/hl prompts · ↵ rewind`) with the last prompt selected, Left selects the one before it, and Enter puts the selected prompt back in the input box and says
 * `Conversation reverted to this point. File changes are unchanged.` Codex has no code restore, so the plan has no key that could ask for one.
 *
 * The plain transcript rows do not carry selection ink: the plan counts steps from the conversation, and tmux requires the chosen visible prompt's reverse ink before confirming.
 * Every key carries the observed rows, and the returned prompt is compared with the one that was chosen. */
export type RewindScreen =
  | {kind: 'idle'; empty: boolean; hint: boolean; rows: readonly string[]}
  | {kind: 'transcript'; rows: readonly string[]}
  | {kind: 'other'};
const other: RewindScreen = {kind: 'other'};
const footer = /^Browsing transcript\b.*↵ rewind\b/, hintRow = /^esc again to edit previous message$/, working = /\besc to interrupt\b/, rule = /^─{20,}$/;
/** The most rows the host compares with the pane for the transcript: far fewer than it accepts. */
const block = 24;

export function readRewind(screen: readonly string[]): RewindScreen {
  const lines = screen.map(line => line.trimEnd());
  const last = lastWhere(lines, line => !!line.trim());
  if (last < 0) return other;
  // The block ends on the footer and holds the four rows with text above it (a short transcript leaves blank rows between): the host refuses one that starts blank or has too little text.
  if (footer.test(lines[last].trim())) {
    let from = last, text = 1;
    while (from > 0 && text < 4 && last - from < block) {from--; if (lines[from].trim()) text++;}
    const rows = lines.slice(from, last + 1);
    const found = rows.slice(rows.findIndex(row => row.trim()));
    return found.filter(row => row.trim()).length >= 3 ? {kind: 'transcript', rows: found} : other;
  }
  const rules = lines.flatMap((line, index) => rule.test(line.trim()) ? [index] : []);
  if (rules.length < 2 || lines.some(line => working.test(line))) return other;
  const box = readInputBox('Codex', lines).box;
  if (box.kind === 'unknown') return other;
  // Two rows above the box show a turn that runs (`Working (3s • esc to interrupt)`): they are part of what the host compares.
  const rows = lines.slice(Math.max(rules.at(-2)! - 2, 0), last + 1);
  return {kind: 'idle', empty: box.kind === 'empty', hint: hintRow.test(lines[last].trim()), rows: rows.slice(rows.findIndex(row => row.trim()))};
}

/** How many times Left is pressed to go from the last prompt to prompt `index` of `prompts`: the prompts after it. -1 when `index` is no prompt. */
export const stepsBack = (prompts: readonly unknown[], index: number) => index >= 0 && index < prompts.length ? prompts.length - 1 - index : -1;

export type RewindFailure = 'busy' | 'draft' | 'screen' | 'refused' | 'unread' | 'recovery';
export type Rewound = Readonly<{ok: true; text?: string; /** The prompt that came back is the one chosen. */ same?: boolean; /** Claude and Kimi Code leave their highlighted picker to the native card; no restore is confirmed. */ picker?: true} | {ok: false; reason: RewindFailure}>;
type RewindKey = Extract<DialogAnswer, {kind: 'rewind'}>['key'];
export type Dependencies<K extends RewindKey = RewindKey> = Readonly<{
  /** The pane's rows, read again from the host. */ read: () => Promise<readonly string[]>;
  /** One guarded key: false when the host did not press it. */ answer: (answer: {kind: 'rewind'; key: K; seen: readonly string[]; expected?: string}) => Promise<boolean>;
  pause?: (milliseconds: number) => Promise<void>;
}>;
const normal = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Esc, Esc (leaving the transcript open when `steps` is undefined), then Left once per step and Enter. Each key waits until the screen shows what it should; a screen that does not
 * stops the plan with nothing pressed after it. `expected` is the prompt the steps lead to. */
export async function rewindCodex({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Dependencies<'open' | 'back' | 'confirm'>, steps?: number, expected?: string): Promise<Rewound> {
  const screen = async () => readRewind(await read());
  const settle = async (test: (screen: RewindScreen) => boolean) => {for (let attempt = 0; attempt < 60; attempt++) {const now = await screen(); if (test(now)) return now; await pause(150);} return undefined;};
  const first = await screen();
  if (first.kind !== 'idle') return {ok: false, reason: 'busy'};
  if (!first.empty) return {ok: false, reason: 'draft'};
  if (!await answer({kind: 'rewind', key: 'open', seen: first.rows})) return {ok: false, reason: 'refused'};
  const hint = await settle(now => now.kind === 'idle' && now.hint);
  if (hint?.kind !== 'idle' || !await answer({kind: 'rewind', key: 'open', seen: hint.rows})) return {ok: false, reason: hint ? 'refused' : 'screen'};
  let page = await settle(now => now.kind === 'transcript');
  if (page?.kind !== 'transcript') return {ok: false, reason: 'screen'};
  if (steps === undefined) return {ok: true};
  for (let step = 0; step < steps; step++) {
    if (!await answer({kind: 'rewind', key: 'back', seen: page.rows})) return {ok: false, reason: 'refused'};
    await pause(150);
    const next = await settle(now => now.kind === 'transcript');
    if (next?.kind !== 'transcript') return {ok: false, reason: 'screen'};
    page = next;
  }
  const selected=expected!==undefined&&expected.trim()&&new TextEncoder().encode(expected).length<=4096&&!/\p{Cc}/u.test(expected)?expected:undefined;
  if (!await answer({kind: 'rewind', key: 'confirm', seen: page.rows,...selected===undefined?{}:{expected:selected}})) return {ok: false, reason: 'refused'};
  // Codex takes a moment to rebuild its history: the prompt is in the box once the transcript is gone.
  for (let attempt = 0; attempt < 60; attempt++) {
    const rows = await read();
    const now = readRewind(rows);
    if (now.kind === 'idle') {
      const box = readInputBox('Codex', rows).box;
      if (box.kind === 'text') return {ok: true, text: box.text, same: expected === undefined || normal(box.text) === normal(expected)};
    }
    await pause(150);
  }
  return {ok: false, reason: 'unread'};
}


/** The known rewind footer is the only screen on which recovery may press Escape. Never retry uncertainty. */
export async function dismissRewind({read,answer,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))}:Dependencies<'cancel'>,allowed:boolean):Promise<Rewound>{
  const screen=readRewind(await read());
  if(screen.kind==='idle')return {ok:true};
  if(!allowed||screen.kind!=='transcript'||!screen.rows.at(-1)?.trim().endsWith('· esc back'))return {ok:false,reason:'recovery'};
  if(!await answer({kind:'rewind',key:'cancel',seen:screen.rows}))return {ok:false,reason:'refused'};
  for(let attempt=0;attempt<60;attempt++){
    if(readRewind(await read()).kind==='idle')return {ok:true};
    await pause(150);
  }
  return {ok:false,reason:'recovery'};
}

/** Claude Code's picker is distinct from its separate restore confirmation. The latter is never part of this key plan. */
type ClaudeRewind = {kind: 'idle'; rows: readonly string[]} | {kind: 'list'; dialog: LiftedDialog} | {kind: 'draft' | 'other'};
export function readClaudeRewind(screen: readonly string[]): ClaudeRewind {
  const lift = liftDialog(screen);
  if (lift.kind === 'dialog' && lift.dialog.title === 'Rewind' && lift.dialog.body.join(' ') === 'Restore the code and/or conversation to the point before…' && lift.dialog.hint.at(-1)?.toLowerCase().includes('enter to continue · esc to cancel')) return {kind: 'list', dialog: lift.dialog};
  if (lift.kind !== 'none' || screen.some(line => working.test(line))) return {kind: 'other'};
  const box = readInputBox('Claude Code', screen).box;
  if (box.kind !== 'empty') return {kind: box.kind === 'text' ? 'draft' : 'other'};
  const lines = screen.map(line => line.trimEnd());
  const rules = lines.flatMap((line, index) => claudeRule.test(line.trim()) ? [index] : []);
  const [top, bottom] = rules.slice(-2);
  // The empty mark alone, not a typed or suggested prompt, is the screen the host admits.
  if (rules.length < 2 || bottom !== top + 2 || lines[top + 1].trim() !== '❯') return {kind: 'other'};
  return {kind: 'idle', rows: lines.slice(top, lastWhere(lines, line => !!line.trim()) + 1)};
}

/** Type `/undo` into Kimi Code's empty box, optionally highlight the chosen prompt, and leave the Enter to the native card. A list shows five rows and
 * scrolls, so the chosen prompt is proved only once the highlight reaches it; a long one ends in `…`. */
export async function rewindKimi({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Readonly<{read: Dependencies['read']; answer: (answer: DialogAnswer) => Promise<boolean>; pause?: Dependencies['pause']}>, steps?: number, expected?: string): Promise<Rewound> {
  const box = readKimiBox(await read());
  if (typeof box === 'string') return {ok: false, reason: box === 'draft' ? 'draft' : 'busy'};
  if (!await answer({kind: 'rewind', key: 'kimi_open', seen: box})) return {ok: false, reason: 'refused'};
  const settle = async (test: (dialog: LiftedDialog) => boolean) => {
    for (let attempt = 0; attempt < 60; attempt++) {const now = liftKimiDialog(await read()); if (now.kind === 'dialog' && test(now.dialog)) return now.dialog; await pause(150);}
    return undefined;
  };
  let page = await settle(() => true);
  if (!page) return {ok: false, reason: 'screen'};
  for (let step = 0; step < (steps ?? 0); step++) {
    const before: string = JSON.stringify(page.rows);
    if (!await answer({kind: 'pick', rows: -1, enter: false, seen: page.rows})) return {ok: false, reason: 'refused'};
    page = await settle(dialog => JSON.stringify(dialog.rows) !== before);
    if (!page) return {ok: false, reason: 'screen'};
  }
  const label = page.options[page.highlighted].label;
  if (steps !== undefined && !(label.endsWith('…') ? normal(expected ?? '').startsWith(label.slice(0, -1).trimEnd()) : label === normal(expected ?? ''))) return {ok: false, reason: 'screen'};
  return {ok: true, picker: true};
}

/** Open the recorded Claude 2.1.326 picker, optionally highlight a uniquely named earlier prompt, and leave every Enter and restore decision to the native card. */
export async function rewindClaude({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Dependencies<'claude_open' | 'claude_back'>, steps?: number, expected?: string): Promise<Rewound> {
  const screen = async () => readClaudeRewind(await read());
  const first = await screen();
  if (first.kind !== 'idle') return {ok: false, reason: first.kind === 'draft' ? 'draft' : 'busy'};
  if (!await answer({kind: 'rewind', key: 'claude_open', seen: first.rows})) return {ok: false, reason: 'refused'};
  // Unlike Codex, the first Esc draws no hint; only a still-identical, empty box admits the second.
  await pause(100);
  let page = await screen();
  if (page.kind === 'idle' && JSON.stringify(page.rows) === JSON.stringify(first.rows)) {
    if (!await answer({kind: 'rewind', key: 'claude_open', seen: page.rows})) return {ok: false, reason: 'refused'};
    for (let attempt = 0; attempt < 60; attempt++) {page = await screen(); if (page.kind === 'list') break; await pause(150);}
  }
  if (page.kind !== 'list') return {ok: false, reason: 'screen'};
  if (steps === undefined) return {ok: true, picker: true};
  const start = page.dialog.highlighted, target = start - steps - 1, options = page.dialog.options;
  // A clipped, repeated or different prompt cannot be proved from the visible list. Do not guess its location or move the highlight.
  if (steps < 0 || target < 0 || options[start]?.label !== '(current)' || !expected || normal(options[target]?.label ?? '') !== normal(expected)
      || options.filter(option => normal(option.label) === normal(expected)).length !== 1) return {ok: false, reason: 'screen'};
  for (let index = start - 1; index >= target; index--) {
    const before: LiftedDialog = page.dialog;
    if (!await answer({kind: 'rewind', key: 'claude_back', seen: before.rows})) return {ok: false, reason: 'refused'};
    for (let attempt = 0; attempt < 60; attempt++) {
      page = await screen();
      if (page.kind === 'list' && page.dialog.signature === before.signature && page.dialog.highlighted === index) break;
      await pause(150);
    }
    if (page.kind !== 'list' || page.dialog.signature !== before.signature || page.dialog.highlighted !== index) return {ok: false, reason: 'screen'};
  }
  return {ok: true, picker: true};
}

/** Gemini CLI 0.72.0: `/rewind`, submitted from the idle, empty box, opens the list of prompts (`src/test/agentDialogs/gemini-0.72.0-rewind*.txt`). Esc Esc opens it too, but only
 * within 500 ms, which a slow link cannot promise. The Enter is a key of its own: Gemini reads a CR that arrives with the text as a new line. */
type GeminiRewind = {kind: 'idle' | 'command'; rows: readonly string[]} | {kind: 'list'; dialog: LiftedDialog} | {kind: 'draft' | 'other'};
export function readGeminiRewind(screen: readonly string[]): GeminiRewind {
  const lift = liftGeminiDialog(screen);
  if (lift.kind === 'dialog' && lift.dialog.title === 'Rewind') return {kind: 'list', dialog: lift.dialog};
  const lines = screen.map(line => line.trimEnd());
  const bottom = lastWhere(lines, line => /^▀{20,}$/.test(line));
  const top = lastWhere(lines, (line, index) => index < bottom && /^▄{20,}$/.test(line));
  // The spinner of a running turn sits a few rows above the box.
  if (lift.kind !== 'none' || top < 0 || lines.slice(Math.max(top - 6, 0), top).some(line => /\(esc to cancel, /.test(line))) return {kind: 'other'};
  const rows = lines.slice(top, lastWhere(lines, line => !!line.trim()) + 1);
  // The command list sits between the box and its footer, so the box reader does not read this screen.
  if (bottom === top + 2 && /^ [>*] \/rewind$/.test(lines[top + 1]) && /^ rewind +Jump back/.test(lines[bottom + 1] ?? '')) return {kind: 'command', rows};
  const box = readInputBox('Gemini CLI', lines).box;
  return box.kind === 'empty' ? {kind: 'idle', rows} : {kind: box.kind === 'text' ? 'draft' : 'other'};
}

/** Open Gemini's list and, when `expected` names one visible prompt, highlight it. No Enter is pressed on the list: the prompt and what to restore are chosen on the native card. */
export async function rewindGemini({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Readonly<{
  read: Dependencies['read']; answer: (answer: Extract<DialogAnswer, {kind: 'insert' | 'pick'}>) => Promise<boolean>; pause?: Dependencies['pause'];
}>, expected?: string): Promise<Rewound> {
  const screen = async () => readGeminiRewind(await read());
  const settle = async (test: (screen: GeminiRewind) => boolean) => {for (let attempt = 0; attempt < 60; attempt++) {const now = await screen(); if (test(now)) return now; await pause(150);} return undefined;};
  const first = await screen();
  if (first.kind !== 'idle') return {ok: false, reason: first.kind === 'draft' ? 'draft' : 'busy'};
  if (!await answer({kind: 'insert', text: '/rewind'})) return {ok: false, reason: 'refused'};
  const typed = await settle(now => now.kind === 'command');
  if (typed?.kind !== 'command') return {ok: false, reason: 'screen'};
  if (!await answer({kind: 'pick', rows: 0, enter: true, seen: typed.rows})) return {ok: false, reason: 'refused'};
  const page = await settle(now => now.kind === 'list');
  if (page?.kind !== 'list') return {ok: false, reason: 'screen'};
  if (expected === undefined) return {ok: true, picker: true};
  return highlightPrompt(page.dialog, label => normal(label) === normal(expected), answer,
    async test => {const now = await settle(now => now.kind === 'list' && test(now.dialog)); return now?.kind === 'list' ? now.dialog : undefined;});
}

/** Moves the highlight of an open list to the one visible prompt that `matches`, without choosing it. */
async function highlightPrompt({options, highlighted, signature, rows}: LiftedDialog, matches: (label: string) => boolean,
  answer: (answer: Extract<DialogAnswer, {kind: 'pick'}>) => Promise<boolean>, settle: (test: (dialog: LiftedDialog) => boolean) => Promise<LiftedDialog | undefined>): Promise<Rewound> {
  const found = options.flatMap((option, index) => matches(option.label) ? [index] : []);
  // A repeated or scrolled-out prompt cannot be proved from the list: leave the highlight where it is.
  if (found.length !== 1) return {ok: false, reason: 'screen'};
  const [target] = found;
  if (target === highlighted) return {ok: true, picker: true};
  if (!await answer({kind: 'pick', rows: target - highlighted, enter: false, seen: rows})) return {ok: false, reason: 'refused'};
  return await settle(dialog => dialog.signature === signature && dialog.highlighted === target) ? {ok: true, picker: true} : {ok: false, reason: 'screen'};
}

/** Whether a list row, which may be cut with `…` or `...`, shows `prompt`. */
const shows = (label: string, prompt: string) => {
  const row = normal(label), text = normal(prompt), cut = /(?:…|\.\.\.)$/.exec(row);
  return !!text && (row === text || !!cut && text.startsWith(row.slice(0, -cut[0].length).trimEnd()));
};

/** Grok Build 1.0.116: `/rewind`, sent from the idle, empty box, opens the list of turns (`src/test/agentDialogs/grok-1.0.116-rewind*`). Text and Enter go as one input, so the command never
 * rests in the box, where the draft mirror would take it. The list is left to the native card: with `expected` the one row that shows it is highlighted, and nothing is chosen. */
export async function rewindGrok({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Readonly<{
  read: () => Promise<Readonly<{rows: readonly string[]; lift: Lift}>>; answer: (answer: DialogAnswer) => Promise<boolean>; pause?: (milliseconds: number) => Promise<void>;
}>, expected?: string): Promise<Rewound> {
  const first = await read();
  // Under the box: a running turn offers Ctrl+C, and a focused scrollback, which would take the typed keys, offers Space.
  const footer = first.rows.slice(lastWhere(first.rows, row => /^ {2}╰─/.test(row)) + 1);
  if (first.lift.kind !== 'none' || footer.some(row => /Ctrl\+c:cancel|Space:prompt/.test(row))) return {ok: false, reason: 'busy'};
  const box = readInputBox('Grok Build', first.rows).box;
  if (box.kind !== 'empty') return {ok: false, reason: box.kind === 'text' ? 'draft' : 'busy'};
  if (!await answer({kind: 'send', text: '/rewind'})) return {ok: false, reason: 'refused'};
  const settle = async (test: (dialog: LiftedDialog) => boolean) => {
    for (let attempt = 0; attempt < 60; attempt++) {const {lift} = await read(); if (lift.kind === 'dialog' && lift.dialog.title === 'Rewind to which turn?' && test(lift.dialog)) return lift.dialog; await pause(150);}
    return undefined;
  };
  const page = await settle(() => true);
  if (!page) return {ok: false, reason: 'screen'};
  return expected === undefined ? {ok: true, picker: true} : highlightPrompt(page, label => shows(label, expected), answer, settle);
}

/** OpenCode's `/timeline` (2.6.7) lists the prompts newest first; Enter on one opens Message Actions. Its Revert undoes the conversation and restores the files with no further
 * question, so the plan stops there and leaves that choice to the card. `expected` is the prompt `steps` rows down. */
export async function rewindOpenCode({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Readonly<{
  read: () => Promise<Readonly<{rows: readonly string[]; lift: Lift}>>; answer: (answer: DialogAnswer) => Promise<boolean>; pause?: (milliseconds: number) => Promise<void>;
}>, steps?: number, expected?: string): Promise<Rewound> {
  const settle = async (title: string, moved?: LiftedDialog) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const {lift} = await read();
      if (lift.kind === 'dialog' && lift.dialog.title === title && (!moved || JSON.stringify(lift.dialog.rows) !== JSON.stringify(moved.rows))) return lift.dialog;
      await pause(150);
    }
    return undefined;
  };
  const first = await read();
  if (first.lift.kind !== 'none') return {ok: false, reason: 'busy'};
  const box = readInputBox('OpenCode', first.rows).box;
  if (box.kind !== 'empty') return {ok: false, reason: box.kind === 'text' ? 'draft' : 'busy'};
  if (!await answer({kind: 'send', text: '/timeline'})) return {ok: false, reason: 'refused'};
  let page = await settle('Timeline');
  if (!page) return {ok: false, reason: 'screen'};
  if (steps === undefined) return {ok: true, picker: true};
  for (let step = 0; step < steps; step++) {
    if (!await answer({kind: 'pick', rows: 1, enter: false, seen: page.rows})) return {ok: false, reason: 'refused'};
    page = await settle('Timeline', page);
    if (!page) return {ok: false, reason: 'screen'};
  }
  // A long prompt is cut with `…` in the list.
  if (!shows(page.options[page.highlighted].label, expected ?? '')) return {ok: false, reason: 'screen'};
  if (!await answer({kind: 'pick', rows: 0, enter: true, seen: page.rows})) return {ok: false, reason: 'refused'};
  return await settle('Message Actions') ? {ok: true, picker: true} : {ok: false, reason: 'screen'};
}
