import {useEffect,useSyncExternalStore} from 'react';
import {composerTokenText,type ComposerAttachment} from './composerTokens';
import {openObjectStore} from './indexedDbOpen';

/** An uploaded file a draft refers to; the preview image is not kept. */
export type DraftAttachment=Omit<ComposerAttachment,'preview'>;
export type Draft=Readonly<{text:string;attachments:readonly DraftAttachment[]}>;
type Stored=Draft&Readonly<{at:number}>;

/** Unsent Agent composer drafts on this device, one per conversation (host, agent, the agent's own session). */
const storageKey='lazysh.agentDrafts.v1';
const databaseName='lazysh-agent-drafts-v1';
const storeName='drafts';
const maxDrafts=50;
const maxAge=30*24*60*60*1000;
const maxAttachments=64;
const delay=300;

/** Last durable snapshot, also used if legacy storage throws. */
let memory:Record<string,Stored>={};
/** Writes not yet in storage, including refused writes; null removes the draft. */
const pending=new Map<string,Stored|null>();
let timer:ReturnType<typeof setTimeout>|undefined;
let storageFailed=false;
let database:IDBDatabase|undefined;
let hydration:'loading'|'ready'|'failed'=typeof indexedDB==='undefined'?'ready':'loading';
let opening:Promise<void>|undefined;
let writing=Promise.resolve();
const listeners=new Set<()=>void>();
function subscribe(listener:()=>void) {listeners.add(listener);return ()=>{listeners.delete(listener);};}
function setStorageFailed(failed:boolean) {
  if(storageFailed===failed)return;
  storageFailed=failed;listeners.forEach(listener=>listener());
}
export const useDraftStorageFailure=()=>useSyncExternalStore(subscribe,()=>storageFailed,()=>false);

const str=(value:unknown)=>typeof value==='string' && value.length>0 && value.length<=4096;
function validAttachment(value:unknown):value is DraftAttachment {
  if(!value || typeof value!=='object')return false;
  const row=value as Record<string,unknown>;
  return (row.kind==='image' || row.kind==='file') && Number.isSafeInteger(row.number) && (row.number as number)>0 && str(row.name) && str(row.path);
}

