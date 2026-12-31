import {useEffect,useState} from 'react';
import {bindProtectedInvoke,captureAccess,useAccessSnapshot} from './access';
import {parseSnapshot} from './AgentPanel';
import {attachedPaneServer,onServer,paneAgent,SESSION_ENDED} from './agentPaneIdentity';
import {conversationAgents} from './agentConversationSource';
import {draftKey} from './agentDrafts';
import {reportedSessionCounts} from './HerdrSessionDetails';
import {parseHerdrAgents} from './useHerdrNavigation';
import {subscribeHerdrEvents} from './herdrEvents';
import {parseHerdrObserved,parseTerminalSnapshot,type HerdrDestination} from './ChatTerminalInput';
import type {AgentSession} from './AgentPanel';
import type {ZellijJumpTabs} from './zellijJump';

const INTERVAL=5000;

/** The pane a terminal controls, as the host last read it. It names the pane and the provider generation it was read under, so a pane number the multiplexer reuses is a different identity.
 * It is an observation, never an authority: a write still needs a fresh guarded receipt. */
export type TerminalPaneIdentity=Readonly<{kind:'tmux';sessionId:string;server:string|undefined;generation:string;tmuxSession:string;windowId:string;paneId:string}>
  | Readonly<{kind:'herdr';sessionId:string;server:string;generation:string;workspace:string;tab:string;paneId:string;terminal:string}>
  | Readonly<{kind:'zellij';sessionId:string;server:string;generation:string;paneId:string}>;
type Found={sessionId:string;server:string|undefined;epoch:number;identity:TerminalPaneIdentity|null;agent:string|null;draft:string|null};
type Invoke=ReturnType<typeof bindProtectedInvoke>;
type Read=(invoke:Invoke,sessionId:string,server:string|undefined,hostId:string,withAgent:boolean)=>Promise<Omit<Found,'sessionId'|'server'|'epoch'>>;

const readReports=async(invoke:Invoke,sessionId:string)=>parseSnapshot(await invoke('agent_snapshot',{sessionId}));
/** The stored Agent draft of the conversation the one report in `own` names, under the key the Agent composer uses for it (the agent's own session). The Agent view binds a pane only when exactly one report names it.
 * A session that ended, or whose process is gone, no longer runs in the pane, so a reused pane id does not bring its draft back. */
function reportDraft(own:readonly AgentSession[],hostId:string):string|null {
  const [row]=own;
  const kind=own.length===1&&row.summary!==SESSION_ENDED&&!row.processGone?conversationAgents[row.agent as keyof typeof conversationAgents]:undefined;
  return kind?draftKey(hostId,kind,row.sessionId):null;
}
const readTmux:Read=async(invoke,sessionId,server,hostId,withAgent)=>{
  const reports=withAgent?await readReports(invoke,sessionId):[];
  const {destination}=parseTerminalSnapshot(await invoke('tmux_chat',{sessionId,action:{kind:'snapshot'}}));
  const own=reports.filter(row=>onServer(row,server)&&row.paneId===destination.paneId);
  return {identity:Object.freeze({kind:'tmux',sessionId,server,generation:destination.generation,tmuxSession:destination.sessionId,windowId:destination.windowId,paneId:destination.paneId}),agent:paneAgent(reports,destination.paneId,server),draft:reportDraft(own,hostId)};
};
/** The stored Agent draft of the conversation Herdr reports for the observed pane, under the key the Agent composer uses for it. Null where nothing links them: no agent session, OpenCode (the Agent view never links it),
 * a session two panes name (neither owns it) or a tree that cannot be read. */
