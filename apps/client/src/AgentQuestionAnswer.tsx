import {useEffect, useRef, useState} from 'react';
import type {ScreenSource} from './AgentPickerDock';
import {questionPage, readScreen, rowsNow, type QuestionPage} from './agentQuestionPage';
import type {DialogAnswer, DialogAnswerer} from './ChatTerminalInput';
import {t} from './i18n/core';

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
 * and Codex a JSON `{"answers":{"<id>":{"answers":[...]}}}`. Undefined when the text is not one of those or does not match the questions one to one. */
export function givenAnswers(text: string | undefined, questions: readonly Question[]): readonly Readonly<{question: string; answer: string}>[] | undefined {
  if (!text) return undefined;
  const claude = [...text.matchAll(/"([^"]*)"="([^"]*)"/g)];
  if (claude.length === questions.length && claude.every((pair, index) => pair[1] === questions[index].question)) return claude.map(pair => ({question: pair[1], answer: pair[2]}));
  try {
    const answers = Object.values((JSON.parse(text) as {answers: Record<string, {answers: string[]}>}).answers);
    if (answers.length === questions.length) return answers.map((entry, index) => ({question: questions[index].question, answer: entry.answers.join(', ')}));
  } catch { /* not Codex's output */ }
  return undefined;
}

/** What the agent recorded for the question: each answer, with typed ones marked, or the result text as it is. */
export function QuestionReceipt({questions, result}: {questions: readonly Question[]; result?: string}) {
  const given = givenAnswers(result, questions);
  if (given) return <ul className="chat-question-receipt">{given.map((entry, index) => {
    const labels = questions[index].options.map(option => option.label);
    const typed = !entry.answer.split(', ').every(answer => labels.includes(answer));
    return <li key={index}><span>{title(questions[index])}</span> <strong>{entry.answer}</strong>{typed && <small> · {t('agentQuestionYours')}</small>}</li>;
  })}</ul>;
  return <p className="chat-question-receipt">{result?.trim() ? result.trim().slice(0, 500) : t('chatQuestionAnswered')}</p>;
}

/** A question the card cannot answer: its options once, and the way to the terminal. */
export function QuestionReadOnly({questions, onOpenTerminal}: {questions: readonly Question[]; onOpenTerminal?: () => void}) {
  return <>
    {questions.map((question, index) => <fieldset key={index}>
      <legend>{title(question)}</legend>
      {question.options.length > 0 ? <ul className="chat-question-options">{question.options.map((option, optionIndex) => <li key={optionIndex}>
        <strong>{option.label}</strong>{option.description && <small>{option.description}</small>}
      </li>)}</ul> : <p>{t('chatQuestionFreeform')}</p>}
    </fieldset>)}
    <p role="note">{t('agentQuestionReadOnly')}</p>
    {onOpenTerminal && <button type="button" className="chat-question-terminal" onClick={onOpenTerminal}>{t('agentViewShowTerminal')}</button>}
  </>;
}

/** Answers the open question dialog one page (question) at a time with the keys the terminal takes for it: an option's digit,
 * the Submit row, or the free-text row and the typed answer; then the review page's "Submit answers" when the dialog has one
 * (several questions, or a multi-select). Pages already sent stay above as one line each. The answer is recorded when the agent's transcript shows it.
 * With the pane's `screen` the card follows the page the terminal shows (also one the person moved in the terminal), sends nothing to a page it is not on,
 * and stops with a message when a key leaves the terminal on the same page. Without one it counts the pages itself. */
export default function QuestionAnswers({questions, answerer, keys = 'claude', screen}: {questions: readonly Question[]; answerer: DialogAnswerer; keys?: QuestionKeys; screen?: ScreenSource}) {
  const [index, setIndex] = useState(0);
  const [sent, setSent] = useState<Readonly<Record<number, string>>>({});
  const [review, setReview] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const flying = useRef(false);
  const hasReview = keys === 'claude' && (questions.length > 1 || questions[0].multiple);
  const pageNow = () => screen ? questionPage(keys, rowsNow(screen), questions) : undefined;
  useEffect(() => {
    if (!screen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      timer = undefined;
      const page = pageNow();
      if (page === undefined || flying.current) return;
      setReview(page === 'review');
      if (page !== 'review') setIndex(page);
    };
    follow();
    const subscription = screen.subscribe(() => {timer ??= setTimeout(follow, 150);}, ['output']);
    return () => {subscription.dispose(); clearTimeout(timer);};
  }, [screen, keys, questions]);
  /** Before a key: false (and the card moves to the page the terminal shows) when the terminal is not on `expected`. */
  const onPage = async (expected: QuestionPage) => {
    if (!screen) return true;
    const page = questionPage(keys, await readScreen(screen), questions);
    if (page === undefined || page === expected) return true;
    setReview(page === 'review');
    if (page !== 'review') setIndex(page);
    return false;
  };
  /** After a key: whether the terminal reached `target`. A screen that shows no page is not a refusal, since nothing was read from it. */
  const reached = async (target: QuestionPage, from: QuestionPage) => {
    if (!screen) {if (target === 'review') await pause(600); return true;}
    let page: QuestionPage | undefined = from;
    for (let attempt = 0; attempt < 20 && page !== target; attempt++) {await pause(150); page = questionPage(keys, await readScreen(screen), questions);}
    return page === target || page === undefined;
  };
  const last = index === questions.length - 1;
  if (review) return <div className="chat-question-pages">
    {questions.map((question, page) => sent[page] && <p key={page} className="chat-question-sent">{sent[page]}</p>)}
    <div className="chat-question-answer">
      <p className="chat-question-step">{t('agentQuestionReview')}</p>
      <ReviewSubmit disabled={submitted} onSubmit={async () => {
        if (!await onPage('review')) return false;
        flying.current = true;
        try {if (!await answerer({kind: 'select', option: 1, of: 2})) return false; setSubmitted(true); return true;} finally {flying.current = false;}
      }}/>
    </div>
  </div>;
  return <div className="chat-question-pages">
    {questions.map((question, page) => page < index && sent[page] && <p key={page} className="chat-question-sent">{sent[page]}</p>)}
    <QuestionAnswer key={index} question={questions[index]} answerer={answerer} review={hasReview && last} typed={keys === 'claude'}
      before={() => onPage(index)} fly={on => {flying.current = on;}}
      after={async () => last ? true : await reached(index + 1, index)}
      reviewReady={() => reached('review', index)}
      onSent={line => {setSent({...sent, [index]: `${title(questions[index])} ${line}`}); if (!last) setIndex(index + 1);}}
      step={questions.length > 1 ? t('agentQuestionStep', {n: index + 1, m: questions.length}) : undefined}/>
  </div>;
}

