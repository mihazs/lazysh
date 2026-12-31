import {t, useUi, formatDateTime, formatNumber} from './i18n/core';
import { Archive, ChevronDown, ChevronRight, Inbox, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { formatRelativeTime, pathBasename, useNow } from './relativeTime';
import { StatusRing, reportedTones } from './AgentStatus';
import './NotificationPanel.css';
import { bindProtectedInvoke, captureAccess, useProtectedInvoke } from './access';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { isAndroidApp } from './isAndroidApp';
import { isPermissionGranted, onAction, registerActionTypes, requestPermission } from '@tauri-apps/plugin-notification';
import { collectInbox, getInbox, isUnread, openInboxEvent, updateInbox, useInbox, type InboxRow, type InboxSession } from './notificationStore';
import { herdrTransitionEvent, type HerdrTransition } from './herdrEvents';
import { collectHerdrTransition, reportedByHerdr, withAgentSession } from './herdrInbox';
import { collectJournal, readJournal } from './eventJournalInbox';
import { followHerdrServer, herdrMonitorStreams } from './herdrMonitor';

const JOURNAL_RETRY_MS = 10 * 60_000;
const reasonLabels = { question: 'inboxReasonQuestion', approval: 'inboxReasonApproval', plan: 'inboxReasonPlan', menu: 'inboxReasonMenu', attention: 'inboxReasonAttention', interrupted: 'inboxReasonInterrupted', completion: 'inboxReasonCompletion', failed: 'inboxReasonFailed', host_restarted: 'inboxReasonHostRestarted', multiplexer_failed: 'inboxReasonMultiplexerFailed' } as const;
const inboxGroups = [['needs_attention', 'inboxNeedsYou'], ['working', 'inboxWorking'], ['done', 'inboxDone']] as const;
import { errorMessage } from './SessionTools';

export function NotificationMonitor({ sessions }: { sessions: InboxSession[] }) {
  const [lease] = useState(captureAccess);
  const invoke = useMemo(() => bindProtectedInvoke(lease), [lease]);
  // The Herdr event streams outlive a poll: a host that connects must not reopen the stream of every other host.
  const streams = useMemo(() => herdrMonitorStreams(lease, invoke), [lease, invoke]);
  useEffect(() => () => streams.close(), [streams]);
  const state = useInbox();
  const currentSessions = useRef(sessions);
  currentSessions.current = sessions;
  const baselineHosts = useRef(new Set<string>());
  // Hosts whose companion predates the event journal, asked again after JOURNAL_RETRY_MS in case it was updated.
  const unsupported = useRef(new Map<string, number>());
  const connected = sessions.filter(session => session.connected);
  const sessionKey = connected.map(session => session.id).sort().join(':');
  useEffect(() => {
    if (!state.monitoring || !isTauri()) { baselineHosts.current.clear(); streams.close(); return; }
    let active = true;
    let running = false;
    async function poll() {
      if (!active || running || !getInbox().monitoring) return;
      running = true;
      const hosts = [...new Map(currentSessions.current.filter(session => session.connected).map(session => [session.hostId, session])).values()].slice(0, 32);
      const failures: string[] = [];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(4, hosts.length) }, async () => {
        while (active && getInbox().monitoring) {
          const session = hosts[next++];
          if (!session) return;
          try {
            const snapshot = await invoke('agent_snapshot', { sessionId: session.id });
            const valid = () => active && getInbox().monitoring && currentSessions.current.some(item => item.id === session.id && item.connected);
            if (!valid()) continue;
            // A host whose companion has the event journal also reports what happened between two polls; one that has not keeps the snapshot alone.
            let journalAlerts: InboxRow[] = [];
            let covered = new Set<string>();
            if ((unsupported.current.get(session.hostId) ?? 0) <= Date.now()) {
              try {
                const read = await readJournal(invoke, session, getInbox().journals[session.hostId]);
                if (!valid()) continue;
                if (read) ({ alerts: journalAlerts, covered } = await collectJournal(session, read, valid, false, (sessionKey, row) => reportedByHerdr({ ...row, id: sessionKey })));
                else unsupported.current.set(session.hostId, Date.now() + JOURNAL_RETRY_MS);
              } catch { /* the snapshot below is the fallback, and a host that cannot answer it fails there; the next poll continues from the stored cursor */ }
            }
            // A turn Herdr already reported is not a second alert when the hook's report of it arrives.
            const alerts = [...journalAlerts, ...await collectInbox(session, snapshot, !baselineHosts.current.has(session.hostId), valid, false, covered)].filter(event => !reportedByHerdr(event));
            if (!valid()) continue;
            baselineHosts.current.add(session.hostId);
            if (alerts.length && getInbox().notifications && await isPermissionGranted()) {
              for (const event of alerts) {
                if (!valid() || !getInbox().notifications) break;
                // The title already says "Needs you", so a plain attention report names its project alone.
                const what = event.reason && (event.reason !== 'attention' || !event.project) ? t(reasonLabels[event.reason]) : '';
                await invoke('notify_agent_attention', { sessionId: session.id, agent: event.agent, project: [what, event.project].filter(Boolean).join(' · '), eventId: event.eventId });
              }
            }
            // The host's Herdr tells a blocked or finished agent at once, whatever page is shown; this poll stays the fallback.
            await followHerdrServer(streams, invoke, session, valid);
          } catch (e) { failures.push(`${session.name.slice(0, 80)}: ${errorMessage(e).slice(0, 300)}`); }
        }
      }));
      if (active) { streams.keep(new Set(hosts.map(host => host.id))); updateInbox({ error: failures.join('\n').slice(0, 2000) }); }
      running = false;
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 15000);
    const refresh = () => void poll();
    window.addEventListener('lazysh-inbox-refresh', refresh);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('lazysh-inbox-refresh', refresh); };
  }, [state.monitoring, sessionKey]);
  // A pane a followed Herdr server reports blocked or done, from the monitor's own stream or a Herdr view's: the stream tells at once, without the next poll.
  useEffect(() => {
    if (!state.monitoring || !isTauri()) return;
    let active = true;
    const changed = (event: Event) => void (async () => {
      const detail = (event as CustomEvent<HerdrTransition>).detail;
      const session = currentSessions.current.find(item => item.id === detail.sessionId && item.connected);
      if (!session || !active || !getInbox().monitoring) return;
      const valid = () => active && getInbox().monitoring && currentSessions.current.some(item => item.id === session.id && item.hostId === session.hostId && item.connected);
      const transition = await withAgentSession(invoke, detail);
      if (!valid()) return;
      const alert = await collectHerdrTransition(session, transition, valid);
      if (alert && valid() && getInbox().notifications && await isPermissionGranted() && valid() && getInbox().notifications) {
        await invoke('notify_agent_attention', { sessionId: session.id, agent: alert.agent, project: alert.project, eventId: alert.eventId });
      }
    })().catch(e => { if (active) updateInbox({ error: errorMessage(e).slice(0, 2000) }); });
    window.addEventListener(herdrTransitionEvent, changed);
    return () => { active = false; window.removeEventListener(herdrTransitionEvent, changed); };
  }, [state.monitoring, sessionKey]);
  useEffect(() => {
    if (!state.notifications || !isTauri()) return;
    let active = true;
    let remove: (() => void) | undefined;
    void registerActionTypes([{ id: 'lazysh-agent', actions: [{ id: 'open-session', title: t("inboxOpenSessionAction"), foreground: true }] }]).then(() => onAction(event => {
      const id = event.notification?.extra?.lazyshEventId;
      const sessionId = event.notification?.extra?.lazyshSessionId;
      if (active && typeof id === 'string' && typeof sessionId === 'string' && ['tap', 'open-session'].includes(event.actionId)) openInboxEvent(id, currentSessions.current, sessionId);
    })).then(listener => { if (active) remove = () => void listener.unregister(); else void listener.unregister(); }).catch(e => updateInbox({ error: errorMessage(e) }));
    return () => { active = false; remove?.(); };
  }, [state.notifications]);
  return null;
}

