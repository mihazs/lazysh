import {MAX_QUEUED_PROMPTS,promptSha256,type PromptDigests} from './agentPromptDigests';

/** Only the exact bound runtime and conversation source may settle a retained transfer. */
type ManagedRuntime=Readonly<{workspace:string;tab:string;pane:string;terminal:string;runtimeGeneration:string;promptRuntime:string}>;
type TmuxRuntime=Readonly<{generation:string;sessionId:string;windowId:string;paneId:string;serverInstance:string|null;herdr?:never}>;
export type StreamIdentity=Readonly<{path:string;reference:boolean}&({agent:'claude'|'codex'|'gemini'|'grok-acp';transcriptSessionId?:never}|{agent:'opencode';transcriptSessionId:string})>&(TmuxRuntime|Readonly<{herdr:ManagedRuntime;serverInstance?:never}>);
export type StreamReceipt=Readonly<{
  id:string;phase:'unknown'|'accepted';sha256:string;provided:number;identity:StreamIdentity;
  /** False means no verified latest window at commit; null means a verified empty window. */
  frontier:string|null|false;beforeQueued:number|null;edited:boolean;
}>;
/** Malformed persisted evidence is not authority to settle or resend. Keep the draft blocked. */
export type StoredStreamReceipt=StreamReceipt|Readonly<{phase:'unverified'}>;
const unverified={phase:'unverified'} as const;
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:undefined;
const keys=(row:Record<string,unknown>,expected:readonly string[])=>Object.keys(row).length===expected.length && expected.every(key=>Object.hasOwn(row,key));
const text=(value:unknown,max:number):value is string=>typeof value==='string' && !!value && value.length<=max && !/[\x00-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(value);
const integer=(value:unknown):value is number=>typeof value==='number' && Number.isSafeInteger(value) && value>=0;
const uuid=(value:unknown):value is string=>typeof value==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
function identity(value:unknown):StreamIdentity|undefined {
  const row=object(value);
  if(!row || !['claude','codex','opencode','gemini','grok-acp'].includes(row.agent as string) || !text(row.path,4096) || typeof row.reference!=='boolean')return;
  if(Object.hasOwn(row,'herdr')){
    if(row.agent!=='claude'&&row.agent!=='codex')return;
    const target=object(row.herdr);
    if(!keys(row,['agent','path','reference','herdr'])||!target||!keys(target,['workspace','tab','pane','terminal','runtimeGeneration','promptRuntime']))return;
    for(const key of ['workspace','tab','pane','terminal']){
      const id=target[key];if(!text(id,128)||new TextEncoder().encode(id).length>128)return;
    }
    if(typeof target.runtimeGeneration!=='string'||! /^[1-9][0-9]{0,19}$/.test(target.runtimeGeneration)||BigInt(target.runtimeGeneration)>0xffffffffffffffffn||!promptSha256(target.promptRuntime))return;
    return row as StreamIdentity;
  }
  const base=['agent','path','reference','generation','sessionId','windowId','paneId','serverInstance'];
  if(row.agent==='opencode'?!keys(row,[...base,'transcriptSessionId'])||!text(row.transcriptSessionId,256):!keys(row,base))return;
  if(!uuid(row.generation)
    || typeof row.sessionId!=='string' || !/^\$\d{1,22}$/.test(row.sessionId) || typeof row.windowId!=='string' || !/^@\d{1,22}$/.test(row.windowId)
    || typeof row.paneId!=='string' || !/^%\d{1,22}$/.test(row.paneId) || (row.serverInstance!==null&&!promptSha256(row.serverInstance)))return;
  return row as StreamIdentity;
}
export function parseStreamReceipt(value:unknown):StoredStreamReceipt|undefined {
  if(value===undefined)return;
  const row=object(value);
  if(!row || !keys(row,['id','phase','sha256','provided','identity','frontier','beforeQueued','edited']))return unverified;
  if(!uuid(row.id) || (row.phase!=='unknown'&&row.phase!=='accepted') || !promptSha256(row.sha256) || !integer(row.provided) || row.provided===0
    || !identity(row.identity) || (row.frontier!==null&&row.frontier!==false&&!text(row.frontier,4096))
    || (row.beforeQueued!==null&&(!integer(row.beforeQueued)||row.beforeQueued>=MAX_QUEUED_PROMPTS)) || (row.frontier===false&&row.beforeQueued!==null) || typeof row.edited!=='boolean')return unverified;
  return row as StreamReceipt;
}
const queueKnown=(window:PromptDigests,count:number)=>count<MAX_QUEUED_PROMPTS&&count===window.queued.length;
const matches=(values:readonly string[],sha256:string)=>values.filter(value=>value===sha256).length;
export function streamReceipt(identity:StreamIdentity,sha256:string,provided:number,baseline:PromptDigests,queueCount=baseline.queued.length):StreamReceipt|undefined {
  const receipt:StreamReceipt={id:crypto.randomUUID(),phase:'unknown',sha256,provided,identity,
    frontier:baseline.latest?baseline.messageIds.at(-1)??null:false,
    beforeQueued:baseline.latest&&queueKnown(baseline,queueCount)?matches(baseline.queued,sha256):null,edited:false};
  const parsed=parseStreamReceipt(receipt);
  return parsed?.phase==='unknown'?parsed:undefined;
}
/** A display generation is connection-local. Managed prompts require their exact process and boot fingerprint; tmux reconnects require stable server identity. */
function sameRuntime(original:StreamIdentity,current:StreamIdentity):boolean {
  if(original.agent!==current.agent || original.transcriptSessionId!==current.transcriptSessionId || original.path!==current.path || original.reference!==current.reference)return false;
  const one=original.herdr,two=current.herdr;
  if(one||two){
    if(!one||!two)return false;
    return one.workspace===two.workspace&&one.tab===two.tab&&one.pane===two.pane&&one.terminal===two.terminal
      &&one.runtimeGeneration===two.runtimeGeneration&&one.promptRuntime===two.promptRuntime;
  }
  return original.sessionId===current.sessionId && original.windowId===current.windowId && original.paneId===current.paneId
    && (original.generation===current.generation
      ? !original.serverInstance || !current.serverInstance || original.serverInstance===current.serverInstance
      : original.serverInstance!==null && original.serverInstance===current.serverInstance);
}
export function streamRuntimeMatches(receipt:StoredStreamReceipt|undefined,current:StreamIdentity|undefined):boolean {
  return !!receipt && receipt.phase!=='unverified' && !!current && sameRuntime(receipt.identity,current);
}
export function streamSettled(receipt:StoredStreamReceipt|undefined,current:StreamIdentity|undefined,latest:PromptDigests,queueCount=latest.queued.length):boolean {
  if(!receipt || receipt.phase==='unverified' || !streamRuntimeMatches(receipt,current) || !latest.latest || receipt.frontier===false)return false;
  const after=receipt.frontier===null?-1:latest.messageIds.indexOf(receipt.frontier);
  if(receipt.frontier!==null && after<0)return false;
  if(new Set(latest.messageIds).size!==latest.messageIds.length)return false;
  return latest.prompts.some(prompt=>prompt.sha256===receipt.sha256 && latest.messageIds.indexOf(prompt.id)>after)
    || queueKnown(latest,queueCount)&&matches(latest.queued,receipt.sha256)>(receipt.beforeQueued??Infinity);
}
