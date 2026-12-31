import {useCallback, useEffect, useId, useMemo, useRef, useState} from 'react';
import {approvalRecorder} from './agentDialogApproval';
import {ArrowLeft,Cpu,Crosshair,Ellipsis,History,Info,ListChecks,List,LogIn,Maximize2,MessageSquare,MessagesSquare,Play,Search,SquarePlus,TerminalSquare,Undo2} from 'lucide-react';
import AgentMenuItem from './AgentMenuItem';
import {rewindNotes,useRewind} from './useRewind';
import {adoptDraft,adoptFreshReceipt,draftKey,freshName as freshDraftName,herdrRuntimeId,holdDraft,paneDraftKey,readDraft,saveDraft,useDraftHydration} from './agentDrafts';
import ChatPanel, {type BoundConversation, type BoundRecords} from './ChatPanel';
import {cachedBinding, forgetBinding, rememberBinding} from './agentConversationCache';
import {agentNames, storedImages} from './agentImagePreferences';
import {latestPromptDigests,noPromptDigests,type PromptDigests} from './agentPromptDigests';
import AgentComposer, {type ComposerProof} from './AgentComposer';
import HerdrAgentsPanel, {EnterSessionButton} from './HerdrAgentsPanel';
import {AgentLaunch,AgentLaunchFlow,AgentResume,HerdrWorkspaceCreate,HerdrWorktreeCreate,resumeRequest,type OpenTerminal} from './HerdrWorkspaceCreateDialog';
import AgentStartFolder from './AgentStartFolder';
import AgentStarting from './AgentStarting';
import {startingDone,type Starting} from './startingProgress';
import {knownDirectories,validAbsolutePath,validSessionId} from './herdrCreate';
import {herdrFocusAction} from './multiplexerTabs';
import AgentSwitcher from './AgentSwitcher';
import {agentSwitchShortcut,useCapturedShortcut} from './keyboard';
import {focusedPane,type LinkedAgent} from './herdrPaneLink';
import AgentApprovalDock from './AgentApprovalDock';
import AgentOpenCodeDock from './AgentOpenCodeDock';
import AgentCodexDock from './AgentCodexDock';
import AgentFreshInput,{matchesFreshPane} from './AgentFreshInput';
import AgentKimiComposer from './AgentKimiComposer';
import AgentAntigravity from './AgentAntigravity';
import AgentNativeCodex from './AgentNativeCodex';
import AgentPickerDock, {hasDialogProfile, type ScreenSource} from './AgentPickerDock';
import AgentHistory from './AgentHistory';
import {publishAnswerGuard, publishAnswerScreen, publishBlockingQuestionGuard, publishDockSlot, publishRewindGuard, publishTaskGuard, useComposerControl, useDialogOpen} from './agentDialogAnswer';
import {geminiReport, hostScreen, herdrStillRuns, herdrStillWaits, hostRead, type HerdrAgentTarget} from './agentHerdrAnswer';
import {parseSnapshot, reportedStateNames, type AgentSession} from './AgentPanel';
import {fixedModelAgent, listsOnOpen, modelAgent, paneModelAgent, reportedModelAgent} from './agentModels';
import AgentModelChip from './AgentModelChip';
import {useAgentModelPicker} from './useAgentModelPicker';
import {useScreenValue} from './usePromptSuggestion';
import {readAgyFooter, readClaudeModeRow, readGeminiFooterModel, readOpenCodeModelRow} from './agentInputLift';
import {useNames} from './agentSessionNames';
import {reportKey} from './agentReports';
import {conversationAgents, conversationSource, recordsAgents, startupConversationSource} from './agentConversationSource';
import {parseHerdrObserved, parseTerminalSnapshot, type PermissionMode, type TerminalInputLabels, type ZellijTarget} from './ChatTerminalInput';
import {herdrPaneIdentity,onServer,zellijPane} from './agentPaneIdentity';
import {StatusRing, herdrTones, reportedTones} from './AgentStatus';
import {herdrStatusKeys, useHerdrNavigation, type LiveAgent} from './useHerdrNavigation';
import {formatRelativeTime, pathBasename, useNow} from './relativeTime';
import {WaitingLabel, waitingFirst, waitingKeys, waitingKind} from './AgentWaiting';
import {AgentHeaderPills, AgentSessionDetails} from './AgentHeaderPills';
import {AgentHeaderRegion} from './AgentHeaderRegion';
import AgentInfoSheet from './AgentInfoSheet';
import type {AgentSessionInfo} from './agentSession';
import type {LiveState} from './AgentWorkingRow';
import {backgroundLine, outranksPane} from './agentBackground';
import {noReading, type Reading} from './AgentReading';
import {bindProtectedInvoke, captureAccess, useAccessSnapshot, type AccessLease} from './access';
import type {HerdrNavigationTarget} from './bridge';
import {formatNumber, t, useUi} from './i18n/core';
import './AgentTokens.css';
import './AgentView.css';
import {CompanionMenuRows,useCompanionUpdateNotice} from './CompanionUpdateNotice';
import './AgentChrome.css';

const goalStatuses = {active:'agentGoalActive', paused:'agentGoalPaused', complete:'agentGoalComplete', completed:'agentGoalComplete', blocked:'agentGoalBlocked', budget_limited:'agentGoalBudgetLimited', usage_limited:'agentGoalUsageLimited'} as const;
/** What the view shows: a conversation, who it belongs to and, for a Herdr pick, how to enter its pane.
 * `linked` marks the agent of the focused pane; any other pick is the user's own choice and says so. */
type Selection = {row?:AgentSession;history?:boolean;resume?:{agent:'claude'|'codex';id:string};conversation:BoundConversation;cwd?:string;title?:string;place?:string;status?:keyof typeof herdrStatusKeys;linked?:boolean;focusKey?:string;enter?:{server:string;target:HerdrNavigationTarget}};
function herdrSelection(row:LinkedAgent,server:string,extra:Partial<Selection>):Selection {
  const agent=row.agent_session.agent as BoundConversation['agent'];
  return {cwd:row.cwd ?? undefined,title:[agentNames[agent],row.cwd && pathBasename(row.cwd)].filter(Boolean).join(' · '),status:row.agent_status,
    conversation:Object.freeze({agent,path:row.agent_session.value,herdr:{herdrSession:server,paneId:row.pane_id,terminalId:row.terminal_id}}),...extra};
}
function geminiSelection(herdr:{herdrSession:string;paneId:string;terminalId:string},cwd:string|null|undefined,id:string,reference:string,extra:Partial<Selection>):Selection {
  return {cwd:cwd ?? undefined,title:[agentNames.gemini,cwd && pathBasename(cwd)].filter(Boolean).join(' · '),
    conversation:Object.freeze({agent:'gemini',path:reference,reference:true,herdr,report:{sessionId:id,agent:'Gemini CLI'}}),...extra};
}
/** The state Herdr's flags would name, from a report: Herdr lists no agent for a Gemini CLI pane on Node 24 or newer. */
const reportedStatuses = {working:'working', needs_attention:'blocked', done:'idle'} as const;
/** `partial` is an agent the view names but cannot follow as a conversation; `records` is what a records-only adapter wrote for that session, shown read-only. */
type TmuxEvidence = Readonly<{scope: string; observed: string}>;
type Binding = {kind: 'finding'} | {kind: 'none'} | {kind: 'partial'; row: AgentSession; records?: BoundRecords}
  | {kind:'startup';conversation:BoundConversation;tmuxEvidence:TmuxEvidence;checking?:true}
  | {kind: 'bound' | 'rechecking'; row: AgentSession; conversation: BoundConversation; tmuxEvidence?: TmuxEvidence};

function recheckDraft(binding: Binding, scope: string | undefined, observed?: string): Binding {
  if ((binding.kind !== 'bound' && binding.kind !== 'rechecking' && binding.kind!=='startup') || !binding.tmuxEvidence || binding.tmuxEvidence.scope !== scope
    || (observed !== undefined && binding.tmuxEvidence.observed !== observed)) return {kind:'none'};
  if(binding.kind==='startup')return binding.checking?binding:{...binding,checking:true};
  return binding.kind === 'rechecking' ? binding : {...binding, kind:'rechecking'};
}
/** The program a tmux pane runs while its agent has not reported yet (`#{pane_current_command}`, as the host reads it), by the agent whose dialogs the card reads. */
const paneAgents: Readonly<Record<string, string>> = {claude: 'Claude Code', codex: 'Codex'};
const sameSource = (left: BoundConversation | BoundRecords | undefined, right: BoundConversation | BoundRecords) => !!left && left.path === right.path && left.agent === right.agent && left.reference===right.reference && left.transcriptSessionId===right.transcriptSessionId && left.report?.sessionId === right.report?.sessionId && left.report?.paneId === right.report?.paneId && left.report?.paneServer === right.report?.paneServer;

/** A plain session has no pane to name. Its agent is the report whose `paneTty` the host proves to be the foreground of
 * the session's own terminal (#1422); of one process's reports the newest, which the snapshot lists first. */
async function typedAgentReport(invoke: ReturnType<typeof bindProtectedInvoke>, sessionId: string, reports: AgentSession[]) {
  const tried = new Set<string>();
  // shortcut: one host proof per agent process that names no pane, on every read; a batched command if hosts collect many.
  for (const row of reports) {
    const key = JSON.stringify(row.paneTty);
    if (row.paneId !== null || !row.paneTty || row.processGone || tried.has(key)) continue;
    tried.add(key);
    const proof = await invoke<{bound?: unknown}>('pty_foreground_proof', {sessionId, agent: row.paneTty}).catch(() => undefined);
    if (proof?.bound === true) return row;
  }
  return undefined;
}

/** Another view of the same live session: the agent conversation that hook reports tie to this terminal's pane.
 * It never writes unconfirmed input; native actions use the bound or reviewed launch path. */
