// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { ALERT_AGE_MS, collectJournal, journalKey, readJournal } from './eventJournalInbox';
import { collectInbox, getInbox, isUnread, parseInbox, updateInbox } from './notificationStore';

vi.stubGlobal('crypto', webcrypto);
const session = { id: 'ssh1', hostId: 'host1', name: 'Dev host', connected: true };
const JOURNAL = 'b714333f-82b1-4ee0-a383-6fd6dc1eca01';
const T0 = Date.parse('2026-12-07T10:00:00Z');
const entryId = (n: number) => `0a3c6b3e-2f6e-4b7e-9c1a-${String(n).padStart(12, '0')}`;
const entry = (n: number, reason: string, extra: Record<string, unknown> = {}) => ({ cursor: String(n), id: entryId(n), agent: 'Codex', sessionId: 'agent1', project: '/work', paneId: '%1', paneServer: 'tmux:x', reason, occurredAt: new Date(T0 + n * 1000).toISOString(), ...extra });
const page = (events: unknown[], nextAfter: string, hasMore = false) => ({ schemaVersion: 1, journalId: JOURNAL, events, nextAfter, hasMore, prunedThrough: '0', gap: false });
const reset = () => { localStorage.clear(); updateInbox({ version: 1, monitoring: true, notifications: false, rows: [], latest: {}, journals: {}, error: '' }); };
beforeEach(reset);

/** One poll the way the monitor runs it: read pages, merge them, and keep the snapshot row from repeating them. */
async function poll(replies: unknown[], snapshot: unknown = { schemaVersion: 1, sessions: [] }, now = T0 + 60_000) {
  const invoke = vi.fn(async () => replies.shift());
  const read = await readJournal(invoke, session, getInbox().journals[session.hostId]);
  const { alerts, covered } = await collectJournal(session, read!, () => true, true, () => false, now);
  const fromSnapshot = await collectInbox(session, snapshot, false, () => true, true, covered);
  return { invoke, alerts, fromSnapshot };
}

it('keeps outcomes that happened between two polls in order with a distinct label each and alerts for the ones that need the person', async () => {
  await poll([page([], '0')]);
  const { alerts } = await poll([page([entry(1, 'question'), entry(2, 'completion'), entry(3, 'approval'), entry(4, 'interrupted')], '4')]);
  expect(getInbox().rows.map(row => row.reason)).toEqual(['interrupted', 'approval', 'completion', 'question']);
  expect(getInbox().rows.map(row => row.state)).toEqual(['done', 'needs_attention', 'done', 'needs_attention']);
  expect(alerts.map(row => row.reason)).toEqual(['question', 'approval']);
  expect(getInbox().rows.every(isUnread)).toBe(true);
  expect(getInbox().rows[0]).toMatchObject({ agent: 'Codex', project: '/work', paneId: '%1', paneServer: 'tmux:x', hostId: 'host1', sessionId: 'ssh1', journalKey: journalKey(JOURNAL, entryId(4)) });
});

it('keeps a failed turn and the host\'s own events apart from a blocker, unread and alerting', async () => {
  await poll([page([], '0')]);
  const host = { agent: 'Host', project: '', paneId: null, paneServer: null };
  const { alerts } = await poll([page([entry(1, 'failed'), entry(2, 'host_restarted', { ...host, sessionId: entryId(2) }), entry(3, 'multiplexer_failed', { ...host, sessionId: entryId(3) })], '3')]);
  expect(alerts.map(row => row.reason)).toEqual(['failed', 'host_restarted', 'multiplexer_failed']);
  // The stored inbox keeps them over a reload.
  expect(parseInbox(JSON.parse(localStorage.getItem('lazysh.inbox.v1')!)).rows.filter(isUnread).map(row => row.reason)).toEqual(['multiplexer_failed', 'host_restarted', 'failed']);
});

it('reads the entry ID as the stable read identity: a reload, a reconnect and a retried page add nothing and keep what was read', async () => {
  await poll([page([], '0')]);
  await poll([page([entry(1, 'question')], '1')]);
  const [row] = getInbox().rows;
  updateInbox({ rows: [{ ...row, readEventId: row.eventId }] });
  // A reload parses the stored inbox; the cursor and the read state survive it.
  updateInbox(parseInbox(JSON.parse(localStorage.getItem('lazysh.inbox.v1')!)));
  expect(getInbox().journals).toEqual({ host1: { journalId: JOURNAL, after: '1' } });
  expect(isUnread(getInbox().rows[0])).toBe(false);
  // A reconnect that the host answers from an older cursor, and a retried page, repeat the entry.
  updateInbox({ journals: {} });
  const again = await poll([page([entry(1, 'question'), entry(2, 'completion')], '2')]);
  expect(again.alerts).toEqual([]);
  expect(getInbox().rows.map(item => item.journalKey)).toEqual([journalKey(JOURNAL, entryId(2)), journalKey(JOURNAL, entryId(1))]);
  expect(isUnread(getInbox().rows[1])).toBe(false);
  expect(isUnread(getInbox().rows[0])).toBe(true);
});

