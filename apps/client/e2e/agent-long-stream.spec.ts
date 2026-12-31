import {expect,test,type Page} from '@playwright/test';
import {openAgentView,pasteAgentDraft,persistedAgentDraft,restoreAgentView} from './fixtures/agentViewHost';

async function pasteLarge(page:Page,text:string,agent:'claude'|'codex'|'opencode'='claude',slow?:number,echoStream=false,commitDelay?:number){
  const view=await openAgentView(page,{agent,messages:[],box:'',slow,echoStream,commitDelay});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.evaluate(value=>navigator.clipboard.writeText(value),text);
  await field.press('Control+V');
  await expect.poll(async()=> (await field.inputValue()).length).toBe(text.length);
  return {view,field};
}

for(const [agent,repeat,shape] of [['claude',90,'multiline'],['codex',18,'multiline'],['opencode',18,'multiline'],['opencode',18,'single line']] as const)
  test(`streams a large ${agent} ${shape} prompt once with no partial editor writes`,async({page})=>{
    const repeated=('x'.repeat(4095)+'🌱\n界\t').repeat(repeat);
    const text=shape==='single line'?'界α'.repeat(15000):agent==='opencode'?repeated.trimEnd():repeated;
    const {view,field}=await pasteLarge(page,text,agent,undefined,true);
    const send=view.getByRole('button',{name:'Send to the agent'});
    await expect(send).toBeEnabled();
    await send.click();
    // Claude Code is sent the text it records: tabs as four spaces, no trailing whitespace.
    const sent=agent==='claude'?text.replaceAll('\t','    ').trimEnd():text;
    await expect.poll(()=>page.evaluate(expected=>window.agentViewDesign.submitted.length===1&&window.agentViewDesign.submitted[0]===expected,sent)).toBe(true);
    await expect(field).toHaveValue('');
    if(agent==='claude')await expect(view.getByText(/more bytes not shown/)).toBeVisible();
    const actions=await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input').map(action=>action.input!.kind));
    expect(actions.at(-1)).toBe('commit_prompt');
    expect(actions.slice(0,-1).every(kind=>kind==='stage_prompt')).toBe(true);
  });

test('retains the large prompt when the editor changed during staging, without ordinary Send',async({page})=>{
  const text='owned prompt\n'.repeat(6000);
  const {view,field}=await pasteLarge(page,text);
  await page.evaluate(()=>{window.agentViewDesign.onAction=action=>{
    if((action.input as {kind?:string})?.kind==='commit_prompt')window.agentViewDesign.typeInTerminal('different draft');
  };});
  await view.getByRole('button',{name:'Send to the agent'}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.inputs.at(-1)?.input?.kind)).toBe('commit_prompt');
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  expect(await field.inputValue()).toBe(text);
});

for(const action of ['cancel','edit'] as const)
  test(`aborts an in-flight stage on native ${action} without submitting or losing the draft`,async({page})=>{
    const text=('owned prompt '+'x'.repeat(4000)+'\n').repeat(20);
    const {view,field}=await pasteLarge(page,text,'claude',100);
    await view.getByRole('button',{name:'Send to the agent'}).click();
    const cancel=view.getByRole('button',{name:'Cancel prompt transfer'});
    await expect(cancel).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.inputs.some(action=>action.input?.kind==='stage_prompt'))).toBe(true);
    if(action==='cancel')await cancel.click();else await field.press('End').then(()=>field.press('x'));
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.inputs.at(-1)?.input?.kind)).toBe('cancel_prompt');
    expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
    expect(await field.inputValue()).toHaveLength(text.length+(action==='edit'?1:0));
  });