function entry(value:unknown):Stored|undefined {
  if(!value || typeof value!=='object')return undefined;
  const row=value as Record<string,unknown>;
  if(typeof row.text!=='string' || typeof row.at!=='number' || !Number.isFinite(row.at) || Date.now()-row.at>maxAge)return undefined;
  const raw=Array.isArray(row.attachments)?row.attachments.slice(0,maxAttachments):null;
  const attachments=(raw??[]).filter(validAttachment).map(({kind,number,name,path})=>({kind,number,name,path}));
  // A token whose file record is lost would reach the agent as literal text, so it goes whole.
  const intact=raw!==null && attachments.length===raw.length;
  const kept=intact?row.text:row.text.replace(/\[(?:Image|File) #\d+\]/g,token=>attachments.some(attachment=>composerTokenText(attachment)===token)?token:'');
  return kept || attachments.length ? {text:kept,attachments,at:row.at} : undefined;
}

function validated(value:unknown):Record<string,Stored> {
  if(!value || typeof value!=='object' || Array.isArray(value))return {};
  return Object.fromEntries(Object.entries(value).map(([key,row])=>[key,entry(row)] as const).filter((pair):pair is [string,Stored]=>!!pair[1]));
}

function legacy(raw:string|null):Record<string,Stored> {
  try {return validated(JSON.parse(raw??'{}'));} catch {return {};}
}

function load():Record<string,Stored> {
  if(database)return memory;
  try {return legacy(localStorage.getItem(storageKey));} catch {return {...memory};}
}

const openDatabase=()=>openObjectStore(databaseName,storeName,'Draft database blocked');

type Staged=ReadonlyMap<string,Stored|null>;
const stagedPrefix='staged:';
/** What was last staged per draft, so a repeated flush does not copy a large draft again. */
const staging=new Map<string,Stored|null>();
const stagedRange=()=>IDBKeyRange.bound(stagedPrefix,stagedPrefix+'\uffff');

/** Reads the saved state and every staged write, lets `update` build the next state, and removes what it merged. */
function updateDatabase(db:IDBDatabase,update:(saved:unknown,staged:Staged)=>Record<string,Stored>):Promise<Record<string,Stored>> {
  return new Promise((resolve,reject)=>{
    const transaction=db.transaction(storeName,'readwrite'),store=transaction.objectStore(storeName),rows=store.getAll(stagedRange()),request=store.get('state');
    let next:Record<string,Stored>;
    transaction.onabort=()=>reject(transaction.error??new Error('Draft database transaction aborted'));
    transaction.onerror=()=>reject(transaction.error);
    transaction.oncomplete=()=>resolve(next);
    request.onsuccess=()=>{
      try {
        const staged=new Map<string,Stored|null>();
        for(const {key,row} of rows.result as {key:string;row:unknown}[]){const saved=row===null?null:entry(row);if(saved!==undefined)staged.set(key,saved);}
        next=update(request.result,staged);store.put(next,'state');
        for(const key of staged.keys())store.delete(stagedPrefix+key);
        // Initiate commit while this page can still process requests.
        transaction.commit?.();
      }
      catch {transaction.abort();}
    };
  });
}

/** The page may unload before the read above is answered, so the writes are put at once; the next read of the state merges them. */
function stage(db:IDBDatabase,changes:Staged) {
  const fresh=[...changes].filter(([key,row])=>staging.get(key)!==row);
  if(!fresh.length)return;
  try {
    const transaction=db.transaction(storeName,'readwrite'),store=transaction.objectStore(storeName);
    for(const [key,row] of fresh){store.put({key,row},stagedPrefix+key);staging.set(key,row);}
    transaction.commit?.();
  }catch {/* The write below still runs. */}
}

export function hydrateDrafts() {
  if(hydration==='ready'||opening)return opening;
  hydration='loading';listeners.forEach(listener=>listener());
  opening=(async()=>{
    let db:IDBDatabase|undefined;
    try {
      db=await openDatabase();
      memory=await updateDatabase(db,(saved,staged)=>merged(saved===undefined?legacy(localStorage.getItem(storageKey)):validated(saved),staged));
      database=db;hydration='ready';
      // Keep the legacy copy until the migrated contents are durable.
      try {localStorage.removeItem(storageKey);} catch {/* Further reads use the database. */}
      if(pending.size)flushDrafts();
    }catch {db?.close();hydration='failed';}
    finally {opening=undefined;listeners.forEach(listener=>listener());}
  })();
  return opening;
}

export function useDraftHydration() {
  const state=useSyncExternalStore(subscribe,()=>hydration,()=> 'ready');
  useEffect(()=>{if(state==='loading')void hydrateDrafts();},[state]);
  return state;
}

/** A destructive rewind needs the current durable value, including writes from another display. */
export async function draftIsEmpty(key:string):Promise<boolean> {
  await hydrateDrafts();
  if(hydration!=='ready'||current(key))return false;
  const db=database;
  if(!db)return true;
  try {
    const saved=await new Promise<unknown>((resolve,reject)=>{
      const request=db.transaction(storeName).objectStore(storeName).get('state');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    return !current(key)&&!entry((saved as Record<string,unknown>|undefined)?.[key]);
  }catch {return false;}
}

const current=(key:string)=>pending.has(key) ? pending.get(key) ?? undefined : database ? entry(memory[key]) : load()[key];

export const draftKey=(host:string,agent:string,conversation:string)=>JSON.stringify([host,agent,conversation]);

export function readDraft(key:string):Draft|undefined {
  const row=current(key);
  return row && {text:row.text,attachments:row.attachments};
}

/** Updates the given parts of a draft; storage is written shortly after, and at once when the page is hidden. */
export function saveDraft(key:string,patch:Partial<Draft>) {
  const base=current(key);
  const next={text:base?.text??'',attachments:base?.attachments??[],...patch};
  pending.set(key,next.text || next.attachments.length ? {text:next.text,attachments:next.attachments.map(({kind,number,name,path})=>({kind,number,name,path})),at:Date.now()} : null);
  clearTimeout(timer);timer=setTimeout(flushDrafts,delay);
}

/** A sent or emptied draft is removed from the visible snapshot and queued for immediate persistence. */
export function clearDraft(key:string) {
  pending.set(key,null);flushDrafts();
}

function merged(all:Record<string,Stored>,changes:ReadonlyMap<string,Stored|null>) {
  for(const [key,row] of changes){if(row)all[key]=row;else delete all[key];}
  return Object.fromEntries(Object.entries(all).sort(([,a],[,b])=>a.at-b.at).slice(-maxDrafts));
}

export function flushDrafts() {
  clearTimeout(timer);
  if(!pending.size||hydration!=='ready')return;
  if(database){
    const db=database;
    stage(db,pending);
    writing=writing.then(async()=>{
      if(!pending.size)return;
      const changes=new Map(pending);
      try {memory=await updateDatabase(db,(saved,staged)=>merged(validated(saved),new Map([...staged,...changes])));}
      catch {setStorageFailed(true);return;}
      for(const [key,row] of changes)if(pending.get(key)===row)pending.delete(key);
      setStorageFailed(false);
    });
    return;
  }
  memory=merged(load(),pending);
  try { localStorage.setItem(storageKey,JSON.stringify(memory)); }
  catch { setStorageFailed(true);return; }
  pending.clear();setStorageFailed(false);
}

// A mobile OS may end the app right after it goes to the background, so what was typed last is written then.
if(typeof window!=='undefined') {
  window.addEventListener('pagehide',flushDrafts);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushDrafts();});
}
