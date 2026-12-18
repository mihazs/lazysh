// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { cleanupNativeMocks } from './test/nativeCoreMock';
import AppleSpeechModelSettings from './AppleSpeechModelSettings';

vi.mock('@tauri-apps/api/core', async original => (await import('./test/nativeCoreMock')).mockNativeCore(original));
afterEach(() => { cleanupNativeMocks(); vi.restoreAllMocks(); vi.resetAllMocks(); localStorage.clear(); });
const calls = (name: string) => vi.mocked(invoke).mock.calls.filter(([command]) => command === name);
const button = (name: string) => screen.findByRole('button', { name }) as Promise<HTMLButtonElement>;
function native(overrides: Record<string, unknown> = {}) {
  const capability = { available: true, reason: 'On-device speech', supportedLanguages: ['en-US', 'pt-BR'], installedLanguages: [] as string[], reservedLanguages: [] as string[], ...overrides };
  let finish!: () => void, fail!: (error: Error) => void;
  vi.mocked(invoke).mockImplementation((command: string) => {
    if (command === 'apple_speech_capability') return Promise.resolve({ ...capability }) as never;
    if (command === 'apple_speech_install' || command === 'apple_speech_remove')
      return new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; }) as never;
    return Promise.resolve() as never;
  });
  return { capability, finish: () => finish(), fail: () => fail(new Error('Native Apple failure')) };
}

it('installs only on explicit click for the chosen language, then releases it, without a session', async () => {
  const fixture = native(); render(<AppleSpeechModelSettings disabled={false} />);
  const download = await button('Download Apple speech language');
  expect(screen.getByText('On-device speech')).toBeTruthy();
  expect(calls('apple_speech_install')).toEqual([]);
  fireEvent.change(screen.getByLabelText('Apple speech language'), { target: { value: 'pt-BR' } });
  fireEvent.click(download);
  expect(calls('apple_speech_install')[0][1]).toEqual({ language: 'pt-BR', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(screen.getByRole('status').textContent).toBe('Downloading Apple speech assets…');
  expect(download.disabled).toBe(true);
  Object.assign(fixture.capability, { installedLanguages: ['pt-BR'], reservedLanguages: ['pt-BR'] });
  await act(async () => fixture.finish());
  expect(screen.getByText('Language assets are installed.')).toBeTruthy();
  expect(screen.getByLabelText('Apple speech language')).toHaveProperty('value', 'pt-BR');
  const release = await button('Release Apple speech language');
  expect(release.disabled).toBe(false);
  fireEvent.click(release);
  expect(calls('apple_speech_remove')[0][1]).toMatchObject({ language: 'pt-BR' });
  Object.assign(fixture.capability, { installedLanguages: [], reservedLanguages: [] });
  await act(async () => fixture.finish());
  await waitFor(() => expect(release.disabled).toBe(true));
});
it('cancels its own pending install and shows a failed install without losing the controls', async () => {
  const fixture = native(); render(<AppleSpeechModelSettings disabled={false} />);
  fireEvent.click(await button('Download Apple speech language'));
  const { requestId } = calls('apple_speech_install')[0][1] as { requestId: string };
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(calls('apple_speech_cancel')[0][1]).toEqual({ requestId });
  await act(async () => fixture.fail());
  expect((await screen.findByRole('alert')).textContent).toBe('Native Apple failure');
  expect((screen.getByRole('button', { name: 'Download Apple speech language' }) as HTMLButtonElement).disabled).toBe(false);
});
it('keeps every control locked while Voice records or transcribes', async () => {
  native({ installedLanguages: ['en-US'], reservedLanguages: ['en-US'] });
  const view = render(<AppleSpeechModelSettings disabled />);
  const release = await button('Release Apple speech language');
  expect(release.disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Download Apple speech language' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Apple speech language') as HTMLSelectElement).disabled).toBe(true);
  view.rerender(<AppleSpeechModelSettings disabled={false} />);
  expect(release.disabled).toBe(false);
});
it('cancels only its own request when closed mid-install and never a foreign one', async () => {
  native(); const view = render(<AppleSpeechModelSettings disabled={false} />);
  fireEvent.click(await button('Download Apple speech language'));
  const { requestId } = calls('apple_speech_install')[0][1] as { requestId: string };
  view.unmount();
  expect(calls('apple_speech_cancel').map(call => call[1])).toEqual([{ requestId }]);
  const idle = render(<AppleSpeechModelSettings disabled={false} />);
  await button('Download Apple speech language'); idle.unmount();
  expect(calls('apple_speech_cancel')).toHaveLength(1);
});
it('shows the native reason and offers no install when Apple speech is unavailable', async () => {
  native({ available: false, reason: 'Apple SpeechAnalyzer requires a supported iOS device.', supportedLanguages: [] });
  render(<AppleSpeechModelSettings disabled={false} />);
  expect(await screen.findByText('Apple SpeechAnalyzer requires a supported iOS device.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Download Apple speech language' }) as HTMLButtonElement).disabled).toBe(true);
  expect(calls('apple_speech_install')).toEqual([]);
});
it('rejects a malformed native capability instead of rendering it', async () => {
  native({ supportedLanguages: ['en US!'] }); render(<AppleSpeechModelSettings disabled={false} />);
  expect((await screen.findByRole('alert')).textContent).toBe('Invalid Apple speech availability response.');
});
