// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {AuthSignInBanner} from './AuthSignInBanner';
import {AuthSignInSettings} from './AuthSignInSettings';
import {clearAuthAudit} from './authAudit';
import type {AuthHint} from './authHints';
import {authChoice, setHostAuthChoice} from './authPolicy';
import {signIn} from './authSignIn';
import {api, type AuthTunnelEvent, type AuthUrlInspection} from './bridge';
import {browserWatches} from './browserWatch';
import {onHostBrowserOpenRequest} from './hostBrowser/openRequest';
import * as listeners from './authListeners';
import {t, uiI18n} from './i18n/core';

const session = {sessionId: 'session-1', hostId: 'host-1', hostName: 'Build box'};
const hint = (extra: Partial<AuthHint> = {}): AuthHint => ({id: 'hint', source: 'url', host: 'localhost', port: 8085, path: '/cb', idpHost: 'idp.example', pkce: true, sensitive: false, firstSeenAt: new Date().toISOString(), ...extra});
let onEvent: (event: AuthTunnelEvent) => void;
const confirmed = {state: 'confirmed', listener: {source: 'companion', bind: 'loopback', ownedBySessionUser: true, ageSeconds: 1}} as const;

beforeEach(() => {
  localStorage.clear(); clearAuthAudit(); signIn.clear();
  vi.spyOn(listeners, 'checkAuthListener').mockResolvedValue(confirmed);
  vi.spyOn(api, 'startAuthTunnel').mockImplementation(async (_session, _hint, _consent, handler) => { onEvent = handler; return {id: 'tunnel', sessionId: 'session-1', port: 8085, addresses: ['127.0.0.1']}; });
  vi.spyOn(api, 'stopAuthTunnel').mockResolvedValue();
});
afterEach(async () => { cleanup(); signIn.clear(); vi.restoreAllMocks(); await uiI18n.changeLanguage('en'); });

const banner = () => screen.getByRole('region', {name: 'Sign-in tunnel for Build box'});
async function ask(extra: Partial<AuthHint> = {}) {
  render(<AuthSignInBanner sessionId="session-1"/>);
  await act(async () => { signIn.hint(session, hint(extra)); });
  await screen.findByText(`Sign-in on Build box needs localhost:${extra.port ?? 8085}`, {selector: 'strong'});
}

it('shows nothing for a session with no sign-in, and nothing for another session\'s', async () => {
  render(<AuthSignInBanner sessionId="session-2"/>);
  await act(async () => { signIn.hint(session, hint()); });
  expect(screen.queryByRole('region')).toBeNull();
});

it('names the host and port, the identity provider and what the host listens on, and asks without taking focus', async () => {
  const input = document.body.appendChild(document.createElement('input'));
  input.focus();
  await ask();
  expect(within(banner()).getByText('Sign-in page: idp.example')).toBeTruthy();
  await within(banner()).findByText('The host is listening on port 8085.');
  expect(within(banner()).getByText(/First sign-in noticed/)).toBeTruthy();
  expect(screen.getAllByRole('status').some(status => status.textContent === 'Sign-in on Build box needs localhost:8085')).toBe(true);
  expect(document.activeElement).toBe(input);
  for (const name of ['Allow once', 'Always for this host', 'Deny']) expect(within(banner()).getByRole('button', {name})).toBeTruthy();
  expect(api.startAuthTunnel).not.toHaveBeenCalled();
  input.remove();
});

it('Allow once starts the tunnel with that answer, then shows it ready and closes on its end', async () => {
  await ask();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Allow once'}));
  await within(banner()).findByText('Tunnel ready on localhost:8085. Open the sign-in link from the terminal on this device.', {selector: 'strong'});
  expect(vi.mocked(api.startAuthTunnel).mock.calls[0].slice(0, 3)).toEqual(['session-1', expect.objectContaining({port: 8085, evidence: 'url'}), {kind: 'allow', confirmRisky: false}]);
  expect(authChoice('host-1', 'tunnel')).toBe('ask');
  act(() => onEvent({type: 'callback'}));
  await within(banner()).findByText('The sign-in reached Build box. Closing the tunnel on localhost:8085.', {selector: 'strong'});
  expect(within(banner()).queryByRole('button', {name: 'Stop'})).toBeNull();
  act(() => onEvent({type: 'ended', reason: 'callbackDelivered'}));
  await within(banner()).findByText('Sign-in finished on Build box. The tunnel on localhost:8085 is closed.', {selector: 'strong'});
  fireEvent.click(within(banner()).getByRole('button', {name: 'Dismiss'}));
  expect(screen.queryByRole('region')).toBeNull();
});