/** `embedded` shows just the events (Agents Activity); monitoring and system-notification settings stay in Settings. */
export default function NotificationPanel({ sessions, embedded = false, hidden = false }: { sessions: InboxSession[]; embedded?: boolean; hidden?: boolean }) {
  const invoke = useProtectedInvoke();
  useUi();
  const idPrefix = useId();
  const state = useInbox();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'' | 'inboxEnabled' | 'inboxPermissionDenied' | 'inboxTestSubmitted' | 'inboxConnectionEnded'>('');
  async function enable() {
    setBusy(true); setStatus('');
    try {
      const granted = await isPermissionGranted() || await requestPermission() === 'granted';
      updateInbox({ notifications: granted });
      setStatus(granted ? "inboxEnabled" : "inboxPermissionDenied");
    } catch (e) { updateInbox({ error: errorMessage(e) }); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true); setStatus('');
    try { await invoke('notification_test'); setStatus("inboxTestSubmitted"); }
    catch (e) { updateInbox({ error: errorMessage(e) }); }
    finally { setBusy(false); }
  }
  const [settingsOpen, setSettingsOpen] = useState(() => !state.monitoring || state.rows.length === 0);
  const [showRead, setShowRead] = useState(false);
  const [collapsed, setCollapsed] = useState<Partial<Record<InboxRow['state'], boolean>>>({});
  const now = useNow(30000, state.rows.length > 0);
  const listed = showRead ? state.rows : state.rows.filter(isUnread);
  const groups = inboxGroups.map(([group, label]) => [group, label, listed.filter(row => row.state === group)] as const).filter(([, , rows]) => rows.length);
  if (embedded && state.rows.length === 0) return null;
  return <section hidden={hidden} className="tool-panel notification-panel" data-embedded={embedded || undefined} aria-label={t("inboxTitle")}>
    <div className="inbox-header">
      <h3>{t("inboxTitle")}</h3>
      <label className="inbox-show-read"><input type="checkbox" checked={showRead} onChange={event => setShowRead(event.target.checked)} />{t("inboxShowRead")}</label>
      <button type="button" className="icon-button" aria-label={t("inboxRefresh")} title={t("inboxRefresh")} disabled={!state.monitoring || !isTauri()} onClick={() => window.dispatchEvent(new Event('lazysh-inbox-refresh'))}><RefreshCw size={16} aria-hidden="true" /></button>
      <button type="button" className="icon-button" aria-label={t("inboxClear")} title={t("inboxClear")} disabled={!state.rows.length} onClick={() => updateInbox({ rows: [] })}><Trash2 size={16} aria-hidden="true" /></button>
    </div>
    {!embedded && <p className="inbox-status" data-monitoring={state.monitoring ? 'true' : 'false'}>{state.monitoring ? t("inboxMonitoringOn") : t("inboxMonitoringOff")}</p>}
    {state.error && <p className="inline-error" role="alert">{state.error}</p>}
    {status && <p role="status">{t(status)}</p>}
    {state.rows.length === 0 && <div className="inbox-empty"><Inbox size={28} aria-hidden="true" /><strong>{t("inboxEmptyTitle")}</strong><span>{t("inboxEmpty")}</span></div>}
    {state.rows.length > 0 && listed.length === 0 && <p className="inbox-all-read" role="status">{t("inboxAllRead")}</p>}
    {groups.map(([group, label, rows]) => <div className="inbox-group" data-state={group} key={group}>
      <h4><button type="button" className="status-group-toggle" aria-expanded={!collapsed[group]} onClick={() => setCollapsed(previous => ({ ...previous, [group]: !previous[group] }))}>
        <span>{t(label)}</span><span className="status-group-count">{formatNumber(rows.length)}</span><ChevronDown size={14} aria-hidden="true" />
      </button></h4>
      {!collapsed[group] && <div className="notification-list">{rows.map(row => {
        const connected = sessions.some(session => session.id === row.sessionId && session.hostId === row.hostId && session.connected);
        return <article className="inbox-row" key={row.id} data-state={row.state} data-read={isUnread(row) ? undefined : 'true'} aria-labelledby={`${idPrefix}-${row.id}`}>
          <StatusRing tone={reportedTones[row.state]} />
          <div className="inbox-row-body">
            <strong id={`${idPrefix}-${row.id}`}>{row.agent}</strong>
            <span className="inbox-row-context"><span className="inbox-project">{pathBasename(row.project)}</span><span>{row.hostName}</span>{row.reason && <span className="inbox-reason" data-reason={row.reason}>{t(reasonLabels[row.reason])}</span>}{!isUnread(row) && <span>{t("inboxRead")}</span>}<time dateTime={row.updatedAt} title={formatDateTime(new Date(row.updatedAt))}>{formatRelativeTime(row.updatedAt, now)}</time></span>
            {row.project && <code>{row.project}</code>}
          </div>
          <div className="inbox-row-actions">
            <button type="button" className="icon-button" aria-label={t("inboxArchive")} title={t("inboxArchive")} onClick={() => updateInbox({ rows: state.rows.filter(event => event.id !== row.id) })}><Archive size={16} aria-hidden="true" /></button>
            <button type="button" className="icon-button inbox-open" aria-label={t("inboxOpenConnected")} title={connected ? t("inboxOpenConnected") : t("inboxConnectionEnded")} disabled={!connected} onClick={() => { if (!openInboxEvent(row.eventId, sessions)) setStatus("inboxConnectionEnded"); }}><ChevronRight size={18} aria-hidden="true" /></button>
          </div>
        </article>;
      })}</div>}
    </div>)}
    {!embedded && <details className="inbox-settings" open={settingsOpen} onToggle={event => setSettingsOpen(event.currentTarget.open)}>
      <summary><Settings2 size={16} aria-hidden="true" />{t("inboxSettings")}</summary>
      <p>{t("inboxExplanation")}</p>
      <label className="inbox-switch"><input type="checkbox" checked={state.monitoring} disabled={!isTauri()} onChange={event => updateInbox({ monitoring: event.target.checked })} />{t("inboxMonitor")}</label>
      <div className="inbox-settings-actions">
        {state.notifications ? <button type="button" onClick={() => updateInbox({ notifications: false })}>{t("inboxPause")}</button> : <button type="button" disabled={busy || !isTauri()} onClick={() => void enable()}>{t("inboxEnable")}</button>}
        <button type="button" disabled={busy || !state.notifications || !isTauri()} onClick={() => void test()}>{t("inboxTest")}</button>
        {isAndroidApp() && <button type="button" onClick={() => void invoke('open_notification_settings').catch(e => updateInbox({ error: errorMessage(e) }))}>{t("inboxAndroidSettings")}</button>}
      </div>
      <p>{t("inboxPrivacy")}</p>
      {!isTauri() && <p>{t("inboxNativeRequired")}</p>}
    </details>}
  </section>;
}
