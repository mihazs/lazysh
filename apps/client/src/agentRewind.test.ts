// @vitest-environment jsdom
import {describe, expect, it} from 'vitest';
import {liftGrokDialog} from './agentDialogLiftGrok';
import {liftOpenCodeDialog} from './agentDialogLiftOpenCode';
import {dismissRewind, readClaudeRewind, readRewind, readGeminiRewind, rewindClaude, rewindCodex, rewindGemini, rewindGrok, rewindKimi, rewindOpenCode, stepsBack} from './agentRewind';
import {readInputBox} from './agentInputLift';
import {screenOf, styledScreen} from './test/openCodeScreens';
import {liftKimiDialog} from './agentDialogLiftKimi';
import {dialogScreen, runsOn} from './test/agentDialogScreens';

const idle = dialogScreen('codex-input-empty'), hint = dialogScreen('codex-0.174.0-rewind-hint'), transcript = dialogScreen('codex-0.174.0-rewind-transcript'), reverted = dialogScreen('codex-0.174.0-rewind-reverted');
const prompts = ['alpha', 'bravo', 'charlie'];

describe('readRewind on Codex 0.174.0 screens', () => {
  it('reads the idle input box, with or without the hint that a second Esc opens the transcript', () => {
    expect(readRewind(idle)).toMatchObject({kind: 'idle', empty: true, hint: false});
    const found = readRewind(hint);
    expect(found).toMatchObject({kind: 'idle', empty: true, hint: true});
    expect(found.kind === 'idle' && found.rows.at(-1)).toBe('  esc again to edit previous message');
  });
  it('does not take a box with a draft, a running turn or a dialog for the idle screen it may press Esc at', () => {
    expect(readRewind(dialogScreen('codex-input-typed'))).toMatchObject({kind: 'idle', empty: false});
    const working = hint.map(row => row.startsWith('────') && hint.indexOf(row) === hint.findIndex(line => line.startsWith('────')) ? `• Working (3s • esc to interrupt)\n${row}` : row).join('\n').split('\n');
    expect(readRewind(working)).toEqual({kind: 'other'});
    expect(readRewind(dialogScreen('codex-model'))).toEqual({kind: 'other'});
    expect(readRewind(dialogScreen('codex-approval'))).toEqual({kind: 'other'});
    expect(readRewind([])).toEqual({kind: 'other'});
  });
  it('reads the transcript by its footer, as a block of rows that ends on it and starts on text', () => {
    const found = readRewind(transcript);
    expect(found.kind).toBe('transcript');
    const rows = found.kind === 'transcript' ? found.rows : [];
    expect(rows.at(-1)).toMatch(/^Browsing transcript · .*↵ rewind/);
    expect(rows[0].trim()).not.toBe('');
    expect(rows.length).toBeLessThanOrEqual(8);
  });
  it('reads a short transcript, whose footer is far from the text above it, as one block that the screen shows once', () => {
    const screen = dialogScreen('codex-0.174.0-rewind-transcript-short'), found = readRewind(screen);
    expect(found.kind).toBe('transcript');
    const rows = found.kind === 'transcript' ? found.rows : [];
    expect(rows[0].trim()).not.toBe('');
    expect(rows.filter(row => row.trim()).length).toBeGreaterThanOrEqual(3);
    expect(rows.at(-1)).toMatch(/^Browsing transcript/);
    expect(runsOn(screen, rows)).toBe(1);
  });
  it('reads the prompt Codex put back in the box once the conversation reverted', () => {
    expect(readRewind(reverted)).toMatchObject({kind: 'idle', empty: false, hint: false});
  });
  it('counts the steps back from the last prompt', () => {
    expect([0, 1, 2].map(index => stepsBack(prompts, index))).toEqual([2, 1, 0]);
    expect([-1, 3].map(index => stepsBack(prompts, index))).toEqual([-1, -1]);
  });
});

