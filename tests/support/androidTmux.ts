import {isAbsolute,join} from 'node:path';
import {chmod,lstat,mkdir,open,readdir,readFile,readlink,realpath,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {OwnedProcess,descendants,identity,type OwnedPid} from './ownedProcess';
import {SshFixture,stopOwnedTree} from './sshFixture';
import {agentSessionPrompts,reportingAgentSessionDeliveredOnce,reportingAgentDeliveredOnce,reportingAgentForms,reportingAgentPrompts,reportingAgentReceipt,reportingAgentScript,reportingAgentTranscript,reportingAgentUpload,type ReportingAgentFlavour} from './androidTmuxAgent';

type OwnedChat={transcript:string;record:string;draft:string;window:'alpha'};
export const agentLaunchLog='agent-launches';
export const agentLaunchRepository='launch/repo';
type OwnedAgent=ReturnType<typeof reportingAgentPrompts>&{flavour:ReportingAgentFlavour};
/** The waiting requests: `pane` is beta's pane on the owned server, `other` a pane of a second server whose pane id equals alpha's. */
type OwnedApprovals={pane:string;other:string;pids:number[]};
export const approvalOtherServer='other';
type OwnedWindow={windowId:string;index:number;name:'alpha'|'beta';marker:string;paneId:string;pane:OwnedPid};
const paneRow=/^(@[0-9]{1,9})\|([0-9]{1,3})\|(alpha|beta)\|([01])\|(%[0-9]{1,9})\|([1-9][0-9]{0,9})\|([01])$/;

/** Parses one bounded `list-panes` readback; anything else is a changed topology. `extra` counts panes the app added by a split. */
export function tmuxPaneRows(text:string,extra=0) {
  const lines=text.trim().split('\n');
  if(text.length>1024 || lines.length!==2+extra)throw new Error('Owned tmux topology changed');
  return lines.map(line=>{
    const row=paneRow.exec(line);
    if(!row)throw new Error('Owned tmux topology changed');
    return {windowId:row[1],index:Number(row[2]),name:row[3] as 'alpha'|'beta',active:row[4]==='1',paneId:row[5],pid:Number(row[6]),dead:row[7]==='1'};
  });
}
const windowRow=/^(@[0-9]{1,9})\|([A-Za-z0-9_-]{1,32})\|([01])\|([01])$/;
/** Parses one bounded `list-windows` readback of the owned session: id, name, `#{window_active}` and `#{window_zoomed_flag}`. */
export function tmuxWindowRows(text:string) {
  const lines=text.trim().split('\n');
  if(text.length>1024 || lines.length>8)throw new Error('Owned tmux window topology changed');
  return lines.map(line=>{
    const row=windowRow.exec(line);
    if(!row)throw new Error('Owned tmux window topology changed');
    return {windowId:row[1],name:row[2],active:row[3]==='1',zoomed:row[4]==='1'};
  });
}
/** The one window beyond the originals that the app adds: every name it showed, in order, and whether it is gone. */
export type TmuxWindowLifecycle={windowId:string;names:string[];closed:boolean};
/**
 * Folds one readback into that window's lifecycle. The originals must keep their id and name, so a rename or a
 * close that reached one of them fails here, and a second added window or a reappearance is a changed topology.
 */
export function tmuxWindowLifecycle(rows:ReturnType<typeof tmuxWindowRows>,originals:readonly {windowId:string;name:string}[],seen?:TmuxWindowLifecycle) {
  for(const original of originals)
    if(rows.find(row=>row.windowId===original.windowId)?.name!==original.name)throw new Error('Owned tmux original window changed');
  const extra=rows.filter(row=>!originals.some(original=>original.windowId===row.windowId));
  if(extra.length>1 || (extra.length===1 && seen && (seen.windowId!==extra[0].windowId || seen.closed)))throw new Error('Owned tmux window topology changed');
  if(!extra.length)return seen && {...seen,closed:true};
  if(!seen)return {windowId:extra[0].windowId,names:[extra[0].name],closed:false};
  return seen.names.at(-1)===extra[0].name?seen:{...seen,names:[...seen.names,extra[0].name]};
}
/** What the display of the original windows shows: the active window and whether its panes are zoomed. */
export type TmuxView={window:'alpha'|'beta'|'other';zoomed:boolean};
/** Appends the active window's view to a history that keeps only changes, so the host sees each state the app left the server in. */
export function tmuxViewHistory(rows:ReturnType<typeof tmuxWindowRows>,originals:readonly {windowId:string;name:string}[],history:readonly TmuxView[]) {
  const active=rows.filter(row=>row.active);
  if(active.length!==1)throw new Error('Owned tmux window topology changed');
  const name=originals.find(original=>original.windowId===active[0].windowId)?.name;
  const view:TmuxView={window:name==='alpha' || name==='beta'?name:'other',zoomed:active[0].zoomed};
  const last=history.at(-1);
  if(last?.window===view.window && last.zoomed===view.zoomed)return history;
  if(history.length>=24)throw new Error('Owned tmux view history exceeded');
  return [...history,view];
}
/** The gesture phase ends the history in this order: beta unzoomed, a pinch zooms it, a pinch unzooms it, a swipe left shows the next window (alpha), a swipe right returns to beta. */
export function tmuxGesturesVerified(history:readonly TmuxView[]) {
  const expected:TmuxView[]=[{window:'beta',zoomed:false},{window:'beta',zoomed:true},{window:'beta',zoomed:false},{window:'alpha',zoomed:false},{window:'beta',zoomed:false}];
  return history.length>=expected.length
    && expected.every((view,index)=>history[history.length-expected.length+index].window===view.window && history[history.length-expected.length+index].zoomed===view.zoomed);
}
/** The names the app gives the window it creates and renames, and the host expects in that order. */
export const tmuxLifecycleNames=['scratch','renamed'] as const;
const splitRow=/^(%[0-9]{1,9})\|([1-9][0-9]{0,9})\|([01])\|(\/[^|\n]{0,1023})$/;
/** Parses the bounded `list-panes` readback of the split window: pane, process, window zoom flag and directory. `count` is how many panes it must list. */
export function tmuxSplitRows(text:string,count=2) {
  const lines=text.trim().split('\n');
  if(text.length>2048 || lines.length!==count)throw new Error('Owned tmux split topology changed');
  return lines.map(line=>{
    const row=splitRow.exec(line);
    if(!row)throw new Error('Owned tmux split topology changed');
    return {paneId:row[1],pid:Number(row[2]),zoomed:row[3]==='1',path:row[4]};
  });
}
/** What the host last sampled of the one pane the app adds to beta by a split, and whether the app closed it again. */
export type TmuxSplitPane={paneId:string;pid:number;path:string;zoomed:boolean;closed:boolean};
/**
 * Folds one `list-panes` sample of beta's window: the original pane alone (before the split, or after the app closed the added pane) or beside the one added pane.
 * A changed original, a second added pane or one that returns after its close is a changed topology; a sample whose added pane has no directory yet is skipped.
 */
export function tmuxSplitPane(text:string,original:{paneId:string;pid:number},seen?:TmuxSplitPane):TmuxSplitPane|undefined {
  const lines=text.trim().split('\n');
  if(lines.length===2 && lines.some(line=>line.endsWith('|')))return seen;
  const rows=tmuxSplitRows(text,lines.length===1?1:2);
  const added=rows.find(row=>row.paneId!==original.paneId);
  if(rows.find(row=>row.paneId===original.paneId)?.pid!==original.pid || (added && seen && (seen.paneId!==added.paneId || seen.closed)))throw new Error('Owned tmux split topology changed');
  if(!added)return seen && {...seen,closed:true};
  return {paneId:added.paneId,pid:added.pid,path:added.path,zoomed:added.zoomed,closed:false};
}
/** Display clients exclude tmux control-mode clients such as the app's Jump binding. */
export function tmuxDisplayClients(text:string) {
  const lines=text.split('\n').filter(Boolean);
  if(text.length>64 || lines.length>8 || lines.some(line=>line!=='0' && line!=='1'))throw new Error('Owned tmux client readback invalid');
  return lines.filter(line=>line==='0').length;
}
/** Compressed display-client history: no client, then `attaches` rounds of attach and detach (two: attach, detach, reattach, final detach). */
export function tmuxAttachHistoryVerified(history:readonly number[],attaches=2) {
  return history.length===1+2*attaches && history.every((count,index)=>count===(index%2===1?1:0));
}
/** tmux 3.3 added `allow-passthrough`; an older server drops a DCS-wrapped sequence instead of forwarding it. */
export function tmuxPassthroughSupported(version:string) {
  const parts=/^tmux ([0-9]+)[.]([0-9]+)[a-z]?$/.exec(version);
  return !!parts && (Number(parts[1])>3 || (Number(parts[1])===3 && Number(parts[2])>=3));
}
/** Compressed `pane_in_mode` history of the first window's pane: out of a mode, in copy mode, out again. */
export function tmuxCopyModeVerified(history:readonly number[]) {
  return history.length===3 && [0,1,0].every((mode,index)=>history[index]===mode);
}

/**
 * The Chat draft must sit in exactly one pane, once, and that pane is the one the attached client displayed.
 * Captures are `capture-pane -p -J` texts keyed by pane id; anything else is a different delivery.
 */
export function tmuxChatDeliveredOnce(captures:readonly {paneId:string;text:string}[],draft:string,expected:string) {
  if(!draft || !captures.some(item=>item.paneId===expected) || new Set(captures.map(item=>item.paneId)).size!==captures.length)throw new Error('Owned tmux Chat readback invalid');
  const holders=captures.filter(item=>item.text.includes(draft));
  if(holders.length!==1 || holders[0].paneId!==expected || holders[0].text.split(draft).length!==2)throw new Error('Owned tmux Chat input did not reach exactly the original pane once');
}
/** The name the app gives the session it creates and closes from the Workspaces panel; it is not the saved default's session. */
export const tmuxPanelName='panel-session';
/** The session the host's saved Default multiplexer must create, absent on the owned server; tmux refuses `:` and `.` in a name. */
export const tmuxDefaultName='my-work';
const sessionRow=/^(\$[0-9]{1,9})\|([A-Za-z0-9_-]{1,32})\|([0-9]{1,3})$/;
/** Parses one bounded `list-sessions` readback. */
export function tmuxSessionRows(text:string) {
  const lines=text.trim().split('\n');
  if(text.length>1024 || lines.length>8)throw new Error('Owned tmux session topology changed');
  return lines.map(line=>{
    const row=sessionRow.exec(line);
    if(!row)throw new Error('Owned tmux session topology changed');
    return {sessionId:row[1],name:row[2],windows:Number(row[3])};
  });
}
/** The one session beyond the original that the saved default creates, by tmux's own id. */
export type TmuxDefaultSession={sessionId:string};
/**
 * Folds one session readback. The original keeps its id and name (its windows belong to the window lifecycle); at most one other session
 * exists, only under the default name with its one window; and once seen it keeps its id, so a second creation under that name
 * (a killed and recreated session, or a second row) is a changed topology, as is a vanished one.
 */
export function tmuxDefaultSession(rows:ReturnType<typeof tmuxSessionRows>,original:{sessionId:string;name:string},seen?:TmuxDefaultSession):TmuxDefaultSession|undefined {
  const kept=rows.filter(row=>row.sessionId===original.sessionId);
  if(kept.length!==1 || kept[0].name!==original.name)throw new Error('Owned tmux original session changed');
  const extra=rows.filter(row=>row.sessionId!==original.sessionId && row.name!==tmuxPanelName);
  if(extra.length>1 || extra.some(row=>row.name!==tmuxDefaultName || row.windows!==1) || (seen && seen.sessionId!==extra[0]?.sessionId))
    throw new Error('Owned tmux default session topology changed');
  return extra[0] && {sessionId:extra[0].sessionId};
}
/** The panel's session by tmux's own id, and whether it is gone again. */
export type TmuxPanelSession={sessionId:string;closed:boolean};
/** Folds one session readback into the panel session's lifecycle: at most one such session with its one window, never a second creation, never back once closed. */
export function tmuxPanelSession(rows:ReturnType<typeof tmuxSessionRows>,seen?:TmuxPanelSession):TmuxPanelSession|undefined {
  const found=rows.filter(row=>row.name===tmuxPanelName);
  if(found.length>1 || found.some(row=>row.windows!==1) || (found[0] && seen && (seen.closed || seen.sessionId!==found[0].sessionId)))
    throw new Error('Owned tmux panel session topology changed');
  if(!found.length)return seen && {...seen,closed:true};
  return seen??{sessionId:found[0].sessionId,closed:false};
}
/** The default session's attach history from its first sighting (the app creates it a moment before it attaches): attach, detach, reattach and final detach. */
export function tmuxDefaultAttachVerified(history:readonly number[]) {
  const attached=history[0]===0?history.slice(1):history;
  return attached.length===4 && [1,0,1,0].every((count,index)=>attached[index]===count);
}
/** The default session's one pane started in the login directory the saved default's `-c .` resolves to. */
export function tmuxDefaultDirectory(text:string,directory:string) {
  if(text.length>512 || text.trim()!==directory)throw new Error('Owned tmux default session directory changed');
}

const teardownErrors=['Owned tmux root identity unavailable','Owned tmux root identity lost','Owned SSH descendants survived teardown',
  'Owned fixture process teardown deadline','Owned fixture descendant count exceeded','Owned tmux process survived teardown','Owned tmux server exited uncleanly',
  'Owned SSH root identity unavailable','Owned SSH root identity lost','Owned SSH listener survived teardown'];
/** A failed tmux command keeps only a fixed class of the client's own error, never its text. */
export function tmuxCommandFailure(stderr:string,failure:unknown) {
  if(failure instanceof Error && failure.message.startsWith('Owned fixture deadline'))return 'deadline';
  if(/server exited unexpectedly|lost server/.test(stderr))return 'lost-server';
  if(/no server running|error connecting to/.test(stderr))return 'no-server';
  if(/can't find session|session not found/.test(stderr))return 'no-session';
  return 'other';
}
/** Supervisor status only: whether the namespaced server ended, and its bounded exit code or signal. */
export function tmuxServerStatus(child?:{exitCode:number|null;signalCode:NodeJS.Signals|null}) {
  if(!child)return {state:'absent' as const,exit:null,signal:'none'};
  const code=child.exitCode,signal=child.signalCode;
  return {state:code===null && signal===null?'running' as const:'exited' as const,exit:Number.isInteger(code) && code!>=0 && code!<=255?code:null,
    signal:signal==null?'none':(['SIGTERM','SIGKILL','SIGSEGV','SIGABRT','SIGHUP'] as const).find(value=>value===signal)??'other'};
}
/** Attached clients by PID only; anything else is an invalid readback. */
export function tmuxClientPids(text:string) {
  const lines=text.split('\n').filter(Boolean);
  if(text.length>128 || lines.length>8 || lines.some(line=>!/^[1-9][0-9]{0,9}$/.test(line)))throw new Error('Owned tmux client readback invalid');
  return lines.map(Number);
}
export const tmuxClientCount=(text:string)=>tmuxClientPids(text).length;
/** Counts only: live client processes of the owned tmux copy, and how many belong to the SSH tree. */
export type TmuxClientProcesses={live:number;inSsh:number};
export type TmuxTeardownEvidence={serverAtStop:'absent'|'live'|'exited';clients:number|null;processes:TmuxClientProcesses|null;detached:'not-requested'|'all'|'deadline';
  straysRetired:number|null;sockets:number|null;shutdown:'not-requested'|'clean'|'unclean'|'deadline';exitMs:number|null};
/** Closed teardown evidence: fixed fixture messages, socket count, supervisor status and timing only. */
export function tmuxTeardownObservation(evidence:TmuxTeardownEvidence,failure:unknown,server?:{child:{exitCode:number|null;signalCode:NodeJS.Signals|null}}) {
  const message=(error:unknown)=>error===undefined?'none':error instanceof Error && teardownErrors.includes(error.message)?error.message:'other';
  const status=tmuxServerStatus(server?.child);
  return {scope:'tmux-teardown',...evidence,failure:message(failure),supervisorExit:status.exit,supervisorSignal:status.signal};
}

/** The multiplexer an owned fixture serves: tmux, or rmux driven through the same tmux-family commands. */
export type MuxBinary='tmux'|'rmux';
/** The variable that names each pinned executable; CI installs both (rmux: the `bin/rmux` of its install tree). */
export const muxVariable={tmux:'LAZYSH_TEST_TMUX',rmux:'LAZYSH_TEST_RMUX'} as const;
// Everything that differs between the two. The fixed `Owned tmux ...` messages stay as they are for both.
const flavours={
  tmux:{session:'owned-tmux',marker:'TMUX',client:['-L','default'],server:['-D','-f','/dev/null','-L','default'],
    temporary:'TMUX_TMPDIR',socketDirectory:(uid:number)=>`tmux-${uid}`,
    // `list-panes -s` takes a session target as the bare exact name.
    sessionTarget:(name:string)=>`=${name}`},
  // rmux refuses `list-panes -s -t =name`, so the trailing colon names the session's current window.
  rmux:{session:'owned-rmux',marker:'RMUX',client:['-u','-L','default'],server:['-u','-L','default','-f','/dev/null','-D'],
    temporary:'RMUX_TMPDIR',socketDirectory:(uid:number)=>`rmux-${uid}`,sessionTarget:(name:string)=>`=${name}:`},
} as const;
/** `rmux -V` prints tmux branding, so the version comes from the capability record. */
async function muxVersion(binary:MuxBinary,run:(args:string[],server:boolean)=>Promise<string>) {
  if(binary==='tmux') {
    const version=(await run(['-V'],false)).trim();
    if(!/^tmux [0-9]+[.][0-9]+[a-z]?$/.test(version))throw new Error('Owned tmux version unavailable');
    return version;
  }
  const version=(JSON.parse(await run(['capabilities','--json'],false)) as {version?:unknown}).version;
  if(typeof version!=='string' || !/^[0-9]+[.][0-9]+[.][0-9]+$/.test(version))throw new Error('Owned tmux version unavailable');
  return `rmux ${version}`;
}

// The pinned server runs in the foreground of the fixture's private user
// namespace with a private socket directory, so it cannot outlive its owner.
export class TmuxFixture {
  /** The session the fixture serves: `owned-tmux` or `owned-rmux`. */
  readonly name:string;
  /** The version the host read, such as `tmux 3.4` or `rmux 0.10.0`. */
  version='';
  private server:OwnedProcess|undefined;
  private serverPid:OwnedPid|undefined;
  private windows:OwnedWindow[]=[];
  private history:number[]=[];
  private views:TmuxView[]=[];
  private lifecycle:TmuxWindowLifecycle|undefined;
  /** Samples with the added window open and a display attached, by whether the app's control-mode client (#4681) was attached too. */
  private extraWindowControl={held:0,missing:0};
  private extraPanes=0;
  private chat:OwnedChat|undefined;
  private sessionId='';
  private defaultSession:TmuxDefaultSession|undefined;
  private defaultHistory:number[]=[];
  private panelSession:TmuxPanelSession|undefined;
  private split:TmuxSplitPane|undefined;
  /** Which of the split window's two panes had the focus, as a history of changes. */
  private focus:('original'|'added')[]=[];
  private modes:number[]=[];
  private agent:OwnedAgent|undefined;
  private sessionSeed:string|undefined;
  private approvals:OwnedApprovals|undefined;
  private other:OwnedProcess|undefined;
  private constructor(readonly ssh:SshFixture,readonly binary:MuxBinary) {this.name=flavours[binary].session;}
  /**
   * `binary` is the explicit pinned executable of that multiplexer (rmux: the `bin/rmux` of its install tree), by default from `LAZYSH_TEST_TMUX` or `LAZYSH_TEST_RMUX`.
   * With an `agent` companion the fixture also owns a synthetic Claude transcript, so the app can open it and send Chat input.
   * With `reporting` too, window alpha runs the hook-reporting stand-in agent instead of `sleep`, so the Agent view binds to a real pane.
   * With `approvals` the companion holds two waiting permission requests, one from beta's pane and one from a second owned server,
   * and one attention report from alpha's pane for the inbox.
   */
  static async start(binary?:string,agent?:string,kind:MuxBinary='tmux',reporting:ReportingAgentFlavour|'session'|false=false,launch=false,approvals=false) {
    binary??=process.env[muxVariable[kind]];
    if(agent!==undefined && !isAbsolute(agent))throw new Error('Explicit current-source companion required');
    if(agent!==undefined && kind!=='tmux')throw new Error('Owned companion requires pinned tmux');
    if(reporting && agent===undefined)throw new Error('The reporting agent needs the current-source companion');
    if(launch && (kind!=='tmux' || !agent))throw new Error('The launcher fixture needs pinned tmux and the current-source companion');
    if(approvals && (kind!=='tmux' || !agent || reporting || launch))throw new Error('The approvals fixture needs pinned tmux and the current-source companion alone');
    const flavour=flavours[kind];
    if(!binary || !binary.startsWith('/'))throw new Error(`Explicit pinned ${kind} binary required`);
    const ssh=await SshFixture.start(undefined,{privateTtyGroup:true,...(kind==='rmux'?{rmuxBinary:binary}:{tmuxBinary:binary,agentBinary:agent,tmuxSftp:launch||reporting==='report'})});
    const owned=new TmuxFixture(ssh,kind);
    try {
      owned.version=await muxVersion(kind,(args,server)=>owned.run(args,server));
      if(kind==='tmux' && !tmuxPassthroughSupported(owned.version))throw new Error('Owned tmux 3.3 or later required for escape passthrough');
      console.log(`Owned Android ${kind} fixture ${owned.version}`);
      // RMUX must resolve the display's TTY through /proc in the same SSH user namespace.
      owned.server=kind==='rmux'?await ssh.client(true,`exec rmux ${flavour.server.join(' ')}`):ssh.tmuxServer(['-v',...flavour.server]);
      const socket=join(ssh.environment![flavour.temporary]!,flavour.socketDirectory(process.getuid!()),'default');
      const until=performance.now()+3000;
      // list-sessions never starts a server, so readiness cannot admit an unowned daemon.
      while(!(await lstat(socket).then(info=>info.isSocket(),()=>false) && await owned.run(['list-sessions']).then(()=>true,()=>false))) {
        if(performance.now()>=until || !await owned.server.liveIdentity())throw new Error('Owned tmux startup deadline');
        await delay(10);
      }
      // The pinned server forwards a DCS-wrapped escape sequence from a pane to its attached clients, as tmux 3.3 added.
      if(kind==='tmux')await owned.run(['set-option','-g','allow-passthrough','on']);
      // tmux takes keys it reads within 1 ms of each other for a paste and skips the copy-mode table, so a delayed read
      // that coalesces the case's k, V and Enter loses the copy (#4469).
      if(kind==='tmux')await owned.run(['set-option','-g','assume-paste-time','0']);
      // Copy mode takes plain keys (k, V, Enter) whatever the host's EDITOR would have chosen.
      await owned.run(['set-option','-gw','mode-keys','vi']);
      if(reporting)owned.agent=await owned.prepareAgent(reporting==='session'?'report':reporting);
      for(const [index,name] of [[0,'alpha'],[1,'beta']] as const) {
        // beta stays an interactive shell, so the app can print a passthrough sequence there; alpha only waits.
        // Keep the complete rmux marker within the narrow 40-column PTY.
        const markerNonce=kind==='rmux'?ssh.nonce.slice(0,24):ssh.nonce;
        const marker=`${flavour.marker}_${name.toUpperCase()}_${markerNonce}`,command=reporting && index===0?owned.agentCommand(reporting==='session'?'report':reporting):`printf '%s\\n' '${marker}'; exec ${kind==='tmux' && name==='beta'?'/bin/sh -i':'sleep 3600'}`;
        await owned.run(index===0?['new-session','-d','-s',owned.name,'-n',name,'-x','80','-y','24','-c',ssh.directory,command]
          :['new-window','-d','-t',`=${owned.name}:${index}`,'-n',name,'-c',ssh.directory,command]);
        owned.windows.push({windowId:'',index,name,marker,paneId:'',pane:{pid:0,parent:0,start:'',state:''}});
      }
      const pid=Number((await owned.run(['display-message','-p','-t',`=${owned.name}`,'#{pid}'])).trim());
      owned.serverPid=Number.isSafeInteger(pid) && pid>0?await identity(pid):undefined;
      owned.sessionId=tmuxSessionRows(await owned.sessions()).find(row=>row.name===owned.name)?.sessionId??'';
      if(!owned.sessionId)throw new Error('Owned tmux topology changed');
      let ancestor=owned.serverPid,admitted=false;
      if(kind==='rmux') {
        const root=await ssh.daemon.liveIdentity();
        const server=owned.serverPid;
        admitted=!!root && !!server && (await descendants(root)).some(item=>item.pid===server.pid && item.start===server.start);
      } else {
        for(let depth=0;ancestor && depth<4 && !admitted;depth++) {admitted=ancestor.parent===owned.server.child.pid;ancestor=await identity(ancestor.parent);}
      }
      if(!admitted)throw new Error('Owned tmux server is not the namespaced fixture server');
      const rows=tmuxPaneRows(await owned.panes());
      for(const window of owned.windows) {
        const row=rows.find(value=>value.index===window.index && value.name===window.name);
        const pane=row && await identity(row.pid);
        if(!row || row.dead || row.active!==(window.index===0) || !pane || pane.parent!==owned.serverPid!.pid)throw new Error('Owned tmux topology changed');
        Object.assign(window,{windowId:row.windowId,paneId:row.paneId,pane});
        // The stand-in repaints its pane, so its own READY record is its readiness; it first runs the companion's SessionStart hook.
        const stand=reporting && window.index===0,deadline=performance.now()+(stand?10_000:3000);
        while(!(stand?(await owned.agentLog()).includes('READY'):(await owned.run(['capture-pane','-p','-t',row.paneId])).includes(window.marker))) {
          if(performance.now()>=deadline)throw new Error('Owned tmux pane marker unavailable');
          await delay(10);
        }
      }
      if(agent && !reporting && !launch && !approvals)await owned.prepareChat();
      if(approvals)owned.approvals=await owned.prepareApprovals();
      if(launch)await owned.prepareLaunch();
      await owned.observe();
      if(reporting==='session') {
        const seed=owned.sessionSeed=`seed ${ssh.nonce.slice(0,8)}`,pane=owned.windows[0].paneId;
        await owned.run(['send-keys','-t',pane,'-l',seed]);
        await owned.run(['send-keys','-t',pane,'Enter']);
        const until=performance.now()+5000;
        while(!(await owned.agentLog()).split('\n').includes(`SUBMIT ${seed}`)) {
          if(performance.now()>=until)throw new Error('Owned Agent view seed was not submitted');
          await delay(10);
        }
      }
      return owned;
    } catch(error) {
      try{await owned.stop();}catch{console.error('Owned tmux startup cleanup also failed');}
      throw error;
    }
  }
  private async run(args:string[],server=true) {
    const command=new OwnedProcess(this.ssh.ownedBinary(this.binary),server?[...flavours[this.binary].client,...args]:args,this.ssh.directory,this.ssh.environment);
    try {return await command.finish('owned tmux command',3000);}
    catch(error){throw new Error(`Owned tmux command failed: ${tmuxCommandFailure(command.stderr,error)}`);}
  }
  private async clientPids() {return tmuxClientPids(await this.run(['list-clients','-F','#{client_pid}']));}
  private async clients() {return (await this.clientPids()).length;}
  /**
   * Every live process executing this fixture's private tmux copy, except the original server.
   * A client detached by the server leaves list-clients while its connection still holds the
   * server's exit, so ownership comes from the private executable path, never the client list.
   */
  private async clientProcesses() {
    const found:OwnedPid[]=[];
    for(const entry of await readdir('/proc')) {
      if(!/^[1-9][0-9]{0,9}$/.test(entry) || Number(entry)===this.serverPid?.pid)continue;
      if(!this.ssh.ownsExecutable(this.binary,await readlink(`/proc/${entry}/exe`).catch(()=>'')))continue;
      const current=await identity(Number(entry));
      if(!current || ['Z','X'].includes(current.state))continue;
      if(found.length>=16)throw new Error('Owned tmux client count exceeded');
      found.push(current);
    }
    return found;
  }
  private sessions() {return this.run(['list-sessions','-F','#{session_id}|#{session_name}|#{session_windows}']);}
  private panes() {return this.run(['list-panes','-s','-t',flavours[this.binary].sessionTarget(this.name),'-F','#{window_id}|#{window_index}|#{window_name}|#{window_active}|#{pane_id}|#{pane_pid}|#{pane_dead}']);}
  private async alive(saved:OwnedPid|undefined) {
    const current=saved && await identity(saved.pid);
    return !!current && current.start===saved?.start && current.parent===saved?.parent && !['Z','X'].includes(current.state);
  }
  /** One host sample: the original server and both pane processes, the active window and its zoom flag, plus display clients. Returns the current display-client count. */
  async observe() {
    if(!await this.server?.liveIdentity() || !await this.alive(this.serverPid) || !this.windows.length)throw new Error('Owned tmux server identity changed');
    for(const window of this.windows)if(!await this.alive(window.pane))throw new Error('Owned tmux pane identity changed');
    const windows=tmuxWindowRows(await this.run(['list-windows','-t',`=${this.name}`,'-F','#{window_id}|#{window_name}|#{window_active}|#{window_zoomed_flag}']));
    this.lifecycle=tmuxWindowLifecycle(windows,this.windows,this.lifecycle);
    this.views=[...tmuxViewHistory(windows,this.windows,this.views)];
    // The app's split case only runs on tmux, and the app closes the split pane before the host's final readback, so the pane is read while it is open.
    const beta=this.windows.find(window=>window.name==='beta');
    if(beta && this.binary==='tmux')this.split=tmuxSplitPane(await this.run(['list-panes','-t',beta.windowId,'-F','#{pane_id}|#{pane_pid}|#{window_zoomed_flag}|#{pane_current_path}']),{paneId:beta.paneId,pid:beta.pane.pid},this.split);
    if(beta && this.split && !this.split.closed) {
      const focused=(await this.run(['display-message','-p','-t',beta.windowId,'#{pane_id}'])).trim()===beta.paneId?'original':'added';
      if(this.focus.at(-1)!==focused) {
        if(this.focus.length>=8)throw new Error('Owned tmux pane focus history exceeded');
        this.focus.push(focused);
      }
    }
    const flags=await this.run(['list-clients','-t',`=${this.name}`,'-F','#{client_control_mode}']),count=tmuxDisplayClients(flags);
    if(count && this.lifecycle && !this.lifecycle.closed)this.extraWindowControl[flags.split('\n').includes('1')?'held':'missing']++;
    if(this.history.at(-1)!==count) {
      if(this.history.length>=8)throw new Error('Owned tmux attach history exceeded');
      this.history.push(count);
    }
    const sessions=tmuxSessionRows(await this.sessions());
    this.defaultSession=tmuxDefaultSession(sessions,{sessionId:this.sessionId,name:this.name},this.defaultSession);
    this.panelSession=tmuxPanelSession(sessions,this.panelSession);
    if(this.defaultSession) {
      const clients=tmuxDisplayClients(await this.run(['list-clients','-t',`=${tmuxDefaultName}`,'-F','#{client_control_mode}']));
      if(this.defaultHistory.at(-1)!==clients) {
        if(this.defaultHistory.length>=8)throw new Error('Owned tmux default attach history exceeded');
        this.defaultHistory.push(clients);
      }
    }
    const mode=(await this.run(['display-message','-p','-t',this.windows[0].paneId,'#{pane_in_mode}'])).trim();
    if(mode!=='0' && mode!=='1')throw new Error('Owned tmux pane mode readback invalid');
    if(this.modes.at(-1)!==Number(mode)) {
      if(this.modes.length>=8)throw new Error('Owned tmux pane mode history exceeded');
      this.modes.push(Number(mode));
    }
    return count;
  }
  /** Bounded evidence only; `windows` counts the original fixtures, not a live sample. */
  diagnostic() {
    const extraWindow=!this.lifecycle?'not-observed':this.lifecycle.closed?'closed':'present';
    return {schemaVersion:1,history:[...this.history],defaultHistory:[...this.defaultHistory],modes:[...this.modes],views:this.views.map(view=>`${view.window}${view.zoomed?'+zoom':''}`),windows:this.windows.length,extraWindow,extraWindowControl:{...this.extraWindowControl},server:tmuxServerStatus(this.server?.child)};
  }
  /** Whether window `index`'s original pane still shows `text` on the host, so bytes the app typed reached that pane's own tty. */
  async paneHolds(index:number,text:string) {
    const window=this.windows.find(value=>value.index===index);
    if(!window)throw new Error('Owned tmux topology required');
    return (await this.run(['capture-pane','-p','-t',window.paneId])).includes(text);
  }
  /** Samples until the last display client has gone, for at most five seconds. */
  private async untilDetached() {
    const deadline=performance.now()+5000;
    while(true) {
      await this.observe();
      if(this.history.at(-1)===0 || performance.now()>=deadline)break;
      await delay(25);
    }
  }
  async verifyDetachedAndReattached() {
    await this.untilDetached();
    if(!tmuxAttachHistoryVerified(this.history))throw new Error('Owned tmux attach, detach and reattach were not observed');
    const rows=tmuxPaneRows(await this.panes(),this.extraPanes);
    if(rows.filter(value=>value.name==='alpha').length!==1)throw new Error('Owned tmux remote state differs');
    for(const window of this.windows) {
      const row=rows.find(value=>value.paneId===window.paneId);
      // The app switched to beta through Jump To; the detached session keeps that window.
      if(!row || row.dead || row.windowId!==window.windowId || row.index!==window.index || row.name!==window.name
        || row.pid!==window.pane.pid || row.active!==(window.name==='beta'))throw new Error('Owned tmux remote state differs');
      if(!(await this.run(['capture-pane','-p','-t',window.paneId])).includes(window.marker))throw new Error('Owned tmux pane content changed');
    }
  }
  /** The app created one more window, renamed it and closed it: the monitor saw exactly those names in order, and no window beyond the originals now. */
  async verifyWindowLifecycle() {
    await this.observe();
    if(!this.lifecycle?.closed || this.lifecycle.names.join()!==tmuxLifecycleNames.join())throw new Error('Owned tmux window create, rename and close were not observed');
  }
  /** The app closed the split pane and created and closed one session from the Workspaces panel: the monitor saw that session and no pane or session beyond the originals now. */
  async verifyPaneAndSessionClose() {
    await this.observe();
    if(!this.panelSession?.closed)throw new Error('Owned tmux session create and close were not observed');
    let rows;
    try {rows=tmuxPaneRows(await this.panes());} catch {throw new Error('Owned tmux pane close was not observed');}
    for(const window of this.windows)if(!rows.some(row=>row.paneId===window.paneId))throw new Error('Owned tmux original pane was closed');
    this.extraPanes=0;
  }
  /**
   * The app split beta's original pane top/bottom and zoomed the new pane twice, so the window ended
   * unzoomed with the original pane untouched and a second pane started in its directory. The host
   * saw that pane while it was open: the app may have closed it again by the time this runs.
   */
  async verifySplitAndZoom() {
    const beta=this.windows.find(window=>window.name==='beta');
    if(!beta)throw new Error('Owned tmux topology required');
    await this.observe();
    const added=this.split;
    if(!added)throw new Error('Owned tmux split topology changed');
    if(added.pid===beta.pane.pid || added.zoomed)throw new Error('Owned tmux split and zoom were not observed');
    if(await realpath(added.path)!==await realpath(this.ssh.directory))throw new Error('Owned tmux split directory differs');
    this.extraPanes=added.closed?0:1;
  }
  /** One synthetic Claude record the companion reads, and a draft that is distinct per run and echoed by the pane's tty. */
  private async prepareChat() {
    const nonce=this.ssh.nonce,transcript=join(this.ssh.directory,'owned-transcript.jsonl'),record=`OWNED_TMUX_RECORD_${nonce}`;
    await writeFile(transcript,JSON.stringify({type:'user',uuid:`owned-${nonce}`,message:{role:'user',content:record}})+'\n',{mode:0o600});
    // The companion the app will run over SSH must read this record through the same private environment.
    const read=await this.ssh.client(true,`lazysh-agent transcript --agent claude --path '${transcript}' --offset 0 --limit 50`);
    const page=JSON.parse(await read.finish('owned tmux companion transcript preflight',5000));
    if(page.schemaVersion!==1 || !JSON.stringify(page.messages).includes(record))throw new Error('Owned tmux companion did not read the synthetic transcript');
    this.chat={transcript,record,draft:`tmux chat ${nonce}: it's "quoted" $HOME #{pane_id} a;b`,window:'alpha'};
  }
  private runOther(args:string[]) {
    return new OwnedProcess(this.ssh.ownedBinary('tmux'),['-L',approvalOtherServer,...args],this.ssh.directory,this.ssh.environment).finish('owned second tmux command',3000);
  }
  /**
   * Two requests wait in the companion, each raised by its own `approval-request` run by the pane's server (`run-shell`, so the hook
   * inherits that server's `TMUX` as Claude's does): one from beta's pane, and one from the only pane of a second private server,
   * whose pane id is alpha's. A tap that matched the pane id alone would select alpha on the owned server.
   */
  private async prepareApprovals():Promise<OwnedApprovals> {
    const directory=this.ssh.directory,[alpha,beta]=this.windows,sessions={pane:'approval-tmux-beta',other:'approval-tmux-other'};
    this.other=this.ssh.tmuxServer(['-v','-D','-f','/dev/null','-L',approvalOtherServer]);
    const until=performance.now()+3000;
    while(!await this.runOther(['list-sessions']).then(()=>true,()=>false)) {
      if(performance.now()>=until || !await this.other.liveIdentity())throw new Error('Owned second tmux startup deadline');
      await delay(10);
    }
    await this.runOther(['new-session','-d','-s',approvalOtherServer,'-x','80','-y','24','-c',directory,'exec sleep 3600']);
    const otherPane=(await this.runOther(['list-panes','-a','-F','#{pane_id}'])).trim();
    if(otherPane!==alpha.paneId)throw new Error('Owned second tmux pane id differs from alpha');
    // Alpha's pane reports too: the inbox row the app taps last, which brings alpha back after the request's Open terminal showed beta.
    const report=join(directory,'inbox-alpha.json');
    await writeFile(report,JSON.stringify({hook_event_name:'Notification',notification_type:'permission_prompt',session_id:'inbox-tmux-alpha',cwd:'/work/inbox-alpha'}),{mode:0o600,flag:'wx'});
    await this.run(['run-shell','-t',alpha.paneId,`export TMUX_PANE='#{pane_id}'; exec lazysh-agent ingest --agent claude < '${report}'`]);
    const pids:number[]=[];
    for(const [name,run,pane] of [['pane',(args:string[])=>this.run(args),beta.paneId],['other',(args:string[])=>this.runOther(args),otherPane]] as const) {
      const file=(kind:string)=>join(directory,`approval-${name}.${kind}`);
      await writeFile(file('json'),JSON.stringify({hook_event_name:'PermissionRequest',session_id:sessions[name],cwd:directory,tool_name:'Bash',tool_input:{command:`git push --dry-run ${name}`}}),{mode:0o600,flag:'wx'});
      // `#{pane_id}` is the target pane's own id, so the hook's TMUX_PANE needs no literal `%`, which tmux would pass through strftime.
      await run(['run-shell','-b','-t',pane,`echo $$ > '${file('pid')}'; export TMUX_PANE='#{pane_id}'; exec lazysh-agent approval-request --agent claude --timeout-seconds 240 < '${file('json')}' > '${file('decision')}' 2> '${file('err')}'`]);
    }
    const deadline=performance.now()+10_000;
    while(true) {
      const listed=await this.approvalRequests();
      if(Object.values(sessions).every(session=>listed.some(request=>request.sessionId===session)))break;
      if(performance.now()>=deadline)throw new Error('Owned approvals were not listed by the companion');
      await delay(50);
    }
    for(const name of ['pane','other'])pids.push(Number((await readFile(join(directory,`approval-${name}.pid`),'utf8')).trim()));
    if(pids.some(pid=>!Number.isSafeInteger(pid) || pid<=1))throw new Error('Owned approval hook pid invalid');
    return {...sessions,pids};
  }
  /** What the app's companion lists over SSH, read the same way. */
  private async approvalRequests() {
    const read=await this.ssh.client(true,'lazysh-agent approval-list');
    const page=JSON.parse(await read.finish('owned tmux approval list',5000)) as {requests:{sessionId:string;paneId?:string;paneServer?:string;paneServerInstance?:string}[]};
    return page.requests;
  }
  /**
   * After the run: both requests are still waiting and undecided, the first is bound to the owned server and beta's pane and the other
   * to the second server and alpha's pane id, the app selected beta's pane for the request and then alpha's pane for the inbox row and
   * nothing else (alpha was shown, then beta, then alpha), and no pane received a byte.
   */
  async verifyApprovalOpenTerminal() {
    const approvals=this.approvals,[alpha,beta]=this.windows;
    if(!approvals)throw new Error('Owned tmux approvals fixture required');
    await this.untilDetached();
    const requests=await this.approvalRequests(),bound=(session:string)=>requests.filter(request=>request.sessionId===session);
    const [first,second]=[bound(approvals.pane),bound(approvals.other)];
    if(first.length!==1 || second.length!==1)throw new Error('Owned approval requests were decided or lost');
    if(first[0].paneServer!=='tmux:default' || first[0].paneId!==beta.paneId || second[0].paneServer!==`tmux:${approvalOtherServer}` || second[0].paneId!==alpha.paneId
      || !first[0].paneServerInstance || !second[0].paneServerInstance || first[0].paneServerInstance===second[0].paneServerInstance)throw new Error('Owned approval requests do not name their panes and servers');
    for(const name of ['pane','other'])if((await readFile(join(this.ssh.directory,`approval-${name}.decision`),'utf8'))!=='')throw new Error('Owned approval hook printed a decision');
    if(JSON.stringify(this.views.map(view=>view.window+(view.zoomed?'+zoom':'')))!==JSON.stringify(['alpha','beta','alpha']))throw new Error('Owned tmux Open terminal and inbox tap did not select beta, then alpha, and nothing else');
    const rows=tmuxPaneRows(await this.panes());
    for(const window of this.windows) {
      const row=rows.find(value=>value.paneId===window.paneId);
      if(!row || row.dead || row.pid!==window.pane.pid || row.active!==(window===alpha))throw new Error('Owned tmux inbox tap left another pane active');
      // A pane shows only its own marker and, in beta's shell, one prompt: a typed byte or Enter would add text or a second prompt line.
      const lines=(await this.run(['capture-pane','-p','-J','-t',window.paneId])).split('\n').map(line=>line.trim()).filter(Boolean);
      const [marker,...rest]=lines;
      if(marker!==window.marker || rest.length>(window===beta?1:0) || rest.some(line=>!/[$#%>]$/.test(line)))throw new Error('Owned tmux pane received input');
    }
    if((await this.runOther(['list-panes','-a','-F','#{pane_id}'])).trim()!==alpha.paneId)throw new Error('Owned second tmux server changed');
  }
  private async endApprovals() {
    const approvals=this.approvals;
    for(const pid of approvals?.pids??[])try{process.kill(pid,'SIGTERM');}catch{/* Already ended. */}
    if(!this.other)return;
    await this.runOther(['kill-server']).catch(()=>{});
    const code=await Promise.race([this.other.done.catch(()=>null),delay(5000).then(()=>'deadline' as const)]);
    if(code==='deadline')await stopOwnedTree(this.other,'tmux',true);
  }
  /** The stand-in agent, its fixed prompts and the companion's own state directory, which the app's companion reads over SSH too. */
  private async prepareAgent(flavour:ReportingAgentFlavour) {
    const directory=this.ssh.directory;
    if(flavour==='opencode')await new OwnedProcess('sqlite3',['-version'],directory,{PATH:'/usr/bin:/bin',HOME:directory}).finish('owned OpenCode sqlite3 prerequisite',5000);
    await writeFile(join(directory,'agent.sh'),await readFile(reportingAgentScript),{mode:0o700,flag:'wx'});
    await chmod(join(directory,'agent.sh'),0o700);
    return {...reportingAgentPrompts(this.ssh.nonce),flavour};
  }
  private async prepareLaunch() {
    const directory=this.ssh.directory,repository=join(directory,'launch','repo');
    await mkdir(repository,{recursive:true,mode:0o700});
    await mkdir(join(directory,'dev','.worktrees'),{recursive:true,mode:0o700});
    for(const args of [['init','-q','-b','main'],['-c','user.name=lazysh','-c','user.email=owned@lazysh.invalid','commit','-q','--allow-empty','-m','Owned fixture repository']])
      await new OwnedProcess('git',['-C',repository,...args],directory,{PATH:'/usr/bin:/bin',HOME:directory}).finish('owned launcher repository',10000);
    await writeFile(join(directory,'bin','codex'),`#!/usr/bin/python3
import json, os, subprocess, sys, time, uuid
os.umask(0o077)
root=${JSON.stringify(directory)}
session=str(uuid.uuid4())
prompt=sys.argv[1] if len(sys.argv)>1 else ''
transcript=os.path.join(root, 'launch-session-'+session+'.jsonl')
records=[{'type':'session_meta','payload':{'id':session,'history_mode':'paginated'}},{'type':'event_msg','payload':{'type':'task_started','turn_id':'owned'}},{'type':'event_msg','payload':{'type':'item_completed','thread_id':session,'turn_id':'owned','item':{'type':'UserMessage','id':'owned-user','content':[{'type':'text','text':prompt}]}}}]
with open(transcript,'x',encoding='utf-8') as output:
    for ordinal,record in enumerate(records): output.write(json.dumps({'timestamp':'2026-01-02T03:04:05Z','ordinal':ordinal,**record})+'\\n')
with open(os.path.join(root,'${agentLaunchLog}'),'a',encoding='utf-8') as output:
    output.write('argc=%s\\ncwd=%s\\narg1=%s\\n' % (len(sys.argv)-1,os.getcwd(),prompt))
with open(os.path.join(root,'launch-reports'),'a',encoding='utf-8') as output:
    output.write(session+' '+os.environ['TMUX_PANE']+'\\n')
payload={'hook_event_name':'UserPromptSubmit','session_id':session,'cwd':os.getcwd(),'transcript_path':transcript,'prompt':prompt}
env={**os.environ,'LAZYSH_STATE_DIR':os.path.join(root,'state','lazysh')}
subprocess.run([os.path.join(root,'bin','lazysh-agent'),'ingest','--agent','codex','--reported-history'],input=json.dumps(payload),text=True,env=env,check=True,stdout=subprocess.DEVNULL)
print('AGENT_STUB '+os.path.basename(os.getcwd()),flush=True)
time.sleep(3600)
`,{mode:0o700,flag:'wx'});
  }
  private agentCommand(flavour:ReportingAgentFlavour) {
    const directory=this.ssh.directory,[agent,log,companion]=[reportingAgentTranscript(flavour),'agent.log','bin/lazysh-agent'].map(name=>`'${join(directory,name)}'`);
    // The companion's default state directory under the fixture's XDG_STATE_HOME; the app's companion reads the same one.
    return `exec bash '${join(directory,'agent.sh')}' ${agent} ${log} ${companion} '${join(directory,'state/lazysh')}' ${flavour}`;
  }
  private readonly agentFile=(name:string)=>readFile(join(this.ssh.directory,name),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
  private agentLog() {return this.agentFile('agent.log');}
  async nativeCopyDiagnostic() {
    const marker=this.windows[0].marker;
    // tmux's 50-byte buffer sample escapes the newline; the owned marker fits in it.
    const matches=await this.run(['list-buffers','-F',`#{&&:#{==:#{buffer_size},${Buffer.byteLength(marker)+1}},#{==:#{buffer_sample},${marker}\\n}}`]);
    return {newest:matches.startsWith('1\n')?'exact':matches.startsWith('0\n')?'different':'absent'};
  }
  async reportingAgentCopyDiagnostic() {
    if(!this.agent)return;
    const tag=this.ssh.nonce.slice(0,8);
    const matches=await this.run(['list-buffers','-F',`#{&&:#{==:#{buffer_size},8},#{==:#{buffer_sample},${tag}}}`]);
    return {copiedPromptWord:matches.split('\n').includes('1')};
  }

  async reportingAgentDiagnostic() {
    const agent=this.agent,alpha=this.windows[0];
    if(!agent || alpha?.name!=='alpha')return undefined;
    const limit=4096;
    const read=async(name:string)=>{
      const file=await open(join(this.ssh.directory,name));
      try{const {buffer,bytesRead}=await file.read(Buffer.alloc(limit+1),0,limit+1,0);return buffer.subarray(0,bytesRead);}
      finally{await file.close();}
    };
    const [log,keys,pane]=await Promise.all([
      read('agent.log'),
      read('agent.log.keys').catch(error=>{if(error.code==='ENOENT')return Buffer.alloc(0);throw error;}),
      this.run(['capture-pane','-p','-J','-t',alpha.paneId]),
    ]);
    if(log.byteLength>limit || keys.byteLength>limit)return {state:'over-limit'};
    const decoder=new TextDecoder();
    const prompts=this.sessionSeed?[this.sessionSeed,...agentSessionPrompts]:[agent.hold,agent.sent,agent.typed];
    return reportingAgentReceipt(decoder.decode(log),decoder.decode(keys),pane,prompts,!!this.sessionSeed);
  }

  /**
   * After the run: the display client attached once and detached, the original server and panes survived, and the stand-in
   * received exactly the prompts once each, in order, with no other key from any view switch. With `image`, the Android case
   * also attached those bytes: a fourth prompt names the uploaded copy, which must hold them.
   */
  async verifyReportingAgent(image?:Uint8Array) {
    const agent=this.agent,alpha=this.windows[0];
    if(!agent || alpha?.name!=='alpha')throw new Error('Owned tmux reporting agent fixture required');
    await this.untilDetached();
    if(!tmuxAttachHistoryVerified(this.history,1))throw new Error('Owned tmux agent display was not attached exactly once and then detached');
    const pane=await this.run(['capture-pane','-p','-J',...(this.sessionSeed?['-S','-']:[]),'-t',alpha.paneId]);
    const log=await this.agentLog(),keys=await this.agentFile('agent.log.keys');
    if(this.sessionSeed)reportingAgentSessionDeliveredOnce(log,keys,pane,[this.sessionSeed]);
    else {
      const prompts=[agent.hold,agent.sent,agent.typed];
      if(image) {
        const upload=reportingAgentUpload(log,agent.attached);
        // The owned sshd has its own root, so its /tmp is inside the fixture and goes with it.
        if(!(await readFile(join(this.ssh.directory,'namespace-root',upload.path))).equals(image))throw new Error('Owned tmux Agent view attachment bytes differ');
        prompts.push(upload.prompt);
      }
      reportingAgentDeliveredOnce(log,keys,pane,prompts,reportingAgentForms(agent.flavour));
    }
  }
  /** After the run: the confirmed draft is in the original pane only (by pane id), once, and that pane is the same process. */
  async verifyChatInput() {
    const chat=this.chat,alpha=this.windows.find(window=>window.name===chat?.window);
    if(!chat || !alpha)throw new Error('Owned tmux Chat fixture required');
    await this.observe();
    const captures=[];
    for(const window of this.windows)captures.push({paneId:window.paneId,text:await this.run(['capture-pane','-p','-J','-t',window.paneId])});
    tmuxChatDeliveredOnce(captures,chat.draft,alpha.paneId);
  }
  /** The app's saved default created the one missing session in the login directory, attached it, and after a disconnect attached that same session again. */
  async verifyDefaultSession() {
    const deadline=performance.now()+5000;
    while(true) {
      await this.observe();
      if(this.defaultHistory.at(-1)===0 || performance.now()>=deadline)break;
      await delay(25);
    }
    if(!this.defaultSession || !tmuxDefaultAttachVerified(this.defaultHistory))throw new Error('Owned tmux default session create, attach, detach and reattach were not observed');
    tmuxDefaultDirectory(await this.run(['list-panes','-s','-t',`=${tmuxDefaultName}`,'-F','#{pane_current_path}']),this.ssh.directory);
  }
  /** The first window's pane entered copy mode and left it, and tmux's newest buffer is exactly the line the app copied. */
  async verifyCopied() {
    await this.observe();
    if(!tmuxCopyModeVerified(this.modes))throw new Error('Owned tmux copy mode was not entered and left');
    // A selected line carries its newline.
    if(await this.run(['show-buffer'])!==`${this.windows[0].marker}\n`)throw new Error('Owned tmux copied line differs');
  }
  /** The native controls arm attaches once, verifies the original window order, and leaves the server intact. */
  async verifyNativeControls() {
    await this.verifyCopied();
    const deadline=performance.now()+5000;
    while(await this.observe()!==0 && performance.now()<deadline)await delay(25);
    if(this.history.join(',')!=='0,1,0' || this.lifecycle || this.defaultSession || this.panelSession ||
      this.views.some(view=>view.zoomed) || this.views.map(view=>view.window).join(',')!=='alpha,beta,alpha,beta')
      throw new Error('Owned tmux native controls did not preserve the original display and windows');
  }
  /**
   * After the split, the app pinched the zoom on and off and swiped to the next window and back: the monitor saw those states last, in that order.
   * Its swipes up and down then moved the focus from the added pane to the original one and back.
   */
  async verifyGestures() {
    await this.observe();
    if(!tmuxGesturesVerified(this.views))throw new Error('Owned tmux pinch zoom, unzoom and two-finger window swipes were not observed');
    if(!this.focus.join().includes('added,original,added'))throw new Error('Owned tmux two-finger pane swipes were not observed');
  }
  metadata() {
    if(this.windows.length!==2)throw new Error('Owned tmux topology required');
    return {binary:this.binary,version:this.version,name:this.name,windows:this.windows.map(({index,name,marker,paneId})=>({index,name,marker,paneId})),lifecycle:[...tmuxLifecycleNames],panelSession:tmuxPanelName,defaultName:tmuxDefaultName,...(this.chat?{chat:this.chat}:{}),...(this.agent?{agent:{...this.agent,sessionSeed:this.sessionSeed}}:{}),...(this.approvals?{approvals:{pane:this.approvals.pane,other:this.approvals.other}}:{})};
  }
  private stopping:Promise<void>|undefined;
  /** Idempotent: every caller observes the one teardown's result. */
  stop() {return this.stopping??=this.stopOnce();}
  private async stopOnce() {
    const server=this.server,serverAtStop=!server?'absent':await server.liveIdentity()?'live':'exited';
    const observation:TmuxTeardownEvidence={serverAtStop,clients:null,processes:null,detached:'not-requested',straysRetired:null,sockets:null,shutdown:'not-requested',exitMs:null};
    let failure:unknown;
    try{await this.endApprovals();}catch(error){failure=error;}
    // A remote client still attached at teardown, such as the app's control-mode Jump
    // binding, first leaves through the original server's own detach, not an SSH signal.
    if(server && serverAtStop==='live')try {
      observation.clients=await this.clients();
      const root=await this.ssh.daemon.liveIdentity();
      const tree=new Set(root?(await descendants(root)).map(item=>item.pid):[]);
      const processes=await this.clientProcesses();
      observation.processes={live:processes.length,inSsh:processes.filter(item=>tree.has(item.pid)).length};
      if(observation.clients) {
        await this.run(['detach-client','-s',`=${this.name}`]).catch(()=>{});
        const until=performance.now()+3000;
        let remaining=observation.clients;
        while(remaining && performance.now()<until){await delay(25);remaining=await this.clients();}
        observation.detached=remaining?'deadline':'all';
      }
    } catch {/* Detach evidence is advisory; SSH retirement below still owns every remote client. */}
    // Remote clients belong to the SSH tree. tmux's clean exit waits for every client
    // connection, so retire that tree before asking the server to shut down.
    // RMUX's foreground daemon belongs to the SSH tree; shut it down before retiring that tree.
    if(this.binary==='tmux')try{await this.ssh.retire();}catch(error){failure=error;}
    try {
      if(server && serverAtStop==='live') {
        // Retire any remaining owned client that would hold the server's clean exit.
        // The private executable and PID/start check exclude other processes.
        observation.straysRetired=0;
        for(const item of await this.clientProcesses()) {
          if((await identity(item.pid))?.start!==item.start)continue;
          try{process.kill(item.pid,'SIGKILL');observation.straysRetired++;}catch{/* Already gone. */}
        }
        observation.sockets=this.serverPid?await socketCount(this.serverPid):null;
        // Ask the original server to exit through its own socket and require its namespaced
        // supervisor to report that exit as clean; the reply can race the shutdown itself.
        const started=performance.now();
        await this.run(['kill-server']).catch(()=>{});
        const code=await Promise.race([server.done.then(value=>value,()=>null),delay(10_000).then(()=>'deadline' as const)]);
        observation.exitMs=Math.min(60_000,Math.round(performance.now()-started));
        observation.shutdown=code==='deadline'?'deadline':code===0?'clean':'unclean';
        if(code==='deadline')await stopOwnedTree(server,'tmux',true);
        else if(code!==0)throw new Error('Owned tmux server exited uncleanly');
      }
    } catch(error){failure??=error;}
    if(this.binary==='rmux')try{await this.ssh.retire();}catch(error){failure??=error;}
    try{await this.retireSurvivors();}catch(error){failure??=error;}
    try{await this.ssh.stop();}catch(error){failure??=error;}
    if(failure) {
      try{console.error('Owned tmux teardown '+JSON.stringify(tmuxTeardownObservation(observation,failure,server)));}catch{/* Keep the original failure. */}
      throw failure;
    }
  }
  /** The original server and pane processes, by PID and start time only, must be gone. */
  private async retireSurvivors() {
    const saved=[this.serverPid,...this.windows.map(window=>window.pane)].filter((value):value is OwnedPid=>!!value?.pid);
    const present=async(item:OwnedPid)=>{const current=await identity(item.pid);return current?.start===item.start && !['Z','X'].includes(current.state);};
    const deadline=performance.now()+3000;
    while((await Promise.all(saved.map(present))).some(Boolean) && performance.now()<deadline)await delay(25);
    const survivors=(await Promise.all(saved.map(async item=>await present(item)?item:undefined))).filter((value):value is OwnedPid=>!!value);
    if(!survivors.length)return;
    for(const item of survivors)if(await present(item))try{process.kill(item.pid,'SIGKILL');}catch{/* Already gone. */}
    throw new Error('Owned tmux process survived teardown');
  }
}

async function socketCount(saved:OwnedPid) {
  try {
    const current=await identity(saved.pid);
    if(current?.start!==saved.start)return null;
    const entries=await readdir(`/proc/${saved.pid}/fd`);
    if(entries.length>4096)return null;
    let count=0;
    for(const entry of entries)if((await readlink(`/proc/${saved.pid}/fd/${entry}`).catch(()=>'')).startsWith('socket:'))count++;
    return count;
  } catch {return null;}
}
