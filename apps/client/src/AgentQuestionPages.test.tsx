// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import QuestionAnswers from './AgentQuestionAnswer';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import {ChatCard,type Card} from './ChatInteraction';
import {publishComposerControl} from './agentDialogAnswer';
import {dialogScreen, fakeTerminal, runsOn} from './test/agentDialogScreens';
import {pageBlock, questionPage, reviewAnswers} from './agentQuestionPage';
import {liftDialog} from './agentDialogLift';

afterEach(()=>{act(()=>publishComposerControl('question-owned',undefined));cleanup();});
const questions = [
  {question: 'Pick a color.', multiple: false, options: [{label: 'Red'}, {label: 'Blue'}]},
  {question: 'Pick a size.', multiple: false, options: [{label: 'Small'}, {label: 'Large'}]},
];
const pages = {first: dialogScreen('claude-2.1.326-question-2-page1'), second: dialogScreen('claude-2.1.326-question-2-page2'), review: dialogScreen('claude-2.1.326-question-2-review')};
/** The terminal's page after each key of a two-question dialog: a digit answers and moves on, Left goes back, Right forward. */
const arrowReply = (keys: readonly DialogAnswer[]) => ({select: pages.second, back: pages.first, next: pages.second} as Record<string, string[]>)[keys.at(-1)!.kind];
/** A card over a terminal that shows `first`; `reply` is what the terminal draws after each key the card sends. */
function card(reply: (sent: readonly DialogAnswer[]) => string[] | undefined, initial = pages.first) {
  const terminal = fakeTerminal(initial);
  const sent: DialogAnswer[] = [];
  const answerer = vi.fn(async (answer: DialogAnswer) => {sent.push(answer); const next = reply(sent); if (next) terminal.set(next); return true;});
  render(<QuestionAnswers questions={questions} answerer={answerer} screen={terminal.terminal}/>);
  return {terminal, sent};
}
const ready = (name: string) => waitFor(() => expect((screen.getByRole('button', {name}) as HTMLButtonElement).disabled).toBe(false));

it('keeps a single native question draft through binding loss and reconnect without replay',async()=>{
  const recorded:Card={kind:'question',questions:[questions[0]]};
  const answer=vi.fn(async()=>true),retry=vi.fn(),rebind=vi.fn(),onOpenTerminal=vi.fn();
  const control:TerminalControl={ready:true,busy:false,failed:false,send:vi.fn(),stop:vi.fn(),retry,rebind,answer,cycleMode:vi.fn(async()=>undefined)};
  const props={card:recorded,inline:true,nativeQuestion:true,dock:'question-owned',onOpenTerminal};
  act(()=>publishComposerControl('question-owned',control));
  const view=render(<ChatCard {...props} answerer={answer}/>);
  await ready('Red');
  const field=screen.getByRole('textbox',{name:'Or type your own answer'}) as HTMLInputElement;
  fireEvent.change(field,{target:{value:'Teal'}});
  act(()=>publishComposerControl('question-owned',{...control,busy:true}));
  expect(field.disabled).toBe(true);
  act(()=>publishComposerControl('question-owned',{...control,ready:false,failed:true}));
  view.rerender(<ChatCard {...props}/>);
  expect(screen.getByRole('textbox',{name:'Or type your own answer'})).toBe(field);
  expect(field.disabled).toBe(true);expect(field.value).toBe('Teal');
  fireEvent.click(screen.getByRole('button',{name:'Reconnect dialog controls'}));
  expect(rebind).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();expect(answer).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();expect(onOpenTerminal).not.toHaveBeenCalled();
  act(()=>publishComposerControl('question-owned',control));view.rerender(<ChatCard {...props} answerer={answer}/>);
  await ready('Red');expect(field.value).toBe('Teal');expect(field.disabled).toBe(false);
});

it('preserves selected checkboxes when a single supported call loses its answerer',async()=>{
  const recorded:Card={kind:'question',questions:[{...questions[0],multiple:true}]};
  const answer=vi.fn(async()=>true);
  const props={card:recorded,inline:true,nativeQuestion:true};
  const view=render(<ChatCard {...props} answerer={answer}/>);
  const checked=screen.getByRole('checkbox',{name:'Red'}) as HTMLInputElement;
  await waitFor(()=>expect(checked.disabled).toBe(false));fireEvent.click(checked);expect(checked.checked).toBe(true);
  view.rerender(<ChatCard {...props}/>);
  expect(screen.getByRole('checkbox',{name:'Red'})).toBe(checked);expect(checked.checked).toBe(true);expect(checked.disabled).toBe(true);
  view.rerender(<ChatCard {...props} answerer={answer}/>);
  expect(checked.disabled).toBe(false);expect(checked.checked).toBe(true);expect(answer).not.toHaveBeenCalled();
});

