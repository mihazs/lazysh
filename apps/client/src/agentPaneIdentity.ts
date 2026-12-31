import type {AgentSession} from './AgentPanel';

/** The companion writes this summary when an agent's session ends, so the pane no longer runs it. */
export const SESSION_ENDED='Session ended';
/** `tmux:<label>` or `rmux:<label>` of the server a display is attached to, the form the companion records as `paneServer`. */
export const attachedPaneServer=(attached?:{kind:string;tmuxServer?:string}):string|undefined=>attached && (attached.kind==='tmux' || attached.kind==='rmux') ? `${attached.kind}:${attached.tmuxServer??'default'}` : undefined;
/** An unscoped legacy report can belong to tmux, but never establishes an rmux server. Other explicit servers never match. */
export const onServer=(row:{paneServer?:string},server:string|undefined)=>row.paneServer===server || (row.paneServer===undefined && !server?.startsWith('rmux:'));
/** The agent a tmux pane runs: the newest companion hook report carrying that pane's `TMUX_PANE`, null when there is none or its session has ended. */
export function paneAgent(reports:readonly AgentSession[],pane:string,server?:string):string|null {
  const newest=reports.find(row=>row.paneId===pane && onServer(row,server));
  return newest&&newest.summary!==SESSION_ENDED?newest.agent:null;
}

/** The Zellij pane a hook report names: the companion writes `zellij:<session>:<pane>` for an agent that runs in a Zellij terminal pane. */
export function zellijPane(id:string|null|undefined):{session:string;pane:number}|undefined {
  const match=/^zellij:(.+):(\d{1,10})$/.exec(id ?? '');
  return match ? {session:match[1],pane:Number(match[2])} : undefined;
}

/** The identity a hook reports in a terminal lazysh launched for an agent (`LAZYSH_TERMINAL`): `lazysh:<32 lowercase hex>`. It names no multiplexer pane, so nothing but the report itself ties an agent to it. */
export const launchedTerminalPane=(id:string|null|undefined)=>/^lazysh:[0-9a-f]{32}$/.test(id ?? '');

/** The identity a hook in the Herdr pane `pane` of server `server` records: `herdr:<session>:<pane id>`. */
export const herdrPaneIdentity=(server:string,pane:string)=>`herdr:${server}:${pane}`;

const herdrPane=/^herdr:([\w.-]{1,64}):(w[1-9A-HJKMNP-TV-Z0]+:p[1-9A-HJKMNP-TV-Z0]+)$/;
/** The Herdr pane a hook report names: `herdr:<session>:<pane id>`. */
export function herdrPaneOf(id:string|null|undefined):{session:string;pane:string}|undefined {
  const match=herdrPane.exec(id ?? '');
  return match && !/^\.{1,2}$/.test(match[1]) && match[2].length<=50 ? {session:match[1],pane:match[2]} : undefined;
}
/** The Rex block a hook report names, as `rex list` names it: the companion writes `rex:block:<uuid>`. */
export const rexBlockOf=(id:string|null|undefined)=>/^rex:(block:[0-9a-fA-F-]{36})$/.exec(id ?? '')?.[1];
/** The panes a companion hook can name, as the companion validates them: tmux `%7`, Zellij `zellij:<session>:<pane>`, Herdr `herdr:<session>:<pane id>` and Rex `rex:block:<uuid>`.
 * An approval is answered with this identity unchanged, so anything else is refused rather than shown. */
export function validPaneIdentity(id:string):boolean {
  if(herdrPane.test(id))return herdrPaneOf(id)!==undefined;
  const zellij=zellijPane(id);
  return /^%\d{1,31}$/.test(id) || rexBlockOf(id)!==undefined || (zellij!==undefined && zellij.session.length<=200 && !/[\x00-\x1f\x7f-\x9f]/.test(zellij.session));
}