export default function AgentView({sessionId, hostKey, shown, full, onToggleFull, tmux, paneServer, tmuxSession, zellijSession, launchedTerminal, launchDraft, herdrSession, herdrLaunch, terminalInput, terminal, images: imagePreferences, onShowTerminal, onEnterHerdr, onOpenCompanion, onOpenCompanionUpdate, onOpenTerminal,nativeCodexOffered=false}: {
  sessionId: string; /** The saved host, whose names for sessions apply; the session itself when absent. */hostKey?: string; shown: boolean; /** The Agent view has the whole window: the app bars around it are hidden. */full?: boolean; onToggleFull?: () => void; tmux: boolean; /** `tmux:<label>` of the attached server: a report of another server is not this terminal's. */paneServer?: string; /** The tmux or rmux session the terminal is attached to: the New agent flow opens its windows there. */tmuxSession?: string; /** The Zellij session the terminal is attached to: an agent report that names one of its panes ties the conversation to it. */zellijSession?: string; /** The identifier `LAZYSH_TERMINAL` carried when this terminal was started by New agent without a multiplexer: the one report that names it is this terminal's. */launchedTerminal?: string; launchDraft?:import('./terminal').LiveSession['launchDraft']; herdrSession?: string; herdrLaunch?: boolean; terminalInput?: TerminalInputLabels; /** The session's terminal, whose screen shows a dialog no hook or transcript describes. */ terminal?: ScreenSource; onShowTerminal: () => void;
  images?: ReturnType<typeof storedImages>;
  nativeCodexOffered?:boolean;
  onEnterHerdr?:(name:string,target:HerdrNavigationTarget,owner:AccessLease,current:()=>boolean)=>Promise<void>;onOpenCompanion?:()=>void;onOpenCompanionUpdate?:()=>void;/** Opens the new terminal session of a New agent launch in a session with no multiplexer. */onOpenTerminal?:OpenTerminal;
}) {
  useUi();
  const rmuxFamily = paneServer?.startsWith('rmux:') === true;
  const rmux = rmuxFamily && terminalInput?.backend === 'rmux';
  const followsTmuxPane = tmux || rmux;
  useAccessSnapshot();
  const [access] = useState(captureAccess);
  const invoke = useMemo(() => bindProtectedInvoke(access), [access]);
  const [binding, setBinding] = useState<Binding>({kind: 'finding'});
  const directScope = tmux && !herdrSession && !zellijSession ? JSON.stringify([sessionId,paneServer,tmuxSession]) : undefined;
  const [paneCommand, setPaneCommand] = useState<string>();
  const [paneId, setPaneId] = useState<string>();
  const [zellijIdle, setZellijIdle] = useState<{command: string; paneId: string}>();
  const [freshPid, setFreshPid] = useState<number>();
  // The last pane read that named a fresh agent's process, and whether a failed read is being waited out since.
  const freshRead = useRef<{scope:string;observed:string}|undefined>(undefined);
  const [freshStale, setFreshStale] = useState(false);
  const [sessions,setSessions] = useState<AgentSession[]>([]);
  const [picked,setPicked] = useState<Selection>();
  const [selecting,setSelecting] = useState(false);
  const [choosing,setChoosing] = useState(false);
  const [unavailable,setUnavailable] = useState(false);
  const [menu,setMenu] = useState(false);
  const [launching,setLaunching] = useState(false);
  const [nativeCodex,setNativeCodex]=useState(false);
  useEffect(()=>{if(!shown||!nativeCodexOffered)setNativeCodex(false);},[shown,nativeCodexOffered]);
  const trigger = useRef<HTMLButtonElement>(null);
  const companionNotice=useCompanionUpdateNotice({sessionId,visible:shown});
  const [resuming,setResuming] = useState<ReturnType<typeof resumeRequest>>();
  const [starting,setStarting] = useState<Starting>();
  const [initialImages] = useState(storedImages);
  const images = imagePreferences ?? initialImages;
  const [history,setHistory] = useState<string>();
  const menuId = useId();
  const [turnWorking,setTurnWorking] = useState(false);
  const [usage,setUsage] = useState<Record<string,number|string>>();
  const [prompts,setPrompts] = useState<string[]>([]);
  const [queuedPrompts,setQueuedPrompts] = useState<string[]>([]);
  const [submission,setSubmission] = useState(0);
  const [statusSlot,setStatusSlot] = useState<HTMLElement|null>(null);
  const [childOpen,setChildOpen]=useState<'conversation'|'workflow'>();
  const [digestState,setDigestState]=useState<{owner:string;value:PromptDigests}>();
  const trackUsage = useCallback((next?:Record<string,number|string>)=>setUsage(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next),[]);
  // Guarded Herdr follows this display's pane; stock Herdr follows the server's shared focus.
  const navigation=useHerdrNavigation({sessionId,herdrSession,visible:shown && !!herdrSession,intervalMs:3000,clientFocus:'verified'});
  // Only a read made while the view is shown says anything about the pane focused now.
  const hiddenData=useRef<unknown>(null);
  if(!shown)hiddenData.current=navigation.data;
  const readable=shown && navigation.data!==hiddenData.current && navigation.lease.current();
  const focus=herdrSession && readable && !navigation.agentFailure ? focusedPane(navigation.data) : undefined;
  const fresh=!herdrSession || !!focus;
  // What the companion's report of the followed agent says it waits for: Herdr's own status has the wait but not its kind.
  // The same read names every live agent in the switcher: a report carries the session's title.
  const [herdrReports, setHerdrReports] = useState<AgentSession[]>([]);
  useEffect(() => {
    if (!shown || !herdrSession) {setHerdrReports([]); return;}
    let alive = true;
    const read = async () => {
      try {const rows = parseSnapshot(await invoke('agent_snapshot', {sessionId})); if (alive) setHerdrReports(rows);}
      catch {if (alive) setHerdrReports([]);}
    };
    void read();
    const timer = setInterval(() => void read(), 5000);
    return () => {alive = false; clearInterval(timer);};
  }, [shown, herdrSession, invoke, sessionId]);
  const lastFocus=useRef<{key:string;sessionId:string;server:string}|undefined>(undefined);
  // A terminal whose focused Herdr pane was linked to a conversation before starts from that link (memory only, like the messages):
  // its conversation is read read-only until the first live reading of the focused pane confirms or drops it.
  const herdrKey=`herdr:${sessionId}`;
  const linkedRef=useRef<Selection|undefined>(herdrSession ? cachedBinding<Selection>(herdrKey) : undefined);
  const unchecked=useRef(!!linkedRef.current);
  if(focus || navigation.agentFailure)unchecked.current=false;
  // Herdr reports no session for Gemini CLI: the companion's report of the focused pane names it, and its conversation is read by reference.
  const focusedTerminal=focus && !focus.link && (!focus.agent || focus.agent.agent==='gemini') ? navigation.data?.snapshot?.panes.find(pane=>pane.focused) : undefined;
  const gemini=focusedTerminal && navigation.data ? geminiReport(herdrReports,navigation.data.server,focusedTerminal.pane_id) : undefined;
  const geminiId=gemini?.sessionId;
  const [geminiSource,setGeminiSource]=useState<{id:string;path:string}>();
  useEffect(()=>{
    if(!geminiId || geminiSource?.id===geminiId)return;
    let alive=true;
    // A refused or missing reference is asked for again with the next read of the reports.
    void conversationSource(invoke,sessionId,'gemini',geminiId).then(found=>{if(alive && found)setGeminiSource({id:geminiId,path:found.path});},()=>undefined);
    return()=>{alive=false;};
  },[geminiId,herdrReports,geminiSource,invoke,sessionId]);
  if(!herdrSession)linkedRef.current=undefined;
  else if(focus){
    lastFocus.current={key:focus.key,sessionId,server:herdrSession};
    let next=focus.link && navigation.data ? herdrSelection(focus.link,navigation.data.server,{place:focus.place,linked:true}) : undefined;
    if(focusedTerminal?.terminal_id && navigation.data) {
      const previous=linkedRef.current,held=previous?.conversation;
      const at={herdrSession:navigation.data.server,paneId:focusedTerminal.pane_id,terminalId:focusedTerminal.terminal_id};
      if(gemini && geminiSource && geminiSource.id===geminiId)next=geminiSelection(at,focusedTerminal.cwd,gemini.sessionId,geminiSource.path,{place:focus.place,linked:true,status:focus.agent?.agent_status ?? reportedStatuses[gemini.state]});
      // Until the reports or the reference are read again, the link of this very pane stays; the host checks every key itself.
      else if(held?.agent==='gemini' && held.herdr?.paneId===at.paneId && held.herdr.terminalId===at.terminalId && (!herdrReports.length || held.report?.sessionId===geminiId))next=previous;
    }
    if(JSON.stringify(next)!==JSON.stringify(linkedRef.current)){linkedRef.current=next;if(next)rememberBinding(herdrKey,next);else forgetBinding(herdrKey);}
  }
  const focusKey=focus?.key;
  // Focus moved to another pane, tab or workspace: a hand-picked conversation and an open list no longer apply.
  useEffect(()=>{if(herdrSession && focusKey!==undefined){setPicked(previous=>previous && previous.focusKey!==focusKey?undefined:previous);setChoosing(false);}},[herdrSession,focusKey]);
  const [info,setInfo] = useState<AgentSessionInfo>();
  // Full history is remembered per device and per terminal; a search is not.
  const fullKey=`lazysh.agentView.full.${sessionId}`;
  const [reading,setReading]=useState<Reading>(()=>{try{return {...noReading,full:localStorage.getItem(fullKey)!=='0'};}catch{return noReading;}});
  const changeReading=useCallback((next:Reading)=>{setReading(next);try{localStorage.setItem(fullKey,next.full?'1':'0');}catch{/* The choice then lasts until the view closes. */}},[fullKey]);
  const [infoOpen,setInfoOpen] = useState(false);
  const request=useRef(0);
  const active=useRef({sessionId,shown});active.current={sessionId,shown};
  // A terminal whose pane was bound before starts from that binding: its conversation is read (read-only, last known messages first)
  // while the binding is checked again. Nothing that acts on the pane (composer, docks) waits on anything but the check.
  const retained = useRef<{id:string;conversation:BoundConversation} | undefined>(herdrSession ? undefined : cachedBinding(sessionId));
  useEffect(() => {
    if (!shown) {setSelecting(false);return;}
    // Under Herdr the live agents are the evidence; stale hook reports (no pane identity) are not listed.
    if (herdrSession) {setSessions([]);setBinding({kind:'none'});return;}
    let alive = true, flight = false;
    async function bind() {
      if (flight || document.visibilityState === 'hidden' || !access.current()) return;
      flight = true;
      let observed: string | undefined;
      try {
        const holdOnReadFailure = (error: unknown) => {
          if (alive && access.current()) setBinding(previous=>recheckDraft(previous,directScope));
          throw error;
        };
        // A successful terminal read can still show a pane change when the report read was refused.
        const [snapshot, terminal] = await Promise.allSettled([
          invoke('agent_snapshot', {sessionId}).catch(holdOnReadFailure),
          followsTmuxPane ? invoke('tmux_chat', {sessionId, action: {kind: 'snapshot'}}).catch(holdOnReadFailure) : undefined,
        ]);
        if (!alive || !access.current()) return;
        if (terminal.status === 'rejected') throw terminal.reason;
        const destination = followsTmuxPane ? parseTerminalSnapshot(terminal.value) : undefined;
        if (destination) observed = JSON.stringify([destination.destination,destination.paneCommand,destination.freshPid]);
        if (snapshot.status === 'rejected') throw snapshot.reason;
        const reports = parseSnapshot(snapshot.value).filter(row => onServer(row, paneServer));
        setSessions(reports.filter(row=>row.agent in conversationAgents && reports.filter(other=>other.sessionId===row.sessionId).length===1));
        // Pane identity is the evidence: TMUX_PANE ties a hook report to this tmux terminal; in a Zellij session, the one report that names a pane of it; in a terminal New agent launched, the one report that names its `LAZYSH_TERMINAL` identifier.
        const own = zellijSession ? reports.filter(row => zellijPane(row.paneId)?.session === zellijSession) : launchedTerminal ? reports.filter(row => row.paneId === `lazysh:${launchedTerminal}`) : [];
        const pane = destination ? destination.destination.paneId : own.length === 1 ? own[0].paneId ?? undefined : undefined;
        const matching = pane === undefined ? [] : reports.filter(row => row.paneId === pane);
        const row = matching.length===1 ? matching[0]
          : terminalInput?.backend==='pty' && !launchedTerminal ? await typedAgentReport(invoke, sessionId, reports) : undefined;
        const agent = row && conversationAgents[row.agent as keyof typeof conversationAgents];
        const recordsAgent = row && recordsAgents[row.agent as keyof typeof recordsAgents];
        let conversation:BoundConversation | undefined, records:BoundRecords | undefined;
        let startup:BoundConversation|undefined;
        let sourceUnavailable = false, startupUnavailable=false;
        if (row && (agent || recordsAgent)) {
          try {
            const found = await conversationSource(invoke, sessionId, (agent ?? recordsAgent)!, row.sessionId);
            // The report's own pane is the evidence for OpenCode; Claude Code and Codex also name it in the reported history.
            if (found && (found.paneId === undefined || found.paneId === row.paneId)) {
              const source = {path: found.path,...(found.reference ? {reference: true as const} : {}),...(found.transcriptSessionId ? {transcriptSessionId: found.transcriptSessionId} : {}),report:{sessionId:row.sessionId,agent:row.agent,paneId:pane,paneServer}};
              if (agent) conversation=Object.freeze({agent, ...source}); else if (recordsAgent) records=Object.freeze({agent: recordsAgent, ...source});
            }
          } catch {sourceUnavailable = true;}
        }
        const prior=retained.current?.conversation;
        const promotion=conversation && prior?.startup && prior.report?.sessionId===conversation.report?.sessionId
          ? {before:prior,after:conversation,proof:prior.startup} : undefined;
        let verifiedPromotion=false;
        // A wrapper can own the pane PID. The native lookup checks the actual foreground Claude process.
        if(directScope && destination && pane && (matching.length===0 || promotion)){
          const witness=await startupConversationSource(invoke,sessionId).catch(()=>{startupUnavailable=true;});
          if(!alive||!access.current())return;
          if(witness && witness.paneId===pane && JSON.stringify(witness.destination)===JSON.stringify(destination.destination)){
            if(promotion){
              verifiedPromotion=sameSource(promotion.before,promotion.after) && witness.sessionId===promotion.before.report?.sessionId
                && witness.reference===promotion.before.path && witness.reportedAt===promotion.proof.reportedAt
                && JSON.stringify(witness.destination)===JSON.stringify(promotion.proof.destination);
            }else if(!reports.some(report=>report.sessionId===witness.sessionId)){
              startup=Object.freeze({agent:'claude',path:witness.reference,reference:true,
                report:{sessionId:witness.sessionId,agent:'Claude Code',paneId:pane,paneServer},
                startup:{destination:witness.destination,reportedAt:witness.reportedAt}});
            }
          }
        }
        if(!alive||!access.current())return;
        if(promotion && !verifiedPromotion){conversation=undefined;sourceUnavailable=true;}
        if (conversation && retained.current && !retained.current.conversation.startup && sameSource(retained.current.conversation, conversation)) conversation = retained.current.conversation;
        if (conversation && row) rememberBinding(sessionId, {id: row.sessionId, conversation}); else forgetBinding(sessionId);
        // The launch's unique pane identity owns this draft. Leave a pre-existing conversation draft intact.
        if (alive && access.current() && launchDraft?.text && !launchDraft.preserve && launchedTerminal && conversation?.report?.paneId===`lazysh:${launchedTerminal}`) {
          const key=draftKey(hostKey??sessionId,conversation.agent,conversation.report.sessionId);
          if(readDraft(key))launchDraft.preserve=true;
          else {
            saveDraft(key,{text:launchDraft.text});
            launchDraft.text='';
          }
        }
        // Zellij names no pane for an agent that reported nothing: the one pane of the session that runs such an agent is it.
        let idle: {command: string; paneId: string} | undefined;
        if (!row && zellijSession) {
          const panes = await invoke<{id: number; command: string}[]>('zellij_panes', {sessionId, name: zellijSession}).catch(() => undefined);
          if(!alive||!access.current())return;
          const running = Array.isArray(panes) ? panes.filter(item => paneModelAgent(item.command)) : [];
          if (running.length === 1) idle = {command: running[0].command, paneId: `zellij:${zellijSession}:${running[0].id}`};
        }
        setZellijIdle(idle);
        setPaneCommand(destination?.paneCommand);
        setPaneId(destination?.destination.paneId);
        setFreshPid(destination?.freshPid);
        freshRead.current = destination?.freshPid && directScope && observed ? {scope: directScope, observed} : undefined;
        setFreshStale(false);
        setBinding(previous => {
          if(startup && directScope && observed)return {kind:'startup',tmuxEvidence:{scope:directScope,observed},
            conversation:previous.kind==='startup'&&!previous.checking&&previous.tmuxEvidence.observed===observed
              && previous.conversation.startup?.reportedAt===startup.startup?.reportedAt&&sameSource(previous.conversation,startup)?previous.conversation:startup};
          if(previous.kind==='startup'&&(startupUnavailable||row?.sessionId===previous.conversation.report?.sessionId&&row?.agent==='Claude Code'&&!conversation))
            return recheckDraft(previous,directScope,observed);
          if (!row) return {kind:'none'};
          if (records) return {kind:'partial',row,records:previous.kind==='partial' && sameSource(previous.records,records) ? previous.records : records};
          if (conversation) return {
            kind:'bound', row,
            conversation:previous.kind==='bound' && sameSource(previous.conversation,conversation) ? previous.conversation : conversation,
            tmuxEvidence:directScope && observed ? {scope:directScope,observed} : undefined,
          };
          if (sourceUnavailable && (previous.kind==='bound'||previous.kind==='rechecking') && previous.row.sessionId===row.sessionId && previous.row.agent===row.agent) {
            const draft = recheckDraft(previous,directScope,observed);
            if (draft.kind==='rechecking') return draft;
          }
          return {kind:'partial',row};
        });
      } catch {
        if (alive && access.current()) {
          setSessions([]);setBinding(previous=>recheckDraft(previous,directScope,observed));
          // A failed read is no evidence that the fresh pane's process changed: its editor stays, unbound, until a read says so.
          const last=freshRead.current;
          if(last && last.scope===directScope && (observed===undefined || observed===last.observed))setFreshStale(true);
          else {freshRead.current=undefined;setFreshStale(false);setPaneCommand(undefined);setPaneId(undefined);setFreshPid(undefined);}
        }
      } finally { flight = false; }
    }
    void bind();
    const timer = setInterval(() => void bind(), 5000);
    return () => {alive = false; request.current++; clearInterval(timer);};
  }, [shown, sessionId, followsTmuxPane, paneServer, zellijSession, launchedTerminal, launchDraft, hostKey, herdrSession, terminalInput?.backend, invoke, access, directScope]);
  useEffect(()=>{
    if(!menu)return;
    if(!shown){setMenu(false);return;}
    const close=(event:Event)=>{const escape=event.type==='keydown';if(escape?(event as KeyboardEvent).key==='Escape':!(event.target as Element).closest('.agent-view-menu,.agent-view-header')){setMenu(false);if(escape)trigger.current?.focus();}};
    document.addEventListener('keydown',close);document.addEventListener('pointerdown',close);
    return()=>{document.removeEventListener('keydown',close);document.removeEventListener('pointerdown',close);};
  },[menu,shown]);
  async function openSession(chosen:AgentSession) {
    if(selecting || !shown || !access.current())return;
    const id=++request.current;setSelecting(true);setUnavailable(false);
    const owns=()=>request.current===id && active.current.shown && active.current.sessionId===sessionId && access.current();
    try {
      const agent=conversationAgents[chosen.agent as keyof typeof conversationAgents];
      const source=await conversationSource(invoke,sessionId,agent,chosen.sessionId);
      if(!owns())return;
      const reports=parseSnapshot(await invoke('agent_snapshot',{sessionId}));
      const matches=reports.filter(row=>row.sessionId===chosen.sessionId);
      if(!owns())return;
      if(!source || matches.length!==1 || matches[0].agent!==chosen.agent) {setUnavailable(true);return;}
      setPicked({row:matches[0],conversation:Object.freeze({agent,path:source.path,...(source.reference ? {reference:true as const} : {}),...(source.transcriptSessionId ? {transcriptSessionId:source.transcriptSessionId} : {}),report:{sessionId:chosen.sessionId,agent:chosen.agent}})});
    } catch {if(owns())setUnavailable(true);}
    finally {if(owns())setSelecting(false);}
  }
  const manual=picked && (!herdrSession || picked.focusKey===lastFocus.current?.key) ? picked : undefined;
  // Without a fresh read of the focused pane nothing is known to belong to it, so no link is shown.
  const linkedKept=herdrSession?linkedRef.current:undefined;
  const linked=fresh?linkedKept:undefined;
  const selected=manual ?? (choosing ? undefined : linked);
  // A Herdr pane whose Claude Code or Codex has not reported a session yet has an empty chat to wait in, not the list of agents.
  const pending=!!herdrSession && !selected && !choosing && !!focus?.agent && !focus.agent.agent_session && (focus.agent.agent==='claude' || focus.agent.agent==='codex');
  const row = selected ? selected.row : (binding.kind === 'bound' || binding.kind === 'partial' ? binding.row : undefined);
  const startup=!selected&&binding.kind==='startup'&&binding.tmuxEvidence.scope===directScope?binding:undefined;
  const conversation=selected?.conversation ?? (binding.kind==='bound'?binding.conversation:startup&&!startup.checking?startup.conversation:undefined);
  const reader=!!conversation;
  // Only a link verified by this view can keep its editor during a failed focus read.
  const recheckingHerdr=!!herdrSession && !selected && !fresh && !choosing && !!linkedKept?.linked
    && navigation.failure?.host===sessionId && lastFocus.current?.sessionId===sessionId
    && lastFocus.current.server===herdrSession && access.current();
  const rechecking=recheckingHerdr || (!selected && access.current() && (!!startup?.checking
    || binding.kind==='rechecking' && !!directScope && binding.tmuxEvidence?.scope===directScope));
  // Before the first check of a remembered binding its conversation is shown (and read), nothing else.
  const remembered=!reader && !selected && (herdrSession ? unchecked.current && !!linkedKept : binding.kind==='finding' && !!retained.current);
  // A records-only adapter's records stay read-only: no composer and no header tools, which are for a conversation the view follows. Kimi Code alone gets the dock, for its approvals and rewind.
  const records=!selected && binding.kind==='partial' ? binding.records : undefined;
  // The composer's bound input also answers the open dialog. Before every key the pane is read again, and nothing is sent
  // unless the same reported session still needs the user, so a dialog answered in the terminal first gets no stray key.
  const paneGuard = useCallback(async () => {
    const paneId = row?.paneId;
    return !!paneId && shown && access.current() && parseTerminalSnapshot(await invoke('tmux_chat', {sessionId, action: {kind: 'snapshot'}})).destination.paneId === paneId;
  }, [row?.paneId, shown, access, invoke, sessionId]);
  // The state the hook reports for the pane's session, only while the same pane still shows that same session.
  const reportedState = useCallback(async () => {
    if (!await paneGuard()) return undefined;
    const rows = parseSnapshot(await invoke('agent_snapshot', {sessionId})).filter(item => item.paneId === row?.paneId && onServer(item, paneServer));
    return rows.length === 1 && rows[0].sessionId === row?.sessionId && access.current() ? rows[0].state : undefined;
  }, [paneGuard, paneServer, row?.paneId, row?.sessionId, access, invoke, sessionId]);
  const answerGuard = useCallback(async () => await reportedState() === 'needs_attention', [reportedState]);
  // A request to stop a task is typed text and Enter: it needs the same pane still showing the same reported session, and no
  // dialog open, because Enter would answer one.
  const taskGuard = useCallback(async () => {const state = await reportedState(); return state !== undefined && state !== 'needs_attention';}, [reportedState]);
  // `/model` from the options: the agent opens its own model list, which the view shows as a card (or the terminal does).
  const composerControl = useComposerControl(sessionId);
  const [modelAsked, setModelAsked] = useState(false);
  useEffect(() => {if (!modelAsked) return; const timer = setTimeout(() => setModelAsked(false), 8000); return () => clearTimeout(timer);}, [modelAsked]);
  const askingModel = useRef(false);
  const askModel = () => {
    if (askingModel.current || modelAsked || row?.state === 'needs_attention' || !composerControl?.ready || composerControl.busy) return;
    askingModel.current = true;
    setMenu(false);
    void composerControl.answer({kind: 'send', text: '/model'}).then(setModelAsked).finally(() => { askingModel.current = false; });
  };
  const answerable = tmux && !selected && row?.state === 'needs_attention';
  const taskable = childOpen !== 'conversation' && tmux && !selected && !!row && row.state !== 'needs_attention';
  useEffect(() => {publishTaskGuard(sessionId, taskable ? taskGuard : undefined); return () => publishTaskGuard(sessionId, undefined);}, [sessionId, taskable, taskGuard]);
  // The followed agent of a Herdr pane: its permission requests and questions (Claude Code) and its dialogs are answered here; Herdr names the pane, not a tmux id.
  const followedAgent = selected?.conversation.agent === 'claude' || selected?.conversation.agent === 'codex' || selected?.conversation.agent === 'gemini' ? selected.conversation.agent : undefined;
  const followedSession = selected?.conversation.report?.sessionId ?? selected?.conversation.path;
  const followed = herdrSession && selected?.linked && followedAgent ? selected.conversation.herdr : undefined;
  const herdrAgent = useMemo<HerdrAgentTarget | undefined>(() => followed && selected && followedAgent ? {server: followed.herdrSession, pane: followed.paneId, terminal: followed.terminalId, agent: followedAgent, agentSessionId: followedSession!} : undefined,
    [followed?.herdrSession, followed?.paneId, followed?.terminalId, followedAgent, followedSession]);
  const herdrClaude = herdrAgent?.agent === 'claude' ? herdrAgent : undefined;
  const herdrCodex = herdrAgent?.agent === 'codex' ? herdrAgent : undefined;
  const herdrGuard = useCallback(async () => !!herdrClaude && shown && access.current() && await herdrStillWaits(invoke, sessionId, herdrClaude) && access.current(), [herdrClaude, shown, access, invoke, sessionId]);
  // The dialog card reads the followed agent's screen when idle or its exact companion report names a question.
  const herdrView = useMemo(() => herdrAgent && hostScreen(async () => hostRead(await invoke('herdr_agent_screen', {sessionId, target: {herdrSession: herdrAgent.server, pane: herdrAgent.pane, terminal: herdrAgent.terminal, agent: herdrAgent.agent, agentSessionId: herdrAgent.agentSessionId}}))), [herdrAgent, invoke, sessionId]);
  const herdrStillHere = useCallback(async () => !!herdrAgent && shown && access.current() && await herdrStillRuns(invoke, sessionId, herdrAgent) && access.current(), [herdrAgent, shown, access, invoke, sessionId]);
  const herdrReport = useMemo(() => {
    const rows = herdrReports.filter(item => item.sessionId === herdrAgent?.agentSessionId);
    return herdrAgent && rows.length === 1 ? rows[0] : undefined;
  }, [herdrReports, herdrAgent]);
  if (!selected && binding.kind==='bound') retained.current={id:binding.row.sessionId,conversation:binding.conversation};
  if (startup&&!startup.checking&&startup.conversation.report)retained.current={id:startup.conversation.report.sessionId,conversation:startup.conversation};
  // The list may sit over a followed conversation without losing its reading position or draft.
  // A reader that goes unknown for a moment (view hidden, Herdr unreachable) keeps its position and draft but stays hidden.
  const held=manual ?? linkedKept;
  const kept=held?.conversation ?? retained.current?.conversation;
  const digestOwner=JSON.stringify([sessionId,kept?.agent,kept?.path,kept?.reference,kept?.transcriptSessionId,kept?.report?.sessionId,kept?.report?.paneId,kept?.herdr]);
  // Claude Code records a mode change only with the next prompt: until then the header shows its status line where the
  // view reads the pane's screen (below), else what the mode button read back, and nothing when it could not read it.
  const [readMode,setReadMode]=useState<PermissionMode>();
  useEffect(()=>setReadMode(undefined),[info?.mode,digestOwner]);
  useEffect(()=>{if(turnWorking)setReadMode(undefined);},[turnWorking]);
  const headerInfo=readMode && info ? {...info,mode:readMode==='unconfirmed'?undefined:readMode} : info;
  const trackPrompts = useCallback((next:string[],queued:string[],digests:PromptDigests)=>{
    setPrompts(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next);
    setQueuedPrompts(previous=>JSON.stringify(previous)===JSON.stringify(queued)?previous:queued);
    setDigestState(previous=>previous?.owner===digestOwner&&JSON.stringify(previous.value)===JSON.stringify(digests)?previous:{owner:digestOwner,value:digests});
  },[digestOwner]);
  const promptDigests=digestState?.owner===digestOwner?digestState.value:noPromptDigests;

  const names = useNames(hostKey ?? sessionId);
  const named = row ? names[reportKey(row)] ?? row.title : undefined;
  const place = row ? [row.agent, row.project && pathBasename(row.project)].filter(Boolean).join(' · ') : undefined;
  // A live Herdr agent is named like its report: the user's name, else the reported title, only while exactly one report names the session.
  const liveName = (ref?: {agent: keyof typeof agentNames; value: string}) => {
    if (!ref) return undefined;
    const agent = agentNames[ref.agent], own = herdrReports.filter(item => item.agent === agent && item.sessionId === ref.value);
    return names[reportKey({agent, sessionId: ref.value})] ?? (own.length === 1 ? own[0].title : undefined);
  };
  const liveSelected = selected?.conversation.herdr ? liveName({agent: selected.conversation.agent, value: selected.conversation.report?.sessionId ?? selected.conversation.path}) : undefined;
  const title = liveSelected ?? selected?.title ?? named ?? place ?? (startup?agentNames.claude:t('agentViewTitle'));
  const where = liveSelected ? selected?.title : named && !selected?.title ? place : undefined;
  // A report that waits for the user says what for; Herdr's blocked status is the same wait with no known kind.
  // Ordinary dialog and mirror reads wait until the agent stops or its exact report names a question.
  // A single matching working Codex report allows only the separate asynchronous queue card to read the pane.
  const herdrReadable = selected?.status !== 'working' || (!!herdrReport && herdrReport.sessionId === herdrAgent?.agentSessionId && waitingKind(herdrReport) === 'question');
  const herdrAsyncReadable = herdrAgent?.agent === 'codex' && herdrReport?.agent === 'Codex' && herdrReport.state === 'working';
  const zellijReadable = row?.state !== 'working';
  // A working report that has not moved for 10 s may be stale, with a question open behind it. Timed here: the host's clock may differ.
  const reportAt = `${row?.sessionId} ${row?.updatedAt}`;
  const reportSeen = useRef({key: reportAt, at: Date.now()});
  if (reportSeen.current.key !== reportAt) reportSeen.current = {key: reportAt, at: Date.now()};
  const quietReport = Date.now() - reportSeen.current.at >= 10_000;
  const waiting = row && !selected?.status ? waitingKind(row) : herdrReport ? waitingKind(herdrReport) : undefined;
  // Herdr says an agent is blocked; the companion's report of the same session says on what, and since when.
  const waited = row && !selected?.status ? row : herdrReport;
  // A turn that ended is not a finished session: the report says what still runs, and Herdr's idle or done does not outrank it.
  const background = outranksPane(row, selected?.status);
  const state = background ? {tone: reportedTones.working, name: t('agentsWorkingBackground')}
    : selected?.status ? {tone: herdrTones[selected.status], name: t(selected.status === 'blocked' && waiting ? waitingKeys[waiting] : herdrStatusKeys[selected.status])}
    : pending && focus?.agent ? {tone: herdrTones[focus.agent.agent_status], name: t(herdrStatusKeys[focus.agent.agent_status])}
    : row ? {tone: reportedTones[row.state], name: t(waiting ? waitingKeys[waiting] : reportedStateNames[row.state])} : undefined;
  const queue = waitingFirst(sessions);
  const waitingCount = queue.filter(session=>waitingKind(session)).length;
  const now = useNow(30000, shown && (waitingCount>0 || !!waiting));
  // Best source first: the live Herdr status, then a recent hook report. Otherwise the chat falls back to the recorded turn state.
  const hookFresh = !!row && Date.now() - Date.parse(row.updatedAt) < 10 * 60_000;
  const workState = background ? 'working' : selected?.status ? ({working: 'working', blocked: 'waiting', done: 'idle', idle: 'idle', unknown: undefined} as const)[selected.status]
    : row && hookFresh ? ({working: 'working', needs_attention: 'waiting', done: 'idle'} as const)[row.state] : undefined;
  const liveState: LiveState = {state: workState, label: workState === 'waiting' && waiting ? t(waitingKeys[waiting]) : undefined, background: backgroundLine(background)};
  // An agent with no conversation to read (Antigravity) still has a model badge: the model its hook reports, with the host's list or its reason for none.
  // A Herdr terminal binds no report: the badge stands on the one report that names the focused pane.
  const herdrPaneId = !selected && focus?.agent && navigation.data?.server ? herdrPaneIdentity(navigation.data.server, focus.agent.pane_id) : undefined;
  const herdrPaneRows = herdrPaneId ? herdrReports.filter(item => item.paneId === herdrPaneId) : [];
  const herdrPaneRow = herdrPaneRows.length === 1 ? herdrPaneRows[0] : undefined;
  // Antigravity's records carry no model, so its hook's badge stays beside them.
  const reportedRow = herdrSession ? herdrPaneRow : !selected && binding.kind === 'partial' && (!binding.records || reportedModelAgent(binding.row.agent)) ? binding.row : undefined;
  const reportedAgent = reportedRow?.model ? reportedModelAgent(reportedRow.agent) : undefined;
  // `agy` reports a `/model` pick only with the next prompt's hook: its footer names it at once.
  const footerPane = shown && tmux && !herdrSession && reportedAgent === 'antigravity' ? reportedRow?.paneId ?? undefined : undefined;
  const agyFooter = useScreenValue(footerPane ? terminal : undefined, footerPane, readAgyFooter);
  const reportedPicker = useAgentModelPicker({modelRow: agyFooter, turnRunning: reportedRow?.state === 'working', session: {model: reportedRow?.model}, invoke,
    target: shown && reportedAgent && reportedRow?.paneId ? {sessionId, agent: reportedAgent, paneId: reportedRow.paneId, server: tmux ? paneServer : undefined, agentSessionId: reportedRow.sessionId} : undefined});
  const counts = usage && ['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens'].some(key=>usage[key]!==undefined) ? (key:string)=>formatNumber(Number(usage[key] ?? 0)) : undefined;
  // The pane a hook report names, or the pane Herdr reports as focused, is the evidence the composer binds on. A conversation the person
  // picked has none, so its destination stays an explicit confirmation (tmux) or is not offered (Herdr).
  const isLinked = !!selected?.linked;
  // A Zellij pane is named by the agent's own report, so a conversation picked from the list has it too, unless another report claims the pane.
  const zellij = zellijSession ? zellijPane(row?.paneId) : undefined;
  // OpenCode takes its prompt as a paste and its Stop as two Escapes, and only through tmux: nothing else has been checked against it.
  const guarded = !!kept && (!rmux || (!selected && paneAgents[paneCommand ?? '']===row?.agent && (kept.agent === 'claude' || kept.agent === 'codex'))) && (kept.agent !== 'opencode' || (tmux && terminalInput?.backend === 'tmux'));
  const startupDestination=!startup?.checking?startup?.conversation.startup?.destination:undefined;
  const proof:ComposerProof|undefined = !guarded ? undefined : startupDestination&&terminalInput?.backend==='tmux'
    ? {kind:'tmux',paneId:startupDestination.paneId,destination:startupDestination}
    : followsTmuxPane && !selected && row?.paneId ? {kind:rmux?'rmux':'tmux',paneId:row.paneId,...row.paneServerInstance&&{serverInstance:row.paneServerInstance}}
    : zellij && zellij.session === zellijSession && sessions.filter(session => session.paneId === row?.paneId).length === 1 ? {kind:'zellij',session:zellij.session,pane:zellij.pane}
    : isLinked && selected?.conversation.herdr ? {kind:'herdr',pane:selected.conversation.herdr.paneId,terminal:selected.conversation.herdr.terminalId}
    : !selected && row?.paneTty && row.paneId===(launchedTerminal ? `lazysh:${launchedTerminal}` : null) && (kept?.agent==='claude'||kept?.agent==='codex') ? {kind:'pty',agent:row.paneTty} : undefined;
  // A picked conversation has no destination to confirm under Herdr; under Zellij it takes input only through its own report's pane.
  const composerLabels = !guarded || kept?.agent==='cline' || startup&&proof?.kind!=='tmux' ? undefined : rmux ? (proof?.kind==='rmux' ? terminalInput : undefined) : terminalInput?.backend==='zellij' ? (proof?.kind==='zellij' ? terminalInput : undefined)
    : terminalInput?.backend==='pty' ? (proof?.kind==='pty' ? terminalInput : undefined)
    : selected && !isLinked && terminalInput?.backend!=='tmux' ? undefined : terminalInput;
  // The followed agent of a Zellij pane: the agent's own report names the pane, the host proves the pane still runs the agent before every key,
  // and the pane's own viewport (not Zellij's composite screen) is what the dialog card reads.
  const zellijAgent = useMemo<ZellijTarget | undefined>(() => proof?.kind === 'zellij' && (kept?.agent === 'claude' || kept?.agent === 'codex' || kept?.agent === 'gemini') ? Object.freeze({zellijSession: proof.session, pane: proof.pane, agent: kept.agent}) : undefined,
    [proof?.kind === 'zellij' ? proof.session : undefined, proof?.kind === 'zellij' ? proof.pane : undefined, kept?.agent]);
  // The model chip's picker: the host lists the agent's models for this pane and switches one by typing into it, so the pane is named the way the
  // companion's own report names it: a tmux pane with its server, a Zellij pane (`zellij:<session>:<n>`) or the Herdr pane the conversation is linked to.
  // OpenCode needs no pane: its own service switches a session by its id, so it is listed and switched in any terminal. A Zellij or
  // Herdr pane its report names is still passed, so the host can read back what that screen names.
  const modelPane = tmux && !selected && row?.paneId ? {paneId: row.paneId, server: paneServer, agentSessionId: row.sessionId}
    : !selected && kept?.agent === 'opencode' && row?.sessionId ? {agentSessionId: row.sessionId, paneId: /^(zellij|herdr):/.test(row.paneId ?? '') ? row.paneId! : undefined}
    : proof?.kind === 'zellij' ? {paneId: `zellij:${proof.session}:${proof.pane}`, agentSessionId: row?.sessionId}
    : proof?.kind === 'herdr' && selected?.conversation.herdr ? {paneId: herdrPaneIdentity(selected.conversation.herdr.herdrSession, selected.conversation.herdr.paneId), agentSessionId: selected.conversation.report?.sessionId ?? selected.conversation.path}
    : undefined;
  // Kimi Code and Pi report nothing while idle: the pane that runs one (tmux's or Zellij's program name, Herdr's detected agent) takes the picker.
  const idleCommand = selected || row || herdrPaneRow ? undefined : herdrSession ? (focus?.agent?.agent === 'kimi' ? 'kimi-code' : focus?.agent?.agent) : binding.kind !== 'none' ? undefined : zellijSession ? zellijIdle?.command : tmux && !rmuxFamily ? paneCommand : undefined;
  const idleAgent = paneModelAgent(idleCommand);
  const idlePane = !idleAgent ? undefined : herdrSession ? (navigation.data?.server && focus?.agent ? {paneId: herdrPaneIdentity(navigation.data.server, focus.agent.pane_id)} : undefined)
    : zellijSession ? {paneId: zellijIdle!.paneId} : paneId ? {paneId, server: paneServer} : undefined;
  // An agent with no way to switch needs no pane: its badge only asks the host for the reason (and Cline for its configured model).
  const fixedRow = herdrSession ? herdrPaneRow : row;
  const fixedKind = !kept && fixedRow ? fixedModelAgent(fixedRow.agent) : undefined;
  const modelKind = idlePane ? idleAgent!.agent : kept ? modelAgent(kept.agent) : fixedKind;
  // OpenCode's `/models` and Gemini CLI's `/model` picks reach the session only with the next message: the agent's screen names them at once.
  // OpenCode's row is read in every terminal that shows the followed pane (tmux, rmux, none); the host reads Zellij and Herdr panes itself.
  const readModel = kept?.agent === 'opencode' ? readOpenCodeModelRow : kept?.agent === 'gemini' ? readGeminiFooterModel : undefined;
  const modelRowPane = !shown || childOpen || !readModel ? undefined : kept?.agent === 'opencode' ? (!selected && !zellijSession ? row?.paneId ?? undefined : undefined) : proof?.kind === 'tmux' ? proof.paneId : undefined;
  const screenModel = useScreenValue(modelRowPane ? terminal : undefined, modelRowPane, readModel ?? readOpenCodeModelRow, true);
  const modelPicker = useAgentModelPicker({...kept?.agent === 'gemini' ? {footerModel: screenModel} : {modelRow: screenModel}, turnRunning: workState === 'working', lazy: !!modelKind && !fixedKind && listsOnOpen(modelKind), session: idlePane ? {} : fixedKind ? {model: records ? info?.model : fixedRow?.model} : {model: info?.model, effort: info?.effort}, invoke,
    target: shown && fresh && !childOpen && modelKind && (idlePane || fixedKind || modelPane) ? {sessionId, agent: modelKind, ...idlePane ?? (!fixedKind && modelPane)} : undefined});
  // The `/model` send is only for a companion too old to switch models itself.
  const modelFallback = !startup && !childOpen && tmux && !selected && kept?.agent === 'claude' && composerControl?.ready && modelPicker.readOnly === 'companion_too_old';
  // The state the report gives, only while exactly one report still names this pane and this same session.
  const zellijReport = useCallback(async () => {
    if (!zellijAgent || !row?.paneId || !shown || !access.current()) return undefined;
    const rows = parseSnapshot(await invoke('agent_snapshot', {sessionId})).filter(item => item.paneId === row.paneId);
    return rows.length === 1 && rows[0].sessionId === row.sessionId && access.current() ? rows[0].state : undefined;
  }, [zellijAgent, row?.paneId, row?.sessionId, shown, access, invoke, sessionId]);
  // Rewind presses Esc at an idle agent only: before each key the same pane must still be this agent's, and its report or Herdr's status must say it is neither working nor waiting.
  const rewindGuard = useCallback(async () => {
    const idle = (state?: string) => state !== undefined && state !== 'needs_attention' && state !== 'working';
    if (herdrAgent) return (selected?.status === 'idle' || selected?.status === 'done') && await herdrStillHere();
    if (zellijAgent) return idle(await zellijReport());
    return tmux && !selected && idle(await reportedState());
  }, [herdrAgent?.agent, selected?.status, herdrStillHere, zellijAgent?.agent, zellijReport, tmux, selected, reportedState]);
  // Kimi Code's records are read-only; a tmux pane takes only the answers to its approvals and its `/undo` picker, through a dialog-only input.
  // 2.6.3 ran as `kimi`; 2.11.0 renames its process to `kimi-code`.
  const kimiPane = records?.agent === 'kimi-code' && tmux && terminalInput?.backend === 'tmux' && !herdrSession && !zellijSession && (paneCommand === 'kimi' || paneCommand === 'kimi-code') ? paneId : undefined;
  const kimiTarget = useMemo(() => kimiPane ? {paneId: kimiPane} : undefined, [kimiPane]);
  const [kimiInput, setKimiInput] = useState(0);
  const rewindable = !childOpen && (kimiPane !== undefined || (kept?.agent === 'codex' || kept?.agent === 'claude' || kept?.agent === 'gemini' || kept?.agent === 'opencode' && tmux) && (tmux || !!zellijAgent || !!herdrAgent) || kept?.agent === 'grok-acp' && tmux) && workState !== 'working' && workState !== 'waiting';
  useEffect(() => {publishRewindGuard(sessionId, rewindable ? rewindGuard : undefined); return () => publishRewindGuard(sessionId, undefined);}, [sessionId, rewindable, rewindGuard]);
  const rewind = useRewind(sessionId, records?.agent ?? kept?.agent);
  const [rewindFor,setRewindFor]=useState<string>();
  const rewindSource=rewindable && shown && fresh && (records || kept && reader) ? JSON.stringify([sessionId,records ?? kept]) : undefined;
  useEffect(()=>{if(rewindFor!==rewindSource)setRewindFor(undefined);},[rewindSource,rewindFor]);
  const askRewind=()=>{setMenu(false);if (records || kept?.agent!=='codex') {if(rewindSource) void rewind.run();} else setRewindFor(rewindSource);};
  const zellijAsks = useCallback(async () => await zellijReport() === 'needs_attention', [zellijReport]);
  const zellijHere = useCallback(async () => await zellijReport() !== undefined, [zellijReport]);
  const zellijView = useMemo(() => zellijAgent && hostScreen(async () => hostRead(await invoke('zellij_agent_screen', {sessionId, target: zellijAgent}))), [zellijAgent, invoke, sessionId]);
  const askGuard = childOpen ? undefined : answerable ? answerGuard : herdrClaude ? herdrGuard : zellijAgent?.agent === 'claude' ? zellijAsks : undefined;
  useEffect(() => {publishAnswerGuard(sessionId, askGuard); return () => publishAnswerGuard(sessionId, undefined);}, [sessionId, askGuard]);
  // Codex reports a blocking request_user_input as working; only the closed, screen-checked blocking keys may use this exact reported pane.
  const blockingGuard=useCallback(async()=>herdrAgent?.agent==='codex'?herdrStillHere():await reportedState()!==undefined,[herdrAgent?.agent,herdrStillHere,reportedState]);
  const canBlock=!childOpen&&(tmux&&!selected&&row?.agent==='Codex'&&!!row.paneId ||
    herdrAgent?.agent==='codex'&&!!composerControl?.blockingNotes&&(herdrReadable||herdrAsyncReadable));
  useEffect(()=>{publishBlockingQuestionGuard(sessionId,canBlock?blockingGuard:undefined);return()=>publishBlockingQuestionGuard(sessionId,undefined);},[sessionId,canBlock,blockingGuard]);
  // The screen of the pane the composer and the question card read: the followed agent's own pane, or the session's terminal.
  const paneScreen = rmux ? undefined : herdrAgent ? herdrReadable ? herdrView : undefined : zellijAgent ? zellijReadable ? zellijView : undefined : !selected ? terminal : undefined;
  // A working Codex can show a blocking or async question. Only the question card reads these rows; never mirror the composer through this extra path.
  // A mode changed in the TUI shows from the agent's own screen: Claude Code's status line, or the agent name in OpenCode's model row.
  const modeScreen = shown && !childOpen && kept?.agent === 'claude' && proof ? paneScreen : undefined;
  const screenMode = useScreenValue(modeScreen, modeScreen && digestOwner, readClaudeModeRow, true) ?? /^(Build|Plan) · /.exec(screenModel ?? '')?.[1].toLowerCase();
  const pillInfo = modelPicker.onScreen || screenMode ? {...headerInfo, ...modelPicker.onScreen, ...screenMode && {mode: screenMode}} : headerInfo;
  // A recorded Claude question can follow Zellij's live page before zellijAsks allows any input.
  const zellijQuestionScreen = shown && fresh && zellijAgent?.agent === 'claude' ? zellijView : undefined;
  const answerScreen=childOpen?undefined:herdrAsyncReadable?herdrView:zellijQuestionScreen ?? paneScreen;
  useEffect(() => {publishAnswerScreen(sessionId, answerScreen); return () => publishAnswerScreen(sessionId, undefined);}, [sessionId, answerScreen]);
  const back = ()=>{request.current++;setPicked(undefined);setChoosing(!herdrSession);setUnavailable(false);setMenu(false);};
  const onChoose = (live:Parameters<NonNullable<Parameters<typeof HerdrAgentsPanel>[0]['onChooseSession']>>[0],server:string)=>{
    request.current++;setSelecting(false);setUnavailable(false);
    const target={kind:'pane' as const,workspace:live.workspace_id,tab:live.tab_id,pane:live.pane_id,terminal:live.terminal_id};
    setPicked(herdrSelection(live,server,{focusKey:lastFocus.current?.key,enter:{server,target}}));
    focusPane(server,target);
  };
  // Switching agents here also focuses its pane, so the terminal follows and the pane's own composer shows; a refused focus leaves the view as it was.
  const focusPane=(server:string,target:HerdrNavigationTarget)=>{
    const snapshot=navigation.data?.snapshot;
    if(herdrSession && snapshot)void (async()=>{await invoke('herdr_action',{sessionId,name:server,action:herdrFocusAction(snapshot,target)});await navigation.refresh();})().catch(()=>undefined);
  };
  const [switching,setSwitching]=useState(false);
  const switchTo=(live:LiveAgent)=>{
    request.current++;setPicked(undefined);setChoosing(false);setHistory(undefined);setMenu(false);
    focusPane(navigation.data!.server,{kind:'pane',workspace:live.workspace_id,tab:live.tab_id,pane:live.pane_id,terminal:live.terminal_id});
  };
  const switchRows=herdrSession && fresh && navigation.data?.loaded ? navigation.data.rows : [];
  const canSwitch=shown && switchRows.length>1;
  useCapturedShortcut(agentSwitchShortcut,()=>{if(!canSwitch)return false;setMenu(false);setSwitching(open=>!open);});
  const empty=!!focus && !!navigation.data?.server && navigation.data.rows.length===0;
  const focusCreated=(workspace:string)=>void invoke('herdr_action',{sessionId,name:navigation.data!.server,action:{type:'focusWorkspace',target:workspace}}).catch(()=>undefined);
  const projects=sessions.map(session=>session.project);
  const known=knownDirectories(navigation.data?.snapshot,projects);
  const startFolder=<AgentStartFolder sessionId={sessionId} invoke={invoke} recent={known} disabled={!shown}/>;
  // The session's multiplexer starts the agent, or a plain SSH session opens a new terminal.
  // rmux names its server in the request: a release this view cannot bind (0.10) has no bound server to fall back on.
  const multiplexer=rmuxFamily && tmuxSession ? {kind:'rmux' as const,name:tmuxSession,tmuxServer:paneServer!.slice('rmux:'.length)} : tmux && tmuxSession ? {kind:'tmux' as const,name:tmuxSession} : zellijSession ? {kind:'zellij' as const,name:zellijSession} : herdrSession && herdrLaunch ? {kind:'herdr' as const,name:navigation.data?.server ?? herdrSession} : undefined;
  const launch=multiplexer ? {multiplexer} : !rmuxFamily && onOpenTerminal ? {openTerminal:onOpenTerminal} : undefined;
  // Resume uses a reviewed new pane or a new child session, never the current pane.
  const resumable=!!launch && !!selected?.history && !!selected.resume && !!selected.cwd && validAbsolutePath(selected.cwd);
  // A launched agent shows as starting until the view follows an agent in another pane than the one it followed at the launch.
  const followedPane=herdrSession ? focus?.key : binding.kind==='bound' || binding.kind==='partial' ? binding.row.paneId ?? undefined : startup?.conversation.report?.paneId;
  const seenPane=herdrSession ? focus?.agent ? focus.key : undefined : followedPane;
  useEffect(()=>{if(starting && startingDone(starting.before,seenPane))setStarting(undefined);},[starting,seenPane]);
  useEffect(()=>{if(picked)setStarting(undefined);},[picked]);
  const created=(id:string,started?:Pick<Starting,'agent'|'folder'>)=>{
    if(multiplexer?.kind==='herdr')focusCreated(id);
    // An unbound rmux terminal shows the new window itself; this view cannot follow its pane.
    if(started?.agent && (!rmuxFamily || rmux))setStarting({...started,since:Date.now(),before:followedPane});
  };
  // Only a tmux or managed Herdr this view can type into names a fresh pane that claims a first prompt too long for the launch argument.
  const draftOwner=terminalInput?.backend==='tmux'?JSON.stringify([hostKey??sessionId,paneServer??'tmux:default'])
    : terminalInput?.backend==='herdr'&&herdrSession?JSON.stringify([hostKey??sessionId,`herdr:${herdrSession}`]):undefined;
  const launchProps=launch && {sessionId,lease:access,...launch,draftOwner,tree:navigation.data?.snapshot,projects,onCreated:created};
  // A tab for a one-off command is made in the same multiplexer; Herdr also names the workspace of the followed pane (else the focused one).
  const herdrPanes=navigation.data?.snapshot?.panes;
  const quickWorkspace=multiplexer?.kind==='herdr' ? (herdrPanes?.find(pane=>pane.pane_id===selected?.conversation.herdr?.paneId) ?? herdrPanes?.find(pane=>pane.focused))?.workspace_id : undefined;
  const quickTerminal=multiplexer && multiplexer.kind!=='rmux' && (multiplexer.kind!=='herdr' || quickWorkspace) ? {multiplexer,...(quickWorkspace?{workspace:quickWorkspace}:{})} : undefined;
  // One compact row: what the chat belongs to and its state. Everything else waits behind the options button.
  const enter=selected?.enter && onEnterHerdr;
  const unlinked=!!herdrSession && !!selected && !selected.linked && !selected.history;
  // The folder whose earlier sessions can be listed: where the conversation on screen works.
  const paneHasAgent=binding.kind==='bound' || binding.kind==='partial' || !!startup || !!focus?.agent;
  const focusedFolder=herdrSession ? navigation.data?.snapshot?.panes.find(pane=>pane.focused)?.cwd ?? undefined : undefined;
  const viewFolder=selected ? selected.cwd ?? selected.row?.project : row?.project ?? focusedFolder;
  const listed=!!herdrSession && !selected && !pending && !remembered && (!reader || choosing);
  // A freshly started agent has no report and no transcript until its first dialog is answered (login, folder trust, an update), yet its pane shows that dialog:
  // the card reads the terminal's screen, for an agent the pane names itself or a report names without a conversation. Read-only until the host can prove the pane.
  const freshAgent = tmux && !herdrSession && !zellijSession && !selected && !reader && !records
    ? binding.kind === 'partial' ? (hasDialogProfile(binding.row.agent) ? binding.row.agent : undefined) : binding.kind === 'none' && paneCommand ? paneAgents[paneCommand] : undefined : undefined;
  const freshHerdrAgent=pending && (focus?.agent?.agent==='claude'||focus?.agent?.agent==='codex') ? focus.agent : undefined;
  const freshHerdrName=freshHerdrAgent?.agent==='claude'?'claude':freshHerdrAgent?.agent==='codex'?'codex':undefined;
  const liveFreshHerdr = useMemo(()=>freshHerdrName && freshHerdrAgent && navigation.data?.server ? {herdrSession:navigation.data.server,workspace:freshHerdrAgent.workspace_id,tab:freshHerdrAgent.tab_id,pane:freshHerdrAgent.pane_id,terminal:freshHerdrAgent.terminal_id,agent:freshHerdrName} as const:undefined,
    [freshHerdrName,navigation.data?.server,freshHerdrAgent?.workspace_id,freshHerdrAgent?.tab_id,freshHerdrAgent?.pane_id,freshHerdrAgent?.terminal_id]);
  // The same holds for a fresh Herdr runtime while the tree read fails.
  const keptFreshHerdr=useRef<{sessionId:string;server:string;target:NonNullable<typeof liveFreshHerdr>}|undefined>(undefined);
  if(focus)keptFreshHerdr.current=liveFreshHerdr && {sessionId,server:liveFreshHerdr.herdrSession,target:liveFreshHerdr};
  const staleFreshHerdr=shown && !focus && !selected && !choosing && navigation.failure?.host===sessionId && access.current()
    && keptFreshHerdr.current?.sessionId===sessionId && keptFreshHerdr.current.server===herdrSession ? keptFreshHerdr.current.target : undefined;
  const freshHerdr=liveFreshHerdr ?? staleFreshHerdr;
  const freshRechecking=freshStale || !!staleFreshHerdr;
  const freshHerdrScreen=useMemo(()=>freshHerdr && hostScreen(async()=>hostRead(await invoke('herdr_fresh_agent_screen',{sessionId,target:freshHerdr}))),[freshHerdr,sessionId,invoke]);
  const freshHerdrGuard=useCallback(async()=>{
    if(!freshHerdr || !shown || !access.current())return false;
    try {const at=parseHerdrObserved(await invoke('herdr_chat',{sessionId,action:{kind:'observe'}}),freshHerdr.herdrSession);
      return !!at && matchesFreshPane(freshHerdr,at) && access.current();
    }catch{return false;}
  },[freshHerdr,shown,access,invoke,sessionId]);
  const tmuxFreshTarget=useMemo(()=>paneId?{paneId}:undefined,[paneId]);
  const dockRef = useCallback((element: HTMLDivElement | null) => {publishDockSlot(sessionId, element ?? undefined);}, [sessionId]);
  const freshDialog = useDialogOpen(sessionId) && (!!freshAgent || !!freshHerdr);
  // The card answers through a dialog-only input bound to the pane the host named, and every key re-checks that this pane still runs the agent the card was read for.
  const freshName = freshAgent === agentNames.claude ? 'claude' : freshAgent === agentNames.codex ? 'codex' : undefined;
  const freshBound = !!freshName && !!paneId && terminalInput?.backend === 'tmux' && paneAgents[paneCommand ?? ''] === freshAgent;
  const freshGuard = useCallback(async () => {
    if (!paneId || !shown || !access.current()) return false;
    const now = parseTerminalSnapshot(await invoke('tmux_chat', {sessionId, action: {kind: 'snapshot'}}));
    return now.destination.paneId === paneId && paneAgents[now.paneCommand ?? ''] === freshAgent;
  }, [paneId, shown, freshAgent, access, invoke, sessionId]);
  // A pane tmux started as `claude` or `codex` itself, with nothing reported yet, is that one process: it takes a native draft and one first prompt.
  // Its dialogs keep their own dialog-only input; the composer holds its binding back while one is open.
  // A managed Herdr runtime is the pane and terminal Herdr reported; the running guard's own process proof, taken as the composer binds, names its process.
  const freshConversation = useMemo<BoundConversation|undefined>(()=>freshBound && freshName && paneId && freshPid
    ? Object.freeze({agent:freshName,path:'',fresh:{paneId,panePid:freshPid}})
    : freshHerdr && terminalInput?.backend==='herdr' ? Object.freeze({agent:freshHerdr.agent,path:'',fresh:{paneId:freshHerdr.pane,terminalId:freshHerdr.terminal}}) : undefined,
    [freshBound,freshName,paneId,freshPid,freshHerdr,terminalInput?.backend]);
  const freshDigests = useMemo(()=>latestPromptDigests({key:'fresh',messages:[],queued:[]}),[]);
  // The first report of the same process keeps the composer, so its field, focus and caret are the ones the person was typing in.
  const freshComposer = useRef<{id:string;paneId:string;panePid?:number;terminalId?:string;agent:string;stored:string;reported?:boolean;session?:string}|undefined>(undefined);
  // The launch that started this very pane left its whole first prompt for it: moved once into the pane's own draft, never over one it has, and never sent from here.
  const claims = useRef(0);
  const draftsReady = useDraftHydration()==='ready';
  if(freshConversation?.fresh) {
    const {fresh:runtime,agent}=freshConversation,named=freshDraftName(runtime);
    const stored=draftKey(hostKey ?? sessionId,agent,named);
    // A composer that mounted before the claim is rebuilt, so its field shows the text.
    if(draftsReady && draftOwner && adoptDraft(paneDraftKey(draftOwner,agent,runtime.terminalId?herdrRuntimeId(runtime.paneId,runtime.terminalId):runtime.paneId),stored))claims.current++;
    freshComposer.current={id:`composer:${named}:${claims.current}`,...runtime,agent,stored};
  }
  // A managed Herdr launch left its first prompt for the one runtime it made (pane and terminal): the first report of exactly that runtime takes it into its conversation once, never over a draft that conversation has, and never sends it.
  const reportClaims = useRef(0);
  const followedNow = recheckingHerdr ? linkedKept : selected;
  const reported = followedNow?.linked && followedNow.conversation.herdr && (followedNow.conversation.agent==='claude'||followedNow.conversation.agent==='codex') ? followedNow.conversation : undefined;
  if(draftsReady && draftOwner && reported?.herdr && adoptDraft(paneDraftKey(draftOwner,reported.agent,herdrRuntimeId(reported.herdr.paneId,reported.herdr.terminalId)),draftKey(hostKey ?? sessionId,reported.agent,reported.path)))reportClaims.current++;
  // The text waits for the agent's first report; until then say so, so a started pane is not taken for a lost prompt.
  const heldForReport = draftsReady && !!draftOwner && !!freshHerdr && !!readDraft(paneDraftKey(draftOwner,freshHerdr.agent,herdrRuntimeId(freshHerdr.pane,freshHerdr.terminal)))?.text;
  const anchor = freshComposer.current;
  const reportedFresh = freshConversation || !anchor ? undefined
    : anchor.terminalId ? reported?.herdr?.paneId===anchor.paneId && reported.herdr.terminalId===anchor.terminalId && reported.agent===anchor.agent ? reported : undefined
    : !selected && kept?.report && anchor.paneId===kept.report.paneId && anchor.agent===kept.agent
      // A read that names no process (another program holds the pane's foreground) is no evidence of another one: the same conversation keeps its editor.
      && (anchor.panePid===freshPid || !freshPid && anchor.session===kept.report.sessionId) ? kept : undefined;
  const promoted = reportedFresh ? anchor : undefined;
  if(promoted)promoted.session=reportedFresh?.report?.sessionId;
  if(!promoted && !freshConversation)freshComposer.current=undefined;
  // Decided once, at the first report: a later draft elsewhere never takes the text out from under the person typing.
  if(draftsReady && promoted && reportedFresh && !promoted.reported) {
    promoted.reported=true;
    holdDraft(promoted.stored,draftKey(hostKey ?? sessionId,reportedFresh.agent,reportedFresh.report?.sessionId??reportedFresh.path));
  }
  // The report of exactly that runtime (a tmux pane's process, a managed Herdr pane and terminal) takes the draft, and a committed first prompt's receipt, into its conversation.
  // The runtime names its own draft, so this also holds in a window opened only after the report. A managed Herdr terminal does not name
  // its process: its receipt waits for the composer's process proof.
  const bound = reported ?? (!selected ? conversation : undefined);
  const runtime = bound?.herdr ?? (paneId && freshPid && bound?.report?.paneId===paneId ? {paneId,panePid:freshPid} : undefined);
  if(draftsReady && bound && runtime) {
    const from=draftKey(hostKey ?? sessionId,bound.agent,freshDraftName(runtime)),to=draftKey(hostKey ?? sessionId,bound.agent,bound.report?.sessionId??bound.path);
    adoptDraft(from,to) || !bound.herdr && adoptFreshReceipt(from,to,{path:bound.path,reference:bound.reference===true});
    // The agent can report before this view saw the pane unreported (Claude Code's startup report): the launch's first prompt still goes to that exact process.
    if(draftOwner && !bound.herdr && (bound.agent==='claude'||bound.agent==='codex') && adoptDraft(paneDraftKey(draftOwner,bound.agent,runtime.paneId),to))reportClaims.current++;
  }
  const listing=listed && !staleFreshHerdr;
  if(shown&&nativeCodexOffered&&nativeCodex&&access.current())return <AgentNativeCodex hostSession={sessionId} initialFolder={viewFolder}
    invoke={invoke} access={access} returnFocus={()=>trigger.current}
    close={()=>{setNativeCodex(false);requestAnimationFrame(()=>trigger.current?.focus());}}/>;
  // The model badge of an agent with no conversation to follow.
  const stateBadges = <>
    {reportedAgent && reportedRow && <div className="agent-view-model"><AgentModelChip session={{model: reportedRow.model}} picker={reportedPicker} agent={reportedRow.agent}/></div>}
    {fixedKind && fixedRow && <div className="agent-view-model"><AgentModelChip session={{model: records ? info?.model : fixedRow.model}} picker={modelPicker} agent={fixedRow.agent.replace(/ CLI$/, '')}/></div>}
  </>;
  return <section className="agent-view" data-testid="agent-view" data-history={reading.full?undefined:'conversation'} hidden={!shown} aria-label={t('agentViewTitle')}>
    <header className="agent-view-header">
      {state && !canSwitch && <StatusRing tone={state.tone} />}
      {canSwitch && <AgentSwitcher rows={switchRows} nameOf={row=>liveName(row.agent_session)} current={navigation.data?.snapshot?.panes.find(pane=>pane.focused)?.pane_id} open={switching} onOpenChange={setSwitching} onSwitch={switchTo}/>}
      <div className="agent-view-heading">
        <AgentHeaderRegion as="strong" label={t('agentViewTitleRegion')} resetKey={title} title={selected?.place ? `${title} · ${selected.place}` : title}>{title}</AgentHeaderRegion>
        <AgentHeaderRegion as="div" className="agent-view-facts" label={t('agentViewFactsRegion')}>
          {where && <span className="agent-view-where">{where}</span>}
          {state && <span className="agent-view-state" data-tone={state.tone} title={row && !selected?.status ? t('agentViewLastReportedState', {state: state.name}) : undefined}>{state.name}{waiting && waited && <> · <time dateTime={waited.waitingSince ?? waited.updatedAt}>{formatRelativeTime(waited.waitingSince ?? waited.updatedAt, now)}</time></>}</span>}
          {unlinked && <span className="agent-view-other">{t('agentViewOtherPane')}</span>}
          {(reader || records) && <AgentHeaderPills session={pillInfo}/>}
        </AgentHeaderRegion>
      </div>
      <button ref={trigger} type="button" className="icon-button" aria-label={t('agentViewOptions')} title={t('agentViewOptions')} aria-expanded={menu} aria-controls={menuId} onClick={()=>setMenu(value=>!value)}><Ellipsis size={18} aria-hidden="true"/></button>
    </header>
    {menu && <div id={menuId} className="agent-view-menu" role="group" aria-label={t('agentViewOptions')}>
      {reader && <AgentMenuItem icon={Search} className="agent-menu-search" aria-pressed={reading.search} onClick={()=>{changeReading({...reading,search:!reading.search,query:''});setMenu(false);}}>{t('agentSearch')}</AgentMenuItem>}
      {launchProps && <AgentMenuItem icon={SquarePlus} disabled={!shown} onClick={()=>{setMenu(false);setLaunching(true);}}>{t('agentViewNewAgent')}</AgentMenuItem>}
      {nativeCodexOffered && <AgentMenuItem icon={MessageSquare} disabled={!shown} onClick={()=>{setMenu(false);setNativeCodex(true);}}>{t('agentNativeCodexTitle')}</AgentMenuItem>}
      <AgentMenuItem icon={TerminalSquare} onClick={()=>{setMenu(false);onShowTerminal();}}>{t('agentViewTerminal')}</AgentMenuItem>
      <CompanionMenuRows value={companionNotice} onOpen={onOpenCompanionUpdate && (()=>{setMenu(false);onOpenCompanionUpdate();})}/>
      {!selected && !herdrSession && (reader || binding.kind==='partial') && <AgentMenuItem icon={List} aria-expanded={choosing} onClick={()=>{setChoosing(value=>!value);setMenu(false);}}>{t('agentViewSessions')}</AgentMenuItem>}
      {herdrSession && (selected?.linked || pending) && <AgentMenuItem icon={ListChecks} onClick={()=>{setChoosing(true);setMenu(false);}}>{t('agentViewChooseAgent')}</AgentMenuItem>}
      {herdrSession && !selected && linked && <AgentMenuItem icon={Crosshair} onClick={()=>{setChoosing(false);setMenu(false);}}>{t('agentViewThisPane')}</AgentMenuItem>}
      {selected?.history && <AgentMenuItem icon={ArrowLeft} onClick={()=>{request.current++;setPicked(undefined);setHistory(selected.cwd);setMenu(false);}}>{t('agentHistoryBack')}</AgentMenuItem>}
      {/* Resume runs the agent's own command in a new pane of the multiplexer once the commands are reviewed. Without a reviewed native launcher, history stays read-only. */}
      {resumable && <AgentMenuItem icon={Play} onClick={()=>{setResuming(resumeRequest(selected.resume!.agent,selected.resume!.id,selected.cwd!));setMenu(false);}}>{t(launch?.openTerminal?'agentHistoryResumeChild':'agentHistoryResumeNew')}</AgentMenuItem>}
      {selected && !selected.linked && <AgentMenuItem icon={ArrowLeft} onClick={back}>{t(herdrSession && linked ? 'agentViewThisPane' : 'agentViewBackSessions')}</AgentMenuItem>}
      {onToggleFull && <AgentMenuItem icon={Maximize2} aria-pressed={!!full} onClick={()=>{onToggleFull();setMenu(false);}}>{t('agentViewFull')}</AgentMenuItem>}
      {reader && viewFolder && !selected?.history && <AgentMenuItem icon={History} onClick={()=>{setHistory(viewFolder);setMenu(false);}}>{t('agentHistoryOpen')}</AgentMenuItem>}
      {enter && <EnterSessionButton icon={LogIn} server={selected.enter!.server} target={selected.enter!.target} lease={access} enabled={shown} onEnterHerdr={onEnterHerdr} owner={()=>()=>active.current.shown && active.current.sessionId===sessionId && access.current()}/>}
      {reader && <AgentMenuItem icon={MessagesSquare} aria-pressed={!reading.full} onClick={()=>changeReading({...reading,full:!reading.full})}>{t('agentConversationOnly')}</AgentMenuItem>}
      {/* The safety rule is unchanged: a shown conversation grants no terminal input beyond the confirmed-input flow. */}
      {selected?.linked && <p>{t('agentViewLinkedNote',{place:selected.place??''})}</p>}
      {selected && !selected.linked && <p>{t(selected.history ? resumable ? launch?.openTerminal?'agentHistoryReadOnlyChild':'agentHistoryReadOnlyLaunch' : 'agentHistoryReadOnly' : 'agentViewSelectedNoStage')}</p>}
      {selected?.history && selected.resume && !resumable && paneHasAgent && <p>{t('agentHistoryResumeBusy')}</p>}
      {selected && !selected.linked && selected.conversation.herdr && <p>{t('agentsHerdrSessionNotice')}</p>}
      {reader && !selected && !terminalInput && !rmuxFamily && <p>{t('agentViewStageOnly')}</p>}
      {reader && info?.info && <AgentMenuItem icon={Info} aria-expanded={infoOpen} onClick={()=>{setInfoOpen(true);setMenu(false);}}>{t('agentInfoOpen')}</AgentMenuItem>}
      {rewind.available && <AgentMenuItem icon={Undo2} disabled={!rewindSource || rewindFor===rewindSource} onClick={askRewind}>{t('agentRewind')}</AgentMenuItem>}
      {modelFallback && <AgentMenuItem icon={Cpu} disabled={composerControl.busy || modelAsked || row?.state === 'needs_attention'} onClick={askModel}>{t('agentModelSwitch')}</AgentMenuItem>}
      {reader && <AgentSessionDetails session={pillInfo}/>}
      {reader && counts && <p>{t('agentViewUsage', {input: counts('inputTokens'), output: counts('outputTokens'), read: counts('cacheReadTokens'), write: counts('cacheWriteTokens')})}</p>}
    </div>}
    {launching && launchProps && <AgentLaunchFlow {...launchProps} close={()=>setLaunching(false)}/>}
    {starting && <AgentStarting starting={starting} onDismiss={()=>setStarting(undefined)}/>}
    {(reader || records) && info?.goal && <details className="agent-goal">
      <summary>{t('agentGoal')} · {Object.hasOwn(goalStatuses, info.goal.status) ? t(goalStatuses[info.goal.status as keyof typeof goalStatuses]) : info.goal.status.replaceAll('_', ' ')} · {info.goal.objective}</summary>
      <p>{info.goal.objective}</p>
      {info.goal.tokensUsed !== undefined && <p>{info.goal.tokenBudget !== undefined ? t('agentGoalTokensBudget', {used: formatNumber(info.goal.tokensUsed), budget: formatNumber(info.goal.tokenBudget)}) : t('agentContextUsed', {tokens: formatNumber(info.goal.tokensUsed)})}</p>}
      {info.goal.timeUsedSeconds !== undefined && <p>{t('agentGoalTime', {minutes: formatNumber(Math.floor(info.goal.timeUsedSeconds / 60))})}</p>}
      {info.goal.updatedAt && <time dateTime={info.goal.updatedAt}>{formatRelativeTime(info.goal.updatedAt, now)}</time>}
    </details>}
    {resuming && launchProps && <AgentResume {...launchProps} request={resuming} close={()=>setResuming(undefined)}
      onCreated={(id,started)=>{created(id,started);request.current++;setPicked(undefined);setChoosing(false);}}/>}
    {history && <AgentHistory sessionId={sessionId} folder={history} invoke={invoke} onClose={()=>setHistory(undefined)}
      onOpen={item=>{request.current++;setHistory(undefined);setPicked({history:true,cwd:history,focusKey:lastFocus.current?.key,resume:validSessionId(item.sessionId)?{agent:item.agent,id:item.sessionId}:undefined,title:[agentNames[item.agent],item.title ?? item.sessionId.slice(0,8)].join(' · '),conversation:Object.freeze({agent:item.agent,path:item.path})});}}/>}
    {infoOpen && reader && info?.info && <AgentInfoSheet info={info.info} onClose={()=>setInfoOpen(false)}/>}
    {(herdrSession ? !fresh && !manual && navigation.busy && !navigation.data?.loaded : binding.kind === 'finding') && !selected && !remembered && <p role="status">{t('agentViewFinding')}</p>}
    {(rechecking || freshRechecking && !!freshConversation) && <p role="status">{t('agentViewRecheckingDraft')}</p>}
    {idlePane && !rechecking && <div className="agent-view-model"><AgentModelChip session={{}} picker={modelPicker} agent={idleAgent!.name}/></div>}
    {!reader && !rechecking && !herdrSession && binding.kind !== 'finding' && !freshDialog && !freshConversation && <div className="agent-view-fallback">
      {stateBadges}
      <p>{binding.kind === 'partial' ? t(binding.records ? 'agentViewPartialRecords' : binding.row.agent in conversationAgents ? 'agentViewPartial' : 'agentViewPartialState', {agent: binding.row.agent}) : t('agentViewNoConversation')}</p>
      {shown && access.current() && binding.kind==='partial' && binding.row.agent==='Antigravity' && validAbsolutePath(binding.row.project) && <AgentAntigravity key={JSON.stringify([sessionId,binding.row.sessionId,binding.row.paneId,binding.row.project])} hostSession={sessionId} cwd={binding.row.project} owner={JSON.stringify([binding.row.sessionId,binding.row.paneId])} access={access} invoke={invoke}/>}
      {binding.kind === 'none' && <div className="button-row">{launchProps ? <AgentLaunch {...launchProps} disabled={!shown} label={t('agentViewNewAgent')}/> : startFolder}</div>}
    </div>}
    {!selected && !herdrSession && (binding.kind==='none' || choosing) && access.current() && sessions.length>0 && <section className="agent-view-picker" aria-label={t('agentViewSessions')}><h3>{t('agentViewSessions')}</h3>
      {waitingCount>0 && <p role="status">{t('agentWaitingCount', {waiting: formatNumber(waitingCount)})}</p>}
      {unavailable && <p role="alert">{t('agentViewSessionUnavailable')}</p>}
      {queue.map(session=><button type="button" key={session.sessionId} disabled={selecting} data-waiting={waitingKind(session)} onClick={()=>void openSession(session)}>{(names[reportKey(session)] ?? session.title) && <>{names[reportKey(session)] ?? session.title} · </>}{session.agent} · {session.project} · {waitingKind(session) ? <WaitingLabel row={session} now={now}/> : <>{t('agentViewLastReportedState', {state:t(reportedStateNames[session.state])})} · {formatRelativeTime(session.updatedAt)}</>}</button>)}</section>}
    {pending && focus?.agent && !freshDialog && !freshConversation && <div className="agent-empty" role="status">
      <MessageSquare size={32} aria-hidden="true"/><strong>{t('agentEmptyTitle')}</strong><p>{t('agentFreshHint',{agent:agentNames[focus.agent.agent as 'claude'|'codex']})}</p>
      {heldForReport && <p>{t('agentFreshDraftHeld')}</p>}
    </div>}
    {freshConversation && !freshDialog && !childOpen && <div className="agent-empty" role="status">
      <MessageSquare size={32} aria-hidden="true"/><strong>{t('agentEmptyTitle')}</strong><p>{t('agentFreshNativeHint',{agent:agentNames[freshConversation.agent as 'claude'|'codex']})}</p>
    </div>}
    {herdrSession && !choosing && stateBadges}
    {listing && fresh && !choosing && focus && !empty && <p role="status">{focus.agent ? t('agentViewPaneNoConversation',{agent:focus.agent.agent ?? focus.agent.name ?? ''}) : t('agentViewPaneNoAgent')}</p>}
    {listing && empty && navigation.data && <section className="agent-view-fallback" aria-label={t('agentViewStartAgent')}>
      <p>{t('agentViewNoAgentRunning')}</p>
      <div className="button-row">
        {viewFolder && !history && <button type="button" onClick={()=>setHistory(viewFolder)}>{t('agentHistoryOpen')}</button>}
        {herdrLaunch ? <>
          <HerdrWorkspaceCreate sessionId={sessionId} server={navigation.data.server} draftOwner={draftOwner} lease={navigation.lease} tree={navigation.data.snapshot} disabled={!shown} label={t('agentViewStartAgent')} agentFirst onCreated={focusCreated}/>
          {navigation.data.snapshot && <HerdrWorktreeCreate sessionId={sessionId} server={navigation.data.server} draftOwner={draftOwner} lease={navigation.lease} tree={navigation.data.snapshot} disabled={!shown} label={t('agentViewStartWorktree')} onCreated={focusCreated}/>}
        </> : launchProps ? <AgentLaunch {...launchProps} disabled={!shown} label={t('agentViewNewAgent')}/> : startFolder}
      </div>
    </section>}
    {listing && !empty && <HerdrAgentsPanel sessionId={sessionId} herdrSession={herdrSession} visible={shown} navigation={navigation} onEnterHerdr={onEnterHerdr} onChooseSession={onChoose} />}
    {((!selected && tmux) || herdrClaude || zellijAgent) && <AgentApprovalDock sessionId={sessionId} shown={shown && fresh && !childOpen} row={row} zellijSession={zellijAgent ? zellijSession : undefined} herdr={herdrClaude} access={access} invoke={invoke} />}
    {((!selected && tmux) || herdrCodex || zellijAgent) && <AgentCodexDock sessionId={sessionId} shown={shown && fresh && !childOpen} row={row} zellijSession={zellijAgent ? zellijSession : undefined} herdr={herdrCodex} access={access} invoke={invoke} />}
    {!selected && tmux && <AgentOpenCodeDock sessionId={sessionId} shown={shown && fresh && !childOpen} row={row} access={access} invoke={invoke} />}
    {herdrAgent && <AgentPickerDock sessionId={sessionId} shown={shown && fresh && !childOpen && (herdrReadable || herdrAsyncReadable)} asyncOnly={!herdrReadable} terminal={herdrView} copies={terminal} agent={agentNames[herdrAgent.agent]} answerable={hasDialogProfile(agentNames[herdrAgent.agent])} guard={herdrStillHere} waiting={waiting} onApproval={approvalRecorder(invoke, sessionId, herdrAgent.agentSessionId, herdrPaneIdentity(herdrAgent.server, herdrAgent.pane))} />}
    {zellijAgent && row && <AgentPickerDock sessionId={sessionId} shown={shown && fresh && !childOpen && (zellijReadable || zellijAgent.agent==='codex' || quietReport)} asyncOnly={!zellijReadable} terminal={zellijView} copies={terminal} agent={row.agent} answerable={hasDialogProfile(row.agent)} guard={zellijHere} waiting={waiting} onApproval={approvalRecorder(invoke, sessionId, row.sessionId, row.paneId)} />}
    {rmux && waiting && <p role="status">{t('agentRmuxWaiting')}</p>}
    {/* A bound Rmux display lifts only Codex's asynchronous question; every other dialog is held. */}
    {reader && !selected && !zellijAgent && (!rmux || (kept?.agent==='codex' && !!composerLabels)) && <AgentPickerDock sessionId={sessionId} shown={shown && fresh && !childOpen} asyncOnly={rmux} terminal={terminal} agent={row?.agent} answerable={(tmux || rmux) && hasDialogProfile(row?.agent) && !!row?.paneId} guard={paneGuard} waiting={waiting} onApproval={row && approvalRecorder(invoke, sessionId, row.sessionId, row.paneId)} />}
    {freshAgent && <AgentPickerDock sessionId={sessionId} shown={shown && fresh && !childOpen} terminal={terminal} agent={freshAgent} answerable={freshBound} guard={freshGuard} fresh />}
    {freshHerdr && <AgentPickerDock key={`fresh-dialog:${focus?.key}`} sessionId={sessionId} shown={shown && fresh && !childOpen} terminal={freshHerdrScreen} agent={agentNames[freshHerdr.agent]} guard={freshHerdrGuard} answerable={terminalInput?.backend==='herdr'} fresh managedFresh/>}
    {!childOpen && freshHerdr && terminalInput?.backend==='herdr' && (!freshConversation || freshDialog) && <AgentFreshInput key={`fresh-input:${focus?.key}`} sessionId={sessionId} agent={freshHerdr.agent} target={freshHerdr} labels={terminalInput} access={access} invoke={invoke}/>}
    {!childOpen && freshBound && freshName && tmuxFreshTarget && terminalInput && (!freshConversation || freshDialog) && <AgentFreshInput sessionId={sessionId} agent={freshName} target={tmuxFreshTarget} labels={terminalInput} access={access} invoke={invoke} />}
    {kept && <ChatPanel key={`${held ? JSON.stringify(held.conversation) : retained.current?.id}:${images[kept.agent]}`} images={!!images[kept.agent]} sessionId={sessionId} shown={shown && (remembered || reader && fresh)}
      bound={kept} onOpenCompanion={onOpenCompanion} allowStage={false} onBoundInvalid={!selected?reason=>setBinding(previous=>{
        if(previous.kind==='startup'&&previous.conversation===kept)
          return reason==='changed'?{kind:'none'}:recheckDraft(previous,directScope);
        if ((previous.kind!=='bound'&&previous.kind!=='rechecking') || previous.conversation!==kept) return previous;
        if (reason==='unavailable') {
          const draft = recheckDraft(previous,directScope);
          if (draft.kind==='rechecking') return draft;
        }
        return {kind:'partial',row:previous.row};
      }):undefined} timeline onOpenTerminal={rmuxFamily?undefined:onShowTerminal} onUsage={trackUsage} onTurnWorking={setTurnWorking} onPrompts={trackPrompts} submission={submission} onSession={setInfo} statusSlot={statusSlot} folder={viewFolder}
      rewindRecovery={composerLabels?.backend==='tmux'} rewindPicker={rewindFor && rewindFor===rewindSource?{close:()=>setRewindFor(undefined),draftKey:draftKey(hostKey??sessionId,kept.agent,kept.report?.sessionId??kept.path)}:undefined}
      onChildOpen={setChildOpen} modelPicker={modelPicker} modelAction={shown && fresh && !childOpen && modelFallback ? askModel : undefined}
      modelBusy={composerControl?.busy || modelAsked || row?.state === 'needs_attention'} liveState={liveState} reading={reading} onReading={changeReading} />}
    {records && <ChatPanel key={JSON.stringify(records)} sessionId={sessionId} shown={shown && fresh} bound={records} onOpenCompanion={onOpenCompanion} allowStage={false} timeline onOpenTerminal={rmuxFamily?undefined:onShowTerminal} liveState={liveState} onSession={setInfo} folder={viewFolder}
      onBoundInvalid={()=>setBinding(previous=>previous.kind==='partial' && previous.records===records?{kind:'partial',row:previous.row}:previous)} />}
    {kimiTarget && terminalInput && <>
      <AgentFreshInput key={kimiInput} sessionId={sessionId} agent="kimi-code" target={kimiTarget} labels={terminalInput} access={access} invoke={invoke}/>
      <AgentPickerDock sessionId={sessionId} shown={shown && fresh} terminal={terminal} agent="Kimi Code" answerable guard={paneGuard}/>
      {terminal && <AgentKimiComposer key={`${sessionId}:${kimiTarget.paneId}`} sessionId={sessionId} shown={shown && fresh} paneId={kimiTarget.paneId} screen={terminal} onRefused={() => setKimiInput(value => value + 1)}/>}
    </>}
    {/* The dialog dock: an open dialog of the agent is drawn here, and the message box under it is hidden until it is answered. */}
    <div className="agent-dialog-dock" ref={dockRef}/>
    {launchDraft?.text && <section className="agent-view-fallback" aria-label={t('agentLaunchHeldDraft')}>
      <label>{t('agentLaunchHeldDraft')}<textarea rows={3} defaultValue={launchDraft.text} readOnly/></label>
    </section>}
    {modelAsked && <p role="status" className="agent-composer-note">{t('agentModelAsked')}</p>}
    {/* A rewind asked from the options opens the agent's own picker: say here why it did not. */}
    {rewind.note && <p role="alert" className="agent-composer-note">{t(rewindNotes[rewind.note])}</p>}
    {freshConversation?.fresh && freshComposer.current && !childOpen && terminalInput && <AgentComposer
      key={freshComposer.current.id} sessionId={sessionId} hostId={hostKey ?? sessionId}
      conversation={freshConversation} access={access} invoke={invoke} shown={shown && (fresh || freshRechecking)} rechecking={freshDialog || freshRechecking}
      labels={terminalInput} stage={false} promptDigests={freshDigests}
      proof={freshConversation.fresh.terminalId?{kind:'herdr',pane:freshConversation.fresh.paneId,terminal:freshConversation.fresh.terminalId}:{kind:'tmux',paneId:freshConversation.fresh.paneId}}
      holdSend={freshDialog || freshRechecking} hostTyping={modelPicker.pending} cwd={row?.project} onOpenTerminal={onShowTerminal} screen={freshConversation.fresh.terminalId?freshHerdrScreen:paneScreen} />}
    {/* Cline's composer gets no terminal labels, so its box is read and never written: the keys that edit it are unchecked (#5473). */}
    {kept && (reader || rechecking) && !selected?.history && <AgentComposer
      key={promoted?.id ?? `composer:${held ? JSON.stringify(held.conversation) : retained.current?.id}:${reportClaims.current}`} sessionId={sessionId} hostId={hostKey ?? sessionId}
      conversation={kept} access={access} invoke={invoke} shown={shown && (fresh || rechecking) && childOpen !== 'conversation'} covered={childOpen === 'workflow'}
      rechecking={rechecking} labels={composerLabels} proof={proof} stage={!rmuxFamily && (!selected || isLinked)} prompts={prompts} queuedPrompts={queuedPrompts} promptDigests={promptDigests}
      onSubmitted={()=>setSubmission(value=>value+1)} onModeRead={setReadMode} holdSend={!!waiting && (rmux || proof?.kind==='pty' || waiting!=='unknown')} hostTyping={modelPicker.pending} running={turnWorking}
      cwd={selected ? selected.cwd ?? selected.row?.project : row?.project} roster={info?.info} onOpenTerminal={rmuxFamily ? undefined : onShowTerminal}
      quickTerminal={recheckingHerdr || rmuxFamily ? undefined : quickTerminal} screen={rechecking || startup ? undefined : paneScreen} />}
    {/* The workflow strip, model chip, counters and Working row render here, under the message field. */}
    <div className="agent-view-status" ref={setStatusSlot} hidden={!!childOpen}/>
  </section>;
}