/** Codex as the recordings show it: Esc on the idle box shows the hint, Esc again the transcript with the last prompt selected, Left moves one prompt back, Enter reverts and puts that prompt in the box. */
function fakeCodex(options: {draft?: boolean; lag?: boolean; unreadable?: boolean} = {}) {
  let screen: 'idle' | 'hint' | 'transcript' | 'reverted' = 'idle', selected = prompts.length - 1, lag = 0;
  const pressed: string[] = [], seen: (readonly string[])[] = [];
  // The hint takes two reads to show after the first Esc when `lag`.
  const rows = () => screen === 'idle' || (screen === 'hint' && options.lag && lag++ < 2) ? options.draft ? dialogScreen('codex-input-typed') : idle : screen === 'hint' ? hint : screen === 'transcript' ? transcript
    : options.unreadable ? idle.map(row => row.replace(/^› .*/, '› [Pasted text #1 +20 lines]')) : reverted.map(row => row.replace('alpha', prompts[selected]));
  return {pressed, seen, read: async () => rows(), pause: async () => undefined,
    answer: async ({key, seen: block}: {key: 'open' | 'back' | 'confirm' | 'cancel'; seen: readonly string[]}) => {
      // The host presses a key only for the rows the pane shows now.
      if (!rows().some((_, start) => block.every((row, offset) => rows()[start + offset]?.trimEnd() === row.trimEnd()))) return false;
      pressed.push(key); seen.push(block);
      if (key === 'open') screen = screen === 'idle' ? 'hint' : screen === 'hint' ? 'transcript' : screen;
      else if (key === 'back') selected = Math.max(0, selected - 1);
      else screen = 'reverted';
      return true;
    }};
}

describe('rewindCodex', () => {
  it('presses Esc twice, Left once per step back and Enter, and returns the prompt that came back', async () => {
    const codex = fakeCodex();
    const result = await rewindCodex(codex, 2, 'Reply with only the word alpha');
    expect(codex.pressed).toEqual(['open', 'open', 'back', 'back', 'confirm']);
    expect(result).toEqual({ok: true, text: 'Reply with only the word alpha', same: true});
  });
  it('names the exact chosen prompt on the guarded confirmation before Enter',async()=>{
    const codex=fakeCodex(),inputs:unknown[]=[];
    await rewindCodex({...codex,answer:async input=>{inputs.push(input);return codex.answer(input);}},1,'Reply with only the word bravo');
    expect(inputs.at(-1)).toMatchObject({kind:'rewind',key:'confirm',expected:'Reply with only the word bravo'});
  });
  it.each(['one\ntwo','x'.repeat(4097),'é'.repeat(2049),'a\u0007b'])('leaves an unprovable selected body to host refusal, not a guessed text proof',async expected=>{
    const codex=fakeCodex();
    const result=await rewindCodex({...codex,answer:async input=>{
      if(input.key==='confirm'){expect(input.expected).toBeUndefined();return false;}
      return codex.answer(input);
    }},1,expected);
    expect(result).toEqual({ok:false,reason:'refused'});
    expect(codex.pressed).toEqual(['open','open','back']);
  });
  it('presses no Left for the last prompt', async () => {
    const codex = fakeCodex();
    await rewindCodex(codex, 0, 'Reply with only the word charlie');
    expect(codex.pressed).toEqual(['open', 'open', 'confirm']);
  });
  it('names every key with the rows of the screen it was read from', async () => {
    const codex = fakeCodex();
    await rewindCodex(codex, 1);
    expect(codex.seen.map(rows => rows.at(-1)?.trim())).toEqual([
      '? for shortcuts', 'esc again to edit previous message', expect.stringMatching(/^Browsing transcript/), expect.stringMatching(/^Browsing transcript/)]);
  });
  it('leaves the transcript open for the person to choose when no step is asked', async () => {
    const codex = fakeCodex();
    expect(await rewindCodex(codex)).toEqual({ok: true});
    expect(codex.pressed).toEqual(['open', 'open']);
  });
  it('says when another prompt than the chosen one came back', async () => {
    expect(await rewindCodex(fakeCodex(), 1, 'something else')).toMatchObject({ok: true, same: false});
  });
  it('waits for the hint before the second Esc', async () => {
    const codex = fakeCodex({lag: true});
    expect(await rewindCodex(codex, 0)).toMatchObject({ok: true});
    expect(codex.pressed).toEqual(['open', 'open', 'confirm']);
  });
  it('presses nothing over a draft in the agent input box', async () => {
    const codex = fakeCodex({draft: true});
    expect(await rewindCodex(codex, 1)).toEqual({ok: false, reason: 'draft'});
    expect(codex.pressed).toEqual([]);
  });
  it('presses nothing when the screen is not the idle input box', async () => {
    const codex = {...fakeCodex(), read: async () => dialogScreen('codex-model')};
    expect(await rewindCodex(codex, 1)).toEqual({ok: false, reason: 'busy'});
    expect(codex.pressed).toEqual([]);
  });
  it('stops without a key when the host refuses one because the pane changed', async () => {
    const codex = fakeCodex();
    expect(await rewindCodex({...codex, answer: async () => false}, 1)).toEqual({ok: false, reason: 'refused'});
  });
  it('stops after one Esc when the hint never shows', async () => {
    const codex = {...fakeCodex(), read: async () => idle};
    expect(await rewindCodex(codex, 1)).toEqual({ok: false, reason: 'screen'});
    expect(codex.pressed).toEqual(['open']);
  });
  it('reports a prompt it cannot read instead of guessing it', async () => {
    expect(await rewindCodex(fakeCodex({unreadable: true}), 0)).toEqual({ok: false, reason: 'unread'});
  });
});

