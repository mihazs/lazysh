import { localHostLabel } from './localHost';
import { getInbox, hash, journalReasons, summaryText, updateInbox, type InboxRow, type InboxSession, type JournalCursor, type JournalReason } from './notificationStore';

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;
type Entry = { id: string; agent: string; sessionId: string; project: string; paneId: string | null; paneServer: string | null; reason: JournalReason; occurredAt: string };
export type JournalRead = { cursor: JournalCursor; entries: Entry[]; baseline: boolean };

/** A poll reads at most this many pages of 100, which covers the host's whole retention (2,000 entries); the cursor keeps the rest for the next poll. */
const MAX_PAGES = 25;
/** An entry older than this is shown but never raises a system notification: the app was closed or the host unreachable meanwhile. */
export const ALERT_AGE_MS = 15 * 60_000;
const guid = /^[\da-f-]{36}$/;

/** A question, an approval, a plan, a menu and a plain attention report all wait for the person; an interruption and a completion are done. */
export const reasonState = (reason: JournalReason): InboxRow['state'] => reason === 'interrupted' || reason === 'completion' ? 'done' : 'needs_attention';
export const journalKey = (journalId: string, entryId: string) => `journal:${journalId}:${entryId}`;

const string = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;
function parseEntry(value: unknown): Entry {
  const entry = value as Partial<Record<keyof Entry, unknown>> | null;
  if (entry && typeof entry === 'object' && string(entry.id, 36) && guid.test(entry.id) && string(entry.agent, 80) && string(entry.sessionId, 4096) && string(entry.project, 4096)
    && (entry.paneId === null || string(entry.paneId, 256)) && (entry.paneServer === null || string(entry.paneServer, 256))
    && (journalReasons as readonly unknown[]).includes(entry.reason) && string(entry.occurredAt, 64) && Number.isFinite(Date.parse(entry.occurredAt))) return entry as Entry;
  throw new Error('Invalid event journal entry');
}

/** Reads the host's event journal from `stored` (the whole retained journal when there is none) and returns what is new, or `undefined` for a companion that predates the journal, which keeps the snapshot path.
 * A cursor the host refuses (its journal was replaced) starts over once, as a new baseline. */
export async function readJournal(invoke: Invoke, session: InboxSession, stored: JournalCursor | undefined): Promise<JournalRead | undefined> {
  let cursor = stored;
  let baseline = !stored;
  let entries: Entry[] = [];
  for (let pages = 0; pages < MAX_PAGES;) {
    const reply = await invoke('companion_event_journal', { sessionId: session.id, ...(cursor ? { after: cursor.after, journalId: cursor.journalId } : {}) }) as Record<string, unknown> | null;
    if (reply?.unsupported === true) return undefined;
    if (reply?.reset === true && cursor) { cursor = undefined; baseline = true; entries = []; continue; }
    if (!reply || reply.schemaVersion !== 1 || !string(reply.journalId, 36) || !guid.test(reply.journalId) || !Array.isArray(reply.events) || reply.events.length > 100 || !string(reply.nextAfter, 18) || typeof reply.hasMore !== 'boolean') throw new Error('Invalid event journal');
    entries.push(...reply.events.map(parseEntry));
    cursor = { journalId: reply.journalId, after: reply.nextAfter };
    pages++;
    if (!reply.hasMore) break;
  }
  if (!cursor) throw new Error('Invalid event journal');
  return { cursor, entries, baseline };
}

/** Merges what a host's journal recorded since the last read into the inbox: one row per entry, keyed by `journal:<journalId>:<entryId>` so a reload, a reconnect or a retried page never adds an entry twice and its read state holds.
 * The first read of a host is a baseline: no alert, and only the newest entry of each agent session stays unread, as the snapshot baseline shows each agent's current state. Returns the entries to notify and the ids of the agent sessions the
 * journal now speaks for, whose snapshot rows would only repeat them. */
export async function collectJournal(session: InboxSession, read: JournalRead, canCommit = () => true, persist = true, reported: (sessionKey: string, row: InboxRow) => boolean = () => false, now = Date.now()): Promise<{ alerts: InboxRow[]; covered: Set<string> }> {
  const hostName = summaryText(session.local ? localHostLabel(session.target) : session.name, 80);
  const prepared = await Promise.all(read.entries.map(async entry => {
    const key = journalKey(read.cursor.journalId, entry.id);
    const eventId = await hash(key);
    const sessionKey = await hash([session.hostId, entry.agent, entry.sessionId]);
    const row: InboxRow = { id: eventId, eventId, sessionId: session.id, hostId: session.hostId, hostName, agent: summaryText(entry.agent, 80), project: summaryText(entry.project, 200), agentSessionId: entry.sessionId, state: reasonState(entry.reason), updatedAt: new Date(entry.occurredAt).toISOString(), paneId: entry.paneId, ...(entry.paneServer === null ? {} : { paneServer: entry.paneServer }), journalKey: key, reason: entry.reason };
    return { row, sessionKey };
  }));
  if (!canCommit()) return { alerts: [], covered: new Set() };
  const state = getInbox();
  const known = new Set(state.rows.map(row => row.id));
  const covered = new Set(prepared.map(item => item.sessionKey));
  const newest = new Map(prepared.map(item => [item.sessionKey, item.row.id]));
  const added = prepared.filter(item => !known.has(item.row.id));
  const fresh = added.map(({ row, sessionKey }) => read.baseline && newest.get(sessionKey) !== row.id ? { ...row, readEventId: row.eventId } : row);
  // A turn Herdr already reported is not alerted a second time when the hook's entry of it arrives.
  const alerts = read.baseline ? [] : added.filter(({ row, sessionKey }) => row.state === 'needs_attention' && now - Date.parse(row.updatedAt) <= ALERT_AGE_MS && !reported(sessionKey, row)).map(item => item.row);
  // Entries arrive oldest first; the stable sort keeps the later of two equal times first.
  const rows = [...fresh.reverse(), ...state.rows.filter(row => row.journalKey || !(row.hostId === session.hostId && row.state !== 'working' && covered.has(row.id)))];
  updateInbox({ journals: { ...state.journals, [session.hostId]: read.cursor }, rows: rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 100) }, persist);
  return { alerts, covered };
}
