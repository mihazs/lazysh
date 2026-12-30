import {parseReports} from './agentReports';
import {attachedPaneServer,herdrPaneOf,rexBlockOf,validPaneIdentity,zellijPane} from './agentPaneIdentity';

const hostKinds = ['host_restarted','multiplexer_failed'] as const;
const tapKinds = ['needs_attention','done',...hostKinds] as const;
export type PushTap = {eventId:string;accountId:string;sourceId:string;kind:typeof tapKinds[number]};
export type PushTapSession = {id:string;hostId:string;connected:boolean;attached?:{kind:string;name?:string;tmuxServer?:string}};
export type PushTapOpen = {sessionId:string;paneId:string|null;paneServer:string|null;waiting:boolean;openTerminal:true;fallback?:true};
type Owner = {agent:string;sessionId:string;paneId:string|null;paneServer:string|null};
type Invoke = (command:string,args:Record<string,unknown>)=>Promise<unknown>;
const uuid=/^(?!00000000-0000-0000-0000-000000000000$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text=(value:unknown,limit:number):value is string=>typeof value==='string' && value.length>0 && value.length<=limit && !/[\x00-\x1f\x7f-\x9f]/.test(value);

/** Native state admits only a verified, unexpired, single-use receipt. Validate again at IPC. */
export function parsePushTap(value:unknown):PushTap|undefined {
  if(!value || typeof value!=='object')return;
  const row=value as Record<string,unknown>;
  if(Object.keys(row).sort().join(',')!=='accountId,eventId,kind,sourceId' || typeof row.eventId!=='string' || !uuid.test(row.eventId) || typeof row.accountId!=='string' || !uuid.test(row.accountId)
    || typeof row.sourceId!=='string' || !uuid.test(row.sourceId) || !(tapKinds as readonly unknown[]).includes(row.kind))return;
  return {eventId:row.eventId,accountId:row.accountId,sourceId:row.sourceId,kind:row.kind as PushTap['kind']};
}
function owner(value:unknown):Owner|undefined {
  if(!value || typeof value!=='object')return;
  const row=value as Record<string,unknown>;
  if(!text(row.agent,80) || !text(row.sessionId,4096) || !(row.paneId===null || (text(row.paneId,256) && validPaneIdentity(row.paneId)))
    || !(row.paneServer===null || text(row.paneServer,256)))return;
  return row as Owner;
}
function matchesPane(session:PushTapSession,record:Owner):boolean {
  const attached=session.attached;
  if(!attached || !record.paneId)return false;
  if(/^%\d{1,10}$/.test(record.paneId))return record.paneServer===attachedPaneServer(attached);
  const zellij=zellijPane(record.paneId);
  if(zellij)return attached.kind==='zellij' && attached.name===zellij.session;
  const block=rexBlockOf(record.paneId);
  if(block)return attached.kind==='rex' && attached.name===block;
  const herdr=herdrPaneOf(record.paneId);
  return !!herdr && attached.kind==='herdr' && attached.name===herdr.session;
}

/** Resolve against each authenticated connected host. Fail closed if any owner is ambiguous or unreachable. */
export async function resolvePushTap(tap:PushTap,sessions:readonly PushTapSession[],invoke:Invoke,current:()=>boolean):Promise<PushTapOpen|undefined> {
  const groups=new Map<string,PushTapSession[]>();
  for(const session of sessions)if(session.connected)groups.set(session.hostId,[...groups.get(session.hostId)??[],session]);
  const sources=[...groups.values()];
  if(sources.length>32)return;
  const replies=await Promise.allSettled(sources.map(async group=>{
    for(const session of group) {
      try { return {group,value:await invoke('agent_relay_resolve',{
        sessionId:session.id,eventId:tap.eventId,accountId:tap.accountId,sourceId:tap.sourceId,
      })}; } catch { if(!current())throw new Error('Access changed'); }
    }
    throw new Error('Host unavailable');
  }));
  if(!current() || replies.some(result=>result.status==='rejected'))return;
  const found=replies.flatMap(result=>result.status==='fulfilled' && result.value.value!==null ? [result.value] : []);
  if(found.length!==1)return;
  const record=owner(found[0].value);
  if(!record)return;
  const group=found[0].group;
  // A host event names no pane, so any of that host's open connections will do.
  const fallback=():PushTapOpen|undefined=>group.length===1 || (hostKinds as readonly string[]).includes(tap.kind) ? {sessionId:group[0].id,paneId:null,paneServer:null,waiting:false,openTerminal:true,fallback:true} : undefined;
  const candidates=group.filter(session=>matchesPane(session,record));
  if(candidates.length!==1)return fallback();
  const session=candidates[0];
  let reports;
  try { reports=parseReports(await invoke('agent_snapshot',{sessionId:session.id})); } catch { return current() ? fallback() : undefined; }
  if(!current())return;
  const matches=reports.filter(row=>row.agent===record.agent && row.sessionId===record.sessionId && row.paneId===record.paneId
    && (row.paneServer ?? null)===record.paneServer && row.summary!=='Session ended');
  if(matches.length!==1)return fallback();
  return {sessionId:session.id,paneId:record.paneId,paneServer:record.paneServer,
    waiting:tap.kind==='needs_attention' && matches[0].state==='needs_attention' && !rexBlockOf(record.paneId),openTerminal:true};
}