describe('dismissRewind',()=>{
  it('dismisses only the recorded current transcript once, then proves the native editor is back',async()=>{
    let rows=transcript;const pressed:unknown[]=[];
    const result=await dismissRewind({read:async()=>rows,answer:async input=>{pressed.push(input);rows=idle;return true;},pause:async()=>undefined},true);
    expect(result).toEqual({ok:true});
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toMatchObject({kind:'rewind',key:'cancel',seen:expect.arrayContaining([expect.stringContaining('esc back')])});
  });
  it.each([['already idle',idle,true,true],['ordinary input hint',hint,true,true],['unknown screen',dialogScreen('codex-model'),true,false],['unsupported backend',transcript,false,false],['missing escape footer',transcript.map(row=>row.replace(' · esc back','')),true,false]] as const)('never guesses an Escape for %s',async(_,rows,allowed,ok)=>{
    const codex=fakeCodex();
    expect((await dismissRewind({...codex,read:async()=>rows},allowed)).ok).toBe(ok);
    expect(codex.pressed).toEqual([]);
  });
  it('does not retry a refused or lost dismissal and does not claim closure without positive idle readback',async()=>{
    for(const accepted of [false,true]){
      const pressed:string[]=[];
      const result=await dismissRewind({read:async()=>transcript,answer:async input=>{pressed.push(input.key);return accepted;},pause:async()=>undefined},true);
      expect(result.ok).toBe(false);expect(pressed).toEqual(['cancel']);
    }
  });
});

const claudeIdle = dialogScreen('claude-input-empty'), claudeList = dialogScreen('claude-2.1.326-rewind-narrow');
const earlier = ['first owned marker', 'second owned marker', '(current)'];
/** Moves only the selection mark on the recorded list, as the real Up readbacks did. */
const selectedClaude = (selected: number) => claudeList.map(row => {
  const index = earlier.indexOf(row.replace('❯', '').trim());
  return index < 0 ? row : `   ${index === selected ? '❯' : ' '} ${earlier[index]}`;
});
function fakeClaude(options: {changed?: boolean; draft?: boolean; repeated?: boolean; stale?: boolean} = {}) {
  let opens = 0, selected = 2;
  const keys: string[] = [];
  const rows = () => opens === 1 && options.changed ? dialogScreen('rewind-confirm') : opens >= 2
    ? options.stale && selected < 2 ? dialogScreen('rewind-confirm') : selectedClaude(selected).map(row=>options.repeated ? row.replace(earlier[1], earlier[0]) : row)
    : options.draft ? dialogScreen('claude-input-typed') : claudeIdle;
  return {keys, read: async () => rows(), pause: async () => undefined,
    answer: async ({key, seen}: {key: 'claude_open' | 'claude_back'; seen: readonly string[]}) => {
      if (runsOn(rows(), seen) !== 1) return false;
      keys.push(key); if (key === 'claude_open') opens++; else selected--;
      return true;
    }};
}

