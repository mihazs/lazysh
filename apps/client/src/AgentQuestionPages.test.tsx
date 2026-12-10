// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import QuestionAnswers from './AgentQuestionAnswer';
import type {DialogAnswer} from './ChatTerminalInput';
import {dialogScreen, fakeTerminal, runsOn} from './test/agentDialogScreens';

afterEach(cleanup);
const questions = [
  {question: 'Pick a color.', multiple: false, options: [{label: 'Red'}, {label: 'Blue'}]},
  {question: 'Pick a size.', multiple: false, options: [{label: 'Small'}, {label: 'Large'}]},
];
const pages = {first: dialogScreen('claude-2.1.326-question-2-page1'), second: dialogScreen('claude-2.1.326-question-2-page2'), review: dialogScreen('claude-2.1.326-question-2-review')};
/** The terminal's page after each key of a two-question dialog: a digit answers and moves on, Left goes back, Right forward. */
const arrowReply = (keys: readonly DialogAnswer[]) => ({select: pages.second, back: pages.first, next: pages.second} as Record<string, string[]>)[keys.at(-1)!.kind];
/** A card over a terminal that shows `first`; `reply` is what the terminal draws after each key the card sends. */
function card(reply: (sent: readonly DialogAnswer[]) => string[] | undefined) {
  const terminal = fakeTerminal(pages.first);
  const sent: DialogAnswer[] = [];
  const answerer = vi.fn(async (answer: DialogAnswer) => {sent.push(answer); const next = reply(sent); if (next) terminal.set(next); return true;});
  render(<QuestionAnswers questions={questions} answerer={answerer} screen={terminal.terminal}/>);
  return {terminal, sent};
}
const ready = (name: string) => waitFor(() => expect((screen.getByRole('button', {name}) as HTMLButtonElement).disabled).toBe(false));

it('follows the page the terminal shows, also one moved there by the person', async () => {
  const {terminal} = card(() => undefined);
  expect(screen.getByText('1 of 3')).toBeTruthy();
  terminal.set(pages.second);
  await waitFor(() => expect(screen.getByText('2 of 3')).toBeTruthy());
  expect(screen.queryByRole('button', {name: 'Red'})).toBeNull();
  expect(screen.getByRole('button', {name: 'Large'})).toBeTruthy();
});

it('sends nothing to a page the terminal has left, and moves to the page it shows', async () => {
  const {terminal, sent} = card(() => undefined);
  await ready('Red');
  terminal.set(pages.second, false);
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  await waitFor(() => expect(screen.getByText('2 of 3')).toBeTruthy());
  expect(sent).toEqual([]);
});

it('answers page by page, pressing the review page\'s digit only once the terminal shows it', async () => {
  const {sent} = card(keys => keys.length === 1 ? pages.second : keys.length === 2 ? pages.review : undefined);
  await ready('Red');
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  await waitFor(() => expect(screen.getByText('2 of 3')).toBeTruthy());
  await ready('Large');
  fireEvent.click(screen.getByRole('button', {name: 'Large'}));
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent).toEqual([{kind: 'select', option: 1, of: 2}, {kind: 'select', option: 2, of: 2}, {kind: 'select', option: 1, of: 2}]);
});

