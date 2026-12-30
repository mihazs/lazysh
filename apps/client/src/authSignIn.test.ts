// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {AuthHint} from './authHints';
import {authAuditSnapshot, clearAuthAudit} from './authAudit';
import type {ListenerVerdict} from './authListeners';
import {authChoice, authPolicyKey, setDefaultAuthChoice, setHostAuthChoice} from './authPolicy';
import {COLLAPSE_MS, createSignIn, DISMISS_MS, EXPIRE_MS, MAX_PER_SESSION, type SignInRequest} from './authSignIn';
import type {AuthTunnelEvent, AuthUrlInspection, AuthUrlOutcome} from './bridge';
import {LocalUiError} from './i18n/localError';

const hint = (port = 8085, extra: Partial<AuthHint> = {}): AuthHint => ({id: `hint-${port}`, source: 'url', host: 'localhost', port, path: '/oauth/callback', idpHost: 'idp.example', pkce: true, sensitive: false, firstSeenAt: new Date().toISOString(), ...extra});
const context = {sessionId: 'session-1', hostId: 'host-1', hostName: 'Build box'};
const confirmed: ListenerVerdict = {state: 'confirmed', listener: {source: 'companion', bind: 'loopback', ownedBySessionUser: true, ageSeconds: 2}};

function harness(verdict: ListenerVerdict | (() => ListenerVerdict) = confirmed) {
  const flows: {onEvent: (event: AuthTunnelEvent) => void}[] = [];
  // The listener question repeats every second for 30 s while the port is empty; this clock lets that pass at once.
  let clock = Date.now();
  const deps = {
    start: vi.fn(async (_session: string, _hint: unknown, _consent: unknown, onEvent: (event: AuthTunnelEvent) => void) => { flows.push({onEvent}); return {id: `tunnel-${flows.length}`}; }),
    stop: vi.fn(async () => {}),
    check: vi.fn(async () => typeof verdict === 'function' ? verdict() : verdict),
    inspect: vi.fn(async (_url: string): Promise<AuthUrlInspection> => ({host: 'docs.example', warnings: [], callbackPorts: [], callbackPaths: []})),
    openAuth: vi.fn(async (_sessionId: string, _url: string, _tunnelId?: string): Promise<AuthUrlOutcome> => 'opened'),
    openWeb: vi.fn(async () => {}),
    confirm: {now: () => clock, sleep: async (ms: number) => { clock += ms; }},
  };
  return {deps, flows, signIn: createSignIn(deps)};
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const only = (signIn: ReturnType<typeof harness>['signIn']): SignInRequest => { const [request] = signIn.snapshot(); return request; };

beforeEach(() => { localStorage.clear(); clearAuthAudit(); });
afterEach(() => { vi.useRealTimers(); });

it('asks first: a printed callback shows a request and starts nothing until the user allows', async () => {
  const {deps, signIn} = harness();
  signIn.hint(context, hint());
  await settle();
  expect(only(signIn)).toMatchObject({phase: 'asking', visible: true, listener: 'confirmed', otherUser: false});
  expect(deps.start).not.toHaveBeenCalled();
  signIn.allow(only(signIn).key);
  await settle();
  expect(deps.start).toHaveBeenCalledTimes(1);
  // The engine gets a port, a path and the user's answer; the evidence is the printed URL, never a bare listener.
  expect(deps.start.mock.calls[0].slice(0, 3)).toEqual(['session-1', {port: 8085, path: '/oauth/callback', evidence: 'url', confirmed: true, owner: 'sessionUser'}, {kind: 'allow', confirmRisky: false}]);
  expect(only(signIn)).toMatchObject({phase: 'active', tunnelId: 'tunnel-1'});
  expect(authChoice('host-1', 'tunnel')).toBe('ask');
});

it('a denied sign-in never starts a tunnel, opens a page or asks the host again about that port', async () => {
  const {deps, signIn} = harness();
  signIn.hint(context, hint());
  await settle();
  signIn.deny(only(signIn).key);
  await settle();
  expect(signIn.snapshot()).toEqual([]);
  expect(deps.start).not.toHaveBeenCalled();
  expect(deps.openAuth).not.toHaveBeenCalled();
  expect(deps.openWeb).not.toHaveBeenCalled();
  expect(authAuditSnapshot().entries).toMatchObject([{hostName: 'Build box', port: 8085, decision: 'denied', outcome: 'none'}]);
});

it('Always for this host remembers the host, starts the flow and then starts later flows by itself once the host confirms them', async () => {
  const {deps, signIn} = harness();
  signIn.hint(context, hint(8085));
  await settle();
  signIn.allow(only(signIn).key, {always: true});
  await settle();
  expect(authChoice('host-1', 'tunnel')).toBe('always');
  expect(authChoice('host-2', 'tunnel')).toBe('ask');
  expect(deps.start.mock.calls[0][2]).toEqual({kind: 'allow', confirmRisky: false});
  signIn.hint(context, hint(1455));
  await settle();
  expect(deps.start).toHaveBeenCalledTimes(2);
  expect(deps.start.mock.calls[1][1]).toMatchObject({port: 1455, confirmed: true});
  expect(deps.start.mock.calls[1][2]).toEqual({kind: 'policy', policy: 'always'});
  expect(signIn.snapshot().find(request => request.hint.port === 1455)).toMatchObject({phase: 'active', automatic: true, visible: true});
  expect(authAuditSnapshot().entries.map(row => row.decision)).toEqual(['automatic', 'always']);
});

it('Always still asks when the host has not confirmed the port, or the listener is another user\'s, or the port is sensitive', async () => {
  setHostAuthChoice('host-1', 'tunnel', 'always');
  for (const [verdict, extra] of [
    [{state: 'absent'} as ListenerVerdict, {}],
    [{state: 'stale', listener: confirmed.listener} as ListenerVerdict, {}],
    [{state: 'confirmed', listener: {...confirmed.listener!, ownedBySessionUser: false}} as ListenerVerdict, {}],
    [confirmed, {sensitive: true}],
  ] as const) {
    const {deps, signIn} = harness(verdict);
    signIn.hint(context, hint(5432, extra));
    await settle();
    expect(only(signIn)).toMatchObject({phase: 'asking', visible: true});
    expect(deps.start).not.toHaveBeenCalled();
  }
});

it('falls back to asking when the engine asks even though the policy says Always', async () => {
  setHostAuthChoice('host-1', 'tunnel', 'always');
  const {deps, signIn} = harness();
  deps.start.mockRejectedValueOnce({kind: 'auth_tunnel_consent_required', message: 'Ask the user first'});
  signIn.hint(context, hint());
  await settle();
  expect(only(signIn)).toMatchObject({phase: 'asking', automatic: false, visible: true});
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn).phase).toBe('active');
});

