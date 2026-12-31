import {useCallback,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import type {RejectedCodexInput} from './agentInputLift';
import {useAccessSnapshot,type AccessLease,type bindProtectedInvoke} from './access';
import {isDatabaseAgent,transcriptAgents,type DatabaseAgentId,type TranscriptAgentId} from './transcriptSources';
import {promptChunks,recordedPrompt,tmuxStreamText} from './agentPromptChunks';
import {errorMessage} from './i18n/localError';
import {t,useUi,formatNumber} from './i18n/core';
import AgentComposerNotice from './AgentComposerNotice';
import type {ScreenSource} from './AgentPickerDock';
import {readScreenBox} from './agentInputLift';

export type TerminalSource=Readonly<{path:string;view:'records'|'conversation';inlineImages:boolean} & (
  {agent:Exclude<TranscriptAgentId,DatabaseAgentId>;transcriptSessionId?:never}
  | {agent:DatabaseAgentId;transcriptSessionId:string}
) | {agent:'claude'|'codex'|'kimi-code';path:'';view:'dialog';inlineImages:false;transcriptSessionId?:never}
  | {agent:'claude';path:string;view:'conversation';inlineImages:false;startup:true;transcriptSessionId?:never}
  /** A direct-exec pane whose agent has not reported: its own process id names the runtime, and only one staged first prompt is taken.
   * A managed Herdr runtime has no pane process id: the running guard's process proof names it. */
  | {agent:'claude'|'codex';path:'';view:'fresh';inlineImages:false;panePid?:number;transcriptSessionId?:never}>;
/** What the Agent view may send besides the composer's draft: an option digit of a dialog, its multi-select confirmation, a free-text answer, a move of a list dialog's highlight (with Enter to take the row) and Escape to leave it.
 * `clear_input` and `insert` are how the composer's text goes into the agent's own input box without Enter (tmux, Zellij, and Herdr with its pane target): Ctrl+U for each of `lines` lines (Ctrl+E first with `end`), and one bracketed paste.
 * A `pick` names the rows of the dialog it was read from (`seen`): the host reads the pane again right before the key and sends nothing unless the pane shows exactly that dialog, once.
 * A `rewind` is one recorded key of Codex's or Claude Code's rewind with the same rule; `agentRewind.ts` plans them. */
export type DialogAnswer=Readonly<{kind:'select';option:number;of:number}|{kind:'submit';of:number}|{kind:'send';text:string}|{kind:'type';text:string}|{kind:'type_secret';text:string;seen:readonly string[]}|/** One line, no Enter, into Claude Code's Settings search box, or `r` on its Stats tab (tmux). */{kind:'type_settings';text:string;seen:readonly string[]}|{kind:'cycle_mode'}|{kind:'copy_status';seen:readonly string[]}|{kind:'trust_hook';seen:readonly string[]}|{kind:'pick';rows:number;enter:boolean;/** Ticks the row it lands on (a check list) instead of Enter. */space?:boolean;/** The options sit side by side: the rows are moves of Left and Right. */across?:true;seen:readonly string[]}|{kind:'dismiss';seen:readonly string[]}|{kind:'open_async_question';seen:readonly string[]}|{kind:'navigate_async_question';next:boolean;seen:readonly string[]}|{kind:'skip_async_question';seen:readonly string[]}|{kind:'clear_async_question';seen:readonly string[]}|{kind:'edit_async_other';key:'end'|'clear'|'submit';seen:readonly string[]}|{kind:'type_async_question';text:string;seen:readonly string[]}|{kind:'pick_blocking_question';rows:number;enter:boolean;seen:readonly string[]}|{kind:'navigate_blocking_question';next:boolean;seen:readonly string[]}|{kind:'toggle_blocking_notes';seen:readonly string[]}|{kind:'type_blocking_notes';text:string;seen:readonly string[]}|{kind:'back';seen:readonly string[]}|{kind:'next';seen:readonly string[]}|{kind:'claude_rewind';key:'up'|'down'|'choose'|'dismiss'|'restore_conversation'|'restore_both'|'restore_code'|'cancel_restore'|'page_down'|'context'|'summarize';seen:readonly string[];/** `context` only: a summary's optional context, pasted without Enter. */text?:string}|{kind:'rewind';key:'open'|'back'|'confirm'|'cancel'|'claude_open'|'claude_back'|'kimi_open';seen:readonly string[];expected?:string}|{kind:'discard_claude_input_step';seen:readonly string[]}|{kind:'read_mirrored_prompt';seen:readonly string[]}|{kind:'discard_rejected_codex_input';seen:readonly string[];provided:number;x:number;y:number;width:number}|{kind:'request_stop'}|{kind:'clear_input';lines:number;end?:true;paste?:true}|{kind:'insert';text:string}>;
/** Where Shift+Tab landed, as the agent's status line showed it; `unconfirmed` when the screen was not recognised. */
export const permissionModes=['default','acceptEdits','plan','auto','bypassPermissions','unconfirmed'] as const;
export type PermissionMode=typeof permissionModes[number];
export type DialogAnswerer=(answer:DialogAnswer)=>Promise<boolean>;
export type AsyncOtherEditor=Readonly<{value:string;atEnd:boolean}>;
/** `herdrSession` names the attached Herdr server, so a stock host can offer a named pane of it (Chat only). */
export type TerminalInputLabels=Readonly<{backend:'tmux'|'rmux'|'herdr'|'zellij'|'pty';hostLabel:string;terminalLabel:string;herdrSession?:string}>;
type Destination=Readonly<{generation:string;sessionId:string;windowId:string;paneId:string}>;
/** `paneCommand`: the program the pane runs (a host that predates it sends none), which names an agent that has not reported yet. */
type Snapshot=Readonly<{kind:'destination';destination:Destination;sessionName:string;windowName:string;paneIndex:number;paneCommand?:string;/** The pane's own process while it is a direct exec of `claude` or `codex`: the identity of a fresh pane. */freshPid?:number}>;
export type HerdrDestination=Readonly<{workspace:string;tab:string;pane:string;terminal:string;runtimeGeneration:string;promptRuntime?:string;viewport:Readonly<{x:number;y:number;width:number;height:number}>}>;
type PromptFeatures=Readonly<{promptStream:boolean;discardRejectedCodex:boolean}>;
type Prepared=Readonly<{kind:'prepared';candidate:string;destination:HerdrDestination}>&Partial<PromptFeatures>;
type ManagedFeatures=Readonly<{pickSpace:boolean;asyncQuestions:boolean;advancedAsyncQuestions:boolean;blockingNotes?:boolean;blockingPages?:boolean;asyncOther?:boolean;freshCodexUpdateSkip?:boolean;freshTheme?:boolean;freshCodexSignin?:boolean;claudeSettingsTabs?:boolean;claudeRewind?:boolean}>&Partial<PromptFeatures>;
type Binding=Readonly<{receipt:string;destination?:Destination|HerdrDestination;nextOperation:number;managedFeatures?:ManagedFeatures;/** Managed Codex: the digest of this binding's one first-prompt commit; only an explicit discard of its rejected editor remains. */freshCommit?:string;/** Stock Herdr: nothing was prepared on the host, so there is no receipt to release. */stock?:true}>;
/** The agent a stock Herdr host is asked to type into; the host re-checks that the pane still shows this session. */
export type StockTarget=Readonly<{herdrSession:string;pane:string;terminal:string;agent:'claude'|'codex'|'gemini';agentSessionId:string}>;
/** The agent pane of a Zellij session: the host writes to this pane only while it still runs this agent. */
export type ZellijTarget=Readonly<{zellijSession:string;pane:number;agent:'claude'|'codex'|'gemini'}>;
type FailureKey='chatTerminalInvalidReply'|'chatTerminalInvalidDraft'|'agentNoticeClaudeCollapsedPaste'|'chatTerminalInvalid'|'chatTerminalStale'|'chatTerminalBusy'|'chatTerminalStreamUnavailable'|'chatTerminalOneLineOnly'|'chatTerminalContextUnavailable'|'chatTerminalFirstPromptSpent'|'chatHerdrUnavailable'|'chatHerdrUncertain'|'chatHerdrBlocked'|'chatHerdrRejected'|'chatHerdrOffline'|'chatHerdrPromptRefused'|'agentPtyNotForeground'|'agentPtyGone'|'agentPtyUnverified'|'agentNoticeStopRefused';
class InputFailure extends Error {constructor(readonly key:FailureKey,readonly raw?:string){super(key);}}
/** The host read the pane again before a `pick` and it no longer shows the dialog the pick was read from: nothing was written, and the binding stands. */
class ScreenChanged extends Error {}
type Problem={key:FailureKey;raw?:string}|{raw:string};
/** Failures that prove nothing was written; after any other failure of a send, delivery is unknown. */
const refusals:readonly FailureKey[]=['chatTerminalInvalid','chatTerminalStale','chatTerminalBusy','chatTerminalStreamUnavailable','chatTerminalOneLineOnly','chatTerminalContextUnavailable','chatTerminalFirstPromptSpent','chatHerdrBlocked','chatHerdrRejected','chatHerdrOffline','chatHerdrPromptRefused'];
/** The dialog answers a Herdr pane leaves to Herdr's own agent input (one typed line, the composer text going in and out of its box, a Codex rewind key): the guard writes the named dialog keys itself. */
const stockKinds:readonly string[]=['back','next','type','clear_input','insert','rewind'];
/** The keys of Codex's asynchronous question, the one dialog a bound Rmux display takes; the host checks the whole frame. */
const answersAsyncQuestion=(body:{kind:string;space?:boolean;across?:boolean;seen?:readonly string[]})=>['open_async_question','type_async_question','navigate_async_question','skip_async_question','clear_async_question','edit_async_other'].includes(body.kind)
  || body.kind==='pick' && !body.space && !body.across && body.seen?.[0]==='• Queued follow-up inputs';
const offline=['disconnected','timeout','ssh_error','ssh_host_tools_closed','ssh_open_busy','app_locked'];
const invalid=()=>new InputFailure('chatTerminalInvalidReply');
const wellFormed=(value:string)=>!/[\uD800-\uDFFF]/u.test(value);
const utf8=(value:string)=>new TextEncoder().encode(value).length;
export const uuid=(value:unknown):value is string=>typeof value==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const uint32=(value:unknown):value is number=>typeof value==='number' && Number.isInteger(value) && value>=0 && value<=0xffffffff;
export function record(value:unknown,keys:readonly string[]):Record<string,unknown> {
  if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==keys.length || keys.some(key=>!Object.hasOwn(value,key)))throw invalid();
  return value as Record<string,unknown>;
}
export function parseAsyncOtherEditor(value:unknown):AsyncOtherEditor|undefined {
  const reply=record(value,['kind','editor']);
  if(reply.kind!=='async_other')throw invalid();
  if(reply.editor===null)return undefined;
  const editor=record(reply.editor,['value','atEnd']);
  if(typeof editor.value!=='string'||editor.value==='Other (write an answer)'||(!editor.value&&editor.atEnd!==true)||editor.value.trim()!==editor.value||!wellFormed(editor.value)||/[\p{Cc}\u2028\u2029]/u.test(editor.value)||utf8(editor.value)>2000||typeof editor.atEnd!=='boolean')throw invalid();
  return {value:editor.value,atEnd:editor.atEnd};
}
function parseRejectedCodexEditor(value:unknown,provided:number):RejectedCodexInput|undefined {
  const reply=record(value,['kind','editor']);
  if(reply.kind!=='rejected_codex_observed')throw invalid();
  if(reply.editor===null)return;
  const row=record(reply.editor,['seen','provided','x','y','width']);
  const {seen,x,y,width}=row;
  if(row.provided!==provided||!uint32(x)||x<2||!uint32(y)||!uint32(width)||width<24||width>400||x>=width||
    !Array.isArray(seen)||seen.length>100||y>=seen.length||
    !seen.every((line:unknown)=>typeof line==='string'&&line.length<=800&&line===line.trimEnd())||
    seen[y]!==`› [Pasted Content ${provided} chars]`||x>seen[y].length)throw invalid();
  return {seen,provided,x,y,width};
}
export function parseTmuxDestination(value:unknown):Destination {
  const row=record(value,['generation','sessionId','windowId','paneId']);
  if(!uuid(row.generation) || typeof row.sessionId!=='string' || !/^\$\d{1,22}$/.test(row.sessionId) || typeof row.windowId!=='string' || !/^@\d{1,22}$/.test(row.windowId) || typeof row.paneId!=='string' || !/^%\d{1,22}$/.test(row.paneId))throw invalid();
  return Object.freeze({generation:row.generation,sessionId:row.sessionId,windowId:row.windowId,paneId:row.paneId});
}
function herdrDestination(value:unknown):HerdrDestination {
  const keys=['workspace','tab','pane','terminal','runtimeGeneration','viewport'];
  const row=record(value,value&&typeof value==='object'&&Object.hasOwn(value,'promptRuntime')?[...keys,'promptRuntime']:keys);
  const promptRuntime=row.promptRuntime;
  if(Object.hasOwn(row,'promptRuntime')&&(typeof promptRuntime!=='string'||! /^[0-9a-f]{64}$/.test(promptRuntime)))throw invalid();
  for(const key of ['workspace','tab','pane','terminal']) {
    const id=row[key];
    if(typeof id!=='string' || !id || !wellFormed(id) || utf8(id)>128 || /[\x00-\x1f\x7f-\x9f]/.test(id))throw invalid();
  }
  if(typeof row.runtimeGeneration!=='string' || !/^[1-9][0-9]{0,19}$/.test(row.runtimeGeneration) || BigInt(row.runtimeGeneration)>0xffffffffffffffffn)throw invalid();
  const viewport=record(row.viewport,['x','y','width','height']);
  if(Object.values(viewport).some(value=>!uint32(value) || value>65535) || viewport.width===0 || viewport.height===0)throw invalid();
  return Object.freeze({workspace:row.workspace as string,tab:row.tab as string,pane:row.pane as string,terminal:row.terminal as string,runtimeGeneration:row.runtimeGeneration,...typeof promptRuntime==='string'&&{promptRuntime},viewport:Object.freeze({x:viewport.x as number,y:viewport.y as number,width:viewport.width as number,height:viewport.height as number})});
}
export function parseHerdrObserved(value:unknown,server?:string):HerdrDestination|undefined {
  try {
    const row=record(value,['kind','server','destination']);
    if(row.kind!=='observed' || typeof row.server!=='string' || !row.server || (server!==undefined && row.server!==server))return;
    return herdrDestination(row.destination);
  } catch {return undefined;}
}
export function parseHerdrPrepared(value:unknown):Prepared {
  const row=record(value,['kind','candidate','destination']);
  if(row.kind!=='prepared' || !uuid(row.candidate))throw invalid();
  return Object.freeze({kind:'prepared',candidate:row.candidate,destination:herdrDestination(row.destination)});
}
function canDiscardRejectedCodex(source:TerminalSource,backend:TerminalInputLabels['backend'],binding:Binding|undefined):boolean {
  if(source.agent!=='codex'||!binding||binding.stock)return false;
  // A fresh pane has one first prompt: its binding offers the discard only after that commit, and only on a managed guard that recovers.
  if(source.view==='fresh')return backend==='herdr'&&!!binding.freshCommit&&binding.managedFeatures?.discardRejectedCodex===true;
  return source.view==='conversation'&&(backend==='tmux'||(backend==='herdr'&&binding.managedFeatures?.discardRejectedCodex===true));
}
function available(value:unknown):boolean {
  const row=record(value,['kind','available']);
  if(row.kind!=='status' || typeof row.available!=='boolean')throw invalid();
  return row.available;
}
export function parseHerdrCapabilities(value:unknown):ManagedFeatures {
  const row=record(value,['kind','pickSpace','asyncQuestions','advancedAsyncQuestions']);
  if(row.kind!=='capabilities'||typeof row.pickSpace!=='boolean'||typeof row.asyncQuestions!=='boolean'||typeof row.advancedAsyncQuestions!=='boolean'||
     (row.advancedAsyncQuestions&&!row.asyncQuestions))throw invalid();
  return Object.freeze({pickSpace:row.pickSpace,asyncQuestions:row.asyncQuestions,advancedAsyncQuestions:row.advancedAsyncQuestions});
}
export function parseHerdrBlockingQuestionCapability(value:unknown,kind:'blocking_question_capability'|'blocking_question_pages_capability'|'async_other_capability'|'fresh_codex_update_skip_capability'|'fresh_theme_capability'|'fresh_codex_signin_capability'|'claude_settings_tabs_capability'|'claude_rewind_capability'|'prompt_stream_capability'='blocking_question_capability'):boolean {
  const row=record(value,['kind','supported']);
  if(row.kind!==kind||typeof row.supported!=='boolean')throw invalid();
  return row.supported;
}
// A host that predates recovery answers with the legacy two-field reply and offers streaming alone.
function parseHerdrPromptCapabilities(value:unknown):PromptFeatures {
  const recovery=!!value&&typeof value==='object'&&Object.hasOwn(value,'discardRejectedCodex');
  const row=record(value,recovery?['kind','supported','discardRejectedCodex']:['kind','supported']);
  if(row.kind!=='prompt_stream_capability'||typeof row.supported!=='boolean'||(recovery&&typeof row.discardRejectedCodex!=='boolean'))throw invalid();
  return {promptStream:row.supported,discardRejectedCodex:row.supported&&row.discardRejectedCodex===true};
}
const noManagedFeatures:ManagedFeatures=Object.freeze({pickSpace:false,asyncQuestions:false,advancedAsyncQuestions:false});
export function validTerminalSource(value:unknown):value is TerminalSource {
  if(!value || typeof value!=='object' || Array.isArray(value))return false;
  const source=value as Record<string,unknown>;
  if(typeof source.agent!=='string' || !Object.hasOwn(transcriptAgents,source.agent))return false;
  if(Object.hasOwn(source,'startup'))return Object.keys(source).length===5 && source.startup===true &&
    source.agent==='claude' && source.view==='conversation' && source.inlineImages===false && uuid(source.path);
  if(source.view==='fresh')return source.path==='' && source.inlineImages===false && (source.agent==='claude' || source.agent==='codex')
    && (Object.keys(value).length===4 && !Object.hasOwn(source,'panePid')
      || Object.keys(value).length===5 && typeof source.panePid==='number' && Number.isInteger(source.panePid) && source.panePid>1 && source.panePid<=0xffffffff);
  // A pane with no transcript yet: the host takes only a guarded dialog pick or dismiss for it.
  if(source.view==='dialog')return Object.keys(value).length===4 && source.path==='' && source.inlineImages===false && (source.agent==='claude' || source.agent==='codex' || source.agent==='kimi-code');
  const database=isDatabaseAgent(source.agent);
  const keys=database?['agent','path','view','inlineImages','transcriptSessionId']:['agent','path','view','inlineImages'];
  if(Object.keys(value).length!==keys.length || keys.some(key=>!Object.hasOwn(value,key))
    || typeof source.path!=='string' || !source.path || !wellFormed(source.path) || utf8(source.path)>4096 || /[\x00-\x1f\x7f-\x9f]/.test(source.path)
    || (source.view!=='records' && source.view!=='conversation') || typeof source.inlineImages!=='boolean')return false;
  if(source.view==='conversation' && source.agent!=='claude' && source.agent!=='grok-acp' && source.agent!=='opencode' && source.agent!=='codex' && source.agent!=='gemini')return false;
  if(source.inlineImages && !(source.agent==='claude' || (source.view==='records' && (source.agent==='codex'||source.agent==='grok-acp'))))return false;
  return !database || (typeof source.transcriptSessionId==='string' && !!source.transcriptSessionId && wellFormed(source.transcriptSessionId)
    && utf8(source.transcriptSessionId)<=256 && !/[\x00-\x1f\x7f-\x9f]/.test(source.transcriptSessionId));
}
/** What `send` takes in one command; a longer prompt is `send_long`, which only tmux has. */
export const SEND_BYTES=4096;
export const LONG_SEND_BYTES=65536;
export const DIALOG_TEXT_BYTES=1000;
/** The most a draft may hold for this backend: tmux can paste a long prompt when the caller allows it, a Herdr pane cannot. */
export const draftLimit=(backend:TerminalInputLabels['backend'],long:boolean)=>long && (backend==='tmux' || backend==='rmux')?LONG_SEND_BYTES:SEND_BYTES;
// A keystroke validates the same draft many times, and each scan of a very large one takes tens of milliseconds.
let scanned='',scannedValid=false;
export function validTerminalDraft(text:string,limit=SEND_BYTES):boolean {
  if(text!==scanned){
    // Validate UTF-16 before TextEncoder can replace an isolated surrogate.
    scannedValid=wellFormed(text) && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]/.test(text);
    scanned=text;
  }
  // UTF-8 never takes fewer bytes than the string has UTF-16 units, so an over-long draft needs no encoding.
  return !!text && scannedValid && (limit===Infinity||(text.length<=limit && utf8(text)<=limit));
}
export function parseTerminalSnapshot(value:unknown):Snapshot {
  const keys=['kind','destination','sessionName','windowName','paneIndex'];
  const optional=value && typeof value==='object'?['paneCommand','freshPid'].filter(key=>Object.hasOwn(value,key)):[];
  const row=record(value,[...keys,...optional]);
  const command=row.paneCommand,pid=row.freshPid;
  if(row.kind!=='destination' || !uint32(row.paneIndex) || (pid!==undefined && (!uint32(pid) || pid<2)) || (command!==undefined && (typeof command!=='string' || !wellFormed(command) || utf8(command)>256 || /[\x00-\x1f\x7f-\x9f]/.test(command)))
    || [row.sessionName,row.windowName].some(label=>typeof label!=='string' || !wellFormed(label) || utf8(label)>1024 || /[\x00-\x1f\x7f-\x9f]/.test(label)))throw invalid();
  return Object.freeze({kind:'destination',destination:parseTmuxDestination(row.destination),sessionName:row.sessionName as string,windowName:row.windowName as string,paneIndex:row.paneIndex,...(command?{paneCommand:command as string}:{}),...(pid?{freshPid:pid as number}:{})});
}
export function parseTerminalBinding(value:unknown,expected:Destination|HerdrDestination):Binding {
  const row=record(value,['kind','receipt','destination','nextOperation']);
  const target='runtimeGeneration' in expected?herdrDestination(row.destination):parseTmuxDestination(row.destination);
  if(row.kind!=='bound' || !uuid(row.receipt) || row.nextOperation!==1 || JSON.stringify(target)!==JSON.stringify(expected))throw invalid();
  return Object.freeze({receipt:row.receipt,destination:target,nextOperation:1});
}
export function parseTerminalDelivered(value:unknown,operation:number,managedDiscard=false):number {
  const {kind,nextOperation}=record(value,['kind','nextOperation']);
  if(kind!=='delivered'||!uint32(operation)||operation<1||!uint32(nextOperation))throw invalid();
  const advance=nextOperation-operation;
  // Managed discard uses one start and bounded clear/read-back pairs within the same host action.
  if(managedDiscard?advance<3||advance>33:advance!==1)throw invalid();
  return nextOperation;
}
function parseStreamDelivered(value:unknown,operation:number,field:'promptSha256'|'stagedSha256'='promptSha256'):{nextOperation:number;digest:string} {
  const row=record(value,['kind','nextOperation',field]),digest=row[field];
  if(typeof digest!=='string'||! /^[0-9a-f]{64}$/.test(digest))throw invalid();
  return {nextOperation:parseTerminalDelivered({kind:row.kind,nextOperation:row.nextOperation},operation),digest};
}
/** The reply to `cycle_mode`: a delivery that also names the mode read back. */
export function parseTerminalCycle(value:unknown,operation:number):{nextOperation:number;mode:PermissionMode} {
  const row=record(value,['kind','nextOperation','mode']);
  if(typeof row.mode!=='string' || !(permissionModes as readonly string[]).includes(row.mode))throw invalid();
  return {nextOperation:parseTerminalDelivered({kind:row.kind,nextOperation:row.nextOperation},operation),mode:row.mode as PermissionMode};
}
/** The reply to `read_mirrored_prompt`: a delivery that also carries the draft the host proved. */
export function parseTerminalDraft(value:unknown,operation:number):{nextOperation:number;draft:string} {
  const row=record(value,['kind','nextOperation','draft']);
  if(typeof row.draft!=='string' || !validTerminalDraft(row.draft))throw invalid();
  return {nextOperation:parseTerminalDelivered({kind:row.kind,nextOperation:row.nextOperation},operation),draft:row.draft};
}
function nativeFailure(error:unknown,backend:TerminalInputLabels['backend'],stock=false):unknown {
  const kind=error && typeof error==='object' && 'kind' in error?error.kind:undefined;
  const message=error && typeof error==='object' && 'message' in error && typeof error.message==='string'?error.message:undefined;
  const actor=backend==='rmux'?'tmux':backend;
  const code=typeof kind==='string' && kind.startsWith(actor+'_chat_')?kind.slice(actor.length+6):undefined;
  // Herdr and Zellij hosts answer in the same words; only tmux has no way to refuse for a reason.
  if(actor!=='tmux') {
    if(code==='first_prompt_spent')return new InputFailure('chatTerminalFirstPromptSpent');
    if(code==='unavailable')return new InputFailure('chatHerdrUnavailable');
    if(code==='uncertain')return new InputFailure('chatHerdrUncertain');
    if(code==='blocked')return new InputFailure('chatHerdrBlocked');
    if(code==='rejected')return new InputFailure('chatHerdrRejected',message);
    if(code==='prompt_refused')return new InputFailure('chatHerdrPromptRefused',message);
    // Stock input reports a connection failure as such only before it sent anything; later ones arrive as `uncertain`.
    if(stock && typeof kind==='string' && offline.includes(kind))return new InputFailure('chatHerdrOffline',message);
  }
  if(backend==='tmux'&&code==='stream_unavailable')return new InputFailure('chatTerminalStreamUnavailable');
  if(backend==='tmux'&&code==='stream_unavailable_one_line')return new InputFailure('chatTerminalOneLineOnly');
  if(backend==='tmux'&&code==='context_unavailable')return new InputFailure('chatTerminalContextUnavailable');
  if(backend==='tmux'&&code==='first_prompt_spent')return new InputFailure('chatTerminalFirstPromptSpent');
  return code==='screen'?new ScreenChanged():code==='invalid'?new InputFailure('chatTerminalInvalid'):code==='stale'?new InputFailure('chatTerminalStale'):code==='busy'?new InputFailure('chatTerminalBusy'):error;
}