describe('rewindClaude on real Claude Code 2.1.326 picker rows', () => {
  it('reads the empty idle box and list, but never the separate restore confirmation', () => {
    expect(readClaudeRewind(claudeIdle).kind).toBe('idle');
    const found = readClaudeRewind(claudeList);
    expect(found).toMatchObject({kind:'list',dialog:{highlighted:2,options:[{label:earlier[0]},{label:earlier[1]},{label:earlier[2]}]}});
    expect(readClaudeRewind(dialogScreen('rewind-confirm')).kind).not.toBe('list');
  });
  it('reads the 2.1.354 picker under its lower-case footer, wide and narrow',()=>{
    for(const name of ['picker','narrow-picker'])
      expect(readClaudeRewind(dialogScreen('claude-2.1.354-rewind-restore-'+name)),name).toMatchObject({kind:'list',dialog:{highlighted:1,options:[{label:'first owned marker'},{label:'owned write marker'},{label:'(current)'}]}});
  });
  it('opens without a visible first-Esc hint, then highlights the exact earlier prompt without any Enter', async () => {
    const claude = fakeClaude();
    expect(await rewindClaude(claude, 1, earlier[0])).toEqual({ok:true, picker:true});
    expect(claude.keys).toEqual(['claude_open','claude_open','claude_back','claude_back']);
  });
  it('opens the picker without moving when the menu is used', async () => {
    const claude = fakeClaude();
    expect(await rewindClaude(claude)).toEqual({ok:true, picker:true});
    expect(claude.keys).toEqual(['claude_open','claude_open']);
  });
  it.each([{changed:true},{draft:true},{repeated:true},{stale:true}])('refuses an unproved choice or changed screen: %j', async options => {
    const claude = fakeClaude(options);
    expect((await rewindClaude(claude, 1, earlier[0])).ok).toBe(false);
    expect(claude.keys).toEqual(options.draft?[]:options.changed?['claude_open']:options.stale?['claude_open','claude_open','claude_back']:['claude_open','claude_open']);
  });
});

describe('Gemini CLI 0.72.0 rewind', () => {
  const empty = dialogScreen('gemini-0.72.0-input-placeholder'), command = dialogScreen('gemini-0.72.0-rewind-command'), list = dialogScreen('gemini-0.72.0-rewind');
  it('reads the idle box, also in a phone-wide pane, the typed command and the list', () => {
    expect(readGeminiRewind(empty).kind).toBe('idle');
    expect(readGeminiRewind(dialogScreen('gemini-0.72.0-input-phone')).kind).toBe('idle');
    expect(readInputBox('Gemini CLI', dialogScreen('gemini-0.72.0-input-phone')).box).toEqual({kind: 'empty'});
    expect(readGeminiRewind(command).kind).toBe('command');
    expect(readGeminiRewind(list).kind).toBe('list');
  });
  it('takes no other screen for one it may act on', () => {
    expect(readGeminiRewind(dialogScreen('gemini-0.72.0-input-working'))).toEqual({kind: 'other'});
    expect(readGeminiRewind(dialogScreen('gemini-0.72.0-input-typed'))).toEqual({kind: 'draft'});
    expect(readGeminiRewind(dialogScreen('gemini-0.72.0-input-slash'))).toEqual({kind: 'other'});
    expect(readGeminiRewind(dialogScreen('gemini-0.72.0-rewind-confirm'))).toEqual({kind: 'other'});
    expect(readGeminiRewind([])).toEqual({kind: 'other'});
  });
  /** Gemini as recorded: pasted `/rewind` shows the command list, Enter the prompt list, the arrows move its highlight. */
  const fakeGemini = (start = empty, ignoreEnter = false) => {
    let screen = start;
    const sent: unknown[] = [];
    const move = (by: number) => {
      const marked = screen.findIndex(row => row.includes('● ')), prompts = screen.flatMap((row, index) => /^│ (● |  )\S/.test(row) && /changed|Cancel rewind/.test(screen[index + 1] ?? '') ? [index] : []);
      const next = prompts[prompts.indexOf(marked) + by];
      screen = screen.map((row, index) => index === marked ? row.replace('● ', '  ') : index === next ? row.replace('│   ', '│ ● ') : row);
    };
    return {sent, read: async () => screen, pause: async () => undefined, answer: async (input: {kind: 'insert'; text: string} | {kind: 'pick'; rows: number; enter: boolean; seen: readonly string[]}) => {
      sent.push(input.kind === 'insert' ? input.text : [input.rows, input.enter]);
      if (input.kind === 'insert') screen = command;
      else if (input.enter) {if (!ignoreEnter) screen = list;}
      else move(input.rows);
      return true;
    }};
  };
  it('types /rewind, presses Enter as a key of its own and leaves the list to the user', async () => {
    const gemini = fakeGemini();
    expect(await rewindGemini(gemini)).toEqual({ok: true, picker: true});
    expect(gemini.sent).toEqual(['/rewind', [0, true]]);
  });
  it('highlights the chosen prompt without selecting it', async () => {
    const gemini = fakeGemini();
    expect(await rewindGemini(gemini, 'say hello')).toEqual({ok: true, picker: true});
    expect(gemini.sent).toEqual(['/rewind', [0, true], [-1, false]]);
  });
  it('moves nothing for a prompt the list does not show', async () => {
    const gemini = fakeGemini();
    expect(await rewindGemini(gemini, 'not there')).toEqual({ok: false, reason: 'screen'});
    expect(gemini.sent).toEqual(['/rewind', [0, true]]);
  });
  it.each([['input-typed', 'draft'], ['input-working', 'busy'], ['rewind-confirm', 'busy']] as const)('presses nothing on the %s screen', async (name, reason) => {
    const gemini = fakeGemini(dialogScreen(`gemini-0.72.0-${name}`));
    expect(await rewindGemini(gemini)).toEqual({ok: false, reason});
    expect(gemini.sent).toEqual([]);
  });
  it('stops when the list does not open', async () => {
    expect(await rewindGemini(fakeGemini(empty, true))).toEqual({ok: false, reason: 'screen'});
  });
});