it('Never keeps a denied host silent: no request, no listener question, no tunnel, one explanation per host', async () => {
  setHostAuthChoice('host-1', 'tunnel', 'never');
  const {deps, signIn} = harness();
  signIn.hint(context, hint(8085));
  signIn.hint(context, hint(1455));
  await settle();
  expect(deps.check).not.toHaveBeenCalled();
  expect(deps.start).not.toHaveBeenCalled();
  expect(signIn.snapshot().map(request => [request.phase, request.hint.port])).toEqual([['blocked', 8085]]);
  expect(authAuditSnapshot()).toMatchObject({blocked: 2});
  signIn.allow(only(signIn).key);
  expect(deps.start).not.toHaveBeenCalled();
});

it('the default choice applies to a host without its own choice, and a host\'s own choice wins', async () => {
  setDefaultAuthChoice('tunnel', 'never');
  setHostAuthChoice('host-2', 'tunnel', 'ask');
  const {signIn} = harness();
  signIn.hint(context, hint());
  signIn.hint({...context, sessionId: 'session-2', hostId: 'host-2', hostName: 'Other'}, hint());
  await settle();
  expect(signIn.snapshot().map(request => [request.hostId, request.phase])).toEqual([['host-1', 'blocked'], ['host-2', 'asking']]);
});

it('a sensitive port needs the stronger confirmation and is never remembered as Always', async () => {
  const {deps, signIn} = harness();
  signIn.hint(context, hint(5432, {sensitive: true}));
  await settle();
  const {key} = only(signIn);
  signIn.allow(key);
  signIn.allow(key, {always: true});
  expect(deps.start).not.toHaveBeenCalled();
  signIn.allow(key, {always: true, confirmRisky: true});
  await settle();
  expect(deps.start.mock.calls[0][2]).toEqual({kind: 'allow', confirmRisky: true});
  expect(authChoice('host-1', 'tunnel')).toBe('ask');
});

