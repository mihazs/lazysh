// @vitest-environment jsdom
import {act, cleanup, fireEvent, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {publishComposerControl} from './agentDialogAnswer';
import type {DialogAnswer} from './ChatTerminalInput';
import {mountPicker} from './test/mountPicker';
import {screenOf, styledScreen} from './test/openCodeScreens';

const tabRows = async (tab: string, cols = 100) =>
  screenOf(await styledScreen(`claude-settings/claude-2.1.326-settings-${tab}.ansi`, cols)).rows;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', {name});
const clickWhenReady = async (name: string) => {
  await waitFor(() => expect(button(name).disabled).toBe(false));
  fireEvent.click(button(name));
};

function bindSettings(answer: (action: DialogAnswer) => Promise<boolean>, supported = true) {
  act(() => publishComposerControl('s', {
    ready: true, busy: false, failed: false, claudeSettingsTabs: supported,
    send: vi.fn(), stop: vi.fn(), retry: vi.fn(), answer, cycleMode: async () => undefined,
  }));
}

afterEach(() => {act(() => publishComposerControl('s', undefined)); cleanup();});

it('visits the verified intermediate Claude tab, opens Usage, and closes without Enter', async () => {
  const status = await tabRows('status'), config = await tabRows('config', 40), usage = await tabRows('usage', 40);
  const {screenOf: term, guard} = mountPicker(status);
  const redraws = [config, usage, [...usage, '─'.repeat(40), '❯ ', '─'.repeat(40)]];
  const inputs: DialogAnswer[] = [];
  bindSettings(async action => {
    inputs.push(action);
    term.set(redraws[inputs.length - 1]);
    return true;
  });
  expect(button('Status').getAttribute('aria-current')).toBe('true');
  await clickWhenReady('Usage');
  await waitFor(() => expect(button('Usage').getAttribute('aria-current')).toBe('true'));
  await clickWhenReady('Close settings');
  await waitFor(() => expect(screen.queryByRole('region', {name: 'Claude Settings'})).toBeNull());
  expect(inputs).toEqual([
    {kind: 'pick', rows: 1, enter: false, across: true, seen: status.map(row => row.trimEnd())},
    {kind: 'pick', rows: 1, enter: false, across: true, seen: config.map(row => row.trimEnd())},
    {kind: 'dismiss', seen: usage.map(row => row.trimEnd())},
  ]);
  expect(guard).toHaveBeenCalledTimes(3);
});

it('does not send the second tab key if the first reaches an unexpected pane', async () => {
  const status = await tabRows('status'), stats = await tabRows('stats');
  const {screenOf: term} = mountPicker(status);
  const answer = vi.fn(async () => {term.set(stats); return true;});
  bindSettings(answer);
  await clickWhenReady('Usage');
  await waitFor(() => expect(button('Stats').getAttribute('aria-current')).toBe('true'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(answer).toHaveBeenCalledTimes(1);
});

it('requires the same live Settings pane after the input guard and takes no action without support', async () => {
  const status = await tabRows('status'), usage = await tabRows('usage', 40);
  const guard = vi.fn(async () => {term.set(usage); return true;});
  const {screenOf: term} = mountPicker(status, {guard});
  const answer = vi.fn(async () => true);
  bindSettings(answer, false);
  expect(button('Usage').disabled).toBe(true);
  expect(button('Close settings').disabled).toBe(true);
  bindSettings(answer);
  await clickWhenReady('Stats');
  await waitFor(() => expect(button('Usage').getAttribute('aria-current')).toBe('true'));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(answer).not.toHaveBeenCalled();
});
