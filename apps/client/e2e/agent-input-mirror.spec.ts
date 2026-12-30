import {expect,test,type Locator,type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {openAgentView} from './fixtures/agentViewHost';

/** Claude Code's input box as the pane draws it: the box between two rules and the mode line under it. */
const rule='─'.repeat(30);
const claudeBox=(text:string)=>`\x1b[2J\x1b[H${['',rule,`❯ ${text}`,rule,'  ⏵⏵ auto mode on'].join('\r\n')}`;

test('continues in the composer a message started in the agent terminal, without moving Send',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('hello wor')});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await expect(field).toHaveValue('hello wor');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  // The caret is at the end of the mirrored text, so typing goes on from there.
  await field.pressSequentially('ld');
  await expect(field).toHaveValue('hello world');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
});

test('shows an empty composer for an empty agent input box, placeholder included',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('Try "create a util logging.py that..."')});
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
});

test('pastes only what the composer added, and stays silent and keeps the draft when the terminal does not take it',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:claudeBox('hello wor')});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await expect(field).toHaveValue('hello wor');
  await field.pressSequentially('ld');
  // The fixture's pane never redraws: the suffix does not show, so the whole box is cleared (twice, it does not move), pasted over, and the paste does not show either.
  const written=()=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>(action as {kind:string;input?:{kind:string}}).kind==='input'?[(action as {input:unknown}).input]:[]));
  await expect.poll(written,{timeout:15000}).toEqual([{kind:'insert',text:'ld'},{kind:'clear_input',lines:1,end:true},{kind:'clear_input',lines:1,end:true},{kind:'insert',text:'hello world'}]);
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  await expect(field).toHaveValue('hello world');
});

/** What the composer has asked the pane to do, by the guarded input it was: nothing here is a send. */
const writes=(page:Page)=>page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input').map(action=>action.input!.kind));
const box=(page:Page)=>page.evaluate(()=>window.agentViewDesign.box);
const composer=(agent:Locator)=>agent.getByRole('textbox',{name:'Draft for this terminal'});

test('writes what is typed in the composer into the agent\'s input box, without Enter, and keeps up with more typing',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  await field.pressSequentially('hello');
  await expect.poll(()=>box(page)).toBe('hello');
  await field.pressSequentially(' world');
  await expect.poll(()=>box(page)).toBe('hello world');
  await expect(field).toHaveValue('hello world');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  expect(await writes(page)).not.toContain('send');
});

test('submits a settled mirrored draft only once',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  await field.fill('owned mirror');
  await expect.poll(()=>box(page)).toBe('owned mirror');
  const send=agent.getByRole('button',{name:'Send to the agent'});
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual(['owned mirror']);
  await expect(field).toHaveValue('');
  expect(await writes(page)).toEqual(['insert','submit_mirrored_prompt']);
});

test('submits the exact multiline Claude draft once from Agent view',async({page})=>{
  const first='first answer',second='second answer',text=`${first}\n${second}`;
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  await field.fill(text);
  await expect.poll(()=>box(page)).toBe(text);
  const send=agent.getByRole('button',{name:'Send to the agent'});
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([text]);
  await expect(field).toHaveValue('');
  const inputs=await page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>action.input?[action.input]:[]));
  expect(inputs).toEqual([
    {kind:'insert',text},
    {kind:'submit_mirrored_prompt',text,seen:[rule,`❯ ${first}`,`  ${second}`,rule,'  ⏵⏵ auto mode on']},
  ]);
});

test('keeps the draft and never retypes it when the guarded mirrored send is refused',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:'owned mirror'});
  const field=composer(agent);
  await expect(field).toHaveValue('owned mirror');
  await page.evaluate(()=>{window.agentViewDesign.onAction=action=>{
    if((action.input as {kind?:string})?.kind==='submit_mirrored_prompt')window.agentViewDesign.typeInTerminal('changed');
  };});
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  await expect.poll(()=>writes(page)).toContain('submit_mirrored_prompt');
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  expect(await writes(page)).not.toContain('send');
  await expect(field).toHaveValue('owned mirror');
});

test('explicitly discards a multiline Claude editor natively and sends the preserved draft only on a new press',async({page})=>{
  const text='owned first\n\nsecond line';
  const agent=await openAgentView(page,{messages:[],box:text,echoStream:true});
  const field=composer(agent),send=agent.getByRole('button',{name:'Send to the agent'});
  await expect(field).toHaveValue(text);await expect(send).toBeEnabled();await send.click();
  await agent.getByRole('button',{name:'Discard current agent input'}).click();
  await expect(agent.getByText(/discards whatever is currently in Claude Code/)).toBeVisible();
  expect(await writes(page)).toEqual([]);
  await agent.getByRole('button',{name:'Discard current input',exact:true}).click();
  await expect.poll(()=>box(page)).toBe('');await expect(send).toBeEnabled();
  expect(await writes(page)).toEqual(Array(4).fill('discard_claude_input_step'));
  await expect(field).toHaveValue(text);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  await send.click();await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([text]);await expect(field).toHaveValue('');
});