it('another user\'s listener is tunnelled only when asked each time, and tells the engine', async () => {
  const {deps, signIn} = harness({state: 'confirmed', listener: {source: 'companion', bind: 'wildcard', ownedBySessionUser: false}});
  signIn.hint(context, hint(53000));
  await settle();
  signIn.allow(only(signIn).key, {always: true});
  await settle();
  expect(authChoice('host-1', 'tunnel')).toBe('ask');
  expect(deps.start.mock.calls[0][1]).toMatchObject({port: 53000, owner: 'otherUser'});
});

it('a bare announcement asks only once a listener confirms it, and vanishes when none does', async () => {
  const {deps, signIn} = harness({state: 'absent'});
  signIn.hint(context, hint(1455, {source: 'announcement', idpHost: undefined}));
  expect(signIn.snapshot()[0]).toMatchObject({visible: false});
  await vi.waitFor(() => expect(signIn.snapshot()).toEqual([]), {timeout: 3000});
  expect(deps.start).not.toHaveBeenCalled();
  expect(authAuditSnapshot().entries).toEqual([]);
  const confirmedOne = harness();
  confirmedOne.signIn.hint(context, hint(1455, {source: 'announcement'}));
  await settle();
  expect(only(confirmedOne.signIn)).toMatchObject({phase: 'asking', visible: true});
});

it('shrinks an unanswered request after a minute and drops it, as not answered, after ten', async () => {
  vi.useFakeTimers();
  const {deps, signIn} = harness();
  signIn.hint(context, hint());
  await vi.advanceTimersByTimeAsync(0);
  expect(only(signIn).collapsed).toBe(false);
  await vi.advanceTimersByTimeAsync(COLLAPSE_MS);
  expect(only(signIn)).toMatchObject({collapsed: true, phase: 'asking'});
  signIn.expand(only(signIn).key);
  expect(only(signIn).collapsed).toBe(false);
  await vi.advanceTimersByTimeAsync(EXPIRE_MS);
  expect(signIn.snapshot()).toEqual([]);
  expect(deps.start).not.toHaveBeenCalled();
  expect(authAuditSnapshot().entries).toMatchObject([{decision: 'expired', outcome: 'none'}]);
});

it('follows the tunnel to its end: the callback, the close, the audit outcome and the clean-up of the notice', async () => {
  vi.useFakeTimers();
  const {flows, signIn} = harness();
  signIn.hint(context, hint());
  await vi.advanceTimersByTimeAsync(0);
  signIn.allow(only(signIn).key);
  await vi.advanceTimersByTimeAsync(0);
  flows[0].onEvent({type: 'callback'});
  expect(only(signIn)).toMatchObject({phase: 'active', callback: true});
  flows[0].onEvent({type: 'ended', reason: 'callbackDelivered'});
  expect(only(signIn)).toMatchObject({phase: 'ended', reason: 'callbackDelivered'});
  expect(authAuditSnapshot().entries[0]).toMatchObject({decision: 'allowed', outcome: 'completed'});
  await vi.advanceTimersByTimeAsync(DISMISS_MS);
  expect(signIn.snapshot()).toEqual([]);
});

it.each([
  ['timeout', 'timeout'], ['cancelled', 'stopped'], ['sessionEnded', 'stopped'], ['lockEnded', 'stopped'],
  ['hostStoppedListening', 'hostStopped'], ['forwardingDisabled', 'noForwarding'], ['controlConnectionLost', 'connectionLost'],
] as const)('records a tunnel that ended with %s as %s', async (reason, outcome) => {
  const {flows, signIn} = harness();
  signIn.hint(context, hint());
  await settle();
  signIn.allow(only(signIn).key);
  await settle();
  flows[0].onEvent({type: 'ended', reason});
  expect(authAuditSnapshot().entries[0].outcome).toBe(outcome);
});

it('stopping asks the engine to close the tunnel and leaves the notice to its end event', async () => {
  const {deps, flows, signIn} = harness();
  signIn.hint(context, hint());
  await settle();
  signIn.allow(only(signIn).key);
  await settle();
  signIn.stop(only(signIn).key);
  expect(deps.stop).toHaveBeenCalledWith('session-1', 'tunnel-1');
  flows[0].onEvent({type: 'ended', reason: 'cancelled'});
  expect(only(signIn)).toMatchObject({phase: 'ended', reason: 'cancelled'});
});

