import {useEffect, useState} from 'react';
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

/** Answers the open AskUserQuestion dialog one page (question) at a time with the keys the terminal takes for it: an option's digit,
 * the Submit row, or the free-text row and the typed answer; then the review page's "Submit answers" when the dialog has one
 * (several questions, or a multi-select). Pages already sent stay above as one line each. The answer is recorded when the agent's transcript shows it. */
export default function QuestionAnswers({questions, answerer, keys = 'claude'}: {questions: readonly Question[]; answerer: DialogAnswerer; keys?: QuestionKeys}) {
  const [index, setIndex] = useState(0);
  const [sent, setSent] = useState<readonly string[]>([]);
  const review = keys === 'claude' && (questions.length > 1 || questions[0].multiple);
  return <div className="chat-question-pages">
    {sent.map((line, page) => <p key={page} className="chat-question-sent">{line}</p>)}
    <QuestionAnswer key={index} question={questions[index]} answerer={answerer} review={review && index === questions.length - 1} typed={keys === 'claude'}
      onSent={line => {if (index < questions.length - 1) {setSent([...sent, `${title(questions[index])} ${line}`]); setIndex(index + 1);}}}
      step={questions.length > 1 ? t('agentQuestionStep', {n: index + 1, m: questions.length}) : undefined}/>
  </div>;
}

function QuestionAnswer({question, answerer, review, typed, onSent, step}: {question: Question; answerer: DialogAnswerer; review: boolean; typed: boolean; onSent: (line: string) => void; step?: string}) {
  const [ready, setReady] = useState(false);
  const [checked, setChecked] = useState<readonly number[]>([]);
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const of = question.options.length;
  // A tap that landed as the card appeared must not answer.
  useEffect(() => {const timer = setTimeout(() => setReady(true), 400); return () => clearTimeout(timer);}, []);
  async function send(steps: readonly (DialogAnswer | 'review')[], line: string) {
    if (state === 'sending' || state === 'sent') return;
    setState('sending');
    for (const step of steps) {
      // The review page needs a moment to draw before its digit means "Submit answers".
      if (step === 'review') await pause(600);
      if (!await answerer(step === 'review' ? {kind: 'select', option: 1, of: 2} : step)) {setState('failed'); return;}
    }
    setState('sent');
    onSent(line);
  }
  const busy = !ready || state === 'sending' || state === 'sent';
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
  </div>;
}