test('routes a clipped Claude draft through guarded Send without pasting it again',async({page})=>{
  const text='first answer\nsecond answer\nvisible suffix';
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  const mark='─── ↑ 2 more ';
  const clipped=[mark+'─'.repeat(rule.length-mark.length),'  visible suffix',rule,'  ⏵⏵ auto mode on'];
  await page.evaluate(({text,clipped})=>{
    window.agentViewDesign.box=text;
    window.agentViewDesign.screen(`\x1b[2J\x1b[H${clipped.join('\r\n')}`);
  },{text,clipped});
  await field.fill(text);
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([text]);
  expect(await writes(page)).toEqual(['submit_mirrored_prompt']);
  await expect(field).toHaveValue('');
});

const clippedBox=`\x1b[2J\x1b[H${['','─── ↑ 2 more '.padEnd(rule.length,'─'),'  visible suffix',rule,'  ⏵⏵ auto mode on'].join('\r\n')}`;

test('takes a clipped Claude draft whole into the empty composer and sends it once',async({page})=>{
  const text='first answer\nsecond answer\nvisible suffix';
  const agent=await openAgentView(page,{messages:[],terminal:clippedBox,clippedDraft:text});
  const field=composer(agent);
  await expect(field).toHaveValue(text);
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  await agent.getByRole('button',{name:'Send to the agent'}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([text]);
  expect(await writes(page)).toEqual(['read_mirrored_prompt','submit_mirrored_prompt']);
  await expect(field).toHaveValue('');
});

test('silently keeps a clipped Claude editor it cannot read and writes nothing into it',async({page})=>{
  const agent=await openAgentView(page,{messages:[],terminal:clippedBox});
  const field=composer(agent);
  await field.fill('my own draft');
  await page.waitForTimeout(1500);
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  await expect(field).toHaveValue('my own draft');
  // At most the one read of the empty composer: no text, clear or key is written for the typed draft.
  expect((await writes(page)).filter(kind=>kind!=='read_mirrored_prompt')).toEqual([]);
});

test('writes an edited OpenCode draft into the tmux box without Enter',async({page})=>{
  const agent=await openAgentView(page,{agent:'opencode',messages:[],box:'hello wor'});
  const field=composer(agent);
  await expect(field).toHaveValue('hello wor');
  await field.fill('hello');
  await expect.poll(()=>box(page)).toBe('hello');
  await expect(field).toHaveValue('hello');
  expect(await writes(page)).toEqual(['clear_input','insert']);
});

test('continues in the composer a message from the terminal and writes the whole text back into the box',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:'hello wor'});
  const field=composer(agent);
  await expect(field).toHaveValue('hello wor');
  await field.pressSequentially('ld');
  await expect.poll(()=>box(page)).toBe('hello world');
});

test('silently keeps the text typed in the terminal when the composer was edited meanwhile',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:'hello'});
  const field=composer(agent);
  await expect(field).toHaveValue('hello');
  await field.pressSequentially(' w');
  // The person types in the terminal before the composer's text settles.
  await page.evaluate(()=>window.agentViewDesign.typeInTerminal('hello there'));
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  // Past the settle delay the box is still what was typed in the terminal, and nothing was cleared or pasted.
  await page.waitForTimeout(1500);
  expect(await box(page)).toBe('hello there');
  expect(await writes(page)).toEqual([]);
  await expect(field).toHaveValue('hello w');
});

test('writes nothing into the box while an IME composition runs, and writes the finished text after it',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  await field.focus();
  await field.evaluate(element=>element.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
  await field.fill('こんにちは');
  await page.waitForTimeout(1500);
  expect(await box(page)).toBe('');
  expect(await writes(page)).toEqual([]);
  await field.evaluate(element=>element.dispatchEvent(new CompositionEvent('compositionend',{data:'こんにちは',bubbles:true})));
  await expect.poll(()=>box(page)).toBe('こんにちは');
});