it('reports a start the device refuses, offers another try and keeps no raw text for kinds it knows', async () => {
  const {deps, signIn} = harness();
  deps.start.mockRejectedValueOnce({kind: 'auth_tunnel_port_busy', message: 'Another program on this device uses port 8085'});
  signIn.hint(context, hint());
  await settle();
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn)).toMatchObject({phase: 'failed', failure: 'auth_tunnel_port_busy'});
  expect(authAuditSnapshot().entries[0].outcome).toBe('failed');
  signIn.retry(only(signIn).key);
  expect(only(signIn)).toMatchObject({phase: 'asking', failure: undefined});
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn).phase).toBe('active');
});

it('closes a tunnel that started after the user already dismissed the request', async () => {
  const {deps, signIn} = harness();
  let finish!: (value: {id: string}) => void;
  deps.start.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  signIn.hint(context, hint());
  await settle();
  signIn.allow(only(signIn).key);
  signIn.dismiss(only(signIn).key);
  finish({id: 'late'});
  await settle();
  expect(deps.stop).toHaveBeenCalledWith('session-1', 'late');
  expect(signIn.snapshot()).toEqual([]);
});

it('an end event that arrives before the start answer is not overwritten by it', async () => {
  const {deps, signIn} = harness();
  deps.start.mockImplementationOnce(async (_s, _h, _c, onEvent) => { onEvent({type: 'ended', reason: 'hostStoppedListening'}); return {id: 'quick'}; });
  signIn.hint(context, hint());
  await settle();
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn)).toMatchObject({phase: 'ended', reason: 'hostStoppedListening', tunnelId: 'quick'});
});

it('caps the requests of one session and keeps repeated hints for the same port as one request', async () => {
  const {signIn} = harness({state: 'absent'});
  for (let port = 3000; port < 3000 + MAX_PER_SESSION + 3; port++) signIn.hint(context, hint(port));
  signIn.hint(context, hint(3000, {pkce: false}));
  expect(signIn.snapshot()).toHaveLength(MAX_PER_SESSION);
  expect(signIn.snapshot()[0].hint.pkce).toBe(false);
  await settle();
});

it('ends the requests of sessions that are gone and everything when asked to clear', async () => {
  const {signIn} = harness();
  signIn.hint(context, hint(8085));
  signIn.hint({...context, sessionId: 'session-2'}, hint(8086));
  await settle();
  signIn.retain(new Set(['session-2']));
  expect(signIn.snapshot().map(request => request.sessionId)).toEqual(['session-2']);
  signIn.clear();
  expect(signIn.snapshot()).toEqual([]);
});

it('never keeps an address, a query, a code or a state: requests, audit and storage hold only fixed fields', async () => {
  const {deps, signIn} = harness();
  const leaky = {...hint(), query: 'code=SECRET-CODE&state=SECRET-STATE', url: 'https://idp.example/a?code=SECRET-CODE&state=SECRET-STATE'} as AuthHint;
  signIn.hint(context, leaky);
  await settle();
  signIn.allow(only(signIn).key, {always: true});
  await settle();
  const dump = JSON.stringify({requests: signIn.snapshot(), audit: authAuditSnapshot(), storage: localStorage.getItem(authPolicyKey), calls: deps.start.mock.calls.map(call => call.slice(0, 3))});
  expect(dump).not.toMatch(/SECRET|code=|state=|\?/);
});

it('opens an ordinary link as before, a sign-in link only once its tunnel runs, and never before', async () => {
  const {deps, signIn} = harness();
  await signIn.openLink('session-1', 'https://docs.example/page');
  expect(deps.openWeb).toHaveBeenCalledWith('https://docs.example/page');
  expect(deps.openAuth).not.toHaveBeenCalled();
  deps.inspect.mockResolvedValue({host: 'idp.example', warnings: [], callbackPorts: [8085], callbackPaths: ['/cb']});
  const link = 'https://idp.example/a?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fcb';
  await expect(signIn.openLink('session-1', link)).rejects.toBeInstanceOf(LocalUiError);
  expect(deps.openAuth).not.toHaveBeenCalled();
  signIn.hint(context, hint(8085));
  await settle();
  await expect(signIn.openLink('session-1', link)).rejects.toBeInstanceOf(LocalUiError);
  signIn.allow(only(signIn).key);
  await settle();
  await signIn.openLink('session-1', link);
  expect(deps.openAuth).toHaveBeenCalledWith('session-1', link, 'tunnel-1');
  expect(deps.openWeb).toHaveBeenCalledTimes(1);
});