for(const outcome of ['discard','changed','unverified'] as const)
  test(`keeps a rejected oversized Codex draft and explicitly discards only current input: ${outcome}`,async({page})=>{
  test.setTimeout(60000);
  const text=('x'.repeat(4095)+'🌱\n界\t').repeat(270);
  const {view,field}=await pasteLarge(page,text,'codex');
  let provided=0;for(const _ of text)provided++;
  const rule='─'.repeat(30);
  const refusal=['','■ Message exceeds the maximum','length of 1048576 characters',`(${provided} provided).`,rule,`› [Pasted Content ${provided} chars]`,rule,'  gpt-5.4 default · /owned'].join('\r\n')+'\x1b[6;3H';
  await page.evaluate(screen=>{window.agentViewDesign.onAction=action=>{
    if((action.input as {kind?:string})?.kind==='commit_prompt')setTimeout(()=>window.agentViewDesign.screen(`\x1b[2J\x1b[H${screen}`),50);
  };},refusal);
  const send=view.getByRole('button',{name:'Send to the agent'});
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length),{timeout:25000}).toBe(1);
  await expect(view.getByText(/Codex reports a maximum of 1,048,576 characters/)).toBeVisible();
  expect(await field.inputValue()===text).toBe(true);
  await expect(send).toBeDisabled();
  const discard=view.getByRole('button',{name:'Discard current agent input',exact:true});
  const confirm=view.getByRole('button',{name:'Discard current input',exact:true});
  const countDiscard=()=>page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.input?.kind==='discard_rejected_codex_input').length);
  await discard.click();
  await expect(view.getByText(/including any different text edited there/)).toBeVisible();
  await view.getByRole('button',{name:'Keep agent input'}).click();
  expect(await countDiscard()).toBe(0);
  await discard.click();
  if(outcome==='changed'){
    await page.evaluate(()=>window.agentViewDesign.screen('\x1b[1;1Hdifferent history\x1b[6;3H'));
    await page.waitForTimeout(200);
  }
  await page.evaluate(outcome=>{window.agentViewDesign.onAction=action=>{
    if((action.input as {kind?:string})?.kind==='discard_rejected_codex_input'){
      if(outcome==='unverified')throw {kind:'tmux_chat_screen'};
      window.agentViewDesign.typeInTerminal('');
    }
  };},outcome);
  await confirm.click();
  if(outcome==='discard'){
    await expect(send).toBeEnabled();
    expect(await countDiscard()).toBe(1);
    expect(await field.inputValue()).toBe(text);
    await field.fill('shortened draft');
    await page.waitForTimeout(750);
    expect(await page.evaluate(()=>window.agentViewDesign.box)).toBe('');
    expect(await page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
    await send.click();
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.at(-1))).toBe('shortened draft');
    expect(await page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(2);
  }else{
    await expect(view.getByText(/discard is not verified/)).toBeVisible();
    await expect(send).toBeDisabled();
    expect(await countDiscard()).toBe(outcome==='changed'?0:1);
    expect(await field.inputValue()).toBe(text);
  }
});

test('keeps the draft in Agent view when tmux cannot prove bracketed paste',async({page})=>{
  const text='owned prompt\n'.repeat(6000);
  const {view,field}=await pasteLarge(page,text);
  await page.evaluate(()=>{window.agentViewDesign.onAction=action=>{
    if((action.input as {kind?:string})?.kind==='stage_prompt')throw {kind:'tmux_chat_stream_unavailable',message:'This pane cannot verify bracketed paste'};
  };});
  await view.getByRole('button',{name:'Send to the agent'}).click();
  await expect(view.getByText(/cannot verify bracketed paste/)).toBeVisible();
  expect(await field.inputValue()).toBe(text);
  await expect(view.getByRole('button',{name:'Show terminal'})).toHaveCount(0);
  const evidence=await page.evaluate(()=>({submitted:window.agentViewDesign.submitted,actions:window.agentViewDesign.inputs.flatMap(action=>action.input?[action.input.kind]:[])}));
  expect(evidence.submitted).toEqual([]);
  expect(evidence.actions).toEqual(['stage_prompt']);
});