test('writes nothing into the box while the agent shows a dialog, and writes the draft once it is answered',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  await field.fill('hello');
  // The agent opens a dialog before the text has settled: the recorded model picker of Claude Code 2.1.326.
  const dialog=readFileSync(new URL('../src/test/agentDialogs/claude-2.1.326-model.txt',import.meta.url),'utf8').split('\n').join('\r\n');
  await page.evaluate(dialog=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${dialog}`),dialog);
  await expect(agent.getByRole('region',{name:'Dialog in the terminal',exact:true})).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await writes(page)).toEqual([]);
  // The dialog closes and the box is back: the draft goes in.
  await page.evaluate(()=>window.agentViewDesign.typeInTerminal(''));
  await expect(agent.getByRole('region',{name:'Dialog in the terminal',exact:true})).toHaveCount(0);
  await expect.poll(()=>box(page)).toBe('hello');
});

test('keeps up with typing and deleting on a pane that redraws slowly, silently',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:'',slow:900});
  const field=composer(agent);
  await field.pressSequentially('hello world',{delay:150});
  await expect.poll(()=>box(page),{timeout:15000}).toBe('hello world');
  await field.press('Backspace');await field.press('Backspace');
  await expect.poll(()=>box(page),{timeout:15000}).toBe('hello wor');
  await field.pressSequentially('ld!',{delay:150});
  await expect.poll(()=>box(page),{timeout:15000}).toBe('hello world!');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  expect(await writes(page)).not.toContain('send');
});

test('writes an edited draft into a box that draws the agent\'s suggestion back when it is emptied',async({page})=>{
  const suggestion='is it done yet?';
  const agent=await openAgentView(page,{messages:[],box:suggestion,suggestion});
  const field=composer(agent);
  await field.press('End');
  for(let index=0;index<10;index++)await field.press('Backspace');
  await expect(field).toHaveValue('is it');
  await expect.poll(()=>box(page),{timeout:15000}).toBe('is it');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  await field.fill('');
  await expect.poll(()=>box(page),{timeout:15000}).toBe(suggestion);
  await expect(field).toHaveValue('');
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
});

test('keeps a long Claude draft native when the complete visible box cannot be verified',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=composer(agent);
  const draft=Array.from({length:60},(_,i)=>`Owned sentence ${i+1}, keep this draft.`).join(' ').slice(0,2000);
  await field.fill(draft);
  await page.waitForTimeout(1500);
  await expect(agent.locator('.agent-composer-note')).toHaveCount(0);
  await expect(field).toHaveValue(draft);
  expect(await box(page)).toBe('');
  expect(await writes(page)).toEqual([]);
  await expect(agent.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
});

const switcher=(page:Page)=>page.getByRole('group',{name:'Session view',exact:true});

test('keeps the composer and the box in step across a switch to the Terminal view and back, writing nothing more',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:'hello wor'});
  const field=composer(agent);
  await expect(field).toHaveValue('hello wor');
  await field.fill('hello world');
  await expect.poll(()=>box(page)).toBe('hello world');
  const before=await writes(page);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('hello world');
  // Typed in the terminal while the Agent view is hidden: the switch back takes it into the composer.
  await page.evaluate(()=>window.agentViewDesign.typeInTerminal('hello there'));
  await switcher(page).getByRole('button',{name:'Agent',exact:true}).click();
  await expect(field).toHaveValue('hello there');
  await page.waitForTimeout(1500);
  expect(await box(page)).toBe('hello there');
  expect(await writes(page)).toEqual(before);
});

test('writes a draft typed just before leaving the Agent view into the box at once',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  await composer(agent).fill('left at once');
  // Well inside the settle delay: the switch itself makes the write.
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect.poll(()=>box(page)).toBe('left at once');
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('left at once');
  expect(await writes(page)).toEqual(['insert']);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

test('finishes a write that is replacing the box when the Agent view is left in the middle of it',async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:'hello wor',slow:400});
  const field=composer(agent);
  await expect(field).toHaveValue('hello wor');
  await field.fill('goodbye');
  // The box is being emptied: leaving now must not leave it that way.
  await expect.poll(()=>writes(page)).toEqual(['clear_input']);
  await switcher(page).getByRole('button',{name:'Terminal',exact:true}).click();
  await expect.poll(()=>box(page)).toBe('goodbye');
  expect(await writes(page)).toEqual(['clear_input','insert']);
});

test('writes the composer text into the box while the terminal is shown beside it in the Both layout',async({page},testInfo)=>{
  test.skip(testInfo.project.name==='phone','Phone width never offers Both.');
  await page.setViewportSize({width:1700,height:900});
  const agent=await openAgentView(page,{messages:[],box:'hello wor'});
  await switcher(page).getByRole('button',{name:'Both',exact:true}).click();
  const field=composer(agent);
  await expect(field).toHaveValue('hello wor');
  await field.pressSequentially('ld');
  await expect.poll(()=>box(page)).toBe('hello world');
  await expect(page.locator('.terminal-pane:visible .xterm-rows')).toContainText('hello world');
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  // Typing in the terminal side (the composer no longer focused) is taken into the composer.
  await field.blur();
  await page.evaluate(()=>window.agentViewDesign.typeInTerminal('hello there'));
  await expect(field).toHaveValue('hello there');
});
