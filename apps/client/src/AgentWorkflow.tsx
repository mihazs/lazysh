import {useState} from 'react';
import {formatNumber, t} from './i18n/core';
import {formatCountdown} from './relativeTime';
import type {StatusItem} from './agentBackgroundWork';
import type {WorkflowAgent} from './agentWork';

export const stateText = {running: 'agentStatusRunning', done: 'agentStatusDone', failed: 'agentStatusFailed', stopped: 'agentStatusStopped', unknown: 'agentStatusUnknown', pending: 'agentWorkflowPending'} as const;

const shownChars = 160;
/** Text the companion already bounded, shown in full only on request. */
export function BoundedText({label, text}: {label: string; text: string}) {
  const [full, setFull] = useState(false);
  const long = text.length > shownChars;
  return <p className="agent-workflow-detail"><strong>{label}</strong> <span>{full || !long ? text : `${text.slice(0, shownChars)}…`}</span>
    {long && <button type="button" className="subtle-button" aria-expanded={full} aria-label={`${t(full ? 'agentStatusFewer' : 'agentWorkflowShowText')}: ${label}`} onClick={() => setFull(!full)}>{t(full ? 'agentStatusFewer' : 'agentWorkflowShowText')}</button>}</p>;
}

export function AgentRow({agent, onOpen, title, detailed}: {agent: WorkflowAgent; onOpen?: (item: StatusItem) => void; title: string; /** The explorer's row: also the prompt, result or error, attempt and model. */ detailed?: boolean}) {
  const facts = [agent.toolCalls !== undefined && t('agentWorkflowToolCalls', {value: agent.toolCalls}), agent.tokens !== undefined && t('agentWorkflowTokens', {value: formatNumber(agent.tokens)}),
    agent.durationMs !== undefined && formatCountdown(agent.durationMs)].filter(Boolean).join(' · ');
  const label = agent.label || agent.agentId;
  return <li>
    <div className="agent-status-head">
      <span className="agent-status-state" data-state={agent.state}>{t(stateText[agent.state])}</span>
      <strong>{label}</strong>
      {facts && <small>{facts}</small>}
      {agent.last && <span className="agent-status-last">{agent.last}</span>}
    </div>
    {detailed && <>
      {(agent.model || (agent.attempt ?? 1) > 1) && <small className="agent-status-last">{[agent.model, (agent.attempt ?? 1) > 1 && t('agentWorkflowAttempt', {count: agent.attempt ?? 1})].filter(Boolean).join(' · ')}</small>}
      {agent.prompt && <BoundedText label={t('agentWorkflowPrompt')} text={agent.prompt} />}
      {agent.result && <BoundedText label={t('agentWorkflowResult')} text={agent.result} />}
      {agent.error && <BoundedText label={t('agentWorkflowError')} text={agent.error} />}
    </>}
    {agent.childPath && onOpen && <button type="button" className="subtle-button agent-status-open" onClick={() => onOpen({id: agent.agentId, kind: 'agent', label: `${title} · ${label}`, state: agent.state, background: true, childPath: agent.childPath})}>{t('agentStatusOpen')}</button>}
  </li>;
}

/** A dynamic workflow as the agent's own screen draws it: phases as a stepper, each agent under its phase, and the totals. */
export default function AgentWorkflow({item, elapsed, onOpen, onExplore}: {item: StatusItem; /** Time since the workflow's own start (frozen at its end), not the session's. */ elapsed?: string; onOpen?: (item: StatusItem) => void; onExplore?: (item: StatusItem) => void}) {
  const tree = item.workflow;
  if (!tree) return null;
  const title = tree.name ?? item.label;
  const phases = tree.phases.map(phase => ({...phase, agents: tree.agents.filter(agent => agent.phase === phase.title)}));
  const loose = tree.agents.filter(agent => !tree.phases.some(phase => phase.title === agent.phase));
  return <section className="agent-workflow" aria-label={t('agentWorkflowTitle', {name: title})}>
    <h5>{title} <span className="agent-status-state" data-state={item.state}>{t(stateText[item.state])}</span>{elapsed && <span className="agent-status-meta"> {elapsed}</span>}</h5>
    {tree.agents.length > 0 && onExplore && <button type="button" className="subtle-button agent-status-open" onClick={() => onExplore(item)}>{t('agentWorkflowExplore')}</button>}
    <p className="agent-workflow-totals">{t('agentWorkflowTotals', {agents: tree.totals.agents, tools: tree.totals.toolCalls, tokens: formatNumber(tree.totals.tokens)})}</p>
    <ol className="agent-workflow-phases">
      {phases.map(phase => <li key={phase.title} data-state={phase.state}>
        <div className="agent-status-head"><span className="agent-status-state" data-state={phase.state}>{t(stateText[phase.state])}</span><strong>{phase.title}</strong></div>
        {phase.agents.length > 0 && <ul>{phase.agents.map(agent => <AgentRow key={agent.agentId} agent={agent} onOpen={onOpen} title={title} />)}</ul>}
      </li>)}
    </ol>
    {loose.length > 0 && <ul>{loose.map(agent => <AgentRow key={agent.agentId} agent={agent} onOpen={onOpen} title={title} />)}</ul>}
  </section>;
}