describe('rewindOpenCode on screens recorded from OpenCode 2.6.7', () => {
  const screen = async (name: string) => {const {rows, styled} = screenOf(await styledScreen(`opencode-2.6.7-${name}.ansi`)); return {rows, lift: liftOpenCodeDialog(rows, styled)};};
  const idle = () => {const rows = dialogScreen('opencode-2.6.7-rewound').map(row => row.replace('please change the file', '')); return {rows, lift: liftOpenCodeDialog(rows)};};
  /** A stand-in TUI: each key the plan sends shows the next recorded screen. */
  const run = async (screens: Awaited<ReturnType<typeof screen>>[], steps?: number, expected?: string) => {
    const keys: string[] = [];
    let at = 0;
    const result = await rewindOpenCode({read: async () => screens[at], pause: async () => {}, answer: async key => {
      keys.push(key.kind === 'send' ? key.text : key.kind === 'pick' ? key.enter ? 'Enter' : 'Down' : key.kind);
      at++;
      return true;
    }}, steps, expected);
    return {result, keys};
  };

  it('opens /timeline from the options and leaves the list to the person', async () => {
    expect(await run([idle(), await screen('timeline')])).toEqual({result: {ok: true, picker: true}, keys: ['/timeline']});
  });

  it('highlights the chosen prompt, opens its Message Actions and presses nothing on Revert', async () => {
    const screens = [idle(), await screen('timeline'), await screen('timeline-down'), await screen('message-actions')];
    expect(await run(screens, 1, 'please change the file')).toEqual({result: {ok: true, picker: true}, keys: ['/timeline', 'Down', 'Enter']});
  });

  it('presses no Enter when the highlighted row is another prompt', async () => {
    const screens = [idle(), await screen('timeline'), await screen('timeline-down')];
    expect(await run(screens, 1, 'first prompt alpha')).toEqual({result: {ok: false, reason: 'screen'}, keys: ['/timeline', 'Down']});
  });

  it('presses nothing while the input box holds text or a modal is open', async () => {
    const rows = dialogScreen('opencode-2.6.7-rewound');
    expect(readInputBox('OpenCode', rows).box).toEqual({kind: 'text', text: 'please change the file'});
    expect(await run([{rows, lift: liftOpenCodeDialog(rows)}])).toEqual({result: {ok: false, reason: 'draft'}, keys: []});
    expect(await run([await screen('timeline')])).toEqual({result: {ok: false, reason: 'busy'}, keys: []});
  });
});

