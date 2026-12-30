// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {act, cleanup, configure, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {publishComposerControl} from './agentDialogAnswer';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import {t} from './i18n/core';
import {dialogScreen} from './test/agentDialogScreens';
import {mountPicker} from './test/mountPicker';

configure({asyncUtilTimeout: 5000});
const idle = dialogScreen('idle');
/** The project MCP approval as Claude Code 2.1.326 redraws it for the ticks and the highlight (0 and 1 are the servers, 2 the confirming row). */
const mcp = (ticked: boolean[], at: number) => dialogScreen('claude-2.1.326-firstrun-mcp').map(row => {
  const server = /^(?: {2}❯| {3}) \[[✔ ]\] (demo2?)$/.exec(row);
  if (server) {const index = server[1] === 'demo' ? 0 : 1; return `${at === index ? '  ❯' : '   '} [${ticked[index] ? '✔' : ' '}] ${server[1]}`;}
  return /Enable selected$/.test(row) ? `${at === 2 ? '  ❯' : '    '}    Enable selected` : row;
});
const answers: DialogAnswer[] = [];
let mounted: ReturnType<typeof mountPicker>;
/** Binds an input that, like the TUI, moves the highlight, ticks with Space, and closes the dialog on Enter or the typed line. */
function bind(react: (body: DialogAnswer) => void,pickSpace?:boolean,secretText?:boolean) {
  answers.length = 0;
  const control: TerminalControl = {ready: true, busy: false, failed: false,pickSpace,secretText, send: vi.fn(), stop: vi.fn(), retry: vi.fn(), cycleMode: vi.fn(async () => undefined),
    answer: vi.fn(async body => {answers.push(body); react(body); return true;})};
  act(() => publishComposerControl('s', control));
}
const mount = (...args: Parameters<typeof mountPicker>) => (mounted = mountPicker(...args));
const box = (name: string) => screen.findByRole('checkbox', {name}) as Promise<HTMLInputElement>;
const ready = (element: HTMLElement) => waitFor(() => expect((element as HTMLInputElement | HTMLButtonElement).disabled).toBe(false));
afterEach(() => {act(() => publishComposerControl('s', undefined)); cleanup();});

