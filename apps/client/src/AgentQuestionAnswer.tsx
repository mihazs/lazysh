import {useEffect, useRef, useState, type ReactNode} from 'react';
import type {ScreenSource} from './AgentPickerDock';
import {pageBlock, questionPage, readScreen, reviewAnswers, rowsNow, type QuestionPage} from './agentQuestionPage';
import type {DialogAnswer, DialogAnswerer} from './ChatTerminalInput';
import DialogDock, {type DockAction} from './AgentDialogDock';
import {t} from './i18n/core';
import {readInputBox} from './agentInputLift';
import {useComposerControl} from './agentDialogAnswer';
import {nativeDialogStatus,reconnectDialog} from './AgentFormDock';
import CodexBlockingNotesDock from './CodexBlockingNotesDock';
import {codexNotesVisible,readCodexBlockingNotes,type BlockingNotesScreen} from './agentDialogLiftCodexBlocking';

type Question = Readonly<{question: string; header?: string; multiple: boolean; options: readonly Readonly<{label: string; description?: string}>[]}>;
// Claude Code numbers its options with digits and adds "Type something" after them: at most 8 options leave it a digit.
export const answerable = (questions: readonly Question[], keys: QuestionKeys = 'claude') =>
  questions.every(question => question.options.length >= 1 && question.options.length <= 8 && (keys === 'claude' || !question.multiple));
/** Which agent's picker the keys go to. Codex's `request_user_input` takes an option's digit as select-and-submit (checked on 0.172.0 in a
 * real tmux pane): the last question of a batch submits them all, with no review page, no multi-select and no free-text row of its own. */
export type QuestionKeys = 'claude' | 'codex';
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
const title = (question: Question) => question.header ? `${question.header}: ${question.question}` : question.question;

/** The answers an agent recorded for a question call, from its result text: Claude Code writes `User has answered your questions: "Q"="A", ...`
 * and Codex a JSON `{"answers":{"<id>":{"answers":[...]}}}` keyed by the IDs in the call arguments. */
export function givenAnswers(text: string | undefined, questions: readonly Question[], input?: string): readonly Readonly<{question: string; answer: string}>[] | undefined {
  if (!text) return undefined;
  const claude = [...text.matchAll(/"([^"]*)"="([^"]*)"/g)];
  if (claude.length === questions.length && claude.every((pair, index) => pair[1] === questions[index].question)) return claude.map(pair => ({question: pair[1], answer: pair[2]}));
  try {
    const result: {answers?: Record<string, {answers?: unknown}>} | null = JSON.parse(text);
    const answers = result?.answers;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers) || Object.keys(answers).length !== questions.length) return;
    const source: {questions?: unknown} | null = input ? JSON.parse(input) : null;
    const rows: readonly ({id?: unknown; question?: unknown} | null)[] = Array.isArray(source?.questions) ? source.questions : [];
    const ids = rows.map(row => row?.id);
    const keyed = ids.some(id => id !== undefined);
    if (keyed && (ids.length !== questions.length || new Set(ids).size !== ids.length)) return;
    if (!keyed && questions.length !== 1) return;
    const entries = keyed ? ids.map((id, index) =>
      typeof id === 'string' && id.trim() && rows[index]?.question === questions[index].question && Object.hasOwn(answers, id)
        ? answers[id] : undefined) : Object.values(answers);
    const values = entries.map(entry => entry?.answers);
    if (!values.every((value): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string'))) return;
    return values.map((value, index) => ({question: questions[index].question, answer: value.join(', ')}));
  } catch { /* not Codex's output */ }
  return undefined;
}

/** Claude Code's notes to its agent for a question that got no answer, in the person's words. */
function unanswered(text: string) {
  if (text.startsWith('No response after ')) return t('agentQuestionTimedOut');
  if (!text.startsWith("The user doesn't want to proceed with this tool use.")) return;
  const said = /To tell you how to proceed, the user said:\n([\s\S]*?)(?:\n\nNote:|$)/.exec(text)?.[1].trim();
  // "Chat about this" (Claude Code 2.1.326) rejects the call with a note of its own as the reply.
  if (said?.startsWith('The user wants to clarify these questions.')) return t('agentQuestionChatAbout');
  return said ? `${t('agentQuestionDeclined')} ${said.slice(0, 500)}` : t('agentQuestionDeclined');
}

