import {useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type ComponentProps,type DragEvent} from 'react';
import {Camera,ClipboardPaste,FilePlus2,LoaderCircle,Maximize2,Minimize2,Paperclip,SendHorizontal,SlidersHorizontal,Square,Terminal} from 'lucide-react';
import {publishComposerControl,takeRefocus,useDialogOpen,useDocked,useQuestionCard} from './agentDialogAnswer';
import {readClipboardImage,useClipboardPlatform} from './deviceClipboard';
import AttachmentPanel from './AttachmentPanel';
import AgentComposerAttachMenu from './AgentComposerAttachMenu';
import AgentMenuItem from './AgentMenuItem';
import {captureUiError,type UiErrorCause} from './i18n/localError';
import AgentComposerChips from './AgentComposerChips';
import AgentComposerInsert,{type PromptHistoryChips} from './AgentComposerInsert';
import AgentComposerNotice from './AgentComposerNotice';
import AgentComposerTerminal,{QuickTerminalStarted} from './AgentComposerTerminal';
import QuickTerminalOutput from './QuickTerminalOutput';
import type {QuickTerminalLaunch,QuickTerminalTarget} from './quickTerminal';
import {useAgentAttachments} from './useAgentAttachments';
import {acknowledgeStreamReceipt,adoptFreshReceipt,beginStreamReceipt,clearDraft,draftKey,finishStreamReceipt,flushDrafts,freshName,readDraft,saveDraft,useDraftStorageFailure,hydrateDrafts,useDraftHydration,useDraftPlace} from './agentDrafts';
import {uiErrorText} from './i18n/localError';
import ChatTerminalInput,{draftLimit,validTerminalDraft,validTerminalSource,type StockTarget,type PermissionMode,type TerminalControl,type TerminalDestination,type TerminalInputLabels,type TerminalProblem,type TerminalSource,type ZellijTarget} from './ChatTerminalInput';
import type {BoundConversation} from './ChatPanel';
import type {AccessLease,bindProtectedInvoke} from './access';
import {formatNumber,t,useUi} from './i18n/core';
import AgentComposerPalette,{type Suggestion} from './AgentComposerPalette';
import {useModeSwitch} from './AgentComposerMode';
import {endComposition as finishComposition} from './endComposition';
import {mergePrompts,promptsOf,recall,rememberPrompt,step,type Recall} from './agentComposerHistory';
import {matchSlash,pickerCommand,promptMode,slashName,slashText,type SlashCommand} from './agentSlashCommands';
import {useAgentCommandFolders} from './useAgentCommandFolders';
import type {AgentRoster} from './agentSession';
import {mentionAt,mentionText} from './agentFileMention';
import {useAgentFileSuggestions} from './useAgentFileSuggestions';
import {canRetry,promptsLike,receiptState,type SendPhase} from './agentSendReceipt';
import {streamReceipt as makeStreamReceipt,streamRuntimeMatches,streamSettled,type StoredStreamReceipt,type StreamIdentity} from './agentStreamReceipt';
import {useNow} from './relativeTime';
import {agentNames} from './agentImagePreferences';
import AgentHeldDraft from './AgentHeldDraft';
import {boxShows,markMirrorDraftRisk,mirroredText,mirrorMayContainDraft,settleMirror,takeBackMirror,useInputMirror} from './useInputMirror';
import {claudeDiscardProgress,claudeDiscardSeen,claudeMirroredPromptSeen,codexPromptLengthRefusal,codexPromptLengthRefusalRows,emptyAgentPromptSeen,rejectedCodexInput,readScreenBox,type RejectedCodexInput} from './agentInputLift';
import {noPromptDigests,type PromptDigests} from './agentPromptDigests';
import {tmuxStreamText} from './agentPromptChunks';
import {useComposerExpand} from './useComposerExpand';
import {stopWanted,useStopVisible} from './useStopVisible';
import {usePromptSuggestion} from './usePromptSuggestion';
import AgentComposerSuggestion from './AgentComposerSuggestion';
import type {ScreenSource} from './AgentPickerDock';
import PtyTerminalInput from './PtyTerminalInput';
import type {PaneTty} from './agentReports';
import './AgentComposer.css';

/** Evidence, already held by the view, of the terminal pane the followed conversation runs in. */
export type ComposerProof={kind:'tmux'|'rmux';paneId:string;serverInstance?:string;destination?:Extract<TerminalDestination,{paneId:string}>}|{kind:'herdr';pane:string;terminal:string}|{kind:'zellij';session:string;pane:number}|{kind:'pty';agent:PaneTty};
/** Legacy staging targets the separately bounded terminal draft, not this composer. */
const LIMIT=65536;
/** Why tmux cannot take a long draft for an agent exactly. */
const tmuxRefusals:Partial<Record<BoundConversation['agent'],'agentOpenCodeBoundaryWhitespace'|'agentGeminiBoundaryWhitespace'|'agentGrokTabs'>>={
  opencode:'agentOpenCodeBoundaryWhitespace',gemini:'agentGeminiBoundaryWhitespace','grok-acp':'agentGrokTabs'};
/** The height of the field, in px, past which the draft is more than one line. */
const TALL=56;
// A Zellij pane is named by the report itself and a plain terminal by its process: there is no destination to compare them with.
const proves=(proof:ComposerProof)=>(destination:TerminalDestination)=>proof.kind==='zellij' || proof.kind==='pty' ? true : 'paneId' in proof
  ? 'paneId' in destination && destination.paneId===proof.paneId && (!proof.destination||JSON.stringify(destination)===JSON.stringify(proof.destination))
  : 'pane' in destination && destination.pane===proof.pane && destination.terminal===proof.terminal;

function streamIdentity(source:TerminalSource|undefined,reference:boolean,proof:ComposerProof|undefined,destination:TerminalDestination|undefined):StreamIdentity|undefined {
  if(!source || !destination)return;
  // A fresh pane has no file: its process id (managed Herdr: the guard's own runtime proof below) is what a retained transfer is compared with.
  const base={path:source.view==='fresh'?`fresh:${source.panePid??'managed'}`:source.path,reference};
  if(proof?.kind==='herdr'&&(source.agent==='claude'||source.agent==='codex')&&'pane' in destination&&destination.pane===proof.pane&&destination.terminal===proof.terminal&&destination.promptRuntime){
    const {workspace,tab,pane,terminal,runtimeGeneration,promptRuntime}=destination;
    return {...base,agent:source.agent,herdr:{workspace,tab,pane,terminal,runtimeGeneration,promptRuntime}};
  }
  if(proof?.kind!=='tmux' || !('generation' in destination) || destination.paneId!==proof.paneId)return;
  const common={...base,...destination,serverInstance:proof.serverInstance??null};
  if(source.agent==='opencode')return source.view==='conversation'&&source.transcriptSessionId?{agent:'opencode',...common,transcriptSessionId:source.transcriptSessionId}:undefined;
  return source.agent==='claude'||source.agent==='codex'||source.agent==='gemini'||source.agent==='grok-acp'?{agent:source.agent,...common}:undefined;
}

/** The message box of the Agent view: always present under a followed conversation.
 * With a proof the input binds itself to the proven pane and Send goes straight to the agent's terminal; without one
 * the explicit destination confirmation stays. Unverified sessions retain a native draft without writing input. */
export default function AgentComposer(props:ComponentProps<typeof ReadyAgentComposer>) {
  const hydration=useDraftHydration();
  useUi();
  if(hydration==='ready')return <ReadyAgentComposer {...props}/>;
  return <p role="status" className="agent-composer-note">{t(hydration==='failed'?'agentDraftLoadFailed':'agentDraftLoading')}
    {hydration==='failed'&&<button type="button" className="subtle-button" onClick={()=>void hydrateDrafts()}>{t('connectionRetry')}</button>}
  </p>;
}

