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
const catalog = (extra: object = {}, list: object[] = models, more: object = {}) => ({schemaVersion: 1, agent: 'claude', models: list, capability: {...capability, ...extra}, ...more, actions: {listModels: true, setModel: true, setEffort: true}});
const target = {sessionId: 'ssh', agent: 'claude', paneId: '%7', server: 'tmux:work', agentSessionId: 'abc'};

let calls: [string, Record<string, unknown>][];
let answers: {list: () => unknown; set: (args: Record<string, unknown>) => unknown};
const invoke = (async (command: string, args: Record<string, unknown>) => {
  calls.push([command, args]);
  return command === 'agent_models_list' ? answers.list() : answers.set(args);
}) as never;
const sets = () => calls.filter(([command]) => command === 'agent_models_set').map(([, args]) => args);

function Harness({session = {model: 'claude-sonnet-5-5', effort: 'high'}, turnRunning = false, live = true, action, at = target, lazy, agent}: {session?: {model?: string; effort?: string}; turnRunning?: boolean; live?: boolean; action?: () => void; at?: Parameters<typeof useAgentModelPicker>[0]['target']; lazy?: boolean; agent?: string}) {
  const picker = useAgentModelPicker({target: live && at ? {...at, agent: agent ?? at.agent} : undefined, session, turnRunning, invoke, lazy});
  return <AgentModelChip session={session} picker={picker} agent={agent === 'gemini' ? 'Gemini CLI' : 'Claude Code'} action={action} />;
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

it('follows a later change in the TUI even when it returns to the model the session reported before the app switched', async () => {
  const view = render(<Harness />);
  fireEvent.click(within(await open()).getByRole('option', {name: /Opus 5.5/}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // The agent's own report catches up with the switch, then `/model` in the TUI goes back to what it was.
  view.rerender(<Harness session={{model: 'claude-opus-5-5', effort: 'max'}} />);
  expect(screen.getByRole('button', {name: /^Model Opus 5.5/})).toBeTruthy();
  view.rerender(<Harness session={{model: 'claude-sonnet-5-5', effort: 'high'}} />);
  expect(screen.getByRole('button', {name: /^Model Sonnet 5.5/})).toBeTruthy();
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

// OpenCode lists its models by provider, names a model `provider/id` and reports the bare id in its transcript; its service switches by session id.
const provider = (group: string, id: string, name: string, levels: string[]) => ({id: `${group}/${id}`, name, section: 'main', group, reportedAs: id, defaultEffort: null, efforts: efforts(levels)});
const opencodeModels = [provider('openai', 'gpt-5', 'GPT-5', ['low', 'high']), provider('openai', 'plain', 'Plain', []), provider('github-copilot', 'gpt-5', 'GPT-5 (Copilot)', ['none', 'max'])];
const service = {...target, agent: 'opencode', paneId: undefined, server: undefined, agentSessionId: 'ses_1'};
const opencode = (more: object = {}) => catalog({midTurn: 'queue', mechanism: 'openCodeService'}, opencodeModels, more);

it('lists OpenCode models under their provider, marks the one the service reports and shows only its own variants', async () => {
  answers.list = () => opencode({current: {model: 'github-copilot/gpt-5', effort: 'max'}});
  render(<Harness at={service} session={{model: 'gpt-5', effort: 'max'}} />);
  const dialog = await open();
  expect(within(dialog).getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['openai', 'github-copilot']);
  const selected = within(dialog).getAllByRole('option').filter(option => option.getAttribute('aria-selected') === 'true');
  expect(selected.map(option => option.textContent)).toEqual(['GPT-5 (Copilot)']);
  expect(within(within(dialog).getByRole('radiogroup')).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['none', 'max']);
  fireEvent.click(within(dialog).getByRole('option', {name: 'Plain'}));
  await waitFor(() => expect(sets()).toHaveLength(1));
});

it('switches an OpenCode session with its id and no pane, even while a turn runs, and shows what the service holds', async () => {
  answers.list = () => opencode({current: {model: 'openai/gpt-5', effort: 'low'}});
  answers.set = () => ({schemaVersion: 1, result: 'queued', observed: {model: 'openai/gpt-5', effort: 'high'}});
  render(<Harness at={service} turnRunning session={{model: 'gpt-5', effort: 'low'}} />);
  fireEvent.click(within(await open()).getByRole('radio', {name: 'high'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sets()).toEqual([{sessionId: 'ssh', agent: 'opencode', paneId: undefined, server: undefined, agentSessionId: 'ses_1', model: 'openai/gpt-5', effort: 'high'}]);
  expect(screen.getByRole('button', {name: /^Model GPT-5, effort high/})).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('GPT-5 applies after this turn.');
});

it('names no provider model as the current one while two share the reported id and the host has not said which', async () => {
  answers.list = () => opencode();
  render(<Harness at={service} session={{model: 'gpt-5', effort: 'low'}} />);
  const dialog = await open();
  expect(within(dialog).getAllByRole('option').filter(option => option.getAttribute('aria-selected') === 'true')).toEqual([]);
});

it.each([
  // Two providers list `Big Model`: the row cannot say which, so only the one already held is named.
  ['Build · Big Model Two · max', {model: 'two/big'}, 'Model Big Model, effort max. Change'],
  ['Build · Big Model Two · max', {model: 'small'}, 'Model Small. Change'],
  // The longer of two names that both start the row, and a variant the model does not list.
  ['Plan · Small Pro Provider · turbo', {model: 'small'}, 'Model Small Pro. Change'],
  ['Allow once   Allow always', {model: 'small', effort: 'low'}, 'Model Small, effort low. Change'],
])('reads OpenCode\'s model row %s over %o', async (modelRow, session, label) => {
  answers.list = () => catalog({}, [provider('one', 'small', 'Small', ['low']), provider('one', 'small-pro', 'Small Pro', []), provider('one', 'big', 'Big Model', ['max']), provider('two', 'big', 'Big Model', ['max'])]);
  const Row = () => <AgentModelChip session={session} picker={useAgentModelPicker({target: service, session, turnRunning: false, invoke, modelRow})} agent="OpenCode" />;
  render(<Row />);
  expect(await screen.findByRole('button', {name: label})).toBeTruthy();
});

const gemini = [{id: 'auto', name: 'Auto', description: 'Let Gemini CLI decide', section: 'main', defaultEffort: null, efforts: []},
  {id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', section: 'main', defaultEffort: null, efforts: []}, {id: 'gemini-3-flash-preview', name: 'gemini-3-flash-preview', section: 'main', defaultEffort: null, efforts: []}];
const geminiCatalog = () => ({schemaVersion: 1, agent: 'gemini', models: gemini, capability: {...capability, canEffort: false}, actions: {listModels: true, setModel: true, setEffort: false}});

it('asks Gemini CLI for its models only when the picker opens, lists them with no effort and says why', async () => {
  answers.list = geminiCatalog;
  answers.set = () => ({schemaVersion: 1, result: 'applied', observed: {model: 'gemini-3-flash-preview'}});
  render(<Harness agent="gemini" lazy session={{model: 'gemini-2.5-pro'}} />);
  await screen.findByRole('button', {name: /^Model gemini-2.5-pro/});
  expect(calls).toEqual([]);
  const dialog = await open();
  expect(calls.map(([command]) => command)).toEqual(['agent_models_list']);
  expect(within(dialog).getAllByRole('option').map(option => option.textContent)).toEqual(['AutoLet Gemini CLI decide', 'gemini-2.5-pro', 'gemini-3-flash-preview']);
  expect(within(dialog).queryByRole('radiogroup')).toBeNull();
  expect(within(dialog).getByText('Gemini CLI has no reasoning-effort setting.')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('option', {name: 'gemini-3-flash-preview'}));
  await waitFor(() => expect(sets()).toHaveLength(1));
  expect(sets()[0]).toEqual({sessionId: 'ssh', agent: 'gemini', paneId: '%7', server: 'tmux:work', agentSessionId: 'abc', model: 'gemini-3-flash-preview', effort: undefined});
});

it('offers Retry when Gemini CLI is busy and its list cannot be read, and reads it again on Retry', async () => {
  answers.list = () => { throw new Error('PaneBusy'); };
  render(<Harness agent="gemini" lazy session={{model: 'gemini-2.5-pro'}} />);
  const dialog = await open();
  await within(dialog).findByText(t('agentModelListFailed'));
  answers.list = geminiCatalog;
  fireEvent.click(within(dialog).getByRole('button', {name: t('agentModelRetry')}));
  await within(dialog).findByRole('option', {name: /Auto/});
  expect(calls.filter(([command]) => command === 'agent_models_list')).toHaveLength(2);
});

it('says that the choice is also saved as the default only for an agent whose switch does that', async () => {
  const note = t('agentModelSavesDefault', {agent: 'Claude Code'});
  const plain = render(<Harness />);
  expect(within(await open()).queryByText(note)).toBeNull();
  plain.unmount();
  answers.list = () => catalog({mechanism: 'grokModelCommand'});
  render(<Harness />);
  expect(within(await open()).getByText(note)).toBeTruthy();
});

const agyCatalog = () => ({...catalog({mechanism: 'agyModelCommand'}, [{id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: efforts(['low', 'medium', 'high'])},
  {id: 'claude-sonnet-4-6', name: 'claude-sonnet-4-6', efforts: []}]), agent: 'antigravity'});

it('reads the effort level id agy reports as its model at that effort, and says the pick is saved as the default', async () => {
  answers = {list: agyCatalog, set: () => ({schemaVersion: 1, result: 'applied', observed: {model: 'gemini-3.8-flash', effort: 'high'}})};
  render(<Harness agent="antigravity" session={{model: 'gemini-3.8-flash-medium'}} />);
  await screen.findByRole('button', {name: /^Model Gemini 3\.8 Flash, effort medium\./});
  const dialog = await open();
  expect(within(dialog).getByRole('option', {name: 'Gemini 3.8 Flash'}).getAttribute('aria-selected')).toBe('true');
  expect(within(dialog).getByRole('radio', {name: 'medium'}).getAttribute('aria-checked')).toBe('true');
  expect(within(dialog).getByText(t('agentModelSavesDefault', {agent: 'Claude Code'}))).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('radio', {name: 'high'}));
  await waitFor(() => expect(sets()).toHaveLength(1));
  expect(sets()[0]).toMatchObject({agent: 'antigravity', model: 'gemini-3.8-flash', effort: 'high'});
  await screen.findByRole('button', {name: /^Model Gemini 3\.8 Flash, effort high\./});
});