function ReviewSubmit({disabled, onSubmit}: {disabled: boolean; onSubmit: () => Promise<boolean>}) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>(disabled ? 'sent' : 'idle');
  return <>
    <button type="button" className="chat-question-submit" disabled={state === 'sending' || state === 'sent'}
      onClick={() => {setState('sending'); void onSubmit().then(ok => setState(ok ? 'sent' : 'failed'));}}>{t('agentQuestionSubmitAnswers')}</button>
    {state === 'sent' && <p role="status">{t('agentAnswerSent')}</p>}
    {state === 'failed' && <p role="alert">{t('agentAnswerFailed')}</p>}
  </>;
}

function QuestionAnswer({question, answerer, review, typed, before, fly, after, reviewReady, onSent, step}: {question: Question; answerer: DialogAnswerer; review: boolean; typed: boolean;
  before: () => Promise<boolean>; fly: (on: boolean) => void; after: () => Promise<boolean>; reviewReady: () => Promise<boolean>; onSent: (line: string) => void; step?: string}) {
  const [ready, setReady] = useState(false);
  const [checked, setChecked] = useState<readonly number[]>([]);
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed' | 'stalled'>('idle');
  const of = question.options.length;
  // A tap that landed as the card appeared must not answer.
  useEffect(() => {const timer = setTimeout(() => setReady(true), 400); return () => clearTimeout(timer);}, []);
  async function send(steps: readonly (DialogAnswer | 'review')[], line: string) {
    if (state === 'sending' || state === 'sent') return;
    setState('sending');
    fly(true);
    try {
      // The terminal may show another page than this card (moved there, or a key lost): nothing is sent to it, and the card moves to the page it shows.
      if (!await before()) {setState('idle'); return;}
      for (const step of steps) {
        // The review page needs a moment to draw before its digit means "Submit answers".
        if (step === 'review' && !await reviewReady()) {setState('stalled'); return;}
        if (!await answerer(step === 'review' ? {kind: 'select', option: 1, of: 2} : step)) {setState('failed'); return;}
      }
      if (!await after()) {setState('stalled'); return;}
    } finally {fly(false);}
    setState('sent');
    onSent(line);
  }
  const busy = !ready || state === 'sending' || state === 'sent' || state === 'stalled';
  const tail = review ? ['review' as const] : [];
  return <div className="chat-question-answer">
    {step && <p className="chat-question-step">{step}</p>}
    <fieldset>
      <legend>{title(question)}</legend>
      <div className="chat-question-choices">{question.options.map((option, index) => {
        const label = <><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</>;
        return question.multiple
          ? <label key={index} className="chat-question-choice"><input type="checkbox" aria-label={option.label} disabled={busy} checked={checked.includes(index)} onChange={event => setChecked(event.target.checked ? [...checked, index] : checked.filter(item => item !== index))}/>{label}</label>
          : <button type="button" key={index} className="chat-question-choice" aria-label={option.label} disabled={busy} onClick={() => void send([{kind: 'select', option: index + 1, of}, ...tail], option.label)}>{label}</button>;
      })}</div>
      {question.multiple && <button type="button" className="chat-question-submit" disabled={busy || !checked.length}
        onClick={() => void send([...[...checked].sort().map((index): DialogAnswer => ({kind: 'select', option: index + 1, of})), {kind: 'submit', of}, ...tail], [...checked].sort().map(index => question.options[index].label).join(', '))}>{t('agentAnswerSubmit')}</button>}
    </fieldset>
    {typed && <form className="chat-question-other" onSubmit={event => {event.preventDefault(); if (!busy && text.trim()) void send([{kind: 'select', option: of + 1, of: of + 1}, {kind: 'type', text: text.trim()}, ...tail], text.trim());}}>
      <input type="text" aria-label={t('agentAnswerOther')} maxLength={1000} disabled={busy} value={text} onChange={event => setText(event.target.value)}
        onFocus={event => event.currentTarget.scrollIntoView?.({block: 'nearest'})}/>
      <button type="submit" disabled={busy || !text.trim()}>{t('agentAnswerSendOther')}</button>
    </form>}
    {state === 'sent' && <p role="status">{t('agentAnswerSent')}</p>}
    {state === 'failed' && <p role="alert">{t('agentAnswerFailed')}</p>}
    {state === 'stalled' && <p role="alert">{t('agentQuestionStalled')}</p>}
  </div>;
}