it('Stop asks the engine to close a running tunnel', async () => {
  await ask();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Allow once'}));
  fireEvent.click(await within(banner()).findByRole('button', {name: 'Stop'}));
  expect(api.stopAuthTunnel).toHaveBeenCalledWith('session-1', 'tunnel');
});

it('Always for this host remembers the choice for this host only', async () => {
  await ask();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Always for this host'}));
  await waitFor(() => expect(api.startAuthTunnel).toHaveBeenCalled());
  expect(authChoice('host-1', 'tunnel')).toBe('always');
  expect(authChoice('host-2', 'tunnel')).toBe('ask');
});

it('Deny starts nothing and removes the notice', async () => {
  await ask();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Deny'}));
  expect(screen.queryByRole('region')).toBeNull();
  expect(api.startAuthTunnel).not.toHaveBeenCalled();
});

it('a host set to Never shows one explanation and never a button that starts a tunnel', async () => {
  setHostAuthChoice('host-1', 'tunnel', 'never');
  render(<AuthSignInBanner sessionId="session-1"/>);
  await act(async () => { signIn.hint(session, hint()); });
  expect(await screen.findByText(/Sign-in tunnels are off for Build box/, {selector: 'strong'})).toBeTruthy();
  expect(screen.queryByRole('button', {name: /Allow|Always|Tunnel/})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Dismiss'}));
  expect(api.startAuthTunnel).not.toHaveBeenCalled();
});

it('warns about a missing PKCE challenge, an internationalized name, another user\'s listener and a sensitive port', async () => {
  vi.mocked(listeners.checkAuthListener).mockResolvedValue({state: 'confirmed', listener: {source: 'companion', bind: 'wildcard', ownedBySessionUser: false}});
  await ask({pkce: false, idpHost: 'xn--login-9ra.example', sensitive: true, port: 5432});
  await within(banner()).findByText(/Another user|A program of another user/);
  expect(within(banner()).getByText(/does not use PKCE/)).toBeTruthy();
  expect(within(banner()).getByText(/internationalized characters/)).toBeTruthy();
  expect(within(banner()).getByText(/database, cache, remote-access or admin service/)).toBeTruthy();
  expect(within(banner()).queryByRole('button', {name: 'Always for this host'})).toBeNull();
  expect(within(banner()).queryByRole('button', {name: 'Allow once'})).toBeNull();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Tunnel anyway'}));
  await waitFor(() => expect(vi.mocked(api.startAuthTunnel).mock.calls[0][2]).toEqual({kind: 'allow', confirmRisky: true}));
});

it('reports a refused start in plain words and offers another try', async () => {
  vi.mocked(api.startAuthTunnel).mockRejectedValueOnce({kind: 'auth_tunnel_port_busy', message: 'raw'});
  await ask();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Allow once'}));
  expect(await within(banner()).findByText(/Port 8085 is already in use on this device/, {selector: 'strong'})).toBeTruthy();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Try again'}));
  expect(await within(banner()).findByRole('button', {name: 'Allow once'})).toBeTruthy();
});

it.each(['pt-BR', 'es'])('speaks %s for every state without leaving a placeholder or the English sentence', async locale => {
  await uiI18n.changeLanguage(locale);
  render(<AuthSignInBanner sessionId="session-1"/>);
  await act(async () => { signIn.hint(session, hint({pkce: false})); });
  const region = await screen.findByRole('region');
  const asking = region.textContent!;
  expect(asking).toContain('localhost:8085');
  expect(asking).toContain(t('authAllowOnce'));
  expect(asking).not.toMatch(/\{\{|Allow once|Sign-in on/);
  fireEvent.click(within(region).getByRole('button', {name: t('authAllowOnce')}));
  await within(region).findByText(t('authActive', {port: 8085}), {selector: 'strong'});
  act(() => onEvent({type: 'ended', reason: 'forwardingDisabled'}));
  const ended = t('authEndedForwardingDisabled', {host: 'Build box'});
  expect(within(region).getByText(ended, {selector: 'strong'})).toBeTruthy();
  expect(ended).not.toMatch(/\{\{|AllowTcpForwarding no in its SSH server settings/);
  expect(within(region).getByRole('button', {name: t('authDismiss')})).toBeTruthy();
});

it('settings choose the default and each host, list recent sign-ins without any address and clear them', async () => {
  const hosts = [{id: 'host-1', name: 'Build box'}, {id: 'host-2', name: 'Lab'}];
  render(<><AuthSignInBanner sessionId="session-1"/><AuthSignInSettings hosts={hosts}/></>);
  expect(screen.getByText('No sign-in has been noticed since the app opened.')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', {name: 'Auto tunnel for auth callbacks'}), {target: {value: 'always'}});
  expect(authChoice('host-2', 'tunnel')).toBe('always');
  fireEvent.change(screen.getByRole('combobox', {name: 'Build box: auto tunnel for auth callbacks'}), {target: {value: 'never'}});
  expect([authChoice('host-1', 'tunnel'), authChoice('host-2', 'tunnel')]).toEqual(['never', 'always']);
  expect((screen.getByRole('combobox', {name: 'Lab: auto tunnel for auth callbacks'}) as HTMLSelectElement).value).toBe('');
  expect(screen.getAllByRole('option', {name: 'Default (Always)'})).toHaveLength(2);
  await act(async () => { signIn.hint(session, hint()); });
  expect(screen.getByText('Kept from starting by Never: 1')).toBeTruthy();
  const row = screen.getByRole('list', {name: 'Recent sign-ins'}).textContent!;
  expect(row).toContain('Build box, localhost:8085, blocked by Never, nothing ran');
  expect(row).not.toMatch(/idp\.example|https?:|\?/);
  fireEvent.click(screen.getByRole('button', {name: 'Clear list'}));
  expect(screen.getByText('No sign-in has been noticed since the app opened.')).toBeTruthy();
});

const inspection = (ports: number[] = [], host = 'github.com', warnings: AuthUrlInspection['warnings'] = []): AuthUrlInspection => ({host, warnings, callbackPorts: ports, callbackPaths: ports.map(() => '/cb')});
const asked = (url = 'https://github.com/login/device') => act(async () => { await signIn.browserOpen(session, {id: 'r1', url, launcher: 'xdg-open', chain: ['gh', 'zsh']}); });

/** A page with no sign-in redirect, asked for by a host program; returns the spy on the device's opener. */
async function askForPlainPage() {
  vi.spyOn(api, 'inspectAuthUrl').mockResolvedValue(inspection());
  const open = vi.spyOn(api, 'openAuthUrl').mockResolvedValue('opened');
  render(<AuthSignInBanner sessionId="session-1"/>);
  await asked();
  return open;
}

it('asks before a page the host wants opened, says who asked, and opens it on this device once allowed', async () => {
  const open = await askForPlainPage();
  await screen.findByText('Build box wants to open a page on this device: github.com', {selector: 'strong'});
  expect(within(banner()).getByText('Asked by gh through xdg-open.')).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  for (const name of ['Open once', 'Always for this host', 'Deny']) expect(within(banner()).getByRole('button', {name})).toBeTruthy();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Open once'}));
  await within(banner()).findByText('Opened github.com on this device.', {selector: 'strong'});
  expect(open).toHaveBeenCalledWith('session-1', 'https://github.com/login/device', {tunnelId: undefined});
  expect(api.startAuthTunnel).not.toHaveBeenCalled();
});

it('offers a page the host asked for to the Host browser only when it is on, and only a tap sends it there', async () => {
  vi.spyOn(api, 'inspectAuthUrl').mockResolvedValue(inspection());
  const open = vi.spyOn(api, 'openAuthUrl').mockResolvedValue('opened');
  const heard = vi.fn();
  const off = onHostBrowserOpenRequest(heard);
  const view = render(<AuthSignInBanner sessionId="session-1"/>);
  await asked();
  await screen.findByText('Build box wants to open a page on this device: github.com', {selector: 'strong'});
  expect(within(banner()).queryByRole('button', {name: 'Open in host browser'})).toBeNull();
  view.rerender(<AuthSignInBanner sessionId="session-1" hostBrowser/>);
  expect(heard).not.toHaveBeenCalled();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Open in host browser'}));
  expect(heard).toHaveBeenCalledExactlyOnceWith({sessionId: 'session-1', url: 'https://github.com/login/device'});
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByRole('region')).toBeNull();
  off();
});

it('keeps a page that returns to a port on this device, because the Host browser cannot reach it', async () => {
  vi.spyOn(api, 'inspectAuthUrl').mockResolvedValue(inspection([8085]));
  vi.spyOn(api, 'openAuthUrl').mockResolvedValue('opened');
  render(<AuthSignInBanner sessionId="session-1" hostBrowser/>);
  await act(async () => { signIn.hint(session, hint()); });
  await asked('https://github.com/login/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fcb');
  await screen.findByText(/wants to open a page on this device/, {selector: 'strong'});
  expect(within(banner()).queryByRole('button', {name: 'Open in host browser'})).toBeNull();
});

it('says what the page returns to, and what looks wrong with it, before anything starts', async () => {
  vi.spyOn(api, 'inspectAuthUrl').mockResolvedValue(inspection([8085], 'xn--login-9ra.example', ['insecure', 'punycode']));
  vi.spyOn(api, 'openAuthUrl').mockResolvedValue('notified');
  render(<AuthSignInBanner sessionId="session-1"/>);
  await act(async () => { signIn.hint(session, hint({idpHost: 'printed.example'})); });
  await asked('http://xn--login-9ra.example/a?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fcb');
  await screen.findByText(/wants to open a page on this device/, {selector: 'strong'});
  expect(within(banner()).getByText(/returns to localhost:8085/)).toBeTruthy();
  expect(within(banner()).getByText(/plain http/)).toBeTruthy();
  expect(within(banner()).getByText(/internationalized characters/)).toBeTruthy();
  expect(within(banner()).getByText('The command printed a sign-in page on printed.example; this one is on xn--login-9ra.example.')).toBeTruthy();
  expect(api.startAuthTunnel).not.toHaveBeenCalled();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Open once'}));
  await within(banner()).findByText(/Tap the notification to open xn--login-9ra.example on this device\. The tunnel on localhost:8085 waits for the sign-in\./, {selector: 'strong'});
  expect(vi.mocked(api.startAuthTunnel).mock.calls[0].slice(1, 3)).toEqual([expect.objectContaining({port: 8085, path: '/cb', evidence: 'launcher'}), {kind: 'allow', confirmRisky: false}]);
});

it('says why a page that needs two ports cannot open, and copies its address on a tap', async () => {
  const address = 'http://127.0.0.1:5556/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8000%2Fcb';
  const writeText = vi.fn().mockRejectedValueOnce(new Error('refused')).mockResolvedValue(undefined);
  vi.stubGlobal('navigator', {...navigator, clipboard: {writeText}});
  vi.spyOn(api, 'inspectAuthUrl').mockResolvedValue(inspection([5556, 8000], '127.0.0.1'));
  const open = vi.spyOn(api, 'openAuthUrl').mockResolvedValue('opened');
  render(<AuthSignInBanner sessionId="session-1" hostBrowser/>);
  await asked(address);
  await screen.findByText(/127\.0\.0\.1 was not opened on this device\. It needs these localhost ports here: 5556, 8000\./, {selector: 'strong'});
  expect(within(banner()).getByText('Asked by gh through xdg-open.')).toBeTruthy();
  expect(within(banner()).getAllByRole('button').map(button => button.textContent)).toEqual(['Copy address', 'Dismiss']);
  expect(writeText).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(within(banner()).getByRole('button', {name: 'Copy address'})); });
  await act(async () => { fireEvent.click(within(banner()).getByRole('button', {name: 'Clipboard unavailable'})); });
  expect(writeText).toHaveBeenLastCalledWith(address);
  expect(within(banner()).getByRole('button', {name: 'Copied'})).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  expect(api.startAuthTunnel).not.toHaveBeenCalled();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Dismiss'}));
  expect(screen.queryByRole('region')).toBeNull();
});

it('Deny on a page opens nothing, and a host set to Never for pages shows one explanation', async () => {
  const open = await askForPlainPage();
  fireEvent.click(within(banner()).getByRole('button', {name: 'Deny'}));
  expect(screen.queryByRole('region')).toBeNull();
  setHostAuthChoice('host-1', 'browser', 'never');
  await asked();
  expect(await screen.findByText(/Opening pages from Build box on this device is turned off, so github\.com was not opened/, {selector: 'strong'})).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
});

it('settings choose the page choice per host and show what the host has: shim state and who receives its requests', async () => {
  const status = vi.spyOn(api, 'browserShimStatus').mockResolvedValue({installed: false, attached: false});
  vi.spyOn(api, 'startBrowserWatch').mockResolvedValue('watch');
  const hosts = [{id: 'host-1', name: 'Build box'}];
  render(<AuthSignInSettings hosts={hosts} session={{id: 'session-1', hostName: 'Build box'}}/>);
  fireEvent.change(screen.getByRole('combobox', {name: 'Build box: open host browser requests on this device'}), {target: {value: 'never'}});
  expect([authChoice('host-1', 'browser'), authChoice('host-1', 'tunnel')]).toEqual(['never', 'ask']);
  fireEvent.change(screen.getByRole('combobox', {name: 'Open host browser requests on this device'}), {target: {value: 'always'}});
  expect(screen.getByRole('option', {name: 'Default (Always)'})).toBeTruthy();
  expect(await screen.findByText('Not enabled on Build box.')).toBeTruthy();
  expect(screen.queryByText(/lazysh-agent browser-shim/)).toBeNull();
  expect(screen.getByText('This device is not listening for the browser requests of Build box because its choice is Never.')).toBeTruthy();
  status.mockResolvedValue({installed: true, attached: true});
  fireEvent.click(screen.getByRole('button', {name: 'Check again'}));
  expect(await screen.findByText(/Enabled on Build box: pages opened there go to the device that attached last/)).toBeTruthy();
  status.mockResolvedValue(null);
  fireEvent.click(screen.getByRole('button', {name: 'Check again'}));
  expect(await screen.findByText('Build box has no up to date companion yet.')).toBeTruthy();
  status.mockRejectedValue(new Error('exec failed'));
  fireEvent.click(screen.getByRole('button', {name: 'Check again'}));
  expect(await screen.findByText('The browser shim state of Build box could not be read.')).toBeTruthy();
});

it('settings choose per host whether browser requests open on this device or in the Host browser, with no Never', () => {
  render(<AuthSignInSettings hosts={[{id: 'host-1', name: 'Build box'}]}/>);
  const own = screen.getByRole('combobox', {name: 'Build box: where host browser requests open'});
  expect(within(own).getAllByRole('option').map(option => option.textContent)).toEqual(['Default (This device)', 'This device', 'Host browser']);
  fireEvent.change(own, {target: {value: 'always'}});
  expect([authChoice('host-1', 'hostBrowser'), authChoice('host-2', 'hostBrowser')]).toEqual(['always', 'ask']);
  fireEvent.change(screen.getByRole('combobox', {name: 'Where host browser requests open'}), {target: {value: 'always'}});
  expect(screen.getByRole('option', {name: 'Default (Host browser)'})).toBeTruthy();
});

const shimReport = {status: 'report' as const, schemaVersion: 1 as const, action: 'apply' as const, version: '1.2.3', complete: true, recorded: {shim: true, hooks: []}, items: {shim: {state: 'installed' as const, reason: null}, hooks: []}};

it('settings enable the shim from the app and say to restart the shell, with no command to type', async () => {
  const status = vi.spyOn(api, 'browserShimStatus').mockResolvedValue({installed: false, attached: false});
  vi.spyOn(api, 'startBrowserWatch').mockResolvedValue('watch');
  // The host-setup group reads the host with a check; only the apply calls are the shim's.
  const setup = vi.spyOn(api, 'companionSetup').mockImplementation(async (_id, request) => request.action === 'check' ? {status: 'companionTooOld'} : shimReport);
  const applied = () => setup.mock.calls.filter(([, request]) => request.action === 'apply');
  const install = vi.spyOn(api, 'installCompanion');
  render(<AuthSignInSettings hosts={[]} session={{id: 'session-1', hostName: 'Build box'}}/>);
  await screen.findByText('Not enabled on Build box.');
  status.mockResolvedValue({installed: true, attached: false});
  fireEvent.click(screen.getByRole('button', {name: 'Enable'}));
  expect(await screen.findByText('Restart your shell on Build box to apply it.')).toBeTruthy();
  expect(applied()).toEqual([['session-1', {action: 'apply', shim: true}]]);
  expect(install).not.toHaveBeenCalled();
  expect(await screen.findByText(/Enabled on Build box/)).toBeTruthy();
  expect(screen.getByRole('button', {name: 'Repair'})).toBeTruthy();
});

it('settings install the companion first when the host has none, and show why a failed setup failed', async () => {
  vi.spyOn(api, 'browserShimStatus').mockResolvedValue(null);
  vi.spyOn(api, 'startBrowserWatch').mockResolvedValue('watch');
  const install = vi.spyOn(api, 'installCompanion').mockRejectedValue({kind: 'companion_host_network'});
  const setup = vi.spyOn(api, 'companionSetup').mockResolvedValue({status: 'companionTooOld'});
  render(<AuthSignInSettings hosts={[]} session={{id: 'session-1', hostName: 'Build box'}}/>);
  fireEvent.click(await screen.findByRole('button', {name: 'Set up this host'}));
  expect((await screen.findByRole('alert')).textContent).toMatch(/download/i);
  expect(install).toHaveBeenCalledOnce();
  expect(setup.mock.calls.filter(([, request]) => request.action === 'apply')).toEqual([]);
});

it('settings say whether this device receives the host\'s requests, and offer to take them back', async () => {
  vi.spyOn(api, 'browserShimStatus').mockResolvedValue({installed: true, attached: true});
  let events!: (event: import('./bridge').BrowserEvent) => void;
  vi.spyOn(api, 'startBrowserWatch').mockImplementation(async (_session, handler) => { events = handler; return 'watch'; });
  browserWatches.sync([{id: 'session-1', hostId: 'host-1', hostName: 'Build box', connected: true}]);
  render(<AuthSignInSettings hosts={[{id: 'host-1', name: 'Build box'}]} session={{id: 'session-1', hostName: 'Build box'}}/>);
  await waitFor(() => expect(events).toBeTypeOf('function'));
  act(() => events({type: 'ready'}));
  expect(await screen.findByText('This device receives the browser requests of Build box.')).toBeTruthy();
  act(() => events({type: 'closed', reason: 'replaced'}));
  expect(await screen.findByText('Another device took over the browser requests of Build box.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Use this device'}));
  await waitFor(() => expect(api.startBrowserWatch).toHaveBeenCalledTimes(2));
  browserWatches.stopAll();
});

it('settings with no session open say so instead of asking a host', () => {
  const status = vi.spyOn(api, 'browserShimStatus');
  render(<AuthSignInSettings hosts={[]}/>);
  expect(screen.getByText('Open a session to see whether its host has the browser shim.')).toBeTruthy();
  expect(status).not.toHaveBeenCalled();
});
