// @vitest-environment jsdom
import {renderHook, waitFor} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import {afterEach, expect, it, vi} from 'vitest';
import {LocalUiError} from '../i18n/localError';
import {jsonBytes, relayBridge} from '../test/hostBrowserRelay';
import {decodeDiscovery, discoverHostBrowsers, type AttachRequest} from './attach';
import {useHostBrowser} from './useHostBrowser';
vi.mock('@tauri-apps/api/core', async original => ({...await original<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn()}));
afterEach(() => vi.clearAllMocks());

const chrome = {id: 'chrome-9222', browser: 'chrome', name: 'Google Chrome'};

it('lists what the host prints, whatever the browser kind, and asks the bridge for nothing else', async () => {
  const printed = {schemaVersion: 1, browsers: [chrome, {id: 'firefox-6000', browser: 'firefox', name: 'Firefox'}]};
  vi.mocked(invoke).mockResolvedValue(printed);
  expect(await discoverHostBrowsers(invoke as never, 's1')).toEqual(printed.browsers);
  expect(vi.mocked(invoke).mock.calls).toEqual([['host_browser_discover', {sessionId: 's1'}]]);
  expect(decodeDiscovery({schemaVersion: 1, browsers: []})).toEqual([]);
});

it('refuses a discovery answer that is unversioned, oversize, unknown or not plain text', () => {
  const many = (count: number) => ({schemaVersion: 1, browsers: Array.from({length: count}, () => chrome)});
  expect(decodeDiscovery(many(16))).toHaveLength(16);
  const bad: unknown[] = [
    null, [], {schemaVersion: 2, browsers: []}, {schemaVersion: 1}, {schemaVersion: 1, browsers: 'chrome'}, many(17),
    {schemaVersion: 1, browsers: [{...chrome, browser: 'safari'}]},
    // A port or a path never reaches the picker, and a name or an id that is not text is not trusted.
    {schemaVersion: 1, browsers: [{...chrome, port: 9222}]}, {schemaVersion: 1, browsers: [{id: 'chrome-1', browser: 'chrome'}]},
    {schemaVersion: 1, browsers: [{...chrome, id: '../profile'}]}, {schemaVersion: 1, browsers: [{...chrome, id: 'a'.repeat(65)}]},
    {schemaVersion: 1, browsers: [{...chrome, id: 9222}]}, {schemaVersion: 1, browsers: [{...chrome, name: ''}]},
    {schemaVersion: 1, browsers: [{...chrome, name: 'n'.repeat(129)}]}, {schemaVersion: 1, browsers: [{...chrome, name: 'Chrome‮'}]},
  ];
  for (const answer of bad) expect(() => decodeDiscovery(answer), JSON.stringify(answer)).toThrow(LocalUiError);
});

it('lets a failure of the bridge through unchanged', async () => {
  vi.mocked(invoke).mockRejectedValue({kind: 'remote_command_failed', message: 'HostBrowserDisabled'});
  await expect(discoverHostBrowsers(invoke as never, 's1')).rejects.toEqual({kind: 'remote_command_failed', message: 'HostBrowserDisabled'});
});

const run = (attach?: AttachRequest) => renderHook(() => useHostBrowser({
  sessionId: 's1', canvas: {current: null}, stage: {current: null}, visible: true, attach,
}));

it('starts the browser the user picked and shows the wait for the host as a state of its own, then the live view', async () => {
  const bridge = relayBridge();
  const attach: AttachRequest = {id: 'chrome-9222', kind: 'chrome', acknowledged: true};
  const {result, unmount} = run(attach);
  await waitFor(() => expect(bridge.pulls()).toBe(1));
  expect(bridge.calls('host_browser_start')).toEqual([{sessionId: 's1', viewport: {width: 390, height: 700, scale: 1}, attach}]);
  bridge.push(jsonBytes({type: 'state', state: 'awaitingApproval', capabilities: {attached: true}}));
  await waitFor(() => expect(result.current.phase).toBe('awaitingApproval'));
  expect(result.current.capabilities).toEqual({attached: true});
  await waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(jsonBytes({type: 'state', state: 'running', capabilities: {attached: true}}));
  await waitFor(() => expect(result.current.phase).toBe('connecting'));
  unmount();
});

it.each([
  'AttachNotAcknowledged', 'AttachTargetNotFound', 'AttachRefused', 'BrowserEndpointUnreachable', 'BrowserEndpointInvalid', 'AttachApprovalTimeout', 'BrowserUnsupported',
])('ends with %s as the reason the relay gave', async reason => {
  const bridge = relayBridge();
  const {result, unmount} = run({id: 'chrome-9222', kind: 'chrome', acknowledged: true});
  await waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type: 'closed', reason}));
  await waitFor(() => expect(result.current.phase).toBe('closed'));
  expect(result.current.ended).toEqual({reason});
  unmount();
});

it('starts a managed browser, with no attach, when nothing was picked', async () => {
  const bridge = relayBridge();
  const {unmount} = run();
  await waitFor(() => expect(bridge.pulls()).toBe(1));
  expect(bridge.calls('host_browser_start')[0]).not.toHaveProperty('attach');
  unmount();
});