/** What the agent recorded for the question: each answer, with typed ones marked, or the result text as it is. */
export function QuestionReceipt({questions, result, input, pending}: {questions: readonly Question[]; result?: string; input?: string; pending?: 'submitted'|'live'}) {
  if(pending)return <div className="chat-question-receipt"><p>{questions.map(title).join(' · ')}</p><p role="status">{t(pending==='submitted'?'agentQuestionReceiptPending':'agentQuestionWaitingLive')}</p></div>;
  const given = givenAnswers(result, questions, input);
  if (given) return <ul className="chat-question-receipt">{given.map((entry, index) => {
    const labels = questions[index].options.map(option => option.label);
    const typed = !entry.answer.split(', ').every(answer => labels.includes(answer));
    return <li key={index}><span>{title(questions[index])}</span> <strong>{entry.answer}</strong>{typed && <small> · {t('agentQuestionYours')}</small>}</li>;
  })}</ul>;
  const text = result?.trim();
  return <p className="chat-question-receipt">{text ? unanswered(text) ?? text.slice(0, 500) : t('chatQuestionAnswered')}</p>;
}

export function QuestionDockPrompt({questions,dock}: {questions:readonly Question[];dock?:string}) {
  return dock?<p className="chat-question-docked">{questions.map(question=>question.question).join(' · ')} {t('agentDialogDocked')}</p>:null;
}

/** A question without a verified native answer target: the options once, without input authority. */
export function QuestionReadOnly({questions, dock}: {questions: readonly Question[]; dock?: string}) {
  const [only] = questions.length === 1 ? questions : [];
  return <DialogDock sessionId={dock} dialog={{
    id: 'question', title: only ? title(only) : t('chatQuestionTitle'), label: t('chatQuestionTitle'),
    options: only?.options.map(option => ({label: option.label, detail: option.description})),
    children: only ? only.options.length === 0 && <p>{t('chatQuestionFreeform')}</p> : questions.map((question, index) => <fieldset key={index}>
      <legend>{title(question)}</legend>
      {question.options.length > 0 ? <ul className="chat-question-options">{question.options.map((option, optionIndex) => <li key={optionIndex}>
        <strong>{option.label}</strong>{option.description && <small>{option.description}</small>}
      </li>)}</ul> : <p>{t('chatQuestionFreeform')}</p>}
    </fieldset>),
    note: t('agentQuestionReadOnly'),
  }}/>;
}

/** Answers the open question dialog one page (question) at a time with the keys the terminal takes for it: an option's digit,
 * the Submit row, or the free-text row and the typed answer; then the review page's "Submit answers" when the dialog has one
 * (several questions, or a multi-select). Pages already sent stay above as one line each. The answer is recorded when the agent's transcript shows it.
 * With the pane's `screen` the card follows the page the terminal shows (also one the person moved in the terminal), sends nothing to a page it is not on,
 * and stops with a message when a key leaves the terminal on the same page. Without one it counts the pages itself. */