it('asks for the next pages with the stored cursor and journal ID, and stops at a page that has no more', async () => {
  const first = await poll([page([entry(1, 'question')], '1', true), page([entry(2, 'completion')], '2')]);
  expect(first.invoke.mock.calls.map(call => call.slice(1))).toEqual([[{ sessionId: 'ssh1' }], [{ sessionId: 'ssh1', after: '1', journalId: JOURNAL }]]);
  const next = await poll([page([], '2')]);
  expect(next.invoke.mock.calls).toEqual([['companion_event_journal', { sessionId: 'ssh1', after: '2', journalId: JOURNAL }]]);
});

it('baselines a host without alerts and leaves only the newest entry of each agent session unread', async () => {
  const first = await poll([page([entry(1, 'question'), entry(2, 'completion'), entry(3, 'question', { sessionId: 'agent2' })], '3')]);
  expect(first.alerts).toEqual([]);
  expect(getInbox().rows.filter(isUnread).map(row => row.journalKey)).toEqual([journalKey(JOURNAL, entryId(3)), journalKey(JOURNAL, entryId(2))]);
});

it('does not alert for an entry older than the alert age but still lists it', async () => {
  await poll([page([], '0')]);
  const late = await poll([page([entry(1, 'question')], '1')], undefined, T0 + 1000 + ALERT_AGE_MS + 1);
  expect(late.alerts).toEqual([]);
  expect(getInbox().rows).toHaveLength(1);
});

it('lets the journal speak for a session it recorded, and keeps the snapshot row of a session it did not', async () => {
  const snapshot = { schemaVersion: 1, sessions: [
    { sessionId: 'agent1', agent: 'Codex', project: '/work', state: 'needs_attention', updatedAt: new Date(T0 + 1000).toISOString(), paneId: '%1', summary: '', eventCount: 1 },
    { sessionId: 'other', agent: 'Claude', project: '/other', state: 'needs_attention', updatedAt: new Date(T0 + 500).toISOString(), paneId: null, summary: '', eventCount: 1 },
  ] };
  await poll([page([], '0')]);
  const { alerts, fromSnapshot } = await poll([page([entry(1, 'question')], '1')], snapshot);
  expect(fromSnapshot.map(row => row.agent)).toEqual(['Claude']);
  expect(alerts.map(row => row.reason)).toEqual(['question']);
  expect(getInbox().rows.map(row => [row.agent, row.reason])).toEqual([['Codex', 'question'], ['Claude', undefined]]);
});

it('retains at most 100 rows, newest first', async () => {
  await poll([page([], '0')]);
  const events = Array.from({ length: 100 }, (_, index) => entry(index + 1, 'completion'));
  await poll([page(events, '100', true), page(Array.from({ length: 20 }, (_, index) => entry(index + 101, 'completion')), '120')]);
  expect(getInbox().rows).toHaveLength(100);
  expect(getInbox().rows[0].journalKey).toBe(journalKey(JOURNAL, entryId(120)));
});

it('reports a companion without the journal as unsupported, so the snapshot path stays', async () => {
  const invoke = vi.fn(async () => ({ unsupported: true }));
  expect(await readJournal(invoke, session, undefined)).toBeUndefined();
  expect(getInbox().rows).toEqual([]);
});

it('starts over as a baseline when the host no longer knows the stored cursor', async () => {
  updateInbox({ journals: { host1: { journalId: '11111111-2222-4333-8444-555555555555', after: '9' } } });
  const replies: unknown[] = [{ reset: true }, page([entry(1, 'question')], '1')];
  const invoke = vi.fn(async (_command: string, _args: Record<string, unknown>) => replies.shift());
  const read = await readJournal(invoke, session, getInbox().journals.host1);
  expect(read).toMatchObject({ baseline: true, cursor: { journalId: JOURNAL, after: '1' } });
  expect(invoke.mock.calls[1][1]).toEqual({ sessionId: 'ssh1' });
});

it('refuses a page that is not what the companion promises and stores no prompt or transcript text', async () => {
  for (const bad of [{ unexpected: true }, page([entry(1, 'surprise')], '1'), page([entry(1, 'question', { id: 'x' })], '1'), { ...page([], '0'), hasMore: 'yes' }]) {
    await expect(readJournal(async () => bad, session, undefined)).rejects.toThrow();
  }
  await poll([page([entry(1, 'question', { prompt: 'secret prompt' })], '1')]);
  expect(JSON.stringify(getInbox())).not.toContain('secret prompt');
});
