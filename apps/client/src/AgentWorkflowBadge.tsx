import type {CSSProperties} from 'react';
import type {StatusItem} from './agentBackgroundWork';
import {formatCountdown} from './relativeTime';
import {t} from './i18n/core';
import {workflowName, workflowProgress} from './agentWorkflowProgress';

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

/** One 44px row above the composer while a workflow runs: name, phase, agents finished and elapsed time. Opens the explorer. */
export default function AgentWorkflowStrip({items, now, onExplore}: {items: readonly StatusItem[]; now: number; onExplore?: (item: StatusItem) => void}) {
  const [item, ...rest] = items.filter(candidate => candidate.kind === 'workflow' && candidate.state === 'running').sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  if (!item) return null;
  const tree = item.workflow, progress = tree && workflowProgress(tree);
  const elapsed = item.startedAt !== undefined && now >= item.startedAt ? formatCountdown(now - item.startedAt) : undefined;
  const body = <>
    <strong className="agent-workflow-strip-name">{workflowName(item, t('agentStatusWorkflows', {count: 1}))}</strong>
    {progress?.title && <span className="agent-workflow-strip-phase">{t('agentWorkflowStripPhase', {title: progress.title, index: progress.phase + 1, total: progress.phases})}</span>}
    {progress && <span>{t('agentWorkflowStripAgents', {done: progress.finished, total: progress.known})}</span>}
    {elapsed && <span>{elapsed}</span>}
    {rest.length > 0 && <span>{t('agentWorkflowStripMore', {count: rest.length})}</span>}
  </>;
  return <div className="agent-workflow-strip">
    {tree && onExplore ? <button type="button" onPointerDown={event => event.preventDefault()} onClick={() => onExplore(item)}>{body}</button> : <div>{body}</div>}
    <WorkflowBar item={item} />
  </div>;
}