it('says why a tapped link that needs two ports cannot open, and opens and tunnels nothing, even over a running tunnel', async () => {
  const {deps, signIn} = harness();
  signIn.hint(context, hint(5556));
  await settle();
  signIn.allow(only(signIn).key);
  await settle();
  deps.inspect.mockResolvedValue({host: '127.0.0.1', warnings: [], callbackPorts: [5556, 8000], callbackPaths: ['/auth', '/cb']});
  await expect(signIn.openLink('session-1', 'http://127.0.0.1:5556/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8000%2Fcb')).rejects.toThrow(/localhost ports on this device: 5556, 8000\. A sign-in tunnel carries only one callback/);
  expect(deps.openWeb).not.toHaveBeenCalled();
  expect(deps.openAuth).not.toHaveBeenCalled();
  expect(deps.start).toHaveBeenCalledTimes(1);
});

it('lets a link the checker cannot read, and any link in a local terminal, go to the ordinary opener', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockRejectedValue(new Error('Invalid browser URL'));
  await signIn.openLink('session-1', 'not a url');
  await signIn.openLink('local:1', 'https://idp.example/a?redirect_uri=http%3A%2F%2Flocalhost%3A8085');
  expect(deps.openWeb).toHaveBeenCalledTimes(2);
  expect(deps.inspect).toHaveBeenCalledTimes(1);
});

// A page a program on the host asked to open (the browser shim).
const frame = (id = 'r1', url = 'https://github.com/login/device') => ({id, url, launcher: 'xdg-open', chain: ['gh', 'zsh']});
const page = (ports: number[] = [], host = 'github.com', warnings: AuthUrlInspection['warnings'] = []): AuthUrlInspection => ({host, warnings, callbackPorts: ports, callbackPaths: ports.map(() => '/oauth/callback')});

it('asks before a page the host wants opened, opens it on this device only once allowed, and starts no tunnel it does not need', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page());
  await signIn.browserOpen(context, frame());
  expect(only(signIn)).toMatchObject({phase: 'asking', visible: true, page: {host: 'github.com', command: 'gh', launcher: 'xdg-open'}, hint: {port: 0}});
  expect(deps.openAuth).not.toHaveBeenCalled();
  signIn.allow(only(signIn).key);
  await settle();
  expect(deps.openAuth).toHaveBeenCalledWith('session-1', 'https://github.com/login/device', undefined);
  expect(deps.start).not.toHaveBeenCalled();
  expect(only(signIn)).toMatchObject({phase: 'ended', reason: 'opened', opened: 'opened'});
  expect(authAuditSnapshot().entries).toMatchObject([{hostName: 'Build box', page: 'github.com', port: 0, decision: 'allowed', outcome: 'opened'}]);
  expect(authChoice('host-1', 'browser')).toBe('ask');
});

it('binds the port a page returns to before the page opens, and the page then waits on a running tunnel', async () => {
  const {deps, flows, signIn} = harness();
  const order: string[] = [];
  deps.inspect.mockResolvedValue(page([8085]));
  deps.start.mockImplementationOnce(async (_session, _hint, _consent, onEvent) => { flows.push({onEvent}); order.push('tunnel'); return {id: 'tunnel-1'}; });
  deps.openAuth.mockImplementation(async () => { order.push('page'); return 'opened'; });
  await signIn.browserOpen(context, frame('r1', 'https://idp.example/a?redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Foauth%2Fcallback'));
  signIn.allow(only(signIn).key);
  await settle();
  expect(order).toEqual(['tunnel', 'page']);
  // Launcher evidence, the user's answer, and the callback path the page named.
  expect(deps.start.mock.calls[0].slice(1, 3)).toEqual([{port: 8085, path: '/oauth/callback', evidence: 'launcher', confirmed: false, owner: 'unknown'}, {kind: 'allow', confirmRisky: false}]);
  expect(only(signIn)).toMatchObject({phase: 'active', opened: 'opened', tunnelId: 'tunnel-1'});
  expect(signIn.isListening('session-1', 8085)).toBe(true);
  flows[0].onEvent({type: 'ended', reason: 'callbackDelivered'});
  expect(authAuditSnapshot().entries[0]).toMatchObject({decision: 'allowed', outcome: 'completed'});
});

