import {expect,test,type Locator,type Page} from '@playwright/test';
import {rewindRestoreCapture} from '../src/test/claudeRewindFrames';
import {openAgentView} from './fixtures/agentViewHost';

/** Codex's input box and transcript as its pane draws them, sized for the fixture terminal (the recorded 100-column screens are read by Vitest). */
const rule='─'.repeat(30),words=['alpha','bravo','charlie'];
const idle=(footer:string)=>['',rule,'› Ask Codex to do anything',rule,`  ${footer}`];
const transcript=['/ TRANSCRIPT /',...words.map(word=>`› Say ${word}`),'Browsing transcript · ↵ rewind'];
const messages=words.flatMap(word=>[{id:`u-${word}`,role:'user',blocks:[{type:'text',text:`Say ${word}`}]},{id:`a-${word}`,role:'assistant',blocks:[{type:'text',text:word}]}]);
const open=(page:Page,state:'done'|'working'='done')=>openAgentView(page,{agent:'codex',state,activity:'idle',messages,terminal:`\x1b[2J\x1b[H${idle('? for shortcuts').join('\r\n')}`});
/** A stand-in Codex that reacts to the rewind keys the app presses: Esc shows the hint, Esc again the transcript, Left moves back, Enter puts the prompt in its box. */
const standIn=(page:Page,draft='',recovery?:'accepted'|'lost'|'selection-moved')=>page.evaluate(({idle,transcript,words,draft,recovery})=>{
  let shown='idle',selected=words.length-1;
  const draw=(rows:string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  const box=(footer:string)=>idle.map(row=>row.replace('Ask Codex to do anything',draft||'Ask Codex to do anything').replace('? for shortcuts',footer));
  window.agentViewDesign.onAction=action=>{
    const key=(action.input as {kind?:string;key?:string;expected?:string}|undefined);
    if(key?.kind!=='rewind')return;
    if(key.key==='open'){shown=shown==='idle'?'hint':'transcript';draw(shown==='hint'?box('esc again to edit previous message'):recovery?transcript.map(row=>row.startsWith('Browsing transcript')?row+' · esc back':row):transcript);}
    else if(key.key==='back'){if(recovery==='accepted'||recovery==='lost')throw {kind:'tmux_chat_screen'};if(recovery!=='selection-moved')selected--;}
    else if(key.key==='cancel'){if(recovery==='lost')throw {kind:'tmux_chat_screen'};shown='idle';draw(box('? for shortcuts'));}
    else {if(key.expected!==`Say ${words[selected]}`)throw {kind:'tmux_chat_screen'};draw(box('? for shortcuts').map(row=>row.replace('Ask Codex to do anything',`Say ${words[selected]}`)));}
  };
},{idle:idle('? for shortcuts'),transcript,words,draft,recovery});
const keys=(page:Page)=>page.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>(action as {input?:{kind:string;key?:string;seen?:string[]}}).input?.kind==='rewind'||(action as {input?:{kind:string}}).input?.kind==='claude_rewind'?[(action as {input:{key:string}}).input.key]:[]));
/** A tap or the pointer over a message shows what it offers. */
const editOf=async(agent:Locator,word:string)=>{
  const bubble=agent.locator(`[data-message-id="u-${word}"]`);
  await bubble.getByText(`Say ${word}`).click();
  return bubble.getByRole('button',{name:'Edit and resend from here'});
};

const openChooser=async(agent:Locator)=>{
  await agent.getByRole('button',{name:'Agent view options'}).click();
  await agent.getByRole('button',{name:'Rewind to an earlier message'}).click();
  return agent.getByRole('region',{name:'Rewind to an earlier message'});
};
test('puts an earlier message in the composer through Esc, Esc, one Left per later message and Enter',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  const edit=await editOf(agent,'alpha');
  await expect(edit).toBeVisible();
  const [box,view]=[(await edit.boundingBox())!,page.viewportSize()!];
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(view.width);
  await edit.click();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('Say alpha');
  expect(await keys(page)).toEqual(['open','open','back','back','confirm']);
  await expect(agent.getByRole('alert')).toHaveCount(0);
});