export type TerminalDestination=Destination|HerdrDestination;
/** What an automatically bound input offers its caller; `send` and `stop` do nothing while `ready` is false. */
export type MirroredPromptSend=Readonly<{text:string;seen:readonly string[];stream?:true}>;
type ComposerSend=Readonly<({kind:'submit_mirrored_prompt'}|{kind:'stream_prompt'})&MirroredPromptSend>;
export type TerminalControl=Readonly<{ready:boolean;busy:boolean;destination?:TerminalDestination;/** The bound host compares the Codex async question screen before a modified key or text. */asyncQuestions?:boolean;/** Explicit current opaque Codex input discard; never retries or submits. */discardRejectedCodexInput?:boolean;/** The digest of the first prompt this fresh pane's binding committed. */freshCommitDigest?:string;/** Managed Herdr: the host reads the exact editor and caret through the same receipt; it grants nothing by itself. */inspectRejectedCodex?:(provided:number)=>Promise<RejectedCodexInput|undefined>;discardClaudeInput?:boolean;/** The bound tmux host reads a clipped Claude draft whole by moving its caret, which it puts back; undefined when nothing was proved. */readClippedDraft?:(seen:readonly string[])=>Promise<string|undefined>;advancedAsyncQuestions?:boolean;inspectAsyncOther?:(seen:readonly string[])=>Promise<AsyncOtherEditor|undefined>;pickSpace?:boolean;/** The bound tmux host types `t` on Codex's hook screens. */hookTrust?:boolean;memoryFocus?:boolean;dialogText?:boolean;/** The bound tmux host types one guarded line into Claude Code's (or Codex's first-run) boxed secret field (a key or login code): nothing is kept of it. */secretText?:boolean;blockingNotes?:boolean;blockingPages?:boolean;freshCodexUpdateSkip?:boolean;claudeSettingsTabs?:boolean;/** The bound tmux host moves Claude Code's Permissions tabs with one guarded Left or Right. */claudePermissionTabs?:boolean;/** The bound tmux, stock Herdr or Zellij pane takes Codex's Session status Copy all. */copyStatus?:boolean;freshTheme?:boolean;freshCodexSignin?:boolean;promptStream?:boolean;claudeRewind?:boolean;/** Managed Herdr restores only: no summaries, clipped-page scrolling or Esc on the restore page. */claudeRewindRestoreOnly?:boolean;/** A bound tmux pane whose agent's own rewind command the view may send (OpenCode, Grok Build). */tmuxRewind?:boolean;draftEmpty?:boolean;/** Binding was refused or lost: only an explicit reconnect or Stage remains. */failed:boolean;cancelStream?:()=>void;send:(mirrored?:MirroredPromptSend)=>void;stop:()=>void;/** Bind again, then send the draft once. */retry:()=>void;/** Bind again without sending a draft or input. */rebind?:()=>void;/** One dialog key sequence through the same receipt, one guarded input at a time; false when nothing was sent. */answer:DialogAnswerer;/** One Shift+Tab; the mode the agent's status line showed afterwards, undefined when nothing was sent. */cycleMode:()=>Promise<PermissionMode|undefined>;
  /** Why the last bind or send failed, for the caller to present; `uncertain` once writing may have begun. */problem?:TerminalProblem}>;
