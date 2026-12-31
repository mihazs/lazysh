import {expect,test,type Locator,type Page} from '@playwright/test';
import {dialogScreen} from '../src/test/agentDialogScreens';
import {openAgentView,persistedAgentDraft,restoreAgentView} from './fixtures/agentViewHost';

test.describe.configure({timeout:60000});
const fresh={pid:4242};
const boundToConversation=()=>window.agentViewDesign.inputs.some(action=>action.kind==='bind'&&JSON.stringify(action).includes('"view":"conversation"'));
const inputKinds=()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input').map(action=>action.input!.kind);

for(const agent of ['claude','codex'] as const)test(`sends the first ${agent} prompt once from a pane that has reported nothing`,async({page})=>{
  const view=await openAgentView(page,{agent,fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await expect(view.getByText('No agent conversation for this terminal.')).toHaveCount(0);
  await field.fill('first prompt\nin two lines');
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual(['first prompt\nin two lines']);
  expect(await page.evaluate(inputKinds)).toEqual(['stage_prompt','commit_prompt']);
  // Every step named the one process of the pane, never a transcript.
  expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input').every(action=>JSON.stringify((action as unknown as {source:unknown}).source)===JSON.stringify({agent:(action as unknown as {source:{agent:string}}).source.agent,path:'',view:'fresh',inlineImages:false,panePid:4242})))).toBe(true);
  await field.fill('a second prompt');
  await expect(send).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
});

/** A fresh pane's editor with an unsent draft, the caret inside it, and a mark that only this element carries. */
async function typedDraft(page:Page,agent:'claude'|'codex') {
  const view=await openAgentView(page,{agent,fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill('owned unsent draft');
  await field.evaluate((element:HTMLTextAreaElement)=>{element.dataset.same='1';element.focus();element.setSelectionRange(5,5);});
  return {view,field,send:view.getByRole('button',{name:'Send to the agent'})};
}
async function expectKept(field:Locator) {
  await expect(field).toHaveValue('owned unsent draft');
  await expect(field).toBeFocused();
  expect(await field.evaluate((element:HTMLTextAreaElement)=>[element.dataset.same,element.selectionStart,element.selectionEnd])).toEqual(['1',5,5]);
}
async function reportAndBind(page:Page) {
  await page.evaluate(()=>window.agentViewDesign.reportFresh());
  await expect.poll(()=>page.evaluate(boundToConversation),{timeout:15000}).toBe(true);
}

test('keeps the same native field, focus, caret and draft when the process reports its conversation',async({page})=>{
  const {view,field}=await typedDraft(page,'claude');
  await reportAndBind(page);
  await expect(view.getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
  await expectKept(field);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

test('keeps the carried field, focus and caret while another program holds the pane foreground',async({page})=>{
  const {field}=await typedDraft(page,'claude');
  await reportAndBind(page);
  for(const program of ['vim',undefined]){
    const before=await page.evaluate(name=>{window.agentViewDesign.foreground(name);return window.agentViewDesign.paneReads;},program);
    // Two reads: the first of them has been applied by the time the second starts.
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.paneReads),{timeout:20000}).toBeGreaterThan(before+1);
    await expectKept(field);
  }
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

test('keeps the same field, focus and caret while the report read fails, with Send held',async({page})=>{
  const {view,field,send}=await typedDraft(page,'codex');
  await expect(send).toBeEnabled();
  await page.evaluate(()=>window.agentViewDesign.failReports(true));
  await expect(view.getByText('Rechecking the conversation. You can keep editing your draft.')).toBeVisible({timeout:15000});
  await expect(send).toBeDisabled();
  await expectKept(field);
  await page.evaluate(()=>window.agentViewDesign.failReports(false));
  await expect(send).toBeEnabled({timeout:15000});
  await expectKept(field);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

for(const agent of ['claude','codex'] as const)test(`reaches a ${agent} draft typed before a report that came while the window was closed (#5591)`,async({page,context})=>{
  const first=await openAgentView(page,{agent,fresh,messages:[],box:''});
  await first.getByRole('textbox',{name:'Draft for this terminal'}).fill('typed before the report');
  await page.close();
  const reopen=async(pid:number)=>{
    const next=await context.newPage();
    const view=await openAgentView(next,{agent,fresh:{pid,reported:true},messages:[],box:''});
    await expect(view.getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
    return {next,field:view.getByRole('textbox',{name:'Draft for this terminal'})};
  };
  // Another process in the same pane does not take it.
  let {next,field}=await reopen(4243);
  await expect(field).toHaveValue('');
  await next.close();
  ({next,field}=await reopen(fresh.pid));
  await expect(field).toHaveValue('typed before the report',{timeout:15000});
  expect(await next.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  // Discarded by the person, it stays gone.
  await field.fill('');
  await next.close();
  ({next,field}=await reopen(fresh.pid));
  await expect(field).toHaveValue('');
  expect(await next.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

test('gives a replaced process of the same pane an empty editor, not the draft of the first one',async({page})=>{
  const view=await openAgentView(page,{agent:'codex',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill('written for the first process');
  await page.evaluate(()=>window.agentViewDesign.replaceFreshProcess(4243));
  await expect(field).toHaveValue('',{timeout:15000});
  await expect(view.getByRole('button',{name:'Send to the agent'})).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

/** Reads the shared draft store, or with `write` saves a draft as another display would: this page's copy does not learn of that write. */
const reportedKey=JSON.stringify(['fixture','claude','design-thread']);
const drafts=(page:import('@playwright/test').Page,write?:{key:string;text:string})=>page.evaluate(write=>new Promise<string[]>((resolve,reject)=>{
  const open=indexedDB.open('lazysh-agent-drafts-v1',1);
  open.onerror=()=>reject(open.error);
  open.onsuccess=()=>{
    const transaction=open.result.transaction('drafts','readwrite'),store=transaction.objectStore('drafts'),read=store.get('state');
    let texts:string[]=[];
    read.onsuccess=()=>{
      const state={...read.result as Record<string,{text:string}>,...write&&{[write.key]:{text:write.text,attachments:[],at:Date.now()}}};
      if(write)store.put(state,'state');
      texts=Object.values(state).map(row=>row.text).sort();
    };
    transaction.oncomplete=()=>{open.result.close();resolve(texts);};
  };
}),write);

for(const known of [false,true])test(`opens or discards a draft held for the conversation after the window is closed, when the other draft ${known?'was already read':'is not yet read'} at the first report`,async({page,context})=>{
  const first=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  const typed=first.getByRole('textbox',{name:'Draft for this terminal'});
  await typed.fill('mine');
  await expect.poll(()=>drafts(page)).toEqual(['mine']);
  await drafts(page,{key:reportedKey,text:'theirs'});
  // A further write of this page reads the other display's draft too.
  if(known)await typed.fill('mine, continued');
  const mine=known?'mine, continued':'mine';
  await expect.poll(()=>drafts(page)).toEqual([mine,'theirs']);
  await page.evaluate(()=>window.agentViewDesign.reportFresh());
  await expect(first.getByRole('group',{name:'Another unsent draft for this conversation'})).toBeVisible({timeout:15000});
  await page.close();

  const reopen=async()=>{
    const next=await context.newPage();
    const view=await openAgentView(next,{agent:'claude',messages:[],box:''});
    return {next,field:view.getByRole('textbox',{name:'Draft for this terminal'}),held:view.getByRole('group',{name:'Another unsent draft for this conversation'})};
  };
  let {next,field,held}=await reopen();
  await expect(field).toHaveValue('theirs',{timeout:15000});
  await expect(held).toContainText(mine);
  await held.getByRole('button',{name:'Open'}).click();
  await expect(field).toHaveValue(mine);
  await expect(held).toContainText('theirs');
  await held.getByRole('button',{name:'Open'}).click();
  await expect(field).toHaveValue('theirs');
  // Opened, emptied and typed into again, it is still held after the next close.
  await held.getByRole('button',{name:'Open'}).click();
  await field.fill('');
  await field.fill('rewritten');
  await expect.poll(()=>drafts(next)).toEqual(['rewritten','theirs']);
  await next.close();

  ({next,field,held}=await reopen());
  await expect(field).toHaveValue('theirs',{timeout:15000});
  await held.getByRole('button',{name:'Discard'}).click();
  expect(await drafts(next)).toEqual(['rewritten','theirs']);
  await held.getByRole('button',{name:'Discard permanently'}).click();
  await expect(held).toHaveCount(0);
  await expect(field).toHaveValue('theirs');
  await expect.poll(()=>drafts(next)).toEqual(['theirs']);
  expect(await next.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

// The first prompt is committed and nothing reports it yet; the host then changes while the app is closed.
for(const [name,whileClosed,kept] of [
  ['reports while the app is closed',{'fresh-reported':'1'},true],
  ['is replaced by another one before the report',{'fresh-reported':'1','fresh-pid':'4243'},false],
] as const)test(`holds the unconfirmed first prompt ${kept?'in its conversation':'away from the pane'} when the process ${name}`,async({page})=>{
  const view=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await field.fill('first prompt');
  await send.click();
  await expect.poll(async()=>(await persistedAgentDraft(page,'first prompt'))?.phase).toBe('accepted');
  await page.evaluate(entries=>{for(const [key,value] of Object.entries(entries))sessionStorage.setItem(key,value);},whileClosed);
  await page.reload();await restoreAgentView(page);
  await expect(view.getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
  await expect(field).toHaveValue(kept?'first prompt':'',{timeout:15000});
  await expect(view.getByText('Send remains blocked until the conversation confirms it.',{exact:false})).toHaveCount(kept?1:0);
  await expect(send).toBeDisabled();
});

test('keeps the unconfirmed first prompt blocked across a reload and carries it into the conversation the process then reports',async({page})=>{
  const view=await openAgentView(page,{agent:'codex',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  const awaited=view.getByText('Send remains blocked until the conversation confirms it.',{exact:false});
  await field.fill('first prompt');
  await send.click();
  await expect.poll(async()=>(await persistedAgentDraft(page,'first prompt'))?.phase).toBe('accepted');
  for(const report of [false,true]){
    if(report)await page.evaluate(()=>window.agentViewDesign.reportFresh());
    else {await page.reload();await restoreAgentView(page);}
    if(report)await expect(view.getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
    await expect(field).toHaveValue('first prompt',{timeout:15000});
    await expect(awaited).toBeVisible();
    await expect(send).toBeDisabled();
  }
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

test('says the process already took its first prompt and keeps the draft, when another display sent it',async({page})=>{
  const view=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await page.evaluate(()=>{window.agentViewDesign.onAction=action=>{
    if((action.input as {kind?:string}|undefined)?.kind==='stage_prompt')throw {kind:'tmux_chat_first_prompt_spent',message:'This agent process already took its first prompt'};
  };});
  await field.fill('a second first prompt');
  await send.click();
  await expect(view.getByText(/already took a first prompt/)).toBeVisible();
  await expect(field).toHaveValue('a second first prompt');
  await expect(send).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});

for(const known of [false,true])test(`keeps the unsent text in the editor across a reload when another display's draft ${known?'was already read':'is not yet read'} at the first report`,async({page})=>{
  const view=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill('mine');
  await expect.poll(()=>drafts(page)).toEqual(['mine']);
  await drafts(page,{key:reportedKey,text:'theirs'});
  // A further write of this page reads the other display's draft too.
  if(known)await field.fill('mine, continued');
  const mine=known?'mine, continued':'mine';
  await expect.poll(()=>drafts(page)).toEqual([mine,'theirs']);
  await page.evaluate(()=>window.agentViewDesign.reportFresh());
  await expect.poll(()=>page.evaluate(boundToConversation),{timeout:15000}).toBe(true);
  await expect(field).toHaveValue(mine);
  await page.reload();await restoreAgentView(page);
  await expect(field).toHaveValue(mine,{timeout:15000});
  expect(await drafts(page)).toEqual([mine,'theirs']);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  // A draft the person opens is the one the next load shows, too.
  const open=view.getByRole('group',{name:'Another unsent draft for this conversation'}).getByRole('button',{name:'Open'});
  await open.click();
  await expect(field).toHaveValue('theirs');
  await page.reload();await restoreAgentView(page);
  await expect(field).toHaveValue('theirs',{timeout:15000});
  await open.click();
  await expect(field).toHaveValue(mine);
  // Once the held text is gone, the next load shows the conversation's own draft.
  await field.fill('');
  await expect.poll(()=>drafts(page)).toEqual(['theirs']);
  await page.reload();await restoreAgentView(page);
  await expect(field).toHaveValue('theirs',{timeout:15000});
});

// The text a launch kept for its new pane: larger than any launch argument, with Unicode and line breaks.
const kept='initial prompt 😀 ünï\nsecond line\n'.repeat(3000);
const owner=JSON.stringify(['fixture','tmux:default']);
const seedFor=(pane:string)=>async(page:import('@playwright/test').Page)=>page.addInitScript(({key,text})=>{
  if(sessionStorage.getItem('seeded'))return;
  sessionStorage.setItem('seeded','1');
  localStorage.setItem('lazysh.agentDrafts.v1',JSON.stringify({[key]:{text,attachments:[],at:Date.now()}}));
},{key:JSON.stringify(['initial-pane',owner,'claude',pane]),text:kept});

test('shows the whole first prompt its launch kept for this pane, keeps it across a reload and sends it only on Send',async({page})=>{
  await seedFor('%3')(page);
  const view=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await expect.poll(async()=>(await field.inputValue()).length,{timeout:15000}).toBe(kept.length);
  expect(await field.inputValue()===kept).toBe(true);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  expect(await page.evaluate(inputKinds)).toEqual([]);
  await page.reload();await restoreAgentView(page);
  await expect.poll(async()=>(await field.inputValue()).length,{timeout:15000}).toBe(kept.length);
  expect(await field.inputValue()===kept).toBe(true);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  await expect(send).toBeEnabled();
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length),{timeout:30000}).toBe(1);
  expect(await page.evaluate(text=>window.agentViewDesign.submitted[0]===text,kept.trimEnd())).toBe(true);
});

test('leaves a first prompt kept for another pane out of this pane\'s editor',async({page})=>{
  await seedFor('%9')(page);
  const view=await openAgentView(page,{agent:'claude',fresh,messages:[],box:''});
  await expect(view.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue('');
  expect(await page.evaluate(inputKinds)).toEqual([]);
});

for(const agent of ['claude','codex'] as const)test(`keeps a ${agent} draft that tmux 3.4 cannot take, says what it takes and sends the shortened line once`,async({page})=>{
  const view=await openAgentView(page,{agent,fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await page.evaluate(()=>{window.agentViewDesign.onAction=action=>{
    const input=action.input as {kind?:string;text?:string}|undefined;
    if(input?.kind==='stage_prompt'&&input.text!.includes('\n'))throw {kind:'tmux_chat_stream_unavailable_one_line',message:'This pane takes only one short first line'};
  };});
  await field.fill('first prompt\nin two lines');
  await send.click();
  await expect(view.getByText(/one line of up to 128 plain ASCII characters/)).toBeVisible();
  await expect(field).toHaveValue('first prompt\nin two lines');
  await expect(send).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  await field.fill('first prompt in one line');
  await view.getByRole('button',{name:/reconnect/i}).click();
  await expect(send).toBeEnabled({timeout:15000});
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted)).toEqual(['first prompt in one line']);
});

for(const agent of ['claude','codex'] as const)test(`keeps one ${agent} editor, one binding per source and one live stream from no report to a written conversation`,async({page})=>{
  const messages:unknown[]=[];
  const view=await openAgentView(page,{agent,fresh,messages,box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await field.fill('owned unsent draft');
  await field.evaluate((element:HTMLTextAreaElement)=>{element.focus();element.setSelectionRange(5,5);});
  // Every editor the view takes away or builds from here on is a remount.
  await view.evaluate(element=>{
    const counts=((window as unknown as {remounts:{added:number;removed:number}}).remounts={added:0,removed:0});
    const editors=(nodes:NodeList)=>Array.from(nodes).reduce((sum,node)=>sum+(node instanceof Element?Number(node.matches('textarea'))+node.querySelectorAll('textarea').length:0),0);
    new MutationObserver(records=>{for(const record of records){counts.added+=editors(record.addedNodes);counts.removed+=editors(record.removedNodes);}}).observe(element,{childList:true,subtree:true});
  });
  const state=()=>page.evaluate(()=>({
    remounts:(window as unknown as {remounts:{added:number;removed:number}}).remounts,
    binds:window.agentViewDesign.inputs.filter(action=>action.kind==='bind').length,
    watches:window.agentViewDesign.watchStarts,
    reads:window.agentViewDesign.inputs.filter(action=>action.kind==='snapshot').length,
  }));
  const polls=async(count:number)=>{const from=(await state()).reads;await expect.poll(async()=>(await state()).reads,{timeout:30000}).toBeGreaterThanOrEqual(from+count);};
  const untouched=async()=>{
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('owned unsent draft');
    expect(await field.evaluate((element:HTMLTextAreaElement)=>[element.selectionStart,element.selectionEnd])).toEqual([5,5]);
    expect((await state()).remounts).toEqual({added:0,removed:0});
  };
  const unreported=(await state()).binds;
  expect(unreported).toBe(1);
  await polls(2);
  await untouched();
  // A report with no transcript yet changes nothing about the editor or what it is bound to.
  await page.evaluate(()=>window.agentViewDesign.reportPartial());
  await polls(2);
  await untouched();
  expect(await state()).toMatchObject({binds:unreported,watches:0});
  await page.evaluate(()=>window.agentViewDesign.reportFresh());
  await expect(view.getByText('No messages yet',{exact:true})).toBeVisible({timeout:15000});
  await expect.poll(async()=>(await state()).binds,{timeout:15000}).toBe(unreported+1);
  await expect.poll(async()=>(await state()).watches).toBe(1);
  await untouched();
  await page.evaluate(()=>window.agentViewDesign.emit({type:'delta',gen:1,seq:2,upserts:[{id:'first',rev:1,message:{id:'first',role:'assistant',blocks:[{type:'text',text:'streamed reply'}]}}],drops:[]}));
  await expect(view.getByText('streamed reply',{exact:true})).toBeVisible();
  await polls(2);
  await untouched();
  expect(await state()).toMatchObject({binds:unreported+1,watches:1});
});

test('returns from a startup trust dialog to the same editor and draft',async({page})=>{
  const view=await openAgentView(page,{agent:'codex',fresh,messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'}),send=view.getByRole('button',{name:'Send to the agent'});
  await field.fill('owned unsent draft');
  await field.evaluate((element:HTMLTextAreaElement)=>{element.dataset.same='1';});
  await expect(send).toBeEnabled();
  await page.evaluate(rows=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${rows.join('\r\n')}`),dialogScreen('codex-0.175.0-trust-repository-narrow'));
  const card=view.getByRole('region',{name:'Dialog in the terminal',exact:true});
  await expect(card.getByRole('button',{name:'Trust and continue',exact:true})).toBeEnabled({timeout:15000});
  // The box is put away while the card is up, not unmounted.
  await expect(view.locator('textarea[data-same="1"]')).toBeHidden();
  await card.getByRole('button',{name:'Trust and continue',exact:true}).click();
  await page.evaluate(()=>window.agentViewDesign.typeInTerminal(''));
  await expect(card).toHaveCount(0,{timeout:15000});
  await expect(send).toBeEnabled({timeout:15000});
  await expect(field).toHaveValue('owned unsent draft');
  expect(await field.evaluate((element:HTMLTextAreaElement)=>element.dataset.same)).toBe('1');
  await expect(view.getByRole('button',{name:'Show terminal',exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
});
