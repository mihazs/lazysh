import {useEffect,useSyncExternalStore} from 'react';
import {composerTokenText,type ComposerAttachment} from './composerTokens';
import {openObjectStore} from './indexedDbOpen';
import {parseStreamReceipt,type StreamReceipt,type StoredStreamReceipt} from './agentStreamReceipt';

/** An uploaded file a draft refers to; the preview image is not stored. */
export type DraftAttachment=Omit<ComposerAttachment,'preview'>;
export type Draft=Readonly<{text:string;attachments:readonly DraftAttachment[];streamReceipt?:StoredStreamReceipt}>;
/** `heldFor`: the draft that already had text when this one could not move onto it, so that conversation still reaches this text after the app closed. */
type Stored=Draft&Readonly<{at:number;heldFor?:string}>;

/** Unsent Agent composer drafts on this device, one per conversation (host, agent, the agent's own session). */
const storageKey='lazysh.agentDrafts.v1';
const databaseName='lazysh-agent-drafts-v1';
const storeName='drafts';
const maxDrafts=50;
const maxAge=30*24*60*60*1000;
const maxAttachments=64;
const delay=300;
/** Preview images of this run's uploads by host path: never stored, kept while a draft refers to the file so that both composers show it. */
const previews=new Map<string,Blob>();

/** Last durable snapshot, also used if legacy storage throws. */
let memory:Record<string,Stored>={};
/** Writes not yet in storage, including refused writes; null removes the draft. */
const pending=new Map<string,Stored|null>();
let timer:ReturnType<typeof setTimeout>|undefined;
let storageFailed=false;
let database:IDBDatabase|undefined;
let hydration:'loading'|'ready'|'failed'=typeof indexedDB==='undefined'?'ready':'loading';
let opening:Promise<void>|undefined;
let writing:Promise<boolean>=Promise.resolve(true);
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

/** Expiring the private text must not grant a second send of an unresolved transfer. */
function heldMetadata(at:number,receipt:StoredStreamReceipt|undefined):Stored|undefined {
  if(receipt)return {text:'',attachments:[],at,streamReceipt:receipt.phase==='unverified'?receipt:{...receipt,edited:true}};
}

/** Which transfer a stored draft is held by: its receipt id, 'unverified' for unreadable evidence, null for none. */
function receiptRef(value:unknown):string|null {
  const receipt=parseStreamReceipt((value as {streamReceipt?:unknown}|null|undefined)?.streamReceipt);
  return receipt?receipt.phase==='unverified'?'unverified':receipt.id:null;
}

