// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { cleanupNativeMocks } from './test/nativeCoreMock';
import { accessSnapshot, applyAccessStatus } from './access';
import ParakeetModelSettings from './ParakeetModelSettings';
import { parakeetFixture } from './test/parakeetFixture';

vi.mock('@tauri-apps/api/core', async original => ({ ...await (await import('./test/nativeCoreMock')).mockNativeCore(original), Channel:class {onmessage:((event:unknown)=>void)|undefined;} }));
afterEach(() => { cleanupNativeMocks(); vi.useRealTimers(); vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });
type Install = { requestId: string; events: { onmessage: (event: unknown) => void } };
const calls = (name: string) => vi.mocked(invoke).mock.calls.filter(([command]) => command === name);
const install = () => calls('voice_parakeet_install').at(-1)![1] as Install;
const download = () => screen.findByRole('button', { name: 'Download Parakeet model' }) as Promise<HTMLButtonElement>;
const alerts = () => screen.queryAllByRole('alert');

it('downloads only on explicit click with bounded request-scoped progress, then removes the model', async () => {
  const fixture = parakeetFixture(); render(<ParakeetModelSettings disabled={false} />);
  const button = await download();
  expect(screen.getByText(/488,140,948 bytes .*Allow 1,647,929,997 bytes/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith('voice_parakeet_install', expect.anything(), expect.anything());
  fireEvent.click(button);
  const request = install();
  expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(Object.keys(request).sort()).toEqual(['events', 'requestId']);
  await act(async () => request.events.onmessage({ ...fixture.status, requestId: crypto.randomUUID(), received: 123 }));
  expect(screen.getByRole('progressbar', { name: 'Parakeet model download' })).toHaveProperty('value', 0);
  await act(async () => request.events.onmessage({ ...fixture.status, received: 123 }));
  expect(screen.getByRole('progressbar', { name: 'Parakeet model download' })).toHaveProperty('value', 123);
  expect(button.disabled).toBe(true);
  Object.assign(fixture.status, { busy: false, stage: 'idle', requestId: null, installed: true, ready: true });
  await act(async () => fixture.install());
  expect(screen.getByText('Parakeet model is ready.')).toBeTruthy();
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Parakeet model' }));
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(invoke).toHaveBeenCalledWith('voice_parakeet_remove', { requestId: expect.any(String) }, expect.anything());
});
it('cancels before install replies and keeps controls blocked until native status releases capacity', async () => {
  const fixture = parakeetFixture(); render(<ParakeetModelSettings disabled={false} />);
  const button = await download(); vi.useFakeTimers();
  fireEvent.click(button);
  const request = install();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => {});
  expect(invoke).toHaveBeenCalledWith('voice_parakeet_cancel', { requestId: request.requestId }, expect.anything());
  await act(async () => { request.events.onmessage({ ...fixture.status, stage: 'downloading', received: 999 }); fixture.failInstall(); });
  expect(screen.getByRole('status').textContent).toContain('Native work is still finishing');
  expect(button.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  expect(alerts()).toEqual([]);
  Object.assign(fixture.status, { busy: false, stage: 'idle', requestId: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(button.disabled).toBe(false);
  expect(calls('voice_parakeet_install')).toHaveLength(1);
});
it('shows a failed install and allows a retry', async () => {
  const fixture = parakeetFixture(); render(<ParakeetModelSettings disabled={false} />);
  const button = await download();
  fireEvent.click(button);
  await act(async () => { Object.assign(fixture.status, { busy: false, stage: 'idle', requestId: null }); fixture.failInstall(); });
  expect((await screen.findByRole('alert')).textContent).toBe('Cancelled native installation');
  expect(button.disabled).toBe(false);
});
it('keeps every control locked while Voice records or transcribes', async () => {
  parakeetFixture({ installed: true, ready: true });
  const view = render(<ParakeetModelSettings disabled />);
  const remove = await screen.findByRole('button', { name: 'Remove Parakeet model' }) as HTMLButtonElement;
  expect(remove.disabled).toBe(true); expect((screen.getByRole('button', { name: 'Download Parakeet model' }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<ParakeetModelSettings disabled={false} />);
  expect(remove.disabled).toBe(false);
});
it('locks while native work it does not own runs and never cancels it', async () => {
  const fixture = parakeetFixture({ installed: true, ready: true, busy: true, stage: 'transcribing', requestId: crypto.randomUUID() });
  vi.useFakeTimers();
  const view = render(<ParakeetModelSettings disabled={false} />);
  await act(async () => {});
  const remove = screen.getByRole('button', { name: 'Remove Parakeet model' }) as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  Object.assign(fixture.status, { busy: false, stage: 'idle', requestId: null });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(remove.disabled).toBe(false);
  view.unmount();
  expect(calls('voice_parakeet_cancel')).toEqual([]);
});
it('cancels only its own request when closed mid-download', async () => {
  parakeetFixture(); const view = render(<ParakeetModelSettings disabled={false} />);
  fireEvent.click(await download());
  const { requestId } = install();
  view.unmount();
  expect(calls('voice_parakeet_cancel')).toEqual([['voice_parakeet_cancel', { requestId }, expect.anything()]]);
});
it('shows the native reason and offers no download when Parakeet is unavailable', async () => {
  parakeetFixture({ available: false, reason: 'Parakeet CPU is unavailable on this platform.' }); render(<ParakeetModelSettings disabled={false} />);
  expect(await screen.findByText('Parakeet CPU is unavailable on this platform.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Download Parakeet model' }) as HTMLButtonElement).disabled).toBe(true);
  expect(calls('voice_parakeet_install')).toEqual([]);
});
it('does not publish a revoked install error after lock and unlock', async () => {
  const fixture = parakeetFixture(); render(<ParakeetModelSettings disabled={false} />);
  fireEvent.click(await download());
  const generation = (locked: boolean) => applyAccessStatus({ initialized:true, supported:true, enabled:true, locked, reason:'',
    generation:String(BigInt(accessSnapshot().status?.generation ?? '0') + 1n), ...(locked ? {} : { nonce:'a'.repeat(64) }) });
  await act(async () => generation(true)); await act(async () => generation(false));
  const before = vi.mocked(invoke).mock.calls.length;
  await act(async () => fixture.failInstall());
  expect(alerts()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(before);
});
it.each(['success', 'failure'])('does not let an older cancel status %s overwrite the newer final idle status', async outcome => {
  const fixture = parakeetFixture(); const implementation = vi.mocked(invoke).getMockImplementation()!;
  let hold = false, finish!: () => void;
  vi.mocked(invoke).mockImplementation((command, args, options) => {
    if (command === 'voice_parakeet_status' && hold) {
      hold = false; const stale = { ...fixture.status };
      return new Promise((resolve, reject) => { finish = () => outcome === 'success' ? resolve(stale) : reject(new Error('Old status failure')); }) as never;
    }
    return implementation(command, args, options);
  });
  render(<ParakeetModelSettings disabled={false} />);
  const button = await download(); vi.useFakeTimers();
  fireEvent.click(button);
  hold = true;
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => {});
  Object.assign(fixture.status, { busy: false, stage: 'idle', requestId: null });
  await act(async () => fixture.failInstall());
  expect(button.disabled).toBe(false);
  await act(async () => finish());
  expect(button.disabled).toBe(false);
  expect(screen.queryByText(/Native work is still finishing/)).toBeNull();
  expect(alerts()).toEqual([]);
});
