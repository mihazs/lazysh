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
import {clearDraft,draftKey,flushDrafts,hydrateDrafts,readDraft,saveDraft,useDraftHydration,useDraftStorageFailure} from './agentDrafts';
import {uiErrorText} from './i18n/localError';
import ChatTerminalInput,{draftLimit,validTerminalDraft,validTerminalSource,type StockTarget,type TerminalControl,type TerminalDestination,type TerminalInputLabels,type TerminalProblem,type TerminalSource,type ZellijTarget} from './ChatTerminalInput';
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
import {useNow} from './relativeTime';
import {agentNames} from './agentImagePreferences';
import {mirrorMayContainDraft,settleMirror,useInputMirror} from './useInputMirror';
import {claudeMirroredPromptSeen,readScreenBox} from './agentInputLift';
import {useComposerExpand} from './useComposerExpand';
import {stopWanted,useStopVisible} from './useStopVisible';
import {usePromptSuggestion} from './usePromptSuggestion';
import AgentComposerSuggestion from './AgentComposerSuggestion';
import type {ScreenSource} from './AgentPickerDock';
import './AgentComposer.css';

/** Evidence, already held by the view, of the terminal pane the followed conversation runs in. */
export type ComposerProof={kind:'tmux'|'rmux';paneId:string}|{kind:'herdr';pane:string;terminal:string}|{kind:'zellij';session:string;pane:number};
/** Legacy staging targets the separately bounded terminal draft, not this composer. */
const LIMIT=65536;
/** The height of the field, in px, past which the draft is more than one line. */
const TALL=56;
// A Zellij pane is named by the report itself: there is no destination of the terminal to compare it with.
const proves=(proof:ComposerProof)=>(destination:TerminalDestination)=>proof.kind==='zellij' ? true : 'paneId' in proof
  ? 'paneId' in destination && destination.paneId===proof.paneId
  : 'pane' in destination && destination.pane===proof.pane && destination.terminal===proof.terminal;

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