function entry(value:unknown):Stored|undefined {
  if(!value || typeof value!=='object')return undefined;
  const row=value as Record<string,unknown>;
  const receipt=parseStreamReceipt(row.streamReceipt);
  const at=typeof row.at==='number'&&Number.isFinite(row.at)?row.at:0;
  if(typeof row.text!=='string' || Date.now()-at>maxAge || at===0)return heldMetadata(at,receipt);
  const raw=Array.isArray(row.attachments)?row.attachments.slice(0,maxAttachments):null;
  const attachments=(raw??[]).filter(validAttachment).map(({kind,number,name,path})=>({kind,number,name,path}));
  // A token whose file record is lost would reach the agent as literal text, so it goes whole.
  const intact=raw!==null && attachments.length===raw.length;
  const kept=intact?row.text:row.text.replace(/\[(?:Image|File) #\d+\]/g,token=>attachments.some(attachment=>composerTokenText(attachment)===token)?token:'');
  const streamReceipt=receipt&&receipt.phase!=='unverified'&&!intact?{...receipt,edited:true}:receipt;
  return kept || attachments.length || streamReceipt ? {text:kept,attachments,at,...streamReceipt&&{streamReceipt},...str(row.heldFor)&&{heldFor:row.heldFor as string}} : undefined;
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
  try {return legacy(localStorage.getItem(storageKey));} catch {return validated(memory);}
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
        const state=request.result as Record<string,unknown>|undefined;
        for(const {key,row,base} of rows.result as {key:string;row:unknown;base?:string|null}[]){
          // A write staged against another receipt than the saved one (a stale display) must not replace it.
          if(base!==undefined&&![base,receiptRef(row)].includes(receiptRef(state?.[key])))continue;
          const saved=row===null?null:entry(row);if(saved!==undefined)staged.set(key,saved);
        }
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
    for(const [key,row] of fresh){store.put({key,row,base:receiptRef(memory[key])},stagedPrefix+key);staging.set(key,row);}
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
      // A held source that has since been sent, emptied or expired holds no editor after a reload.
      for(const [to,from] of moves)if(!current(from))place(to);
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

/** A reviewed launch's unsent first prompt: held under the launch's own id until the launch names its new pane, then under that pane until the pane's own fresh agent claims it. `owner` names the host and the tmux server. */
export const launchDraftKey=(owner:string,agent:string,id:string)=>JSON.stringify(['initial-launch',owner,agent,id]);
export const paneDraftKey=(owner:string,agent:string,pane:string)=>JSON.stringify(['initial-pane',owner,agent,pane]);
/** A managed Herdr launch names its one runtime by the pane it made and the terminal Herdr reported there. */
export const herdrRuntimeId=(paneId:string,terminalId:string)=>JSON.stringify([paneId,terminalId]);

/** Unclaimed first prompts of this owner, so a launch that failed or lost its reply never strands the text. */
export function pendingInitialDrafts(owner:string) {
  return Object.keys(database?memory:load()).flatMap(key=>{
    try {
      const [kind,host,agent]=JSON.parse(key) as unknown[];
      const row=current(key);
      return (kind==='initial-launch'||kind==='initial-pane')&&host===owner&&(agent==='claude'||agent==='codex')&&row?.text&&!row.streamReceipt?[{key,agent,text:row.text}]:[];
    } catch {return [];}
  });
}

/** Commits the text before anything launches: false when storage refused it, with nothing kept. */
export async function saveInitialDraft(key:string,text:string):Promise<boolean> {
  await hydrateDrafts();
  if(hydration!=='ready')return false;
  saveDraft(key,{text});
  if(await flushDrafts()&&current(key)?.text===text)return true;
  clearDraft(key);return false;
}

export function readDraft(key:string):Draft|undefined {
  const row=current(key);
  if(!row)return;
  const attachments=row.attachments.map((file):ComposerAttachment=>{const preview=previews.get(file.path);return preview?{...file,preview}:file;});
  return {text:row.text,attachments,...row.streamReceipt&&{streamReceipt:row.streamReceipt}};
}

/** Updates the given parts of a draft; storage is written shortly after, and at once when the page is hidden. */
export function saveDraft(key:string,patch:Partial<Draft>&{heldFor?:string}) {
  const base=current(key);
  const existing=base?.streamReceipt;
  const streamReceipt=Object.hasOwn(patch,'streamReceipt')?patch.streamReceipt:existing && existing.phase!=='unverified'?{...existing,edited:true}:existing;
  const next={text:base?.text??'',attachments:base?.attachments??[],...patch,streamReceipt};
  // A held draft that was emptied while open and typed into again is still held.
  const heldFor=patch.heldFor??base?.heldFor??[...moves].find(([to,from])=>from===key&&to!==key)?.[0];
  for(const file of next.attachments as readonly ComposerAttachment[])if(file.preview)previews.set(file.path,file.preview);
  for(const {path} of base?.attachments??[])if(!next.attachments.some(file=>file.path===path))previews.delete(path);
  pending.set(key,next.text || next.attachments.length || streamReceipt ? {text:next.text,attachments:next.attachments.map(({kind,number,name,path})=>({kind,number,name,path})),...streamReceipt&&{streamReceipt},...heldFor&&{heldFor},at:Date.now()} : null);
  clearTimeout(timer);timer=setTimeout(flushDrafts,delay);
  if(database&&existing)void flushDrafts();
}

/** Moves still running or refused, by destination: that conversation's editor stays on the source. Kept per tab, so a reload shows the same text. */
const movesKey='lazysh.agentDraftMoves.v1';
function savedMoves():[string,string][] {
  try {
    const saved:unknown=JSON.parse(sessionStorage.getItem(movesKey)??'[]');
    return Array.isArray(saved)?saved.filter((pair):pair is [string,string]=>Array.isArray(pair)&&pair.length===2&&pair.every(str)):[];
  }catch {return [];}
}
const moves=new Map(savedMoves()),running=new Set<string>();
/** The editor of `to` stays on `from`; without `from` it shows its own draft. */
function place(to:string,from?:string) {
  if(from===undefined)moves.delete(to);else moves.set(to,from);
  try {sessionStorage.setItem(movesKey,JSON.stringify([...moves]));} catch {/* This page still holds the place. */}
}
/** Where the editor of `key` reads and writes now, and whether a move into `key` is still running. */
export function useDraftPlace(key:string) {
  const stored=useSyncExternalStore(subscribe,()=>moves.get(key)??key,()=>key);
  return {stored,moving:useSyncExternalStore(subscribe,()=>running.has(key),()=>false)};
}

const content=(row:Stored|null|undefined)=>JSON.stringify(row&&[row.text,row.attachments,row.streamReceipt]);

/** One transaction moves the saved source, only while it is what this display last saw and the destination is still empty. */
function move(db:IDBDatabase,from:string,to:string,change:(row:Stored)=>Stored) {
  if(moves.has(to))return;
  place(to,from);running.add(to);
  writing=writing.then(async()=>{
    let used:Stored|null|undefined,moved=false;
    try {
      memory=await updateDatabase(db,(saved,staged)=>{
        const all=merged(validated(saved),staged);
        used=pending.has(from)?pending.get(from):all[from];
        moved=!!used&&!all[to]&&!pending.has(to)&&content(all[from])===content(memory[from]);
        if(moved){all[to]=change(used!);delete all[from];}
        else if(all[from]&&!all[from].streamReceipt)all[from]={...all[from],heldFor:to};
        return all;
      });
      setStorageFailed(false);
    }catch{moved=false;setStorageFailed(true);}
    running.delete(to);
    if(moved){
      // What was typed while the transaction committed follows the draft.
      const later=pending.get(from);
      if(later!==undefined&&later!==used)pending.set(to,later&&change(later));
      pending.delete(from);place(to);
      if(pending.has(to))void flushDrafts();
    }else if(!current(from))place(to);
    listeners.forEach(listener=>listener());
    return !storageFailed;
  });
}

/** True when moved at once (legacy storage); with a database the move runs as one transaction and may be refused. */
function transfer(from:string,to:string,change:(row:Draft)=>Draft) {
  if(database){move(database,from,to,row=>({...change(row),heldFor:undefined,at:Date.now()}));return false;}
  saveDraft(to,change(readDraft(from)!));
  saveDraft(from,{text:'',attachments:[],streamReceipt:undefined});flushDrafts();
  return true;
}

/** A fresh pane's unsent draft becomes the draft of the conversation its agent then reported: moved once, never over a draft that conversation already has, and never a sent one. */
export function adoptDraft(from:string,to:string) {
  const held=readDraft(from);
  if(!held || held.streamReceipt || (!held.text && !held.attachments.length))return false;
  if(readDraft(to)){
    if(current(from)!.heldFor!==to){saveDraft(from,{heldFor:to});void flushDrafts();}
    return false;
  }
  return transfer(from,to,row=>row);
}

/** The other unsent draft of the conversation `to`: one held for it, or its own while the editor is on a held one. */
export function useOtherDraft(to:string,shown:string) {
  return useSyncExternalStore(subscribe,()=>{
    const keys=shown===to?[...Object.keys(database?memory:load()),...pending.keys()].filter(key=>current(key)?.heldFor===to):[to];
    return keys.find(key=>{const row=current(key);return !!row&&(!!row.text||!!row.attachments.length);});
  },()=>undefined);
}
/** Puts the editor of `to` on `key`. The entry stays when that is `to` itself, so a refused move is not tried again. */
export function showDraft(to:string,key:string) {
  place(to,key);listeners.forEach(listener=>listener());
}
export function discardDraft(key:string) {
  clearDraft(key);listeners.forEach(listener=>listener());
}

/** A conversation that already has a draft cannot take the reporting editor's unsent one: that editor stays on its own text instead of showing the other. */
export function holdDraft(from:string,to:string) {
  const held=readDraft(from);
  if(database&&held&&!held.streamReceipt&&readDraft(to))place(to,from);
}

/** A fresh runtime names its draft by its pane and process: a tmux pane by its process id, a managed Herdr runtime by the terminal Herdr reported for it. */
export const freshName=(runtime:{paneId:string;panePid?:number;terminalId?:string})=>`fresh:${runtime.paneId}:${runtime.panePid??runtime.terminalId}`;

/** The first prompt a fresh runtime already committed follows the draft to the conversation that same runtime reported: its receipt names that
 * conversation's source from then on, so only that conversation's new exact prompt settles it. Never over a draft the conversation already has. */
export function adoptFreshReceipt(from:string,to:string,source:{path:string;reference:boolean}) {
  const held=readDraft(from),receipt=held?.streamReceipt;
  if(!held || !receipt || receipt.phase==='unverified' || readDraft(to))return false;
  return transfer(from,to,row=>{
    const kept=row.streamReceipt;
    return kept&&kept.phase!=='unverified'?{...row,streamReceipt:{...kept,identity:{...kept.identity,...source}}}:row;
  });
}

/** An emptied draft cannot discard unresolved transfer authority. */
export function clearDraft(key:string) {
  saveDraft(key,{text:'',attachments:[]});flushDrafts();
}

/** Persist before final dispatch. A quota refusal cancels staging instead of risking an unprotected commit. */
export async function beginStreamReceipt(key:string,text:string,receipt:StreamReceipt):Promise<boolean> {
  if(current(key)?.streamReceipt)return false;
  saveDraft(key,{text,streamReceipt:receipt});
  if(await flushDrafts()){
    const persisted=current(key);
    if(persisted?.text===text&&persisted.streamReceipt?.phase==='unknown'&&persisted.streamReceipt.id===receipt.id)return true;
  }
  const currentReceipt=current(key)?.streamReceipt;
  if(currentReceipt?.phase!=='unverified'&&currentReceipt?.id===receipt.id){saveDraft(key,{streamReceipt:undefined});void flushDrafts();}
  return false;
}
export function acknowledgeStreamReceipt(key:string,id:string,sha256:string):StoredStreamReceipt|undefined {
  const receipt=current(key)?.streamReceipt;
  if(!receipt || receipt.phase==='unverified' || receipt.id!==id || receipt.sha256!==sha256)return receipt;
  const accepted={...receipt,phase:'accepted'} as const;
  saveDraft(key,{streamReceipt:accepted});flushDrafts();
  return accepted;
}
/** Clear only this receipt; text changed after commit belongs to the person, not this transfer. */
export function finishStreamReceipt(key:string,id:string,clearUnchanged=false):boolean|undefined {
  const receipt=current(key)?.streamReceipt;
  if(!receipt || receipt.phase==='unverified' || receipt.id!==id)return;
  const clear=clearUnchanged&&!receipt.edited;
  saveDraft(key,{streamReceipt:undefined,...clear&&{text:'',attachments:[]}});
  flushDrafts();
  return clear;
}

function retainedDrafts(all:Record<string,Stored>) {
  let slots=maxDrafts;
  for(const [key,row] of Object.entries(all).sort(([,a],[,b])=>a.at-b.at).reverse()){
    if((row.text||row.attachments.length)&&slots>0){slots--;continue;}
    const hold=heldMetadata(row.at,row.streamReceipt);
    if(hold)all[key]=hold;else delete all[key];
  }
  return all;
}
function merged(all:Record<string,Stored>,changes:ReadonlyMap<string,Stored|null>) {
  for(const [key,row] of changes){
    const kept=entry(row),heldFor=all[key]?.heldFor;
    // A write made before the move was refused does not know the mark.
    if(kept)all[key]=heldFor?{...kept,heldFor}:kept;else delete all[key];
  }
  return retainedDrafts(all);
}

export function flushDrafts():boolean|Promise<boolean> {
  clearTimeout(timer);
  if(!pending.size)return running.size?writing:!storageFailed;
  if(hydration!=='ready')return false;
  if(database){
    const db=database;
    stage(db,pending);
    writing=writing.then(async()=>{
      if(!pending.size)return !storageFailed;
      const changes=new Map(pending);
      try {
        memory=await updateDatabase(db,(saved,staged)=>{
          const all=validated(saved);
          // A different display may have written a receipt while we were editing. Never replace it.
          for(const key of changes.keys()){
            if(JSON.stringify(all[key]?.streamReceipt)!==JSON.stringify(entry(memory[key])?.streamReceipt))throw new Error('Draft receipt changed');
          }
          return merged(all,new Map([...staged,...changes]));
        });
      }catch{setStorageFailed(true);return false;}
      for(const [key,row] of changes)if(pending.get(key)===row)pending.delete(key);
      setStorageFailed(false);return true;
    });
    return writing;
  }
  memory=merged(load(),pending);
  try{localStorage.setItem(storageKey,JSON.stringify(memory));}
  catch{setStorageFailed(true);return false;}
  pending.clear();setStorageFailed(false);return true;
}

// A mobile OS may end the app right after it goes to the background, so what was typed last is written then.
if(typeof window!=='undefined') {
  window.addEventListener('pagehide',flushDrafts);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushDrafts();});
}
