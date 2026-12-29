import {useMemo, useSyncExternalStore} from 'react';
import {accessSnapshot, captureAccess, StaleAccessError, subscribeAccess} from './access';
import {countBlockedAuth, recordAuth, updateAuth, type AuditDecision, type AuditOutcome} from './authAudit';
import type {AuthHint} from './authHints';
import {checkAuthListener, confirmHint, type ConfirmOptions, type ListenerVerdict} from './authListeners';
import {authChoice, setHostAuthChoice, type AuthChoice} from './authPolicy';
import {api, type AuthTunnelConsent, type AuthTunnelEndReason, type AuthTunnelEvent, type AuthTunnelHint, type AuthUrlInspection, type AuthUrlOutcome} from './bridge';
import {LocalUiError} from './i18n/localError';
import {requestHostBrowserOpen} from './hostBrowser/openRequest';

/**
 * The consent and lifecycle of host sign-ins (#1514, ADR 0004). A hint the terminal scanner found becomes a request the
 * user answers, or that the host's saved choice answers; only an answer starts a tunnel. Nothing here keeps an address:
 * a request holds a port, a callback path and the identity provider's host, never a query, `code` or `state`.
 */
export type SignInPhase = 'asking' | 'starting' | 'active' | 'ended' | 'failed' | 'blocked' | 'unopenable';
/** A page a program on the host asked to open (#1514). The address stays in memory: it carries the sign-in's `state`. */
export type SignInPage = {
  id: string;
  /** Empty when nothing may open it (a host set to Never). */
  url: string;
  host: string;
  warnings: AuthUrlInspection['warnings'];
  launcher: string;
  /** The program that asked, nearest first. */
  command?: string;
  /** The identity provider the same session printed earlier, when it is not this page's host. */
  printedHost?: string;
};
export type SignInRequest = {
  key: string;
  sessionId: string;
  hostId: string;
  hostName: string;
  hint: AuthHint;
  phase: SignInPhase;
  /** What asking the host about the port found; `unknown` when the question could not be asked. */
  listener: 'checking' | ListenerVerdict['state'] | 'unknown';
  /** Set when a host program asked for a page; `hint.port` is then the port its redirect needs on this device, or 0 for none. */
  page?: SignInPage;
  /** Set when the page needs more than one device port: a sign-in tunnel carries one callback, so it is not opened. */
  ports?: number[];
  /** What the device did with the page: opened it, or posted a notification that opens it when tapped. */
  opened?: AuthUrlOutcome | 'hostBrowser';
  /** The listener belongs to another user of the host (NetBird's daemon): never "Always". */
  otherUser: boolean;
  /** A request waits out its listener check unseen when the answer decides whether anyone is asked at all. */
  visible: boolean;
  /** Started by the host's saved Always, with nobody asked. */
  automatic: boolean;
  /** The host received the callback request. */
  callback: boolean;
  /** An unanswered request shrinks to one line after a minute. */
  collapsed: boolean;
  tunnelId?: string;
  reason?: AuthTunnelEndReason | 'opened';
  /** The engine's error kind when the start failed. */
  failure?: string;
  /** The raw message for an error kind this client has no sentence for. */
  detail?: string;
  auditId?: number;
};
export type SignInContext = {sessionId: string; hostId: string; hostName: string};
export type SignInDeps = {
  start: (sessionId: string, hint: AuthTunnelHint, consent: AuthTunnelConsent, onEvent: (event: AuthTunnelEvent) => void) => Promise<{id: string}>;
  stop: (sessionId: string, tunnelId: string) => Promise<void>;
  check: (sessionId: string, port: number, seenSecondsAgo: number) => Promise<ListenerVerdict>;
  inspect: (url: string) => Promise<AuthUrlInspection>;
  openAuth: (sessionId: string, url: string, tunnelId?: string) => Promise<AuthUrlOutcome>;
  openWeb: (url: string) => Promise<void>;
  /** Hands a page to the Host browser of the session; `false` when it is not on, so the page is not lost. */
  openHost?: (sessionId: string, url: string) => boolean;
  confirm?: ConfirmOptions;
};