for(const [agent,phase] of [['claude','accepted'],['claude','unknown'],['opencode','accepted'],['opencode','unknown']] as const)
  test(`a ${phase} ${agent} streamed draft stays blocked after a real page reload until receipt settlement`,async({page})=>{
    const repeated='owned unresolved\n'.repeat(5000);
    const text=agent==='opencode'?repeated.trimEnd():repeated;
    const {view,field}=await pasteLarge(page,text,agent,undefined,false,phase==='unknown'?30000:undefined);
    const status=phase==='accepted'?'The transfer reached the agent input. Send remains blocked until the conversation confirms it.':'Delivery could not be confirmed. Send remains blocked until the transfer is resolved; nothing is sent automatically.';
    await view.getByRole('button',{name:'Send to the agent'}).click();
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
    await expect(view.getByText(phase==='unknown'?'Sending…':status)).toBeVisible();
    const receipt=await persistedAgentDraft(page,text);
    expect(receipt?.phase).toBe(phase);
    expect(JSON.stringify(receipt).length).toBeLessThan(2000);
    const retained=phase==='unknown'?'keep my next edit':text;
    if(phase==='unknown')await field.fill(retained);
    await page.reload();await restoreAgentView(page);
    await expect.poll(async()=> (await field.inputValue()).length).toBe(retained.length);
    expect(await field.inputValue()===retained).toBe(true);
    await expect(view.getByText(status)).toBeVisible();
    await expect(view.getByRole('button',{name:'Send to the agent'})).toBeDisabled();
    expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input'))).toEqual([]);
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.watchReady)).toBe(true);
    await page.evaluate(sha256=>{
      const message={id:'confirmed-stream',role:'user',promptSha256:sha256,blocks:[{type:'text',text:'bounded recorded display'}]};
      window.agentViewDesign.emit({type:'delta',gen:1,seq:2,upserts:[{id:message.id,rev:1,message}],drops:[]});
    },receipt!.sha256);
    await expect(view.getByText(status)).toHaveCount(0);
    await expect.poll(async()=> (await field.inputValue()).length).toBe(phase==='unknown'?retained.length:0);
    expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  });

async function interceptDraftReceipt(page:Page,outcome:'quota'|'delay') {
  await page.evaluate(outcome=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      // Only the state write is the durable receipt; the unload-safe staged copy must not consume the hook.
      if(this.name==='drafts'&&key==='state'&&Object.values(value??{}).some(row=>(row as {streamReceipt?:{phase:string}}).streamReceipt?.phase==='unknown')){
        IDBObjectStore.prototype.put=put;
        if(outcome==='quota')throw new DOMException('owned storage failure','QuotaExceededError');
        const transaction=this.transaction,complete=transaction.oncomplete;
        transaction.oncomplete=event=>{
          document.body.dataset.ownedReceiptWaiting='true';
          window.addEventListener('owned:release-receipt',()=>complete?.call(transaction,event),{once:true});
        };
      }
      return put.call(this,value,key);
    };
  },outcome);
}

for(const outcome of ['quota','edit','cancel'] as const)
  test(`never commits a staged prompt with an unavailable or superseded durable receipt: ${outcome}`,async({page})=>{
    const text='staged durable input\n'.repeat(4000);
    const {view,field}=await pasteLarge(page,text);
    await interceptDraftReceipt(page,outcome==='quota'?'quota':'delay');
    await view.getByRole('button',{name:'Send to the agent'}).click();
    if(outcome!=='quota'){
      await expect(page.locator('body')).toHaveAttribute('data-owned-receipt-waiting','true');
      expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
      if(outcome==='edit')await field.fill('new draft while saving');
      else await view.getByRole('button',{name:'Cancel prompt transfer'}).click();
      await page.evaluate(()=>window.dispatchEvent(new Event('owned:release-receipt')));
    }else await expect(view.getByText(/could not save the transfer receipt/i)).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.inputs.at(-1)?.input?.kind)).toBe('cancel_prompt');
    expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
    const retained=outcome==='edit'?'new draft while saving':text;
    expect(await field.inputValue()===retained).toBe(true);
    await expect.poll(()=>persistedAgentDraft(page,retained)).toEqual({});
  });

async function interceptReportReads(page:Page) {
  await page.evaluate(()=>{
    const invoke=window.nativeFixtureInvoke;
    window.nativeFixtureInvoke=(command,args)=>{
      if(command==='agent_snapshot' && document.body.dataset.ownedReportFail==='true')throw new Error('Owned report read unavailable');
      return invoke(command,args);
    };
  });
  return (fail:boolean)=>page.evaluate(value=>{
    document.body.dataset.ownedReportFail=String(value);
  },fail);
}

