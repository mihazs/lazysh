import {useSyncExternalStore} from 'react';
import {composerTokenText,type ComposerAttachment} from './composerTokens';

/** An uploaded file a draft refers to; the preview image is not kept. */
export type DraftAttachment=Omit<ComposerAttachment,'preview'>;
export type Draft=Readonly<{text:string;attachments:readonly DraftAttachment[]}>;
type Stored=Draft&Readonly<{at:number}>;

/** Unsent Agent composer drafts on this device, one per conversation (host, agent, the agent's own session). */
const storageKey='lazysh.agentDrafts.v1';
const maxDrafts=50;
const maxAge=30*24*60*60*1000;
const maxAttachments=64;
const delay=300;

/** Mirror of the last write, read only while the storage throws. */
let memory:Record<string,Stored>={};
/** Writes not yet in storage, including refused writes; null removes the draft. */
const pending=new Map<string,Stored|null>();
let timer:ReturnType<typeof setTimeout>|undefined;
let storageFailed=false;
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

function load():Record<string,Stored> {
  let raw:string|null;
  try { raw=localStorage.getItem(storageKey); } catch { return {...memory}; }
  try {
    const value:unknown=JSON.parse(raw ?? '{}');
    if(!value || typeof value!=='object' || Array.isArray(value))return {};
    return Object.fromEntries(Object.entries(value).map(([key,row])=>[key,entry(row)] as const).filter((pair):pair is [string,Stored]=>!!pair[1]));
  } catch { return {}; }
}

const current=(key:string)=>pending.has(key) ? pending.get(key) ?? undefined : load()[key];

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

/** A sent or emptied draft is gone from storage before this returns. */
export function clearDraft(key:string) {
  pending.set(key,null);flushDrafts();
}

export function flushDrafts() {
  clearTimeout(timer);
  if(!pending.size)return;
  const all=load();
  for(const [key,row] of pending){if(row)all[key]=row;else delete all[key];}
  memory=Object.fromEntries(Object.entries(all).sort(([,a],[,b])=>a.at-b.at).slice(-maxDrafts));
  try { localStorage.setItem(storageKey,JSON.stringify(memory)); }
  catch { setStorageFailed(true);return; }
  pending.clear();setStorageFailed(false);
}

// A mobile OS may end the app right after it goes to the background, so what was typed last is written then.
if(typeof window!=='undefined') {
  window.addEventListener('pagehide',flushDrafts);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushDrafts();});
}