it('shows a pending question without an eligible call identity read-only, with no terminal handoff',()=>{
  const onOpenTerminal=vi.fn();
  render(<ChatCard card={{kind:'question',questions:[questions[0]]}} inline onOpenTerminal={onOpenTerminal}/>);
  expect(screen.getAllByText('Red')).toHaveLength(1);
  expect(screen.queryByRole('button',{name:'Red'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  expect(onOpenTerminal).not.toHaveBeenCalled();
});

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

it('does not submit a visible review card when the fresh live screen no longer proves review', async () => {
  const {terminal, sent} = card(() => undefined);
  terminal.set(pages.review);
  const submit = await screen.findByRole('button', {name: 'Submit answers'});
  terminal.set(['Waiting for the next screen'], false);
  await act(async () => {fireEvent.click(submit);});
  expect(sent).toEqual([]);
  expect(screen.getByRole('alert')).toBeTruthy();
  terminal.set(pages.review, false);
  fireEvent.click(submit);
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

it.each([
  {initial: pages.first, choice: 'Red', progress: '1 of 3', option: 1, next: pages.second, nextProgress: '2 of 3'},
  {initial: pages.second, choice: 'Large', progress: '2 of 3', option: 2, next: pages.review, nextProgress: '3 of 3'},
])('keeps $progress and sends no subsequent action if the next screen is unrecognized', async ({initial, choice, progress, option, next, nextProgress}) => {
  const {terminal, sent} = card(() => ['Waiting for the next screen'], initial);
  await ready(choice);
  fireEvent.click(screen.getByRole('button', {name: choice}));
  await waitFor(() => {
    expect(sent).toEqual([{kind: 'select', option, of: 2}]);
    expect(screen.getByText(progress)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('did not move to the next page');
  }, {timeout: 6000});
  terminal.set(next);
  await screen.findByText(nextProgress);
  expect(sent).toHaveLength(1);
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

const codexQuestions = [
  {question: 'Which color?', multiple: false, options: [{label: 'Red'}, {label: 'Green'}]},
  {question: 'Which size?', multiple: false, options: [{label: 'Small'}, {label: 'Large'}]},
];
it.each([
  ['claude', 'another dialog', () => dialogScreen('permission')],
  ['claude', 'a screen it cannot read', () => ['Waiting for the next screen']],
  ['codex', 'another question with the same number', () => dialogScreen('codex-question-multi').map(row => row.replace('Which color?', 'Delete the branch?'))],
] as const)('sends no %s digit to %s, and says so', async (keys, _, replacement) => {
  const terminal = fakeTerminal(keys === 'claude' ? pages.first : dialogScreen('codex-question-multi'));
  const answerer = vi.fn(async () => true);
  render(<QuestionAnswers questions={keys === 'claude' ? questions : codexQuestions} keys={keys} answerer={answerer} screen={terminal.terminal}/>);
  await ready('Red');
  terminal.set([...replacement()], false);
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Nothing was sent'));
  expect(answerer).not.toHaveBeenCalled();
});

it('stops a multi-select answer when the dialog is replaced between two of its keys', async () => {
  const sent: DialogAnswer[] = [];
  const terminal = fakeTerminal(dialogScreen('claude-2.1.326-question-multi-page1'));
  const answerer = vi.fn(async (answer: DialogAnswer) => {sent.push(answer); terminal.set(dialogScreen('permission')); return true;});
  render(<QuestionAnswers questions={[{question: 'Pick toppings.', multiple: true, options: [{label: 'Cheese'}, {label: 'Ham'}]}, questions[1]]} answerer={answerer} screen={terminal.terminal}/>);
  const boxes = await screen.findAllByRole<HTMLInputElement>('checkbox');
  await waitFor(() => expect(boxes[0].disabled).toBe(false));
  boxes.forEach(box => fireEvent.click(box));
  fireEvent.click(screen.getByRole('button', {name: 'Send answer'}));
  await waitFor(() => expect(screen.getByText(/did not move/i)).toBeTruthy());
  expect(sent).toEqual([{kind: 'select', option: 1, of: 2}]);
});

it('keeps the last valid Codex question when the live page number is outside the request', async () => {
  const first = dialogScreen('codex-question-multi');
  const terminal = fakeTerminal(first);
  const answerer = vi.fn(async () => true);
  render(<QuestionAnswers questions={codexQuestions} keys="codex" answerer={answerer} screen={terminal.terminal}/>);
  for (const number of [0, 3]) {
    await act(async () => {
      terminal.set(first.map(row => row.replace('Question 1/2', `Question ${number}/2`)));
      await new Promise(resolve => setTimeout(resolve, 200));
    });
    expect(screen.getByText('1 of 2')).toBeTruthy();
  }
  terminal.set(dialogScreen('codex-question-last'));
  await screen.findByText('2 of 2');
  expect(answerer).not.toHaveBeenCalled();
});

/** Claude Code 2.1.354 heads the dialog `Ask  Color   Tools   Size   Submit` and reviews it by header, with no "Review your answers" (live captures). */
const now = (name: string) => dialogScreen(`claude-2.1.354-question-${name}`);
const tools = [
  {question: 'Pick a color, Red or Blue?', header: 'Color', multiple: false, options: [{label: 'Red'}, {label: 'Blue'}]},
  {question: 'Pick tools, Git or Make?', header: 'Tools', multiple: true, options: [{label: 'Git'}, {label: 'Make'}]},
  {question: 'Pick a size, Small or Large?', header: 'Size', multiple: false, options: [{label: 'Small'}, {label: 'Large'}]},
];
const wrapped = [
  {question: 'Which color should the new dashboard use for its primary accent?', header: 'Color', multiple: false, options: [{label: 'Red'}, {label: 'Blue'}]},
  {question: 'Pick a size.', header: 'Size', multiple: false, options: [{label: 'Small'}, {label: 'Large'}]},
];
const single = {question: 'Which color do you pick?', header: 'Color', multiple: false, options: [{label: 'Red'}, {label: 'Blue'}]};

/** The narrow first page with one's own answer in its third row, as the live pane drew it while typing and after going Back to it. */
const typed = (row: string, ...footer: string[]) => [...now('narrow-page1').slice(0, -1).map(line => line.trim() === '3. Type something else' ? row : line.replace('❯', ' ')), ...footer];
const typing = typed('  ❯ 3. Green', '  enter to submit · ctrl+g to edit in', '  Micro · esc to cancel');

it('reads the page of a Claude Code 2.1.354 dialog, wide and narrow', () => {
  expect(['3-page1', '3-page2', '3-page2-next', '3-review'].map(name => questionPage('claude', now(name), tools))).toEqual([0, 1, 1, 'review']);
  const narrow = [now('narrow-page1'), typing, now('narrow-page2'), typed('    3. Green ✔', '  enter to select · esc to cancel'), now('narrow-review')];
  expect(narrow.map(rows => questionPage('claude', rows, wrapped))).toEqual([0, 0, 1, 0, 'review']);
  expect(questionPage('claude', now('single'), [single])).toBe(0);
  expect(pageBlock(now('single'), single)?.[0].trim()).toBe('Ask · Color');
  expect(questionPage('claude', now('single'), [{...single, question: 'Another question?'}])).toBeUndefined();
  expect(reviewAnswers(now('3-review'))).toEqual(['Color: Blue', 'Tools: Git', 'Size: Small']);
  expect(reviewAnswers(now('narrow-review'))).toEqual(['Color: Green', 'Size: Small']);
  // The row for one's own answer holds the typed text: still a question's dialog, never a list the picker dock would offer.
  for (const rows of [now('single'), now('3-page1'), now('3-page2'), now('3-review'), typing]) expect(liftDialog(rows).kind).toBe('unliftable');
});

it('answers a Claude Code 2.1.354 dialog page by page instead of stalling after the first answer', async () => {
  const terminal = fakeTerminal(now('3-page1'));
  const sent: DialogAnswer[] = [];
  const replies = [now('3-page2'), now('3-page1')];
  render(<QuestionAnswers questions={tools} screen={terminal.terminal} answerer={async answer => {
    sent.push(answer);
    terminal.set(replies[sent.length - 1]);
    return true;
  }}/>);
  await ready('Red');
  await tap('Blue', '2 of 4');
  await tap('Back', '1 of 4');
  expect(sent.map(key => key.kind)).toEqual(['select', 'back']);
  expect(screen.queryByRole('alert')).toBeNull();
});
