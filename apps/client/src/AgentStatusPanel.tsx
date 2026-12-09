import type {ReactNode} from 'react';
import {useId, useMemo, useState} from 'react';
import {ChevronDown, ChevronRight} from 'lucide-react';
import {deriveStatus, fromWork, runningOf, type StatusItem, type StatusKind} from './agentBackgroundWork';
import type {WorkItem} from './agentWork';
import AgentWorkflowList, {isActive, rank, WorkflowBadge} from './AgentWorkflowBadge';
import AgentTaskStop from './AgentTaskStop';
import type {TaskStopper} from './agentDialogAnswer';
import {formatNumber, t} from './i18n/core';
import {formatCountdown, useNow} from './relativeTime';
import './AgentStatusPanel.css';

type Shape = Parameters<typeof deriveStatus>[0];
const shown = 3;
const kinds = {shell: 'agentStatusShells', monitor: 'agentStatusMonitors', agent: 'agentStatusAgents', workflow: 'agentStatusWorkflows'} as const;
const states = {running: 'agentStatusRunning', done: 'agentStatusDone', failed: 'agentStatusFailed', stopped: 'agentStatusStopped', unknown: 'agentStatusUnknown'} as const;

/** A Codex sub-agent's row is named by its thread id, which the TUI's list prints; a Claude Code row by a tool call id, which it is not. */
const threadId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the person is told when the terminal did not switch: the host's fixed reason, in a sentence. */
const enterNote = (reason: string) => reason === 'pane_busy' ? 'agentStatusEnterBusy' : ['no_input_path', 'unsupported_version', 'companion_too_old'].includes(reason) ? 'agentStatusEnterUnavailable' : 'agentStatusEnterFailed';

/** Switches the agent's terminal to the sub-agent of a row: `undefined` once it did, else the reason it did not. */
export type EnterThread = (item: StatusItem) => Promise<string | undefined>;

function EnterButton({item, onEnter}: {item: StatusItem; onEnter: EnterThread}) {
  const [state, setState] = useState<{busy: boolean; reason?: string}>({busy: false});
  return <>
    <button type="button" className="subtle-button agent-status-enter" disabled={state.busy} onClick={async () => {
      setState({busy: true});
      setState({busy: false, reason: await onEnter(item).catch(() => 'not_confirmed')});
    }}>{t(state.busy ? 'agentStatusEntering' : 'agentStatusEnter')}</button>
    {state.reason && <small role="status" className="agent-status-enter-note">{t(enterNote(state.reason))}</small>}
  </>;
}

function Row({item, now, onOpen, onEnter, stop}: {item: StatusItem; now: number; onOpen?: (item: StatusItem) => void; onEnter?: EnterThread; stop?: TaskStopper}) {
  const end = item.endedAt ?? now, elapsed = item.startedAt !== undefined && end >= item.startedAt ? formatCountdown(end - item.startedAt) : undefined;
  const head = <>
    <span className="agent-status-label">{item.label || t(kinds[item.kind], {count: 1})}</span>
    {item.type && <span className="agent-status-type">{item.type}</span>}
    <span className="agent-status-meta">{[t(states[item.state]), elapsed, item.tokens !== undefined && t('agentStatusTokens', {tokens: formatNumber(item.tokens, {notation: 'compact'})})].filter(Boolean).join(' · ')}</span>
  </>;
  // The command and what it printed come from the companion's whole-conversation record.
  const output = item.events?.length ? item.events.join('\n') : item.last;
  return <li data-state={item.state}>{item.command || output ? <details><summary>{head}</summary>
    {item.command && <pre>{item.command}</pre>}
    {output && <pre aria-label={t('agentStatusOutput')}>{output}</pre>}
  </details> : head}
    {item.detail && item.kind !== 'agent' && <small>{item.detail}</small>}
    {item.childPath && onOpen && <button type="button" className="subtle-button agent-status-open" onClick={() => onOpen(item)}>{t('agentStatusOpen')}</button>}
    {item.kind === 'agent' && threadId.test(item.id) && onEnter && <EnterButton item={item} onEnter={onEnter} />}
    {stop && <AgentTaskStop item={item} send={stop} />}
  </li>;
}

/** The area under the prompt in the Claude Code TUI: counters for background shells and monitors that open their list, the tree of
 * sub-agents, and one badge that holds every dynamic workflow and opens their list. Compact (one row) until opened; nothing while
 * no background work runs. */
