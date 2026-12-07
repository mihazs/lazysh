// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import QuestionAnswers from './AgentQuestionAnswer';
import type {DialogAnswer} from './ChatTerminalInput';
import {dialogScreen, fakeTerminal} from './test/agentDialogScreens';

afterEach(cleanup);
const questions = [
  {question: 'Pick a color.', multiple: false, options: [{label: 'Red'}, {label: 'Blue'}]},
  {question: 'Pick a size.', multiple: false, options: [{label: 'Small'}, {label: 'Large'}]},
];
const pages = {first: dialogScreen('claude-2.1.326-question-2-page1'), second: dialogScreen('claude-2.1.326-question-2-page2'), review: dialogScreen('claude-2.1.326-question-2-review')};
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
  expect(screen.getByText('Question 1 of 2')).toBeTruthy();
  terminal.set(pages.second);
  await waitFor(() => expect(screen.getByText('Question 2 of 2')).toBeTruthy());
  expect(screen.queryByRole('button', {name: 'Red'})).toBeNull();
  expect(screen.getByRole('button', {name: 'Large'})).toBeTruthy();
});

it('sends nothing to a page the terminal has left, and moves to the page it shows', async () => {
  const {terminal, sent} = card(() => undefined);
  await ready('Red');
  terminal.set(pages.second, false);
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  await waitFor(() => expect(screen.getByText('Question 2 of 2')).toBeTruthy());
  expect(sent).toEqual([]);
});

it('answers page by page, pressing the review page\'s digit only once the terminal shows it', async () => {
  const {sent} = card(keys => keys.length === 1 ? pages.second : keys.length === 2 ? pages.review : undefined);
  await ready('Red');
  fireEvent.click(screen.getByRole('button', {name: 'Red'}));
  await waitFor(() => expect(screen.getByText('Question 2 of 2')).toBeTruthy());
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