export type TerminalProblem=Readonly<{key:FailureKey|'agentComposerWrongPane';raw?:string;uncertain:''|'keys'|'paste'}>;

/** Preparations and releases still on their way to the host, per session. The host refuses a second preparation as busy, and a first-run dialog takes a pane over from the composer in one render. */
const settling=new Map<string,Promise<unknown>>();
function settles(sessionId:string,work:Promise<unknown>) {
  const all:Promise<unknown>=Promise.allSettled([settling.get(sessionId),work]).then(()=>{if(settling.get(sessionId)===all)settling.delete(sessionId);});
  settling.set(sessionId,all);
}
/** Marks a preparation or confirmation as on its way until the returned call. */
function settlingFlight(sessionId:string) {
  let done=()=>{};
  settles(sessionId,new Promise<void>(resolve=>{done=resolve;}));
  return done;
}
/** `notes` false keeps the heading and disclaimer behind the composer's info button.
 * `proves` turns on automatic binding: the destination is chosen on mount and confirmed without a click only when it
 * returns true (evidence the caller already holds, such as the pane a hook report names). A destination it rejects is
 * never confirmed, and Send and Stop move to the caller through `onControl`. Without `proves` the explicit Choose and
 * Confirm steps stay. */
export default function ChatTerminalInput({sessionId,source,labels,access,invoke,draft,draftRevision,composing,endComposition,onSent,notes=true,long=false,proves,onControl,onFailed,onCommitStarted,stock,zellij,onStockPane,screen}:{
  sessionId:string;source:TerminalSource;labels:TerminalInputLabels;access:AccessLease;invoke:ReturnType<typeof bindProtectedInvoke>;
  draft:string;draftRevision:number;composing:RefObject<boolean>;endComposition?:()=>boolean;onSent:(text:string,revision:number,streamedDigest?:string)=>void;notes?:boolean;
  /** Let a tmux terminal take a prompt of up to 64 KiB, sent as one bounded paste past the 4 KiB `send` takes. */
  long?:boolean;
  proves?:(destination:TerminalDestination)=>boolean;onControl?:(control:TerminalControl|undefined)=>void;
  /** A send ended without delivery: `refused` when nothing was written, `unknown` once writing began. */
  onFailed?:(kind:'refused'|'unknown')=>void;onCommitStarted?:(digest:string,destination:TerminalDestination|undefined,ownsDraft:()=>boolean)=>Promise<false|(()=>void)>;
  /** Latest rendered editor of the followed conversation, when available. */
  screen?:ScreenSource;
  /** Without a guarded display, input goes through the host's own Herdr commands to this agent's pane instead. */
  stock?:StockTarget;
  /** Zellij has no guard and no destination to confirm: input goes to this pane through the host's own Zellij commands. */
  zellij?:ZellijTarget;
  /** Offered beside the guard-unavailable notice of a stock Herdr terminal: the user may choose a named pane of the server instead. */
  onStockPane?:()=>void;
}) {
  useUi();
  const accessState=useAccessSnapshot();
  const context=JSON.stringify([sessionId,source,labels,stock,zellij]);
  const latest=useRef({context,draftRevision});latest.current={context,draftRevision};
  const retrying=useRef<typeof latest.current|undefined>(undefined);
  const alive=useRef(false),flight=useRef<symbol|undefined>(undefined);
  const owned=useRef<Binding|undefined>(undefined);
  const [binding,setBinding]=useState<Binding>();
  const [snapshot,setSnapshot]=useState<Snapshot|Prepared>();
  const command=labels.backend==='herdr'?'herdr_chat':'tmux_chat';
  const [busy,setBusy]=useState(false);
  const [streaming,setStreaming]=useState(false);
  const streamCancelled=useRef(false);
  const [error,setError]=useState<Problem>();
  const [uncertain,setUncertain]=useState<''|'keys'|'paste'>('');
  const [status,setStatus]=useState<''|'chatTerminalSent'|'chatTerminalStopRequested'|'chatHerdrSent'|'chatHerdrStopRequested'>('');
  const sourceValid=validTerminalSource(source);
  const startup='startup' in source;
  // A fresh pane takes the staged first prompt alone, and a dialog pane takes dialog keys alone: neither is a followed conversation.
  const fresh=source.view==='fresh',noConversation=fresh||source.view==='dialog';
  const current=(original:string)=>alive.current && latest.current.context===original && access.current();
  function beginFlight() {
    const token=Symbol();
    flight.current=token;setBusy(true);
    return {
      active:()=>flight.current===token && current(context),
      finish:()=>{
        if(flight.current!==token)return;
        flight.current=undefined;
        if(current(context))setBusy(false);
      }
    };
  }
  async function call(action:Record<string,unknown>):Promise<unknown> {
    // Only this actual native await may interpret native error kinds.
    return invoke(command,{sessionId,action}).catch(error=>{throw nativeFailure(error,labels.backend);});
  }
  /** The host refuses as busy before anything is typed, so an automatic binding waits and asks again instead of reporting it. */
  const busyRefusal=(error:unknown)=>!!proves && error instanceof InputFailure && error.key==='chatTerminalBusy';
  const busyPause=()=>new Promise(resolve=>setTimeout(resolve,500));
  async function bindingCall(action:Record<string,unknown>,active:()=>boolean):Promise<unknown> {
    for(;;)try {return await call(action);} catch(error) {
      if(!busyRefusal(error))throw error;
      await busyPause();
      if(!active())throw error;
    }
  }
  function release(receipt:string) {
    if(!uuid(receipt))return Promise.resolve();
    const released=invoke(command,{sessionId,action:{kind:'release',receipt}}).catch(()=>{});
    settles(sessionId,released);
    return released;
  }
  function retire() {
    const previous=owned.current;owned.current=undefined;
    if(previous)release(previous.receipt);
  }
  useLayoutEffect(()=>{
    alive.current=true;setBinding(undefined);setSnapshot(undefined);setError(undefined);setUncertain('');setStatus('');setBusy(false);
    return()=>{alive.current=false;flight.current=undefined;retrying.current=undefined;retire();};
  },[context,access,invoke,accessState.epoch]);
  function failed(error:unknown,original:string,afterInput=false,pasted=false,stocked=false) {
    if(current(original)) {
      // Stock input holds nothing on the host, so a failed send leaves the input ready for an explicit second try.
      if(!(afterInput && (stocked || owned.current?.stock))){retire();setBinding(undefined);}
      setSnapshot(undefined);setStatus('');
      setUncertain(afterInput && !(error instanceof InputFailure && refusals.includes(error.key)) ? pasted?'paste':'keys' : '');
      setError(error instanceof InputFailure?{key:error.key,raw:error.raw}:{raw:errorMessage(error)});
    }
  }
  /** Stock Herdr and Zellij: one host call per message, addressed to the pane of the followed agent. */
  async function stockInput(input:Record<string,unknown>) {
    if(labels.backend==='zellij') {
      if(!zellij)throw new InputFailure('chatHerdrUnavailable');
      return invoke('zellij_agent_input',{sessionId,target:zellij,input}).catch(error=>{throw nativeFailure(error,'zellij',true);});
    }
    if(!stock)throw new InputFailure('chatHerdrUnavailable');
    return invoke('herdr_agent_input',{sessionId,target:stock,input}).catch(error=>{throw nativeFailure(error,'herdr',true);});
  }
  async function choose() {
    if(flight.current || !sourceValid || !current(context))return;
    const task=beginFlight();retire();setBinding(undefined);setSnapshot(undefined);setError(undefined);setUncertain('');setStatus('');
    const before=settling.get(sessionId),done=settlingFlight(sessionId);
    try {
      if(before){await before;if(!task.active())return;}
      if(labels.backend==='zellij') {
        // Nothing to prepare on the host: the pane is named by the agent's own report and the host checks it on every send.
        if(!zellij)throw new InputFailure('chatHerdrUnavailable');
        const next=Object.freeze({receipt:'stock',nextOperation:1,stock:true as const});owned.current=next;setBinding(next);
        return;
      }
      if(labels.backend==='herdr') {
        // The guard proves a pane by the session Herdr reports, which Gemini CLI has none of.
        if(source.agent==='gemini' || !available(await bindingCall({kind:'status'},task.active))) {
          // No guard on this host: the exact pane of the followed agent takes the input, and the host re-checks it on every send.
          if(!stock)throw new InputFailure('chatHerdrUnavailable');
          if(!task.active())return;
          const next=Object.freeze({receipt:'stock',nextOperation:1,stock:true as const});owned.current=next;setBinding(next);
          return;
        }
        if(!task.active())return;
        // Negotiate before Prepare: the host captures the foreground process at the original receipt, not at the first chunk.
        let promptFeatures:PromptFeatures={promptStream:false,discardRejectedCodex:false};
        if((source.view==='conversation'||fresh)&&['claude','codex'].includes(source.agent))try{
          promptFeatures=parseHerdrPromptCapabilities(await bindingCall({kind:'prompt_stream_capability'},task.active));
        }catch{/* Older guards prepare an ordinary binding. */}
        if(!task.active())return;
        const reply=await bindingCall({kind:'prepare',source},task.active);
        const candidate=reply && typeof reply==='object' && 'candidate' in reply && uuid(reply.candidate)?reply.candidate:undefined;
        try {
          const value=Object.freeze({...parseHerdrPrepared(reply),...promptFeatures});
          if(!task.active()){await release(value.candidate);return;}
          owned.current={receipt:value.candidate,destination:value.destination,nextOperation:0};
          setSnapshot(value);
        } catch(error) {if(candidate)void release(candidate);throw error;}
      } else {
        const value=parseTerminalSnapshot(await bindingCall({kind:'snapshot'},task.active));
        if(task.active())setSnapshot(value);
      }
    } catch(error) {if(task.active())failed(error,context);}
    finally {done();task.finish();}
  }
  async function confirm() {
    if(flight.current || !snapshot || !sourceValid || !current(context))return;
    const task=beginFlight(),target=snapshot.destination;setError(undefined);
    let candidate:string|undefined;
    const done=settlingFlight(sessionId);
    try {
      const reply=await call(snapshot.kind==='prepared'?{kind:'confirm',candidate:snapshot.candidate,source}:{kind:'bind',destination:target,source});
      if(reply && typeof reply==='object' && 'receipt' in reply && uuid(reply.receipt))candidate=reply.receipt;
      const value=parseTerminalBinding(reply,target);
      if(!task.active()){await release(value.receipt);return;}
      let managedFeatures:ManagedFeatures|undefined;
      if(snapshot.kind==='prepared') {
        // The exact running guard, not the installed binary, advertises supported input.
        try {managedFeatures=parseHerdrCapabilities(await bindingCall({kind:'capabilities'},task.active));}
        catch {managedFeatures=noManagedFeatures;}
        if(!task.active()){await release(value.receipt);return;}
        if(source.agent==='claude'&&source.view==='conversation') {
          try {managedFeatures=Object.freeze({...managedFeatures,claudeSettingsTabs:parseHerdrBlockingQuestionCapability(await bindingCall({kind:'claude_settings_tabs_capability'},task.active),'claude_settings_tabs_capability')});}
          catch {/* Older guards keep the Settings card read-only. */}
          if(!task.active()){await release(value.receipt);return;}
          try {managedFeatures=Object.freeze({...managedFeatures,claudeRewind:parseHerdrBlockingQuestionCapability(await call({kind:'claude_rewind_capability'}),'claude_rewind_capability')});}
          catch {/* Older guards keep Claude's rewind screens read-only. */}
          if(!task.active()){await release(value.receipt);return;}
        }
        if(source.agent==='claude'&&source.view==='dialog') {
          try {managedFeatures=Object.freeze({...managedFeatures,freshTheme:parseHerdrBlockingQuestionCapability(await bindingCall({kind:'fresh_theme_capability'},task.active),'fresh_theme_capability')});}
          catch {/* Older guards continue to support fresh folder trust. */}
          if(!task.active()){await release(value.receipt);return;}
        }
        if(source.agent==='codex'&&source.view!=='dialog'&&managedFeatures.asyncQuestions) {
          // The new optional proof leaves the original three strict fields wire-compatible.
          let blockingNotes=false,blockingPages=false,asyncOther=false;
          try {blockingNotes=parseHerdrBlockingQuestionCapability(await bindingCall({kind:'blocking_question_capability'},task.active));}catch {/* An older guard retains its ordinary capabilities. */}
          if(!task.active()){await release(value.receipt);return;}
          if(blockingNotes)try{blockingPages=parseHerdrBlockingQuestionCapability(await bindingCall({kind:'blocking_question_pages_capability'},task.active),'blocking_question_pages_capability');}catch{/* Single-question guards remain usable. */}
          if(!task.active()){await release(value.receipt);return;}
          if(managedFeatures.advancedAsyncQuestions&&source.view==='conversation')try{asyncOther=parseHerdrBlockingQuestionCapability(await bindingCall({kind:'async_other_capability'},task.active),'async_other_capability');}catch{/* Older guards retain ordinary async actions. */}
          managedFeatures=Object.freeze({...managedFeatures,blockingNotes,blockingPages,asyncOther});
        }
        if(source.agent==='codex'&&source.view==='dialog'){
          const kind='fresh_codex_update_skip_capability';
          try{managedFeatures=Object.freeze({...managedFeatures,freshCodexUpdateSkip:parseHerdrBlockingQuestionCapability(await bindingCall({kind},task.active),kind)});}
          catch{/* Older guards still support folder trust. */}
          if(!task.active()){await release(value.receipt);return;}
          try{managedFeatures=Object.freeze({...managedFeatures,freshCodexSignin:parseHerdrBlockingQuestionCapability(await bindingCall({kind:'fresh_codex_signin_capability'},task.active),'fresh_codex_signin_capability')});}
          catch{/* Older guards keep the sign-in pages read-only. */}
        }
        const promptStream=snapshot.promptStream===true&&!!value.destination&&'pane' in value.destination&&!!value.destination.promptRuntime;
        managedFeatures=Object.freeze({...managedFeatures,promptStream,discardRejectedCodex:promptStream&&snapshot.discardRejectedCodex===true});
      }
      if(!task.active()){await release(value.receipt);return;}
      const bound=managedFeatures?Object.freeze({...value,managedFeatures}):value;
      owned.current=bound;setBinding(bound);candidate=undefined;
    } catch(error) {
      if(candidate)await release(candidate);
      // A refused confirmation may have cost the host its candidate, so the next try prepares again.
      if(busyRefusal(error)){await busyPause();if(task.active())setSnapshot(undefined);}
      else if(task.active())failed(error,context);
    }
    finally {done();task.finish();}
  }
  const auto=!!proves,proven=!!proves && !!snapshot && proves(snapshot.destination);
  // Automatic binding runs once per context; after a failure only the explicit Reconnect button tries again.
  useEffect(()=>{if(auto && sourceValid && !snapshot && !binding && !error && !busy && !flight.current)void choose();});
  useEffect(()=>{if(proven && !binding && !busy && !error)void confirm();});
  const latestInput=useRef<(kind:'send'|'request_stop'|DialogAnswer|ComposerSend)=>Promise<boolean>>(async()=>false);
  const latestRejection=useRef<(provided:number,context:string,receipt:string|undefined)=>Promise<RejectedCodexInput|undefined>>(async()=>undefined);
  const readRejection=useCallback((provided:number)=>latestRejection.current(provided,context,binding?.receipt),[context,binding?.receipt]);
  const latestInspect=useRef<(seen:readonly string[])=>Promise<AsyncOtherEditor|undefined>>(async()=>undefined);
  const landed=useRef<PermissionMode|undefined>(undefined);
  const readBack=useRef<string|undefined>(undefined);
  // A retry authorizes only the draft revision that was visible when it began.
  useEffect(()=>{
    const retry = retrying.current;
    if (!retry || !current(retry.context)) return;
    if (error || retry.draftRevision !== draftRevision) {
      retrying.current = undefined;
      onFailed?.('refused');
    } else if (binding && !busy) {
      retrying.current = undefined;
      if (validTerminalDraft(draft,draftLimit(labels.backend,long))) void input('send');
      else onFailed?.('refused');
    }
  });
  const ready=!!binding,mismatch=auto && !!snapshot && !proven && !binding,refused=!binding && !busy && (!!error || mismatch);
  const problem:TerminalProblem|undefined=error?{key:'key' in error?error.key:'chatHerdrRejected',raw:error.raw,uncertain}:mismatch?{key:'agentComposerWrongPane',uncertain:''}:undefined;
  const problemKey=problem&&JSON.stringify(problem);
  // tmux and a bound Rmux display take the same guarded keys for Codex's asynchronous question.
  const paneKeys=labels.backend==='tmux'||labels.backend==='rmux';
  // Zellij's binding is always the host's own pane commands, which read the pane again before every async key; Herdr's are not.
  const asyncQuestions=ready && !noConversation && source.agent==='codex' && (labels.backend==='zellij' ? !!zellij : !binding?.stock &&
    (paneKeys||(labels.backend==='herdr'&&binding?.managedFeatures?.asyncQuestions===true)));
  const advancedAsyncQuestions=asyncQuestions&&(labels.backend!=='herdr'||binding?.managedFeatures?.advancedAsyncQuestions===true);
  const asyncOther=asyncQuestions&&source.view==='conversation'&&(labels.backend!=='herdr'||binding?.managedFeatures?.asyncOther===true);
  const pickSpace=labels.backend==='herdr'&&!binding?.stock?binding?.managedFeatures?.pickSpace===true:undefined;
  const memoryFocus=ready&&!startup&&source.agent==='claude'&&source.view==='conversation'&&!binding?.stock&&(labels.backend==='tmux'||labels.backend==='herdr'&&pickSpace===true);
  const freshCodexSignin=binding?.managedFeatures?.freshCodexSignin===true;
  const secretText=(source.agent==='claude'&&source.view!=='records'||source.agent==='codex'&&source.view==='dialog')&&!fresh&&!binding?.stock&&
    (labels.backend==='tmux'||source.agent==='codex'&&freshCodexSignin);
  const blockingNotes=!noConversation&&source.agent==='codex'&&!binding?.stock&&(labels.backend==='tmux'||(labels.backend==='herdr'&&binding?.managedFeatures?.blockingNotes===true));
  const blockingPages=blockingNotes&&(labels.backend==='tmux'||binding?.managedFeatures?.blockingPages===true);
  const claudeSettingsTabs=!fresh&&source.agent==='claude'&&!binding?.stock&&(labels.backend==='tmux'||(labels.backend==='herdr'&&binding?.managedFeatures?.claudeSettingsTabs===true));
  const claudePermissionTabs=claudeSettingsTabs&&labels.backend==='tmux';
  // tmux, stock Herdr and Zellij take the guarded `c`; the managed Herdr guard has no key for it.
  const copyStatus=!fresh&&source.agent==='codex'&&(labels.backend==='tmux'?!binding?.stock:!!binding?.stock);
  const freshCodexUpdateSkip=binding?.managedFeatures?.freshCodexUpdateSkip;
  const freshTheme=binding?.managedFeatures?.freshTheme===true;
  const promptStream=(source.view==='conversation'||fresh)&&['claude','codex'].includes(source.agent)&&!binding?.stock&&(labels.backend==='tmux'||(labels.backend==='herdr'&&binding?.managedFeatures?.promptStream===true));
  const claudeRewind=ready&&source.view==='conversation'&&source.agent==='claude'&&!binding?.stock&&(labels.backend==='tmux'||(labels.backend==='herdr'&&binding?.managedFeatures?.claudeRewind===true));
  const tmuxRewind=ready&&source.view==='conversation'&&(source.agent==='opencode'||source.agent==='grok-acp')&&labels.backend==='tmux'&&!binding?.stock;
  const draftEmpty=draft.length===0;
  const claudeEditor=ready&&source.view==='conversation'&&source.agent==='claude'&&!binding?.stock&&labels.backend==='tmux';
  const discardRejectedCodexInput=ready&&canDiscardRejectedCodex(source,labels.backend,binding);
  const answer:DialogAnswerer=body=>{
    if(body.kind==='discard_rejected_codex_input'&&(!discardRejectedCodexInput||!current(context)||owned.current?.receipt!==binding?.receipt))return Promise.resolve(false);
    return latestInput.current(body);
  };
  useEffect(()=>{onControl?.({ready,busy,destination:binding?.destination,discardRejectedCodexInput,freshCommitDigest:binding?.freshCommit,inspectRejectedCodex:discardRejectedCodexInput&&labels.backend==='herdr'?readRejection:undefined,discardClaudeInput:claudeEditor,readClippedDraft:claudeEditor?async seen=>{readBack.current=undefined;return await latestInput.current({kind:'read_mirrored_prompt',seen})?readBack.current:undefined;}:undefined,asyncQuestions,advancedAsyncQuestions,inspectAsyncOther:asyncOther?seen=>latestInspect.current(seen):undefined,pickSpace,hookTrust:ready&&labels.backend==='tmux'&&source.agent==='codex'&&!binding?.stock,memoryFocus,dialogText:!startup&&source.view!=='dialog',secretText:ready&&secretText,blockingNotes,blockingPages,freshCodexUpdateSkip,claudeSettingsTabs,claudePermissionTabs,copyStatus,...freshTheme&&{freshTheme},...freshCodexSignin&&{freshCodexSignin},promptStream,claudeRewind,claudeRewindRestoreOnly:labels.backend==='herdr',tmuxRewind,draftEmpty,failed:refused,problem,cancelStream:streaming?()=>{streamCancelled.current=true;}:undefined,send:mirrored=>void latestInput.current(mirrored?{kind:mirrored.stream?'stream_prompt':'submit_mirrored_prompt',text:mirrored.text,seen:mirrored.seen}:'send'),stop:()=>void latestInput.current('request_stop'),answer,cycleMode:async()=>{landed.current=undefined;return await latestInput.current({kind:'cycle_mode'})?landed.current:undefined;},retry:()=>{retrying.current=latest.current;void choose();},rebind:()=>{retrying.current=undefined;void choose();}});},[onControl,ready,busy,streaming,refused,problemKey,binding?.stock,binding?.destination,labels.backend,source.agent,source.view,asyncQuestions,advancedAsyncQuestions,asyncOther,pickSpace,memoryFocus,secretText,blockingNotes,blockingPages,freshCodexUpdateSkip,freshTheme,freshCodexSignin,claudeSettingsTabs,claudePermissionTabs,copyStatus,promptStream,claudeRewind,tmuxRewind,draftEmpty,discardRejectedCodexInput,binding?.freshCommit,binding?.receipt,context,readRejection]);
  useEffect(()=>()=>onControl?.(undefined),[onControl]);
  const afterComposition=useRef<{kind:'send'|'request_stop';binding:Binding|undefined;context:string}|undefined>(undefined);
  useEffect(()=>{const pending=afterComposition.current;if(pending && !composing.current){afterComposition.current=undefined;if(pending.binding && owned.current===pending.binding && current(pending.context))void input(pending.kind);}});
  function manualInput(kind:'send'|'request_stop') {
    if(afterComposition.current)return;
    const pending={kind,binding:owned.current,context};
    if(endComposition?.()){afterComposition.current=pending;return;}
    void input(kind);
  }
  latestRejection.current=async (provided,original,receipt)=>{
    const permission=owned.current;
    if(labels.backend!=='herdr'||!permission||permission.receipt!==receipt||!canDiscardRejectedCodex(source,labels.backend,permission)||
      flight.current||!current(original)||!Number.isSafeInteger(provided)||provided<1)return;
    try {
      const reply=await call({kind:'observe_rejected_codex',receipt,source,provided});
      if(current(original)&&owned.current===permission&&!flight.current)return parseRejectedCodexEditor(reply,provided);
    } catch { /* An unavailable or malformed observation grants no discard. */ }
  };
  latestInspect.current=async seen=>{
    const permission=owned.current, original=context;
    if(!permission||!asyncOther||flight.current||!current(original))return undefined;
    try {
      const reply=zellij?{kind:'async_other',editor:await invoke('zellij_agent_other',{sessionId,target:zellij,seen})}:
        await call({kind:'observe_async_other',receipt:permission.receipt,source,seen});
      return current(original)&&owned.current===permission&&!flight.current?parseAsyncOtherEditor(reply):undefined;
    } catch {return undefined;}
  };
  async function input(kind:'send'|'request_stop'|DialogAnswer|ComposerSend):Promise<boolean> {
    const permission=owned.current,body=typeof kind==='string'?kind==='send'?{kind,text:draft}:{kind}:kind;
    if(flight.current || !permission || !current(context) || composing.current)return false;
    const streamed=body.kind==='stream_prompt';
    const composerSend=kind==='send'||body.kind==='submit_mirrored_prompt'||streamed;
    if(streamed && (!(labels.backend==='tmux'||(labels.backend==='herdr'&&permission.managedFeatures?.promptStream===true))||!(labels.backend==='tmux'?tmuxStreamText(source.agent,body.text)&&(source.agent!=='opencode'||!!source.transcriptSessionId):['claude','codex'].includes(source.agent))||(source.view!=='conversation'&&!fresh)||permission.stock||body.text!==draft||!validTerminalDraft(body.text,Infinity)||!body.seen.length)){onFailed?.('refused');return false;}
    if(body.kind==='submit_mirrored_prompt' && (labels.backend!=='tmux'||source.agent!=='claude'||source.view!=='conversation'||permission.stock||body.text!==draft||!validTerminalDraft(body.text)||!body.seen.length)){
      onFailed?.('refused');return false;
    }
    // Rmux takes an ordinary Send and the keys of Codex's asynchronous question, nothing else.
    if(labels.backend==='rmux' && !(kind==='send' && body.kind==='send') && !(source.agent==='codex' && answersAsyncQuestion(body)))return false;
    if(body.kind==='read_mirrored_prompt'&&(labels.backend!=='tmux'||source.agent!=='claude'||source.view!=='conversation'||permission.stock))return false;
    if(body.kind==='copy_status'&&!copyStatus)return false;
    if(body.kind==='discard_claude_input_step'&&(labels.backend!=='tmux'||source.agent!=='claude'||source.view!=='conversation'||permission.stock))return false;
    const discard=body.kind==='discard_rejected_codex_input';
    if(discard&&!canDiscardRejectedCodex(source,labels.backend,permission))return false;
    if(body.kind==='claude_rewind'&&(!claudeRewind||permission.stock||!draftEmpty||labels.backend!=='tmux'&&['page_down','context','summarize'].includes(body.key)))return false;
    if(startup&&(labels.backend!=='tmux'||kind!=='send'))return false;
    if(fresh&&(labels.backend!=='tmux'&&labels.backend!=='herdr'||!streamed&&!discard))return false;
    if(streamed&&permission.freshCommit){onFailed?.('refused');return false;}
    if((body.kind==='open_async_question' || body.kind==='type_async_question' || body.kind==='navigate_async_question' || body.kind==='skip_async_question' || body.kind==='clear_async_question') &&
      (noConversation || source.agent!=='codex' || (labels.backend==='zellij' ? !zellij : permission.stock || (!paneKeys && labels.backend!=='herdr')) ||
       (labels.backend==='herdr'&&!permission.managedFeatures?.asyncQuestions)))return false;
    if((body.kind==='navigate_async_question'||body.kind==='skip_async_question'||body.kind==='clear_async_question')&&
       labels.backend==='herdr'&&!permission.managedFeatures?.advancedAsyncQuestions)return false;
    if(body.kind==='edit_async_other'&&(source.agent!=='codex'||source.view!=='conversation'||!(labels.backend==='zellij' ? !!zellij : !permission.stock&&(paneKeys||(labels.backend==='herdr'&&permission.managedFeatures?.asyncOther)))))return false;
    if(body.kind==='trust_hook'&&(source.agent!=='codex'||labels.backend!=='tmux'||permission.stock))return false;
    if(body.kind==='pick'&&body.space&&labels.backend==='herdr'&&!permission.stock&&!permission.managedFeatures?.pickSpace)return false;
    if(body.kind==='pick_blocking_question'||body.kind==='navigate_blocking_question'||body.kind==='toggle_blocking_notes'||body.kind==='type_blocking_notes'){
      if(noConversation||source.agent!=='codex'||permission.stock||!(labels.backend==='tmux'||(labels.backend==='herdr'&&permission.managedFeatures?.blockingNotes)))return false;
      if(labels.backend==='herdr'&&!permission.managedFeatures?.blockingPages&&(body.kind==='navigate_blocking_question'||body.seen[0]!=='  Question 1/1 (1 unanswered)'))return false;
    }
    if(body.kind==='type_blocking_notes'&&!validTerminalDraft(body.text,1000))return false;
    // Check as the send reaches the bound input, including Retry after its asynchronous rebind.
    if(body.kind==='send'&&source.agent==='claude'&&source.view==='conversation'&&screen&&readScreenBox(screen,'Claude Code').collapsedPaste){
      setError({key:'agentNoticeClaudeCollapsedPaste'});setUncertain('');onFailed?.('refused');
      return false;
    }
    if(body.kind==='type'&&source.view==='dialog')return false;
    if((body.kind==='type_secret'||body.kind==='type_settings')&&!secretText)return false;
    if(body.kind==='rewind'&&body.key==='cancel'&&(labels.backend!=='tmux'||permission.stock))return false;
    if(body.kind==='type_async_question' && !validTerminalDraft(body.text,1000))return false;
    // The input box is written through tmux's guarded keys and paste buffer, Zellij's pane-checked write and paste, or Herdr's own agent input for its pane target; nothing else has a way in.
    if((body.kind==='clear_input' || body.kind==='insert') && !(labels.backend==='tmux' ? !permission.stock : labels.backend==='zellij' ? !!zellij : !!stock))return false;
    if(body.kind==='insert' && !validTerminalDraft(body.text,draftLimit(labels.backend,true))){setError({key:'chatTerminalInvalidDraft'});return false;}
    if((body.kind==='send' || body.kind==='type' || body.kind==='type_secret') && !validTerminalDraft(body.text,body.kind!=='send'?DIALOG_TEXT_BYTES:draftLimit(labels.backend,long))){setError({key:'chatTerminalInvalidDraft'});return false;}
    const original=context,task=beginFlight(),text=body.kind==='send'||body.kind==='submit_mirrored_prompt'||body.kind==='stream_prompt'?body.text:'',revision=draftRevision;
    setError(undefined);setStatus('');
    let stocked=false,committing=false,stagedDigest:string|undefined,streamedSent:string|undefined;
    try {
      // A guarded Herdr pane takes the dialog keys through the guard, which writes them to the verified runtime and compares the screen for `pick` and `dismiss`.
      // A typed line stays with Herdr's own agent input (one literal write of the line and its Enter, checked against the followed session).
      stocked=!!permission.stock || (labels.backend==='herdr' && !!stock && stockKinds.includes(body.kind));
      // A typed answer is a line and its Enter; only Herdr's own agent input has a kind for it, since its `prompt` refuses a waiting agent. tmux and the guard take it as a send.
      const wire=body.kind==='type' && !stocked?{kind:'send' as const,text:body.text}:body;
      const stop=body.kind==='request_stop';
      // OpenCode counts two separate Escape dispatches as an interrupt.
      const steps=stop && source.agent==='opencode'?2:1;
      let stepBinding=permission;
      for(let step=0;step<steps;step++){
        if(step>0){
          await new Promise(resolve=>setTimeout(resolve,400));
          if(!task.active() || owned.current!==stepBinding)return false;
        }
        let operation=stepBinding.nextOperation;
        const inputCall=(input:object)=>call({kind:'input',receipt:stepBinding.receipt,source,operation,input});
        let reply:unknown;
        if(body.kind==='stream_prompt'){
          const ownsBinding=()=>task.active()&&owned.current?.receipt===permission.receipt;
          const ownsDraft=()=>ownsBinding()&&latest.current.draftRevision===revision&&!streamCancelled.current;
          streamCancelled.current=false;setStreaming(true);
          let start=true,offset=0;
          const cancel=async()=>{
            if(!ownsBinding())throw new InputFailure('chatTerminalStale');
            if(!start){
              operation=parseTerminalDelivered(await inputCall({kind:'cancel_prompt'}),operation);
              if(!ownsBinding())throw new InputFailure('chatTerminalStale');
              const next=Object.freeze({...permission,nextOperation:operation});owned.current=next;setBinding(next);
            }
            onFailed?.('refused');return false;
          };
          const prompt=recordedPrompt(source.agent,body.text);
          for(const chunk of promptChunks(prompt,SEND_BYTES)){
            if(!ownsDraft())return await cancel();
            offset+=chunk.length;
            const last=offset===prompt.length;
            const reply=await inputCall({kind:'stage_prompt',text:chunk,start,last});
            if(last){const sealed=parseStreamDelivered(reply,operation,'stagedSha256');stagedDigest=sealed.digest;operation=sealed.nextOperation;}
            else operation=parseTerminalDelivered(reply,operation);
            if(!ownsBinding())throw new InputFailure('chatTerminalStale');
            owned.current=Object.freeze({...permission,nextOperation:operation});
            start=false;
            if(!ownsDraft())return await cancel();
          }
          if(!ownsDraft())return await cancel();
          if(!stagedDigest)throw invalid();
          const retireUndispatched=await onCommitStarted?.(stagedDigest,permission.destination,ownsDraft);
          if(retireUndispatched===false || !ownsDraft()){
            if(retireUndispatched)retireUndispatched();
            return await cancel();
          }
          setStreaming(false);committing=true;
          reply=await inputCall({kind:'commit_prompt',seen:body.seen});
          stepBinding=owned.current??stepBinding;
        }else{
          reply=stocked && body.kind!=='submit_mirrored_prompt'?(await stockInput(body),undefined):await inputCall(wire.kind==='send' && utf8(wire.text)>SEND_BYTES?{kind:'send_long',text:wire.text}:wire);
        }
        const cycled=body.kind==='cycle_mode' && !stocked?parseTerminalCycle(reply,operation):undefined;
        const committed=streamed?parseStreamDelivered(reply,operation):undefined;
        const taken=body.kind==='read_mirrored_prompt'?parseTerminalDraft(reply,operation):undefined;
        if(committed && committed.digest!==stagedDigest)throw invalid();
        const nextOperation=stocked?operation:committed?committed.nextOperation:cycled?cycled.nextOperation:taken?taken.nextOperation:parseTerminalDelivered(reply,operation,discard&&labels.backend==='herdr');
        if(!task.active() || owned.current!==stepBinding)return false;
        landed.current=cycled?.mode;
        readBack.current=taken?.draft;
        if(nextOperation===0xffffffff){retire();setBinding(undefined);}
        // A fresh pane's first prompt is committed once: its binding keeps only the discard of that commit, then nothing.
        else {stepBinding=Object.freeze({...stepBinding,nextOperation,...fresh&&{freshCommit:committed?.digest}});owned.current=stepBinding;setBinding(stepBinding);}
        setStatus(labels.backend==='herdr'?(stop?'chatHerdrStopRequested':'chatHerdrSent'):(stop?'chatTerminalStopRequested':'chatTerminalSent'));
        if(committed)streamedSent=committed.digest;
      }
      if(streamedSent)onSent(text,revision,streamedSent);else if(composerSend)onSent(text,revision);
      return true;
    } catch(error) {
      if(!task.active())return false;
      if(error instanceof ScreenChanged){
        // Only Grok Build's Stop is refused on the screen; a silent refusal would read as a stopped turn.
        if(body.kind==='request_stop')setError({key:'agentNoticeStopRefused'});
        if(streamed)setBinding(owned.current);
        if(streamed||body.kind==='submit_mirrored_prompt')onFailed?.('refused');
        return false;
      }
      failed(error,context,!streamed||committing,(labels.backend==='tmux' || labels.backend==='rmux') && body.kind==='send' && (utf8(text)>SEND_BYTES || /[\n\t]/.test(text)),stocked);
      if(composerSend)onFailed?.((streamed&&!committing)||error instanceof InputFailure && refusals.includes(error.key)?'refused':'unknown');
      return false;
    }
    finally {task.finish();if(current(context))setStreaming(false);}
  }
  latestInput.current=input;
  return <section aria-label={t('chatTerminalTitle')} style={{overflowWrap:'anywhere'}}>
    <h4 hidden={!notes}>{t('chatTerminalTitle')}</h4><p hidden={!notes}>{t(labels.backend==='herdr'?'chatHerdrExplanation':'chatTerminalExplanation')}</p>
    <p hidden={!notes}>{t(labels.backend==='herdr'?'chatHerdrPasteNote':'chatTerminalPasteNote')}</p>
    {!auto && <button type="button" disabled={busy || !sourceValid || !access.current()} onClick={()=>void choose()}>{t('chatTerminalChoose')}</button>}
    {snapshot && !auto && <div>
      <dl><dt>{t('chatTerminalHost')}</dt><dd>{labels.hostLabel}</dd><dt>{t('chatTerminalTab')}</dt><dd>{labels.terminalLabel}</dd>{snapshot.kind==='destination'?<><dt>{t('chatTerminalSession')}</dt><dd>{snapshot.sessionName}</dd><dt>{t('chatTerminalWindow')}</dt><dd>{snapshot.windowName}</dd><dt>{t('chatTerminalPane')}</dt><dd>{formatNumber(snapshot.paneIndex)}</dd></>:<>{(['workspace','tab','pane','terminal'] as const).map(key=><div key={key}><dt>{t(key==='workspace'?'chatHerdrWorkspace':key==='tab'?'chatHerdrTab':key==='pane'?'chatTerminalPane':'chatTerminalTab')}</dt><dd>{snapshot.destination[key]}</dd></div>)}<dt>{t('chatHerdrViewport')}</dt><dd>{Object.values(snapshot.destination.viewport).map(value=>formatNumber(value)).join(' × ')}</dd></>}</dl>
      {!binding && <button type="button" disabled={busy || !access.current()} onClick={()=>void confirm()}>{t('chatTerminalConfirm')}</button>}
      {!binding && <button type="button" disabled={busy} onClick={()=>{retire();setSnapshot(undefined);}}>{t('chatTerminalCancel')}</button>}
    </div>}
    {binding && !auto && <div className="button-row" style={{flexWrap:'wrap'}}>
      <button type="button" disabled={busy || !validTerminalDraft(draft) || !access.current()} onClick={()=>manualInput('send')}>{t('chatTerminalSend')}</button>
      {labels.backend!=='rmux' && <button type="button" disabled={busy || !access.current()} onClick={()=>manualInput('request_stop')}>{t('chatTerminalStop')}</button>}
      <button type="button" disabled={busy} onClick={()=>{retire();setBinding(undefined);setSnapshot(undefined);setStatus('');}}>{t('chatTerminalClear')}</button>
    </div>}
    {!sourceValid && <p>{t(notes?'chatTerminalInvalid':'agentNoticeInvalid')}</p>}
    {binding && !auto && !validTerminalDraft(draft) && <p>{t(notes?'chatTerminalInvalidDraft':'agentNoticeInvalid')}</p>}
    {busy && (!auto || binding) && <p role="status">{t('chatTerminalPending')}</p>}
    {status && !(auto && (status==='chatTerminalSent' || status==='chatHerdrSent')) && <p role="status">{t(status)}</p>}
    {!auto && mismatch && !error && <p role="alert">{t('agentComposerWrongPane')}</p>}
    {!auto && error && (!notes&&problem?<AgentComposerNotice problem={problem} busy={busy} onReconnect={()=>void choose()} onDismiss={()=>setError(undefined)}/>:<div><p role="alert">{'key' in error?t(error.key):error.raw}</p><p>{t(uncertain==='paste'?'chatTerminalPasteUncertain':uncertain?'chatTerminalUncertain':'chatTerminalFallback')}</p>
      {onStockPane && 'key' in error && error.key==='chatHerdrUnavailable' && <button type="button" onClick={onStockPane}>{t('chatPaneChoose')}</button>}</div>)}
    <p hidden={!notes}>{t('chatTerminalCloseHint')}</p>
  </section>;
}