it('never opens a page whose tunnel could not start, and closes a tunnel whose page could not open', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([8085]));
  deps.start.mockRejectedValueOnce({kind: 'auth_tunnel_port_busy', message: 'raw'});
  await signIn.browserOpen(context, frame());
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn)).toMatchObject({phase: 'failed', failure: 'auth_tunnel_port_busy'});
  expect(deps.openAuth).not.toHaveBeenCalled();
  signIn.retry(only(signIn).key);
  deps.openAuth.mockRejectedValueOnce('lazysh is not in front and its notifications are off.');
  signIn.allow(only(signIn).key);
  await settle();
  expect(deps.stop).toHaveBeenCalledWith('session-1', 'tunnel-1');
  expect(only(signIn)).toMatchObject({phase: 'failed', failure: 'open_failed'});
});

it('a host set to Never for pages, or for the tunnel a page needs, opens nothing and starts nothing', async () => {
  for (const [kind, port] of [['browser', 0], ['tunnel', 8085]] as const) {
    localStorage.clear(); clearAuthAudit();
    setHostAuthChoice('host-1', kind, 'never');
    if (kind === 'tunnel') setHostAuthChoice('host-1', 'browser', 'always');
    const {deps, signIn} = harness();
    deps.inspect.mockResolvedValue(page(port ? [port] : []));
    await signIn.browserOpen(context, frame());
    await settle();
    expect(only(signIn)).toMatchObject({phase: 'blocked', visible: true});
    expect(only(signIn).page?.url).toBe('');
    signIn.allow(only(signIn).key);
    expect(deps.openAuth).not.toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
    expect(authAuditSnapshot()).toMatchObject({blocked: 1, entries: [{decision: 'blocked', outcome: 'none'}]});
  }
});

it('Always for pages opens one at once with a notice, and still asks when the page also needs a tunnel the host asks about', async () => {
  setHostAuthChoice('host-1', 'browser', 'always');
  const plain = harness();
  plain.deps.inspect.mockResolvedValue(page());
  await plain.signIn.browserOpen(context, frame());
  await settle();
  expect(plain.deps.openAuth).toHaveBeenCalledTimes(1);
  expect(only(plain.signIn)).toMatchObject({visible: true, phase: 'ended', reason: 'opened', automatic: true});
  expect(authAuditSnapshot().entries[0].decision).toBe('automatic');
  // Ask for the tunnel is the weaker choice: one question covers the page and its port.
  const tunnelled = harness();
  tunnelled.deps.inspect.mockResolvedValue(page([8085]));
  await tunnelled.signIn.browserOpen(context, frame('r2'));
  await settle();
  expect(only(tunnelled.signIn)).toMatchObject({phase: 'asking', visible: true});
  expect(tunnelled.deps.openAuth).not.toHaveBeenCalled();
  setHostAuthChoice('host-1', 'tunnel', 'always');
  const both = harness();
  both.deps.inspect.mockResolvedValue(page([8085]));
  await both.signIn.browserOpen(context, frame('r3'));
  await settle();
  expect(both.deps.start.mock.calls[0][2]).toEqual({kind: 'policy', policy: 'always'});
  expect(both.deps.openAuth).toHaveBeenCalledTimes(1);
});

it('with the host browser as the target, Always opens a plain page there and says so; Ask, a callback port or an off tool keep it on this device', async () => {
  setHostAuthChoice('host-1', 'hostBrowser', 'always');
  const run = (ports: number[], taken: boolean) => {
    const {deps} = harness();
    deps.inspect.mockResolvedValue(page(ports));
    const openHost = vi.fn(() => taken);
    return {deps, openHost, signIn: createSignIn({...deps, openHost})};
  };
  // Ask never opens without a tap, wherever the target points.
  const asking = run([], true);
  await asking.signIn.browserOpen(context, frame());
  expect(asking.openHost).not.toHaveBeenCalled();
  expect(only(asking.signIn)).toMatchObject({phase: 'asking'});
  setHostAuthChoice('host-1', 'browser', 'always');
  const hosted = run([], true);
  await hosted.signIn.browserOpen(context, frame());
  expect(hosted.openHost).toHaveBeenCalledWith('session-1', 'https://github.com/login/device');
  expect(hosted.deps.openAuth).not.toHaveBeenCalled();
  expect(only(hosted.signIn)).toMatchObject({visible: true, phase: 'ended', reason: 'opened', opened: 'hostBrowser'});
  expect(authAuditSnapshot().entries[0]).toMatchObject({decision: 'automatic', outcome: 'opened'});
  // A page that returns to a device port cannot sign in from the host, and a tool that is off must not lose the page.
  const callback = run([8085], true);
  await callback.signIn.browserOpen(context, frame('r2'));
  expect(callback.openHost).not.toHaveBeenCalled();
  const off = run([], false);
  await off.signIn.browserOpen(context, frame('r3'));
  await settle();
  expect(off.deps.openAuth).toHaveBeenCalledTimes(1);
  expect(only(off.signIn)).toMatchObject({phase: 'ended', opened: 'opened'});
});

