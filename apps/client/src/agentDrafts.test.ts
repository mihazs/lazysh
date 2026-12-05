// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {clearDraft,draftKey,flushDrafts,readDraft,saveDraft} from './agentDrafts';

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
