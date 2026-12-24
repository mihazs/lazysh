import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {ArrowLeft, ChevronDown, ChevronRight} from 'lucide-react';
import {fromWork, type StatusItem} from './agentBackgroundWork';
import type {WorkItem, WorkflowAgent} from './agentWork';
import AgentTaskStop from './AgentTaskStop';
import type {TaskStopper} from './agentDialogAnswer';
import {AgentRow, BoundedText, stateText} from './AgentWorkflow';
import {WorkflowBar} from './AgentWorkflowBadge';
import {isFinished, workflowName} from './agentWorkflowProgress';
import {formatDate, formatNumber, t} from './i18n/core';
import {formatCountdown, useNow} from './relativeTime';

type Filter = 'all' | 'running' | 'failed';
const shownPerPhase = 20;
const filters = [['all', 'agentWorkflowFilterAll'], ['running', 'agentStatusRunning'], ['failed', 'agentStatusFailed']] as const;
const matches = (filter: Filter, agent: WorkflowAgent) => filter === 'all' || (filter === 'running' ? agent.state === 'running' : agent.state === 'failed' || agent.state === 'stopped');

/** A workflow opened full-panel, as the TUI's workflow view: header with the bar and totals, the phases (only the running one open),
 * and each phase's agents. It reads the live `work` list, so it updates in place while running and stops when the run ends. */
export default function AgentWorkflowExplorer({work, id, hidden, onBack, onOpen, stop}: {work: readonly WorkItem[]; id: string; /** Kept mounted but out of sight while one of its agents is open, so its place survives. */ hidden?: boolean; onBack: () => void; onOpen?: (item: StatusItem) => void; /** Sends the agent one message, for the running workflow's Stop. */ stop?: TaskStopper}) {
  const running = work.some(item => item.id === id && item.state === 'running');
  const now = useNow(1000, running);
  const item = useMemo(() => fromWork(work, now).find(candidate => candidate.id === id), [work, now, id]);
  const [filter, setFilter] = useState<Filter>('all'), [opened, setOpened] = useState<Record<string, boolean>>({}), [all, setAll] = useState<Record<string, boolean>>({});
  const body = useRef<HTMLDivElement>(null), top = useRef(0);
  useLayoutEffect(() => {if (!hidden && body.current) body.current.scrollTop = top.current;}, [hidden]);
  const raw = work.find(candidate => candidate.id === id), started = item?.startedAt === undefined ? undefined : t('agentWorkflowStarted', {time: formatDate(item.startedAt, {hour: 'numeric', minute: '2-digit'})});
  const tree = item?.workflow, name = item ? workflowName(item, t('agentStatusWorkflows', {count: 1})) : '';
  const groups = tree ? [...tree.phases.map(phase => ({title: phase.title, state: phase.state, agents: tree.agents.filter(agent => agent.phase === phase.title)})),
    {title: t('agentWorkflowLoose'), state: 'unknown' as const, agents: tree.agents.filter(agent => !tree.phases.some(phase => phase.title === agent.phase))}].filter((group, index) => index < tree.phases.length || group.agents.length) : [];
  const end = item?.endedAt ?? now, elapsed = item?.startedAt !== undefined && end >= item.startedAt ? formatCountdown(end - item.startedAt) : undefined;
  return <div className="agent-child" hidden={hidden}>
    <header><button type="button" className="subtle-button" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />{t('agentStatusBack')}</button><strong title={name}>{name}</strong></header>
    <div className="agent-workflow agent-workflow-explorer" ref={body} onScroll={event => {if (!hidden) top.current = event.currentTarget.scrollTop;}}>
      {item && <>
        <p className="agent-workflow-totals">{[t(stateText[item.state]), elapsed, tree && t('agentWorkflowTotals', {agents: tree.totals.agents, tools: tree.totals.toolCalls, tokens: formatNumber(tree.totals.tokens)})].filter(Boolean).join(' · ')}</p>
        <WorkflowBar item={item} />
        {stop && <AgentTaskStop key={id} item={item} send={stop} />}
        {(raw?.runId || started) && <p className="agent-workflow-detail">{[raw?.runId && t('agentWorkflowRun', {id: raw.runId}), started].filter(Boolean).join(' · ')}</p>}
        {raw?.resumedFromRunId && <p className="agent-workflow-detail">{t('agentWorkflowResumed', {id: raw.resumedFromRunId})}</p>}
        {tree?.scriptPath && <p className="agent-workflow-detail"><strong>{t('agentWorkflowScript')}</strong> <span>{tree.scriptPath.split(/[\\/]/).pop()}</span></p>}
        {tree?.error && <BoundedText label={t('agentWorkflowError')} text={tree.error} />}
        {tree?.args && <BoundedText label={t('agentWorkflowArgs')} text={tree.args} />}
        {tree?.result && <BoundedText label={t('agentWorkflowReturned')} text={tree.result} />}
        {!tree && <p>{t('agentWorkflowLaunchOnly')}</p>}
        {tree && <>
          <div className="agent-workflow-filters" role="group" aria-label={t('agentWorkflowFilters')}>
            {filters.map(([value, key]) => <button key={value} type="button" className="subtle-button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{t(key)}</button>)}
          </div>
          <ol className="agent-workflow-phases">{groups.map(group => {
            const listed = group.agents.filter(agent => matches(filter, agent));
            if (filter !== 'all' && !listed.length) return null;
            const open = filter !== 'all' || (opened[group.title] ?? group.state === 'running');
            // Failed and stopped agents stay in view however long the phase is.
            const visible = all[group.title] ? listed : listed.filter((agent, index) => index < shownPerPhase || agent.state === 'failed' || agent.state === 'stopped');
            const done = group.agents.filter(isFinished).length;
            return <li key={group.title} data-state={group.state}>
              <button type="button" className="agent-workflow-phase" aria-expanded={open} onClick={() => setOpened(current => ({...current, [group.title]: !open}))}>
                {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                <strong>{group.title}</strong><span>{t('agentWorkflowStripAgents', {done, total: group.agents.length})}</span>
              </button>
              {open && <ul>
                {visible.map(agent => <AgentRow key={agent.agentId} agent={agent} onOpen={onOpen} title={name} detailed />)}
                {visible.length < listed.length && <li><button type="button" className="subtle-button" onClick={() => setAll(current => ({...current, [group.title]: true}))}>{t('agentWorkflowShowMore', {count: listed.length - visible.length})}</button></li>}
              </ul>}
            </li>;
          })}</ol>
        </>}
      </>}
    </div>
  </div>;
}