export default function AgentStatusPanel({messages, work, onOpen, onExplore, onEnter, stop, modelChip}: {modelChip?: ReactNode; messages: Shape; work?: readonly WorkItem[]; onOpen?: (item: StatusItem) => void; /** Opens a workflow's explorer. */ onExplore?: (item: StatusItem) => void; /** Shows a sub-agent in the agent's own terminal; offered on a row only when the host says it can. */ onEnter?: EnterThread; /** Sends the agent one message, for a running task's Stop. */ stop?: TaskStopper}) {
  // The companion reads the whole conversation; without it the loaded messages are all there is.
  const derived = useMemo(() => work ? fromWork(work) : deriveStatus(messages), [messages, work]);
  const live = derived.some(item => item.state === 'running' || item.state === 'unknown');
  const now = useNow(1000, live);
  const items = useMemo(() => work ? fromWork(work, now) : derived, [work, derived, now]);
  const [open, setOpen] = useState(false), [flowsOpen, setFlowsOpen] = useState(false), [more, setMore] = useState(false), [endedMore, setEndedMore] = useState(false), [chosen, setViewer] = useState<StatusKind>();
  const treeId = useId(), viewerId = useId(), workflowsId = useId();
  // Workflows count in their own badge, so the rest keeps its own count and list.
  const others = items.filter(item => item.kind !== 'workflow'), workflows = items.filter(item => item.kind === 'workflow');
  const running = others.filter(item => item.state === 'running').length;
  if (!live && !modelChip) return null;
  const counters = (['shell', 'monitor'] as const).map(kind => [kind, runningOf(items, kind)] as const).filter(([, count]) => count > 0);
  const tree = items.filter(item => item.kind === 'agent').sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || (b.startedAt ?? 0) - (a.startedAt ?? 0));
  const rows = more ? tree : tree.slice(0, shown);
  // What still runs comes first, then what is not confirmed, then the history, newest end first; the history folds behind a button.
  // A kind with nothing running has no counter, so its list closes with it.
  const viewer = counters.some(([kind]) => kind === chosen) ? chosen : undefined;
  const listed = items.filter(item => item.kind === viewer).sort((a, b) => rank(a) - rank(b) || (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0));
  const active = listed.filter(item => rank(item) < 2), ended = listed.filter(item => rank(item) === 2);
  const endedRows = endedMore ? ended : ended.slice(0, shown);
  return <section className="agent-status" aria-label={t('agentStatusTitle')}>
    {/* A chip only partly in view is not scrolled into view by the browser's own focus, so the keyboard would land on a clipped chip. */}
    <div className="agent-status-bar" onFocus={event => (event.target as HTMLElement).scrollIntoView?.({inline: 'nearest', block: 'nearest'})}>
      {modelChip}
      {live && <>{others.some(item => item.state === 'running' || item.state === 'unknown') && <button type="button" className="agent-status-toggle" aria-expanded={open} aria-controls={treeId} onClick={() => setOpen(value => !value)}>
        {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
        <span>{running > 0 ? t('agentStatusRunningCount', {count: running}) : t('agentStatusUnknownCount', {count: others.filter(item => item.state === 'unknown').length})}</span>
      </button>}
      {counters.map(([kind, count]) => <button key={kind} type="button" className="agent-status-counter" aria-expanded={viewer === kind} aria-controls={viewerId}
        onClick={() => setViewer(current => current === kind ? undefined : kind)}>{t(kinds[kind], {count})}</button>)}
      <WorkflowBadge workflows={workflows} now={now} expanded={flowsOpen} controls={workflowsId} onToggle={() => setFlowsOpen(value => !value)} /></>}
    </div>
    <div id={treeId} hidden={!live || !open}>{live && open && <>
      {tree.length > 0 && <ul className="agent-status-tree">{rows.map(item => <Row key={item.id} item={item} now={now} onOpen={onOpen} onEnter={onEnter} stop={stop} />)}</ul>}
      {tree.length > shown && <button type="button" className="subtle-button" onClick={() => setMore(value => !value)}>{more ? t('agentStatusFewer') : t('agentStatusMore', {count: tree.length - shown})}</button>}
    </>}</div>
    <div id={viewerId} hidden={!live || !viewer}>{live && viewer && <ul className="agent-status-tree" aria-label={t(kinds[viewer], {count: runningOf(items, viewer)})}>{[...active, ...endedRows].map(item => <Row key={item.id} item={item} now={now} onOpen={onOpen} onEnter={onEnter} stop={stop} />)}</ul>}
      {live && viewer && ended.length > shown && <button type="button" className="subtle-button" onClick={() => setEndedMore(value => !value)}>{endedMore ? t('agentStatusFewer') : t('agentStatusMore', {count: ended.length - shown})}</button>}</div>
    {/* Under the row, outside its scroll, so the list is never clipped. It closes with the last active workflow. */}
    <div id={workflowsId} hidden={!flowsOpen || !workflows.some(isActive)}>{flowsOpen && workflows.some(isActive) && <AgentWorkflowList workflows={workflows} now={now} onExplore={onExplore} />}</div>
  </section>;
}
