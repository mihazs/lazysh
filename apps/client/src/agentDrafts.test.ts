// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {acknowledgeStreamReceipt,beginStreamReceipt,clearDraft,draftKey,finishStreamReceipt,flushDrafts,readDraft,saveDraft} from './agentDrafts';

import {streamReceipt} from './agentStreamReceipt';
import {tmuxChatTarget} from './test/tmuxChat';

const storageKey='lazysh.agentDrafts.v1';
const raw=()=>JSON.parse(localStorage.getItem(storageKey) ?? '{}') as Record<string,{text:string;at:number}>;
const a=draftKey('host','claude','s1');
beforeEach(()=>{flushDrafts();localStorage.clear();});
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

it('keeps a draft with its attachments across a reload and separates host, agent and conversation',()=>{
  saveDraft(a,{text:'see [File #1]',attachments:[{kind:'file',number:1,name:'n.txt',path:'/tmp/x/n.txt'}]});flushDrafts();
  expect(readDraft(a)).toEqual({text:'see [File #1]',attachments:[{kind:'file',number:1,name:'n.txt',path:'/tmp/x/n.txt'}]});
  for(const other of [draftKey('other','claude','s1'),draftKey('host','codex','s1'),draftKey('host','claude','s2')])expect(readDraft(other)).toBeUndefined();
});

it('writes after a short delay, and clearing removes the draft at once',()=>{
  vi.useFakeTimers();
  saveDraft(a,{text:'typing'});
  expect(localStorage.getItem(storageKey)).toBeNull();expect(readDraft(a)?.text).toBe('typing');
  vi.advanceTimersByTime(400);expect(raw()[a].text).toBe('typing');
  clearDraft(a);expect(raw()).toEqual({});expect(readDraft(a)).toBeUndefined();
});

it('forgets a draft after thirty days and keeps the fifty most recent',()=>{
  vi.useFakeTimers({now:Date.UTC(2026,0,1)});
  saveDraft(a,{text:'old'});flushDrafts();
  vi.setSystemTime(Date.UTC(2026,0,29));expect(readDraft(a)?.text).toBe('old');
  vi.setSystemTime(Date.UTC(2026,1,2));expect(readDraft(a)).toBeUndefined();
  for(let index=0;index<60;index++){vi.advanceTimersByTime(1000);saveDraft(draftKey('h','claude',`s${index}`),{text:`d${index}`});}
  flushDrafts();
  expect(Object.keys(raw())).toHaveLength(50);
  expect(readDraft(draftKey('h','claude','s0'))).toBeUndefined();expect(readDraft(draftKey('h','claude','s59'))?.text).toBe('d59');
});

it('ignores corrupt storage and rows of the wrong shape',()=>{
  localStorage.setItem(storageKey,'{not json');expect(readDraft(a)).toBeUndefined();
  localStorage.setItem(storageKey,JSON.stringify({[a]:{text:5,at:Date.now()},[draftKey('h','c','2')]:'x'}));
  expect(readDraft(a)).toBeUndefined();
  saveDraft(a,{text:'fresh'});flushDrafts();expect(readDraft(a)?.text).toBe('fresh');
});

it('drops the token of an attachment whose record is malformed, keeping literal text otherwise',()=>{
  localStorage.setItem(storageKey,JSON.stringify({[a]:{text:'a [Image #1] b [File #2]',at:Date.now(),attachments:[{kind:'image',number:1,name:'p.png'},{kind:'file',number:2,name:'f',path:'/tmp/f'}]}}));
  expect(readDraft(a)?.text).toBe('a  b [File #2]');
  expect(readDraft(a)?.attachments.map(item=>item.number)).toEqual([2]);
  saveDraft(a,{text:'literal [Image #1]',attachments:[]});flushDrafts();
  expect(readDraft(a)?.text).toBe('literal [Image #1]');
});

it('keeps drafts for the page when storage refuses a write or throws',()=>{
  const set=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
  saveDraft(a,{text:'unsaved'});flushDrafts();
  expect(set).toHaveBeenCalled();
  vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new DOMException('denied','SecurityError');});
  expect(readDraft(a)?.text).toBe('unsaved');
  expect(()=>saveDraft(a,{text:'more'})).not.toThrow();
});

it('restores a saved draft beyond the former character ceiling byte-for-byte',()=>{
  const text='large 😀 世界\n'.repeat(8000);
  saveDraft(a,{text});flushDrafts();
  expect(raw()[a].text===text).toBe(true);
  expect(readDraft(a)?.text===text).toBe(true);
});

it('keeps the latest edits if the stored copy is still readable after a quota failure',()=>{
  saveDraft(a,{text:'old'});flushDrafts();
  const text='new 😀\n'.repeat(12000);
  const failed=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
  try {
    saveDraft(a,{text});flushDrafts();
    expect(raw()[a].text).toBe('old');
    expect(readDraft(a)?.text===text).toBe(true);
    // Editing again must build on the in-memory text, not the obsolete stored copy.
    saveDraft(a,{attachments:[{kind:'file',number:1,name:'n.txt',path:'/tmp/n.txt'}]});flushDrafts();
    expect(readDraft(a)?.text===text).toBe(true);
    expect(readDraft(a)?.attachments[0].name).toBe('n.txt');
    failed.mockRestore();flushDrafts();
    expect(raw()[a].text===text).toBe(true);
    expect(readDraft(a)?.attachments[0].name).toBe('n.txt');
  } finally {
    failed.mockRestore();
    flushDrafts();
    clearDraft(a);
  }
});

