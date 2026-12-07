import {useState} from 'react';
import type {CSSProperties} from 'react';
import type {StatusItem} from './agentBackgroundWork';
import {formatCountdown} from './relativeTime';
import {t} from './i18n/core';
import {workflowName, workflowProgress} from './agentWorkflowProgress';
import {stateText} from './AgentWorkflow';

const shown = 3;
/** What still runs comes first, then what is not confirmed, then the history. */
export const rank = (item: StatusItem) => item.state === 'running' ? 0 : item.state === 'unknown' ? 1 : 2;
export const isActive = (item: StatusItem) => rank(item) < 2;
const since = (item: StatusItem, now: number) => {
  const end = item.endedAt ?? now;
  return item.startedAt !== undefined && end >= item.startedAt ? formatCountdown(end - item.startedAt) : undefined;
};

/** The segmented bar: one segment per phase, or a moving stripe when the run has no details yet. */
export function WorkflowBar({item}: {item: StatusItem}) {
  const tree = item.workflow, name = workflowName(item, t('agentStatusWorkflows', {count: 1}));
  if (!tree) return <div className="agent-workflow-bar" role="progressbar" aria-label={t('agentWorkflowProgressLabel', {name})} aria-valuetext={t('agentWorkflowLaunchOnly')}><span data-indeterminate="" /></div>;
  const progress = workflowProgress(tree);
  return <div className="agent-workflow-bar" role="progressbar" aria-label={t('agentWorkflowProgressLabel', {name})} aria-valuemin={0} aria-valuemax={progress.known} aria-valuenow={progress.finished}
    aria-valuetext={t('agentWorkflowProgressText', {done: progress.finished, total: progress.known})}>
    {progress.fills.map((fill, index) => <span key={index} style={{'--fill': `${Math.round(fill * 100)}%`} as CSSProperties} />)}
  </div>;
}

/** The one chip that holds every workflow: how many are active, a pulse while one runs and the time the longest-running one has gone. */
export function WorkflowBadge({workflows, now, expanded, controls, onToggle}: {workflows: readonly StatusItem[]; now: number; expanded: boolean; controls: string; onToggle: () => void}) {
  const active = workflows.filter(isActive), running = workflows.filter(item => item.state === 'running');
  if (!active.length) return null;
  const longest = running.reduce<StatusItem | undefined>((first, item) => first === undefined || (item.startedAt ?? now) < (first.startedAt ?? now) ? item : first, undefined);
  const elapsed = longest && since(longest, now);
  return <button type="button" className="agent-status-counter agent-workflow-badge" aria-expanded={expanded} aria-controls={controls} onClick={onToggle}>
    {running.length > 0 && <span className="agent-workflow-pulse" aria-hidden="true" />}
    <span>{t('agentStatusWorkflowCount', {count: active.length})}</span>
    {elapsed && <span className="agent-workflow-badge-time">{elapsed}</span>}
  </button>;
}

function WorkflowRow({item, now, onExplore}: {item: StatusItem; now: number; onExplore?: (item: StatusItem) => void}) {
  const tree = item.workflow, progress = tree && workflowProgress(tree);
  const facts = [t(stateText[item.state]), progress?.title && t('agentWorkflowStripPhase', {title: progress.title, index: progress.phase + 1, total: progress.phases}),
    progress && t('agentWorkflowStripAgents', {done: progress.finished, total: progress.known}), since(item, now)].filter(Boolean).join(' · ');
  const body = <>
    <strong className="agent-workflow-row-name">{workflowName(item, t('agentStatusWorkflows', {count: 1}))}</strong>
    <span className="agent-workflow-row-facts">{facts}</span>
    <WorkflowBar item={item} />
    {!tree && <small>{t('agentWorkflowLaunchOnly')}</small>}
  </>;
  // A tap opens the explorer without taking focus from the terminal input.
  return <li data-state={item.state}>{tree && onExplore
    ? <button type="button" className="agent-workflow-row" onPointerDown={event => event.preventDefault()} onClick={() => onExplore(item)}>{body}</button>
    : <div className="agent-workflow-row">{body}</div>}</li>;
}

/** What the badge opens, under the chip row: running workflows first, then the ended ones newest first, folded past three. */
export default function AgentWorkflowList({workflows, now, onExplore}: {workflows: readonly StatusItem[]; now: number; onExplore?: (item: StatusItem) => void}) {
  const [more, setMore] = useState(false);
  const sorted = [...workflows].sort((a, b) => rank(a) - rank(b) || (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0));
  const current = sorted.filter(isActive), ended = sorted.filter(item => !isActive(item));
  return <>
    <ul className="agent-status-tree agent-workflow-list" aria-label={t('agentStatusWorkflowCount', {count: current.length})}>
      {[...current, ...(more ? ended : ended.slice(0, shown))].map(item => <WorkflowRow key={item.id} item={item} now={now} onExplore={onExplore} />)}
    </ul>
    {ended.length > shown && <button type="button" className="subtle-button" onClick={() => setMore(value => !value)}>{more ? t('agentStatusFewer') : t('agentStatusMore', {count: ended.length - shown})}</button>}
  </>;
}