export default function QuestionAnswers({questions, answerer: paneAnswerer, blockingAnswerer: paneBlockingAnswerer, keys = 'claude', screen, dock, onClosed}: {questions: readonly Question[]; answerer?: DialogAnswerer; blockingAnswerer?:DialogAnswerer; keys?: QuestionKeys; screen?: ScreenSource; /** The Agent view session whose dialog dock shows the question in place of the message box. */ dock?: string; onClosed?:()=>void}) {
  const control=useComposerControl(dock??'');
  // The card is gone once its call no longer owns the dialog (a second unanswered call, or its result): an answer's remaining keys stop with it.
  const owns=useRef(true);
  useEffect(()=>{owns.current=true;return()=>{owns.current=false;};},[]);
  const owned=(send?:DialogAnswerer):DialogAnswerer|undefined=>send&&(async answer=>owns.current&&send(answer));
  const answerer=owned(paneAnswerer),blockingAnswerer=owned(paneBlockingAnswerer);
  const available=!!answerer&&!control?.busy;
  const connectionStatus=!answerer?nativeDialogStatus(control,!control?.ready,false):control?.busy?t('agentAsyncQuestionBusy'):undefined;
  const reconnect=reconnectDialog(control);
  const [reading,setReading]=useState<{source:ScreenSource;rows:readonly string[]}>();
  const codexRows=reading?.source===screen?reading?.rows??[]:[];
  const [acceptedOn,setAcceptedOn]=useState<ScreenSource>();
  const [closedOn,setClosedOn]=useState<ScreenSource>();
  const lastBlocking=useRef<BlockingNotesScreen|undefined>(undefined);
  const [index, setIndex] = useState(0);
  const [sent, setSent] = useState<Readonly<Record<number, string>>>({});
  const [review, setReview] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [reviewing, setReviewing] = useState<'idle' | 'sending' | 'failed'>('idle');
  const [moving, setMoving] = useState<'idle' | 'sending' | 'failed' | 'stalled' | 'stale' | 'cancelled'>('idle');
  const [known, setKnown] = useState(false);
  const [listed, setListed] = useState<readonly string[]>([]);
  const flying = useRef(false);
  const hasReview = keys === 'claude' && (questions.length > 1 || questions[0].multiple);
  /** Moves the card to the page the terminal shows; on the review page, to the answers it lists. */
  const show = (page: QuestionPage, rows: readonly string[]) => {
    setReview(page === 'review');
    if (page === 'review') {const next = reviewAnswers(rows); setListed(now => now.join('\n') === next.join('\n') ? now : next);} else setIndex(page);
  };
  useEffect(() => {
    if (!screen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      timer = undefined;
      const rows=rowsNow(screen);
      if(keys==='codex')setReading({source:screen,rows});
      const page = questionPage(keys,rows,questions);
      setKnown(page !== undefined);
      if (page === undefined || flying.current) return;
      show(page, rows);
    };
    follow();
    const subscription = screen.subscribe(() => {timer ??= setTimeout(follow, 150);}, ['output']);
    return () => {subscription.dispose(); clearTimeout(timer);};
  }, [screen, keys, questions]);
  const ordinaryEditor=keys==='codex'&&!!screen&&reading?.source===screen&&
    readInputBox('Codex',reading.rows,undefined,undefined,screen.size?.().columns).box.kind!=='unknown';
  // The transcript can lag the live editor. Only an acknowledged answer from this record can retire its identity.
  useEffect(()=>{
    if(!screen||acceptedOn!==screen||closedOn===screen||!ordinaryEditor)return;
    setClosedOn(screen);onClosed?.();
  },[screen,acceptedOn,closedOn,ordinaryEditor,onClosed]);
  /** Before a key: false (and the card moves to the page the terminal shows) when the terminal is not on `expected`. */
  const onPage = async (expected: QuestionPage) => {
    if (!screen) return expected !== 'review';
    const rows=await readScreen(screen);
    if(keys==='codex'&&codexNotesVisible(rows))return false;
    const page = questionPage(keys, rows, questions);
    // A screen that does not show the card's question (another dialog, or one that cannot be read) takes no key.
    setMoving(page === undefined ? 'stale' : 'idle');
    if (page === expected) return true;
    if (page === undefined) return false;
    show(page, rowsNow(screen));
    return false;
  };
  /** A transition is complete only when the expected page is visible on the live screen. */
  const reached = async (target: QuestionPage, from: QuestionPage) => {
    if (!screen) {if (target === 'review') await pause(600); return true;}
    let page: QuestionPage | undefined = from;
    for (let attempt = 0; attempt < 20 && page !== target; attempt++) {await pause(150); page = questionPage(keys, await readScreen(screen), questions);}
    return page === target;
  };
  const last = index === questions.length - 1;
  const pages = questions.length + (hasReview ? 1 : 0);
  /** Back and Next send the TUI's own arrow, Cancel its Escape, each only while the terminal still shows the page the card is on (checked on the screen read right now, and by the host again). */
  const go = async (key: 'back' | 'next' | 'dismiss') => {
    if (!available || !answerer || !screen || flying.current) return;
    const from: QuestionPage = review ? 'review' : index;
    const target: QuestionPage = key === 'back' ? (review ? questions.length - 1 : index - 1) : key === 'next' ? (last ? 'review' : index + 1) : from;
    setMoving('sending');
    flying.current = true;
    try {
      const rows = await readScreen(screen);
      const block = pageBlock(rows, questions.length === 1 ? questions[0] : undefined);
      const page = questionPage(keys, rows, questions);
      if (!block || page !== from) {
        if (page !== undefined) show(page, rows);
        setMoving('stale');
        return;
      }
      if (!await answerer({kind: key, seen: block})) {setMoving('failed'); return;}
      if (key === 'dismiss') {setMoving('cancelled'); return;}
      if (!await reached(target, from)) {setMoving('stalled'); return;}
      show(target, rowsNow(screen));
      setMoving('idle');
    } finally {flying.current = false;}
  };
  // Both recorded Claude question shapes have an Escape; only the tabbed dialog admits Back and Next.
  const canCancel = known && keys === 'claude', arrows = canCancel && hasReview;
  const blocked = !available || moving === 'sending' || moving === 'cancelled';
  const nav: readonly DockAction[] = canCancel ? [
    ...arrows && (review || index > 0) ? [{id: 'back', label: t('agentQuestionBack'), tone: 'quiet' as const, disabled: blocked, onClick: () => void go('back')}] : [],
    ...arrows && !review && sent[index] ? [{id: 'next', label: t('agentQuestionNext'), tone: 'quiet' as const, disabled: blocked, onClick: () => void go('next')}] : [],
    {id: 'cancel', label: t('agentQuestionCancel'), tone: 'quiet' as const, disabled: blocked, onClick: () => void go('dismiss')},
  ] : [];
  const moved = moving === 'stale' ? t('agentPickerStale') : moving === 'failed' ? t('agentAnswerFailed') : moving === 'stalled' ? t('agentQuestionStalled') : undefined;
  const sentLines = questions.flatMap((question, page) => sent[page] && (review || page < index) ? [sent[page]] : []);
  const matchesBlocking=(block:BlockingNotesScreen)=>{
    if(block.confirmation!==undefined)return questions.length>1&&block.confirmation<questions.length;
    const page=block.page,question=page&&questions[page.number-1];
    return !!question&&page!.total===questions.length&&block.dialog.title===question.question&&
      block.dialog.options.length===question.options.length+1&&question.options.every((option,index)=>block.dialog.options[index].label===option.label&&(!option.description||block.dialog.options[index].detail===option.description.trim().replace(/\s+/g,' ')));
  };
  const blocking=keys==='codex'&&screen?readCodexBlockingNotes(codexRows):undefined;
  const exactBlocking=blocking&&matchesBlocking(blocking)?blocking:undefined;
  if(exactBlocking)lastBlocking.current=exactBlocking;
  const lastBlock=lastBlocking.current;
  const blockingSupported=!!lastBlock&&control?.blockingNotes===true&&(lastBlock.page?.total===1||control.blockingPages===true);
  if(screen&&closedOn===screen)return <QuestionReceipt questions={questions} pending="submitted"/>;
  // A request that arrives after a screen-only answer may have no result yet. Do not dock it on a proven ordinary
  // editor or assume its identity from an earlier answer; keep following the live screen in case a new question opens.
  if(ordinaryEditor)return <QuestionReceipt questions={questions} pending={acceptedOn===screen?'submitted':'live'}/>;
  let content:ReactNode;
  if(keys==='codex'&&screen&&lastBlock&&matchesBlocking(lastBlock)&&(blockingSupported||exactBlocking?.notes||exactBlocking?.confirmation!==undefined))content=<CodexBlockingNotesDock block={exactBlocking} last={lastBlock} screen={screen} dock={dock} answerer={blockingAnswerer} available={blockingSupported&&!!blockingAnswerer&&!control?.busy} noteSupported={blockingSupported} onSubmitted={setAcceptedOn} connectionStatus={blockingAnswerer?(control?.busy?t('agentAsyncQuestionBusy'):undefined):connectionStatus} reconnect={reconnect}/>;
  else if(keys==='codex'&&codexNotesVisible(codexRows))content=<QuestionReadOnly questions={questions} dock={dock}/>;
  else if (review) content=<DialogDock sessionId={dock} dialog={{
    id: 'question', title: t('agentQuestionReview'), label: t('chatQuestionTitle'), progress: pages > 1 ? {page: pages, pages} : undefined,
    // The answers the terminal lists, not only the lines this card sent (an answer given or changed in the terminal shows too).
    body: listed.length ? listed : sentLines,
    status: submitted ? t('agentAnswerSent') : moving === 'cancelled' ? t('agentQuestionCancelled') : connectionStatus, alert: reviewing === 'failed' ? t('agentAnswerFailed') : moved,
    actions: [{id: 'submit', label: t('agentQuestionSubmitAnswers'), tone: 'primary', disabled: blocked || submitted || reviewing === 'sending', onClick: async () => {
      if(blocked||!answerer)return;
      setReviewing('sending');
      setMoving('idle');
      if (!await onPage('review')) {setReviewing('failed'); return;}
      flying.current = true;
      try {if (await answerer({kind: 'select', option: 1, of: 2})) {setSubmitted(true); setReviewing('idle');} else setReviewing('failed');} finally {flying.current = false;}
    }}, ...nav,...reconnect],
  }}/>;
  else {
    const unavailableNotes=!!exactBlocking&&!blockingSupported&&!exactBlocking.notes;
    content=<QuestionAnswer key={index} dock={dock} question={questions[index]} answerer={answerer} available={available} connectionStatus={connectionStatus??(unavailableNotes?t('agentBlockingNotesUnavailable'):undefined)} review={hasReview && last} typed={keys === 'claude'}
    before={() => onPage(index)} fly={on => {flying.current = on;}}
    after={async () => last ? true : await reached(index + 1, index)}
    reviewReady={() => reached('review', index)}
    onSent={line => {setSent({...sent, [index]: `${title(questions[index])} ${line}`}); if (!last) setIndex(index + 1);}}
    progress={pages > 1 ? {page: index + 1, pages} : undefined} sent={sentLines} nav={[...nav,...unavailableNotes?[{id:'notes',label:t('agentBlockingNotesOpen'),disabled:true,onClick:()=>{}}]:[],...reconnect]} note={moved} cancelled={moving === 'cancelled'} blocked={blocked}/>;
  }
  return <><QuestionDockPrompt questions={questions} dock={dock}/>{content}</>;
}

