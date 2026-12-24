import {useEffect,useState} from 'react';
import {bindProtectedInvoke,captureAccess,useAccessSnapshot} from './access';
import {parseSnapshot} from './AgentPanel';
import {attachedPaneServer,onServer,paneAgent} from './agentPaneIdentity';
import {conversationAgents} from './agentConversationSource';
import {draftKey} from './agentDrafts';
import {reportedSessionCounts} from './HerdrSessionDetails';
import {parseHerdrAgents} from './useHerdrNavigation';
import {parseHerdrObserved,parseTerminalSnapshot,type HerdrDestination} from './ChatTerminalInput';
import type {AgentSession} from './AgentPanel';

const INTERVAL=5000;

/** The pane a terminal controls, as the host last read it. It names the pane and the provider generation it was read under, so a pane number the multiplexer reuses is a different identity.
 * It is an observation, never an authority: a write still needs a fresh guarded receipt. */
export type TerminalPaneIdentity=Readonly<{kind:'tmux';sessionId:string;server:string|undefined;generation:string;tmuxSession:string;windowId:string;paneId:string}>
  | Readonly<{kind:'herdr';sessionId:string;server:string;generation:string;workspace:string;tab:string;paneId:string;terminal:string}>
  | Readonly<{kind:'zellij';sessionId:string;server:string;generation:string;paneId:string}>;
type Found={sessionId:string;server:string|undefined;epoch:number;identity:TerminalPaneIdentity|null;agent:string|null;draft:string|null};
type Invoke=ReturnType<typeof bindProtectedInvoke>;
type Read=(invoke:Invoke,sessionId:string,server:string|undefined,reports:readonly AgentSession[],hostId:string,withAgent:boolean)=>Promise<Omit<Found,'sessionId'|'server'|'epoch'>>;

const readTmux:Read=async(invoke,sessionId,server,reports,hostId)=>{
  const {destination}=parseTerminalSnapshot(await invoke('tmux_chat',{sessionId,action:{kind:'snapshot'}}));
  // The Agent view binds a pane only when exactly one report names it, and keys that conversation's draft by the agent's own session.
  const own=reports.filter(row=>onServer(row,server)&&row.paneId===destination.paneId);
  const kind=own.length===1?conversationAgents[own[0].agent as keyof typeof conversationAgents]:undefined;
  return {identity:Object.freeze({kind:'tmux',sessionId,server,generation:destination.generation,tmuxSession:destination.sessionId,windowId:destination.windowId,paneId:destination.paneId}),agent:paneAgent(reports,destination.paneId,server),draft:kind?draftKey(hostId,kind,own[0].sessionId):null};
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
const readHerdr:Read=async(invoke,sessionId,server,_reports,hostId,withAgent)=>{
  const at=parseHerdrObserved(await invoke('herdr_chat',{sessionId,action:{kind:'observe'}}),server);
  if(!at||!server)throw new Error('The Herdr pane could not be verified.');
  return {identity:Object.freeze({kind:'herdr',sessionId,server,generation:at.runtimeGeneration,workspace:at.workspace,tab:at.tab,paneId:at.pane,terminal:at.terminal}),agent:null,draft:withAgent?await herdrDraft(invoke,sessionId,server,at,hostId):null};
};
// Zellij names the pane only while this terminal is the one client attached; its generation is the host's Zellij server processes.
const readZellij:Read=async(invoke,sessionId,server)=>{
  const at=await invoke<{generation:string;pane:number}|null>('zellij_display_pane',{sessionId,name:server});
  if(!at||!server)throw new Error('The Zellij pane could not be verified.');
  return {identity:Object.freeze({kind:'zellij',sessionId,server,generation:at.generation,paneId:String(at.pane)}),agent:null,draft:null};
};
const readers={tmux:readTmux,herdr:readHerdr,zellij:readZellij};

/** Reads the pane `sessionId` is attached to, and for tmux optionally the agent a companion hook report records for it. Reads again on a pane focus change, recovered host tools and every few seconds,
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
        const reports=withAgent&&kind==='tmux'?parseSnapshot(await invoke('agent_snapshot',{sessionId})):[];
        seen=await readers[kind](invoke,sessionId,server,reports,hostId,withAgent);
      } catch { /* An old companion or a pane that cannot be read means nothing is known, so the default account shows. */ }
      finally {flight=false;}
      if(live&&lease.current()&&requested===revision)setFound({sessionId,server,epoch:access.epoch,...seen});
      if(pending){pending=false;void read();}
    };
    void read();
    const timer=setInterval(()=>void read(),INTERVAL);
    const invalidate=(event:Event)=>{
      if((event as CustomEvent<unknown>).detail!==sessionId || !lease.current())return;
      revision++;
      setFound(null);
      if(flight)pending=true;else void read();
    };
    window.addEventListener('lazysh-host-tools-restored',invalidate);
    window.addEventListener('lazysh-pane-focus-changed',invalidate);
    return()=>{
      live=false;clearInterval(timer);
      window.removeEventListener('lazysh-host-tools-restored',invalidate);
      window.removeEventListener('lazysh-pane-focus-changed',invalidate);
    };
  },[kind,sessionId,server,withAgent,hostId,access.epoch]);
  return found?.sessionId===sessionId&&found.server===server&&found.epoch===access.epoch?found:undefined;
}
export const useTmuxPane=(sessionId:string|null,server:string|undefined,withAgent:boolean,hostId='')=>usePane('tmux',sessionId,server,withAgent,hostId);