it('Always for this host on a page remembers the page and its tunnel for that host', async () => {
  const {signIn, deps} = harness();
  deps.inspect.mockResolvedValue(page([8085]));
  await signIn.browserOpen(context, frame());
  signIn.allow(only(signIn).key, {always: true});
  await settle();
  expect([authChoice('host-1', 'browser'), authChoice('host-1', 'tunnel'), authChoice('host-2', 'browser')]).toEqual(['always', 'always', 'ask']);
});

it('is one request per page, replaces the question a printed address would have asked for the same port, and says when the page is on another host', async () => {
  const {deps, signIn} = harness({state: 'absent'});
  signIn.hint(context, hint(8085, {idpHost: 'printed.example'}));
  await settle();
  expect(signIn.snapshot()).toHaveLength(1);
  deps.inspect.mockResolvedValue(page([8085], 'other.example', ['insecure']));
  await signIn.browserOpen(context, frame());
  await signIn.browserOpen(context, frame());
  expect(signIn.snapshot()).toHaveLength(1);
  expect(only(signIn)).toMatchObject({page: {host: 'other.example', printedHost: 'printed.example', warnings: ['insecure']}});
  expect(authAuditSnapshot().entries.map(row => [row.page, row.decision, row.outcome])).toEqual([['other.example', 'asked', 'pending'], [undefined, 'asked', 'none']]);
});

it('ignores a page the checker rejects, and keeps no part of its address in the audit, the policy or the notice text', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockRejectedValueOnce('Invalid browser URL');
  await signIn.browserOpen(context, frame('bad', 'https://idp.example/?code=SECRET-CODE'));
  expect(signIn.snapshot()).toEqual([]);
  deps.inspect.mockResolvedValue(page([8085], 'idp.example'));
  await signIn.browserOpen(context, frame('ok', 'https://idp.example/a?state=SECRET-STATE&code=SECRET-CODE&redirect_uri=http%3A%2F%2Flocalhost%3A8085%2Fcb'));
  signIn.allow(only(signIn).key, {always: true});
  await settle();
  const request = only(signIn);
  expect({...request, page: {...request.page, url: undefined}}).not.toMatchObject({detail: expect.stringContaining('SECRET')});
  expect(JSON.stringify([authAuditSnapshot(), localStorage.getItem(authPolicyKey), request.hint, {...request.page, url: ''}])).not.toMatch(/SECRET|code=|state=|\?/);
});

it('a page request shrinks and expires like a sign-in request, and a session that closed takes its page requests with it', async () => {
  vi.useFakeTimers();
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page());
  await signIn.browserOpen(context, frame());
  await vi.advanceTimersByTimeAsync(COLLAPSE_MS);
  expect(only(signIn).collapsed).toBe(true);
  await vi.advanceTimersByTimeAsync(EXPIRE_MS);
  expect(signIn.snapshot()).toEqual([]);
  expect(deps.openAuth).not.toHaveBeenCalled();
  await signIn.browserOpen(context, frame('r2'));
  signIn.retain(new Set());
  expect(signIn.snapshot()).toEqual([]);
});

it('a printed address for a port a page request already covers asks nothing more: the page request asks once for both', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([8085], 'idp.example'));
  await signIn.browserOpen(context, frame());
  signIn.hint(context, hint(8085));
  await settle();
  expect(signIn.snapshot().map(request => request.key)).toEqual(['open:session-1:r1']);
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn).phase).toBe('active');
  expect(deps.start).toHaveBeenCalledTimes(1);
});

it('answers a request whose port another request\'s tunnel already holds without starting a second tunnel', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([8085], 'idp.example'));
  signIn.hint(context, hint(8085));
  await settle();
  signIn.allow(only(signIn).key);
  await settle();
  expect(only(signIn).phase).toBe('active');
  await signIn.browserOpen(context, frame());
  const pageKey = 'open:session-1:r1';
  signIn.allow(pageKey);
  await settle();
  expect(deps.start).toHaveBeenCalledTimes(1);
  expect(signIn.snapshot().find(request => request.key === pageKey)).toMatchObject({phase: 'ended', reason: 'opened'});
  expect(deps.openAuth).toHaveBeenCalledWith('session-1', frame().url, 'tunnel-1');
});