function ReadyAgentComposer({sessionId,hostId,conversation,access,invoke,shown,labels,proof,stage,rechecking=false,prompts=[],queuedPrompts=[],onSubmitted,holdSend:dialogReported=false,running=false,cwd,roster,onOpenTerminal,quickTerminal,screen}:{
  sessionId:string;
  /** The saved host, so an unsent draft is the same one after a reload or a new connection. */
  hostId:string;conversation:BoundConversation;access:AccessLease;invoke:ReturnType<typeof bindProtectedInvoke>;shown:boolean;
  labels?:TerminalInputLabels;proof?:ComposerProof;stage:boolean;
  /** Preserve the editor while the Agent view rechecks a previously bound conversation. */
  rechecking?:boolean;
  /** What the conversation already holds as the person's prompts, so a receipt settles from the transcript. */
  prompts?:readonly string[];
  queuedPrompts?:readonly string[];
  onSubmitted?:()=>void;
  /** The agent has a dialog open (an approval, a question, a plan or a menu): Enter would answer it, so nothing is typed into it. */
  holdSend?:boolean;
  /** The agent is running a turn that Escape can interrupt (not idle, waiting, blocked, or only holding background work). Stop shows only then. */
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
  const key=JSON.stringify([sessionId,conversation.agent,conversation.report?.sessionId??conversation.path]);
  // The stored draft is named without the live session, so it survives a reload and a reconnect.
  const stored=draftKey(hostId,conversation.agent,conversation.report?.sessionId??conversation.path);
  const [draft,setDraft]=useState(()=>readDraft(stored)?.text??'');
  const storageFailed=useDraftStorageFailure();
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
  useEffect(()=>{publishComposerControl(sessionId,control);return()=>publishComposerControl(sessionId,undefined);},[sessionId,control]);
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
  const [receipt,setReceipt]=useState<{text:string;phase:SendPhase;at:number;before:number;beforeQueued:number;mirrored?:boolean;revision:number}>();
  const [stopArmed,setStopArmed]=useState(false);
  // A recalled prompt is shown, not kept: the stored draft stays until the person edits.
  const edit=useCallback((next:string,keep=true)=>{
    revision.current++;setDraft(next);setMirrorBlocked(false);setSlashClosed(false);setHistoryOpen(false);setSlashIndex(0);
    if(!next)clearDraft(storedKey.current);else if(keep && !composing.current)saveDraft(storedKey.current,{text:next});
  },[]);
  useEffect(()=>{
    if(!stopArmed)return;
    const timer=setTimeout(()=>setStopArmed(false),4000);
    return ()=>clearTimeout(timer);
  },[stopArmed]);
  useEffect(()=>{
    current.current=key;storedKey.current=stored;revision.current++;composing.current=false;
    setCompositionActive(false);setMirrorBlocked(false);setAttachmentOpen(false);setAttachmentOptions(false);setDraft(readDraft(stored)?.text??'');setReceipt(undefined);setStopArmed(false);setHistoryOpen(false);walk.current={index:null,text:''};
  },[key]);
  const attach=useAgentAttachments({key,stored,sessionId,draft,caret,composing,edit,place:position=>{wantCaret.current=position;}});
  // What the agent receives: every token already replaced by the path of its uploaded file.
  const text=attach.expanded;
  const source=useMemo<TerminalSource|undefined>(()=>{
    const value={agent:conversation.agent,path:conversation.path,view:'conversation' as const,inlineImages:false,...(conversation.transcriptSessionId?{transcriptSessionId:conversation.transcriptSessionId}:{})};
    return validTerminalSource(value)?Object.freeze(value):undefined;
  },[conversation.agent,conversation.path,conversation.transcriptSessionId]);
  // The Herdr and Zellij commands know Claude Code and Codex only; any other agent never reaches them.
  const guarded=conversation.agent==='claude'||conversation.agent==='codex' ? conversation.agent : undefined;
  const automatic=!!proof && !!labels && proof.kind===labels.backend;
  const proofKey=JSON.stringify(proof);
  const proofCheck=useMemo(()=>automatic?proves(proof!):undefined,[automatic,proofKey]);
  // A host without the guard takes input through Herdr's own commands, addressed to the pane Herdr links to this conversation.
  const stock=useMemo<StockTarget|undefined>(()=>{
    const host=conversation.herdr;
    return proof?.kind==='herdr' && host && host.paneId===proof.pane && host.terminalId===proof.terminal && guarded
      ? Object.freeze({herdrSession:host.herdrSession,pane:host.paneId,terminal:host.terminalId,agent:guarded,agentSessionId:conversation.path}) : undefined;
  },[proofKey,conversation.herdr?.herdrSession,conversation.herdr?.paneId,conversation.herdr?.terminalId,guarded,conversation.path]);
  // A Zellij host takes input to the pane the agent's report names, and only while that pane still runs this agent.
  const zellij=useMemo<ZellijTarget|undefined>(()=>proof?.kind==='zellij' && guarded ? Object.freeze({zellijSession:proof.session,pane:proof.pane,agent:guarded}) : undefined,[proofKey,guarded]);
  // A dialog the report names, or one the screen shows, takes Enter and typed keys itself.
  const questionPending=useQuestionCard(sessionId);
  const dialogOpen=useDialogOpen(sessionId);
  const holdSend=rechecking || dialogOpen || dialogReported || questionPending;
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
  const boxWriter=useMemo(()=>answer && control?.ready && (guarded || backend==='tmux' && conversation.agent==='opencode') && (backend==='tmux' || (backend==='zellij' && zellij) || (backend==='herdr' && stock)) && text===draft && !queuedPrompts?.length && (!draft || validTerminalDraft(draft,draftLimit(backend,true)))
    ? {clear:(lines:number,end?:true)=>answer({kind:'clear_input',lines,...end&&{end}}),insert:(value:string)=>answer({kind:'insert',text:value})} : undefined,
    [answer,control?.ready,backend,zellij,stock,guarded,conversation.agent,text,draft,queuedPrompts?.length]);
  const retainedMirror=receipt?.mirrored && receipt.text===text && (receipt.phase==='refused'||receipt.phase==='unknown');
  const mirror=useInputMirror({screen,agent:agentNames[conversation.agent],active:shown,mirrorKey:key,draft,hold:holdSend || !!control?.busy || !!retainedMirror || receipt?.phase==='unknown' || (reconnectDraft?.key===key&&reconnectDraft.draft===draft),paused:compositionActive,writer:boxWriter,
    adopt:(text,at)=>{edit(text);wantCaret.current=text.length;mirroredCaret.current=at===undefined ? undefined : {text,at};}});
  // The agent's suggested next prompt, drawn faint in its empty input box: the field's placeholder while the draft is empty, never a draft itself.
  const suggested=usePromptSuggestion({screen,agent:agentNames[conversation.agent],active:shown,hold:holdSend || !!control?.busy});
  const suggestion=draft?undefined:suggested;
  const useSuggestion=()=>{if(!suggestion)return;edit(suggestion);wantCaret.current=suggestion.length;field.current?.focus({preventScroll:true});};
  const live=shown && !rechecking && !!labels && !!source && access.current();
  const ready=!!control?.ready;
  // tmux takes a long prompt as one bounded paste; a Herdr pane takes what `send` takes.
  const bytes=draftLimit(labels?.backend??'tmux',true);
  const uncertainDraft=receipt?.phase==='unknown'&&receipt.text===text;
  const problem=control?.problem;
  const blocked=problem?.key==='chatHerdrBlocked';
  const retryDraftChanged=()=>!!receipt && (receipt.revision!==revision.current || receipt.text!==text);
  const canRetryCurrentDraft=()=>!blocked && !uncertainDraft && !retryDraftChanged();
  const reconnectEditedDraft=receipt?.phase==='refused' && retryDraftChanged() && !ready;
  const sendable=ready && !holdSend && !uncertainDraft && mirror?.note!=='syncing' && !blocked && validTerminalDraft(text,bytes) && !control!.busy && !attach.busy && !clipboardBusy;
  const draftProblem=ready && !!text && !validTerminalDraft(text,bytes)
    ? validTerminalDraft(text,Infinity)?t('agentComposerTooLong',{limit:formatNumber(bytes)}):t('agentComposerInvalidDraft') : undefined;
  const agent=conversation.agent;
  // Escape is not known to interrupt Grok Build, so the view offers it no key beyond the guarded send.
  const stoppable=ready && backend!=='rmux' && agent!=='grok-acp';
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
  const modeSwitch=useModeSwitch(control,labels?.backend==='tmux' && agent==='claude',key);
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
  const pick=(command:SlashCommand)=>{edit(slashText(command));field.current?.focus({preventScroll:true});};
  const now=useNow(1000,receipt?.phase==='accepted');
  const state=receipt && receiptState({phase:receipt.phase,text:receipt.text,before:receipt.before,beforeQueued:receipt.beforeQueued,prompts,queued:queuedPrompts,elapsedMs:now-receipt.at});
  // A touch keyboard can keep the last word as an open composition that neither Send nor a compositionend ends: leaving the
  // field ends it, as a tap elsewhere does (#1840). Send then waits for the render that holds the committed draft.
  const submitAfterComposition=useRef<string|undefined>(undefined);
  const submissionTarget=JSON.stringify([key,proofKey,stock,zellij,source,labels?.backend]);
  function endComposition() {
    return finishComposition(field.current,composing,draft,value=>{setCompositionActive(false);saveDraft(storedKey.current,{text:value});attach.compose.end(value);});
  }
  useEffect(()=>{
    const pending=submitAfterComposition.current;
    if(pending && (!shown || pending!==submissionTarget || !access.current())){submitAfterComposition.current=undefined;return;}
    if(pending && !composing.current){submitAfterComposition.current=undefined;submit();}
  });
  function startReceipt(mirrored?:boolean) {
    setReceipt({text,phase:'pending',at:Date.now(),before:promptsLike(prompts,text),beforeQueued:promptsLike(queuedPrompts,text),mirrored,revision:revision.current});
  }
  function submit() {
    if(endComposition()){submitAfterComposition.current=submissionTarget;return;}
    if(sendable){
      const box=screen && readScreenBox(screen,agentNames[agent]).box;
      const mirrored=box?.kind==='text'||mirrorMayContainDraft(key);
      const seen=mirrored && screen && backend==='tmux' && agent==='claude' && text===draft
        ? claudeMirroredPromptSeen(screen,text) : undefined;
      if((mirrored || retainedMirror) && !seen){setMirrorBlocked(true);return;}
      setMirrorBlocked(false);
      startReceipt(!!seen);
      control!.send(seen?{text,seen}:undefined);return;
    }
  }
  // Compare what reaches the host so an unchanged attachment token can retry without being replaced by its path. One explicit second try authorizes only the revision that failed.
  function retry() {
    if(!control || holdSend || !canRetryCurrentDraft() || !validTerminalDraft(text,bytes))return;
    if(receipt && text!==receipt.text){edit(receipt.text);return;}
    if(retainedMirror || mirrorMayContainDraft(key) || (screen && readScreenBox(screen,agentNames[agent]).box.kind==='text')){
      if(control.ready)submit();else control.rebind?.();
      return;
    }
    startReceipt();
    control.retry();
  }
  const notice=!!problem && dismissed!==problem;
  // Rebinding is a read-only recovery. Do not mirror the retained draft into the freshly bound pane.
  const reconnect=control?.rebind?()=>{setReconnectDraft({key,draft});control.rebind!();}:undefined;
  const receiptAction=reconnectEditedDraft?reconnect:control && canRetryCurrentDraft()?retry:undefined;
  const coarse=()=>!!window.matchMedia?.('(pointer: coarse)').matches;
  // Preserve the draft even when the current transport has no verified write path.
  // A history conversation has no live composer.
  if(!labels && !stage)return null;
  const dropping=(event:DragEvent)=>event.dataTransfer.types.includes('Files');
  return <section ref={box} className="agent-composer" hidden={!shown || docked || undefined} data-expanded={editor.expanded || undefined} role={editor.expanded?'dialog':undefined} aria-modal={editor.expanded || undefined} onKeyDown={editor.onKeyDown} data-attachment-open={attachmentOptions || terminalOpen || undefined} data-busy={control?.busy || undefined} data-ready={ready || undefined} aria-label={t('agentComposerTitle')}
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
          // A paste can exceed Web Storage, so start its durable write before a reload.
          if(!composing.current && (event.nativeEvent as InputEvent).inputType==='insertFromPaste')flushDrafts();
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
    {live && labels && source && <ChatTerminalInput sessionId={sessionId} source={source} labels={labels} notes={false} long access={access} invoke={invoke} stock={stock} zellij={zellij}
      draft={text} draftRevision={revision.current} composing={composing} endComposition={endComposition} screen={screen}
      proves={proofCheck} onControl={proofCheck?setControl:undefined}
      onSent={(text,sentRevision)=>{
        rememberPrompt(key,text);settleMirror(key,text);setReconnectDraft(undefined);walk.current={index:null,text:''};
        setReceipt(previous=>previous && previous.text===text?{...previous,phase:'accepted',at:Date.now()}:previous);
        if(revision.current===sentRevision)edit('');
        editor.dismiss();
        onSubmitted?.();
      }}
      onFailed={kind=>setReceipt(previous=>previous?{...previous,phase:kind}:previous)}/>}
    {!docked && currentLaunch && quickTerminal && (quickTerminal.multiplexer.kind==='tmux'
      ? <QuickTerminalOutput key={currentLaunch.outputReceipt} sessionId={sessionId} invoke={invoke} access={access} started={currentLaunch}/>
      : <QuickTerminalStarted key={quickScope} sessionId={sessionId} invoke={invoke} target={quickTerminal} started={currentLaunch} onOpenTerminal={onOpenTerminal}/>)}
    {picker && backend!=='rmux' && <p className="agent-composer-note">{t('agentComposerPickerNote',{command:`/${picker.name}`})}</p>}
    {notice && <AgentComposerNotice problem={problem} busy={!!control?.busy} onRetry={canRetryCurrentDraft()?retry:undefined} onReconnect={reconnect} reconnectOnly={reconnectEditedDraft}
      onDismiss={()=>setDismissed(problem)}/>}
    {state && state!=='sent' && !(notice && (state==='notSent' || state==='uncertain')) && <p role="status" className="agent-composer-receipt" data-state={state}>{t(({sending:'agentReceiptSending',submitted:'agentReceiptSubmitted',queued:'agentReceiptQueued',unconfirmed:'agentReceiptUnconfirmed',notSent:'agentReceiptNotSent',uncertain:'agentReceiptUncertain'} as const)[state])}
      {canRetry(state) && receiptAction && <> <button type="button" className="subtle-button" disabled={control?.busy} onClick={receiptAction}>{t(reconnectEditedDraft?'agentReceiptInputReconnect':'agentReceiptRetry')}</button></>}</p>}
    {modeSwitch.note}
    {attach.cancelled && <p role="status" className="agent-composer-note">{t('uploadCancelledWarning')}</p>}
    {attach.busy && <p role="status" className="agent-composer-note">{t('attachmentUploading')} <button type="button" onClick={attach.cancel}>{t('attachmentCancel')}</button></p>}
    {clipboardError && <p role="alert" className="agent-composer-note">{uiErrorText(clipboardError)}</p>}
    {attach.error && <p role="alert" className="agent-composer-note">{uiErrorText(attach.error)}</p>}
    {mirror && <p role="status" className="agent-composer-note">{t(({synced:'agentMirrorSynced',syncing:'agentMirrorSyncing',other:'agentMirrorSkipped',failed:'agentMirrorFailed',stuck:'agentMirrorStuck',unverified:'agentMirrorUnverified'} as const)[mirror.note])}
      {mirror.retry && <> <button type="button" className="subtle-button" onClick={mirror.retry}>{t('agentMirrorRetry')}</button></>}</p>}
    {mirrorBlocked && <p role="status" className="agent-composer-note">{t('agentMirrorSubmitUnverified')}</p>}
    {holdSend && ready && !questionPending && <p role="status" className="agent-composer-note">{t('agentComposerAnswerFirst')}</p>}
    {storageFailed && <p role="status" className="agent-composer-note">{t('agentDraftStorageFailed')}</p>}
    {draftProblem && <p role="status" className="agent-composer-note">{draftProblem}</p>}
    {!labels && stage && <p className="agent-composer-note">{t('agentViewStageOnly')}</p>}
  </section>;
}