async function herdrDraft(invoke:Invoke,sessionId:string,server:string,at:HerdrDestination,hostId:string):Promise<string|null> {
  try {
    const rows=parseHerdrAgents(await invoke('herdr_tree',{sessionId,name:server}));
    const reference=rows.find(row=>row.pane_id===at.pane&&row.terminal_id===at.terminal)?.agent_session;
    return reference&&reference.agent!=='opencode'&&reportedSessionCounts(rows).get(JSON.stringify([reference.agent,reference.value]))===1?draftKey(hostId,reference.agent,reference.value):null;
  } catch {return null;}
}
// Herdr names the display's pane under a runtime generation the host observed; with `withAgent` the conversation Herdr reports for that pane links its draft.
const readHerdr:Read=async(invoke,sessionId,server,hostId,withAgent)=>{
  const at=parseHerdrObserved(await invoke('herdr_chat',{sessionId,action:{kind:'observe'}}),server);
  if(!at||!server)throw new Error('The Herdr pane could not be verified.');
  return {identity:Object.freeze({kind:'herdr',sessionId,server,generation:at.runtimeGeneration,workspace:at.workspace,tab:at.tab,paneId:at.pane,terminal:at.terminal}),agent:null,draft:withAgent?await herdrDraft(invoke,sessionId,server,at,hostId):null};
};
const linked=async(invoke:Invoke,sessionId:string,paneId:string,hostId:string)=>({identity:null,agent:null,draft:reportDraft((await readReports(invoke,sessionId)).filter(row=>row.paneId===paneId),hostId)});
// Zellij names the focused pane only while this terminal is the one client attached. With `withAgent` the report naming that pane links its draft; without, the pane is named under the host's Zellij server processes.
const readZellij:Read=async(invoke,sessionId,name,hostId,withAgent)=>{
  if(withAgent) {
    const {clients,pane}=await invoke<ZellijJumpTabs>('zellij_jump_tabs',{sessionId,name});
    return clients===1&&pane!==undefined?linked(invoke,sessionId,`zellij:${name}:${pane}`,hostId):{identity:null,agent:null,draft:null};
  }
  const at=await invoke<{generation:string;pane:number}|null>('zellij_display_pane',{sessionId,name});
  if(!at||!name)throw new Error('The Zellij pane could not be verified.');
  return {identity:Object.freeze({kind:'zellij',sessionId,server:name,generation:at.generation,paneId:String(at.pane)}),agent:null,draft:null};
};
// A terminal New agent launched without a multiplexer has one pane for its whole life, named by its `LAZYSH_TERMINAL` identifier.
const readLaunched:Read=(invoke,sessionId,terminal,hostId)=>linked(invoke,sessionId,`lazysh:${terminal}`,hostId);
const readers={tmux:readTmux,herdr:readHerdr,zellij:readZellij,lazysh:readLaunched};
/** What a terminal shows: the multiplexer it is attached to, or the identifier New agent launched it under (`lazysh`). */
type Linked={kind:string;name?:string;tmuxServer?:string};
/** The reader of a terminal's linked draft, and the server or name it reads under; undefined where nothing links a draft. */
function draftSource(attached:Linked|undefined):{kind:keyof typeof readers;server:string|undefined}|undefined {
  if(attached?.kind==='tmux'||attached?.kind==='rmux')return {kind:'tmux',server:attachedPaneServer(attached)};
  if(attached?.kind==='herdr'||attached?.kind==='zellij'||attached?.kind==='lazysh')return {kind:attached.kind,server:attached.name};
}

/** Reads the pane `sessionId` is attached to, and optionally the agent a companion hook report records for it. Reads again on a pane focus change, recovered host tools and every few seconds,
 * clears while a read is pending, and drops a reply that a later change overtook. `undefined` until the first read. */