it('keeps only bounded transfer metadata with the draft, preserves edits, and cannot erase an unresolved marker by clearing text',async()=>{
  const text='large 😀\n'.repeat(9000),key=draftKey('host','codex','stream');
  const identity={...tmuxChatTarget,agent:'codex' as const,path:'/owned/thread.jsonl',reference:false,serverInstance:null};
  const receipt=streamReceipt(identity,'a'.repeat(64),text.length,{latest:true,prompts:[],messageIds:[],queued:[]})!;
  expect(await beginStreamReceipt(key,text,receipt)).toBe(true);
  expect(raw()[key].text===text).toBe(true);
  const saved=readDraft(key)?.streamReceipt;
  expect(saved).toEqual(receipt);expect(JSON.stringify(saved).length).toBeLessThan(2000);
  expect(acknowledgeStreamReceipt(key,receipt.id,'b'.repeat(64))?.phase).toBe('unknown');
  saveDraft(key,{text:'new draft'});flushDrafts();
  expect(acknowledgeStreamReceipt(key,receipt.id,receipt.sha256)).toMatchObject({phase:'accepted',edited:true});
  expect(finishStreamReceipt(key,receipt.id,true)).toBe(false);
  expect(readDraft(key)).toEqual({text:'new draft',attachments:[]});
  expect(await beginStreamReceipt(key,text,receipt)).toBe(true);
  clearDraft(key);
  expect(readDraft(key)?.streamReceipt).toMatchObject({phase:'unknown',edited:true});
  expect(readDraft(key)?.text).toBe('');
  expect(finishStreamReceipt(key,receipt.id,true)).toBe(false);
  expect(readDraft(key)).toBeUndefined();
});

it.each(['age','count'] as const)('retains only the unresolved transfer authority after ordinary draft %s expiry',async expiry=>{
  vi.useFakeTimers({now:Date.UTC(2026,0,1)});
  const key=draftKey('host','codex','held'),text='owned private draft [File #1]';
  const identity={...tmuxChatTarget,agent:'codex' as const,path:'/owned/thread.jsonl',reference:false,serverInstance:null};
  const receipt=streamReceipt(identity,'a'.repeat(64),text.length,{latest:true,prompts:[],messageIds:[],queued:[]})!;
  saveDraft(key,{attachments:[{kind:'file',number:1,name:'private.txt',path:'/owned/private.txt'}]});
  expect(await beginStreamReceipt(key,text,receipt)).toBe(true);
  if(expiry==='age'){
    expect(acknowledgeStreamReceipt(key,receipt.id,receipt.sha256)?.phase).toBe('accepted');
    vi.setSystemTime(Date.UTC(2026,1,2));
  }else for(let n=0;n<51;n++){
    vi.advanceTimersByTime(1000);
    saveDraft(draftKey('host','claude',`later-${n}`),{text:`new ${n}`});
  }
  saveDraft(a,{text:'latest'});flushDrafts();
  const held={...receipt,phase:expiry==='age'?'accepted':'unknown',edited:true};
  expect(readDraft(key)).toEqual({text:'',attachments:[],streamReceipt:held});
  expect(raw()[key]).toMatchObject({text:'',attachments:[],streamReceipt:held});
  expect(JSON.stringify(raw()[key])).not.toContain('/owned/private.txt');
  if(expiry==='count')expect(Object.values(raw()).filter(row=>row.text)).toHaveLength(50);
  expect(await beginStreamReceipt(key,'different',receipt)).toBe(false);
  saveDraft(key,{text:'my next draft'});flushDrafts();
  expect(finishStreamReceipt(key,receipt.id,true)).toBe(false);
  expect(readDraft(key)).toEqual({text:'my next draft',attachments:[]});
});

it('retains a fail-closed marker rather than granting Send when an invalid receipt becomes old',()=>{
  vi.useFakeTimers({now:Date.UTC(2026,1,2)});
  localStorage.setItem(storageKey,JSON.stringify({[a]:{text:'private old text',attachments:[],at:Date.UTC(2026,0,1),streamReceipt:{invalid:true}}}));
  saveDraft(draftKey('host','claude','other'),{text:'new'});flushDrafts();
  expect(readDraft(a)).toEqual({text:'',attachments:[],streamReceipt:{phase:'unverified'}});
  expect(raw()[a]).toMatchObject({text:'',attachments:[],streamReceipt:{phase:'unverified'}});
  clearDraft(a);
  expect(readDraft(a)?.streamReceipt).toEqual({phase:'unverified'});
});

it('does not resurrect expired private text from the memory fallback when storage reads fail',async()=>{
  vi.useFakeTimers({now:Date.UTC(2026,0,1)});
  const identity={...tmuxChatTarget,agent:'codex' as const,path:'/owned/thread.jsonl',reference:false,serverInstance:null};
  const receipt=streamReceipt(identity,'a'.repeat(64),12,{latest:true,prompts:[],messageIds:[],queued:[]})!;
  expect(await beginStreamReceipt(a,'private text',receipt)).toBe(true);
  vi.setSystemTime(Date.UTC(2026,1,2));
  const failed=vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new DOMException('denied','SecurityError');});
  try{saveDraft(draftKey('host','claude','other'),{text:'new'});flushDrafts();}
  finally{failed.mockRestore();}
  expect(raw()[a]).toMatchObject({text:'',attachments:[],streamReceipt:{...receipt,edited:true}});
});