it('lets the person submit when the terminal is on the review page', async () => {
  const {terminal, sent} = card(() => undefined);
  terminal.set(pages.review);
  await waitFor(() => expect(screen.getByText('Review your answers')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', {name: 'Submit answers'}));
  await waitFor(() => expect(sent).toEqual([{kind: 'select', option: 1, of: 2}]));
});

it('stops with a message, sending nothing more, when a key leaves the terminal on the same page', async () => {
  const {sent} = card(() => undefined);
  await ready('Red');
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  expect((await screen.findByRole('alert', {}, {timeout: 6000})).textContent).toContain('did not move to the next page');
  expect(sent).toEqual([{kind: 'select', option: 1, of: 2}]);
  expect(screen.getByRole('button', {name: 'Blue'})).toHaveProperty('disabled', true);
}, 10000);

/** Three actual Claude Code 2.1.326 pages, captured with local fixture responses. */
/** Red is answered and the card is on page 2 of 3. */
async function answerRed() {
  await ready('Red');
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  await waitFor(() => expect(screen.getByText('2 of 3')).toBeTruthy());
}
const tap = (name: string, page: string) => {fireEvent.click(screen.getByRole('button', {name})); return waitFor(() => expect(screen.getByText(page)).toBeTruthy());};
const three = [...questions, {question: 'Pick a finish.', multiple: false, options: [{label: 'Matte'}, {label: 'Gloss'}]}];
const third = {first: dialogScreen('claude-2.1.326-question-3-page1'), second: dialogScreen('claude-2.1.326-question-3-page2'), third: dialogScreen('claude-2.1.326-question-3-page3')};

it('goes back to the page before, sending the left arrow only with the page block the terminal shows', async () => {
  const {terminal, sent} = card(arrowReply);
  await answerRed();
  fireEvent.click(screen.getByRole('button', {name: 'Back'}));
  await waitFor(() => expect(screen.getByText('1 of 3')).toBeTruthy());
  expect(sent).toHaveLength(2);
  const back = sent[1] as Extract<DialogAnswer, {kind: 'back'}>;
  expect(back.kind).toBe('back');
  expect(back.seen[0]).toContain('Submit');
  expect(runsOn(pages.second, back.seen)).toBe(1);
  expect(runsOn(pages.first, back.seen)).toBe(0);
  expect(screen.getByRole('button', {name: 'Next'})).toBeTruthy();
  expect(terminal).toBeTruthy();
});

it('offers no Back on the first page, and sends nothing when the terminal is on another page', async () => {
  const {terminal, sent} = card(keys => keys.length === 1 ? pages.second : undefined);
  expect(screen.queryByRole('button', {name: 'Back'})).toBeNull();
  await answerRed();
  terminal.set(pages.first, false);
  fireEvent.click(screen.getByRole('button', {name: 'Back'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Nothing was sent');
  expect(sent).toHaveLength(1);
  expect(screen.getByText('1 of 3')).toBeTruthy();
});

it('walks forward again with Next over a page already answered', async () => {
  const {sent} = card(arrowReply);
  await answerRed();
  await tap('Back', '1 of 3');
  await tap('Next', '2 of 3');
  expect(sent.map(key => key.kind)).toEqual(['select', 'back', 'next']);
});

it('stops with a message when the arrow leaves the terminal on the same page', async () => {
  const {sent} = card(keys => keys.length === 1 ? pages.second : undefined);
  await answerRed();
  fireEvent.click(screen.getByRole('button', {name: 'Back'}));
  expect((await screen.findByRole('alert', {}, {timeout: 6000})).textContent).toContain('did not move to the next page');
  expect(sent.map(key => key.kind)).toEqual(['select', 'back']);
}, 10000);

it('cancels the question with a guarded Escape, once', async () => {
  const {sent} = card(() => undefined);
  fireEvent.click(screen.getByRole('button', {name: 'Cancel the question'}));
  await waitFor(() => expect(screen.getByText(/Cancel sent to the terminal/)).toBeTruthy());
  expect(sent).toHaveLength(1);
  expect(sent[0].kind).toBe('dismiss');
  expect(runsOn(pages.first, (sent[0] as Extract<DialogAnswer, {kind: 'dismiss'}>).seen)).toBe(1);
  expect((screen.getByRole('button', {name: 'Cancel the question'}) as HTMLButtonElement).disabled).toBe(true);
});

it('lists the answers the review page shows, and goes back from it to the last question', async () => {
  const {terminal, sent} = card(keys => keys[0].kind === 'back' ? pages.second : undefined);
  terminal.set(pages.review);
  await waitFor(() => expect(screen.getByText('Review your answers')).toBeTruthy());
  expect(screen.getByText('Pick a color. → Red')).toBeTruthy();
  expect(screen.getByText('Pick a size. → Large')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Back'}));
  await waitFor(() => expect(screen.getByText('2 of 3')).toBeTruthy());
  expect(sent.map(key => key.kind)).toEqual(['back']);
});

it('steps back through a three-question dialog page by page', async () => {
  const terminal = fakeTerminal(third.third);
  const sent: DialogAnswer[] = [];
  const order = [third.third, third.second, third.first];
  const answerer = vi.fn(async (answer: DialogAnswer) => {sent.push(answer); terminal.set(order[sent.length]); return true;});
  render(<QuestionAnswers questions={three} answerer={answerer} screen={terminal.terminal}/>);
  await waitFor(() => expect(screen.getByText('3 of 4')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', {name: 'Back'}));
  await waitFor(() => expect(screen.getByText('2 of 4')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', {name: 'Back'}));
  await waitFor(() => expect(screen.getByText('1 of 4')).toBeTruthy());
  expect(sent.map(key => key.kind)).toEqual(['back', 'back']);
  expect(screen.queryByRole('button', {name: 'Back'})).toBeNull();
});


it('cancels a recorded single-question dialog with its exact guarded Escape and no Back or Next', async () => {
  const rows=dialogScreen('ask-single'), terminal=fakeTerminal(rows), sent:DialogAnswer[]=[];
  const answerer=vi.fn(async (answer:DialogAnswer)=>{sent.push(answer);return true;});
  render(<QuestionAnswers questions={[{...questions[0],question:'Which color do you want to pick?',header:'Color'}]} answerer={answerer} screen={terminal.terminal}/>);
  expect(screen.queryByRole('button',{name:'Back'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Next'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Cancel the question'}));
  await waitFor(()=>expect(sent).toHaveLength(1));
  expect(sent[0].kind).toBe('dismiss');
  expect(runsOn(rows,(sent[0] as Extract<DialogAnswer,{kind:'dismiss'}>).seen)).toBe(1);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Cancel the question'})).toHaveProperty('disabled',true));
  expect(screen.getByRole('button',{name:'Red'})).toHaveProperty('disabled',true);
  fireEvent.click(screen.getByRole('button',{name:'Red'}));expect(sent).toHaveLength(1);
});

it('sends no single-page cancel when the live question changed after the card was drawn', async () => {
  const rows=dialogScreen('ask-single'), terminal=fakeTerminal(rows);
  const answerer=vi.fn(async (_answer:DialogAnswer)=>true);
  render(<QuestionAnswers questions={[{...questions[0],question:'Which color do you want to pick?',header:'Color'}]} answerer={answerer} screen={terminal.terminal}/>);
  terminal.set(rows.map(row=>row.replace('Which color do you want to pick?','A different question?')),false);
  fireEvent.click(screen.getByRole('button',{name:'Cancel the question'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Nothing was sent');
  expect(answerer).not.toHaveBeenCalled();
});