function ReadyAgentComposer({sessionId,hostId,conversation,access,invoke,shown,covered=false,labels,proof,stage,rechecking=false,prompts=[],queuedPrompts=[],promptDigests=noPromptDigests,onSubmitted,holdSend:dialogReported=false,running=false,cwd,roster,onOpenTerminal,quickTerminal,screen,onModeRead,hostTyping=false}:{
  sessionId:string;
  /** The saved host, so an unsent draft is the same one after a reload or a new connection. */
  hostId:string;conversation:BoundConversation;access:AccessLease;invoke:ReturnType<typeof bindProtectedInvoke>;shown:boolean;/** Out of sight while the workflow explorer is open; it stays bound, so the explorer's Stop can send. */covered?:boolean;
  labels?:TerminalInputLabels;proof?:ComposerProof;stage:boolean;
  /** Preserve the editor while the Agent view rechecks a previously bound conversation. */
  rechecking?:boolean;
  /** What the conversation already holds as the person's prompts, so a receipt settles from the transcript. */
  prompts?:readonly string[];
  queuedPrompts?:readonly string[];
  promptDigests?:PromptDigests;
  onSubmitted?:()=>void;
  /** The mode the terminal showed after the mode button's Shift+Tab, for the header chip. */
  onModeRead?:(mode:PermissionMode)=>void;
  /** The agent has a dialog open (an approval, a question, a plan or a menu): Enter would answer it, so nothing is typed into it. */
  holdSend?:boolean;
  /** The host is typing into the agent's box (a model switch): meanwhile the box is neither mirrored nor written, and nothing is sent. */
  hostTyping?:boolean;
  /** The agent is running a turn that Stop can interrupt (not idle, waiting, blocked, or only holding background work). Stop shows only then. */
  running?:boolean;
  /** The host folder the agent works in: the root of `@` file mentions. Without it there is no file picker. */
  cwd?:string;
  /** What the session has loaded; its skills join the slash commands the menu offers. */
  roster?:AgentRoster;
  /** Explicit user-created quick terminal navigation, not composer recovery. */
  onOpenTerminal?:()=>void;
  /** Where a new terminal tab can be made from here: the multiplexer the terminal is attached to. Without it the Terminal button is not offered. */
  quickTerminal?:QuickTerminalTarget;
  /** The screen of the pane the agent runs in: its input box is mirrored into the draft. */
  screen?:ScreenSource;
}) {
  useUi();
  // The agent's own session names the conversation, so a transcript that moves to a new file keeps its draft.
  // A fresh pane has no report or file: its process names it, so another process of the same pane never inherits the draft.
  const fresh=conversation.fresh;
  const name=fresh?freshName(fresh):conversation.report?.sessionId??conversation.path;
  const key=JSON.stringify([sessionId,conversation.agent,name]);
  // The stored draft is named without the live session, so it survives a reload and a reconnect.
  const {stored,moving}=useDraftPlace(draftKey(hostId,conversation.agent,name));
  const startup=!!conversation.startup;
  // A reported startup and a fresh pane each take one first prompt: nothing else of a followed conversation is offered.
  const first=startup||!!fresh;
  const startupKey=first?JSON.stringify([key,conversation.path,conversation.startup,fresh]):undefined;
  const [firstAttempt,setFirstAttempt]=useState<string>();
  const [draft,setDraft]=useState(()=>readDraft(stored)?.text??'');
  const storageFailed=useDraftStorageFailure();
  const [savedStream,setSavedStream]=useState<{key:string;receipt?:StoredStreamReceipt}>(()=>({key:stored,receipt:readDraft(stored)?.streamReceipt}));
  const stream=savedStream.key===stored?savedStream.receipt:readDraft(stored)?.streamReceipt;
  const streamDispatch=useRef<{key:string;id:string}|undefined>(undefined);
  const [streamSaveFailed,setStreamSaveFailed]=useState(false);
  const streamRevision=useRef(0);
  const revision=useRef(0),composing=useRef(false),current=useRef(key),storedKey=useRef(stored);
  const [compositionActive,setCompositionActive]=useState(false);
  const [attachmentOpen,setAttachmentOpen]=useState(false);
  const [terminalOpen,setTerminalOpen]=useState(false);
  const quickScope=quickTerminal?JSON.stringify([key,quickTerminal]):undefined;
  const [started,setStarted]=useState<{scope:string;access:AccessLease;launch:QuickTerminalLaunch}>();
  const currentLaunch=shown&&access.current()&&started?.access===access&&started.scope===quickScope?started.launch:undefined;
  useLayoutEffect(()=>{if(started&&!currentLaunch)setStarted(undefined);},[started,currentLaunch]);
  const terminalButton=useRef<HTMLButtonElement>(null),clipButton=useRef<HTMLButtonElement>(null),fileInput=useRef<HTMLInputElement>(null),photoInput=useRef<HTMLInputElement>(null);
  const [attachmentOptions,setAttachmentOptions]=useState(false);
  const [clipboardError,setClipboardError]=useState<UiErrorCause>('');
  const [clipboardBusy,setClipboardBusy]=useState(false);
  const clipboardPlatform=useClipboardPlatform();
  const closeMenu=useCallback((restoreFocus:boolean)=>{setAttachmentOpen(false);if(restoreFocus)clipButton.current?.focus({preventScroll:true});},[]);
  const clipboardRead=useRef<AbortController|null>(null);
  useEffect(()=>{setClipboardBusy(false);setClipboardError('');return ()=>{clipboardRead.current?.abort();clipboardRead.current=null;};},[key]);
  const [boundControl,setControl]=useState<TerminalControl>();
  const control=rechecking?undefined:boundControl;
  const [reconnectDraft,setReconnectDraft]=useState<{key:string;draft:string}>();
  const [mirrorBlocked,setMirrorBlocked]=useState(false);
  // The view answers dialogs through the same bound input.
  // A plain terminal takes prompts only, so no dialog is offered its input.
  const answering=labels?.backend==='pty'?undefined:control;
  useEffect(()=>{publishComposerControl(sessionId,answering);return()=>publishComposerControl(sessionId,undefined);},[sessionId,answering]);
  const [dismissed,setDismissed]=useState<TerminalProblem>();
  const field=useRef<HTMLTextAreaElement>(null);
  const box=useRef<HTMLElement>(null),tall=useRef(false);
  const editor=useComposerExpand(box,field);
  const paletteId=useId();
  const walk=useRef<Recall>({index:null,text:''});
  const [historyOpen,setHistoryOpen]=useState(false);
  const [slashIndex,setSlashIndex]=useState(0),[slashClosed,setSlashClosed]=useState(false),[caret,setCaret]=useState(0);
  const wantCaret=useRef<number|undefined>(undefined);
  // Where the terminal's caret was in the text the mirror took: put once the draft shows that text (the draft changes a render later).
  const mirroredCaret=useRef<{text:string;at:number}|undefined>(undefined);
  const [receipt,setReceipt]=useState<{text:string;phase:SendPhase;at:number;before:number;beforeQueued:number;mirrored?:boolean;streamed?:boolean;revision:number}>();
  const [stopArmed,setStopArmed]=useState(false);
  // A recalled prompt is shown, not kept: the stored draft stays until the person edits.
  const edit=useCallback((next:string,keep=true)=>{
    revision.current++;setDraft(next);setStreamSaveFailed(false);setMirrorBlocked(false);setSlashClosed(false);setHistoryOpen(false);setSlashIndex(0);
    if(!next)clearDraft(storedKey.current);else if(keep && !composing.current)saveDraft(storedKey.current,{text:next});
  },[]);
  useEffect(()=>{
    if(!stopArmed)return;
    const timer=setTimeout(()=>setStopArmed(false),4000);
    return ()=>clearTimeout(timer);
  },[stopArmed]);
  useEffect(()=>{
    current.current=key;storedKey.current=stored;revision.current++;streamRevision.current=revision.current;composing.current=false;
    const saved=readDraft(stored);
    setCompositionActive(false);setMirrorBlocked(false);setAttachmentOpen(false);setAttachmentOptions(false);setDraft(saved?.text??'');setReceipt(undefined);setSavedStream({key:stored,receipt:saved?.streamReceipt});setStreamSaveFailed(false);streamDispatch.current=undefined;setStopArmed(false);setHistoryOpen(false);walk.current={index:null,text:''};
  },[key,stored]);
  // The terminal composer edits the same stored draft while this view is hidden.
  useEffect(()=>{if(shown&&!composing.current)setDraft(readDraft(stored)?.text??'');},[shown]);
  const attach=useAgentAttachments({key,stored,shown,sessionId,draft,caret,composing,edit,place:position=>{wantCaret.current=position;}});
  // What the agent receives: every token already replaced by the path of its uploaded file.
  const text=attach.expanded;
  const source=useMemo<TerminalSource|undefined>(()=>{
    const value=fresh?{agent:conversation.agent,path:'',view:'fresh' as const,inlineImages:false,...fresh.panePid!==undefined&&{panePid:fresh.panePid}}
      :{agent:conversation.agent,path:conversation.path,view:'conversation' as const,inlineImages:false,...(conversation.transcriptSessionId?{transcriptSessionId:conversation.transcriptSessionId}:{}),...(startup?{startup:true}:{})};
    return validTerminalSource(value)?Object.freeze(value):undefined;
  },[conversation.agent,conversation.path,conversation.transcriptSessionId,startup,fresh?.panePid]);
  const guarded=conversation.agent==='claude'||conversation.agent==='codex' ? conversation.agent : undefined;
  // The stock Herdr and Zellij commands know Claude Code, Codex and Gemini CLI only; any other agent never reaches them.
  const stockAgent=guarded ?? (conversation.agent==='gemini' ? conversation.agent : undefined);
  const automatic=!!proof && !!labels && proof.kind===labels.backend;
  const proofKey=JSON.stringify(proof);
  const proofCheck=useMemo(()=>automatic?proves(proof!):undefined,[automatic,proofKey]);
  // A host without the guard takes input through Herdr's own commands, addressed to the pane Herdr links to this conversation.
  const stock=useMemo<StockTarget|undefined>(()=>{
    const host=conversation.herdr;
    // Gemini CLI's Herdr conversation is read by reference, so its session id is the report's.
    return proof?.kind==='herdr' && host && host.paneId===proof.pane && host.terminalId===proof.terminal && stockAgent
      ? Object.freeze({herdrSession:host.herdrSession,pane:host.paneId,terminal:host.terminalId,agent:stockAgent,agentSessionId:conversation.report?.sessionId ?? conversation.path}) : undefined;
  },[proofKey,conversation.herdr?.herdrSession,conversation.herdr?.paneId,conversation.herdr?.terminalId,stockAgent,conversation.path,conversation.report?.sessionId]);
  // A Zellij host takes input to the pane the agent's report names, and only while that pane still runs this agent.
  const zellij=useMemo<ZellijTarget|undefined>(()=>proof?.kind==='zellij' && stockAgent ? Object.freeze({zellijSession:proof.session,pane:proof.pane,agent:stockAgent}) : undefined,[proofKey,stockAgent]);
  // A dialog the report names, or one the screen shows, takes Enter and typed keys itself.
  const questionPending=useQuestionCard(sessionId);
  const dialogOpen=useDialogOpen(sessionId);
  // Codex showing a sub-agent holds everything as a dialog does: keys, a draft and Escape would reach that thread, not this conversation.
  const boxSays=usePromptSuggestion({screen,agent:agentNames[conversation.agent],active:shown});
  const holdSend=rechecking || dialogOpen || dialogReported || questionPending || !!boxSays.subagent;
  // While the agent's dialog is in the dialog dock the box is hidden, not unmounted: it keeps its draft and the bound input the dialog answers through.
  const docked=useDocked(sessionId),wasDocked=useRef(false);
  useEffect(()=>{
    if (wasDocked.current && !docked && takeRefocus(sessionId) && shown && document.activeElement === document.body) {
      field.current?.focus({preventScroll:true});
    }
    wasDocked.current=docked;
  },[docked,sessionId,shown]);
  // Agent to TUI goes through the guarded keys and paste of tmux, or the pane-checked commands of Zellij and of Herdr's own agent input, for the text the agent
  // would receive as typed (no attachment expanded, none queued). Stock Herdr needs its pane target, and its paste is one bracketed write, so a draft over the Herdr limit stays here.
  const answer=control?.answer,backend=labels?.backend;
  // Gemini CLI's box is only emptied, at Send: a paste into it can fold into a placeholder or open its lists, and then it cannot be read back.
  const clearOnly=conversation.agent==='gemini';
  const boxWriter=useMemo(()=>!first && answer && control?.ready && (guarded || backend==='tmux' && (conversation.agent==='opencode' || conversation.agent==='grok-acp') || clearOnly) && (backend==='tmux' || (backend==='zellij' && zellij) || (backend==='herdr' && stock)) && (clearOnly || text===draft) && !queuedPrompts?.length && (!draft || validTerminalDraft(draft,draftLimit(backend,true)))
    ? {clear:(lines:number,end?:true)=>answer({kind:'clear_input',lines,...end&&{end},...backend==='tmux' && !clearOnly && /[\n\t]/.test(draft) && {paste:true as const}}),insert:(value:string)=>answer({kind:'insert',text:value})} : undefined,
    [first,answer,control?.ready,backend,zellij,stock,guarded,conversation.agent,text,draft,queuedPrompts?.length]);
  const [recovered,setRecovered]=useState(false);
  const [takingBack,setTakingBack]=useState(false);
  const submitAfterTakeBack=useRef<{target:string;revision:number}|undefined>(undefined);
  const [discardConfirmation,setDiscardConfirmation]=useState<{target:string;id:string;input:RejectedCodexInput}>();
  const [discardAttempt,setDiscardAttempt]=useState<string>();
  const discardFlight=useRef(false);
  const [discarding,setDiscarding]=useState(false);
  const [claudeConfirmation,setClaudeConfirmation]=useState<{target:string;seen:readonly string[]}>();
  const [claudeDiscardFailed,setClaudeDiscardFailed]=useState(false);
  useEffect(()=>{setRecovered(false);setDiscardConfirmation(undefined);setDiscardAttempt(undefined);setClaudeConfirmation(undefined);setClaudeDiscardFailed(false);setDiscarding(false);},[key,stored]);
  const heldStream=!!stream;
  useEffect(()=>{if(stream)markMirrorDraftRisk(key);},[stream,key]);
  const commitContext=useRef({key,stored,source,reference:conversation.reference===true,proof,draft,text,promptDigests,queueCount:queuedPrompts.length});commitContext.current={key,stored,source,reference:conversation.reference===true,proof,draft,text,promptDigests,queueCount:queuedPrompts.length};
  const canReadRuntime=shown&&!!control?.ready&&access.current();
  // On the render where the source changes, the input still reports the previous binding's destination: never pair the two.
  const boundFor=useRef({destination:control?.destination,source});
  if(boundFor.current.destination!==control?.destination)boundFor.current={destination:control?.destination,source};
  const runtime=useMemo(()=>streamIdentity(source,conversation.reference===true,proof,canReadRuntime&&boundFor.current.source===source?control?.destination:undefined),[source,conversation.reference,proofKey,canReadRuntime,control?.destination]);
  async function beginCommit(digest:string,destination:TerminalDestination|undefined,ownsDraft:()=>boolean):Promise<false|(()=>void)> {
    const sameBinding=()=>{
      const context=commitContext.current;
      return ownsDraft()&&context.key===key&&context.stored===stored&&JSON.stringify(context.proof)===proofKey&&context.source===source&&context.reference===(conversation.reference===true);
    };
    const next=commitContext.current;
    if(!sameBinding())return false;
    const identity=streamIdentity(next.source,next.reference,next.proof,destination);
    let provided=0;for(const _ of next.text)provided++;
    const pending=identity&&makeStreamReceipt(identity,digest,provided,next.promptDigests,next.queueCount);
    if(!pending || !next.promptDigests.latest){setMirrorBlocked(true);return false;}
    const sentRevision=revision.current;
    const retireUndispatched=()=>{
      // Only this receipt can be retired before Commit, even if a report moved it.
      finishStreamReceipt(stored,pending.id);
      if(storedKey.current!==stored)finishStreamReceipt(storedKey.current,pending.id);
      if(streamDispatch.current?.id===pending.id)streamDispatch.current=undefined;
      setSavedStream(previous=>previous.receipt?.phase!=='unverified'&&previous.receipt?.id===pending.id?{key:previous.key}:previous);
      if(current.current===key)setReceipt(previous=>previous?.streamed&&previous.phase==='pending'&&previous.text===next.text?{...previous,phase:'refused'}:previous);
    };
    const persisted=await beginStreamReceipt(stored,next.draft,pending);
    if(!sameBinding()||current.current!==key||storedKey.current!==stored||revision.current!==sentRevision){
      retireUndispatched();
      return false;
    }
    if(!persisted){setStreamSaveFailed(true);return false;}
    streamDispatch.current={key:stored,id:pending.id};streamRevision.current=sentRevision;
    setSavedStream({key:stored,receipt:pending});markMirrorDraftRisk(key);return retireUndispatched;
  }
  const committingStream=heldStream&&!!streamDispatch.current&&receipt?.phase==='pending'&&!!control?.busy;
  const retainedSend=(receipt?.mirrored||receipt?.streamed) && receipt.text===text && (receipt.phase==='refused'||receipt.phase==='unknown');
  const retainedMirror=retainedSend && receipt?.mirrored;
  // How often the conversation held this draft when the field first showed it: one more, as its newest prompt, means it was sent.
  const held=useRef({key,draft:'',before:0});
  const holds=draft?promptsLike(prompts,draft)+promptsLike(queuedPrompts,draft):0;
  if(held.current.key!==key||held.current.draft!==draft)held.current={key,draft,before:holds};
  const sentElsewhere=holds>held.current.before&&[prompts,queuedPrompts].some(list=>promptsLike(list.slice(-1),draft)>0);
  const mirror=useInputMirror({screen,sent:sentElsewhere,agent:agentNames[conversation.agent],active:shown&&!fresh&&labels?.backend!=='pty',mirrorKey:key,draft,hold:hostTyping || takingBack || discarding || recovered || holdSend || !!control?.busy || !!retainedSend || !!heldStream || receipt?.phase==='unknown' || (reconnectDraft?.key===key&&reconnectDraft.draft===draft),paused:compositionActive,writer:clearOnly?undefined:boxWriter,readClipped:control?.readClippedDraft,typing:()=>!!field.current&&document.activeElement===field.current,
    adopt:(text,at)=>{edit(text);wantCaret.current=text.length;mirroredCaret.current=at===undefined ? undefined : {text,at};}});
  // The agent's suggested next prompt, drawn faint in its empty input box: the field's placeholder while the draft is empty, never a draft itself.
  const suggestion=draft||holdSend||control?.busy?undefined:boxSays.suggestion;
  const useSuggestion=()=>{if(!suggestion)return;edit(suggestion);wantCaret.current=suggestion.length;field.current?.focus({preventScroll:true});};
  const live=(shown || !!mirror?.leaving) && !rechecking && !!labels && !!source && access.current();
  const ready=!!control?.ready;
  // tmux takes a long prompt as one bounded paste; a managed Herdr stream is available only after an exact running-guard probe.
  const canStream=(backend==='tmux'&&tmuxStreamText(conversation.agent,text)&&(conversation.agent!=='opencode'||!!conversation.transcriptSessionId))||(backend==='herdr'&&control?.promptStream===true&&(conversation.agent==='claude'||conversation.agent==='codex'));
  // A managed guard that cannot stream a prompt takes no first one: the draft stays here and nothing is written to the agent.
  const streamless=!!fresh&&backend==='herdr'&&ready&&!canStream;
  const singleLimit=draftLimit(labels?.backend??'tmux',true);
  const bytes=canStream?Infinity:singleLimit;
  const uncertainDraft=receipt?.phase==='unknown'&&receipt.text===text;
  const problem=control?.problem;
  const blocked=problem?.key==='chatHerdrBlocked'||problem?.key==='chatTerminalStreamUnavailable'||problem?.key==='chatTerminalOneLineOnly'||problem?.key==='chatTerminalFirstPromptSpent';
  const retryDraftChanged=()=>!!receipt && (receipt.revision!==revision.current || receipt.text!==text);
  const canRetryCurrentDraft=()=>!blocked && !uncertainDraft && !retryDraftChanged();
  const reconnectEditedDraft=receipt?.phase==='refused' && retryDraftChanged() && !ready;
  // A fresh pane's refusal proves nothing was written (the host retired no keys), so its one attempt is still unspent.
  useEffect(()=>{if(fresh&&receipt?.phase==='refused')setFirstAttempt(undefined);},[fresh,receipt?.phase]);
  const sendable=ready && !moving && !streamless && (!startupKey||startupKey!==firstAttempt) && !discarding && !takingBack && !heldStream && !holdSend && !hostTyping && !uncertainDraft && mirror?.note!=='syncing' && !blocked && validTerminalDraft(text,bytes) && !control!.busy && !attach.busy && !clipboardBusy;
  const draftProblem=ready && !!text && !validTerminalDraft(text,bytes)
    ? !validTerminalDraft(text,Infinity)?t('agentComposerInvalidDraft'):backend==='tmux'&&tmuxRefusals[conversation.agent]&&!tmuxStreamText(conversation.agent,text)?t(tmuxRefusals[conversation.agent]!):t('agentComposerTooLong',{limit:formatNumber(bytes)}) : undefined;
  const agent=conversation.agent;
  // Grok Build ignores Escape; its Ctrl+C is sent by the tmux host only, after reading the pane (#5660).
  const stoppable=ready && backend!=='rmux' && backend!=='pty' && !first && (agent!=='grok-acp' || backend==='tmux');
  // Stop shows on positive evidence of a running turn only; it hands focus to the message box when it goes while it has focus.
  // The grace never outlives the terminal binding or a dialog: those hide it at once.
  const showStop=useStopVisible(stopWanted({stoppable,running,dialog:holdSend})) && stoppable && !holdSend;
  const stopNode=useRef<HTMLButtonElement|null>(null),stopHadFocus=useRef(false);
  // A callback ref detaches before React removes the node, while it still holds the focus.
  const stopRef=useCallback((node:HTMLButtonElement|null)=>{
    if(!node && stopNode.current && document.activeElement===stopNode.current)stopHadFocus.current=true;
    stopNode.current=node;
  },[]);
  useLayoutEffect(()=>{
    if(!running || !showStop)setStopArmed(false);
    if(!showStop && stopHadFocus.current){stopHadFocus.current=false;field.current?.focus({preventScroll:true});}
  },[running,showStop]);
  // Shift+Tab has a verified key profile for Claude Code on tmux only; every other terminal hides the button.
  const modeSwitch=useModeSwitch(control,!first && labels?.backend==='tmux' && agent==='claude',key,onModeRead);
  // Skills and custom commands are Claude Code's: its session roster and its .claude folders. Nothing else is read for another agent.
  const folders=useAgentCommandFolders({sessionId,invoke,cwd,wanted:agent==='claude' && draft.startsWith('/')});
  const extra=useMemo<SlashCommand[]>(()=>agent==='claude' ? [...(roster?.skills??[]).filter(slashName).map(name=>({name,kind:'skill' as const})),...folders] : [],[agent,roster,folders]);
  const slash=!slashClosed && !compositionActive ? matchSlash(agent,draft,extra) : undefined;
  const mode=promptMode(agent,draft),picker=pickerCommand(agent,draft);
  // An @ path is plain text to OpenCode (its own picker makes the real mention), and nothing here has checked it for Grok Build, so the folder is not offered.
  const mention=!slash && !slashClosed && !compositionActive && cwd && agent!=='opencode' && agent!=='grok-acp' ? mentionAt(draft,caret) : undefined;
  const files=useAgentFileSuggestions({sessionId,invoke,cwd,mention});
  // What the touch strip and the arrow keys recall: this conversation's transcript prompts plus the ones sent from here.
  const history=mergePrompts(prompts,promptsOf(key));
  const walking=walk.current.index!==null && draft===walk.current.text;
  const typed=!!slash || (!!mention && files.length>0);
  // One list for all kinds of suggestion, so the keys and the listbox behave the same; the history list, opened by its chip, replaces the typed ones.
  const popup:{label:string;items:Suggestion[];pick:(index:number)=>void}|undefined=historyOpen ? {label:t('agentComposerHistoryList'),
      items:[...history].reverse().map(prompt=>({key:prompt,label:prompt})),
      pick:index=>{
        const text=[...history].reverse()[index];
        if(text!==draft)wantCaret.current=text.length;
        walk.current={index:null,text:''};edit(text);field.current?.focus({preventScroll:true});
      }}
    : slash?{label:t('agentComposerCommands'),
      items:slash.map(command=>({key:command.name,label:`/${command.name}`,hint:command.picker?t('agentComposerOpensPicker'):command.kind==='skill'?t('agentComposerKindSkill'):command.kind==='command'?t('agentComposerKindCommand'):undefined})),pick:index=>pick(slash[index])}
    : mention && files.length ? {label:t('agentComposerFiles'),items:files.map(entry=>({key:entry.name,label:entry.isDir?`${entry.name}/`:entry.name})),
      pick:index=>{
        const text=mentionText(mention,files[index]);
        wantCaret.current=mention.start+text.length;edit(draft.slice(0,mention.start)+text+draft.slice(caret));field.current?.focus({preventScroll:true});
      }} : undefined;
  useEffect(()=>{
    if(wantCaret.current===undefined)return;
    field.current?.setSelectionRange(wantCaret.current,wantCaret.current);setCaret(wantCaret.current);wantCaret.current=undefined;
  },[draft]);
  useEffect(()=>{
    const mirrored=mirroredCaret.current;
    if(mirrored?.text!==draft)return;
    field.current?.setSelectionRange(mirrored.at,mirrored.at);setCaret(mirrored.at);mirroredCaret.current=undefined;
  },[draft]);
  // The field grows with what is typed, soft wraps included, up to the height its stylesheet allows; no line is clipped. Once a draft
  // needs a second line the composer takes its tall layout and keeps it until the draft is empty again, so it cannot flip back and forth.
  useLayoutEffect(()=>{
    const element=field.current;
    if(!element || !box.current)return;
    // Collapsing the field to measure it clamps its scroll to 0, which would hide the caret line of a draft taller than the field.
    const scrolled=element.scrollTop;
    element.style.height='auto';
    if(!draft)tall.current=false;else if(!tall.current && element.scrollHeight>TALL)tall.current=true;
    box.current.toggleAttribute('data-multiline',tall.current);
    // An empty field keeps its one-line height: a placeholder that wraps in a narrow field must not make it taller. The full-screen editor
    // is sized by its stylesheet, and it is the grown field at its limit, with text left to scroll, that offers it.
    element.style.height='auto';element.style.height=draft && !editor.expanded?`${element.scrollHeight}px`:'';
    if(!editor.expanded)box.current.toggleAttribute('data-capped',!!draft && element.scrollHeight>element.clientHeight);
    // Typing at the end keeps the last line in view; an edit elsewhere keeps the scroll where the browser put it.
    element.scrollTop=draft && element.selectionStart===draft.length?element.scrollHeight:scrolled;
  },[draft,labels,stage,editor.expanded]);
  const insert=(text:string,at:number)=>{edit(draft.slice(0,at)+text+draft.slice(at));wantCaret.current=at+text.length;field.current?.focus({preventScroll:true});};
  const move=(direction:'older'|'newer')=>{
    const next=step(history,walk.current,draft,direction);
    if(next){walk.current=next;if(next.text!==draft)wantCaret.current=next.text.length;edit(next.text,false);field.current?.focus({preventScroll:true});}
  };
  const chips:PromptHistoryChips={open:historyOpen,canOlder:!(walking && walk.current.index===0),canNewer:walking,
    onList:()=>{setHistoryOpen(open=>!open);setSlashIndex(0);},onOlder:()=>move('older'),onNewer:()=>move('newer')};
  const pick=(command:SlashCommand)=>{edit(slashText(command));if(command.bare)setSlashClosed(true);field.current?.focus({preventScroll:true});};
  const now=useNow(1000,receipt?.phase==='accepted'&&!heldStream);
  const state=heldStream?undefined:receipt && receiptState({phase:receipt.phase,text:receipt.text,before:receipt.before,beforeQueued:receipt.beforeQueued,prompts,queued:queuedPrompts,elapsedMs:now-receipt.at});
  // A command that opens a dialog writes no conversation record: the dialog it opened is all the echo there will be.
  const commandShown=dialogOpen && receipt?.phase==='accepted' && !!pickerCommand(conversation.agent,receipt.text);
  useEffect(()=>{if(commandShown&&!stream)setReceipt(undefined);},[commandShown,stream]);
  // Only this binding's own process proof says the first prompt a fresh managed Herdr runtime committed is this
  // conversation's: the receipt of a replaced process stays where it was.
  useEffect(()=>{
    const at=runtime?.herdr;
    if(fresh||!at)return;
    const from=draftKey(hostId,conversation.agent,freshName({paneId:at.pane,terminalId:at.terminal}));
    const kept=readDraft(from)?.streamReceipt,source={path:runtime.path,reference:runtime.reference};
    if(!kept||kept.phase==='unverified'||!streamRuntimeMatches({...kept,identity:{...kept.identity,...source}},runtime))return;
    if(!adoptFreshReceipt(from,stored,source))return;
    const moved=readDraft(stored);
    setDraft(moved?.text??'');setSavedStream({key:stored,receipt:moved?.streamReceipt});
  },[runtime,fresh,stored,hostId,conversation.agent]);
  // A new exact digest after the captured frontier can settle even if the final host acknowledgement was lost.
  useEffect(()=>{
    // A composition's latest text is saved on compositionend. Do not unlock the old stored draft first.
    if(composing.current || discardFlight.current || !stream || stream.phase==='unverified' || discardAttempt===stream.id || !commandShown && !streamSettled(stream,runtime,promptDigests,queuedPrompts.length))return;
    const unchangedView=revision.current===streamRevision.current;
    const cleared=finishStreamReceipt(stored,stream.id,true);
    if(cleared===undefined)return;
    if(receipt?.streamed)rememberPrompt(key,receipt.text);
    if(cleared&&unchangedView){edit('');editor.dismiss();}
    setReceipt(undefined);setSavedStream({key:stored});setRecovered(false);
  },[stream,runtime,promptDigests,queuedPrompts.length,stored,key,receipt,edit,editor,compositionActive,discardAttempt,commandShown]);
  const [runtimeLimit,setRuntimeLimit]=useState<number>();
  const [rejection,setRejection]=useState<RejectedCodexInput>();
  const inspectRejectedCodex=control?.inspectRejectedCodex;
  const managedRejection=backend==='herdr';
  const rejectionRead=useRef<Promise<RejectedCodexInput|undefined>|undefined>(undefined);
  useEffect(()=>{
    setRejection(undefined);
    if(!screen || agent!=='codex' || !stream || stream.phase==='unverified' || !streamRuntimeMatches(stream,runtime)){setRuntimeLimit(undefined);return;}
    let active=true;
    const read=()=>{
      const limit=codexPromptLengthRefusal(screen,stream.provided);
      if(!managedRejection){setRuntimeLimit(limit);setRejection(rejectedCodexInput(screen,stream.provided));return;}
      // Managed Herdr: the host reads the exact styled editor and live caret; this client's own screen cannot.
      if(!inspectRejectedCodex||stream.phase!=='accepted'){setRuntimeLimit(limit);return;}
      if(discardFlight.current||rejectionRead.current)return;
      const pending=inspectRejectedCodex(stream.provided);
      rejectionRead.current=pending;
      void pending.then(editor=>{
        if(!active)return;
        setRejection(editor);
        setRuntimeLimit(editor?codexPromptLengthRefusalRows(editor.seen,editor.provided,editor.width):limit);
      }).finally(()=>{if(rejectionRead.current===pending)rejectionRead.current=undefined;});
    };
    read();
    const sub=screen.subscribe(read,['output']);
    return()=>{active=false;sub.dispose();};
  },[screen,agent,stream,runtime,managedRejection,inspectRejectedCodex]);
  // A touch keyboard can keep the last word as an open composition that neither Send nor a compositionend ends: leaving the
  // field ends it, as a tap elsewhere does (#1840). Send then waits for the render that holds the committed draft.
  const submitAfterComposition=useRef<string|undefined>(undefined);
  const submissionTarget=JSON.stringify([key,proofKey,stock,zellij,source,labels?.backend]);
  // The stable server instance must agree exactly if supplied; across generations streamRuntimeMatches
  // also requires a positive instance. A connection-local generation suffices only when both omit it.
  const recoveryTarget=JSON.stringify([submissionTarget,stored,runtime,shown,docked,holdSend,stream?.phase==='accepted'?stream.id:null]);
  const recoveryContext=useRef(recoveryTarget);recoveryContext.current=recoveryTarget;
  useEffect(()=>{setDiscardConfirmation(undefined);setClaudeConfirmation(undefined);},[recoveryTarget]);
  const canDiscard=stream?.phase==='accepted'&&!!runtime&&streamRuntimeMatches(stream,runtime)&&stream.identity.serverInstance===runtime.serverInstance&&(!fresh||control?.freshCommitDigest===stream.sha256)&&!!rejection&&!!control?.discardRejectedCodexInput&&!control.busy&&!holdSend&&discardAttempt!==stream.id;
  function armDiscard(){
    if(canDiscard&&stream?.phase==='accepted'&&rejection)setDiscardConfirmation({target:recoveryTarget,id:stream.id,input:rejection});
  }
  async function confirmDiscard(){
    const confirmation=discardConfirmation;
    setDiscardConfirmation(undefined);
    if(!confirmation||!canDiscard||!screen||!control||!runtime||stream?.phase!=='accepted'||stream.id!==confirmation.id||confirmation.target!==recoveryTarget||discardFlight.current||composing.current)return;
    discardFlight.current=true;setDiscardAttempt(confirmation.id);
    const sameMarker=()=>{
      const current=readDraft(stored)?.streamReceipt;
      return current?.phase==='accepted'&&current.id===confirmation.id&&current.sha256===stream.sha256&&current.provided===stream.provided&&JSON.stringify(current.identity)===JSON.stringify(stream.identity)&&streamRuntimeMatches(current,runtime)&&current.identity.serverInstance===runtime.serverInstance;
    };
    try {
      let observed:RejectedCodexInput|undefined;
      if(managedRejection){
        await rejectionRead.current;
        if(recoveryContext.current!==confirmation.target||!sameMarker())return;
        observed=await inspectRejectedCodex?.(confirmation.input.provided);
      }else{
        await screen.readAgain?.();
        observed=rejectedCodexInput(screen,confirmation.input.provided);
      }
      if(recoveryContext.current!==confirmation.target||!sameMarker()||JSON.stringify(observed)!==JSON.stringify(confirmation.input))return;
      if(await control.answer({kind:'discard_rejected_codex_input',...confirmation.input})&&recoveryContext.current===confirmation.target&&sameMarker()){
        // Remove only this durable hold, retaining the native draft and its attachments irrespective of edits.
        if(finishStreamReceipt(stored,confirmation.id,false)===undefined)return;
        streamDispatch.current=undefined;setRecovered(true);setReceipt(undefined);setSavedStream({key:stored});
      }
    } catch { /* unverified: keep the native draft held; never retry */ } finally {discardFlight.current=false;}
  }
  const claudeSeen=mirrorBlocked&&screen&&agent==='claude'?claudeDiscardSeen(screen):undefined;
  const canDiscardClaude=!!claudeSeen&&!!control?.discardClaudeInput&&!!runtime&&!!draft&&validTerminalDraft(text,Infinity)&&!heldStream&&!uncertainDraft&&!holdSend&&!control.busy&&!discarding&&mirror?.note!=='syncing'&&!compositionActive;
  function armClaudeDiscard(){
    if(canDiscardClaude&&claudeSeen)setClaudeConfirmation({target:recoveryTarget,seen:claudeSeen});
  }
  async function confirmClaudeDiscard(){
    const confirmation=claudeConfirmation;setClaudeConfirmation(undefined);
    if(!confirmation||!canDiscardClaude||!screen||!control||confirmation.target!==recoveryTarget||discardFlight.current||composing.current)return;
    if(!flushDrafts()||readDraft(stored)?.text!==draft){setClaudeDiscardFailed(true);return;}
    discardFlight.current=true;setDiscarding(true);setClaudeDiscardFailed(false);
    const owns=()=>recoveryContext.current===confirmation.target&&access.current()&&!composing.current&&!readDraft(stored)?.streamReceipt;
    try {
      await screen.readAgain?.();
      let seen=claudeDiscardSeen(screen);
      if(!owns()||JSON.stringify(seen)!==JSON.stringify(confirmation.seen))return;
      for(let step=0;step<81&&seen&&owns();step++){
        const before=seen;
        if(!await control.answer({kind:'discard_claude_input_step',seen:before})||!owns())return;
        // The host accepted a strictly shrinking step. Wait for that newly painted editor, never repeat an old snapshot.
        for(let redraw=0;redraw<20&&owns();redraw++){
          await screen.readAgain?.();
          if(!owns())return;
          if(emptyAgentPromptSeen(screen,'Claude Code')){
            setRecovered(true);setReceipt(undefined);setMirrorBlocked(false);setClaudeDiscardFailed(false);return;
          }
          seen=claudeDiscardSeen(screen);
          if(seen&&JSON.stringify(seen)!==JSON.stringify(before))break;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        if(!seen||!claudeDiscardProgress(before,seen))return;
      }
    } catch { /* Stop after any uncertainty; no retry and no Send. */ }
    finally {discardFlight.current=false;setDiscarding(false);if(recoveryContext.current===confirmation.target&& !emptyAgentPromptSeen(screen,'Claude Code'))setClaudeDiscardFailed(true);}
  }
  function endComposition() {
    return finishComposition(field.current,composing,draft,value=>{setCompositionActive(false);saveDraft(storedKey.current,{text:value});attach.compose.end(value);});
  }
  useEffect(()=>{
    const pending=submitAfterComposition.current;
    if(pending && (!shown || pending!==submissionTarget || !access.current())){submitAfterComposition.current=undefined;return;}
    if(pending && !composing.current){submitAfterComposition.current=undefined;submit();}
  });
  function startReceipt(mirrored?:boolean,streamed?:boolean) {
    setReceipt({text,phase:'pending',at:Date.now(),before:streamed?0:promptsLike(prompts,text),beforeQueued:streamed?0:promptsLike(queuedPrompts,text),mirrored,streamed,revision:revision.current});
  }
  // Where the host cannot submit a mirrored draft in place, Send empties the box of it first and then sends it as an unmirrored one.
  async function takeBack(writer:NonNullable<typeof boxWriter>,source:ScreenSource,held:string) {
    const pending={target:submissionTarget,revision:revision.current};
    setTakingBack(true);setMirrorBlocked(false);
    let emptied=false;
    try {
      await source.readAgain?.();
      emptied=await takeBackMirror(key,{writer,draft:held,agent:agentNames[agent],read:()=>readScreenBox(source,agentNames[agent]).box});
    } catch { /* unverified: keep the draft */ }
    if(emptied)submitAfterTakeBack.current=pending;else if(revision.current===pending.revision)setMirrorBlocked(true);
    setTakingBack(false);
  }
  useEffect(()=>{
    const pending=submitAfterTakeBack.current;
    if(!pending||takingBack||control?.busy)return;
    submitAfterTakeBack.current=undefined;
    if(shown&&pending.target===submissionTarget&&pending.revision===revision.current&&access.current())submit(true);
  });
  function submit(takenBack?:boolean) {
    const unresolved=readDraft(stored)?.streamReceipt;if(unresolved){setSavedStream({key:stored,receipt:unresolved});return;}
    if(endComposition()){submitAfterComposition.current=submissionTarget;return;}
    if(sendable){
      const reading=screen && readScreenBox(screen,agentNames[agent]),box=reading?.box;
      // The screen may have moved to a sub-agent since the last render.
      if(reading?.subagent)return;
      const mirrored=!first&&(box?.kind==='text'||!!reading?.clipped||!recovered&&mirrorMayContainDraft(key)||agent==='claude'&&!!screen&&!reading?.collapsedPaste&&!!claudeDiscardSeen(screen));
      const seen=mirrored && screen && backend==='tmux' && agent==='claude' && text===draft
        ? claudeMirroredPromptSeen(screen,text) : undefined;
      const candidateEmpty=canStream&&promptDigests.latest&&screen&&emptyAgentPromptSeen(screen,agentNames[agent]);
      const streamed=!startup&&canStream&&(!!fresh||recovered||!validTerminalDraft(text,singleLimit)||agent==='claude'&&backend==='tmux'&&!!candidateEmpty&&(mirrored||retainedMirror));
      // Managed Claude must show its own positive empty-editor marker, not just a bare caret.
      const positiveClaude=backend!=='herdr'||agent!=='claude'||(!!candidateEmpty&&!!screen&&(!!readScreenBox(screen,'Claude Code').suggestion||!!candidateEmpty.at(-1)?.includes(' · ← for agents')));
      const emptySeen=streamed&&positiveClaude&&candidateEmpty;
      // A trailing space or new line is not on the screen, so the host cannot prove it in place: the box is emptied and the draft sent as typed.
      const inPlace=backend==='tmux'&&agent==='claude'&&text===text.trimEnd();
      // What the box must hold to be taken back: the draft the mirror wrote, or for a box it never writes, the text the composer took from it.
      const held=clearOnly?mirroredText(key):draft;
      if(!takenBack&&!inPlace&&!emptySeen&&boxWriter&&screen&&box?.kind==='text'&&held!==undefined&&boxShows(box.text,held)){void takeBack(boxWriter,screen,held);return;}
      if(streamed&&!emptySeen||!emptySeen&&(mirrored || retainedMirror) && !seen){setMirrorBlocked(true);return;}
      setMirrorBlocked(false);setStreamSaveFailed(false);streamDispatch.current=undefined;
      if(startupKey)setFirstAttempt(startupKey);
      startReceipt(!!seen,!!emptySeen);
      control!.send(emptySeen?{text,seen:emptySeen,stream:true}:seen?{text,seen}:undefined);return;
    }
  }
  // Compare what reaches the host so an unchanged attachment token can retry without being replaced by its path. One explicit second try authorizes only the revision that failed.
  function retry() {
    if(first || !control || holdSend || heldStream || readDraft(stored)?.streamReceipt || !canRetryCurrentDraft() || ((receipt?.mirrored||receipt?.streamed)&&receipt.phase==='unknown') || !validTerminalDraft(text,bytes))return;
    if(receipt && text!==receipt.text){edit(receipt.text);return;}
    if(canStream&&!validTerminalDraft(text,singleLimit)||retainedMirror || mirrorMayContainDraft(key) || (editor=>editor?.box.kind==='text'||!!editor?.clipped)(screen&&readScreenBox(screen,agentNames[agent]))){
      if(control.ready)submit();else control.rebind?.();
      return;
    }
    startReceipt();
    control.retry();
  }
  const notice=!!problem && !heldStream && dismissed!==problem;
  // Rebinding is a read-only recovery. Do not mirror the retained draft into the freshly bound pane.
  const reconnect=control?.rebind?()=>{setReconnectDraft({key,draft});control.rebind!();}:undefined;
  const receiptAction=reconnectEditedDraft?reconnect:control && canRetryCurrentDraft()?retry:undefined;
  const coarse=()=>!!window.matchMedia?.('(pointer: coarse)').matches;
  // Preserve the draft even when the current transport has no verified write path.
  // A history conversation has no live composer.
  if(!labels && !stage && !heldStream)return null;
  const dropping=(event:DragEvent)=>event.dataTransfer.types.includes('Files');
  return <section ref={box} className="agent-composer" hidden={!shown || covered || docked || undefined} data-expanded={editor.expanded || undefined} role={editor.expanded?'dialog':undefined} aria-modal={editor.expanded || undefined} onKeyDown={editor.onKeyDown} data-attachment-open={attachmentOptions || terminalOpen || undefined} data-busy={control?.busy || undefined} data-ready={ready || undefined} aria-label={t('agentComposerTitle')}
    onDragOver={event=>{if(dropping(event))event.preventDefault();}} onDrop={event=>{if(!dropping(event))return;event.preventDefault();void attach.upload([...event.dataTransfer.files]);}}>
    {access.current() && ['file','photo'].map(kind=><input key={kind} ref={kind==='file'?fileInput:photoInput} className="agent-composer-file" type="file" tabIndex={-1} aria-label={t(kind==='file'?'attachmentChooseLabel':'attachmentPhotoLabel')} {...(kind==='file'?{multiple:true}:{accept:'image/*',capture:'environment'})} disabled={attach.busy || clipboardBusy}
      onChange={event=>{const files=[...event.target.files ?? []];event.target.value='';if(files.length)void attach.upload(files);}}/>)}
    {attachmentOpen && access.current() && <AgentComposerAttachMenu anchor={clipButton} label={t('chatAddAttachment')} onClose={closeMenu}>
      <AgentMenuItem icon={FilePlus2} role="menuitem" disabled={attach.busy || clipboardBusy} onClick={()=>{closeMenu(true);fileInput.current?.click();}}>{t('attachmentChoose')}</AgentMenuItem>
      <AgentMenuItem icon={Camera} role="menuitem" disabled={attach.busy || clipboardBusy} onClick={()=>{closeMenu(true);photoInput.current?.click();}}>{t('attachmentPhoto')}</AgentMenuItem>
      <AgentMenuItem icon={ClipboardPaste} role="menuitem" disabled={attach.busy || clipboardBusy || clipboardPlatform.phase==='loading'} onClick={()=>{
        if(clipboardPlatform.phase!=='ready'){void clipboardPlatform.retry();return;}
        if(clipboardRead.current)return;
        closeMenu(true);
        const read=new AbortController();clipboardRead.current=read;setClipboardBusy(true);setClipboardError('');
        void readClipboardImage(read.signal).then(file=>{if(!read.signal.aborted)return attach.upload([file]);return false;}).catch(error=>{if(!read.signal.aborted)setClipboardError(captureUiError(error));}).finally(()=>{if(clipboardRead.current===read){clipboardRead.current=null;setClipboardBusy(false);}});
      }}>{t(clipboardPlatform.phase==='ready'?'attachmentPaste':clipboardPlatform.phase==='loading'?'clipboardChecking':'clipboardRetry')}</AgentMenuItem>
      <AgentMenuItem icon={SlidersHorizontal} role="menuitem" onClick={()=>{setAttachmentOpen(false);setAttachmentOptions(true);}}>{t('attachmentOptions')}</AgentMenuItem>
    </AgentComposerAttachMenu>}
    {attachmentOptions && access.current() && <div className="agent-composer-attach" role="group" aria-label={t('attachmentOptions')}>
      <AttachmentPanel key={sessionId} sessionId={sessionId} onAttach={(path,uploaded)=>{
        if(!access.current() || current.current!==key || composing.current)return;
        attach.add({path,...uploaded});setAttachmentOptions(false);field.current?.focus({preventScroll:true});
      }} onStagePrompt={prompt=>{
        if(!access.current() || current.current!==key || composing.current)return;
        setAttachmentOptions(false);insert((draft?'\n':'')+prompt,draft.length);
      }}/>
    </div>}
    {shown && terminalOpen && quickTerminal && quickScope && access.current() && <AgentComposerTerminal key={quickScope} sessionId={sessionId} invoke={invoke} access={access} cwd={cwd} target={quickTerminal}
      onStarted={launch=>{setStarted({scope:quickScope,access,launch});setTerminalOpen(false);}} onClose={()=>{setTerminalOpen(false);terminalButton.current?.focus({preventScroll:true});}}/>}
    {popup && <AgentComposerPalette id={paletteId} className={historyOpen?'agent-composer-history':undefined} label={popup.label} items={popup.items} active={Math.min(slashIndex,popup.items.length-1)} onPick={popup.pick} onHover={setSlashIndex}/>}
    {mode && <span className="agent-composer-mode" data-mode={mode}>{t(mode==='bash'?'agentModeBash':'agentModeMemory')}</span>}
    {attach.list.length>0 && <AgentComposerChips attachments={attach.list} onRemove={attach.remove}/>}
    {ready && !typed && !attachmentOptions && !terminalOpen && <AgentComposerInsert commands={!draft && !historyOpen} files={!!cwd && !mention && !historyOpen} history={history.length ? chips : undefined}
      onCommand={()=>insert('/',0)} onFile={()=>insert(draft.slice(0,caret).match(/(^|\s)$/)?'@':' @',caret)}/>}
    {suggestion && <AgentComposerSuggestion text={suggestion} onUse={useSuggestion}/>}
    <form className="agent-composer-row" aria-label={t('chatDraft')} onSubmit={event=>{event.preventDefault();submit();}}>
      <div className="agent-composer-field">
      <textarea ref={field} rows={1} onBlur={()=>setHistoryOpen(false)} value={draft} aria-label={t('chatDraftLabel')} placeholder={suggestion??t('agentComposerLabel')} data-suggestion={suggestion?'':undefined}
        onChange={event=>{
          setCaret(event.target.selectionStart);attach.change(event.target.value,composing.current);
          // A paste can exceed the synchronous recovery journal; start its durable write before navigation.
          if(!composing.current&&(event.nativeEvent as InputEvent).inputType==='insertFromPaste')void flushDrafts();
        }}
        onSelect={event=>{if(!composing.current)attach.snap(event.currentTarget);setCaret(event.currentTarget.selectionStart);}}
        onCompositionStart={()=>{composing.current=true;setCompositionActive(true);attach.compose.begin();}} onCompositionEnd={event=>{composing.current=false;setCompositionActive(false);saveDraft(storedKey.current,{text:event.currentTarget.value});attach.compose.end(event.currentTarget.value);}}
        onPaste={event=>{const files=[...event.clipboardData?.files ?? []];if(files.length){event.preventDefault();void attach.upload(files);}}}
        // Enter sends with a hardware keyboard; a touch keyboard keeps Enter as a new line and sends with the button.
        aria-controls={popup?paletteId:undefined} aria-activedescendant={popup?`${paletteId}-${Math.min(slashIndex,popup.items.length-1)}`:undefined}
        onKeyDown={event=>{
          if(event.nativeEvent.isComposing || composing.current)return;
          if(popup){
            const active=Math.min(slashIndex,popup.items.length-1);
            if(event.key==='ArrowDown' || event.key==='ArrowUp'){event.preventDefault();setSlashIndex((active+(event.key==='ArrowDown'?1:popup.items.length-1))%popup.items.length);return;}
            if(event.key==='Tab' || (event.key==='Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey)){event.preventDefault();popup.pick(active);return;}
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setSlashClosed(true);setHistoryOpen(false);return;}
          }
          // Tab and Right Arrow take the suggestion into the field, as in the agent's own box; the Enter that sends it is the next key.
          if(suggestion && (event.key==='Tab' || event.key==='ArrowRight') && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey){event.preventDefault();useSuggestion();return;}
          if((event.key==='ArrowUp' || event.key==='ArrowDown') && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey){
            const next=recall(history,walk.current,draft,event.key==='ArrowUp'?'up':'down');
            if(next){event.preventDefault();walk.current=next;edit(next.text,false);}
            return;
          }
          if(event.key==='Enter' && !event.shiftKey && (event.metaKey || event.ctrlKey || !coarse())){event.preventDefault();submit();}
        }}/>
      <button ref={clipButton} type="button" className="icon-button agent-composer-clip" disabled={!access.current()} aria-haspopup="menu" aria-expanded={attachmentOpen || attachmentOptions} aria-label={t(attachmentOptions?'chatCloseAttachment':'chatAddAttachment')} title={t(attachmentOptions?'chatCloseAttachment':'chatAddAttachment')} onClick={()=>{if(attachmentOptions)setAttachmentOptions(false);else setAttachmentOpen(open=>!open);setTerminalOpen(false);}}><Paperclip size={18} aria-hidden="true"/></button>
      {quickTerminal && <button ref={terminalButton} type="button" className="icon-button" disabled={!access.current()} aria-expanded={terminalOpen} aria-label={t(terminalOpen?'agentTerminalClose':'agentTerminalOpen')} title={t(terminalOpen?'agentTerminalClose':'agentTerminalOpen')} onClick={()=>{setTerminalOpen(open=>!open);setStarted(undefined);setAttachmentOpen(false);setAttachmentOptions(false);}}><Terminal size={18} aria-hidden="true"/></button>}
      {modeSwitch.button}
      <button type="button" className="icon-button agent-composer-expand" aria-expanded={editor.expanded} aria-label={t(editor.expanded?'agentComposerCollapse':'agentComposerExpand')} title={t(editor.expanded?'agentComposerCollapse':'agentComposerExpand')} onClick={editor.expanded?editor.collapse:editor.expand}>{editor.expanded?<Minimize2 size={18} aria-hidden="true"/>:<Maximize2 size={18} aria-hidden="true"/>}</button>
      {showStop && <button ref={stopRef} type="button" className="icon-button agent-composer-stop" data-armed={stopArmed || undefined}
        disabled={control!.busy || !access.current()} aria-disabled={!running || undefined} tabIndex={running ? undefined : -1}
        aria-label={t(stopArmed?'agentComposerStopConfirm':'chatTerminalStop')} title={t(stopArmed?'agentComposerStopConfirm':'chatTerminalStop')}
        onClick={()=>{
          if(!running)return;
          endComposition();
          if(stopArmed){setStopArmed(false);control!.stop();}else setStopArmed(true);
        }}><Square size={16} aria-hidden="true"/></button>}
      </div>
      {(automatic || stage) && <button type="submit" className="primary-button agent-composer-send" disabled={!sendable || !access.current()} aria-label={t('agentComposerSend')} title={t('agentComposerSend')}>{control?.busy ? <LoaderCircle size={18} aria-hidden="true"/> : <SendHorizontal size={18} aria-hidden="true"/>}</button>}
    </form>
    {/* Kept while the view is hidden, so a send still on its way cannot be started twice. */}
    {!rechecking && access.current() && proof?.kind==='pty' && labels?.backend==='pty' && <PtyTerminalInput key={proofKey} sessionId={sessionId} agent={proof.agent} access={access} invoke={invoke}
      draft={text} draftRevision={revision.current} composing={composing} endComposition={endComposition} onControl={setControl}
      onSent={(text,sentRevision)=>{
        rememberPrompt(key,text);setReceipt(previous=>previous && previous.text===text?{...previous,phase:'accepted',at:Date.now()}:previous);
        walk.current={index:null,text:''};if(revision.current===sentRevision)edit('');editor.dismiss();onSubmitted?.();
      }}
      onFailed={kind=>setReceipt(previous=>previous?{...previous,phase:kind}:previous)}/>}
    {live && labels && labels.backend!=='pty' && source && <ChatTerminalInput key={startup?'startup':fresh?'fresh':'conversation'} sessionId={sessionId} source={source} labels={labels} notes={false} long access={access} invoke={invoke} stock={stock} zellij={zellij}
      draft={text} draftRevision={revision.current} composing={composing} endComposition={endComposition} screen={screen}
      proves={proofCheck} onControl={proofCheck?setControl:undefined}
      onCommitStarted={beginCommit}
      onSent={(text,sentRevision,streamedDigest)=>{
        if(!streamedDigest)rememberPrompt(key,text);settleMirror(key,text);setReconnectDraft(undefined);walk.current={index:null,text:''};
        if(streamedDigest){
          const transfer=streamDispatch.current;
          const accepted=transfer?.key===stored?acknowledgeStreamReceipt(stored,transfer.id,streamedDigest):undefined;
          setSavedStream({key:stored,receipt:accepted});
          setReceipt(previous=>previous?.streamed?(accepted?{...previous,phase:'accepted',at:Date.now()}:undefined):previous);
        }else{
          setReceipt(previous=>previous && previous.text===text?{...previous,phase:'accepted',at:Date.now()}:previous);
          if(revision.current===sentRevision)edit('');editor.dismiss();
        }
        onSubmitted?.();
      }}
      onFailed={kind=>{
        const transfer=streamDispatch.current;
        if(kind==='refused'&&transfer?.key===stored&&finishStreamReceipt(stored,transfer.id)!==undefined)setSavedStream({key:stored});
        setReceipt(previous=>previous?{...previous,phase:kind}:previous);
      }}/>}
    {!docked && currentLaunch && quickTerminal && (()=>{
      const kind=quickTerminal.multiplexer.kind;
      const selectable=kind!=='tmux' && <QuickTerminalStarted key={quickScope} sessionId={sessionId} invoke={invoke} target={quickTerminal} started={currentLaunch} onOpenTerminal={onOpenTerminal}/>;
      // Herdr keeps Show terminal as its status line above the output of the launched pane.
      return kind==='tmux'||kind==='herdr'
        ? <QuickTerminalOutput key={currentLaunch.outputReceipt} sessionId={sessionId} invoke={invoke} access={access} started={currentLaunch}>{selectable}</QuickTerminalOutput>
        : selectable;
    })()}
    {picker && backend!=='rmux' && <p className="agent-composer-note">{t('agentComposerPickerNote',{command:`/${picker.name}`})}</p>}
    {agent==='opencode' && draft.trim()==='/undo' && <p className="agent-composer-note">{t('agentComposerUndoFilesNote')}</p>}
    {notice && <AgentComposerNotice problem={problem} busy={!!control?.busy} onRetry={!first&&canRetryCurrentDraft()?retry:undefined} onReconnect={reconnect} reconnectOnly={reconnectEditedDraft}
      onDismiss={()=>setDismissed(problem)}/>}
    {heldStream && <p role="status" className="agent-composer-note">{runtimeLimit!==undefined?t('agentRuntimePromptLimit',{limit:formatNumber(runtimeLimit)}):t(committingStream?'agentReceiptSending':stream?.phase==='accepted'?'agentStreamReceiptAwaited':'agentStreamReceiptUnknown')}</p>}
    {(canDiscard || canDiscardClaude) && !discardConfirmation && !claudeConfirmation && <button type="button" className="subtle-button" onClick={canDiscard?armDiscard:armClaudeDiscard}>{t('agentDiscardCurrentInput')}</button>}
    {(stream?.phase==='accepted' && discardConfirmation?.id===stream.id || claudeConfirmation) && <div role="group" aria-label={t('agentDiscardCurrentInput')} className="agent-composer-note">
      <p>{discardConfirmation?t('agentDiscardCurrentInputWarning',{provided:formatNumber(discardConfirmation.input.provided)}):t('agentDiscardClaudeInputWarning')}</p>
      <button type="button" disabled={discardConfirmation?!canDiscard:!canDiscardClaude} onClick={()=>void (discardConfirmation?confirmDiscard():confirmClaudeDiscard())}>{t('agentDiscardCurrentInputConfirm')}</button>
      <button type="button" onClick={()=>{setDiscardConfirmation(undefined);setClaudeConfirmation(undefined);}}>{t('agentDiscardCurrentInputCancel')}</button>
    </div>}
    {(stream?.phase==='accepted' && discardAttempt===stream.id || claudeDiscardFailed) && <p role="status" className="agent-composer-note">{t('agentDiscardCurrentInputUnverified')}</p>}
    {discarding && <p role="status" className="agent-composer-note">{t('agentDiscardClaudeInputWorking')}</p>}
    {heldStream && control?.failed && reconnect && <button type="button" className="subtle-button" disabled={control.busy} onClick={reconnect}>{t('agentStreamReceiptReconnect')}</button>}
    {streamSaveFailed && <p role="status" className="agent-composer-note">{t('agentStreamReceiptStorageFailed')}</p>}
    {streamless && <p role="status" className="agent-composer-note">{t('agentFreshStreamUnsupported')}</p>}
    {!heldStream && state && state!=='sent' && !(notice && (state==='notSent' || state==='uncertain')) && <p role="status" className="agent-composer-receipt" data-state={state}>{t(({sending:'agentReceiptSending',submitted:'agentReceiptSubmitted',queued:'agentReceiptQueued',unconfirmed:'agentReceiptUnconfirmed',notSent:'agentReceiptNotSent',uncertain:'agentReceiptUncertain'} as const)[state])}
      {!first && canRetry(state) && receiptAction && <> <button type="button" className="subtle-button" disabled={control?.busy} onClick={receiptAction}>{t(reconnectEditedDraft?'agentReceiptInputReconnect':'agentReceiptRetry')}</button></>}</p>}
    {control?.cancelStream && <button type="button" className="subtle-button" onClick={control.cancelStream}>{t('agentPromptCancelStream')}</button>}
    {modeSwitch.note}
    {attach.cancelled && <p role="status" className="agent-composer-note">{t('uploadCancelledWarning')}</p>}
    {attach.busy && <p role="status" className="agent-composer-note">{t('attachmentUploading')} <button type="button" onClick={attach.cancel}>{t('attachmentCancel')}</button></p>}
    {clipboardError && <p role="alert" className="agent-composer-note">{uiErrorText(clipboardError)}</p>}
    {attach.error && <p role="alert" className="agent-composer-note">{uiErrorText(attach.error)}</p>}
    {mirrorBlocked && <p role="status" className="agent-composer-note">{t('agentMirrorSubmitUnverified')}</p>}
    {boxSays.subagent && <p role="status" className="agent-composer-note">{t('agentComposerSubagentShown')}</p>}
    {holdSend && !boxSays.subagent && ready && !questionPending && <p role="status" className="agent-composer-note">{t('agentComposerAnswerFirst')}</p>}
    <AgentHeldDraft key={stored} to={draftKey(hostId,conversation.agent,name)} shown={stored} busy={moving||takingBack||discarding||compositionActive||attach.busy||!!control?.busy}/>
    {storageFailed && <p role="status" className="agent-composer-note">{t('agentDraftStorageFailed')}</p>}
    {draftProblem && <p role="status" className="agent-composer-note">{draftProblem}</p>}
    {!labels && stage && !heldStream && <p className="agent-composer-note">{t('agentViewStageOnly')}</p>}
  </section>;
}
