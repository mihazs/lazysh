import {useSyncExternalStore} from 'react';
import {api, type BrowserEvent} from './bridge';
import {authChoice} from './authPolicy';
import {signIn} from './authSignIn';

/**
 * The host's browser requests, read while a session is open (#1514 over #1512). One watch per remote session whose host is not
 * set to Never. It only reads: a request becomes a sign-in request the user answers (or the host's Always answers).
 *
 * `live` is the normal state; `unavailable` means the host's companion cannot watch (update it) and is not retried, since asking
 * a host without the command costs a channel each time; `replaced` means another device attached to the host later, and is
 * not retried either, so two devices never fight over it. Anything else is retried with a growing pause.
 */
export type WatchState = 'connecting' | 'live' | 'unavailable' | 'replaced' | 'retrying';
export type WatchedSession = {id: string; hostId: string; hostName: string; connected: boolean; local?: true};
export type WatchDeps = {
  start: (sessionId: string, onEvent: (event: BrowserEvent) => void) => Promise<string>;
  stop: (sessionId: string, watchId: string) => Promise<void>;
  open: (context: {sessionId: string; hostId: string; hostName: string}, request: Extract<BrowserEvent, {type: 'open'}>, current:()=>boolean) => void;
  wanted: (hostId: string) => boolean;
};
const RETRY = [1000, 2000, 5000, 10000, 30000];

type Watch = {session: WatchedSession; state: WatchState; stop: () => void; failures: number; timer?: ReturnType<typeof setTimeout>; token?: string};

export function createBrowserWatches(deps: WatchDeps) {
  const watches = new Map<string, Watch>();
  const listeners = new Set<() => void>();
  let states: Readonly<Record<string, WatchState>> = {};
  const publish = () => { states = Object.fromEntries([...watches].map(([id, watch]) => [id, watch.state])); for (const listener of [...listeners]) listener(); };
  const set = (watch: Watch, state: WatchState) => { watch.state = state; publish(); };

  function begin(watch: Watch) {
    const {session} = watch;
    let ended = false;
    watch.stop = () => {
      ended = true;
      clearTimeout(watch.timer);
      if (watch.token) void deps.stop(session.id, watch.token).catch(() => {});
    };
    const lose = (state: WatchState) => {
      if (ended) return;
      // The channel is gone on the host's side already; the token is of no use any more.
      watch.token = undefined;
      set(watch, state);
      if (state === 'retrying') watch.timer = setTimeout(() => { if (!ended) { watch.stop(); begin(watch); } }, RETRY[Math.min(watch.failures++, RETRY.length - 1)]);
    };
    set(watch, watch.failures ? 'retrying' : 'connecting');
    // A failure to even ask (no bridge, a session that is gone) is a failed start like any other.
    Promise.resolve().then(() => deps.start(session.id, event => {
      if (ended) return;
      if (event.type === 'ready') { watch.failures = 0; set(watch, 'live'); }
      else if (event.type === 'open') deps.open({sessionId: session.id, hostId: session.hostId, hostName: session.hostName}, event, () => !ended);
      else if (event.type === 'unavailable') lose('unavailable');
      else if (event.type === 'closed') lose(event.reason === 'replaced' ? 'replaced' : 'retrying');
    })).then(token => { if (ended) void deps.stop(session.id, token).catch(() => {}); else watch.token = token; }, () => lose('retrying'));
  }

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    states: () => states,
    /** Starts a watch for each connected remote session that wants one and ends the others. Safe to call on every change. */
    sync(sessions: readonly WatchedSession[]) {
      const wanted = new Map(sessions.filter(session => session.connected && !session.local && deps.wanted(session.hostId)).map(session => [session.id, session]));
      for (const [id, watch] of watches) if (!wanted.has(id)) { watch.stop(); watches.delete(id); }
      for (const [id, session] of wanted) if (!watches.has(id)) {
        const watch: Watch = {session, state: 'connecting', stop: () => {}, failures: 0};
        watches.set(id, watch);
        begin(watch);
      }
      publish();
    },
    /** Tries again on a session whose watch gave up, for example once its host's companion is updated. */
    retry(sessionId: string) {
      const watch = watches.get(sessionId);
      if (!watch || watch.state === 'live' || watch.state === 'connecting') return;
      watch.stop(); watch.failures = 0; begin(watch);
    },
    stopAll() { for (const watch of watches.values()) watch.stop(); watches.clear(); publish(); },
  };
}

export const browserWatches = createBrowserWatches({
  start: (sessionId, onEvent) => api.startBrowserWatch(sessionId, onEvent),
  stop: (sessionId, watchId) => api.stopBrowserWatch(sessionId, watchId),
  open: (context, request, current) => void signIn.browserOpen(context, request, current),
  wanted: hostId => authChoice(hostId, 'browser') !== 'never',
});
export function useBrowserWatchStates() { return useSyncExternalStore(browserWatches.subscribe, browserWatches.states, browserWatches.states); }
