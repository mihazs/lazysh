import {expect,test,type Page} from '@playwright/test';
import {openAgentView,pasteAgentDraft,persistedAgentDraft,restoreAgentView} from './fixtures/agentViewHost';
import {designMessages} from './fixtures/agentDesignConversation';

const largePaste=('z'.repeat(8190)+'🌱\n').repeat(768)+'end';

async function reopenAgentView(page:Page) {
  await page.getByRole('button',{name:'Restore previous workspace',exact:true}).click();
  await page.getByRole('group',{name:'Session view',exact:true}).getByRole('button',{name:'Agent',exact:true}).click();
}

function storedDraft(page:Page,text:string) {
  return page.evaluate(value=>new Promise<boolean>((resolve,reject)=>{
    const open=indexedDB.open('lazysh-agent-drafts-v1');
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      if(!db.objectStoreNames.contains('drafts')){db.close();resolve(false);return;}
      const transaction=db.transaction('drafts'),request=transaction.objectStore('drafts').get('state');
      transaction.oncomplete=()=>{db.close();resolve(Object.values(request.result??{}).some(row=>(row as {text?:string}).text===value));};
      transaction.onabort=()=>{db.close();reject(transaction.error);};
    };
  }),text);
}

for(const size of ['past the old character ceiling','past the localStorage quota'] as const)test(`restores a native draft ${size} without sending`,async({page})=>{
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  const quota=size==='past the localStorage quota';
  const text=quota?largePaste:'large 😀 世界\n'.repeat(8000)+'tail';
  if(quota){
    test.setTimeout(60000);
    expect(await page.evaluate(value=>{
      try {localStorage.setItem('owned-draft-quota-probe',value);localStorage.removeItem('owned-draft-quota-probe');return false;}
      catch(error){return error instanceof DOMException&&error.name==='QuotaExceededError';}
    },text)).toBe(true);
  }
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.evaluate(value=>navigator.clipboard.writeText(value),text);
  await field.press('Control+V');
  await expect.poll(async()=> (await field.inputValue()).length,{timeout:15000}).toBe(text.length);
  expect(await field.inputValue()===text).toBe(true);
  await expect.poll(()=>storedDraft(page,text),{timeout:10000}).toBe(true);
  // Wait past the input mirror debounce: the oversize draft is never partly written to the editor.
  await page.waitForTimeout(700);
  expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input'))).toEqual([]);
  await page.reload();
  await reopenAgentView(page);
  await expect.poll(async()=> (await field.inputValue()).length,{timeout:15000}).toBe(text.length);
  expect(await field.inputValue()===text).toBe(true);
});

test('restores and streams a native draft larger than browser localStorage quota',async({page})=>{
  test.setTimeout(120000);
  const view=await openAgentView(page,{messages:[],box:'',commitDelay:30000});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  const text=largePaste;
  expect(await page.evaluate(value=>{
    try{localStorage.setItem('owned-quota-probe',value);localStorage.removeItem('owned-quota-probe');return false;}
    catch(error){return error instanceof DOMException&&error.name==='QuotaExceededError';}
  },text)).toBe(true);
  await pasteAgentDraft(page,field,text);
  await expect.poll(async()=>!!await persistedAgentDraft(page,text),{timeout:10000}).toBe(true);
  await expect(view.getByText(/Draft storage could not be updated/)).toHaveCount(0);
  await page.reload();await restoreAgentView(page);
  await expect.poll(async()=> (await field.inputValue()).length,{timeout:10000}).toBe(text.length);
  expect(await field.inputValue()===text).toBe(true);
  const send=view.getByRole('button',{name:'Send to the agent'});
  await expect(send).toBeEnabled();await send.click();
  await expect.poll(()=>page.evaluate(expected=>window.agentViewDesign.submitted.length===1&&window.agentViewDesign.submitted[0]===expected,text),{timeout:60000}).toBe(true);
  const receipt=await persistedAgentDraft(page,text);
  expect(receipt?.phase).toBe('unknown');
  await page.reload();await restoreAgentView(page);
  await expect.poll(async()=> (await field.inputValue()).length,{timeout:10000}).toBe(text.length);
  expect(await field.inputValue()===text).toBe(true);
  await expect(send).toBeDisabled();
  expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input'))).toEqual([]);
});

// The second run never lets the page see the database's answer to a read, as when a loaded device unloads the page first.
for(const unanswered of [false,true])test(`recovers a large native paste followed immediately by a reload${unanswered?' before the database answers a read':''}`,async({page})=>{
  test.setTimeout(90000);
  await page.addInitScript(()=>{
    const get=IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get=function(...args) {
      const request=get.apply(this,args);
      if(sessionStorage.getItem('owned-silent-database-reads'))request.addEventListener('success',event=>event.stopImmediatePropagation(),true);
      return request;
    };
  });
  const view=await openAgentView(page,{messages:[],box:''});
  const field=view.getByRole('textbox',{name:'Draft for this terminal'});
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.evaluate(async([value,unanswered])=>{
    await navigator.clipboard.writeText(value);
    if(unanswered)sessionStorage.setItem('owned-silent-database-reads','1');
    document.addEventListener('input',event=>{
      if(!(event.target instanceof HTMLTextAreaElement) || event.target.value!==value)return;
      setTimeout(()=>{
        const sent=window.agentViewDesign.inputs.filter(action=>action.kind==='input').length;
        sessionStorage.setItem('owned-immediate-paste-sends',String(sent));
        sessionStorage.removeItem('owned-silent-database-reads');
        location.reload();
      },0);
    },{once:true});
  },[largePaste,unanswered] as const);
  const navigated=page.waitForEvent('framenavigated',{predicate:frame=>frame===page.mainFrame()});
  await field.press('Control+V');await navigated;await reopenAgentView(page);
  expect(await page.evaluate(()=>sessionStorage.getItem('owned-immediate-paste-sends'))).toBe('0');
  await expect.poll(()=>field.evaluate(node=>(node as HTMLTextAreaElement).value.length),{timeout:15000}).toBe(largePaste.length);
  expect(await field.evaluate((node,value)=>(node as HTMLTextAreaElement).value===value,largePaste)).toBe(true);
  expect(await page.evaluate(()=>window.agentViewDesign.inputs.filter(action=>action.kind==='input'))).toEqual([]);
});