/** The verified pane a terminal controls, independent of the Agent view: null when the terminal is in no multiplexer or the pane cannot be read, undefined until the first read and again while a pane change is being re-read.
 * RMUX is read like tmux. Herdr and Zellij have no focus event: an action lazysh runs there announces its change, one made inside the multiplexer shows on the next periodic read. */
export function useTerminalPaneIdentity(sessionId:string|null,attached:{kind:string;name?:string;tmuxServer?:string}|undefined,enabled:boolean):TerminalPaneIdentity|null|undefined {
  const kind=attached?.kind==='herdr'||attached?.kind==='zellij'?attached.kind:attached?.kind==='tmux'||attached?.kind==='rmux'?'tmux':undefined;
  const found=usePane(kind??'tmux',enabled&&kind?sessionId:null,kind==='tmux'?attachedPaneServer(attached):attached?.name,false);
  return kind?found&&found.identity:null;
}

/** The stored Agent draft the terminal's composer shares: the conversation the verified pane runs, under the key the Agent composer uses for it.
 * A key while the pane and its one reported conversation are verified (tmux through its hook report, Herdr through the session Herdr reports for the pane); null where nothing links them (another multiplexer, no or several
 * conversations, an unreadable pane), so the draft stays the terminal's own; undefined until the first read and again while a pane change is re-read, when no draft may be shown or sent. */
export function useTerminalDraftOwner(sessionId:string|null,hostId:string,attached:{kind:string;name?:string;tmuxServer?:string}|undefined,enabled:boolean):string|null|undefined {
  const herdr=attached?.kind==='herdr',shares=attached?.kind==='tmux'||herdr;
  const found=usePane(herdr?'herdr':'tmux',enabled&&shares?sessionId:null,herdr?attached?.name:attachedPaneServer(attached),true,hostId);
  return shares?found&&(found.identity&&found.draft):null;
}

/** Reads the draft owner of a Herdr terminal once more, for a send: Herdr has no focus event, so the owner a composer shows can be a pane behind. Rejects when the pane cannot be verified. */
export async function readHerdrDraftOwner(sessionId:string,hostId:string,server:string|undefined):Promise<string|null> {
  return (await readHerdr(bindProtectedInvoke(captureAccess()),sessionId,server,[],hostId,true)).draft;
}
