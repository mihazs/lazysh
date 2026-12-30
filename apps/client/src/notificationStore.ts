import {t} from './i18n/core';
import { useSyncExternalStore } from 'react';
import { parseSnapshot } from './agentReports';
import { localHostLabel } from './localHost';
import { attachedPaneServer, herdrPaneOf, rexBlockOf, zellijPane } from './agentPaneIdentity';

export type InboxSession = { id: string; hostId: string; name: string; connected: boolean; local?: boolean; target?: string; attached?: { kind: string; name?: string } };
/** Why a host's event journal recorded an entry: a question is a follow-up, approval, plan, menu and attention are blockers,
 * failed is a turn or session that ended in a provider error, and the last two are the host's own events. */
export const journalReasons = ['question', 'approval', 'plan', 'menu', 'attention', 'interrupted', 'completion', 'failed', 'host_restarted', 'multiplexer_failed'] as const;
export type JournalReason = typeof journalReasons[number];
/** Where reading a host's event journal stopped: the journal's own ID and the cursor after the last entry read. */
export type JournalCursor = { journalId: string; after: string };
export type InboxRow = { id: string; eventId: string; sessionId: string; hostId: string; hostName: string; agent: string; project: string; agentSessionId: string; state: 'working' | 'needs_attention' | 'done'; updatedAt: string; paneId: string | null; /** `tmux:<label>` or `rmux:<label>`: the server `paneId` belongs to, from a companion that records it. */paneServer?: string; /** The `eventId` the person has opened; the row is unread while it differs, so a newer event is unread again. */readEventId?: string; /** `journal:<journalId>:<entryId>` of the host journal entry this row is; the entry ID is stable across reloads and reconnects. */journalKey?: string; reason?: JournalReason };
type InboxState = { version: 1; monitoring: boolean; notifications: boolean; rows: InboxRow[]; latest: Record<string, string>; journals: Record<string, JournalCursor>; error: string };
const storageKey = 'lazysh.inbox.v1';
const eventName = 'lazysh-inbox';
const hashPattern = /^[a-f\d]{64}$/;
const text = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit;
export const journalKeyPattern = /^journal:[\da-f-]{36}:[\da-f-]{36}$/;
const cursorPattern = /^\d{1,18}$/;
function parseJournals(value: unknown): Record<string, JournalCursor> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, JournalCursor] => {
    const cursor = entry[1] as Partial<JournalCursor> | null;
    return !!cursor && typeof cursor === 'object' && text(entry[0], 100) && typeof cursor.journalId === 'string' && /^[\da-f-]{36}$/.test(cursor.journalId) && typeof cursor.after === 'string' && cursorPattern.test(cursor.after);
  }).slice(0, 200).map(([hostId, cursor]) => [hostId, { journalId: cursor.journalId, after: cursor.after }]));
}
const defaults = (): InboxState => ({ version: 1, monitoring: false, notifications: false, rows: [], latest: {}, journals: {}, error: '' });

export const isUnread = (row: InboxRow) => row.readEventId !== row.eventId;