describe('rewindGrok on screens recorded from Grok Build 1.0.116', () => {
  const styled = async (name: string) => {const {rows, styled} = screenOf(await styledScreen(`grok-1.0.116-rewind${name}.ansi`, 120)); return {rows, lift: liftGrokDialog(rows, styled)};};
  const plain = (name: string) => {const rows = dialogScreen(`grok-1.0.116-input-${name}`); return {rows, lift: liftGrokDialog(rows)};};
  /** `/rewind` opens the recorded list, its highlight on the newest turn; arrows show the recording with it one turn down. */
  const run = async (expected?: string, first?: {rows: string[]; lift: ReturnType<typeof liftGrokDialog>}) => {
    const idle = first ?? await styled('-idle'), list = await styled(''), moved = await styled('-moved'), keys: string[] = [];
    let now = idle;
    const result = await rewindGrok({read: async () => now, pause: async () => {}, answer: async key => {
      if (key.kind === 'send') {keys.push(key.text); now = list;}
      else if (key.kind === 'pick') {keys.push(`${key.rows}${key.enter ? ' Enter' : ''}`); now = moved;}
      return true;
    }}, expected);
    return {result, keys};
  };
  it('opens the list with one command and presses nothing on it', async () => {
    expect(await run()).toEqual({result: {ok: true, picker: true}, keys: ['/rewind']});
  });
  it('highlights the chosen turn without choosing it, also a row the list cuts short', async () => {
    expect(await run('turn number 16 of the long list')).toEqual({result: {ok: true, picker: true}, keys: ['/rewind', '1']});
    expect(await run('a very long prompt that will certainly not fit in a narrow pane because it keeps going on and on')).toEqual({result: {ok: true, picker: true}, keys: ['/rewind']});
  });
  it('leaves the highlight alone for a turn the list does not show', async () => {
    expect(await run('turn number 1 of the long list')).toEqual({result: {ok: false, reason: 'screen'}, keys: ['/rewind']});
  });
  it.each([['typed', 'draft'], ['busy', 'busy'], ['unfocused-text', 'busy'], ['settings', 'busy']])('sends nothing over the %s input screen', async (name, reason) => {
    expect(await run(undefined, plain(name))).toEqual({result: {ok: false, reason}, keys: []});
  });
});

describe('rewindKimi on recorded Kimi Code 2.6.3 screens', () => {
  const idle = dialogScreen('kimi-code-2.6.3-idle'), newest = dialogScreen('kimi-code-2.6.3-undo-newest');
  // The box after Enter, and the list after one Up, as recorded on the same release.
  const restored = idle.map(row => row.replace(/│ > {14}/, '│ > list the files'));
  const up = newest.map(row => row.replace('❯ sixth', '  sixth').replace('     fifth', '   ❯ fifth'));
  const narrowOldest = dialogScreen('kimi-code-2.6.3-undo-narrow-oldest');
  const run = async (screens: (readonly string[])[], steps?: number, expected?: string) => {
    let at = 0;
    const keys: string[] = [];
    const result = await rewindKimi({read: async () => screens[Math.min(at, screens.length - 1)], pause: async () => {},
      answer: async answer => {keys.push(answer.kind === 'rewind' ? answer.key : answer.kind === 'pick' ? `pick ${answer.rows} ${answer.enter}` : answer.kind); at++; return true;}}, steps, expected);
    return {result, keys};
  };

  it('types /undo into the empty box and leaves the picker to the card', async () => {
    expect(await run([idle, newest])).toEqual({result: {ok: true, picker: true}, keys: ['kimi_open']});
  });
  it('highlights the chosen earlier prompt without ever pressing Enter', async () => {
    expect(await run([idle, newest, up], 1, 'fifth')).toEqual({result: {ok: true, picker: true}, keys: ['kimi_open', 'pick -1 false']});
    expect(await run([idle, newest, up], 1, 'sixth')).toMatchObject({result: {ok: false, reason: 'screen'}});
  });
  it('proves a prompt the list cuts off by what is left of it', async () => {
    const cut = narrowOldest.map(row => row.replace('❯ list the files', '  list the files').replace('     rename', '   ❯ rename'));
    expect((await run([idle, cut], 0, 'rename the config loader to settings loader and update every import that names it')).result.ok).toBe(true);
  });
  it('presses nothing with a draft in the box or no box at all', async () => {
    expect(await run([restored])).toEqual({result: {ok: false, reason: 'draft'}, keys: []});
    expect(await run([newest])).toEqual({result: {ok: false, reason: 'busy'}, keys: []});
  });
  it('reads no picker left behind in the scrollback', () => {
    expect(liftKimiDialog([...newest, ...idle.slice(-6)]).kind).toBe('none');
    expect(liftKimiDialog(newest)).toMatchObject({kind: 'dialog', dialog: {title: 'Select messages to undo', highlighted: 4}});
  });
});