test('chooses and confirms a prompt through the native options chooser',async({page})=>{
  const agent=await open(page);
  await standIn(page);
  const chooser=await openChooser(agent);
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole('button',{name:'Say bravo'})).toBeEnabled();
  expect(await keys(page)).toEqual([]);
  await chooser.getByRole('button',{name:'Cancel'}).click();
  await expect(chooser).toHaveCount(0);
  expect(await keys(page)).toEqual([]);
  await openChooser(agent);
  await chooser.getByRole('button',{name:'Say bravo'}).click();
  expect(await keys(page)).toEqual([]);
  await chooser.getByRole('button',{name:'Edit and resend from here'}).click();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('Say bravo');
  await expect(chooser).toHaveCount(0);
  await expect(agent).toBeVisible();
  expect(await keys(page)).toEqual(['open','open','back','confirm']);
});

for(const recovery of ['accepted','lost','selection-moved'] as const)test(`holds partial rewind until verified native dismissal (${recovery})`,async({page})=>{
  const agent=await open(page);await standIn(page,'',recovery);
  const chooser=await openChooser(agent);
  await chooser.getByRole('button',{name:'Say bravo'}).click();
  await chooser.getByRole('button',{name:'Edit and resend from here'}).click();
  await expect(chooser.getByRole('alert')).toContainText('Rewind is held');
  await expect(chooser.getByRole('button',{name:'Request stop'})).toHaveCount(0);
  const attempted=['open','open','back',...(recovery==='selection-moved'?['confirm']:[])];
  expect(await keys(page)).toEqual(attempted);
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveCount(0);
  await chooser.getByRole('button',{name:'Cancel'}).click();
  await expect.poll(()=>keys(page)).toEqual([...attempted,'cancel']);
  if(recovery!=='lost'){
    await expect(chooser).toHaveCount(0);
    await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('');
  }else{
    await expect(chooser.getByRole('alert')).toBeVisible();
    await chooser.getByRole('button',{name:'Cancel'}).click();
    await expect(chooser.getByRole('alert')).toContainText('cannot be dismissed safely');
    expect(await keys(page)).toEqual([...attempted,'cancel']);
    await expect(chooser).toBeVisible();
  }
  await expect(agent).toBeVisible();
});

test('a partial per-message rewind also holds the composer and exposes only native recovery',async({page})=>{
  const agent=await open(page);await standIn(page,'','accepted');
  const edit=await editOf(agent,'bravo');await edit.click();
  const recovery=agent.getByRole('region',{name:'Rewind to an earlier message'});
  await expect(recovery.getByRole('alert')).toContainText('Rewind is held');
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveCount(0);
  await expect(recovery.getByRole('button',{name:'Request stop'})).toHaveCount(0);
  await recovery.getByRole('button',{name:'Recover the rewind'}).click();
  await expect(recovery).toHaveCount(0);
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('');
  expect(await keys(page)).toEqual(['open','open','back','cancel']);
});