export const COLLAPSE_MS = 60_000;
export const EXPIRE_MS = 10 * 60_000;
export const DISMISS_MS = 8_000;
/** The engine allows four flows per session; a fifth hint is not a sign-in. */
export const MAX_PER_SESSION = 4;
const outcomes: Record<AuthTunnelEndReason, AuditOutcome> = {
  callbackDelivered: 'completed', timeout: 'timeout', cancelled: 'stopped', sessionEnded: 'stopped', lockEnded: 'stopped',
  hostStoppedListening: 'hostStopped', forwardingDisabled: 'noForwarding', controlConnectionLost: 'connectionLost',
};
/** The weakest of two choices decides when a request needs both: Never beats Ask beats Always. */
const rank: Record<AuthChoice, number> = {never: 0, ask: 1, always: 2};
const weakest = (...choices: AuthChoice[]) => choices.reduce((least, choice) => rank[choice] < rank[least] ? choice : least);
const pkceIn = (url: string) => { try { return new URL(url).searchParams.has('code_challenge'); } catch { return false; } };
const errorKind = (error: unknown) => error && typeof error === 'object' && 'kind' in error ? String(error.kind) : 'unknown';
const errorMessage = (error: unknown) => error && typeof error === 'object' && 'message' in error ? String(error.message) : '';

/** A hint keeps only the fields below, so nothing a future scanner adds (a query, a `code`) can ride along into a request. */
const plainHint = (hint: AuthHint): AuthHint => ({id: hint.id, source: hint.source, host: hint.host, port: hint.port, path: hint.path, ...hint.idpHost === undefined ? {} : {idpHost: hint.idpHost}, pkce: hint.pkce, sensitive: hint.sensitive, firstSeenAt: hint.firstSeenAt});
/** `abort` ends everything for the request; `check` only the listener question, which an answer to the user cuts short. */
type Entry = {request: SignInRequest; abort: AbortController; check: AbortController; timers: Set<ReturnType<typeof setTimeout>>; current:()=>boolean};
const fresh = (request: SignInRequest, current:()=>boolean=()=>true): Entry => ({request, abort: new AbortController(), check: new AbortController(), timers: new Set(), current});
const blank = (key: string, context: SignInContext, hint: AuthHint, patch: Partial<SignInRequest> = {}): SignInRequest =>
  ({key, ...context, hint, phase: 'asking', listener: 'unknown', otherUser: false, visible: true, automatic: false, callback: false, collapsed: false, ...patch});