export function parseInbox(value: unknown): InboxState {
  if (!value || typeof value !== 'object') return defaults();
  const data = value as Record<string, unknown>;
  if (data.version !== 1 || !Array.isArray(data.rows) || data.rows.length > 100 || !data.latest || typeof data.latest !== 'object' || Array.isArray(data.latest) || Object.keys(data.latest).length > 4000) return defaults();
  const rows = data.rows.filter((row): row is InboxRow => !!row && typeof row === 'object' && text(row.id, 64) && hashPattern.test(row.id) && text(row.eventId, 64) && hashPattern.test(row.eventId) && text(row.sessionId, 100) && text(row.hostId, 100) && text(row.hostName, 80) && text(row.agent, 80) && text(row.project, 200) && text(row.agentSessionId, 4096) && ['working', 'needs_attention', 'done'].includes(row.state) && text(row.updatedAt, 64) && Number.isFinite(Date.parse(row.updatedAt)) && (row.paneId === null || text(row.paneId, 256)) && (row.paneServer === undefined || text(row.paneServer, 256)) && (row.readEventId === undefined || (text(row.readEventId, 64) && hashPattern.test(row.readEventId))) && (row.journalKey === undefined || (text(row.journalKey, 120) && journalKeyPattern.test(row.journalKey))) && (row.reason === undefined || (journalReasons as readonly string[]).includes(row.reason))).map(row => ({ id: row.id, eventId: row.eventId, sessionId: row.sessionId, hostId: row.hostId, hostName: row.hostName, agent: row.agent, project: row.project, agentSessionId: row.agentSessionId, state: row.state, updatedAt: row.updatedAt, paneId: row.paneId, ...(row.paneServer === undefined ? {} : { paneServer: row.paneServer }), ...(row.readEventId === undefined ? {} : { readEventId: row.readEventId }), ...(row.journalKey === undefined ? {} : { journalKey: row.journalKey }), ...(row.reason === undefined ? {} : { reason: row.reason }) }));
  const latest = Object.fromEntries(Object.entries(data.latest).filter(([key, value]) => hashPattern.test(key) && typeof value === 'string' && hashPattern.test(value)));
  return { version: 1, monitoring: data.monitoring === true, notifications: data.notifications === true, rows, latest, journals: parseJournals(data.journals), error: '' };
}
let cached: InboxState | undefined;
let serialized: string | undefined;
export function getInbox(): InboxState {
  if (!cached) {
    try { const stored = localStorage.getItem(storageKey); cached = stored && stored.length < 1500000 ? parseInbox(JSON.parse(stored)) : defaults(); serialized = stored || undefined; }
    catch { cached = defaults(); }
  }
  return cached;
}
export function updateInbox(change: Partial<InboxState>, persist = true) {
  cached = { ...getInbox(), ...change };
  try { if (persist) { const { error: _error, ...stored } = cached; const encoded = JSON.stringify(stored); if (encoded !== serialized) { localStorage.setItem(storageKey, encoded); serialized = encoded; } } }
  catch { cached = { ...cached, error: t("inboxSaveFailed") }; }
  window.dispatchEvent(new Event(eventName));
}
function subscribe(listener: () => void) {
  const stored = (event: StorageEvent) => { if (event.key === storageKey || event.key === null) { cached = undefined; serialized = undefined; listener(); } };
  window.addEventListener(eventName, listener);
  window.addEventListener('storage', stored);
  return () => { window.removeEventListener(eventName, listener); window.removeEventListener('storage', stored); };
}
export function useInbox() { return useSyncExternalStore(subscribe, getInbox, defaults); }

export async function hash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
export const summaryText = (value: string, limit: number) => value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, limit);

/** `covered` holds the ids of the agent sessions whose attention and completion the host's event journal already reports. */
export async function collectInbox(session: InboxSession, snapshot: unknown, baseline: boolean, canCommit = () => true, persist = true, covered: ReadonlySet<string> = new Set()): Promise<InboxRow[]> {
  const reported = parseSnapshot(snapshot);
  const events = await Promise.all(reported.map(async row => {
    const id = await hash([session.hostId, row.agent, row.sessionId]);
    const eventId = await hash([id, row.eventCount, row.updatedAt, row.state]);
    const event: InboxRow = { id, eventId, sessionId: session.id, hostId: session.hostId, hostName: summaryText(session.local ? localHostLabel(session.target) : session.name, 80), agent: summaryText(row.agent, 80), project: summaryText(row.project, 200), agentSessionId: row.sessionId, state: row.state, updatedAt: new Date(row.updatedAt).toISOString(), paneId: row.paneId?.slice(0, 256) || null, ...(row.paneServer === undefined ? {} : { paneServer: row.paneServer }) };
    return event;
  }));
  if (!canCommit()) return [];
  const state = getInbox();
  const latest = { ...state.latest };
  const rows = new Map(state.rows.map(row => [row.id, row]));
  const alerts: InboxRow[] = [];
  for (const event of events) {
    const previous = latest[event.id];
    delete latest[event.id]; latest[event.id] = event.eventId;
    if (previous === event.eventId) {
      const existing = rows.get(event.id);
      if (existing) rows.set(event.id, { ...existing, sessionId: session.id, hostName: event.hostName });
      continue;
    }
    // The host's event journal speaks for a session it recorded: its entries are the rows, not this latest state of it.
    if (event.state !== 'working' && covered.has(event.id)) { rows.delete(event.id); continue; }
    rows.set(event.id, event);
    if (!baseline && event.state === 'needs_attention') alerts.push(event);
  }
  updateInbox({ latest: Object.fromEntries(Object.entries(latest).slice(-4000)), rows: [...rows.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 100) }, persist);
  return alerts;
}

