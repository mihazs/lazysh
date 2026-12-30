// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, configure, fireEvent, render, screen, waitFor} from '@testing-library/react';
import AgentPickerDock from './AgentPickerDock';
import {publishComposerControl} from './agentDialogAnswer';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import {t} from './i18n/core';
import {dialogScreen, fakeTerminal, onTmux} from './test/agentDialogScreens';
import {mountPicker} from './test/mountPicker';

configure({asyncUtilTimeout: 5000});
const page = (name: string) => onTmux(dialogScreen(`claude-2.1.354-github-app-${name}`));
const answers: DialogAnswer[] = [];
/** A pane whose next screen follows each answer. */
function open(first: string, next: (body: DialogAnswer) => string[]) {
  let terminal: ReturnType<typeof fakeTerminal>;
  answers.length = 0;
  const answer = vi.fn(async (body: DialogAnswer) => {answers.push(body); terminal.set(next(body)); return true;});
  const control: TerminalControl = {ready: true, busy: false, failed: false, send: vi.fn(), stop: vi.fn(), retry: vi.fn(), answer, cycleMode: vi.fn(async () => undefined)};
  terminal = mountPicker(page(first)).screenOf;
  act(() => publishComposerControl('s', control));
  return terminal;
}
const button = (name: string) => screen.getByRole('button', {name: new RegExp(`^${name}`)}) as HTMLButtonElement;
async function tap(name: string) {
  await waitFor(() => expect(button(name).disabled).toBe(false));
  fireEvent.click(button(name));
}
const sent = () => answers.map(body => body.kind === 'pick' ? {rows: body.rows, enter: body.enter, ...body.space ? {space: true} : {}} : body.kind === 'type' ? {type: body.text} : body.kind);
afterEach(() => {act(() => publishComposerControl('s', undefined)); cleanup();});

it('continues past the setup warnings with one guarded Enter', async () => {
  open('warnings', () => page('repo'));
  await tap(t('filesContinue'));
  await screen.findByRole('textbox', {name: 'owner/repo'});
  expect(sent()).toEqual([{rows: 0, enter: true}]);
  expect(answers[0].kind === 'pick' && answers[0].seen.join('\n')).toContain('GitHub CLI not signed in');
});

it('sends the repository typed into its field', async () => {
  open('repo', () => page('install'));
  const field = await screen.findByRole('textbox', {name: 'owner/repo'});
  await waitFor(() => expect((field as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(field, {target: {value: 'octo/demo'}});
  await tap(t('agentFormSend'));
  await screen.findByRole('button', {name: new RegExp(t('filesContinue'))});
  expect(sent()).toEqual([{type: 'octo/demo'}]);
});

it('confirms the ticked workflows from the highlighted box, without moving to a row that does not exist', async () => {
  open('workflows', () => page('last-check'));
  await tap(t('filesContinue'));
  await screen.findByRole('button', {name: /^Yes, make these changes/});
  expect(sent()).toEqual([{rows: 0, enter: true}]);
});

it('goes back from the workflow list with Escape', async () => {
  open('workflows', () => page('actions'));
  await tap(t('navigationBack'));
  await screen.findByRole('button', {name: /^Not now/});
  expect(sent()).toEqual(['dismiss']);
});

it('asks once more before the last check writes to the repository, then moves and presses Enter', async () => {
  const chosen = () => page('last-check').map(row => row.replace('❯ No, cancel', '  No, cancel').replace('    Yes, make', '  ❯ Yes, make'));
  open('last-check', body => body.kind === 'pick' && !body.enter ? chosen() : onTmux(['❯ ']));
  await tap('Yes, make these changes');
  expect(sent()).toEqual([]);
  await tap(t('agentPickerDangerApply'));
  await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
  expect(sent()).toEqual([{rows: 1, enter: false}, {rows: 0, enter: true}]);
});

it('keeps an unrecorded page of the wizard on screen without an action', () => {
  render(<AgentPickerDock sessionId="s" shown terminal={fakeTerminal(page('repo-typed')).terminal} answerable guard={async () => true}/>);
  expect(screen.getByRole('region').textContent).toContain('octo/demo');
  expect(screen.queryByRole('button', {name: new RegExp(t('filesContinue'))})).toBeNull();
});