export function createSignIn(deps: SignInDeps) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const told = new Set<string>();
  /** The identity provider each session printed last, so a page on another host can say so. */
  const printed = new Map<string, string>();
  const pageOpens = new Map<string, number[]>();
  let snapshot: readonly SignInRequest[] = [];
  let generation = 0;
  const publish = () => { snapshot = [...entries.values()].map(entry => entry.request); for (const listener of [...listeners]) listener(); };
  function update(key: string, patch: Partial<SignInRequest>) {
    const entry = entries.get(key);
    if (!entry) return;
    entry.request = {...entry.request, ...patch};
    publish();
  }
  function later(key: string, ms: number, action: () => void) {
    const entry = entries.get(key);
    if (!entry) return;
    const timer = setTimeout(() => { entry.timers.delete(timer); if (entries.get(key) === entry) action(); }, ms);
    entry.timers.add(timer);
  }
  function remove(key: string) {
    const entry = entries.get(key);
    if (!entry) return;
    entry.abort.abort(); entry.check.abort();
    for (const timer of entry.timers) clearTimeout(timer);
    entries.delete(key);
    publish();
  }
  /** The row in the audit list appears the first time the user could see the request. */
  function audited(key: string, decision: AuditDecision) {
    const entry = entries.get(key);
    if (!entry) return;
    const {request} = entry;
    if (request.auditId === undefined) update(key, {auditId: recordAuth({hostName: request.hostName, port: request.hint.port, decision, ...request.page ? {page: request.page.host} : {}})});
    else updateAuth(request.auditId, {decision});
  }
  const finished = (key: string, outcome: AuditOutcome) => {
    const id = entries.get(key)?.request.auditId;
    if (id !== undefined) updateAuth(id, {outcome});
  };
  const tunnelHint = (request: SignInRequest): AuthTunnelHint => ({
    port: request.hint.port, path: request.hint.path, evidence: request.page ? 'launcher' : 'url', confirmed: request.listener === 'confirmed',
    owner: request.otherUser ? 'otherUser' : request.listener === 'confirmed' ? 'sessionUser' : 'unknown',
    ...request.hint.host === '[::1]' ? {family: 'v6' as const} : {},
  });

  function onEvent(key: string, event: AuthTunnelEvent) {
    if (!entries.has(key)) return;
    if (event.type === 'callback') return update(key, {callback: true});
    update(key, {phase: 'ended', reason: event.reason});
    finished(key, outcomes[event.reason]);
    later(key, DISMISS_MS, () => remove(key));
  }
  /** Whether a tunnel for this device port already runs on the session, started for another request. */
  const holder = (sessionId: string, port: number) => [...entries.values()].find(({request}) => request.sessionId === sessionId && request.hint.port === port && request.phase === 'active');
  /**
   * Runs what the user (or the host's Always) allowed: the tunnel when a redirect needs one, then the page on this device.
   * The order is the point: the page opens only once the port it returns to is bound, and when it cannot open the tunnel
   * that was started for it is closed again.
   */
  async function start(key: string, consent: AuthTunnelConsent | undefined, automatic: boolean) {
    const request = entries.get(key)?.request;
    if (!request) return;
    update(key, {phase: 'starting', automatic});
    let tunnelId: string | undefined;
    let opening = false;
    const alive = () => {
      const entry = entries.get(key);
      if (!entry || entry.abort.signal.aborted || !entry.current()) return false;
      if (!request.page) return true;
      const choice = weakest(authChoice(request.hostId, 'browser'), request.hint.port ? authChoice(request.hostId, 'tunnel') : 'always');
      return choice !== 'never' && (!automatic || choice === 'always');
    };
    if (!alive()) return remove(key);
    try {
      if (request.hint.port > 0 && !holder(request.sessionId, request.hint.port)) {
        const tunnel = await deps.start(request.sessionId, tunnelHint(request), consent ?? {kind: 'allow'}, event => onEvent(key, event));
        tunnelId = tunnel.id;
        if (!alive()) { remove(key); return void deps.stop(request.sessionId, tunnel.id).catch(() => {}); }
        // The flow may already have ended: its end event can arrive before this answer.
        update(key, {tunnelId, ...entries.get(key)!.request.phase === 'starting' ? {phase: 'active' as const} : {}});
      } else if (!request.page) {
        // Another request's tunnel already holds this port: this one has nothing left to start.
        update(key, {phase: 'active'});
      }
      if (request.page) {
        opening = true;
        const opened = await deps.openAuth(request.sessionId, request.page.url, tunnelId ?? holder(request.sessionId, request.hint.port)?.request.tunnelId);
        if (!alive()) return remove(key);
        update(key, {opened});
        if (!tunnelId) { update(key, {phase: 'ended', reason: 'opened'}); finished(key, 'opened'); later(key, DISMISS_MS, () => remove(key)); }
      }
    } catch (error) {
      if (!alive() || error instanceof StaleAccessError) return remove(key);
      if (tunnelId) void deps.stop(request.sessionId, tunnelId).catch(() => {});
      const kind = errorKind(error);
      // The engine asks even under Always when the port is sensitive or the host started many flows lately.
      if (automatic && kind === 'auth_tunnel_consent_required') return update(key, {phase: 'asking', automatic: false, visible: true});
      update(key, {phase: 'failed', failure: opening ? 'open_failed' : kind, detail: errorMessage(error), visible: true});
      finished(key, 'failed');
    }
  }

  /** Asks the host whether it listens on the hint's port; under Always a confirmed answer is the whole consent. */
  async function confirm(key: string) {
    const entry = entries.get(key);
    if (!entry) return;
    const {sessionId, hint} = entry.request;
    const confirmation = await confirmHint(hint, (port, seenSecondsAgo) => deps.check(sessionId, port, seenSecondsAgo), {signal: entry.check.signal, ...deps.confirm}).catch(() => undefined);
    const current = entries.get(key);
    if (!current || current.abort.signal.aborted || current.request.phase !== 'asking') return;
    const {request} = current;
    // A bare announcement is only worth asking about once a listener proves it.
    if (request.hint.source === 'announcement' && confirmation?.state !== 'confirmed') return remove(key);
    const otherUser = confirmation?.listener?.ownedBySessionUser === false;
    update(key, {listener: confirmation?.state ?? 'unknown', otherUser, visible: true});
    const automatic = confirmation?.state === 'confirmed' && !request.hint.sensitive && !otherUser && authChoice(request.hostId, 'tunnel') === 'always';
    if (automatic) { audited(key, 'automatic'); return start(key, {kind: 'policy', policy: 'always'}, true); }
    audited(key, 'asked');
  }

  function blocked(context: SignInContext, hint: AuthHint, page?: SignInPage) {
    countBlockedAuth();
    recordAuth({hostName: context.hostName, port: hint.port, decision: 'blocked', outcome: 'none', ...page ? {page: page.host} : {}});
    // Silent apart from this, once per host and app run: a sign-in that cannot finish deserves one explanation.
    const reason = `${context.hostId}:${page ? 'page' : 'tunnel'}`;
    if (told.has(reason)) return;
    told.add(reason);
    const key = page ? `open:${context.sessionId}:${page.id}` : `${context.sessionId}:${hint.port}`;
    entries.set(key, fresh(blank(key, context, hint, {phase: 'blocked', ...page ? {page: {...page, url: ''}} : {}})));
    publish();
    later(key, 30_000, () => remove(key));
  }

  /** An unanswered request shrinks after a minute and goes, as not answered, after ten. */
  function expiry(key: string) {
    later(key, COLLAPSE_MS, () => update(key, {collapsed: true}));
    later(key, EXPIRE_MS, () => { if (entries.get(key)?.request.phase === 'asking') { audited(key, 'expired'); finished(key, 'none'); remove(key); } });
  }

  const controller = {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => snapshot,
    /** A sign-in the scanner found on a session. A repeat of a request in progress only refreshes what it knows. */
    hint(context: SignInContext, sighting: AuthHint) {
      const hint = plainHint(sighting);
      const key = `${context.sessionId}:${hint.port}`;
      const known = entries.get(key);
      if (known) { if (known.request.phase === 'asking') update(key, {hint}); return; }
      // A page the host asked for on this port already asks about the tunnel it needs.
      if ([...entries.values()].some(({request}) => request.sessionId === context.sessionId && request.page && request.hint.port === hint.port)) return;
      if ([...entries.values()].filter(entry => entry.request.sessionId === context.sessionId).length >= MAX_PER_SESSION) return;
      const choice = authChoice(context.hostId, 'tunnel');
      if (choice === 'never') return blocked(context, hint);
      if (hint.idpHost) printed.set(context.sessionId, hint.idpHost);
      entries.set(key, fresh(blank(key, context, hint, {listener: 'checking', visible: choice === 'ask' && hint.source !== 'announcement'})));
      publish();
      if (entries.get(key)!.request.visible) audited(key, 'asked');
      expiry(key);
      void confirm(key);
    },
    /**
     * A page a program on the host asked to open (`xdg-open`, `$BROWSER`). It opens on this device once the host's choices and
     * the user allow it, after the tunnel its redirect needs is bound. The address is held in memory only for that.
     */
    async browserOpen(context: SignInContext, frame: {id: string; url: string; launcher: string; chain: readonly string[]}, current:()=>boolean=()=>true) {
      const captured = generation;
      const key = `open:${context.sessionId}:${frame.id}`;
      const full = () => [...entries.values()].filter(entry => entry.request.sessionId === context.sessionId).length >= MAX_PER_SESSION;
      if (entries.has(key) || full()) return;
      const inspection = await Promise.resolve().then(() => deps.inspect(frame.url)).catch(() => undefined);
      if (!inspection || captured !== generation || !current() || entries.has(key) || full()) return;
      // One port reached over both loopback families is still one port.
      const ports = [...new Set(inspection.callbackPorts)];
      const port = ports.length === 1 ? ports[0]! : 0;
      const choice = weakest(authChoice(context.hostId, 'browser'), ports.length ? authChoice(context.hostId, 'tunnel') : 'always');
      const hint: AuthHint = {id: frame.id, source: 'url', host: 'localhost', port, path: inspection.callbackPaths[0] ?? '/', idpHost: inspection.host, pkce: pkceIn(frame.url), sensitive: false, firstSeenAt: new Date().toISOString()};
      const asked = printed.get(context.sessionId);
      const page: SignInPage = {id: frame.id, url: frame.url, host: inspection.host, warnings: inspection.warnings, launcher: frame.launcher, ...frame.chain[0] ? {command: frame.chain[0]} : {}, ...asked && asked !== inspection.host ? {printedHost: asked} : {}};
      if (choice === 'never') return blocked(context, hint, page);
      const now = Date.now();
      for (const [host, times] of pageOpens) {
        const recent = times.filter(at => now - at < 60_000);
        if (recent.length) pageOpens.set(host, recent); else pageOpens.delete(host);
      }
      const recent = pageOpens.get(context.hostId) ?? [];
      if (recent.length >= 6) return void countBlockedAuth();
      pageOpens.set(context.hostId, [...recent, now]);
      if (ports.length > 1) {
        entries.set(key, fresh(blank(key, context, hint, {page, ports, phase: 'unopenable'}), current));
        publish();
        audited(key, 'asked'); finished(key, 'failed');
        // The address carries the sign-in's `state`, so it is not kept longer than a question would be.
        later(key, EXPIRE_MS, () => remove(key));
        return;
      }
      // The page carries the same tunnel a printed address would have asked about: one question, not two.
      const same = `${context.sessionId}:${port}`;
      if (port && entries.get(same)?.request.phase === 'asking') { finished(same, 'none'); remove(same); }
      entries.set(key, fresh(blank(key, context, hint, {page}), current));
      publish();
      if (choice === 'always') {
        audited(key, 'automatic');
        // The host's target is the Host browser: a page without a callback port goes there, and the banner says so.
        if (!port && authChoice(context.hostId, 'hostBrowser') === 'always' && deps.openHost?.(context.sessionId, frame.url)) {
          update(key, {phase: 'ended', reason: 'opened', opened: 'hostBrowser'}); finished(key, 'opened'); later(key, DISMISS_MS, () => remove(key));
          return;
        }
        return start(key, {kind: 'policy', policy: 'always'}, true);
      }
      audited(key, 'asked');
      expiry(key);
    },
    /** "Allow once" and, with `always`, "Always for this host". A sensitive port needs `confirmRisky`, and is never Always. */
    allow(key: string, options: {always?: boolean; confirmRisky?: boolean} = {}) {
      const request = entries.get(key)?.request;
      if (request?.phase !== 'asking' || (request.hint.sensitive && !options.confirmRisky)) return;
      const always = !!options.always && !request.hint.sensitive && !request.otherUser;
      entries.get(key)?.check.abort();
      if (always) for (const kind of request.page ? ['browser' as const, ...request.hint.port > 0 ? ['tunnel' as const] : []] : ['tunnel' as const]) setHostAuthChoice(request.hostId, kind, 'always');
      audited(key, always ? 'always' : 'allowed');
      void start(key, {kind: 'allow', confirmRisky: !!options.confirmRisky}, false);
    },
    /**
     * "Open in host browser": the page goes to the Host browser tool, not to this device. A page that needs a callback port
     * keeps opening here, because the loopback address it returns to must be this device's.
     */
    openInHostBrowser(key: string) {
      const request = entries.get(key)?.request;
      if (request?.phase !== 'asking' || !request.page || request.hint.port > 0 || request.hint.sensitive) return;
      entries.get(key)?.check.abort();
      audited(key, 'allowed'); finished(key, 'none'); remove(key);
      requestHostBrowserOpen(request.sessionId, request.page.url);
    },
    deny(key: string) {
      if (entries.get(key)?.request.phase !== 'asking') return;
      audited(key, 'denied'); finished(key, 'none'); remove(key);
    },
    /** Ends a running tunnel; its end event shows the result. */
    stop(key: string) {
      const request = entries.get(key)?.request;
      if (request?.phase === 'active' && request.tunnelId) void deps.stop(request.sessionId, request.tunnelId).catch(() => {});
    },
    dismiss: remove,
    expand: (key: string) => update(key, {collapsed: false}),
    /** A failed start asks again, for example once the program holding the port has stopped. */
    retry(key: string) {
      if (entries.get(key)?.request.phase === 'failed') update(key, {phase: 'asking', failure: undefined, detail: undefined, collapsed: false});
    },
    /** Ends the requests of sessions that are no longer live: their tunnels end with the session natively. */
    retain(live: ReadonlySet<string>) {
      for (const sessionId of printed.keys()) if (!live.has(sessionId)) printed.delete(sessionId);
      for (const [key, entry] of entries) if (!live.has(entry.request.sessionId)) { finished(key, entry.request.phase === 'active' ? 'stopped' : 'none'); remove(key); }
    },
    clear() { generation++; for (const key of [...entries.keys()]) remove(key); told.clear(); printed.clear(); pageOpens.clear(); },
    /** Whether a tunnel for this port runs on this session, so a link that redirects to it can open. */
    isListening: (sessionId: string, port: number) => !!holder(sessionId, port),
    tunnelOf: (sessionId: string, port: number) => holder(sessionId, port)?.request.tunnelId,
    /**
     * Opens a link the user tapped in the terminal. A link whose sign-in redirects to the host's `localhost` opens in the
     * device browser only once its tunnel runs (the page would otherwise end on a dead port); any other link opens as before.
     */
    async openLink(sessionId: string, url: string) {
      if (sessionId.startsWith('local:')) return deps.openWeb(url);
      // An address the checker rejects still goes to the ordinary opener, which says why.
      const ports = (await Promise.resolve().then(() => deps.inspect(url)).catch(() => undefined))?.callbackPorts ?? [];
      if (!ports.length) return deps.openWeb(url);
      // A tunnel carries one callback and the open call takes one tunnel, so allowing one would not help (#5563).
      const distinct = new Set(ports);
      if (distinct.size > 1) throw new LocalUiError('authLinkTwoPortsValue1', [...distinct].join(', '));
      const waiting = ports.find(port => controller.tunnelOf(sessionId, port) === undefined);
      if (waiting !== undefined) throw new LocalUiError('authLinkNeedsTunnelValue1', String(waiting));
      await deps.openAuth(sessionId, url, controller.tunnelOf(sessionId, ports[0]!)!);
    },
  };
  return controller;
}

export const signIn = createSignIn({
  start: (sessionId, hint, consent, onEvent) => api.startAuthTunnel(sessionId, hint, consent, onEvent),
  stop: (sessionId, tunnelId) => api.stopAuthTunnel(sessionId, tunnelId),
  check: (sessionId, port, seenSecondsAgo) => checkAuthListener(captureAccess(), sessionId, port, seenSecondsAgo),
  inspect: url => api.inspectAuthUrl(url),
  openAuth: (sessionId, url, tunnelId) => api.openAuthUrl(sessionId, url, {tunnelId}),
  openWeb: url => api.openWebUrl(url),
  openHost: requestHostBrowserOpen,
});
// Locking the app ends every tunnel natively; nothing may stay on screen asking about it.
subscribeAccess(() => { const status = accessSnapshot().status; if (status && (!status.initialized || status.locked)) signIn.clear(); });

/** The requests the user can see for one session, in the order they arrived. */
export function useSignInRequests(sessionId: string) {
  const all = useSyncExternalStore(signIn.subscribe, signIn.snapshot, signIn.snapshot);
  return useMemo(() => all.filter(request => request.sessionId === sessionId && request.visible), [all, sessionId]);
}