type PaneSession = { id: string; attached?: { kind: string; name?: string; tmuxServer?: string } };
/** Whether the terminal is attached to the multiplexer session or server `paneId` belongs to. A tmux or rmux report that names its server (`paneServer`) is held only on that server; `strict` requires it to be named. */
function holdsPane(attached: PaneSession['attached'], paneId: string | null | undefined, paneServer: string | undefined, strict: boolean): boolean {
  const zellij = zellijPane(paneId);
  const herdr = herdrPaneOf(paneId);
  const block = rexBlockOf(paneId);
  if (block) return attached?.kind === 'rex' && attached.name === block;
  if (herdr) return attached?.kind === 'herdr' && attached.name === herdr.session;
  if (zellij) return attached?.kind === 'zellij' && attached.name === zellij.session;
  return !!paneId && /^%\d{1,10}$/.test(paneId) && (attached?.kind === 'tmux' || attached?.kind === 'rmux') && ((!strict && paneServer === undefined) || paneServer === attachedPaneServer(attached));
}
/** A host's reports are collected over any one of its connections, so a tap goes to the tab that holds the pane: the reporting one if it does, else another tab of that host attached to the session or server the report names, else the reporting one. */
export function inboxPaneSession<T extends PaneSession & { hostId: string; connected: boolean }>(sessions: T[], reported: T, paneId: string | null | undefined, paneServer?: string): T {
  if (holdsPane(reported.attached, paneId, paneServer, false)) return reported;
  return sessions.find(session => session.hostId === reported.hostId && session.connected && holdsPane(session.attached, paneId, paneServer, true)) ?? reported;
}
/** Makes the pane that raised an event the pane its attached terminal shows, so the Agent view follows that agent and not another one in the session: a tmux or rmux `%N` on the attached server, a `zellij:<session>:<pane>` of the attached Zellij session (Zellij also switches to the pane's tab), a `herdr:<session>:<pane id>` of the attached Herdr server. A pane of any other multiplexer, session or server is left alone, never guessed.
 * A tmux or rmux report from a companion that records no server is looked up on the attached server. A closed pane still opens its session. */
export async function focusInboxPane(invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>, session: PaneSession, paneId: string | null | undefined, paneServer?: string, strict = false): Promise<boolean | undefined> {
  if (!holdsPane(session.attached, paneId, paneServer, strict)) return strict ? false : undefined;
  const attached = session.attached!;
  const zellij = zellijPane(paneId);
  const herdr = herdrPaneOf(paneId);
  // A Rex tab is one block: the tab that holds it already shows it.
  if (rexBlockOf(paneId)) return strict ? true : undefined;
  try {
    if (herdr) {
      const tree = await invoke('herdr_tree', { sessionId: session.id, name: herdr.session }) as { panes: { pane_id: string }[] };
      if (!tree.panes.some(pane => pane.pane_id === herdr.pane)) return strict ? false : undefined;
      await invoke('herdr_action', { sessionId: session.id, name: herdr.session, action: { type: 'focusPane', target: herdr.pane } });
    } else if (zellij) {
      await invoke('zellij_action', { sessionId: session.id, name: zellij.session, action: { type: 'focusPane', pane: zellij.pane } });
    } else {
      const server = attached.tmuxServer;
      await invoke('tmux_action', { sessionId: session.id, action: { type: 'selectPane', target: paneId }, ...(server && server !== 'default' ? { tmuxServer: server } : {}), ...(attached.kind === 'rmux' ? { kind: 'rmux' } : {}) });
    }
    return strict ? true : undefined;
  } catch { return strict ? false : undefined; }
}

/** `waiting` asks the app for the Agent view: only a needs-you event of an agent whose pane the Agent view can follow has a pending card to show. */
export function openInboxEvent(eventId: string, sessions: InboxSession[], expectedSessionId?: string): boolean {
  const row = getInbox().rows.find(row => row.eventId === eventId);
  if (!row || (expectedSessionId !== undefined && row.sessionId !== expectedSessionId) || !sessions.some(session => session.id === row.sessionId && session.hostId === row.hostId && session.connected)) return false;
  updateInbox({ rows: getInbox().rows.map(item => item.eventId === eventId ? { ...item, readEventId: eventId } : item) });
  dispatchInboxOpen(row);
  return true;
}

/** Asks the app to open a reported agent's connection: the session, and for a waiting agent its pending card. `section` picks what the Agents drawer shows. */
export function dispatchInboxOpen(row: Pick<InboxRow, 'sessionId' | 'paneId' | 'paneServer' | 'state' | 'agent'>, section?: 'activity') {
  window.dispatchEvent(new CustomEvent('lazysh-inbox-open', { detail: { sessionId: row.sessionId, paneId: row.paneId, ...(row.paneServer === undefined ? {} : { paneServer: row.paneServer }), waiting: row.state === 'needs_attention' && !!row.paneId && !rexBlockOf(row.paneId) && ['Claude Code', 'Codex'].includes(row.agent), ...(section ? { section } : {}) } }));
}
