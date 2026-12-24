import {attachedPaneServer} from './agentPaneIdentity';
import {focusedPane} from './herdrPaneLink';
import {useHerdrNavigation} from './useHerdrNavigation';
import {useTmuxPane} from './useTerminalPaneIdentity';

/** The agent running in the pane the user is looking at: its name, null when none is detected or the pane cannot be read, undefined until the first read.
 * Herdr: the focused pane of the attached server, resolved by the Agent view's `focusedPane`. tmux: the companion's hook report for the attached pane.
 * A plain shell or Zellij has no pane identity, so no agent is detected there; a local tmux or Herdr terminal reads the same way as a remote one. Reads happen only while `enabled` (the usage item is on screen and follows the agent). */
export function useCurrentPaneAgent(sessionId:string|null,attached:{kind:string;name:string;tmuxServer?:string}|undefined,enabled:boolean):string|null|undefined {
  const herdrSession=attached?.kind==='herdr'?attached.name:undefined;
  const herdr=useHerdrNavigation({sessionId:sessionId??'',herdrSession,visible:enabled&&sessionId!==null&&herdrSession!==undefined});
  const tmux=useTmuxPane(enabled&&attached?.kind==='tmux'?sessionId:null,attachedPaneServer(attached),true);
  if(attached?.kind==='tmux')return tmux?.agent;
  if(herdrSession===undefined)return null;
  const data=herdr.data;
  if(herdr.failure||herdr.agentFailure)return null;
  if(!data?.loaded)return undefined;
  return focusedPane(data)?.agent?.agent||null;
}
