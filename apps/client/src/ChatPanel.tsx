import AttachmentPanel from './AttachmentPanel';
import {ArrowDown,ArrowLeft,Info,MessageSquare,Paperclip,RefreshCw,Terminal,Trash2,Undo2,X} from 'lucide-react';
import './AgentTokens.css';
import './AgentRows.css';
import './AgentChrome.css';
import './ChatPanel.css';
import {shellPath} from './attachment';
import {endComposition} from './endComposition';
import {launchedTerminalPane,onServer,zellijPane} from './agentPaneIdentity';
import ChatTerminalInput,{parseTerminalSnapshot,validTerminalSource,type TerminalSource,type TerminalInputLabels} from './ChatTerminalInput';
import ChatHerdrPaneInput from './ChatHerdrPaneInput';
import {parseSnapshot,type ReportedHistorySource} from './AgentPanel';
import {conversationSource,isRecordsAgent,startupConversationSource,type ConversationAgent,type RecordsAgent} from './agentConversationSource';
import {dateFormatter, formatNumber, t, useUi} from './i18n/core';
import {formatCountdown,formatRelativeTime,useNow} from './relativeTime';
import { transcriptAgents as agents, isDatabaseAgent, isDiscoveredTranscript } from "./transcriptSources";
import { bindProtectedInvoke, captureAccess, useAccessSnapshot } from './access';
import {createPortal} from 'react-dom';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, startTransition, type MouseEvent } from "react";

import {publishQuestionCard, useAnswerScreen, useDialogAnswerer, useDockedCard, useBlockingQuestionAnswerer, useDockSlot, useTaskStopper} from './agentDialogAnswer';
import {ChatActivity,ChatCard,RecordedAsyncQuestionCard,parseActivity,parseCard,parseRecordedAsyncQuestions,type Activity,type Card,type RecordedAsyncQuestion} from './ChatInteraction';
import {errorMessage, captureUiError, uiErrorText, LocalUiError, type UiErrorCause} from './i18n/localError';
import {validateRecordedPage} from './recordedFollow';
import {recordedImage,type RecordedImage} from './recordedImage';
import RecordedImagePreview from './RecordedImagePreview';
import {captureScrollPosition,restoreScrollPosition,type ScrollPosition} from './scrollReturn';
import {useTranscriptWatch,type WatchTarget} from './useTranscriptWatch';
import {applyWatchOp} from './transcriptWatch';
import {isPlainReceiptText,projectMessages,activityEventKinds,inlineEventKinds,recordedEventKinds,subAgentEventKinds,mcpEventKinds,type InjectedEvent} from './chatInjected';
import {ChatRich} from './ChatRich';
import AgentQueued,{parseQueued,type Queued} from './AgentQueued';
import {latestPromptDigests,noPromptDigests,promptSha256,receiptMessages,receiptQueue,type PromptDigests,type ReceiptWindow} from './agentPromptDigests';
import {placePage,windowArguments,WINDOW_CAP,type WindowRequest} from './historyWindow';
import {readCodexPage} from './readCodexPage';
import ChatHistoryEdge,{useSelectionIn} from './ChatHistoryEdge';
import AgentStatusPanel from './AgentStatusPanel';
import AgentWorkflowExplorer from './AgentWorkflowExplorer';
import AgentModelChip from './AgentModelChip';
import type {AgentModelPicker} from './useAgentModelPicker';
import {agentNames} from './agentImagePreferences';
import AgentPlanChip from './AgentPlanChip';
import AgentToolCard from './AgentToolCard';
import {legacyRecordedToolError,unavailableRecordedToolError} from './agentToolCall';
import AgentFold from './AgentFold';
import type {StatusItem} from './agentBackgroundWork';
import AgentThinking from './AgentThinking';
import AgentPasted from './AgentPasted';
import {parseWork,type WorkItem} from './agentWork';
import {parseSession,type AgentSessionInfo} from './agentSession';
import AgentWorkingRow, {turnProgress, type LiveState} from './AgentWorkingRow';
import {AgentSearch,CopyButton,matchingIds,messageMarkdown,type Reading} from './AgentReading';
import {stepsBack} from './agentRewind';
import {rewindNotes, useRewind} from './useRewind';
import DialogDock from './AgentDialogDock';
import {draftIsEmpty} from './agentDrafts';
import {cachedConversation,conversationKey,rememberConversation} from './agentConversationCache';
/** Agents whose companion reader puts the exact digest of a prompt on its message. */
const digestAgents=['claude','codex','opencode','gemini','grok-acp'];

const plainPrompt=(message:Message)=>message.blocks.filter(block => block.type === 'text' && !block.card && !block.unmapped).map(block => block.text ?? '').join('\n');

type Block = {
  type: "text" | "thinking" | "tool_use" | "tool_result" | "image";
  text?: string;
  id?: string;
  name?: string;
  /** What a call that has not returned has printed so far. */
  output?: string;
  /** The type of a part the companion does not map, on an empty text block: drawn as a label-only line. */
  unmapped?: string;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed';
  isError?: boolean;
  responseFailure?: 'authentication'|'provider'|'unknown';
  imagePreview?: RecordedImage;
  card?: Card;
  recordedAsyncQuestions?: readonly RecordedAsyncQuestion[];
  /** Set by the client on text the person pasted (a harness `pasted_content` wrapper): shown as a compact block. */
  pasted?: boolean;
};
type Message = {
  id: string;
  role: "user" | "assistant" | "tool" | "record" | "event";
  record?: { source: string; type: string; status: string; stepIndex?: number; exitCode?: number; errorCode?: number; truncatedFields: string[] };
  timestamp?: string;
  blocks: Block[];
  /** Exact persisted user text, independent of the display block cut. */
  promptSha256?: string;
  usage?: Record<string, number | string>;
  /** Set by the client for a record the harness wrote; shown as one compact row instead of a bubble. */
  event?: InjectedEvent;
};
type Page = {
  schemaVersion: 1;
  agent: string;
  messages: Message[];
  nextOffset: number;
  hasMore: boolean;
  view?: string;
  truncated?: boolean;
  /** Newer messages exist after this page. Only a companion that pages the whole session sends it. */
  hasNewer?: boolean;
  checkpoint?: string;
  branchId?: string;
  activity?: Activity;
  queued?: Queued[];
  work?: WorkItem[];
  session?: AgentSessionInfo;
};


export function parseTranscript(value: unknown): Page {
  if (!value || typeof value !== "object")
    throw new LocalUiError('chatInvalidResponse');
  const page = value as Page;
  if (
    page.schemaVersion !== 1 ||
    // Cline is read through the Agent view's binding alone: it is not offered as a Chat source, which could type into its box.
    !Object.hasOwn(agents, page.agent) && page.agent !== 'cline' ||
    (page.agent === "grok-acp" && !["record_stream", "active_branch"].includes(page.view ?? "")) ||
    (page.agent === "antigravity-jsonl" && page.view !== "record_stream") ||
    (page.agent === "antigravity-jsonl" && (typeof page.checkpoint !== "string" || !/^v1:[0-9]{1,8}:[0-9a-f]{64}$/.test(page.checkpoint))) ||
    !Array.isArray(page.messages) ||
    page.messages.length > 100 ||
    !Number.isSafeInteger(page.nextOffset) ||
    page.nextOffset < 0 ||
    typeof page.hasMore !== "boolean"
  )
    throw new LocalUiError('chatUnsupportedResponse');
  if (page.agent === 'opencode' && page.view === 'active_branch' && (
    page.nextOffset !== 0 || page.hasMore || typeof page.truncated !== 'boolean'
    || typeof page.branchId !== 'string' || !page.branchId || /[\x00-\x1f\x7f-\x9f]/.test(page.branchId)
    || new TextEncoder().encode(page.branchId).length > 256
  )) throw new LocalUiError('chatUnsupportedResponse');
  if (page.hasNewer !== undefined && (typeof page.hasNewer !== 'boolean' || page.view !== 'active_branch')) throw new LocalUiError('chatUnsupportedResponse');
  page.activity = parseActivity(page.activity, page.agent, page.view);
  page.queued = parseQueued(page.queued,page.agent==='claude'&&page.view==='active_branch');
  page.work = parseWork(page.work);
  page.session = parseSession(page.session);
  if (page.agent === "antigravity-jsonl") {
    const bytes = Number(page.checkpoint!.split(":")[1]);
    if (bytes > 16 * 1024 * 1024 || page.nextOffset > bytes) throw new LocalUiError('chatInvalidCheckpoint');
  }
  for (const message of page.messages) {
    if (
      !message ||
      typeof message.id !== "string" ||
      message.id.length > 4096 ||
      !(["user", "assistant", "tool"].includes(message.role) || (page.agent === "antigravity-jsonl" && message.role === "record")
        || (message.role === "event" && ((page.view === "active_branch" && ["claude", "codex", "opencode", "gemini", "grok-acp"].includes(page.agent))
          // A records view carries only its "Not shown natively" and compaction lines and Copilot's sub-agent lines.
          || (page.view === "record_stream" && ["unmapped", "compacted", ...subAgentEventKinds].includes(message.event?.kind as string))
          // The Grok Build conversation and Kimi Code records readers also write the MCP server lines.
          || (["grok-acp", "kimi-code"].includes(page.agent) && (mcpEventKinds as readonly unknown[]).includes(message.event?.kind))))) ||
      !Array.isArray(message.blocks) ||
      message.blocks.length > 1000
    )
      throw new LocalUiError('chatInvalidMessage');
    if (page.agent === "antigravity-jsonl") {
      const metadata = message.record;
      if (message.role !== "record" || !metadata || [metadata.source, metadata.type, metadata.status].some(value => typeof value !== "string" || value.length > 256)
        || !Array.isArray(metadata.truncatedFields) || metadata.truncatedFields.length > 64 || metadata.truncatedFields.some(value => typeof value !== "string" || value.length > 256)
        || (metadata.stepIndex !== undefined && (!Number.isInteger(metadata.stepIndex) || metadata.stepIndex < 0 || metadata.stepIndex > 4294967295))
        || (metadata.errorCode !== undefined && (!Number.isInteger(metadata.errorCode) || metadata.errorCode < 0 || metadata.errorCode > 4294967295))
        || (metadata.exitCode !== undefined && (!Number.isInteger(metadata.exitCode) || metadata.exitCode < -2147483648 || metadata.exitCode > 2147483647)))
        throw new LocalUiError('chatInvalidRecordMetadata');
    } else if (message.record !== undefined) throw new LocalUiError('chatUnexpectedRecordMetadata');
    // The companion writes an event message for the harness records it chose to show; it carries nothing else.
    const event = message.event;
    if (message.role === "event" ? (message.blocks.length > 0 || !event || typeof event !== "object" || !(recordedEventKinds as readonly string[]).includes(event.kind)
        || (page.agent === "gemini" && event.kind !== "unmapped")
        || typeof event.text !== "string" || event.text.length > 4096 || [event.detail, event.signIn].some(value => value !== undefined && (typeof value !== "string" || value.length > 4096)))
      : event !== undefined) throw new LocalUiError('chatInvalidMessage');
    for (const block of message.blocks) {
      if (block?.imagePreview !== undefined) {
        const imageContext = (page.agent==='grok-acp' && page.view==='record_stream' && ['user','assistant'].includes(message.role))
          || ((page.agent==='claude' || page.agent==='codex') && ['record_stream','active_branch'].includes(page.view??'') && message.role==='user');
        if (!imageContext || block.type!=='image' || block.id!==undefined || block.status!==undefined)
          throw new LocalUiError('chatImageInvalid');
        recordedImage(block.imagePreview);
      }
      if (
        !block ||
        !["text", "thinking", "tool_use", "tool_result", "image"].includes(
          block.type,
        )
      )
        throw new LocalUiError('chatInvalidBlock');
      if (block.card !== undefined) block.card = parseCard(block.card, {agent:page.agent, view:page.view, type:block.type});
      if (block.recordedAsyncQuestions !== undefined) {
        const recorded=page.agent==='codex'&&page.view==='active_branch'&&message.role==='assistant'&&block.type==='text'&&!block.card
          ? parseRecordedAsyncQuestions(block.recordedAsyncQuestions) : undefined;
        if(recorded)block.recordedAsyncQuestions=recorded;else delete block.recordedAsyncQuestions;
      }
      for (const field of ["text", "id", "name", "unmapped", "output"] as const)
        if (
          block[field] !== undefined &&
          (typeof block[field] !== "string" || block[field].length > 262144)
        )
          throw new LocalUiError('chatInvalidContent');
      const openCodeFailure=page.agent==='opencode'&&page.view==='active_branch'&&message.role==='assistant';
      const responseError=openCodeFailure&&block.type==='text'&&!block.card;
      const failureText='Agent response failed; error details unavailable.';
      if(responseError&&block.text==='Agent response failed; inspect the host agent terminal'){
        block.text=failureText;block.responseFailure='unknown';
      }else if(!responseError||block.text!==failureText||!['authentication','provider','unknown'].includes(block.responseFailure??''))delete block.responseFailure;
      if(openCodeFailure&&block.type==='tool_result'&&block.isError===true&&block.text===legacyRecordedToolError)block.text=unavailableRecordedToolError;

      if (block.status !== undefined && (!['grok-acp','opencode'].includes(page.agent)
        || !['tool_use','tool_result','image'].includes(block.type)
        || !['pending','in_progress','completed','failed'].includes(block.status)
        || typeof block.id !== 'string' || !block.id || block.id.length > 256 || new TextEncoder().encode(block.id).length > 256))
        throw new LocalUiError('chatInvalidToolStatus');
      if (block.isError !== undefined && ((page.agent !== 'claude' && page.agent !== 'opencode' && page.agent !== 'gemini' && page.agent !== 'cline' && !(page.agent==='codex' && page.view==='active_branch')
        && !(['pi','senpi'].includes(page.agent) && page.view === 'record_stream' && message.role === 'tool'))
        || block.type !== 'tool_result' || typeof block.isError !== 'boolean'))
        throw new LocalUiError('chatInvalidToolError');
    }
    if(message.promptSha256!==undefined) {
      const [block]=message.blocks;
      const digest=page.view==='active_branch'&&digestAgents.includes(page.agent)&&message.role==='user'&&message.blocks.length===1
        &&block.type==='text'&&!block.card&&typeof block.text==='string'&&isPlainReceiptText(block.text)?promptSha256(message.promptSha256):undefined;
      if(digest)message.promptSha256=digest;else delete message.promptSha256;
    }
    if (
      message.usage &&
      (typeof message.usage !== "object" ||
        Object.values(message.usage).some(
          (n) => typeof n === "string"
            ? page.agent !== "antigravity-jsonl" || !/^(0|[1-9][0-9]{0,19})$/.test(n) || BigInt(n) > 18446744073709551615n
            : !Number.isSafeInteger(n) || n < 0,
        ))
    )
      throw new LocalUiError('chatInvalidUsage');
  }
  return page;
}