for(const transition of ['report recheck','hide the view'] as const)
  test(`retires a staged prompt when the owner needs to ${transition} before commit`,async({page})=>{
    const text='owned recheck prompt 🌱\n'.repeat(4000);
    const {view,field}=await pasteLarge(page,text,'claude',undefined,true);
    const send=view.getByRole('button',{name:'Send to the agent'});
    const switcher=page.getByRole('group',{name:'Session view'});
    const state=page.locator('body');
    const failReportReads=await interceptReportReads(page);
    await interceptDraftReceipt(page,'delay');
    await send.click();
    await expect(state).toHaveAttribute('data-owned-receipt-waiting','true');
    const releaseCount=()=>page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='release').length);
    const releases=await releaseCount();
    if(transition==='report recheck'){
      await failReportReads(true);
      await expect(view.getByText('Rechecking the conversation. You can keep editing your draft.')).toBeVisible({timeout:12000});
      await expect(send).toBeDisabled();
    }else{
      await switcher.getByRole('button',{name:'Terminal',exact:true}).click();
      await expect(view).toBeHidden();
    }
    await expect.poll(releaseCount).toBeGreaterThan(releases);
    await page.evaluate(()=>window.dispatchEvent(new Event('owned:release-receipt')));
    await expect.poll(()=>persistedAgentDraft(page,text)).toEqual({});
    expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
    expect(await page.evaluate(()=>window.agentViewDesign.inputs.some(action=>action.input?.kind==='commit_prompt'))).toBe(false);
    if(transition==='report recheck')await failReportReads(false);
    else await switcher.getByRole('button',{name:'Agent',exact:true}).click();
    await expect(send).toBeEnabled({timeout:12000});
    await expect(field).toHaveValue(text);
    expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
    await send.click();
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
    expect(await page.evaluate(()=>window.agentViewDesign.submitted[0])).toBe(text.trimEnd());
  });

test('keeps a dispatched prompt receipt through a report recheck until transcript proof arrives',async({page})=>{
  const text='owned dispatched prompt 🌱\n'.repeat(4000);
  const {view,field}=await pasteLarge(page,text,'claude',undefined,false,30000);
  const send=view.getByRole('button',{name:'Send to the agent'});
  const rechecking=view.getByText('Rechecking the conversation. You can keep editing your draft.');
  const failReportReads=await interceptReportReads(page);
  await send.click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
  const pending=await persistedAgentDraft(page,text);
  expect(pending).toMatchObject({phase:'unknown'});
  await failReportReads(true);
  await expect(rechecking).toBeVisible({timeout:12000});
  await expect(send).toBeDisabled();
  await expect(field).toHaveValue(text);
  await failReportReads(false);
  await expect(rechecking).toHaveCount(0,{timeout:12000});
  await expect(send).toBeDisabled();
  expect(await persistedAgentDraft(page,text)).toMatchObject({phase:'unknown',sha256:pending?.sha256});
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.watchReady)).toBe(true);
  await page.evaluate(sha256=>{
    const message={id:'owned-dispatched-proof',role:'user',promptSha256:sha256,blocks:[{type:'text',text:'recorded confirmation'}]};
    window.agentViewDesign.emit({type:'delta',gen:1,seq:2,upserts:[{id:message.id,rev:1,message}],drops:[]});
  },pending?.sha256);
  await expect(field).toHaveValue('');
  expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([text.trimEnd()]);
});