it('drops a pending host page when its watch stops or the app locks', async () => {
  for (const stop of ['watch', 'lock'] as const) {
    const {deps, signIn} = harness();
    let finish!:(value:AuthUrlInspection)=>void;
    deps.inspect.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    let active = true;
    const pending = signIn.browserOpen(context, frame(), ()=>active);
    await Promise.resolve();
    if (stop === 'watch') active = false; else signIn.clear();
    finish(page());
    await pending;
    expect(signIn.snapshot()).toEqual([]);
    expect(deps.openAuth).not.toHaveBeenCalled();
  }
});

it('forgets a disconnected session’s printed identity provider', async () => {
  const {deps, signIn} = harness();
  signIn.hint(context, {...hint(8085), idpHost:'old.example'});
  signIn.retain(new Set());
  deps.inspect.mockResolvedValue(page([], 'new.example'));
  await signIn.browserOpen(context, frame());
  expect(only(signIn).page?.printedHost).toBeUndefined();
});

it('stops an in-flight tunnel and never opens the page when its watch is retired', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([8085], 'idp.example'));
  let finish!:(value:{id:string})=>void;
  deps.start.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  let current = true;
  await signIn.browserOpen(context, frame(), ()=>current);
  signIn.allow(only(signIn).key);
  current = false;
  finish({id:'owned-tunnel'});
  await settle();
  expect(deps.stop).toHaveBeenCalledWith('session-1', 'owned-tunnel');
  expect(deps.openAuth).not.toHaveBeenCalled();
});

it('bounds host-requested pages even if the host bypasses its shim rate limit', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page());
  setHostAuthChoice('host-1', 'browser', 'always');
  for (let i=0; i<7; i++) {
    await signIn.browserOpen(context, frame(`rate-${i}`));
    signIn.dismiss(`open:session-1:rate-${i}`);
  }
  expect(deps.openAuth).toHaveBeenCalledTimes(6);
});

it('cancels an automatic page tunnel if the saved host policy is revoked while it starts', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([8085], 'idp.example'));
  setHostAuthChoice('host-1', 'browser', 'always');
  setHostAuthChoice('host-1', 'tunnel', 'always');
  let finish!:(value:{id:string})=>void;
  deps.start.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  const pending = signIn.browserOpen(context, frame());
  await settle();
  setHostAuthChoice('host-1', 'browser', 'never');
  finish({id:'owned-tunnel'});
  await pending;
  expect(deps.stop).toHaveBeenCalledWith('session-1', 'owned-tunnel');
  expect(deps.openAuth).not.toHaveBeenCalled();
  expect(signIn.snapshot()).toEqual([]);
});

it('names the two ports of a page that needs both, even under Always, and tunnels and opens nothing', async () => {
  vi.useFakeTimers();
  setHostAuthChoice('host-1', 'browser', 'always');
  setHostAuthChoice('host-1', 'tunnel', 'always');
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([5556, 8000], '127.0.0.1'));
  await signIn.browserOpen(context, frame('r1', 'http://127.0.0.1:5556/auth?redirect_uri=http%3A%2F%2Flocalhost%3A8000%2Fcallback'));
  expect(only(signIn)).toMatchObject({phase: 'unopenable', visible: true, ports: [5556, 8000]});
  signIn.allow(only(signIn).key);
  expect(deps.start).not.toHaveBeenCalled();
  expect(deps.openAuth).not.toHaveBeenCalled();
  expect(authAuditSnapshot().entries).toMatchObject([{page: '127.0.0.1', port: 0, decision: 'asked', outcome: 'failed'}]);
  // The address carries the sign-in's `state`: it does not stay in memory for ever.
  await vi.advanceTimersByTimeAsync(EXPIRE_MS);
  expect(signIn.snapshot()).toEqual([]);
});

it('counts one port reached over both loopback families as one, and tunnels it', async () => {
  const {deps, signIn} = harness();
  deps.inspect.mockResolvedValue(page([8000, 8000]));
  await signIn.browserOpen(context, frame());
  signIn.allow(only(signIn).key);
  await settle();
  expect(deps.start).toHaveBeenCalledTimes(1);
  expect(deps.openAuth).toHaveBeenCalledTimes(1);
});
