import {corpus} from './test/agentDialogFixtures';
import {describe, expect, it} from 'vitest';
import {codexPromptLengthRefusal,emptyAgentPromptSeen,liftInputBox,readClaudeModeRow,readGeminiFooterModel,readInputBox,rejectedCodexInput} from './agentInputLift';
import {dialogScreen,fakeTerminal,onTmux} from './test/agentDialogScreens';

/** Screens captured from Claude Code 2.1.326, Codex 0.174.0 and OpenCode 2.3.2 in a real 100-column tmux pane (`-s`: a session, `-h`: the start screen). */
const claude = (name: string) => liftInputBox('Claude Code', dialogScreen(name));
const codex = (name: string) => liftInputBox('Codex', dialogScreen(name));
const opencode = (name: string) => liftInputBox('OpenCode', dialogScreen(`opencode-input-${name}`));
const wrapped = 'and now a much longer line of typed text that will certainly wrap around the pane width of one hundred columns wide okay';

describe('liftInputBox on recorded screens', () => {
  it('reads the text typed in the Claude Code and Codex boxes', () => {
    expect(claude('claude-input-typed')).toEqual({kind: 'text', text: 'hello wor'});
    expect(codex('codex-input-typed')).toEqual({kind: 'text', text: 'hello wor'});
  });
  it('reads a Codex row that would have filled its last column as wrapped, not as a new line (0.180.0)',()=>{
    const rule='─'.repeat(100),first='a'.repeat(93),rows=(next:string)=>[rule,`› ${first}`,`  ${next}`,rule,'  gpt-6.2 default · /owned'];
    // 95 columns, a space and a four-letter word make exactly 100: Codex 0.180.0 wraps there.
    expect(liftInputBox('Codex',rows('bbbb'))).toEqual({kind:'text',text:`${first} bbbb`});
    expect(liftInputBox('Codex',rows('bbb'))).toEqual({kind:'text',text:`${first}\nbbb`});
  });
  it.each(['codex-0.174.0-subagents-viewing','codex-0.180.0-subagents-viewing'])('never takes the box of a Codex sub-agent view for a draft of the conversation (%s)',name=>{
    const rows=dialogScreen(name);
    expect(readInputBox('Codex',rows)).toEqual({box:{kind:'unknown'},subagent:true});
    // Codex lets a sub-agent's box be typed into, and only its status row then says whose box it is.
    const typed=rows.map(row=>row.startsWith('› Viewing sub-agent')?'› hello child':row);
    expect(readInputBox('Codex',typed)).toEqual({box:{kind:'unknown'},subagent:true});
    expect(readInputBox('Codex',typed.map(row=>row.replace(/ · `\/root\/.*$/,'')))).toEqual({box:{kind:'text',text:'hello child'}});
  });
  it('does not treat Codex compressed paste content as a literal editable prompt',()=>{
    const rows=dialogScreen('codex-input-typed').map(row=>row.replace('hello wor','[Pasted Content 1106477 chars]'));
    expect(liftInputBox('Codex',rows)).toEqual({kind:'unknown'});
  });
  it('reports a current borderless Codex rejection and gives discard its exact live editor',()=>{
    const provided=1_100_000,limit=1_048_576;
    // Actual Codex 0.175.0 in a fresh managed Herdr pane; elide leading blank rows and right padding.
    const warning=`■ Message exceeds the maximum length of ${limit} characters (${provided} provided).`;
    const prompt=`› [Pasted Content ${provided} chars]`,footer='  gpt-5.4 default · ~/owned-length-case';
    const rows=['  >_ OpenAI Codex (v0.175.0)','     ~/owned-length-case','',warning,'','','',prompt,'',footer,''];
    const pane=fakeTerminal(rows);
    const read=()=>codexPromptLengthRefusal(pane.terminal,provided);
    expect(read()).toBe(limit);
    const screen={...pane.terminal,cursor:()=>({x:2,y:7}),size:()=>({columns:86,rows:40})};
    const discard=(overrides: Partial<typeof screen>={})=>rejectedCodexInput({...screen,...overrides},provided);
    expect(discard()).toEqual({seen:[...rows,...Array(40-rows.length).fill('')],provided,x:2,y:7,width:86});
    expect(discard({cursor:()=>({x:prompt.length,y:7})})).toMatchObject({x:prompt.length,y:7});
    expect(discard({cursor:()=>({x:2,y:3})})).toBeUndefined();
    expect(discard({cursor:()=>({x:1,y:7})})).toBeUndefined();
    expect(discard({cursor:()=>({x:prompt.length+1,y:7})})).toBeUndefined();
    expect(discard({size:()=>({columns:86,rows:39})})).toBeUndefined();
    expect(discard({viewport:()=>({top:0,length:40,rows:40,following:false})})).toBeUndefined();
    expect(discard({viewport:()=>({top:1,length:40,rows:40,following:true})})).toBeUndefined();
    for(const changed of [
      rows.map(row=>row===prompt?'› [Pasted Content 1099999 chars]':row),
      rows.map(row=>row===footer?'':row),
      rows.map(row=>row===warning?'■ (1100000 provided).':row),
      [...rows.slice(0,4), warning, ...rows.slice(5)],
      [...rows.slice(0,5),'• Subsequent activity',...rows.slice(6)],
    ]) {
      pane.set(changed);
      expect(read()).toBeUndefined();
      expect(discard()).toBeUndefined();
    }
    pane.set([...rows.slice(0,10),'  esc to interrupt']);
    expect(discard()).toBeUndefined();
    pane.set([...rows.slice(0,10),'  ← for agents · ? for shortcuts']);
    expect(discard()).toMatchObject({x:2,y:7});
    pane.set([...rows.slice(0,7),'› Ask Codex to do anything',...rows.slice(8)]);
    expect(discard()).toBeUndefined();
  });
  it('recognizes a real 73-column Codex refusal wrapped inside a word, without guessing at clipped rows',()=>{
    const first='■ Message exceeds the maximum length of 1048576 characters (1100000 provi', tail='ded).';
    const rule='─'.repeat(73), prompt='› [Pasted Content 1100000 chars]', footer='  gpt-5.4 default · ~/project';
    const rows=(warning:string[])=>[...warning,'',rule,prompt,rule,footer];
    const pane=fakeTerminal(rows([first,tail]));
    const read=()=>codexPromptLengthRefusal(pane.terminal,1_100_000);
    expect(read()).toBe(1_048_576);
    const ruledRows=rows([first.replace(' provi',''),'provided).']);
    const ruled={...fakeTerminal(ruledRows).terminal,viewport:()=>({top:0,length:7,rows:7,following:true}),size:()=>({columns:73,rows:7})};
    expect(rejectedCodexInput({...ruled,cursor:()=>({x:prompt.length,y:4})},1_100_000))
      .toEqual({seen:ruledRows,provided:1_100_000,x:prompt.length,y:4,width:73});
    expect(rejectedCodexInput({...ruled,cursor:()=>({x:prompt.length+1,y:4})},1_100_000)).toBeUndefined();
    pane.set(rows([first.slice(0,-1),'ided).']));
    expect(read()).toBeUndefined();
    pane.set(rows([first,'something else',tail]));
    expect(read()).toBeUndefined();
    pane.set(rows([first,tail,'',first,tail]));
    expect(read()).toBeUndefined();
    const seen=[first,tail,'',prompt,'',footer],borderless=fakeTerminal(seen);
    const screen={...borderless.terminal,viewport:()=>({top:0,length:6,rows:6,following:true}),size:()=>({columns:73,rows:6}),cursor:()=>({x:2,y:3})};
    expect(codexPromptLengthRefusal(screen,1_100_000)).toBe(1_048_576);
    expect(rejectedCodexInput(screen,1_100_000)).toEqual({seen,provided:1_100_000,x:2,y:3,width:73});
  });
  it('joins a row the box wrapped with one space, and keeps a typed new line', () => {
    expect(claude('claude-input-wrapped')).toEqual({kind: 'text', text: wrapped});
    expect(codex('codex-input-wrapped')).toEqual({kind: 'text', text: `hello wor ${wrapped}`});
    expect(claude('claude-input-lines')).toEqual({kind: 'text', text: 'line one\nline two'});
    expect(codex('codex-input-lines')).toEqual({kind: 'text', text: `hello wor ${wrapped}\nline two`});
  });
  it('reads the exact captured bounded-paste prose across Claude’s actual soft wrap margin',()=>{
    const wide=Array.from({length:60},(_,i)=>`Section ${i+1} contains synthetic reference ${(i+1)*37} and remains unsent.`).join(' ').slice(0,2000).trimEnd();
    expect(claude('claude-input-long-visible-140')).toEqual({kind:'text',text:wide});
    expect(claude('claude-input-long-ten-lines')).toEqual({kind:'text',text:Array.from({length:10},(_,index)=>`Line ${index+1}: this is the owned draft.`).join('\n')});
  });
  it('reads a box that shows the editor hint on its status row, and a recalled history entry', () => {
    expect(claude('claude-input-lines-editor-hint')).toEqual({kind: 'text', text: 'line one\nline two\nline threeor'});
    expect(claude('claude-input-history')).toEqual({kind: 'text', text: 'second old prompt that is long enough', history: true});
  });
  it('reads the caret from the terminal cursor, which Claude Code and Codex park on it (cursor cells measured with tmux)', () => {
    const at = (agent: string, name: string, x: number, y: number) => liftInputBox(agent, dialogScreen(name), {x, y});
    // `hello |wor`, then `line one` / `line t|wo` (and the same screen with the cursor moved to `line| three`), then a wrapped box with the caret at its start.
    expect(at('Claude Code', 'claude-caret-mid', 8, 5)).toEqual({kind: 'text', text: 'hello wor', caret: 6});
    expect(at('Claude Code', 'claude-caret-lines', 8, 5)).toEqual({kind: 'text', text: 'line one\nline two\nline three', caret: 15});
    expect(at('Claude Code', 'claude-caret-lines', 6, 6)).toEqual({kind: 'text', text: 'line one\nline two\nline three', caret: 22});
    expect(at('Codex', 'codex-caret-wrapped', 2, 5)).toEqual({kind: 'text', text: `hello wor and now a much longer line of typed text that will certainly wrap around the pane width of one hundred columns wide okay`, caret: 0});
  });
  it('gives no caret for a cursor outside the box or past its text, and none without a cursor', () => {
    const lift = (cursor?: {x: number; y: number}) => liftInputBox('Claude Code', dialogScreen('claude-caret-mid'), cursor);
    expect(lift()).toEqual({kind: 'text', text: 'hello wor'});
    expect(lift({x: 8, y: 0})).toEqual({kind: 'text', text: 'hello wor'});
    expect(lift({x: 1, y: 5})).toEqual({kind: 'text', text: 'hello wor'});
    expect(lift({x: 40, y: 5})).toEqual({kind: 'text', text: 'hello wor', caret: 9});
  });
  it('reads the OpenCode caret from the terminal cursor on the start screen and on a session (cursor cells measured with tmux, caret checked by typing a character at it)', () => {
    const at = (name: string, x: number, y: number) => liftInputBox('OpenCode', dialogScreen(`opencode-caret-${name}`), {x, y});
    const wrap = 'this sentence keeps going until the narrow box has to wrap it onto a second row of text and then a third';
    // `fix the |bug`, `one` / `two |three` and `red` / `gree|n blue`, and the cursor in a character of the second row of a wrapped box (`secon|d`, and the same in the second copy of the text).
    expect(at('typed-h', 24, 1)).toEqual({kind: 'text', text: 'fix the bug', caret: 8});
    expect(at('typed-s', 13, 1)).toEqual({kind: 'text', text: 'fix the bug', caret: 8});
    expect(at('lines-h', 20, 2)).toEqual({kind: 'text', text: 'one\ntwo three', caret: 8});
    expect(at('lines-s', 9, 2)).toEqual({kind: 'text', text: 'red\ngreen blue', caret: 8});
    expect(at('wrapped-h', 21, 2)).toEqual({kind: 'text', text: wrap, caret: wrap.indexOf('second') + 5});
    expect(at('wrapped-s', 92, 2)).toEqual({kind: 'text', text: `${wrap} ${wrap}`, caret: wrap.length + 1 + wrap.indexOf('second') + 5});
  });
  it('gives the OpenCode box no caret for a cursor outside its text, and none without a cursor', () => {
    const lift = (cursor?: {x: number; y: number}) => liftInputBox('OpenCode', dialogScreen('opencode-caret-typed-h'), cursor);
    const text = {kind: 'text', text: 'fix the bug'};
    expect(lift()).toEqual(text);
    expect(lift({x: 24, y: 0})).toEqual(text);
    expect(lift({x: 15, y: 1})).toEqual(text);
    expect(lift({x: 60, y: 1})).toEqual({...text, caret: 11});
  });
  it('reads a placeholder, which is not typed text, as an empty box', () => {
    expect(claude('idle')).toEqual({kind: 'empty'});
    expect(codex('codex-input-empty')).toEqual({kind: 'empty'});
  });
  it('reads the bare prompt mark of Claude Code 2.1.326, a box emptied with Ctrl+U, as an empty box', () => {
    expect(claude('claude-input-empty')).toEqual({kind: 'empty'});
  });
  it('lifts nothing while a dialog is open or when the box is not on the screen', () => {
    for (const name of ['trust', 'model', 'permission', 'rewind-list', 'plan']) expect(claude(name)).toEqual({kind: 'unknown'});
    for (const name of ['codex-model', 'codex-approval', 'codex-question']) expect(codex(name)).toEqual({kind: 'unknown'});
    expect(liftInputBox('Claude Code', [])).toEqual({kind: 'unknown'});
  });
  it('reads the box Codex 0.174.0 draws without rules when the terminal has no color, in a 100x30 pane and an empty one in a 100x40 pane', () => {
    const bare = (name: string, rows = 100, cursor?: {x: number; y: number}) => readInputBox('Codex', dialogScreen(`codex-input-ruleless-${name}`), undefined, cursor, rows).box;
    expect(bare('empty')).toEqual({kind: 'empty'});
    // The idle prompt recorded earlier (a model row that also names the task, `esc again to edit previous message` as its footer) is the same layout.
    expect(codex('codex-idle')).toEqual({kind: 'empty'});
    expect(bare('empty-h40')).toEqual({kind: 'empty'});
    expect(bare('typed')).toEqual({kind: 'text', text: 'hello wor'});
    expect(bare('wrapped')).toEqual({kind: 'text', text: `hello wor ${wrapped}`});
    expect(bare('lines')).toEqual({kind: 'text', text: `hello wor ${wrapped}\nline two`});
    // The caret is the terminal cursor, here on the second text row: `of one hundred| columns wide okay`.
    expect(bare('lines', 100, {x: 17, y: 25})).toEqual({kind: 'text', text: `hello wor ${wrapped}\nline two`, caret: 113});
  });
  it('reads one row of the rule-less Codex box without the pane width, and nothing for several rows, a dialog or a screen without the box', () => {
    expect(liftInputBox('Codex', dialogScreen('codex-input-ruleless-typed'))).toEqual({kind: 'text', text: 'hello wor'});
    expect(liftInputBox('Codex', dialogScreen('codex-input-ruleless-lines'))).toEqual({kind: 'unknown'});
    expect(readInputBox('Codex', dialogScreen('codex-permissions'), undefined, undefined, 100).box).toEqual({kind: 'unknown'});
    expect(readInputBox('Codex', dialogScreen('codex-0.174.0-skills'), undefined, undefined, 100).box).toEqual({kind: 'unknown'});
    // The conversation above the box also shows `›` rows (the sent message) and must not be taken for the box when the box is not drawn.
    const history = dialogScreen('codex-input-ruleless-typed').map(row => row.replace('› hello wor', '• working'));
    expect(readInputBox('Codex', history, undefined, undefined, 100).box).toEqual({kind: 'unknown'});
    expect(readInputBox('Claude Code', dialogScreen('codex-input-ruleless-typed'), undefined, undefined, 100).box).toEqual({kind: 'unknown'});
  });
  it('reads the OpenCode box on a session and on the start screen', () => {
    for (const layout of ['s', 'h']) {
      expect(opencode(`typed-${layout}`)).toEqual({kind: 'text', text: 'hello wor'});
      expect(opencode(`lines-${layout}`)).toEqual({kind: 'text', text: layout === 's' ? 'hello wor\nline two' : 'alpha\nbeta'});
      expect(opencode(`empty-${layout}`)).toEqual({kind: 'empty'});
    }
    expect(opencode('wrapped-s')).toEqual({kind: 'text', text: 'a long line of text that is sure to wrap around the width of the one hundred column pane because it keeps going on'});
    expect(opencode('wrapped-h')).toEqual({kind: 'text', text: 'a long line of text that is sure to wrap around the width of the narrower home box because it keeps going on and on'});
  });
  it('does not read the OpenCode slash list as text, and reads nothing for a pasted-text token or a screen without a box', () => {
    expect(opencode('slash-s')).toEqual({kind: 'text', text: '/mo'});
    expect(opencode('paste')).toEqual({kind: 'unknown'});
    expect(liftInputBox('OpenCode', dialogScreen('claude-input-typed'))).toEqual({kind: 'unknown'});
    expect(liftInputBox('OpenCode', [])).toEqual({kind: 'unknown'});
    // A permission prompt draws buttons where the agent and model row is.
    expect(liftInputBox('OpenCode', dialogScreen('opencode-input-typed-s').map(row => row.replace('Build · Big Pickle OpenCode', 'Allow once   Allow always   Reject')))).toEqual({kind: 'unknown'});
  });
  it('does not guess for an agent without a captured box, or for a wrapped box of wide characters', () => {
    expect(liftInputBox('Gemini CLI', dialogScreen('opencode-input-typed-s'))).toEqual({kind: 'unknown'});
    const wide = dialogScreen('claude-input-wrapped').map(row => row.replace('typed', '日本語'));
    expect(liftInputBox('Claude Code', wide)).toEqual({kind: 'unknown'});
  });
});


it.each([['Claude Code','claude-input-empty','❯'],['Codex','codex-input-empty','› Ask Codex to do anything']] as const)('takes only the %s empty editor and footer, not the tmux display status bar',(agent,file,mark)=>{
  const rows=dialogScreen(file),screen=fakeTerminal(onTmux(rows)).terminal;
  const first=rows.findIndex(row=>row.trim()===mark)-1;
  expect(emptyAgentPromptSeen(screen,agent)).toEqual(rows.slice(first,first+4));
});

// Codex 0.180.0 in a 45x20 tmux pane: the status line wraps, and a warning takes the place of the shortcuts.
it.each(['← for agents · ? for shortcuts','← for agents      ⚠ 1 warning · f2 to view'])('takes the whole wrapped status line under the Codex empty editor, over %s',hint=>{
  const rows=dialogScreen('codex-0.180.0-empty-wrapped-status').map(row=>row.replace('← for agents · ? for shortcuts',hint)),screen=fakeTerminal(onTmux(rows)).terminal;
  expect(liftInputBox('Codex',onTmux(rows))).toEqual({kind:'empty'});
  expect(emptyAgentPromptSeen(screen,'Codex')).toEqual(rows.slice(14,20));
});

it('takes only OpenCode’s recorded empty normal Build editor, never a home or pasted placeholder',()=>{
  const rows=dialogScreen('opencode-2.3.2-stream-editor'),screen=fakeTerminal(onTmux(rows)).terminal;
  expect(emptyAgentPromptSeen(screen,'OpenCode')).toEqual(rows.slice(21,27));
  for(const changed of [dialogScreen('opencode-input-empty-h'),rows.map((row,index)=>index===22?'  ┃  [Pasted ~2836 lines]':row),rows.map(row=>row.replace('Build ·','Plan ·'))]){
    expect(emptyAgentPromptSeen(fakeTerminal(onTmux(changed)).terminal,'OpenCode')).toBeUndefined();
  }
});

describe('Gemini CLI input box', () => {
  const rows = (name: string) => dialogScreen(`gemini-0.72.0-input-${name}`);
  const gemini = (name: string, cursor?: {x: number; y: number}) => liftInputBox('Gemini CLI', rows(name), cursor);
  const wrapped = 'and now a much longer line of typed text that will certainly wrap around the pane width of one hundred columns wide okay and a-very-long-unbroken-word';

  it('reads typed, multi-line, wrapped, recalled and YOLO mode text, with the caret from the cursor', () => {
    expect(gemini('typed')).toEqual({kind: 'text', text: 'hello wor'});
    expect(gemini('caret', {x: 9, y: 3})).toEqual({kind: 'text', text: 'hello wor', caret: 6});
    expect(gemini('multiline')).toEqual({kind: 'text', text: 'first line\nsecond line\n\n  indented after a blank'});
    expect(gemini('wrapped')).toEqual({kind: 'text', text: wrapped});
    expect(gemini('narrow')).toEqual({kind: 'text', text: 'a narrow pane draft that wraps over two rows of the box'});
    expect(gemini('recalled')).toEqual({kind: 'text', text: 'say hello'});
    expect(gemini('yolo')).toEqual({kind: 'text', text: 'yolo mode'});
    expect(gemini('placeholder')).toEqual({kind: 'empty'});
  });
  it('fails closed on the slash and file lists, shell mode, a pasted-text token, a full row and an echoed prompt', () => {
    for (const name of ['slash', 'at', 'shell', 'pasted', 'full-row']) expect(gemini(name), name).toEqual({kind: 'unknown'});
    const echo = rows('recalled');
    expect(liftInputBox('Gemini CLI', [...echo.slice(0, echo.findIndex(row => row.startsWith('▀')) + 1), '', '✦ Working'])).toEqual({kind: 'unknown'});
  });
  it('does not take ten rows, all the box shows of a longer draft, for the whole text', () => {
    const typed = rows('typed'), at = typed.findIndex(row => row.startsWith(' > '));
    const tall = (count: number) => [...typed.slice(0, at + 1), ...Array.from({length: count - 1}, (_, line) => `   line ${line}`), ...typed.slice(at + 1)];
    expect(liftInputBox('Gemini CLI', tall(9)).kind).toBe('text');
    const reading = readInputBox('Gemini CLI', tall(10));
    expect(reading.box).toEqual({kind: 'unknown'});
    expect(reading.clipped).toHaveLength(12);
  });
  it('reads its own screens only, and no other agent reads them', () => {
    for (const name of ['claude-input-typed', 'codex-input-typed', 'opencode-input-typed-s']) expect(liftInputBox('Gemini CLI', dialogScreen(name)), name).toEqual({kind: 'unknown'});
    for (const agent of ['Claude Code', 'Codex', 'OpenCode']) for (const name of ['typed', 'multiline', 'placeholder', 'slash']) expect(liftInputBox(agent, rows(name)), `${agent} ${name}`).toEqual({kind: 'unknown'});
  });
});

/** Screens of the real CLIs with a stand-in model; `corpus()` also holds their dialogs, which have no box. */
const others = (prefix: string) => corpus().map(file => file.replace(/\.txt$/, '')).filter(name => !name.startsWith(prefix) && !name.startsWith('herdr-') && !name.startsWith('claude-rewind-restore'));

describe('Grok Build input box', () => {
  const rows = (name: string) => dialogScreen(`grok-1.0.116-input-${name}`);
  const grok = (name: string, cursor?: {x: number; y: number}) => liftInputBox('Grok Build', rows(name), cursor);

  it('reads typed, multi-line, wrapped, recalled and queued text, with the caret from the cursor', () => {
    expect(grok('typed')).toEqual({kind: 'text', text: 'hello world'});
    expect(grok('caret', {x: 14, y: 1})).toEqual({kind: 'text', text: 'hello world', caret: 8});
    expect(grok('multiline')).toEqual({kind: 'text', text: 'first line\nsecond line\n\n  indented after a blank'});
    expect(grok('wrapped')).toEqual({kind: 'text', text: 'this is a long prompt that keeps going so the box has to wrap it onto another row, and then it keeps going even further to reach a third row of the box because more words'});
    expect(grok('narrow')).toEqual({kind: 'text', text: 'a narrow draft that has to wrap over several rows of this small box here'});
    expect(grok('recalled')).toEqual({kind: 'text', text: 'first prompt', history: true});
    expect(grok('busy')).toEqual({kind: 'text', text: 'queued while busy'});
    // The scrollback has the focus: the text is read, and the box is not written to.
    expect(grok('unfocused-text')).toEqual({kind: 'text', text: 'typed, then scrolled', history: true});
    expect(grok('at')).toEqual({kind: 'text', text: '@'});
    expect(grok('slash', {x: 7, y: 1})).toEqual({kind: 'text', text: '/', caret: 1});
  });
  it('takes a placeholder or the suggested prompt for an empty box', () => {
    for (const name of ['placeholder', 'unfocused', 'suggestion', 'suggestion-narrow']) expect(grok(name), name).toEqual({kind: 'empty'});
  });
  it('does not read a box that hides text, completes a command, runs a shell or sits under a dialog', () => {
    for (const name of ['full-row', 'split-word', 'shell', 'pasted', 'tall', 'settings']) expect(grok(name), name).toEqual({kind: 'unknown'});
    expect(grok('ghost', {x: 13, y: 1})).toEqual({kind: 'unknown'});
    expect(grok('ghost-partial', {x: 10, y: 1})).toEqual({kind: 'unknown'});
  });
  it('reads its own screens only', () => {
    for (const name of others('grok-')) expect(liftInputBox('Grok Build', dialogScreen(name)), name).toEqual({kind: 'unknown'});
    for (const agent of ['Claude Code', 'Codex', 'OpenCode', 'Gemini CLI', 'Cline CLI']) for (const name of ['typed', 'multiline', 'placeholder', 'slash', 'recalled']) expect(liftInputBox(agent, rows(name)), `${agent} ${name}`).toEqual({kind: 'unknown'});
  });
});

describe('Cline CLI input box', () => {
  const rows = (name: string) => dialogScreen(`cline-3.0.77-input-${name}`);
  const cline = (name: string, cursor?: {x: number; y: number}) => liftInputBox('Cline CLI', rows(name), cursor);

  it('reads typed, multi-line and wrapped text (a recalled entry is drawn the same), on the start screen and in a session', () => {
    expect(cline('typed')).toEqual({kind: 'text', text: 'hello world'});
    expect(cline('typed', {x: 10, y: 1})).toEqual({kind: 'text', text: 'hello world', caret: 8});
    expect(cline('multiline')).toEqual({kind: 'text', text: 'first line\nsecond line\n\n  indented after a blank'});
    expect(cline('wrapped')).toEqual({kind: 'text', text: 'this is a long prompt that keeps going so the box has to wrap it onto another row, and then it keeps going even further to reach a third row of the box because more words and also more words here'});
    expect(cline('start-wrapped')).toEqual({kind: 'text', text: 'a narrow start screen draft that has to wrap over more than one row of the centered box here'});
    expect(cline('narrow')).toEqual({kind: 'text', text: 'a narrow pane draft that wraps over two rows of the box'});
    expect(cline('slash', {x: 3, y: 1})).toEqual({kind: 'text', text: '/', caret: 1});
    for (const name of ['placeholder', 'placeholder-plan', 'start']) expect(cline(name), name).toEqual({kind: 'empty'});
  });
  it('does not read a box that hides text or sits under an overlay or a dialog', () => {
    for (const name of ['tall', 'pasted', 'menu', 'question', 'approval', 'popup']) expect(cline(name), name).toEqual({kind: 'unknown'});
    for (const name of ['settings', 'model', 'theme']) expect(liftInputBox('Cline CLI', [...dialogScreen(`cline-3.0.77-overlay-${name}`), ...rows('placeholder')]), name).toEqual({kind: 'unknown'});
    // The overlay has the cursor, not the box.
    expect(liftInputBox('Cline CLI', rows('typed'), {x: 13, y: 0})).toEqual({kind: 'unknown'});
  });
  it('reads its own screens only, and Claude Code does not take its box', () => {
    for (const name of others('cline-')) expect(liftInputBox('Cline CLI', dialogScreen(name)), name).toEqual({kind: 'unknown'});
    for (const agent of ['Claude Code', 'Codex', 'OpenCode', 'Gemini CLI', 'Grok Build']) for (const name of ['typed', 'multiline', 'placeholder', 'start', 'slash']) expect(liftInputBox(agent, rows(name)), `${agent} ${name}`).toEqual({kind: 'unknown'});
  });
});

it('reads the prompt OpenCode 2.6.7 puts back in its box after /undo',()=>{
  expect(liftInputBox('OpenCode',dialogScreen('opencode-2.6.7-undo-typed'))).toMatchObject({kind:'text',text:'/undo'});
  expect(liftInputBox('OpenCode',dialogScreen('opencode-2.6.7-undone'))).toMatchObject({kind:'text',text:'please change the file'});
});

it('names a Gemini CLI footer model only under its /model heading',()=>{
  const footer=(headings:string)=>({viewport:()=>({start:0,length:3,rows:3}),readRows:()=>['▀'.repeat(40),headings,' ~/project               feat-x']}) as unknown as Parameters<typeof readGeminiFooterModel>[0];
  expect(readGeminiFooterModel(footer(' workspace (/directory)  branch  /model'))).toBe('feat-x');
  expect(readGeminiFooterModel(footer(' workspace               branch'))).toBeUndefined();
});

// The last three recorded rows of each profile's box, at phone width: a Gemini footer there names no model, and Grok draws its suggestion in the row.
it.each([['Gemini CLI','gemini-0.74.1-stream-editor',{x:3,y:19}],['Grok Build','grok-1.0.116-stream-editor',{x:6,y:19}]] as const)('takes only %s’s empty one-row editor with the caret at its start',(agent,file,cursor)=>{
  const rows=dialogScreen(file),seen=(lines:readonly string[],at:{x:number;y:number}=cursor)=>emptyAgentPromptSeen({...fakeTerminal([...lines]).terminal,cursor:()=>at},agent);
  expect(seen(rows)).toEqual(rows.slice(18,21));
  expect(seen(rows,{x:cursor.x+1,y:cursor.y})).toBeUndefined();
  expect(seen(rows.map((row,index)=>index===19?row.replace(/  Type your message.*/,'a draft').replace('❯','!'):row))).toBeUndefined();
});

describe('readClaudeModeRow', () => {
  const recorded = dialogScreen('claude-input-typed');
  const read = (rows: string[], cursor?: number) => readClaudeModeRow({...fakeTerminal(rows).terminal, ...cursor !== undefined && {cursor: () => ({x: 2, y: cursor})}});
  const prompt = recorded.findIndex(row => row.startsWith('❯'));
  it('reads the mode of the status line under the box, and only there', () => {
    expect(read(recorded, prompt)).toBe('auto');
    expect(read(recorded.map(row => row.replace('⏵⏵ auto mode on', '⏵⏵ bypass permissions on')))).toBe('bypassPermissions');
    // Words with no mode glyph, a status line above the box, and a screen with no box name no mode.
    expect(read(recorded.map(row => row.replace('⏵⏵ auto mode on', 'auto mode on')))).toBeUndefined();
    expect(read(['  ⏸ plan mode on', ...recorded.map(row => row.replace('⏵⏵ auto mode on', '? for shortcuts'))])).toBeUndefined();
    expect(read(['  ⏸ plan mode on'])).toBeUndefined();
  });
  it('does not read a box the terminal cursor is not in, which can be another split pane', () => {
    expect(read(recorded, 0)).toBeUndefined();
  });
});