/** A watch frame's messages go through the paged reader's own validation. */
const parseWatchPage = (page: unknown) => parseTranscript(page);

type Turn = {key: string; prompt?: Message; event?: Message; activity: Message[]; answer?: Message};
const isInlineEvent = (message: Message) => !!message.event && inlineEventKinds.includes(message.event.kind);
const eventIn = (kinds: readonly string[], message: Message) => !!message.event && kinds.includes(message.event.kind);
/** A line that stays between the folds of the turn it happened in. */
const isNoteLine = (message: Message) => isInlineEvent(message) || eventIn(activityEventKinds, message);
/** An assistant message that only says something: the last one of a turn is its answer. */
const isReply = (message?: Message) => message?.role === 'assistant' && message.blocks.length > 0 && message.blocks.every(block => block.type === 'text' || block.type === 'thinking');
/** One block per turn: the prompt, the work in between, and the closing answer. Tool results are not prompts. */
export function groupTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    // A harness event starts the next turn without being the person's prompt.
    const prompt = message.role === 'user' && !message.event && message.blocks.some(block => block.type === 'text' && !block.card && !block.unmapped);
    // A sub-agent's, MCP server's or hook's line belongs to the turn it happened in. After the answer, a hook's line starts a block of its own, so it stays below.
    const harness = !!message.event && (!isNoteLine(message) || (eventIn(activityEventKinds, message) && isReply(turns.at(-1)?.activity.at(-1))));
    if (prompt || harness || !turns.length) turns.push({key: message.id, prompt: prompt ? message : undefined, event: harness ? message : undefined, activity: []});
    if (!prompt && !harness) turns.at(-1)!.activity.push(message);
  }
  for (const turn of turns) {
    if (isReply(turn.activity.at(-1))) turn.answer = turn.activity.pop();
  }
  return turns;
}

/** A turn's work as the runs to fold and, between them, what the agent said: a long autonomous turn stays a readable
 * conversation instead of one "Ran 83 commands" row that only grows as earlier pages load. */
export function foldWork(activity: Message[]): (Message | Message[])[] {
  const parts: (Message | Message[])[] = [];
  for (const message of activity) {
    const said = message.role === 'assistant' && message.blocks.some(block => block.type === 'text' && !block.card && block.text?.trim())
      && message.blocks.every(block => (block.type === 'text' && !block.card) || block.type === 'thinking');
    const run = parts.at(-1);
    const question = message.blocks.some(block => block.card?.kind === 'question');
    // What a sub-agent or a hook said or did, and an MCP server that failed, stay between the folds, where they can be read without opening one.
    // A message that is only unknown parts stays visible instead of hiding in a fold.
    if (said || question || isNoteLine(message) || message.blocks.every(block => block.unmapped)) parts.push(message); else if (Array.isArray(run)) run.push(message); else parts.push([message]);
  }
  return parts;
}

/** The timeline keeps the latest plan in one chip above the composer, so a plan block is not drawn in its turn. */
const isPlanBlock = (block: Block) => block.card?.kind === 'plan';
/** The timeline folds all thinking of a turn into one row, so a thinking block is not drawn in its message. */
const isThinking = (block: Block) => block.type === 'thinking';
const commandTools = new Set(['bash', 'command', 'shell', 'exec_command', 'local_shell', 'run_terminal_cmd']);
const editTools = new Set(['edit', 'multiedit', 'write', 'notebookedit', 'apply_patch', 'str_replace_based_edit_tool']);
/** The folded activity row: what the agent did ("Ran 3 commands · Made 2 edits · 1 failed · 1:12"). */
export function activitySummary(turn: Turn): string {
  const blocks = turn.activity.flatMap(message => message.blocks);
  const uses = blocks.filter(block => block.type === 'tool_use').map(block => block.name?.toLowerCase() ?? '');
  const commands = uses.filter(name => commandTools.has(name)).length, edits = uses.filter(name => editTools.has(name)).length;
  // A call can fail on its use (status) and its result (isError); count it once.
  const failed = new Set(blocks.flatMap((block, index) => block.isError === true || block.status === 'failed' ? [block.id ?? index] : [])).size;
  const parts = [
    commands && t('agentTurnCommands', {count: commands}), edits && t('agentTurnEdits', {count: edits}),
    uses.length - commands - edits && t('agentTurnTools', {count: uses.length - commands - edits}), failed && t('agentTurnFailed', {count: failed}),
  ].filter((part): part is string => !!part);
  if (!parts.length) parts.push(t('agentViewActivity', {count: turn.activity.length}));
  const start = Date.parse((turn.prompt ?? turn.event)?.timestamp ?? ''), end = Date.parse([...turn.activity, turn.answer].map(message => message?.timestamp).filter(Boolean).at(-1) ?? '');
  if (end > start) parts.push(formatCountdown(end - start));
  return parts.join(' · ');
}

// `ended`: the window was read down to the newest message, so the bottom of the view says so.
const NO_HISTORY = {paging: false, older: false, newer: false, ended: false};
const NO_WORK: readonly WorkItem[] = [];
/** The page being read at each end of the window, and the failure that stops reading further there until Retry. */
type Edges = {loading?: 'older' | 'newer'; older?: UiErrorCause; newer?: UiErrorCause};

/** A conversation the Agent view found for its pane from hook reports. */
export type BoundConversation = Readonly<{agent: ConversationAgent; path: string; /** `path` is the companion's opaque reference to the reported conversation, not a host path. */reference?: true; /** OpenCode keeps every session in one database: the id picks the session. */transcriptSessionId?: string; herdr?: {herdrSession:string;paneId:string;terminalId:string}; report?: {sessionId:string;agent:string;paneId?:string;/** Attached server scope of an automatically followed pane. */paneServer?:string}; startup?: {destination:ReturnType<typeof parseTerminalSnapshot>['destination'];reportedAt:string}; /** A direct-exec pane that has reported nothing: its process (a managed Herdr runtime: its pane and terminal) names it, there is no transcript, and only one first prompt is taken. */fresh?: {paneId:string;panePid?:number;terminalId?:string}}>;
/** The records of a records-only adapter for the session a hook reported: read-only, never a conversation the view takes input for. */
export type BoundRecords = Readonly<Omit<BoundConversation, 'agent'> & {agent: RecordsAgent}>;

/** `shown` false keeps an opened reader, its position and the unsent draft while another session view is in front.
 * `bound` opens and follows that conversation without the picker; `timeline` groups messages by turn. */
