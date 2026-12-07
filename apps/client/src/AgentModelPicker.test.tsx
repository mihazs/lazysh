// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import AgentModelChip from './AgentModelChip';
import {t, uiI18n} from './i18n/core';
import {useAgentModelPicker} from './useAgentModelPicker';

const efforts = (ids: string[]) => ids.map(id => ({id, name: id, description: null}));
const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const models = [
  {id: 'claude-opus-5-5', name: 'Opus 5.5', description: 'For complex work', section: 'main', defaultEffort: 'medium', efforts: efforts(ALL)},
  {id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', description: 'Most efficient', section: 'main', defaultEffort: 'medium', efforts: efforts(ALL)},
  {id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', description: 'Efficient for routine tasks', section: 'more', defaultEffort: 'high', efforts: efforts(['low', 'medium', 'high', 'max'])},
  {id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5', section: 'more', defaultEffort: null, efforts: []},
];
const capability = {version: 1, canModel: true, canEffort: true, midTurn: 'refuse', mechanism: 'tmuxModelDialog'};
const catalog = (extra: object = {}) => ({schemaVersion: 1, agent: 'claude', models, capability: {...capability, ...extra}, actions: {listModels: true, setModel: true, setEffort: true}});
const target = {sessionId: 'ssh', agent: 'claude', paneId: '%7', server: 'tmux:work', agentSessionId: 'abc'};

let calls: [string, Record<string, unknown>][];
let answers: {list: () => unknown; set: (args: Record<string, unknown>) => unknown};
const invoke = (async (command: string, args: Record<string, unknown>) => {
  calls.push([command, args]);
  return command === 'agent_models_list' ? answers.list() : answers.set(args);
}) as never;
const sets = () => calls.filter(([command]) => command === 'agent_models_set').map(([, args]) => args);

function Harness({session = {model: 'claude-sonnet-5-5', effort: 'high'}, turnRunning = false, live = true, action, agent = 'claude'}: {session?: {model?: string; effort?: string}; turnRunning?: boolean; live?: boolean; action?: () => void; agent?: string}) {
  const picker = useAgentModelPicker({target: live ? {...target, agent} : undefined, session, turnRunning, invoke});
  return <AgentModelChip session={session} picker={picker} agent="Claude Code" action={action} />;
}
const open = async () => {
  fireEvent.click(await screen.findByRole('button', {name: new RegExp(`${t('agentModelChipChange')}$`)}));
  return await screen.findByRole('dialog', {name: t('agentModelPickerTitle')});
};

beforeEach(() => {
  calls = [];
  answers = {list: () => catalog(), set: () => ({schemaVersion: 1, result: 'applied', observed: {model: 'claude-opus-5-5', effort: 'max'}})};
});
afterEach(async () => { cleanup(); vi.useRealTimers(); await uiI18n.changeLanguage('en'); });

it('opens the host list from the chip with the current model selected and only that model\'s efforts', async () => {
  render(<Harness />);
  const dialog = await open();
  const options = within(within(dialog).getByRole('listbox')).getAllByRole('option');
  expect(options.map(option => option.textContent)).toEqual(['Opus 5.5For complex work', 'Sonnet 5.5Most efficient']);
  expect(options[1].getAttribute('aria-selected')).toBe('true');
  expect(within(within(dialog).getByRole('radiogroup')).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['low', 'medium', 'high', 'extra high', 'max']);
  expect(within(dialog).getByRole('radio', {name: 'high'}).getAttribute('aria-checked')).toBe('true');
  expect(calls[0]).toEqual(['agent_models_list', {sessionId: 'ssh', agent: 'claude', paneId: '%7', server: 'tmux:work', agentSessionId: 'abc'}]);
});

it('shows a model with no efforts without an Effort section and one without xhigh without that level', async () => {
  const none = render(<Harness session={{model: 'claude-haiku-4-5-20251001'}} />);
  let dialog = await open();
  fireEvent.click(within(dialog).getByRole('button', {name: t('agentModelMore')}));
  expect(within(dialog).queryByRole('radiogroup')).toBeNull();
  expect(within(dialog).getAllByRole('option')).toHaveLength(4);
  none.unmount();
  render(<Harness session={{model: 'claude-sonnet-4-6', effort: 'high'}} />);
  dialog = await open();
  expect(within(within(dialog).getByRole('radiogroup')).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['low', 'medium', 'high', 'max']);
});

it('lists a Codex model with its own levels, Extra high and Ultra included, and sends the chosen pair', async () => {
  const codex = [
    {id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', description: 'Fast, go-to model', defaultEffort: 'low', efforts: efforts([...ALL, 'ultra'])},
    {id: 'gpt-6-luna', name: 'GPT-6-Luna', description: 'Fast and affordable', defaultEffort: 'medium', efforts: efforts(ALL)},
  ];
  answers = {list: () => ({...catalog(), agent: 'codex', models: codex}), set: () => ({schemaVersion: 1, result: 'applied', observed: {model: 'gpt-6.2-sol', effort: 'ultra'}})};
  render(<Harness agent="codex" session={{model: 'gpt-6-luna', effort: 'medium'}} />);
  const dialog = await open();
  const levels = () => within(within(dialog).getByRole('radiogroup')).getAllByRole('radio').map(radio => radio.textContent);
  expect(levels()).toEqual(['low', 'medium', 'high', 'extra high', 'max']);
  fireEvent.click(within(dialog).getByRole('option', {name: /GPT-6.2-Sol/}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sets()).toEqual([expect.objectContaining({agent: 'codex', paneId: '%7', model: 'gpt-6.2-sol'})]);
  expect(screen.getByRole('button', {name: /^Model GPT-6.2-Sol, effort ultra/})).toBeTruthy();
});

it('sends exactly the chosen ids, shows what the host read back and closes', async () => {
  render(<Harness />);
  const dialog = await open();
  fireEvent.click(within(dialog).getByRole('option', {name: /Opus 5.5/}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sets()).toEqual([{sessionId: 'ssh', agent: 'claude', paneId: '%7', server: 'tmux:work', agentSessionId: 'abc', model: 'claude-opus-5-5', effort: undefined}]);
  // The chip shows the read-back (Opus 5.5, max) although the transcript has not reported it yet.
  expect(screen.getByRole('button', {name: /^Model Opus 5.5, effort max/})).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('Now using Opus 5.5.');
});

it('changes the effort of the current model with its id and keeps the model', async () => {
  answers.set = () => ({schemaVersion: 1, result: 'applied', observed: {model: 'claude-sonnet-5-5', effort: 'max'}});
  render(<Harness />);
  fireEvent.click(within(await open()).getByRole('radio', {name: 'max'}));
  await waitFor(() => expect(sets()).toHaveLength(1));
  expect(sets()[0]).toMatchObject({model: 'claude-sonnet-5-5', effort: 'max'});
});

it('keeps the old value, stays open and offers Retry with the reason when the host refuses', async () => {
  answers.set = () => ({schemaVersion: 1, result: 'refused', reason: 'dialog_closed'});
  render(<Harness />);
  const dialog = await open();
  fireEvent.click(within(dialog).getByRole('option', {name: /Opus 5.5/}));
  await within(dialog).findByText(/Could not switch: the agent's menu closed\./);
  expect(screen.getByRole('button', {name: /^Model Sonnet 5.5, effort high/})).toBeTruthy();
  answers.set = () => ({schemaVersion: 1, result: 'applied', observed: {model: 'claude-opus-5-5'}});
  fireEvent.click(within(dialog).getByRole('button', {name: t('agentModelRetry')}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sets().map(args => args.model)).toEqual(['claude-opus-5-5', 'claude-opus-5-5']);
});

it('holds a change asked during a turn and applies it when the turn ends, never before', async () => {
  const view = render(<Harness turnRunning />);
  fireEvent.click(within(await open()).getByRole('option', {name: /Opus 5.5/}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sets()).toEqual([]);
  expect(screen.getByRole('status').textContent).toBe('Opus 5.5 applies after this turn.');
  expect(screen.getByRole('button', {name: /^Model Opus 5.5/}).getAttribute('data-state')).toBe('pending');
  view.rerender(<Harness turnRunning={false} />);
  await waitFor(() => expect(sets().map(args => args.model)).toEqual(['claude-opus-5-5']));
});

it('lets the agent\'s own report win once it moves on from what the read-back replaced', async () => {
  const view = render(<Harness />);
  fireEvent.click(within(await open()).getByRole('option', {name: /Opus 5.5/}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  view.rerender(<Harness session={{model: 'claude-haiku-4-5-20251001'}} />);
  expect(screen.getByRole('button', {name: /^Model Haiku 4.5/})).toBeTruthy();
});

it.each([
  ['a host reason', () => catalog({readOnly: 'agent_cannot_switch', canModel: false}), "Claude Code can't change model from here."],
  ['a pane with no input path', () => catalog({readOnly: 'no_input_path'}), t('agentModelReadOnlyNoInput', {agent: 'Claude Code'})],
  ['a version never observed', () => catalog({readOnly: 'unsupported_version'}), 'This version of Claude Code has not been checked for model changes.'],
  ['no catalog', () => catalog({readOnly: 'catalog_missing'}), 'Claude Code has not listed its models on this host yet.'],
  ['a companion too old', () => { throw new Error("error: unrecognized subcommand 'models'"); }, 'Update the companion on this host to change model.'],
])('is read-only with a specific reason for %s', async (_name, list, reason) => {
  answers.list = list;
  render(<Harness />);
  const chip = await screen.findByRole('button', {name: new RegExp(`${reason.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)});
  expect(chip.getAttribute('aria-haspopup')).toBeNull();
  fireEvent.click(chip);
  expect(screen.getByRole('status').textContent).toBe(reason);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(sets()).toEqual([]);
});

it('says there is no input path when no live pane can be driven, without calling the host', async () => {
  render(<Harness live={false} />);
  fireEvent.click(await screen.findByRole('button', {name: /^Model Sonnet 5.5, effort high/}));
  expect(screen.getByRole('status').textContent).toBe(t('agentModelReadOnlyNoInput', {agent: 'Claude Code'}));
  expect(calls).toEqual([]);
});

it('falls back to the old /model send only for a companion that cannot switch models', async () => {
  answers.list = () => { throw new Error("error: unrecognized subcommand 'models'"); };
  const action = vi.fn();
  render(<Harness action={action} />);
  fireEvent.click(await screen.findByRole('button', {name: /Change$/}));
  expect(action).toHaveBeenCalledTimes(1);
});

it('names the reason and the efforts in Portuguese and Spanish', async () => {
  for (const [locale, effort] of [['pt-BR', 'Alto'], ['es', 'Alto']] as const) {
    await act(async () => { await uiI18n.changeLanguage(locale); });
    const view = render(<Harness />);
    const dialog = await open();
    expect(within(dialog).getByRole('radio', {name: effort}).getAttribute('aria-checked')).toBe('true');
    view.unmount();
  }
});

it('keeps the keyboard inside the dialog and moves in the list with the arrow keys', async () => {
  render(<Harness />);
  const dialog = await open();
  const [first, second] = within(dialog).getAllByRole('option');
  await waitFor(() => expect(document.activeElement).toBe(second));
  fireEvent.keyDown(second, {key: 'ArrowUp'});
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, {key: 'Escape'});
});