function QuestionAnswer({question, answerer, available, connectionStatus, review, typed, before, fly, after, reviewReady, onSent, progress, sent, dock, nav, note, cancelled, blocked}: {question: Question; answerer?: DialogAnswerer; available:boolean; connectionStatus?:string; review: boolean; typed: boolean;
  before: () => Promise<boolean>; fly: (on: boolean) => void; after: () => Promise<boolean>; reviewReady: () => Promise<boolean>; onSent: (line: string) => void;
  progress?: {page: number; pages: number}; sent: readonly string[]; dock?: string; /** Back, Next and Cancel, which the pages share. */ nav: readonly DockAction[]; /** What the last of them left to say. */ note?: string; cancelled: boolean; blocked: boolean}) {
  const [ready, setReady] = useState(false);
  const [checked, setChecked] = useState<readonly number[]>([]);
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'stalled'>('idle');
  const of = question.options.length;
  // A tap that landed as the card appeared must not answer.
  useEffect(() => {const timer = setTimeout(() => setReady(true), 400); return () => clearTimeout(timer);}, []);
  async function send(steps: readonly (DialogAnswer | 'review')[], line: string) {
    if (blocked || !available || !answerer || state === 'sending' || state === 'sent') return;
    setState('sending');
    fly(true);
    try {
      // The terminal may show another page than this card (moved there, or a key lost): nothing is sent to it, and the card moves to the page it shows.
      if (!await before()) {setState('idle'); return;}
      for (const [sentSteps, step] of steps.entries()) {
        // Every later key needs the same proof as the first: the dialog can be replaced between two of them. The typed line
        // follows its own row's digit at once, and that row's footer differs between Claude Code versions, so it is not re-read.
        if (sentSteps && step !== 'review' && step.kind !== 'type' && !await before()) {setState('stalled'); return;}
        // The review page needs a moment to draw before its digit means "Submit answers".
        if (step === 'review' && !await reviewReady()) {setState('stalled'); return;}
        if (!await answerer(step === 'review' ? {kind: 'select', option: 1, of: 2} : step)) {setState('failed'); return;}
      }
      if (!await after()) {setState('stalled'); return;}
    } finally {fly(false);}
    setState('sent');
    onSent(line);
  }
  const busy = blocked || !ready || state === 'sending' || state === 'sent' || state === 'stalled';
  const tail = review ? ['review' as const] : [];
  const submitChecked = () => void send([...[...checked].sort().map((index): DialogAnswer => ({kind: 'select', option: index + 1, of})), {kind: 'submit', of}, ...tail], [...checked].sort().map(index => question.options[index].label).join(', '));
  return <DialogDock sessionId={dock} dialog={{
    id: 'question', title: title(question), label: t('chatQuestionTitle'), progress, body: sent, multiple: question.multiple,
    options: question.options.map((option, index) => ({label: option.label, detail: option.description, disabled: busy, checked: checked.includes(index),
      onSelect: question.multiple ? () => setChecked(now => now.includes(index) ? now.filter(item => item !== index) : [...now, index]) : () => void send([{kind: 'select', option: index + 1, of}, ...tail], option.label)})),
    other: typed ? {label: t('agentAnswerOther'), submit: t('agentAnswerSendOther'), disabled: busy, onSubmit: text => void send([{kind: 'select', option: of + 1, of: of + 1}, {kind: 'type', text}, ...tail], text)} : undefined,
    actions: [...question.multiple ? [{id: 'submit', label: t('agentAnswerSubmit'), tone: 'primary' as const, disabled: busy || !checked.length, onClick: submitChecked}] : [], ...nav],
    status: state === 'sent' ? t('agentAnswerSent') : cancelled ? t('agentQuestionCancelled') : connectionStatus,
    alert: state === 'failed' ? t('agentAnswerFailed') : state === 'stalled' ? t('agentQuestionStalled') : note,
  }}/>;
}
