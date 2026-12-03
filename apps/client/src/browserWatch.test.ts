// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {BrowserEvent} from './bridge';
import {createBrowserWatches, type WatchedSession} from './browserWatch';

const session = (id: string, extra: Partial<WatchedSession> = {}): WatchedSession => ({id, hostId: `host-${id}`, hostName: `Host ${id}`, connected: true, ...extra});
function harness(wanted: (hostId: string) => boolean = () => true) {
  const channels = new Map<string, (event: BrowserEvent) => void>();
  const deps = {
    start: vi.fn(async (sessionId: string, onEvent: (event: BrowserEvent) => void) => { channels.set(sessionId, onEvent); return `watch-${sessionId}-${deps.start.mock.calls.length}`; }),
    stop: vi.fn(async () => {}),
    open: vi.fn(),
    wanted: vi.fn(wanted),
  };
  return {deps, channels, watches: createBrowserWatches(deps)};
}
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('watches each connected remote session whose host is not set to Never, and only those', async () => {
  const {deps, watches} = harness(hostId => hostId !== 'host-c');
  watches.sync([session('a'), session('b', {connected: false}), session('c'), session('local:1', {local: true})]);
  await settle();
  expect(deps.start.mock.calls.map(call => call[0])).toEqual(['a']);
  expect(watches.states()).toEqual({a: 'connecting'});
});

/** One watched session whose channel has answered. */
async function liveWatch() {
  const parts = harness();
  parts.watches.sync([session('a')]);
  await settle();
  parts.channels.get('a')!({type: 'ready'});
  return parts;
}

it('reaches the open callback with the session\'s host and request, once the channel says it is ready', async () => {
  const {deps, channels, watches} = await liveWatch();
  expect(watches.states()).toEqual({a: 'live'});
  channels.get('a')!({type: 'open', id: 'r1', url: 'https://idp.example/a', launcher: 'xdg-open', chain: ['aws']});
  expect(deps.open).toHaveBeenCalledWith({sessionId: 'a', hostId: 'host-a', hostName: 'Host a'}, {type: 'open', id: 'r1', url: 'https://idp.example/a', launcher: 'xdg-open', chain: ['aws']}, expect.any(Function));
  const current = deps.open.mock.calls[0]![2];
  expect(current()).toBe(true);
  watches.sync([]);
  expect(current()).toBe(false);
});

it('ends the watch of a session that closed, and of one whose host was set to Never', async () => {
  let never = false;
  const {deps, watches} = harness(() => !never);
  watches.sync([session('a'), session('b')]);
  await settle();
  watches.sync([session('a')]);
  expect(deps.stop).toHaveBeenCalledWith('b', expect.stringContaining('watch-b'));
  never = true;
  watches.sync([session('a')]);
  expect(deps.stop).toHaveBeenCalledWith('a', expect.stringContaining('watch-a'));
  expect(watches.states()).toEqual({});
});

it('does not retry a host whose companion cannot watch, nor one another device took over', async () => {
  const {deps, channels, watches} = harness();
  watches.sync([session('a'), session('b')]);
  await settle();
  channels.get('a')!({type: 'unavailable', reason: 'companion_required'});
  channels.get('b')!({type: 'closed', reason: 'replaced'});
  await vi.advanceTimersByTimeAsync(120_000);
  expect(watches.states()).toEqual({a: 'unavailable', b: 'replaced'});
  expect(deps.start).toHaveBeenCalledTimes(2);
  // Asking again is the user's choice, for example after updating the companion.
  watches.retry('a');
  await settle();
  expect(deps.start).toHaveBeenCalledTimes(3);
});

it('retries a channel that dropped, with a growing pause, and starts over once it is ready again', async () => {
  const {deps, channels, watches} = await liveWatch();
  channels.get('a')!({type: 'closed', reason: 'timeout'});
  expect(watches.states()).toEqual({a: 'retrying'});
  await vi.advanceTimersByTimeAsync(999);
  expect(deps.start).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(deps.start).toHaveBeenCalledTimes(2);
  channels.get('a')!({type: 'closed', reason: 'timeout'});
  await vi.advanceTimersByTimeAsync(1999);
  expect(deps.start).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(deps.start).toHaveBeenCalledTimes(3);
  channels.get('a')!({type: 'ready'});
  channels.get('a')!({type: 'closed', reason: 'ended'});
  await vi.advanceTimersByTimeAsync(1000);
  expect(deps.start).toHaveBeenCalledTimes(4);
});

it('retries a start that failed, and closes a watch that started after its session was gone', async () => {
  const {deps, watches} = harness();
  deps.start.mockRejectedValueOnce(new Error('no session yet'));
  watches.sync([session('a')]);
  await settle();
  expect(watches.states()).toEqual({a: 'retrying'});
  await vi.advanceTimersByTimeAsync(1000);
  expect(deps.start).toHaveBeenCalledTimes(2);
  let finish!: (token: string) => void;
  deps.start.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  watches.sync([session('a'), session('b')]);
  await settle();
  watches.sync([session('a')]);
  finish('late');
  await settle();
  expect(deps.stop).toHaveBeenCalledWith('b', 'late');
});

it('stops hearing a watch once it is stopped: late frames open nothing', async () => {
  const {deps, channels, watches} = harness();
  watches.sync([session('a')]);
  await settle();
  const channel = channels.get('a')!;
  watches.stopAll();
  channel({type: 'open', id: 'late', url: 'https://idp.example/', launcher: 'xdg-open', chain: []});
  expect(deps.open).not.toHaveBeenCalled();
});