export default function ChatPanel({ sessionId, onOpenTerminal,reportedHistory,terminalInput,shown=true,bound,timeline=false,onTurnStart,onUsage,onTurnWorking,allowStage=true,onBoundInvalid,onOpenCompanion,onPrompts,submission=0,images=false,onSession,liveState,reading,onReading,modelAction,modelBusy,modelPicker,statusSlot,folder,onChildOpen,childReader=false,rewindPicker,rewindRecovery=false }: { sessionId: string; onOpenTerminal?: () => void;reportedHistory?:ReportedHistorySource;terminalInput?:TerminalInputLabels;shown?:boolean;bound?:BoundConversation|BoundRecords;timeline?:boolean;onTurnStart?:(timestamp?:string)=>void;onUsage?:(usage?:Record<string,number|string>)=>void;onTurnWorking?:(working:boolean)=>void;allowStage?:boolean;onBoundInvalid?:(reason:'changed'|'unavailable')=>void;onOpenCompanion?:()=>void;onPrompts?:(prompts:string[],queued:string[],digests:PromptDigests)=>void;submission?:number;images?:boolean;onSession?:(session?:AgentSessionInfo)=>void;liveState?:LiveState;reading?:Reading;onReading?:(reading:Reading)=>void;modelAction?:()=>void;modelBusy?:boolean;modelPicker?:AgentModelPicker;statusSlot?:HTMLElement|null;folder?:string;/** The top-level reader holds its parent input while a child conversation is visible, and hides it under a workflow. */onChildOpen?:(view?:'conversation'|'workflow')=>void;childReader?:boolean;rewindPicker?:{close:()=>void;draftKey:string};rewindRecovery?:boolean }) {
  useUi();
  const [access]=useState(()=>reportedHistory?.lease ?? captureAccess());
  const invoke=useMemo(()=>bindProtectedInvoke(access),[access]);
  const initialReported=useRef(reportedHistory?.sessionId===sessionId && access.current()?reportedHistory:undefined).current;
  const accessState = useAccessSnapshot();
  const mounted = useRef(true);
  const flight = useRef(false);
  const automaticRequest = useRef(false);
  const pageHidden = useRef(false);
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden');
  const [following, setFollowing] = useState(false);
  const followRef = useRef(false);
  followRef.current = following;
  const [completed, setCompleted] = useState(0);
  const messageList = useRef<HTMLDivElement>(null);
  const atLatestRef = useRef(true);
  const observedListHeight = useRef<number | undefined>(undefined);
  const latestScrollTop = useRef<number | undefined>(undefined);
  const [atLatest, setAtLatest] = useState(true);
  const [agent, setAgent] = useState<string>(bound?.agent ?? "claude");
  const [path, setPath] = useState(bound?.path ?? initialReported?.path ?? "");
  // A records-only adapter has no conversation view: the Agent view shows its records.
  const [view, setView] = useState(bound && !isRecordsAgent(bound.agent) ? "conversation" : "records");
  // A bound conversation (the Agent view) takes the caller's choice; the picker's own checkbox decides otherwise.
  const [pickedImages,setInlineImages]=useState(false);
  // A Herdr conversation is resolved from the agent's own data root, which has no named file to read previews from.
  const inlineImages=bound ? images && !bound.herdr : pickedImages;
  const canIncludeImages = (agent==='claude' && ['records','conversation'].includes(view)) || (agent==='codex' && ['records','conversation'].includes(view)) || (agent==='grok-acp' && view==='records');
  const cacheKey=bound?conversationKey(sessionId,bound,canIncludeImages && inlineImages):undefined;
  const openedCacheKey=useRef<string | undefined>(undefined);
  const [preview,setPreview]=useState<{image:RecordedImage;messageId:string;blockIndex:number;source:string;attempt:number}>();
  const previewAttempt=useRef(0);
  const [previewBusy,setPreviewBusy]=useState(false);
  const updatePreviewBusy=useCallback((value:boolean)=>{if(mounted.current)setPreviewBusy(value);},[]);
  const previewSource=JSON.stringify([sessionId,agent,path,view,inlineImages]);
  // Only reset what is set: a no-op setState from an effect leaves an update pending after every keystroke, and React throws "Maximum update depth exceeded" on the 51st rapid one, losing that character.
  useEffect(()=>{if(preview)setPreview(undefined);},[previewSource]);
  const [discovered, setDiscovered] = useState<
    { path: string; name: string; sessionId?: string }[]
  >([]);
  const [transcriptSessionId, setTranscriptSessionId] = useState(bound?.transcriptSessionId ?? "");
  const [inputOpen,setInputOpen]=useState({generation:0,pending:false});
  /** The terminal input (by key) whose user chose a named stock Herdr pane after the guard proved unavailable. */
  const [stockPane,setStockPane]=useState('');
  const [opened, setOpened] = useState<{
    agent: string;
    path: string;
    view?: string;
    transcriptSessionId?: string;
    checkpointed?: boolean;
    inlineImages?: boolean;
  }>();
  const terminalSource=useMemo<TerminalSource|undefined>(()=>{
    if(!opened || bound?.herdr || (bound && (opened.path!==bound.path || opened.agent!==bound.agent)))return;
    const source={agent:opened.agent,path:opened.path,view:opened.view??'records',inlineImages:!!opened.inlineImages,
      ...(isDatabaseAgent(opened.agent)?{transcriptSessionId:opened.transcriptSessionId}:{})};
    return validTerminalSource(source)?Object.freeze(source):undefined;
  },[opened,bound]);
  const terminalInputKey=JSON.stringify([previewSource,transcriptSessionId]);
  const [messages, setMessages] = useState<Message[]>([]);
  // A receipt tracks the newest verified page/stream, never the older messages added by display paging or the cached view.
  const [receiptWindow,setReceiptWindow]=useState<ReceiptWindow>();
  const [stagedCache, setStagedCache] = useState<string>();
  const pageRead=useRef<{controller:AbortController;cancelled:boolean;edge?:'older'|'newer';wasFollowing:boolean}|undefined>(undefined);
  const [pageProgress,setPageProgress]=useState<number>();
  const [pageRetry,setPageRetry]=useState<{reset:boolean;slice?:WindowRequest;resume:boolean}>();
  const invalidateRead=()=>{request.current++;pageRead.current?.controller.abort();};
  // `paging` is false against a companion that predates whole-session reading: the view keeps the latest window only.
  const [history, setHistory] = useState(NO_HISTORY);
  const messagesRef = useRef(messages); messagesRef.current = messages;
  const historyRef = useRef(history); historyRef.current = history;
  const [edges, setEdges] = useState<Edges>({});
  const selecting = useSelectionIn(messageList);
  const [activity, setActivity] = useState<Activity>();
  const [queued, setQueued] = useState<Queued[]>([]);
  const [work, setWork] = useState<WorkItem[]>();
  const [session, setSession] = useState<AgentSessionInfo>();
  useEffect(() => {onSession?.(session);}, [onSession, session]);
  const answered = useMemo(() => new Set(messages.flatMap(message => message.blocks
    .filter(block => block.id && ((block.type === 'tool_result' && block.isError !== true) || block.status === 'completed'))
    .map(block => block.id!))), [messages]);
  // A single unanswered question may be the dialog that is open. With several calls the transcript
  // does not establish which one owns the terminal, so leave them visible but do not guess an answer target.
  // The Agent view draws a call and its result as one card; a result whose call is not loaded keeps its own block.
  const toolResults = useMemo(() => timeline ? new Map(messages.flatMap(message => message.blocks).filter(block => block.type === 'tool_result' && block.id).map(block => [block.id!, block])) : new Map<string, Block>(), [timeline, messages]);
  // A plan call is drawn as the pinned plan chip, so its result ("Todos have been modified") is not a row of its own either.
  const toolCalls = useMemo(() => new Set(messages.flatMap(message => message.blocks).filter(block => block.type === 'tool_use' && block.id && (!block.card || block.card.kind === 'plan')).map(block => block.id!)), [messages]);
  // A message whose blocks are all results of loaded calls draws nothing of its own; the call's card carries its anchor so search and copy still find it.
  const resultAnchors = useMemo(() => new Map(messages.filter(message => timeline && message.blocks.length > 0 && message.blocks.every(block => block.type === 'tool_result' && block.id && toolCalls.has(block.id))).flatMap(message => message.blocks.map(block => [block.id!, message.id] as const))), [timeline, messages, toolCalls]);
  // A sub-agent's own conversation opens in place of this one; Back restores the reader where it was.
  const [child, setChild] = useState<{path: string; title: string; agent: 'claude' | 'codex'}>();
  // A workflow opens its explorer the same way (by id, so it follows the live list); an agent opened from it returns to it.
  const [explorer, setExplorer] = useState<string>();
  const childOpen=!!child||!!explorer;
  const childView=child?'conversation' as const:explorer?'workflow' as const:undefined;
  useLayoutEffect(()=>{onChildOpen?.(childView);return ()=>onChildOpen?.(undefined);},[childView,onChildOpen]);
  const nativeInput=!childReader&&!childOpen;
  const [closedQuestions,setClosedQuestions]=useState<{source:string;ids:ReadonlySet<string>}>();
  const closedLocally=closedQuestions?.source===cacheKey?closedQuestions?.ids:undefined;
  const closeQuestion=(id:string)=>{if(cacheKey)setClosedQuestions(previous=>({source:cacheKey,ids:new Set([...(previous?.source===cacheKey?previous.ids:[]),id])}));};
  // Once the authoritative result arrives, the local dismissal is no longer needed (including after a rewind).
  useEffect(()=>{
    if(!cacheKey||!closedLocally)return;
    const ids=new Set([...closedLocally].filter(id=>!answered.has(id)&&!toolResults.has(id)));
    if(ids.size!==closedLocally.size)setClosedQuestions(ids.size?{source:cacheKey,ids}:undefined);
  },[cacheKey,closedLocally,answered,toolResults]);
  const unansweredQuestions = useMemo(() => timeline ? messages.flatMap(message => message.blocks).filter(block => block.card?.kind==='question' && block.id && !answered.has(block.id) && !toolResults.has(block.id) && !closedLocally?.has(block.id)) : [], [timeline, messages, answered, toolResults, closedLocally]);
  // A question in an older window may have its answer on a later page. While Codex's daemon card asks it, that card answers.
  const daemonCard = useDockedCard(sessionId, 'codex-daemon');
  const liveQuestions = nativeInput && !history.newer && !daemonCard;
  const pendingQuestion = liveQuestions && unansweredQuestions.length === 1 ? unansweredQuestions[0].id : undefined;
  const hasQuestionCard = liveQuestions && unansweredQuestions.length > 0;
  useEffect(() => {if(childReader)return;publishQuestionCard(sessionId, hasQuestionCard); return () => publishQuestionCard(sessionId, false);}, [sessionId, hasQuestionCard, childReader]);
  const answerer = useDialogAnswerer(sessionId);
  const blockingAnswerer=useBlockingQuestionAnswerer(sessionId);
  const answerScreen = useAnswerScreen(sessionId);
  const dock = useDockSlot(sessionId) && timeline && liveQuestions ? sessionId : undefined;
  const stopper = useTaskStopper(sessionId);
  const previewRetained = preview && messages.some(message=>message.id===preview.messageId && message.blocks[preview.blockIndex]?.imagePreview?.data===preview.image.data);
  useEffect(()=>{if(preview && !previewRetained)setPreview(undefined);},[preview,previewRetained]);
  const [offset, setOffset] = useState(0);
  // The branch the shown records were read from; an undo in the agent changes it.
  const recordsBranch = useRef<string | undefined>(undefined);
  const [checkpoint, setCheckpoint] = useState<string>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiErrorCause>("");
  const [draft, setDraft] = useState("");
  const [attachmentOpen,setAttachmentOpen]=useState(false);
  const chatRoot=useRef<HTMLElement>(null),attachmentButton=useRef<HTMLButtonElement>(null),attachmentBack=useRef<HTMLButtonElement>(null);
  const attachmentReturn=useRef<{session:string}&ScrollPosition|null>(null);
  const [draftHelpOpen,setDraftHelpOpen]=useState(false);
  const draftId=useId(),draftHelpId=useId();
  const currentSession=useRef(sessionId);currentSession.current=sessionId;
  function toggleAttachment(open:boolean) {
    if(open && window.matchMedia?.('(max-width: 600px)').matches) {
      attachmentReturn.current={session:sessionId,...captureScrollPosition(chatRoot.current)};
    }
    setAttachmentOpen(open);
  }
  useLayoutEffect(()=>{
    const saved=attachmentReturn.current;
    if(saved && saved.session!==sessionId){attachmentReturn.current=null;return;}
    if(!saved || !mounted.current || !chatRoot.current?.getClientRects().length || !access.current() || document.hidden || !document.hasFocus() || !window.matchMedia?.('(max-width: 600px)').matches)return;
    const active=document.activeElement;
    if(active!==document.body && active!==attachmentButton.current && active!==attachmentBack.current && !chatRoot.current.contains(active))return;
    if(attachmentOpen) {
      restoreScrollPosition(saved,0);
      attachmentBack.current?.focus({preventScroll:true});
    } else {
      attachmentReturn.current=null;
      if(attachmentButton.current?.isConnected)attachmentButton.current.focus({preventScroll:true});
      restoreScrollPosition(saved);
    }
  },[attachmentOpen,sessionId,access]);
  useEffect(()=>{
    const back=(event:Event)=>{
      if(!attachmentOpen || !access.current() || document.hidden || !document.hasFocus() || !window.matchMedia?.('(max-width: 600px)').matches || !chatRoot.current?.getClientRects().length || document.querySelector('[role="dialog"][aria-modal="true"]'))return;
      event.preventDefault();event.stopImmediatePropagation();toggleAttachment(false);
    };
    const keydown=(event:KeyboardEvent)=>{if(event.key==='Escape')back(event);};
    window.addEventListener('lazysh-workspace-back',back,true);window.addEventListener('keydown',keydown,true);
    return()=>{window.removeEventListener('lazysh-workspace-back',back,true);window.removeEventListener('keydown',keydown,true);};
  },[attachmentOpen,sessionId,access]);
  const draftRevision=useRef(0);
  const [draftStatus, setDraftStatus] = useState<"" | "chatDraftStaged" | "chatAttachmentTooLong">("");
  const composing = useRef(false);
  const draftField = useRef<HTMLTextAreaElement>(null);
  const [compositionActive,setCompositionActive]=useState(false);
  const request = useRef(0);
  // Grok Build's conversation is a recorded display with no Follow of its own; the Agent view still follows it for the pane.
  const conversation = (['claude','opencode','codex','gemini','cline'].includes(opened?.agent??'') || (!!bound && opened?.agent==='grok-acp')) && opened?.view === 'conversation';
  const recorded = opened?.agent === 'grok-acp' && opened.checkpointed === true;
  // Records of a records-only adapter have no stream: the Agent view reads on, from the cursor, every few seconds.
  const recordsBound = !!bound && isRecordsAgent(bound.agent) && opened?.agent === bound.agent;
  const followable = conversation || recorded || recordsBound;
  const reportedMatches=!!initialReported && initialReported.sessionId===sessionId && agent==='claude' && path===initialReported.path;
  const selectedPath=reportedMatches || path===bound?.path?path:path.trim();
  const sourceMatches = !!opened && agent===opened.agent && view===(opened.view??'records') && selectedPath===opened.path && (!isDatabaseAgent(agent) || transcriptSessionId===opened.transcriptSessionId) && (canIncludeImages&&inlineImages)===!!opened.inlineImages;
  const canFollow = followable && sourceMatches;
  const pageScope=bound?.agent==='codex'?JSON.stringify([cacheKey,bound.report?.sessionId,bound.report?.paneId,bound.report?.paneServer]):undefined;
  useLayoutEffect(()=>{if(pageRead.current)invalidateRead();if(pageRetry)setPageRetry(undefined);},[pageScope]);
  useLayoutEffect(()=>{request.current++;},[bound?.startup]);
  useLayoutEffect(() => {
    if (!shown) invalidateRead();
    if (bound && (path !== bound.path || agent !== bound.agent || transcriptSessionId !== (bound.transcriptSessionId ?? ''))) {
      invalidateRead(); setPageRetry(undefined); setFollowing(false); followRef.current = false;
      setPath(bound.path); setAgent(bound.agent); setTranscriptSessionId(bound.transcriptSessionId ?? ''); setOpened(undefined); setReceiptWindow(undefined); setMessages([]); setHistory(NO_HISTORY); setActivity(undefined); setQueued([]); setWork(undefined);
      setOffset(0); setCheckpoint(undefined); setMore(false); setError('');
    }
  }, [shown, bound, path, agent, transcriptSessionId]);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false; invalidateRead();};}, []);
  useEffect(() => {
    if(initialReported && initialReported.sessionId!==sessionId && path===initialReported.path)setPath('');
    setAttachmentOpen(false);setDraftHelpOpen(false);draftRevision.current++;setDraft(''); setDraftStatus(''); composing.current = false;setCompositionActive(false);
    setOpened(undefined); setReceiptWindow(undefined); setMessages([]); setHistory(NO_HISTORY); setActivity(undefined); setQueued([]); setWork(undefined); setOffset(0); setCheckpoint(undefined); setMore(false);
    setFollowing(false); invalidateRead();setPageRetry(undefined);
    return invalidateRead;
  }, [sessionId]);
  // Same rule as the preview reset above: no no-op setState per keystroke of the path field.
  useEffect(() => {if(following)setFollowing(false); followRef.current = false; invalidateRead();if(pageRetry)setPageRetry(undefined);}, [agent,path,view,transcriptSessionId,inlineImages]);
  useEffect(() => {
    if (!access.current()) {setReceiptWindow(undefined);setAttachmentOpen(false);setFollowing(false); followRef.current = false; invalidateRead();setPageRetry(undefined);}
  }, [accessState.epoch,access]);
  useEffect(() => {
    const visibility = () => {
      const current = document.visibilityState !== 'hidden' && !pageHidden.current;
      if (!current && automaticRequest.current) invalidateRead();
      setVisible(current);
    };
    const hide = () => {pageHidden.current = true; visibility();};
    const show = () => {pageHidden.current = false; visibility();};
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',hide); window.addEventListener('pageshow',show);
    return () => {document.removeEventListener('visibilitychange',visibility); window.removeEventListener('pagehide',hide); window.removeEventListener('pageshow',show);};
  }, []);
  function currentRequest(current: number) {
    return mounted.current && access.current() && (!initialReported || initialReported.sessionId===sessionId) && request.current === current;
  }
  function scrollToLatest() {
    atLatestRef.current = true; setAtLatest(true);
    const list = messageList.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
      latestScrollTop.current = list.scrollTop;
    }
  }
  // Away from the newest page (after Jump to start), the newest messages have to be read back first.
  function jumpToLatest() {if (historyRef.current.newer) {scrollTo.current = 'bottom'; void read(true);} else scrollToLatest();}
  useEffect(() => {if (following && atLatestRef.current && !historyRef.current.newer) scrollToLatest();}, [following,messages]);
  // Draft hydration and composer growth can resize the viewport without changing its messages.
  useEffect(() => {
    const list=messageList.current;
    if(!timeline||!following||!shown||!list||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(()=>{if(atLatestRef.current&&!historyRef.current.newer)scrollToLatest();});
    observer.observe(list);
    return ()=>observer.disconnect();
  }, [timeline,following,shown]);
  const autoRead = useRef(() => {});
  autoRead.current = () => {void read(false,true);};
  // A bound conversation streams over one channel while it can; polling only fills in when it cannot.
  // OpenCode's source is its database and the session in it, with no previews to ask for.
  const watchTarget = useMemo<WatchTarget | undefined>(() => bound && !bound.startup && conversation && sourceMatches && ['claude','codex','opencode'].includes(bound.agent) && (bound.agent!=='opencode' || (!!bound.transcriptSessionId && !bound.herdr))
    ? bound.herdr ? {kind:'herdr',agent:bound.agent,agentSessionId:bound.path,...bound.herdr,...(bound.agent==='codex'?{allowLargeHistory:true}:{})} : bound.reference ? {kind:'reference',agent:bound.agent,reference:bound.path,...(inlineImages?{inlineImages:true}:{}),...(bound.agent==='codex'?{allowLargeHistory:true}:{})} : {kind:'path',agent:bound.agent,path:bound.path,...(bound.agent==='opencode'?{transcriptSessionId:bound.transcriptSessionId}:inlineImages?{inlineImages:true}:{}),...(bound.agent==='codex'?{allowLargeHistory:true}:{})} : undefined, [bound,conversation,sourceMatches,inlineImages]);
  const watchRevision = useRef(0);
  const watch = useTranscriptWatch<Message>({enabled:!!watchTarget && following && visible && shown && !!access.current(),sessionId,
    target:watchTarget ?? {kind:'path',agent:'',path:''},lease:access,invoke,parsePage:parseWatchPage,onOp:op=>{
      watchRevision.current++;
      // Activity and the prompt queue belong to the live pane, regardless of the page being read.
      if(op.kind==='replace')setActivity(op.activity);else if(op.activity)setActivity(op.activity.value);
      if(op.kind==='replace'||op.queued!==undefined)setQueued(op.queued??[]);
      if(onPrompts&&cacheKey&&openedCacheKey.current===cacheKey&&watchTarget&&['claude','codex','opencode'].includes(watchTarget.agent)){
        const messages=receiptMessages(op.messages), queued=op.queued&&receiptQueue(op.queued);
        setReceiptWindow(previous=>{
          if(op.kind==='replace')return {key:cacheKey,messages,queued:queued??[]};
          if(previous?.key!==cacheKey)return previous;
          const drops=op.drops??[];
          if(!drops.every((id,index)=>previous.messages[index]?.id===id))return undefined;
          return {key:cacheKey,messages:applyWatchOp(previous.messages.slice(drops.length),{...op,messages},100),queued:queued??previous.queued};
        });
      }
      if(op.kind==='replace')setWork(op.work);else if(op.work)setWork(op.work.value);
      if(op.kind==='replace')setSession(op.session);else if(op.session)setSession(op.session.value);
      // Updating live work and session details does not move the reader to the newest messages.
      if(historyRef.current.newer)return;
      holdPosition();setError('');
      if(historyRef.current.paging && op.kind==='replace'){
        const sameStart=messagesRef.current[0]?.id===op.messages[0]?.id;
        place({kind:'tail'},op.messages,{older:op.truncated ?? historyRef.current.older,newer:false});
        if(sameStart && op.truncated !== undefined)setHistory(previous=>({...previous,older:op.truncated!}));
      }
      else{
        // The window keeps its newest messages; when live ones push the head out, the session no longer starts there.
        const merged=applyWatchOp(messagesRef.current,op,Infinity),dropped=merged.length>WINDOW_CAP;
        messagesRef.current=dropped?merged.slice(-WINDOW_CAP):merged;setMessages(messagesRef.current);
        if(dropped && !historyRef.current.older)setHistory(previous=>({...previous,older:true}));
      }
      if(op.kind==='patch' && op.truncated === true && !historyRef.current.older)setHistory(previous=>({...previous,older:true}));
      setUpdated(Date.now());
    }});
  useEffect(()=>{if(!shown||!visible||watch.state==='stale')setReceiptWindow(undefined);},[shown,visible,watch.state]);
  useEffect(()=>{if(watch.live&&automaticRequest.current&&pageRead.current)invalidateRead();},[watch.live]);
  /** Puts a page into the window of the session that is held, and keeps the turn at the top of the view where it is. */
  function place(request: WindowRequest, page: Message[], more = {older: false, newer: false}, fresh = false) {
    const next = placePage({messages: messagesRef.current, older: historyRef.current.older, newer: historyRef.current.newer}, request, {messages: page, ...more}, fresh);
    // A page read at either end keeps the line being read where it is, also at the bottom of the list.
    if (!fresh) holdPosition(request.kind === 'before' || request.kind === 'after');
    // Content that arrives below the line being read does not make it the latest: following must not jump over it.
    if (request.kind === 'after') {atLatestRef.current = false; setAtLatest(false);}
    if (request.kind === 'start') scrollTo.current = 'top';
    setMessages(next.messages); setHistory({paging: true, older: next.older, newer: next.newer, ended: !next.newer && (request.kind === 'after' || (request.kind === 'before' && historyRef.current.ended))});
  }
  const scrollTo = useRef<'top' | 'bottom' | undefined>(undefined);
  const watchLive=useRef(false);watchLive.current=watch.live;
  // Reading older turns: the turn at the top of the view stays where it is while updates land around it.
  const anchor=useRef<{key:string;top:number}|null>(null);
  function holdPosition(always = false) {
    const list=messageList.current;anchor.current=null;
    if(!list || (atLatestRef.current && !always))return;
    const top=list.getBoundingClientRect().top;
    // A message is the finest anchor: turns regroup when an older page completes the turn at the top.
    for(const child of [...Array.from(list.querySelectorAll('article[data-anchor]')),...Array.from(list.children)]) {
      const box=child.getBoundingClientRect(),key=(child as HTMLElement).dataset.anchor;
      if(key && box.height>0 && box.bottom>top){anchor.current={key,top:box.top-top};return;}
    }
  }
  // The older turns of a staged open mount in a transition, so that commit can come after other updates.
  const revealing=useRef(false);
  const keepPlace=()=>{if(atLatestRef.current)scrollTo.current='bottom';else holdPosition();};
  useLayoutEffect(()=>{
    const held=anchor.current;anchor.current=null;
    const list=messageList.current;
    const element=held && list ? Array.from(list.querySelectorAll('[data-anchor]')).find(child=>(child as HTMLElement).dataset.anchor===held.key) : undefined;
    if(held && list && element)list.scrollTop+=element.getBoundingClientRect().top-list.getBoundingClientRect().top-held.top;
    if(scrollTo.current==='top' && list){scrollTo.current=undefined;atLatestRef.current=false;setAtLatest(false);list.scrollTop=0;}
    else if(scrollTo.current==='bottom' && list && !historyRef.current.newer){scrollTo.current=undefined;scrollToLatest();}
    if(stagedCache===undefined)revealing.current=false;
    else if(revealing.current)keepPlace();
  },[messages,stagedCache]);
  useLayoutEffect(()=>{
    const list=messageList.current;
    if(!timeline || !shown || reading?.search || !list || typeof ResizeObserver==='undefined')return;
    // Restoring the composer can shrink the timeline without changing any messages.
    observedListHeight.current=list.clientHeight;
    const observer=new ResizeObserver(()=>{
      const next=list.clientHeight;
      if(next===observedListHeight.current)return;
      observedListHeight.current=next;
      if(next && atLatestRef.current && !historyRef.current.newer)scrollToLatest();
    });
    observer.observe(list);
    return()=>{observer.disconnect();observedListHeight.current=undefined;};
  },[timeline,shown,reading?.search]);
  const [updated,setUpdated] = useState(Date.now);
  const readSubmission = useRef(submission);
  useEffect(() => {
    if (!following || !canFollow || busy || !visible || !shown || watch.live || history.newer || !access.current()) return;
    // Pages of a long session follow each other at once; once caught up, the host is asked again every few seconds.
    const catchUp = readSubmission.current !== submission;
    const timer = setTimeout(() => {
      readSubmission.current = submission;
      autoRead.current();
    }, catchUp ? 0 : recordsBound ? (more ? 0 : 5000) : 2000);
    return () => clearTimeout(timer);
  }, [following,canFollow,busy,visible,shown,watch.live,history.newer,completed,accessState.epoch,access,recordsBound,more,submission]);
  const lagging = !!watchTarget && following && (watch.state === 'delayed' || watch.state === 'stale');
  const now = useNow(1000, lagging);
  async function discover() {
    if (flight.current || !access.current() || (initialReported && initialReported.sessionId!==sessionId)) return;
    flight.current = true;
    automaticRequest.current = false;
    const current = ++request.current;
    setBusy(true);
    setError("");
    setDiscovered([]);
    try {
      const result = await invoke<{
        schemaVersion: number;
        sessions: { path: string; name: string; sessionId?: string }[];
      }>("agent_transcripts", { sessionId, agent });
      if (
        result?.schemaVersion !== 1 ||
        !Array.isArray(result.sessions) ||
        result.sessions.length > 50 ||
        result.sessions.some(item => !isDiscoveredTranscript(item, 4096))
      )
        throw new LocalUiError('panelInvalidTranscriptList');
      if (currentRequest(current)) setDiscovered(result.sessions);
    } catch (e) {
      if (currentRequest(current)) setError(captureUiError(e));
    } finally {
      flight.current = false;
      automaticRequest.current = false;
      if (mounted.current && access.current()) {setBusy(false); setCompleted(value => value + 1);}
    }
  }
  /** The hook report must still tie this conversation to this pane and this file; a change retires the view. */
  async function checkReport(still: () => boolean) {
    if (!bound?.report) return;
    const report = bound.report;
    try {
      if(bound.startup){
        const [raw,source]=await Promise.all([
          invoke('tmux_chat',{sessionId,action:{kind:'snapshot'}}),
          startupConversationSource(invoke,sessionId),
        ]);
        if(!still())return;
        const snapshot=parseTerminalSnapshot(raw);
        if(JSON.stringify(snapshot.destination)!==JSON.stringify(bound.startup.destination))
          throw new LocalUiError('chatChanged');
        if(!source)throw new LocalUiError('unavailable');
        if(JSON.stringify(source.destination)!==JSON.stringify(bound.startup.destination)
          || source.sessionId!==report.sessionId || source.paneId!==report.paneId || source.reference!==bound.path
          || source.reportedAt!==bound.startup.reportedAt)throw new LocalUiError('chatChanged');
        return;
      }
      // The three reads do not depend on each other: they run together, so the check costs one round trip, not three.
      const [snapshot, reports, source] = await Promise.all([
        // A Zellij pane or a terminal lazysh launched has no tmux destination to compare; the agent report below is its only evidence.
        report.paneId && !zellijPane(report.paneId) && !launchedTerminalPane(report.paneId) ? invoke('tmux_chat', {sessionId, action: {kind: 'snapshot'}}) : undefined,
        invoke('agent_snapshot', {sessionId}),
        // Claude Code and Codex name their transcript file in the reported history; OpenCode is found in its database.
        conversationSource(invoke, sessionId, bound.agent, report.sessionId),
      ]);
      if (!still()) return;
      if (snapshot !== undefined && parseTerminalSnapshot(snapshot).destination.paneId !== report.paneId) throw new LocalUiError('chatChanged');
      const rows = parseSnapshot(reports), matches = rows.filter(row => row.sessionId === report.sessionId);
      if (matches.length !== 1 || matches[0].agent !== report.agent) throw new LocalUiError('chatChanged');
      // Session IDs must stay unique globally, but numeric pane IDs are only unique within a server.
      if (report.paneId && (!onServer(matches[0],report.paneServer) || matches[0].paneId !== report.paneId
        || rows.filter(row => row.paneId === report.paneId && onServer(row,report.paneServer)).length !== 1)) throw new LocalUiError('chatChanged');
      if (!source || source.path !== bound.path || source.transcriptSessionId !== bound.transcriptSessionId || (report.paneId && source.paneId !== undefined && source.paneId !== report.paneId)) throw new LocalUiError('chatChanged');
    } catch (error) {if (still()) onBoundInvalid?.(error instanceof LocalUiError && error.key==='chatChanged'?'changed':'unavailable'); throw error;}
  }
  async function read(reset: boolean, automatic = false, prepare = false, slice?: WindowRequest) {
    if (watchLive.current && !reset && !slice) return;
    if (flight.current || !access.current() || (initialReported && initialReported.sessionId!==sessionId)) return;
    if (automatic && (!followRef.current || !canFollow || pageHidden.current || document.visibilityState === 'hidden' || historyRef.current.newer)) return;
    const source = reset && !slice
      ? {
          agent,
          path: selectedPath,
          ...(prepare ? {checkpointed:true} : {}),
          ...(inlineImages && canIncludeImages ? {inlineImages:true} : {}),
          ...(isDatabaseAgent(agent)
            ? { transcriptSessionId }
            : {}),
          ...(view === "conversation" && ["claude", "grok-acp", "opencode", "codex", "gemini", "cline"].includes(agent) ? { view } : {}),
        }
      : opened;
    if (!source) return;
    if(reset){setPreview(undefined);setInputOpen(value=>({generation:value.generation+1,pending:true}));}
    if (reset && source.agent === 'grok-acp') {setFollowing(false); followRef.current = false;}
    flight.current = true;
    automaticRequest.current = automatic;
    const current = ++request.current;
    const watched = watchRevision.current;
    // Even a stream that has gone down again may have delivered a newer page during report validation.
    const currentPage = () => currentRequest(current) && !pageRead.current?.controller.signal.aborted
      && (reset || slice || (!watchLive.current && watchRevision.current === watched))
      && (!automatic || !historyRef.current.newer);
    // The end this read serves: its spinner shows there, and a failure stops reading further there until Retry.
    const end:'older'|'newer'|undefined = slice?.kind === 'before' ? 'older' : slice?.kind === 'after' ? 'newer' : undefined;
    setBusy(true);
    setError("");
    if (end) setEdges(previous => ({...previous, loading: end, [end]: undefined}));
    else if (reset) setEdges({});
    try {
      const replace = reset || source.view === "conversation";
      const cursor = replace ? 0 : offset;
      const validateReport = () => checkReport(() => currentRequest(current));
      // The first read of a conversation follows the Agent view's own check of the same report, made a moment ago; the check after the read stays.
      if (bound?.report && (opened||bound.startup)) {
        await validateReport();
        if (!currentRequest(current)) return;
      }
      const legacyPage=()=>bound?.herdr && !bound.reference ? invoke("agent_herdr_conversation", {sessionId,target:{agent:bound.agent,agentSessionId:bound.path,...bound.herdr,...(bound.agent==='codex'?{allowLargeHistory:true}:{}),...(slice && windowArguments(slice) ? {window: windowArguments(slice)} : {})}}) : bound?.reference ? invoke("agent_reported_conversation", {
          sessionId, agent:bound.agent, reference:bound.path,
          ...(bound.startup?{startup:true}:{}),
          ...(!replace && source.agent === 'antigravity-jsonl' ? {offset: cursor, checkpoint} : {}),
          ...(source.inlineImages ? {inlineImages:true} : {}),
          ...(source.agent==='codex' && source.view==='conversation'?{allowLargeHistory:true}:{}),
          ...(slice && windowArguments(slice) ? {window: windowArguments(slice)} : {}),
        }) : invoke("agent_transcript", {
          sessionId,
          ...source,
          ...(source.agent==='codex' && source.view==='conversation'?{allowLargeHistory:true}:{}),
          offset: cursor,
          ...(slice && windowArguments(slice) ? {window: windowArguments(slice)} : {}),
          ...(!replace && (source.agent === "antigravity-jsonl" || source.checkpointed) ? { checkpoint } : {}),
        });
      let wirePage:unknown;
      if(source.agent==='codex'&&source.view==='conversation'){
        const target:WatchTarget=bound?.herdr
          ?{kind:'herdr',agent:'codex',agentSessionId:bound.path,...bound.herdr,allowLargeHistory:true}
          :{...(bound?.reference?{kind:'reference',reference:bound.path}:{kind:'path',path:source.path}),agent:'codex',allowLargeHistory:true,...(source.inlineImages?{inlineImages:true}:{})};
        const scan={controller:new AbortController(),cancelled:false,edge:end,wasFollowing:followRef.current};
        pageRead.current=scan;
        setPageRetry(undefined);
        setPageProgress(0);
        const pending=readCodexPage({sessionId,target,window:slice??{kind:'tail'},lease:access,signal:scan.controller.signal,
          onProgress:bytes=>{if(currentRequest(current))setPageProgress(Math.floor(bytes/1048576));}});
        const result=pending instanceof Promise?await pending:pending;
        if(mounted.current)setPageProgress(undefined);
        if(scan.cancelled)throw new LocalUiError('chatTranscriptReadCancelled');
        if(result.kind==='cancelled'||!currentPage())return;
        wirePage=result.kind==='unsupported'?await legacyPage():result.page;
      }else wirePage=await legacyPage();
      const page=parseTranscript(wirePage);
      if (!currentPage()) return;
      if (bound?.report) {
        await validateReport();
        if (!currentPage()) return;
      }
      if (!source.inlineImages && page.messages.some(message=>message.blocks.some(block=>block.imagePreview!==undefined)))
        throw new LocalUiError('chatImageInvalid');
      if (source.checkpointed) validateRecordedPage(page,cursor,replace ? undefined : checkpoint);
      if (source.view === "conversation" && page.view !== "active_branch")
        throw new LocalUiError('chatUpdateCompanion');
      if (source.agent === 'opencode' && source.view === 'conversation' && page.branchId !== source.transcriptSessionId)
        throw new LocalUiError('chatChanged');
      if (
        page.agent !== source.agent ||
        page.nextOffset < cursor ||
        (page.hasMore && page.nextOffset === cursor)
      )
        throw new LocalUiError('chatChanged');
      if (end && page.messages.length) {
        const loaded = new Set(messagesRef.current.map(message => message.id));
        if (page.messages.every(message => loaded.has(message.id))) throw new LocalUiError('chatInvalidResponse');
      }
      if (!currentRequest(current)) return;
      // Records are read on from a cursor, so turns the agent has since undone would stay: start over from the first one.
      const records = source.view !== 'conversation';
      if (records && cursor && page.branchId !== recordsBranch.current) {setOffset(0); setMessages([]); setMore(true); return;}
      if (reset) openedCacheKey.current=cacheKey;
      // A long first read with nothing on screen is staged like a warm open: the newest turn paints before the older ones mount.
      if (reset && !slice && timeline && !messagesRef.current.length && page.messages.length>40) setStagedCache(cacheKey);
      recordsBranch.current = page.branchId;
      setOpened(source);
      if (prepare || (reset && bound)) {setFollowing(true); followRef.current = true;}
      if (reset) {atLatestRef.current = true; setAtLatest(true);}
      setUpdated(Date.now());
      setOffset(page.nextOffset);
      setCheckpoint(page.checkpoint);
      setMore(page.hasMore);
      if (onPrompts&&cacheKey&&replace&&(!slice||slice.kind==='tail'))
        setReceiptWindow(page.view==='active_branch'&&digestAgents.includes(page.agent)&&!page.hasNewer
          ?{key:cacheKey,messages:receiptMessages(page.messages),queued:receiptQueue(page.queued??[])}:undefined);
      if (replace && (!slice || slice.kind === 'tail')) {setActivity(page.activity);setQueued(page.queued ?? []);setWork(page.work);setSession(page.session);}
      // A records page names only the mode its own records changed; the earlier one stays until a page reports another.
      // The goal is the state at the end of the records, so the page that reaches it without one means the goal ended.
      else if (source.view !== 'conversation' && (page.session || !page.hasMore)) setSession(previous => {
        const next = {...previous, ...page.session};
        if (!page.hasMore && !page.session?.goal) delete next.goal;
        return next;
      });
      // An empty page ends that direction even when the host still reports more.
      const exhausted = !!end && page.messages.length === 0;
      if (source.view === 'conversation') place(slice ?? {kind: 'tail'}, page.messages, {older: !exhausted && page.truncated === true, newer: !exhausted && page.hasNewer === true}, reset && !slice);
      else setMessages((previous) => {
        // A first page on another branch replaces what an earlier visit cached.
        const combined = replace || (records && !cursor && page.branchId)
          ? page.messages
          : [...previous, ...page.messages];
        return [
          ...new Map(combined.map((message) => [message.id, message])).values(),
        ].slice(-500);
      });
    } catch (e) {
      if (currentRequest(current)) {
        if(!slice||slice.kind==='tail')setReceiptWindow(undefined);
        // A companion that predates whole-session reading rejects the window flags; what is loaded stays readable.
        const tooLarge = /\bTooLarge\b/.test(errorMessage(e));
        const cause = source.agent === "antigravity-jsonl" && errorMessage(e).includes("TranscriptChanged")
          ? new LocalUiError('chatChanged') : slice && /unexpected argument|unrecognized/i.test(errorMessage(e)) ? new LocalUiError('chatUpdateCompanion')
          : tooLarge ? new LocalUiError(timeline?'agentHistoryTooLarge':'chatTooLarge') : captureUiError(e);
        if (end) {setEdges(previous => ({...previous, [end]: cause})); return;}
        setError(cause);
        if(pageRead.current)setPageRetry({reset,slice,resume:pageRead.current.cancelled&&pageRead.current.wasFollowing});
        if (slice) return;
        // A bound conversation keeps trying through a dropped connection, since the stream or the next poll recovers it
        // and clears the error. A conversation that is no longer this pane's, a host that cannot read it and one that is too large to open stop.
        const permanent = tooLarge || (e instanceof LocalUiError ? ['chatChanged','herdrConversationCompanion','chatUpdateCompanion','agentHistoryTooLarge'].includes(e.key) : (e as {kind?: string} | null)?.kind === 'herdr_target_missing');
        if (!(bound && automatic) || permanent) {setFollowing(false); followRef.current = false;}
      }
    } finally {
      if(pageRead.current){pageRead.current=undefined;if(mounted.current)setPageProgress(undefined);}
      flight.current = false;
      automaticRequest.current = false;
      if (mounted.current && access.current()) {if(reset)setInputOpen(value=>({...value,pending:false}));setBusy(false); setCompleted(value => value + 1);if(end)setEdges(({loading,...rest})=>rest);}
    }
  }
  const cancelPage=()=>{
    if(!pageRead.current)return;
    pageRead.current.cancelled=true;
    if(!pageRead.current.edge){followRef.current=false;setFollowing(false);}
    pageRead.current.controller.abort();
  };
  const readSlice = (slice: WindowRequest) => void read(false, false, false, slice);
  // Next to Jump to latest, so it is within reach from any depth without covering the messages.
  const jumpToStart = opened?.view === 'conversation' && history.older && <button type="button" disabled={busy} onClick={() => readSlice({kind: 'start'})}>{t('chatHistoryJumpStart')}</button>;
  const loadOlder = () => {const first = messagesRef.current[0]; if (first) readSlice({kind: 'before', id: first.id});};
  const loadNewer = () => {const last = messagesRef.current.at(-1); if (last) readSlice({kind: 'after', id: last.id});};
  // A newest page that folds into a few rows does not overflow the list, so no scroll ever asks for the page before it:
  // earlier pages are read until the view is full. One attempt per first message, so a host that cannot page is asked once.
  const filledFrom = useRef<string | undefined>(undefined);
  useEffect(() => {
    const list = messageList.current, first = messages[0]?.id;
    if (!list || !first || busy || stagedCache!==undefined || (opened?.agent==='codex' && edges.older) || !history.older || history.newer || opened?.view !== 'conversation' || filledFrom.current === first) return;
    if (!list.clientHeight || list.scrollHeight > list.clientHeight) return;
    filledFrom.current = first;
    if (atLatestRef.current) scrollTo.current = 'bottom';
    loadOlder();
  }, [messages,busy,edges.older,history.older,history.newer,opened,shown,visible,stagedCache]);
  // Coming back to a conversation read before shows what was last known at once; the host's answer replaces it.
  const [stale,setStale]=useState(false);
  useEffect(()=>{
    const cached=cacheKey?cachedConversation<Message,Activity,Queued[],WorkItem[],AgentSessionInfo>(cacheKey):undefined;
    if(!cached || opened || !access.current() || messagesRef.current.length)return;
    messagesRef.current=[...cached.messages];scrollTo.current='bottom';
    setMessages(messagesRef.current);setHistory({paging:true,older:cached.older,newer:false,ended:false});setSession(cached.session);setStale(true);
    if(timeline && cached.messages.length>4)setStagedCache(cacheKey);
  },[cacheKey,opened,access]);
  useEffect(()=>{if(opened)setStale(false);},[opened]);
  useEffect(()=>{
    if(cacheKey && openedCacheKey.current===cacheKey && opened && sourceMatches && messages.length && !history.newer)rememberConversation(cacheKey,{messages,older:history.older,queued,session});
  },[cacheKey,opened,sourceMatches,messages,history.older,history.newer,queued,session]);
  // A bound conversation opens with this reader, also after a dropped first read; errors wait for Refresh.
  useEffect(() => {if (shown && bound && path===bound.path && !opened && !error) void read(true);}, [shown, bound, path, opened, error, completed]);
  // A conversation view shows what the harness wrote as compact events, not as the person's bubbles.
  const flow = useMemo(() => opened?.view === 'conversation' || timeline ? projectMessages(messages) : messages, [opened?.view, timeline, messages]);
  const turns = useMemo(() => timeline ? groupTurns(flow) : [], [timeline, flow]);
  // On an open, paint the newest complete turn before mounting the older Markdown.
  const staged = stagedCache!==undefined && stagedCache===cacheKey && !reading?.search && turns.length>1;
  useEffect(() => {
    if(!staged){if(stagedCache!==undefined)setStagedCache(undefined);return;}
    let next=0;
    const first=requestAnimationFrame(()=>{next=requestAnimationFrame(()=>{
      if(!mounted.current || !access.current())return;
      revealing.current=true;keepPlace();
      // Sliced by React, so mounting their Markdown does not hold the main thread in one long task.
      startTransition(()=>setStagedCache(undefined));
    });});
    return()=>{cancelAnimationFrame(first);cancelAnimationFrame(next);};
  },[staged,stagedCache]);
  const renderedTurns = staged ? turns.slice(-1) : turns;
  // Only a call of the turn in progress can still be running; an older one with no result recorded just has none.
  const liveCalls = useMemo(() => new Set(!history.newer && (activity === 'working' || activity === 'waiting') ? turns.at(-1)?.activity.flatMap(message => message.blocks).filter(block => block.type === 'tool_use' && block.id).map(block => block.id!) : []), [history.newer, activity, turns]);
  // What the person typed, for the composer's receipts: harness events and tool results are not prompts.
  const promptTexts = useMemo(() => flow.filter(message => message.role === 'user' && !message.event).map(plainPrompt).filter(Boolean), [flow]);
  const digestReady=!!receiptWindow&&receiptWindow.key===cacheKey&&openedCacheKey.current===cacheKey&&sourceMatches&&shown&&visible&&access.current()&&!error&&!history.newer;
  const promptDigests=useMemo(()=>digestReady&&receiptWindow?latestPromptDigests(receiptWindow):noPromptDigests,[digestReady,receiptWindow]);
  useEffect(() => onPrompts?.(promptTexts, queued.map(item=>item.text),promptDigests), [onPrompts, promptTexts, queued,promptDigests]);
  // Count prompts after the chosen one. Claude confirms in its native dock, and Codex returns the draft directly.
  const rewind = useRewind(sessionId, bound?.agent);
  const prompts = useMemo(() => turns.flatMap(turn => turn.prompt ? [turn.prompt] : []), [turns]);
  const pickerOpen=!!rewindPicker;
  const rewindChoices=useMemo(()=>{
    if(!pickerOpen||!promptDigests.latest)return [];
    const ids=new Set(promptDigests.messageIds);
    let first=prompts.length;
    while(first>0&&ids.has(prompts[first-1].id))first--;
    return prompts.slice(first).reverse().map((message,steps)=>({message,text:plainPrompt(message),steps}));
  },[pickerOpen,promptDigests,prompts]);

  const pickerProof=rewindPicker&&nativeInput&&rewind.available&&promptDigests.latest&&!stale&&!composing.current&&rewindChoices.length?JSON.stringify([cacheKey,promptDigests.messageIds]):undefined;
  const currentPickerProof=useRef(pickerProof);currentPickerProof.current=pickerProof;
  const recoverySource=shown&&nativeInput&&bound?.agent==='codex'&&sourceMatches?cacheKey:undefined;
  const currentRecoverySource=useRef(recoverySource);currentRecoverySource.current=recoverySource;
  const rewindHolding=!!recoverySource&&(rewind.busy||!!rewind.note&&['screen','refused','unread','recovery'].includes(rewind.note));
  // Only Codex's partial rewind is held; a Claude refusal leaves its native picker to the dock.
  const rewindAlert=rewind.note&&t(rewindNotes[rewind.note])+(recoverySource&&(rewind.note==='screen'||rewind.note==='refused')?` ${t('agentRewindHeld')}`:'');
  const recoverRewind=async()=>{
    if(!recoverySource)return false;
    const result=await rewind.cancel(rewindRecovery,()=>currentRecoverySource.current===recoverySource&&access.current());
    return result?.ok===true;
  };
  const editFrom = async (message: Message,stillCurrent?:()=>boolean|Promise<boolean>) => {
    const text = plainPrompt(message);
    const steps = stepsBack(prompts, prompts.findIndex(prompt => prompt.id === message.id));
    if (steps < 0 || !text.trim() || composing.current) return;
    const result = await rewind.run(steps, text, stillCurrent);
    if (result?.ok && result.text !== undefined) setDraft(result.text);
    return result;
  };
  const parentView = useRef<{outer: ScrollPosition; list: number} | undefined>(undefined);
  const holdView = () => {parentView.current ??= {outer: captureScrollPosition(chatRoot.current), list: messageList.current?.scrollTop ?? 0};};
  function openChild({childPath, label}: StatusItem) {
    if (!childPath || !access.current()) return;
    holdView();
    // A Claude Code sub-agent's file and a Codex sub-agent's rollout are each read by their parent's own reader.
    setChild({path: childPath, title: label, agent: agent === 'codex' ? 'codex' : 'claude'});
  }
  useLayoutEffect(() => {
    const saved = parentView.current;
    if (child || explorer || !saved) return;
    parentView.current = undefined;
    restoreScrollPosition(saved.outer);
    if (messageList.current) messageList.current.scrollTop = saved.list;
  }, [child, explorer]);
  // Same rule as the preview reset above.
  useEffect(() => {if(child)setChild(undefined); if(explorer)setExplorer(undefined);}, [sessionId, path]);
  // The counters of the latest response go to the caller's details instead of under every answer.
  const latestUsage = useMemo(() => messages.filter(message => message.usage).at(-1)?.usage, [messages]);
  useEffect(() => onUsage?.(latestUsage), [onUsage, latestUsage]);
  const lastTurn = turns.at(-1);
  const progress = useMemo(() => turnProgress([...(lastTurn?.activity ?? []), ...(lastTurn?.answer ? [lastTurn.answer] : [])]), [lastTurn]);
  const olderWatchUnavailable = history.newer && !watch.live;
  const workState = liveState?.state ?? (olderWatchUnavailable ? undefined : activity);
  // The same state the status row shows, minus work that outlived its turn: only a running turn can be interrupted.
  const turnWorking = workState === 'working' && !liveState?.background;
  useEffect(() => {onTurnWorking?.(turnWorking); return () => onTurnWorking?.(false);}, [onTurnWorking, turnWorking]);
  // A turn the transcript already closed is not what a live "working" is running: the row then starts its own clock.
  const turnRunning = !history.newer && (activity === 'working' || activity === 'waiting' || (!activity && !lastTurn?.answer));
  // shortcut: a text-only last message mid-turn also counts as closed, so the clock then restarts at the row instead of the prompt.
  const workSince = turnRunning && !lastTurn?.answer ? (lastTurn?.prompt ?? lastTurn?.event)?.timestamp : undefined;
  // Conversation only hides the folded tool work, so it cannot be searched either.
  const searchable = useMemo(() => reading?.full === false ? turns.flatMap(turn => [turn.event, turn.prompt, turn.answer].filter((message): message is Message => !!message)) : flow, [reading?.full, turns, flow]);
  // The folds that hold a match of the search draw their rows, so the search can open the one it is on.
  const found = useMemo(() => new Set(reading?.search ? matchingIds(searchable, (reading.query ?? '').trim().toLowerCase()) : []), [reading?.search, reading?.query, searchable]);
  const turnStart = turns.at(-1)?.prompt?.timestamp;
  useEffect(() => onTurnStart?.(turnStart), [onTurnStart, turnStart]);
  function stageDraft() {
    if (!allowStage || composing.current || !draft.trim() || draft.length > 65536) return;
    window.dispatchEvent(new CustomEvent("lazysh-prompt-draft", { detail: { sessionId, text: draft } }));
    setDraftStatus("chatDraftStaged");
  }
  const eventLabel = ({kind,text,signIn}: InjectedEvent) => <>{t(({task:'chatEventTask',output:'chatEventOutput',interrupted:'chatEventInterrupted',compacted:'chatEventCompacted',answer:'chatEventAnswer',goal:'chatEventGoal',goalMet:'chatEventGoalMet',planMode:'chatEventPlanMode',planModeExit:'chatEventPlanModeExit',recap:'chatEventRecap',hookFailed:'chatEventHookFailed',hookMessage:'chatEventHookMessage',hookProblem:'chatEventHookProblem',hookStopped:'chatEventHookStopped',hookTimedOut:'chatEventHookTimedOut',hookAllowed:'chatEventHookAllowed',hookDenied:'chatEventHookDenied',skillsLoaded:'chatEventSkillsLoaded',skillsAvailable:'chatEventSkillsAvailable',skillsRestored:'chatEventSkillsRestored',memoryLoaded:'chatEventMemoryLoaded',fileRead:'chatEventFileRead',folderListed:'chatEventFolderListed',fileReferenced:'chatEventFileReferenced',mcpFailed:'chatEventMcpFailed',mcpSignIn:'chatEventMcpSignIn',unmapped:'chatEventUnmapped',subAgentStarted:'chatEventSubAgentStarted',subAgentAsked:'chatEventSubAgentAsked',subAgentSaid:'chatEventSubAgentSaid',subAgentAnswered:'chatEventSubAgentAnswered',subAgentCompleted:'chatEventSubAgentCompleted',subAgentStopped:'chatEventSubAgentStopped',subAgentFailed:'chatEventSubAgentFailed',subAgentWaited:'chatEventSubAgentWaited',subAgentStatus:'chatEventSubAgentStatus'} as const)[kind])}{text && <> · <span>{text}</span></>}{signIn && <> · {t('chatEventMcpSignIn')} · <span>{signIn}</span></>}</>;
  const roleName = (message: Message) => t(({user:"chatRoleUser",assistant:"chatRoleAssistant",tool:"chatRoleTool",record:"chatRoleRecord",event:"chatRoleRecord"} as const)[message.role]);
  // The timeline shows prompt and answer as chat bubbles; the role stays the accessible name.
  const paired = (block: Block) => timeline && !!block.id && block.type === 'tool_result' && toolCalls.has(block.id);
  // A tap shows or hides what a message offers: when it was sent and Copy message. It toggles an attribute on the element, so the timeline does not render again; a selection in progress is left alone.
  const stamp = (event: MouseEvent<HTMLElement>) => { if (window.getSelection()?.isCollapsed !== false && !(event.target as Element).closest('a, button, summary, input, textarea, pre')) event.currentTarget.toggleAttribute('data-stamped'); };
  // Reuse the expensive locale/date formatter for every timestamp in this render, not across language or time-zone changes.
  let stampDates: Intl.DateTimeFormat | undefined;
  const stampTime = (value: number) => (stampDates ??= dateFormatter({dateStyle: 'medium', timeStyle: 'short'})).format(value);
  const renderMessage = (message: Message) => message.event ? (
    <article key={message.id} data-anchor={message.id} data-message-id={message.id} className="chat-message agent-event">
      {message.event.detail
        ? <details><summary>{eventLabel(message.event)}</summary><pre>{message.event.detail}</pre></details>
        : <p>{eventLabel(message.event)}</p>}
    </article>
  ) : (timeline && message.blocks.every(block => isPlanBlock(block) || isThinking(block))) || (message.blocks.length > 0 && message.blocks.every(paired)) ? null : (
    <article key={message.id} data-anchor={message.id} data-message-id={message.id} className={timeline ? `chat-message agent-bubble agent-bubble-${message.role}` : "chat-message"} aria-label={timeline ? roleName(message) : undefined} onClick={timeline && (Number.isFinite(Date.parse(message.timestamp ?? '')) || !!messageMarkdown(message)) ? stamp : undefined}>
      {!timeline && <h4>{roleName(message)}</h4>}
      {message.record && <p>
        {message.record.stepIndex !== undefined ? `${t("chatStep", {index:message.record.stepIndex})} · ` : ""}
        {t("chatRecordMetadata", {source:message.record.source, type:message.record.type, status:message.record.status})}
        {message.record.exitCode !== undefined && ` · ${t("chatExitCode", {code:message.record.exitCode})}`}
        {message.record.errorCode !== undefined && ` · ${t("chatErrorCode", {code:message.record.errorCode})}`}
        {message.record.truncatedFields.length > 0 && ` · ${t("chatTruncation", {fields:message.record.truncatedFields.join(", ")})}`}
      </p>}
      {message.blocks.map((block, index) => {
        if (timeline && (isPlanBlock(block) || isThinking(block))) return null;
        if (paired(block)) return null;
        if (block.unmapped) return <p key={index} className="agent-event">{eventLabel({kind:'unmapped',text:block.unmapped})}</p>;
        if (timeline && block.id && block.type === 'tool_use' && !block.card) return <AgentToolCard key={index} use={block} result={toolResults.get(block.id)} live={liveCalls.has(block.id)} resultMessage={resultAnchors.get(block.id)} folder={folder} />;
        const nativeQuestion=!!block.id && block.id===pendingQuestion && (bound?.agent==='claude' || bound?.agent==='codex');
        const card = block.card && <ChatCard card={block.card} body={block.text} answered={!!block.id && (answered.has(block.id) || toolResults.has(block.id))} inline={timeline} result={block.id ? toolResults.get(block.id)?.text : undefined} onOpenTerminal={onOpenTerminal} nativeQuestion={nativeQuestion} closedLocally={!!block.id&&closedLocally?.has(block.id)} onQuestionClosed={nativeQuestion&&block.id?()=>closeQuestion(block.id!):undefined} blockingAnswerer={nativeQuestion ? blockingAnswerer : undefined} answerer={nativeQuestion ? answerer : undefined} keys={bound?.agent==='codex' ? 'codex' : 'claude'} screen={nativeInput?answerScreen:undefined} dock={dock} />;
        if (timeline && block.card?.kind === 'question') return <Fragment key={JSON.stringify([cacheKey,block.id??index])}>{card}</Fragment>;
        // In the conversation timeline an admitted image is a visible control in the bubble, not a folded row.
        if (timeline && block.imagePreview && opened?.inlineImages) return <button key={index} type="button" className="agent-image" disabled={previewBusy || !access.current() || !sourceMatches} onClick={()=>setPreview({image:block.imagePreview!,messageId:message.id,blockIndex:index,source:previewSource,attempt:++previewAttempt.current})}>{t('agentImageView',{width:formatNumber(block.imagePreview.width),height:formatNumber(block.imagePreview.height)})}</button>;
        const recordedContent=timeline ? block.text?.replace(/view in the host agent terminal$/,t('agentContentUnavailable')) : block.text;
        if(timeline&&block.responseFailure)return <div key={index} className="inline-error" role="status" aria-label={t('agentResponseFailed')}><strong>{t('agentResponseFailed')}</strong><p>{t(block.responseFailure==='authentication'?'agentResponseProviderAuth':block.responseFailure==='provider'?'agentResponseProviderError':'agentContentUnavailable')}</p></div>;
        return block.type === "text" ? (
          <Fragment key={index}>{card ?? (block.recordedAsyncQuestions ? <RecordedAsyncQuestionCard questions={block.recordedAsyncQuestions} /> : block.pasted ? <AgentPasted text={block.text || ""} /> : <ChatRich text={block.text || ""} copy={timeline} agentView={timeline} />)}</Fragment>
        ) : (
          <Fragment key={index}>{card}<details>
            <summary>
              {block.name || t(({text:"chatBlockText",thinking:"chatBlockThinking",tool_use:"chatBlockToolUse",tool_result:"chatBlockToolResult",image:"chatBlockImage"} as const)[block.type])}
              {block.status && ` · ${t("chatToolStatus", {status:block.status, id:block.id!})}`}
              {block.isError === true && ` · ${block.id ? t("chatToolErrorWithId", {id:block.id}) : t("chatToolError")}`}
            </summary>
            <pre>
              {timeline && block.type==='image' && opened?.inlineImages ? t('agentImageOverLimit') : recordedContent || t(timeline?'agentContentUnavailable':'chatViewInTerminal')}
            </pre>
            {block.imagePreview && opened?.inlineImages && <button type="button" disabled={previewBusy || !access.current() || !sourceMatches} onClick={()=>setPreview({image:block.imagePreview!,messageId:message.id,blockIndex:index,source:previewSource,attempt:++previewAttempt.current})}>{t('chatImageView')}</button>}
          </details></Fragment>
        );
      })}
      {timeline && messageMarkdown(message) && <CopyButton text={messageMarkdown(message)} label={t('agentCopyMessage')} />}
      {timeline && nativeInput && rewind.available && prompts.some(prompt => prompt.id === message.id) && <button type="button" className="icon-button agent-copy agent-rewind" aria-label={t('agentRewindEdit')} title={t('agentRewindEdit')} disabled={rewind.busy} onClick={() => void editFrom(message)}><Undo2 size={14} aria-hidden="true"/></button>}
      {timeline && Number.isFinite(Date.parse(message.timestamp ?? '')) && <time className="agent-stamp" dateTime={message.timestamp}>{t('chatMessageTime',{time:stampTime(Date.parse(message.timestamp!))})}</time>}
      {message.usage && !timeline && (
        <small>
          {Object.entries(message.usage)
            .map(([name, count]) => `${name}: ${count}`)
            .join(" · ")}
        </small>
      )}
    </article>
  );
  // Bound to the Agent view, the composer is one row: these tools move beside Stage. A followed conversation needs no Refresh.
  const draftTools = <div className="chat-draft-tools">
    {opened && !(bound && following) && <button type="button" className="icon-button" disabled={busy} aria-label={t(busy?'chatReading':more?'chatNextMessages':'chatRefreshMessages')} title={t(busy?'chatReading':more?'chatNextMessages':'chatRefreshMessages')} onClick={() => void read(false)}><RefreshCw size={18} aria-hidden="true"/></button>}
    <button ref={attachmentButton} type="button" className="icon-button" disabled={!access.current()} aria-expanded={attachmentOpen} aria-label={t(attachmentOpen?'chatCloseAttachment':'chatAddAttachment')} title={t(attachmentOpen?'chatCloseAttachment':'chatAddAttachment')} onClick={()=>toggleAttachment(!attachmentOpen)}>{attachmentOpen?<X size={18} aria-hidden="true"/>:<Paperclip size={18} aria-hidden="true"/>}</button>
    {allowStage && <button type="button" className="icon-button" aria-expanded={draftHelpOpen} aria-controls={draftHelpId} aria-label={t('chatDraftHelp')} title={t('chatDraftHelp')} onClick={()=>setDraftHelpOpen(value=>!value)}><Info size={18} aria-hidden="true"/></button>}
  </div>;
  // A workflow's explorer is a view of this conversation, so its Stop keeps the input binding; a child conversation does not.
  const taskStop = !childReader && !child && !olderWatchUnavailable && agent === 'claude' ? stopper : undefined;
  // The status block sits under the message field when AgentView offers a slot for it.
  // The status panel stays last: a row that appears under its buttons would move them from under a finger already down.
  const status = <>
  {timeline && <AgentWorkingRow state={workState} label={liveState?.label} background={liveState?.background} since={workSince} {...(turnRunning ? progress : {})} />}
  {timeline && bound && <AgentPlanChip messages={flow} />}
  {timeline && bound && <AgentStatusPanel messages={messages} work={work ?? (history.newer ? NO_WORK : undefined)} onOpen={openChild} codexThreads={agent==='codex'} onExplore={item => {holdView(); setExplorer(item.id);}} stop={taskStop}
    modelChip={sourceMatches && !isRecordsAgent(bound.agent) && (session || bound.agent === 'grok-acp') && <AgentModelChip session={session ?? {}} picker={modelPicker} agent={agentNames[bound.agent]} action={modelAction} disabled={modelBusy} />} />}
  </>;
  return (
    <section ref={chatRoot} className="tool-panel chat-panel" hidden={!shown} data-bound={bound ? "" : undefined} data-stale={stale || undefined} data-watch={watchTarget && following ? watch.state : undefined} data-attachment-open={attachmentOpen || undefined} data-child-open={childOpen ? "" : undefined} aria-label={t("chatTitle")}>
      {childReader && <p role="note" className="chat-watch-note">{t('agentStatusChildReadOnly')}</p>}
      {explorer && <AgentWorkflowExplorer work={work ?? []} id={explorer} hidden={!!child} onBack={() => setExplorer(undefined)} onOpen={openChild} stop={taskStop} />}
      {child && <div className="agent-child">
        <header><button type="button" className="subtle-button" onClick={() => setChild(undefined)}><ArrowLeft size={18} aria-hidden="true"/>{t(explorer ? 'agentWorkflowBack' : 'agentStatusBack')}</button><strong title={child.title}>{child.title}</strong></header>
        <ChatPanel sessionId={sessionId} bound={{agent: child.agent, path: child.path}} timeline childReader allowStage={false} folder={folder} />
      </div>}
      {!bound && <>
      <h3>{t("chatTitle")}</h3>
      <p>
        {t("chatExplanation")}
      </p>
      {reportedMatches && access.current() && <p className="security-note">{t('agentsHistoryNotice')}</p>}
      <form
        className="tool-bar"
        onSubmit={(event) => {
          event.preventDefault();
          void read(true);
        }}
      >
        <label>
          {t("chatAgent")}
          <select
            disabled={busy}
            value={agent}
            onChange={(event) => {
              setAgent(event.target.value);setInlineImages(false);
              if (["grok-acp","codex"].includes(event.target.value)) setView("records");
              // A Gemini CLI session has no raw record view, only the conversation.
              if (event.target.value === "gemini") setView("conversation");
              setDiscovered([]);
              setTranscriptSessionId("");
            }}
          >
            {Object.entries(agents).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {["claude", "grok-acp", "opencode", "codex"].includes(agent) && (
          <label>
            {t("chatView")}
            {/* Changing Agent can reset View in code. WebKit then fires no change when the user picks
                the option it last reported, so each agent gets a fresh select. */}
            <select
              key={agent}
              value={view}
              onChange={(event) => setView(event.target.value)}
            >
              <option value="records">{t("chatRecordedMessages")}</option>
              <option value="conversation">{t(agent === "opencode" ? "chatConversation" : "chatLatestBranch")}</option>
            </select>
          </label>
        )}
        <button type="button" disabled={busy || agent === "antigravity-jsonl"} onClick={() => void discover()}>
          {t("chatFind")}
        </button>
        {canIncludeImages && <label><input type="checkbox" checked={inlineImages} onChange={event=>setInlineImages(event.target.checked)} />{t('chatImageInclude')}</label>}
        {agent === "grok-acp" && view !== "conversation" && (
          <p>
            {t("chatGrokExplanation")}
          </p>
        )}
        {agent === "antigravity-jsonl" && <p>
          {t("chatAntigravityExplanation")}
        </p>}
        <label>
          {t("chatPath")}
          <input
            required
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder={t("chatPathHint")}
          />
        </label>
        {isDatabaseAgent(agent) && (
          <label>
            {t("chatSessionId")}
            <input
              required
              maxLength={4096}
              value={transcriptSessionId}
              onChange={(event) => setTranscriptSessionId(event.target.value)}
            />
          </label>
        )}
        <button disabled={busy || !path.trim()} type="submit">
          {t("chatOpen")}
        </button>
      </form>
      {discovered.length > 0 && (
        <label>
          {t("chatRecent")}
          <select
            value=""
            onChange={(event) => {
              const item = discovered[Number(event.target.value)];
              if (item) {
                setPath(item.path);
                setTranscriptSessionId(item.sessionId || "");
              }
            }}
          >
            <option value="">{t("chatSelect")}</option>
            {discovered.map((item, index) => (
              <option
                key={`${item.path}:${item.sessionId || ""}`}
                value={index}
              >
                {item.name} — {item.path}
              </option>
            ))}
          </select>
        </label>
      )}
      {agent === "opencode" && view === "conversation" && <p className="muted">{t("chatOpencodeConversation")}</p>}
      {agent === "grok-acp" && view === "conversation" && <p className="muted">{t("chatGrokConversation")}</p>}
      </>}
      {stale && messages.length > 0 && <p className="chat-watch-note" role="status">{t("chatCachedStale")}</p>}
      {error && (
        <p className="inline-error" role="alert">
          {uiErrorText(error)}
        </p>
      )}
      {error instanceof LocalUiError && error.key === "herdrConversationCompanion" && onOpenCompanion && <button type="button" className="subtle-button" onClick={onOpenCompanion}>{t("companionInstallTitle")}</button>}
      {pageProgress!==undefined && <div className="chat-watch-note"><span role="status">{pageProgress
        ?t('chatTranscriptScanning',{size:formatNumber(pageProgress)}):t('chatReading')}</span>{' '}
        <button type="button" className="subtle-button" onClick={cancelPage}>{t('appCancel')}</button></div>}
      {pageRetry && !busy && error && access.current() && <button type="button" className="subtle-button"
        onClick={()=>{
          void read(pageRetry.reset,false,false,pageRetry.slice);
          if(pageRetry.resume){followRef.current=true;setFollowing(true);}
        }}>{t('chatHistoryRetry')}</button>}
      {bound && busy && !opened && !error && pageProgress===undefined && <p role="status">{t("chatReading")}</p>}
      {rewindPicker && nativeInput && <RewindChooser sessionId={sessionId} picker={rewindPicker}
        available={!!pickerProof} busy={rewind.busy}
        note={rewindAlert} prompts={rewindChoices} onCancel={async()=>{if(!rewind.note||await recoverRewind())rewindPicker.close();}}
        onConfirm={async message=>{const result=await editFrom(message,async()=>!!pickerProof&&await draftIsEmpty(rewindPicker.draftKey)&&currentPickerProof.current===pickerProof);if(result?.ok && result.same)rewindPicker.close();}}/>}
      {!rewindPicker && rewindHolding &&
        <DialogDock sessionId={sessionId} dialog={{id:'codex-rewind-recovery',title:t('agentRewind'),allowStop:false,
          status:rewind.busy?t('agentRewinding'):undefined,alert:rewindAlert,
          actions:[{id:'recover',label:t('agentRewindRecover'),disabled:rewind.busy,onClick:()=>void recoverRewind()}]}}/>}
      {!rewindPicker && rewind.note && !rewindHolding && <p role="alert">{t(rewindNotes[rewind.note])}</p>}
      {opened && !bound && (
        <p>
          <code>{opened.path}</code> ·{" "}
          {opened.view === "conversation"
            ? t("chatBranchLimit")
            : opened.agent === "antigravity-jsonl" ? t("chatStepLimit") : t("chatMessageLimit")}
        </p>
      )}
      {agent === 'grok-acp' && view === 'records' && <button type="button" disabled={busy || !path.trim() || !access.current()} onClick={() => void read(true,false,true)}>
        {t('chatRecordedStart')}
      </button>}
      {followable && !bound && <div className="chat-follow-controls">
        <label><input type="checkbox" disabled={!canFollow || !access.current() || (recorded && busy && !automaticRequest.current)} checked={following} onChange={event => {
          followRef.current = event.target.checked; setFollowing(event.target.checked);
          if (!event.target.checked && automaticRequest.current) invalidateRead();
          if (event.target.checked) setError('');
        }} />{t(recorded ? "chatRecordedFollow" : opened?.agent === 'opencode' ? 'chatOpencodeFollow' : opened?.agent==='codex' ? 'chatCodexFollow' : "chatFollow")}</label>
        <p>{t(recorded ? "chatRecordedExplanation" : "chatFollowExplanation")}</p>
        {following && <p role="status">{visible ? t(recorded ? "chatRecordedFollowing" : "chatFollowing") : t("chatFollowPaused")}</p>}
        {recorded && !following && <p role="status">{t('chatRecordedPaused')}</p>}
        {(!atLatest || history.newer) && <><button onClick={jumpToLatest}>{t("chatJumpLatest")}</button>{jumpToStart}</>}
      </div>}
      {conversation && sourceMatches && !bound && <ChatActivity activity={activity} />}
      {timeline && reading?.search && onReading && <AgentSearch messages={searchable} query={reading.query} list={messageList} onQuery={query => onReading({...reading, query})} onClose={() => onReading({...reading, search: false, query: ''})} />}
      <div ref={messageList} className={`chat-messages${followable ? ' chat-conversation-messages' : ''}`} role={followable ? 'region' : undefined} aria-label={followable ? t(recorded ? 'chatRecordedRegion' : 'chatConversation') : undefined} tabIndex={followable ? 0 : undefined} onScroll={() => {
        const element = messageList.current;
        const jumpedTo = latestScrollTop.current;
        latestScrollTop.current = undefined;
        // A queued event from our own jump can arrive after the composer has resized the list.
        // A resize can clamp the scroll position before the observer sees the new height.
        const resizing = observedListHeight.current !== undefined && element?.clientHeight !== observedListHeight.current;
        if (element && element.scrollTop !== jumpedTo && !(resizing && atLatestRef.current)) {
          const latest = element.scrollHeight - element.clientHeight - element.scrollTop <= 24;
          atLatestRef.current = latest; setAtLatest(latest);
        }
      }}>
        {opened?.view === 'conversation' && <ChatHistoryEdge edge="top" root={messageList} more={history.older && !staged} first={messages.length > 0} busy={busy} loading={edges.loading === 'older'} paused={selecting} error={edges.older} revision={completed} onMore={loadOlder} />}
        {timeline ? renderedTurns.map((turn, index) => <section key={turn.key} data-anchor={turn.key} data-running={turnRunning && index === renderedTurns.length - 1 || undefined} className="agent-turn" aria-label={t('agentViewTurn')}>
          {turn.event && renderMessage(turn.event)}
          {turn.prompt && renderMessage(turn.prompt)}
          <AgentThinking turn={turn} />
          {(()=>{
            // The turn's duration goes on its last folded run.
            const parts = foldWork(turn.activity), timed = parts.filter(Array.isArray).at(-1);
            return parts.map(part => Array.isArray(part) ? <AgentFold key={part[0].id} summary={activitySummary(part === timed ? {...turn, activity: part} : {key: turn.key, activity: part})} reveal={part.some(message => found.has(message.id))}>{() => part.map(renderMessage)}</AgentFold> : renderMessage(part));
          })()}
          {turn.answer && renderMessage(turn.answer)}
        </section>) : flow.map(renderMessage)}
        {timeline && opened && !busy && !error && messages.length === 0 && <div className="agent-empty"><MessageSquare size={32} aria-hidden="true"/><strong>{t('agentEmptyTitle')}</strong><p>{t('agentEmptyHint')}</p></div>}
        {opened?.view === 'conversation' && <ChatHistoryEdge edge="bottom" root={messageList} more={history.newer} end={history.ended} busy={busy} loading={edges.loading === 'newer'} paused={selecting} error={edges.newer} revision={completed} onMore={loadNewer} />}
        {timeline && <AgentQueued queued={queued} />}
      </div>
      {/* Over the end of the timeline, not in its flow: it appears and goes without moving a line. */}
      {bound && (!atLatest || history.newer) && <div className="agent-jump"><div className="agent-jump-box">
        {jumpToStart}
        <button type="button" className="agent-jump-latest" aria-label={t("chatJumpLatest")} title={t("chatJumpLatest")} onClick={jumpToLatest}><ArrowDown size={20} aria-hidden="true"/></button>
      </div></div>}
      {lagging && <p className="chat-watch-note" role="status" data-watch={watch.state}>{history.newer ? t('chatWatchHistoryReconnecting') : now - updated > 6000 ? t('chatWatchStale',{time:formatRelativeTime(updated,now)}) : t('chatWatchDelayed')}</p>}
      {watchTarget && following && watch.state === 'unsupported' && <p className="chat-watch-note" role="status" data-watch="unsupported">{t('chatWatchCompanion')} {onOpenCompanion && <button type="button" className="subtle-button" onClick={onOpenCompanion}>{t('companionInstallTitle')}</button>}</p>}
      {preview && preview.source===previewSource && access.current() && previewRetained && <RecordedImagePreview key={preview.attempt} image={preview.image} access={access} onBusy={updatePreviewBusy} onClose={()=>setPreview(undefined)} />}
      {statusSlot ? createPortal(status, statusSlot) : status}
      {/* A conversation that can neither stage nor send has nothing to compose: no dead input box. */}
      {(!bound || allowStage || terminalInput) && <div className="chat-draft">
        <div className="chat-draft-header">
          <label htmlFor={draftId} className={bound ? "sr-only" : undefined}>{t("chatDraftLabel")}</label>
          {!bound && draftTools}
        </div>
        <p id={draftHelpId} className="chat-draft-help" hidden={!draftHelpOpen}>{t("chatDraftExplanation")}</p>
        {attachmentOpen && access.current() && <div className="chat-attachment-view">
          <button ref={attachmentBack} type="button" className="subtle-button chat-attachment-back" onClick={()=>toggleAttachment(false)}><ArrowLeft size={18} aria-hidden="true"/>{t('navigationBack')}</button>
          <p>{t('chatAttachmentScope')}</p>
          <AttachmentPanel key={sessionId} sessionId={sessionId} onAttach={path=>{
            if(!mounted.current || !access.current() || currentSession.current!==sessionId || composing.current)return;
            const next=draft?`${draft}\n${shellPath(path)}`:shellPath(path);
            if(next.length>65536){setDraftStatus('chatAttachmentTooLong');return;}
            draftRevision.current++;setDraft(next);setDraftStatus('');setAttachmentOpen(false);
          }}/>
        </div>}
        <form className="form-stack chat-composer" aria-label={t("chatDraft")} onSubmit={event => { event.preventDefault(); stageDraft(); }}>
          <textarea ref={draftField} id={draftId} rows={bound ? Math.min(6, draft.split('\n').length) : 4} value={draft} onChange={event => { draftRevision.current++;setDraft(event.target.value); setDraftStatus(""); }} onCompositionStart={() => { composing.current = true;setCompositionActive(true); }} onCompositionEnd={() => { composing.current = false;setCompositionActive(false); }} onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing && !composing.current) { event.preventDefault(); stageDraft(); } }} />
          <div className="chat-draft-commands">{bound && draftTools}{onOpenTerminal && !bound && <button type="button" className="icon-button" aria-label={t("chatOpenTerminal")} title={t("chatOpenTerminal")} onClick={onOpenTerminal}><Terminal size={18} aria-hidden="true"/></button>}{(!bound || draft) && <button type="button" className="icon-button" aria-label={t("chatClearDraft")} title={t("chatClearDraft")} disabled={!draft} onClick={() => { draftRevision.current++;setDraft(""); setDraftStatus(""); }}><Trash2 size={18} aria-hidden="true"/></button>}{allowStage && <button type="submit" className="primary-button chat-stage" disabled={!draft.trim() || draft.length > 65536}>{t("chatStage")}</button>}</div>
          {shown && terminalInput && terminalSource && sourceMatches && !inputOpen.pending && access.current() && (()=>{
            const inputKey=`${terminalInputKey}:${inputOpen.generation}`;
            const common={sessionId,source:terminalSource,access,invoke,draft,draftRevision:draftRevision.current,composing,notes:!bound || draftHelpOpen,
              onSent:(text:string,revision:number)=>{
                if(draftRevision.current===revision){draftRevision.current++;setDraft(current=>current===text?'':current);setDraftStatus('');}
              }};
            return terminalInput.herdrSession && stockPane===inputKey
              ? <ChatHerdrPaneInput key={inputKey} {...common} compositionActive={compositionActive} herdrSession={terminalInput.herdrSession} hostLabel={terminalInput.hostLabel}/>
              : <ChatTerminalInput key={inputKey} {...common} labels={terminalInput} endComposition={()=>endComposition(draftField.current,composing,draft,value=>{draftRevision.current++;setDraft(value);setCompositionActive(false);})} onStockPane={terminalInput.herdrSession?()=>setStockPane(inputKey):undefined}/>;
          })()}
          {allowStage && draft.length > 65536 ? <p role="alert">{t("chatDraftTooLong")}</p> : draftStatus && <p role="status">{t(draftStatus)}</p>}
        </form>
      </div>}
    </section>
  );
}