function usePane(kind:keyof typeof readers,sessionId:string|null,server:string|undefined,withAgent:boolean,hostId=''):Found|undefined {
  const access=useAccessSnapshot();
  const [found,setFound]=useState<Found|null>(null);
  useEffect(()=>{
    if(sessionId===null)return;
    const lease=captureAccess();
    const invoke=bindProtectedInvoke(lease);
    let live=true,flight=false,pending=false,revision=0;
    const read=async()=>{
      if(!live||flight||document.hidden||!lease.current())return;
      flight=true;
      const requested=revision;
      let seen:Awaited<ReturnType<Read>>={identity:null,agent:null,draft:null};
      try {
        seen=await readers[kind](invoke,sessionId,server,hostId,withAgent);
      } catch { /* An old companion or a pane that cannot be read means nothing is known, so the default account shows. */ }
      finally {flight=false;}
      if(live&&lease.current()&&requested===revision)setFound({sessionId,server,epoch:access.epoch,...seen});
      if(pending){pending=false;void read();}
    };
    const stale=()=>{
      if(!lease.current())return;
      revision++;
      setFound(null);
      if(flight)pending=true;else void read();
    };
    const invalidate=(event:Event)=>{if((event as CustomEvent<unknown>).detail===sessionId)stale();};
    // A switch made inside Herdr or Zellij is announced only by its event stream (Herdr's is shared with the tree views).
    const unfollow=(kind==='herdr'||kind==='zellij')&&server?subscribeHerdrEvents({sessionId,server,lease,invoke,zellij:kind==='zellij'},event=>{if(event.type==='changed')stale();},()=>{}):undefined;
    void read();
    const timer=setInterval(()=>void read(),INTERVAL);
    window.addEventListener('lazysh-host-tools-restored',invalidate);
    window.addEventListener('lazysh-pane-focus-changed',invalidate);
    return()=>{
      live=false;clearInterval(timer);unfollow?.();
      window.removeEventListener('lazysh-host-tools-restored',invalidate);
      window.removeEventListener('lazysh-pane-focus-changed',invalidate);
    };
  },[kind,sessionId,server,withAgent,hostId,access.epoch]);
  return found?.sessionId===sessionId&&found.server===server&&found.epoch===access.epoch?found:undefined;
}
export const useTmuxPane=(sessionId:string|null,server:string|undefined,withAgent:boolean,hostId='')=>usePane('tmux',sessionId,server,withAgent,hostId);

/** The verified pane a terminal controls, independent of the Agent view: null when the terminal is in no multiplexer or the pane cannot be read, undefined until the first read and again while a pane change is being re-read.
 * RMUX is read like tmux. A change made by an action lazysh runs in Herdr or Zellij shows at once, as does one the Herdr or Zellij event stream announces; without that stream (an older companion, or Zellij before 0.46.0) a change made inside the multiplexer shows on the next periodic read. */
export function useTerminalPaneIdentity(sessionId:string|null,attached:{kind:string;name?:string;tmuxServer?:string}|undefined,enabled:boolean):TerminalPaneIdentity|null|undefined {
  const kind=attached?.kind==='herdr'||attached?.kind==='zellij'?attached.kind:attached?.kind==='tmux'||attached?.kind==='rmux'?'tmux':undefined;
  const found=usePane(kind??'tmux',enabled&&kind?sessionId:null,kind==='tmux'?attachedPaneServer(attached):attached?.name,false);
  return kind?found&&found.identity:null;
}

/** The stored Agent draft the terminal's composer shares: the conversation its pane runs, under the key the Agent composer uses for it.
 * A key while the pane and its one reported conversation are verified (tmux, RMUX, Zellij and a launched terminal through the hook report, Herdr through the session Herdr reports for the pane); null where nothing links them
 * (no multiplexer or launch identifier, no or several conversations, a Zellij session with several clients, an unreadable pane), so the draft stays the terminal's own; undefined until the first read and again while a pane change
 * is re-read, when no draft may be shown or sent. */
export function useTerminalDraftOwner(sessionId:string|null,hostId:string,attached:Linked|undefined,enabled:boolean):string|null|undefined {
  const source=draftSource(attached);
  const found=usePane(source?.kind??'tmux',enabled&&source?sessionId:null,source?.server,true,hostId);
  return source?found&&found.draft:null;
}

/** Reads the draft owner once more, for a send: a pane switched inside the multiplexer is not announced, so the composer can be a read behind. Rejects when the pane cannot be verified. */
export async function readDraftOwner(sessionId:string,hostId:string,attached:Linked|undefined):Promise<string|null> {
  const source=draftSource(attached);
  return source?(await readers[source.kind](bindProtectedInvoke(captureAccess()),sessionId,source.server,hostId,true)).draft:null;
}
