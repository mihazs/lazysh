import {useEffect,useState} from 'react';
import {bindProtectedInvoke,captureAccess,useAccessSnapshot} from './access';
import {parseSnapshot} from './AgentPanel';
import {attachedPaneServer,paneAgent} from './agentPaneIdentity';
import {parseTerminalSnapshot} from './ChatTerminalInput';

const INTERVAL=5000;

/** The tmux pane a terminal controls, as the host last read it. It names the pane and the provider generation it was read under, so a pane number tmux reuses is a different identity.
 * It is an observation, never an authority: a write still needs a fresh guarded receipt. */
export type TerminalPaneIdentity=Readonly<{sessionId:string;server:string|undefined;generation:string;tmuxSession:string;windowId:string;paneId:string}>;
type Found={sessionId:string;server:string|undefined;epoch:number;identity:TerminalPaneIdentity|null;agent:string|null};

/** Reads the tmux pane `sessionId` is attached to, and optionally the agent a companion hook report records for it. Reads again on a pane focus change, recovered host tools and every few seconds,
 * clears while a read is pending, and drops a reply that a later change overtook. `undefined` until the first read. */
export function useTmuxPane(sessionId:string|null,server:string|undefined,withAgent:boolean):Found|undefined {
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
      let identity:TerminalPaneIdentity|null=null,agent:string|null=null;
      try {
        const reports=withAgent?parseSnapshot(await invoke('agent_snapshot',{sessionId})):[];
        const {destination}=parseTerminalSnapshot(await invoke('tmux_chat',{sessionId,action:{kind:'snapshot'}}));
        identity=Object.freeze({sessionId,server,generation:destination.generation,tmuxSession:destination.sessionId,windowId:destination.windowId,paneId:destination.paneId});
        agent=paneAgent(reports,destination.paneId,server);
      } catch { /* An old companion or a pane that cannot be read means nothing is known, so the default account shows. */ }
      finally {flight=false;}
      if(live&&lease.current()&&requested===revision)setFound({sessionId,server,epoch:access.epoch,identity,agent});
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
  },[sessionId,server,withAgent,access.epoch]);
  return found?.sessionId===sessionId&&found.server===server&&found.epoch===access.epoch?found:undefined;
}

/** The verified pane a terminal controls, independent of the Agent view: null when the terminal is not in tmux or the pane cannot be read, undefined until the first read and again while a pane change is being re-read.
 * Only tmux so far; Herdr and Zellij have no guarded destination read outside their composers. */
export function useTerminalPaneIdentity(sessionId:string|null,attached:{kind:string;tmuxServer?:string}|undefined,enabled:boolean):TerminalPaneIdentity|null|undefined {
  const tmux=attached?.kind==='tmux';
  const found=useTmuxPane(enabled&&tmux?sessionId:null,attachedPaneServer(attached),false);
  return tmux?found&&found.identity:null;
}