/** The native picker makes no host requests until an explicit prompt and confirmation. */
function RewindChooser({sessionId,picker,available,busy,note,prompts,onConfirm,onCancel}:{sessionId:string;picker:{close:()=>void;draftKey:string};available:boolean;busy:boolean;note?:string;prompts:readonly {message:Message;text:string;steps:number}[];onConfirm:(message:Message)=>Promise<void>;onCancel:()=>Promise<void>}) {
  const [choice,setChoice]=useState<{id:string;steps:number;text:string}>();
  const [draftHeld,setDraftHeld]=useState(false);
  const chosen=prompts.find(prompt=>prompt.message.id===choice?.id&&prompt.steps===choice.steps&&prompt.text===choice.text);
  const [checking,setChecking]=useState(false);
  const blocked=!available||busy||!!note||checking;
  const confirm=async()=>{
    if(blocked||!chosen?.text.trim())return;
    setChecking(true);
    try {
      const empty=await draftIsEmpty(picker.draftKey);
      setDraftHeld(!empty);
      if(empty)await onConfirm(chosen.message);
    } finally {setChecking(false);}
  };
  return <DialogDock sessionId={sessionId} dialog={{
    id:'codex-rewind-chooser',title:t('agentRewind'),allowStop:false,
    body:[t('agentRewindChoose')],
    options:prompts.filter(prompt=>prompt.text.trim()).map(({message,text,steps})=>({label:text,current:chosen?.message.id===message.id,disabled:blocked,onSelect:()=>{setChoice({id:message.id,steps,text});setDraftHeld(false);}})),
    status:busy?t('agentRewinding'):!available?t('agentRewindUnavailable'):undefined,
    alert:draftHeld?t('agentRewindDraft'):note,
    actions:[{id:'cancel',label:t('appCancel'),disabled:busy||checking,onClick:()=>void onCancel()},{id:'rewind',label:t('agentRewindEdit'),tone:'primary',disabled:blocked||!chosen?.text.trim(),onClick:()=>void confirm()}]
  }}/>;
}
