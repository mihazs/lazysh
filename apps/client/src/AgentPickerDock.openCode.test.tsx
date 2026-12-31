// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, configure, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import AgentPickerDock, {type ScreenSource} from './AgentPickerDock';
import {publishComposerControl, publishDocked} from './agentDialogAnswer';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import {t} from './i18n/core';
import {styledScreen} from './test/openCodeScreens';

configure({asyncUtilTimeout: 5000});
const answers: DialogAnswer[] = [];
const keys = () => answers.map(body => body.kind === 'pick' ? {kind: body.kind, rows: body.rows, enter: body.enter, ...body.across ? {across: true} : {}} : body);
const option = (name: string) => screen.getByRole('button', {name: new RegExp(`^${name}`)}) as HTMLButtonElement;
/** A pane of OpenCode 2.3.2: the recorded screen named `first` (tmux `capture-pane -e`) through the xterm.js backend, and what the screen becomes after each key. */
async function mount(first: string, after: Record<string, string>, props: Partial<Parameters<typeof AgentPickerDock>[0]> = {}, styles = true, load = styledScreen) {
  const pane = async (name: string) => {const source = await load(name); return styles ? source : {readRows: source.readRows!.bind(source), viewport: source.viewport.bind(source), subscribe: source.subscribe.bind(source)};};
  const screens = new Map(await Promise.all([first, ...Object.values(after)].map(async name => [name, await pane(name)] as const)));
  let current = screens.get(first)!;
  const listeners = new Set<() => void>();
  const terminal: ScreenSource = {readRows: (from, count) => current.readRows!(from, count), readStyledRows: current.readStyledRows && ((from, count, ink) => current.readStyledRows!(from, count, ink)),
    viewport: () => current.viewport(), subscribe: listener => {const notify = () => listener({type: 'output'}); listeners.add(notify); return {dispose: () => {listeners.delete(notify);}};}};
  const show = (name: string) => {current = screens.get(name)!; listeners.forEach(listener => listener());};
  const answer = vi.fn(async (body: DialogAnswer) => {
    answers.push(body);
    show(body.kind === 'pick' && !body.enter ? after.moved : after.closed);
    return true;
  });
  const control: TerminalControl = {ready: true, busy: false, failed: false, send: vi.fn(), stop: vi.fn(), retry: vi.fn(), answer, cycleMode: vi.fn(async () => undefined)};
  act(() => publishComposerControl('s', control));
  render(<AgentPickerDock sessionId="s" shown terminal={terminal} agent="OpenCode" answerable guard={async () => true} {...props}/>);
}
const mountUpdate = () => mount('opencode-2.3.2-update.ansi', {moved: 'opencode-2.3.2-update-skip.ansi', closed: 'opencode-2.3.2-idle.ansi'});
const models = {moved: 'opencode-2.3.2-models-moved.ansi', closed: 'opencode-2.3.2-idle.ansi'};
afterEach(() => {answers.length = 0; act(() => publishComposerControl('s', undefined)); cleanup();});

it('shows Update available with Skip and Update, never marks Update as chosen, and says that Update installs a new version', async () => {
  await mountUpdate();
  const card = await screen.findByRole('region', {name: t('agentPickerTitle')});
  expect(within(card).getByRole('heading', {name: 'Update available'})).toBeTruthy();
  expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(expect.arrayContaining(['Skip', 'Update']));
  // OpenCode draws Update highlighted: the card does not carry that over.
  expect(option('Update').getAttribute('aria-current')).toBeNull();
  expect(option('Skip').getAttribute('aria-current')).toBeNull();
  expect(card.textContent).toContain(t('agentPickerInstallNote'));
  await waitFor(() => expect(document.activeElement).toBe(option('Skip')));
});

it('answers Skip with Left, reads the highlight back from the colours, then presses Enter', async () => {
  await mountUpdate();
  await waitFor(() => expect(option('Skip').disabled).toBe(false));
  fireEvent.click(option('Skip'));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: -1, enter: false, across: true}, {kind: 'pick', rows: 0, enter: true}]);
});

it('sends nothing for Update until the person confirms that it installs a new version, then presses Enter alone', async () => {
  await mountUpdate();
  await waitFor(() => expect(option('Update').disabled).toBe(false));
  fireEvent.click(option('Update'));
  const confirm = screen.getByRole('region', {name: t('agentPickerInstallTitle')});
  expect(confirm.textContent).toContain(t('agentPickerInstall', {agent: 'OpenCode'}));
  await act(async () => {fireEvent.click(option('Update'));});
  expect(keys()).toEqual([]);
  fireEvent.click(within(confirm).getByRole('button', {name: t('agentPickerRememberCancel')}));
  expect(keys()).toEqual([]);
  fireEvent.click(option('Update'));
  fireEvent.click(screen.getByRole('button', {name: t('agentPickerInstallApply')}));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: 0, enter: true}]);
});

it('picks a model of the list with Down, reads the highlighted row back, then presses Enter', async () => {
  await mount('opencode-2.3.2-models.ansi', models);
  await waitFor(() => expect(option('Tinsel Alpha Free').disabled).toBe(false));
  expect(option('Big Pickle').getAttribute('aria-current')).toBe('true');
  fireEvent.click(option('Tinsel Alpha Free'));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: 3, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
  expect(answers[0].kind === 'pick' && answers[0].seen[0]).toContain('Select model');
});