it('ticks the row it taps with the arrows and Space, reads it back, and presses no Enter', async () => {
  const state = {ticked: [true, true], at: 0};
  bind(body => {
    if (body.kind !== 'pick' || !body.space) return;
    state.at += body.rows; state.ticked[state.at] = !state.ticked[state.at];
    mounted.screenOf.set(mcp(state.ticked, state.at));
  });
  mount(mcp([true, true], 0));
  const second = await box('demo2');
  expect([second.checked, (await box('demo')).checked]).toEqual([true, true]);
  await ready(second);
  fireEvent.click(second);
  await waitFor(() => expect(second.checked).toBe(false));
  expect(answers).toEqual([{kind: 'pick', rows: 1, enter: false, space: true, seen: expect.arrayContaining([expect.stringContaining('2 new MCP servers found')])}]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('confirms the ticked servers: the highlight goes to the confirming row and is read back, and only then is Enter pressed', async () => {
  let at = 0;
  bind(body => {
    if (body.kind !== 'pick') return;
    if (body.enter) mounted.screenOf.set(idle); else {at += body.rows; mounted.screenOf.set(mcp([true, false], at));}
  });
  mount(mcp([true, false], 0));
  expect((await box('demo')).checked).toBe(true);
  const confirm = await screen.findByRole('button', {name: 'Enable selected'});
  await ready(confirm);
  fireEvent.click(confirm);
  const review = within(await screen.findByRole('region', {name: t('agentPickerDangerTitle')}));
  expect(review.getAllByRole('listitem').map(item => item.textContent)).toEqual(['demo']);
  expect(answers).toEqual([]);
  fireEvent.click(review.getByRole('button', {name: t('agentPickerDangerApply')}));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(answers.map(body => body.kind === 'pick' ? [body.rows, body.enter, body.space] : body)).toEqual([[2, false, undefined], [0, true, undefined]]);
});

it('presses nothing when the screen no longer shows the list that was tapped', async () => {
  bind(() => undefined);
  const {guard} = mount(mcp([true, true], 0));
  const first = await box('demo');
  await ready(first);
  mounted.screenOf.set(mcp([true, false], 1), false);
  fireEvent.click(first);
  expect((await screen.findByRole('alert')).textContent).toBe(t('agentPickerStale'));
  expect(answers).toEqual([]);
  expect(guard).not.toHaveBeenCalled();
});

it('says so when a tick did not change the row, and sends nothing more', async () => {
  bind(() => undefined);
  mount(mcp([true, true], 0));
  const first = await box('demo');
  await ready(first);
  fireEvent.click(first);
  expect((await screen.findByRole('alert')).textContent).toBe(t('agentFormNotTicked'));
  expect(answers).toHaveLength(1);
});

it('keeps a native list disabled without terminal fallback when the composer is not bound to this pane', async () => {
  bind(() => undefined);
  mount(mcp([true, true], 0), {answerable: false});
  expect((await box('demo')).disabled).toBe(true);
  expect((screen.getByRole('button',{name:'Enable selected'}) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  expect(screen.getByText(t('agentAsyncQuestionUnavailable'))).toBeTruthy();
  expect(answers).toEqual([]);
});

it('refuses unadvertised Space while keeping the old guard ordinary native submit available',async()=>{
  bind(()=>undefined,false);
  mount(mcp([true,true],0));
  const first=await box('demo');
  expect(first.disabled).toBe(true);
  expect(screen.getByText(t('agentFormChecklistUnavailable'))).toBeTruthy();
  const submit=screen.getByRole('button',{name:'Enable selected'}) as HTMLButtonElement;
  await ready(submit);
  fireEvent.click(first);
  expect(answers).toEqual([]);
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
});

it('types a line into a plain text box only when it is sent, and shows the box as closed once the agent takes it', async () => {
  bind(body => {if (body.kind === 'type') mounted.screenOf.set(idle);});
  mount(dialogScreen('claude-2.1.326-add-dir'));
  const field = await screen.findByRole('textbox') as HTMLInputElement;
  await ready(field);
  fireEvent.change(field, {target: {value: '/srv/project'}});
  expect(answers).toEqual([]);
  fireEvent.click(screen.getByRole('button', {name: t('agentFormSend')}));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(answers).toEqual([{kind: 'type', text: '/srv/project'}]);
});

it('sends a path to the empty Claude Code 2.1.354 /add-dir field, and offers only Cancel once the field holds text a line would be appended to', async () => {
  bind(body => {if (body.kind === 'type') mounted.screenOf.set(dialogScreen('claude-2.1.354-add-dir-error'));});
  mount(dialogScreen('claude-2.1.354-add-dir'));
  const field = await screen.findByRole('textbox') as HTMLInputElement;
  await ready(field);
  fireEvent.change(field, {target: {value: '../oth'}});
  fireEvent.click(screen.getByRole('button', {name: t('agentFormSend')}));
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  expect(screen.getByRole('region').textContent).toContain('✘ Path /home/user/oth was not found.');
  expect(screen.getByRole('button', {name: t('agentPickerCancel')})).toBeTruthy();
  expect(answers).toEqual([{kind: 'type', text: '../oth'}]);
});

it('keeps the same native text field and its draft while the guarded connection is busy or reconnecting',async()=>{
  const answer=vi.fn(async()=>true),rebind=vi.fn(),retry=vi.fn();
  const control:TerminalControl={ready:true,busy:false,failed:false,send:vi.fn(),stop:vi.fn(),retry,rebind,answer,cycleMode:vi.fn(async()=>undefined)};
  act(()=>publishComposerControl('s',control));
  mount(dialogScreen('claude-2.1.326-add-dir'));
  const field=await screen.findByRole('textbox') as HTMLInputElement;
  await ready(field);fireEvent.change(field,{target:{value:'/srv/project'}});
  act(()=>publishComposerControl('s',{...control,busy:true}));
  expect(screen.getByRole('textbox')).toBe(field);expect(field.disabled).toBe(true);expect(field.value).toBe('/srv/project');
  act(()=>publishComposerControl('s',{...control,ready:false,failed:true}));
  expect(screen.getByRole('textbox')).toBe(field);expect(field.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:t('agentDialogReconnect')}));
  expect(rebind).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();expect(answer).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();
  act(()=>publishComposerControl('s',control));await ready(field);expect(field.value).toBe('/srv/project');
});

it('keeps an API key prompt native and does not collect secrets or offer a terminal handoff', async () => {
  bind(() => undefined);
  mount(dialogScreen('codex-0.174.0-signin-apikey'), {agent: 'Codex'});
  await screen.findByRole('region');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('note').textContent).toBe('This asks for a secret, such as an API key or a login code. Secure native entry is not supported yet.');
  expect(screen.queryByRole('button',{name:t('agentViewShowTerminal')})).toBeNull();

  expect(answers).toEqual([]);
});

/** Mounts the recorded boxed API key page as Claude Code's and returns its field, ready unless `wait` is false. */
async function mountSecret(wait = true) {
  mount(dialogScreen('codex-0.174.0-signin-apikey'), {agent: 'Claude Code'});
  const field = await screen.findByLabelText('Paste or type your API key') as HTMLInputElement;
  if (wait) await ready(field);
  return field;
}
/** The recorded boxed API key page, read as Claude Code's: no recorded Claude screen of a secret field exists yet. */
it('types a secret only through the guarded kind, masked, and keeps it out of the page, the draft and the answer log once the page has moved on', async () => {
  const value = 'sk-test-0123456789';
  bind(body => {if (body.kind === 'type_secret') mounted.screenOf.set(idle);}, undefined, true);
  const field = await mountSecret(false);
  expect(field.type).toBe('password');
  expect(field.autocomplete).toBe('off');
  expect(screen.getByRole('note').textContent).toBe(t('agentFormSecretNative'));
  await ready(field);
  fireEvent.change(field, {target: {value}});
  expect(answers).toEqual([]);
  fireEvent.click(screen.getByRole('button', {name: t('agentFormSend')}));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(answers).toEqual([{kind: 'type_secret', text: value, seen: expect.arrayContaining([expect.stringContaining('API key')])}]);
  // The heading the field was read under is part of what the host compares, and the box is its last row.
  const seen = (answers[0] as Extract<DialogAnswer, {kind: 'type_secret'}>).seen;
  expect(seen.at(0)).toContain('Welcome to Codex');
  expect(seen.at(-1)).toMatch(/^╰/);
  expect(document.body.textContent).not.toContain(value);
  expect(document.querySelectorAll('textarea').length).toBe(0);
});

it('empties the secret field when it is sent, even if the page does not move on', async () => {
  bind(() => undefined, undefined, true);
  const field = await mountSecret();
  fireEvent.change(field, {target: {value: 'sk-test-1'}});
  fireEvent.click(screen.getByRole('button', {name: t('agentFormSend')}));
  expect((await screen.findByRole('alert')).textContent).toBe(t('agentPickerStill'));
  expect(field.value).toBe('');
  expect(answers).toHaveLength(1);
});

it('sends nothing when the screen no longer shows the secret field that was read', async () => {
  bind(() => undefined, undefined, true);
  const field = await mountSecret();
  fireEvent.change(field, {target: {value: 'sk-test-2'}});
  mounted.screenOf.set(idle, false);
  fireEvent.click(screen.getByRole('button', {name: t('agentFormSend')}));
  expect((await screen.findByRole('alert')).textContent).toBe(t('agentPickerStale'));
  expect(answers).toEqual([]);
});

beforeEach(() => bind(() => undefined));