test('a stale second native display cannot overwrite another display’s durable prompt receipt',async({page,context})=>{
  test.setTimeout(90000);
  const first='first display prompt\n'.repeat(4000),second='second display prompt\n'.repeat(4000);
  const another=await context.newPage();
  const {view}=await pasteLarge(page,first,'claude',undefined,false,30000);
  const otherView=await openAgentView(another,{messages:[],box:''});
  const other={view:otherView,field:otherView.getByRole('textbox',{name:'Draft for this terminal'})};
  await other.field.fill(second);
  await view.getByRole('button',{name:'Send to the agent'}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
  expect((await persistedAgentDraft(page,first))?.phase).toBe('unknown');
  await other.view.getByRole('button',{name:'Send to the agent'}).click();
  await expect(other.view.getByText(/could not save the transfer receipt/i)).toBeVisible();
  const otherInputs=()=>another.evaluate(()=>window.agentViewDesign.inputs.flatMap(action=>action.input?[action.input.kind]:[]));
  await expect.poll(async()=> (await otherInputs()).at(-1)).toBe('cancel_prompt');
  const operations=await otherInputs();
  expect(operations.length).toBeGreaterThan(1);
  expect(operations.slice(0,-1).every(kind=>kind==='stage_prompt')).toBe(true);
  expect(await another.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  expect(await other.field.inputValue()===second).toBe(true);
  await another.reload();await restoreAgentView(another);
  expect(await persistedAgentDraft(page,first)).toMatchObject({phase:'unknown'});
  await expect(other.view.getByRole('button',{name:'Send to the agent'})).toBeDisabled();
  await another.close();
});

for(const expiry of ['age','count'] as const)
  test(`keeps an unresolved transfer held after native draft ${expiry} expiry and IndexedDB reload`,async({page})=>{
    const text='owned expiring prompt\n'.repeat(4000);
    const {view,field}=await pasteLarge(page,text,'claude');
    const send=view.getByRole('button',{name:'Send to the agent'});
    const status=view.getByText('The transfer reached the agent input. Send remains blocked until the conversation confirms it.');
    await send.click();
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.submitted.length)).toBe(1);
    await expect(status).toBeVisible();
    await expect.poll(async()=> (await persistedAgentDraft(page,text))?.phase).toBe('accepted');
    const receipt=await persistedAgentDraft(page,text);
    // Advance the persisted record's age, or insert newer ordinary drafts, without touching its exact receipt.
    await page.evaluate(({text,expiry})=>new Promise<void>((resolve,reject)=>{
      const open=indexedDB.open('lazysh-agent-drafts-v1',1);
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result,transaction=db.transaction('drafts','readwrite'),store=transaction.objectStore('drafts');
        const request=store.get('state');
        request.onsuccess=()=>{
          const all=request.result as Record<string,{text:string;attachments:unknown[];at:number}>;
          const row=Object.values(all).find(item=>item.text===text);
          if(!row){transaction.abort();return;}
          if(expiry==='age')row.at=Date.now()-31*24*60*60*1000;
          else for(let n=0;n<51;n++)all[JSON.stringify(['owned-expiry','claude',String(n)])]={text:`new draft ${n}`,attachments:[],at:row.at+n+1};
          store.put(all,'state');
        };
        transaction.onabort=()=>{db.close();reject(transaction.error??new Error('missing held draft'));};
        transaction.oncomplete=()=>{db.close();resolve();};
      };
    }),{text,expiry});
    await page.reload();await restoreAgentView(page);
    await expect(field).toHaveValue('');
    await expect(status).toBeVisible();
    expect(await persistedAgentDraft(page,'')).toMatchObject({phase:'accepted',sha256:receipt!.sha256,edited:true});
    await field.fill('my next draft');
    await expect(send).toBeDisabled();
    expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input'))).toEqual([]);
    await expect.poll(()=>page.evaluate(()=>window.agentViewDesign.watchReady)).toBe(true);
    await page.evaluate(sha256=>{
      const message={id:'confirmed-expired-stream',role:'user',promptSha256:sha256,blocks:[{type:'text',text:'recorded confirmation'}]};
      window.agentViewDesign.emit({type:'delta',gen:1,seq:2,upserts:[{id:message.id,rev:1,message}],drops:[]});
    },receipt!.sha256);
    await expect(status).toHaveCount(0);
    await expect(field).toHaveValue('my next draft');
    await expect(send).toBeEnabled();
    expect(await page.evaluate(()=>window.agentViewDesign.submitted)).toEqual([]);
  });