test('says why nothing was pressed when the agent input box holds a draft',async({page})=>{
  const agent=await open(page);
  await standIn(page,'half a thought');
  await page.evaluate(()=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${['',`${'─'.repeat(30)}`,'› half a thought',`${'─'.repeat(30)}`,'  ? for shortcuts'].join('\r\n')}`));
  const edit=await editOf(agent,'bravo');
  await edit.click();
  await expect(agent.getByRole('alert')).toHaveText('Clear the agent\'s input box first. Nothing was pressed.');
  expect(await keys(page)).toEqual([]);
});

test('offers no rewind while the agent works',async({page})=>{
  const agent=await open(page,'working');
  await agent.locator('[data-message-id="u-alpha"]').getByText('Say alpha').click();
  await expect(agent.getByRole('button',{name:'Edit and resend from here'})).toHaveCount(0);
});

const claudeIdle=(draft='')=>['',rule,`❯ ${draft}`,rule,'  ⏸ manual mode on'];
const openClaude=(page:Page)=>openAgentView(page,{agent:'claude',state:'done',activity:'idle',messages:messages.slice(0,4),terminal:`\x1b[2J\x1b[H${claudeIdle().join('\r\n')}`});
/** The recorded Claude picker: first Escape is silent, a selected prompt opens a separate explicit restore menu. */
const claudePicker=(page:Page)=>page.evaluate(({words,restore})=>{
  let opens=0,selected=2;
  const draw=(rows:string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
  const list=()=>['▔'.repeat(30),'   Rewind','','   Restore the code and/or','   conversation to the point','   before…','',...words.flatMap((word,index)=>[`   ${index===selected?'❯':' '} Say ${word}`,'     No code changes','']),`   ${selected===2?'❯':' '} (current)`,'','   Enter to continue · Esc to cancel'];
  window.agentViewDesign.onAction=action=>{
    const input=action.input as {kind?:string;key?:string}|undefined;
    if(input?.kind==='rewind'){
      if(input.key==='claude_open'){if(++opens<2)return;}
      else if(input.key==='claude_back')selected--;
      draw(list());
    }else if(input?.kind==='claude_rewind'){
      if(input.key==='choose')draw(restore.map(row=>row.replace('plain owned marker',`Say ${words[selected]}`)));
      else if(input.key==='restore_conversation')draw(['','─'.repeat(30),`❯ Say ${words[selected]}`,'─'.repeat(30),'  ⏸ manual mode on']);
    }
  };
},{words:words.slice(0,2),restore:rewindRestoreCapture('claude-2.1.326-rewind-restore-narrow')!});

test('preselects a Claude message and explicitly restores the conversation entirely in Agent view',async({page})=>{
  const agent=await openClaude(page);
  await claudePicker(page);
  await (await editOf(agent,'alpha')).click();
  await expect.poll(()=>keys(page)).toEqual(['claude_open','claude_open','claude_back','claude_back']);
  await expect(agent).toBeVisible();
  const picker=agent.getByRole('region',{name:'Rewind to an earlier message'});
  await picker.getByRole('button',{name:'Say alpha'}).click();
  const restore=agent.getByRole('region',{name:'Choose how to restore'});
  await expect(restore).toBeVisible();
  await expect.poll(()=>keys(page)).toEqual(['claude_open','claude_open','claude_back','claude_back','choose']);
  await expect(restore.getByRole('button',{name:'Confirm restore conversation'})).toHaveCount(0);
  await restore.getByRole('button',{name:'Restore conversation',exact:true}).click();
  await restore.getByRole('button',{name:'Confirm restore conversation'}).click();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('Say alpha');
  expect(await keys(page)).toEqual(['claude_open','claude_open','claude_back','claude_back','choose','restore_conversation']);
  await expect(restore).toHaveCount(0);
  await expect(agent.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
});

/** A stand-in for 2.1.354's restore page at phone width: the recorded frames, redrawn as the guarded keys would. */
const claudeRestore=async(page:Page,first:string,after:Record<string,string>)=>{
  const frame=(name:string)=>rewindRestoreCapture(`claude-2.1.354-rewind-summary-narrow-${name}`)!;
  await page.evaluate(({first,after})=>{
    const draw=(rows:string[])=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`);
    window.agentViewDesign.onAction=action=>{
      const input=action.input as {kind?:string;key?:string}|undefined;
      if(input?.kind==='claude_rewind'&&after[input.key!])draw(after[input.key!]);
    };
    draw(first);
  },{first:frame(first),after:Object.fromEntries(Object.entries(after).map(([key,name])=>[key,frame(name)]))});
  return page.getByRole('region',{name:'Choose how to restore'});
};

test('scrolls a clipped Claude restore page to its full warning before offering the code restore',async({page})=>{
  await openClaude(page);
  const restore=await claudeRestore(page,'code-clipped',{page_down:'code-scrolled'});
  await expect(restore.getByText('Code restore is unavailable until the full file warning is visible.')).toBeVisible();
  await restore.getByRole('button',{name:'Show the full warning'}).click();
  await expect(restore.getByText(/to other files are not undone/)).toBeVisible();
  await restore.getByRole('button',{name:'Restore code and conversation',exact:true}).click();
  await expect(restore.getByRole('button',{name:'Confirm restore code and conversation'})).toBeVisible();
  expect(await keys(page)).toEqual(['page_down']);
});

test('summarizes a Claude conversation with typed context, pressing Enter only after it reads back',async({page})=>{
  await openClaude(page);
  const restore=await claudeRestore(page,'from',{context:'from-context'});
  await restore.getByRole('button',{name:'Summarize from here',exact:true}).click();
  const field=restore.getByRole('textbox',{name:'Context for the summary (optional)'});
  await field.fill('keep the owned marker');
  await restore.getByRole('button',{name:'Summarize with this context'}).click();
  await expect.poll(()=>keys(page)).toEqual(['context','summarize']);
  const view=page.viewportSize()!,box=(await restore.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(view.width);
});