it('keeps the modal read-only in Agent view, and sends nothing, when the backend reads no styles', async () => {
  await mount('opencode-2.3.2-models.ansi', models, {}, false);
  await screen.findByText(t('agentDialogUnrecognized'));
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  expect(answers).toEqual([]);
});

const mountPermission = (props: Parameters<typeof mount>[2] = {}) => mount('opencode-2.6.7-permission.ansi', {moved: 'opencode-2.6.7-permission-reject.ansi', closed: 'opencode-2.3.2-idle.ansi'}, props);

it('rejects a permission prompt with Right twice, reads the highlight back, then presses Enter, and never offers Always allow', async () => {
  const onApproval = vi.fn();
  await mountPermission({onApproval});
  await waitFor(() => expect(option('Reject').disabled).toBe(false));
  const card = screen.getByRole('region', {name: t('agentPickerTitle')});
  expect(card.textContent).toContain('$ touch hello.txt');
  expect(card.textContent).toContain(t('agentPickerAlwaysInTerminal'));
  expect(option('Always allow').disabled).toBe(true);
  expect(screen.queryByRole('button', {name: t('agentPickerCancel')})).toBeNull();
  fireEvent.click(option('Reject'));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: 2, enter: false, across: true}, {kind: 'pick', rows: 0, enter: true}]);
  await waitFor(() => expect(onApproval.mock.calls).toEqual([[{agent: 'opencode', decision: 'deny', prompt: expect.stringContaining('touch hello.txt')}]]));
});

it('leaves a permission prompt to the card of the OpenCode service when that one holds it', async () => {
  act(() => publishDocked('s', 'opencode-permission', true));
  await mountPermission();
  expect(screen.queryByRole('region')).toBeNull();
  act(() => publishDocked('s', 'opencode-permission', false));
  expect(screen.getByRole('region', {name: t('agentPickerTitle')})).toBeTruthy();
});

it('leaves any dialog of the screen to the card of the Codex daemon while that one holds it', async () => {
  act(() => publishDocked('s', 'codex-daemon', true));
  await mountPermission();
  expect(screen.queryByRole('region')).toBeNull();
  act(() => publishDocked('s', 'codex-daemon', false));
  expect(screen.getByRole('region', {name: t('agentPickerTitle')})).toBeTruthy();
});

const question = {moved: 'opencode-2.6.7-question-moved.ansi', closed: 'opencode-2.3.2-idle.ansi'};
/** Waits for the option to be answerable, then taps it. */
const tap = async (name: string) => {await waitFor(() => expect(option(name).disabled).toBe(false)); fireEvent.click(option(name));};

it('answers a question of OpenCode with Down, reads the highlight back from the text colour, then presses Enter', async () => {
  await mount('opencode-2.6.7-question.ansi', question, {waiting: 'question'});
  const card = await screen.findByRole('region');
  expect(card.textContent).toContain('Which database should the importer use?');
  expect(screen.queryByRole('button', {name: /Type your own answer/})).toBeNull();
  await tap('Postgres');
  // Down once, then Enter, and the card is gone.
  await waitFor(() => expect([screen.queryByRole('region'), ...answers.map(body => body.kind === 'pick' && [body.rows, body.enter])]).toEqual([null, [1, false], [0, true]]));
});

it('presses no Enter when another question with the same rows takes the pane while the highlight moves', async () => {
  const replaced = (name: string) => name === 'replaced' ? styledScreen(question.moved, 100, text => text.replace('the importer use', 'the exporter use')) : styledScreen(name);
  await mount('opencode-2.6.7-question.ansi', {moved: 'replaced', closed: question.closed}, {}, true, replaced);
  await tap('Postgres');
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(keys()).toEqual([{kind: 'pick', rows: 1, enter: false}]);
});

it('leaves the question to the background service card when that card holds it', async () => {
  act(() => publishDocked('s', 'opencode-form', true));
  await mount('opencode-2.6.7-question.ansi', question);
  await act(() => new Promise(resolve => setTimeout(resolve, 500)));
  expect(screen.queryByRole('region')).toBeNull();
  act(() => publishDocked('s', 'opencode-form', false));
  expect(screen.getByRole('region')).toBeTruthy();
});

// Grok Build's question panel is read from cell colours too, so the same styled-screen pane serves it.
it('answers a Grok Build question with Down, reads the highlighted row back, then presses Enter, and offers no Cancel', async () => {
  await mount('grok-1.0.116-question.ansi', {moved: 'grok-1.0.116-question-moved.ansi', closed: 'grok-1.0.116-question-closed.ansi'}, {agent: 'Grok Build'});
  await waitFor(() => expect(option('Green').disabled).toBe(false));
  expect(option('Red').getAttribute('aria-current')).toBe('true');
  expect(screen.queryByRole('button', {name: t('agentPickerCancel')})).toBeNull();
  fireEvent.click(option('Green'));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(keys()).toEqual([{kind: 'pick', rows: 1, enter: false}, {kind: 'pick', rows: 0, enter: true}]);
  expect(answers[0].kind === 'pick' && answers[0].seen.join('\n')).toContain('Which colour should the marker be?');
});