test('migrates a saved draft before opening the editor and persists clearing it',async({page})=>{
  const text='legacy draft 🌱\nkeep this line';
  await page.addInitScript(value=>{
    localStorage.setItem('lazysh.agentDrafts.v1',JSON.stringify({[JSON.stringify(['fixture','claude','design-thread'])]:{text:value,attachments:[],at:Date.now()}}));
  },text);
  const agent=await openAgentView(page,{messages:[],box:''});
  const field=agent.getByRole('textbox',{name:'Draft for this terminal'});
  await expect(field).toHaveValue(text);
  expect(await storedDraft(page,text)).toBe(true);
  expect(await page.evaluate(()=>localStorage.getItem('lazysh.agentDrafts.v1'))).toBeNull();
  await field.fill('');
  await expect.poll(()=>storedDraft(page,text)).toBe(false);
  await page.reload();
  await reopenAgentView(page);
  await expect(field).toHaveValue('');
});

for(const position of ['latest','older'] as const)test(`preserves the ${position} reading position when retrying draft storage`,async({page})=>{
  const text='draft to keep while storage recovers';
  await page.addInitScript(({value,position})=>{
    const key=JSON.stringify(['fixture','claude','design-thread']);
    localStorage.setItem('lazysh.agentDrafts.v1',JSON.stringify({[key]:{text:value,attachments:[],at:Date.now()}}));
    const original=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(name,version){
      if(name==='lazysh-agent-drafts-v1')throw new DOMException('unavailable','SecurityError');
      return original.call(this,name,version);
    };
    let deferredResize:(()=>void)|undefined;
    let deferResize=false;
    if(position==='latest'){
      const NativeResizeObserver=window.ResizeObserver;
      window.ResizeObserver=class extends NativeResizeObserver {
        constructor(callback:ResizeObserverCallback){
          super((entries,observer)=>{
            if(deferResize && entries.some(entry=>entry.target.classList.contains('chat-messages'))){
              deferredResize=()=>callback(entries,observer);
            }else callback(entries,observer);
          });
        }
      };
    }
    window.addEventListener('owned:draft-storage-restored',()=>{
      IDBFactory.prototype.open=original;
      deferResize=position==='latest';
    });
    window.addEventListener('owned:chat-resize-delivered',()=>{deferResize=false;deferredResize?.();});
  },{value:text,position});
  const agent=await openAgentView(page,{messages:designMessages,box:''});
  const list=agent.locator('.chat-messages');
  const distance=()=>list.evaluate(node=>node.scrollHeight-node.clientHeight-node.scrollTop);
  await expect(agent.getByText('Saved drafts could not be loaded safely. Retry to open the composer.')).toBeVisible();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveCount(0);
  expect(await page.evaluate(()=>localStorage.getItem('lazysh.agentDrafts.v1'))).toContain(text);
  await expect.poll(distance).toBeLessThanOrEqual(1);
  if(position==='older'){
    await list.evaluate(node=>{node.scrollTop=0;});
    await expect(agent.getByRole('button',{name:'Jump to latest'})).toBeVisible();
  }
  await page.evaluate(()=>window.dispatchEvent(new Event('owned:draft-storage-restored')));
  await agent.getByRole('button',{name:'Retry',exact:true}).click();
  await expect(agent.getByRole('textbox',{name:'Draft for this terminal'})).toHaveValue(text);
  if(position==='latest'){
    // WebKit can deliver a clamp from a transient height before the final resize.
    await list.evaluate(node=>{
      node.scrollTop=node.scrollHeight-node.clientHeight-62;
      node.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('owned:chat-resize-delivered'));
    });
    await expect.poll(distance).toBeLessThanOrEqual(1);
  }else {
    await expect(agent.getByRole('button',{name:'Jump to latest'})).toBeVisible();
    expect(await list.evaluate(node=>node.scrollTop)).toBe(0);
  }
});

test('keeps different drafts written by two open Agent views',async({page,context})=>{
  const first=await openAgentView(page,{messages:[],box:''});
  const other=await context.newPage();
  const second=await openAgentView(other,{messages:[],box:'',local:true});
  try {
    await first.getByRole('textbox',{name:'Draft for this terminal'}).fill('remote draft 🌱');
    await second.getByRole('textbox',{name:'Draft for this terminal'}).fill('local draft 🌿');
    await expect.poll(()=>storedDraft(page,'remote draft 🌱')).toBe(true);
    await expect.poll(()=>storedDraft(page,'local draft 🌿')).toBe(true);
  } finally {await other.close();}
});
