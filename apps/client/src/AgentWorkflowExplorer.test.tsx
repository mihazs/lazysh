// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import AgentWorkflowExplorer from './AgentWorkflowExplorer';
import {parseWork, type WorkItem, type WorkflowAgent} from './agentWork';
import recorded from '../../agent/tests/fixtures/claude-stopped-projection.json';
import recordedLarge from '../../agent/tests/fixtures/claude-killed-159-agents-projection.json';
import {failedRun, largeRun} from './test/workflowRuns';
import {formatDate} from './i18n/core';

afterEach(() => {cleanup(); vi.useRealTimers();});
const agent = (index: number, phase: string, state: WorkflowAgent['state'], extra: Partial<WorkflowAgent> = {}): WorkflowAgent => ({agentId: `a${phase}${index}`, label: `${phase}:#${index}`, phase, state, ...extra});
const work = (agents: WorkflowAgent[], phases: NonNullable<WorkItem['workflow']>['phases'] = [{title: 'Review', state: 'running'}, {title: 'Fix', state: 'pending'}], state: WorkItem['state'] = 'running') =>
  parseWork([{id: 'w', kind: 'workflow', title: 'x', state, events: [], startedAt: new Date(Date.now() - 90_000).toISOString(),
    workflow: {name: 'review-fix', phases, agents, totals: {agents: agents.length, tokens: 1500, toolCalls: 8}}}])!;
const show = (items: WorkItem[], onOpen = vi.fn(), onBack = vi.fn()) => render(<AgentWorkflowExplorer work={items} id="w" onBack={onBack} onOpen={onOpen} />);

it('folds every phase but the running one and filters the agents', () => {
  show(work([agent(1, 'Review', 'running', {last: 'cargo test'}), agent(2, 'Review', 'failed'), agent(3, 'Fix', 'done')]));
  expect(screen.getByRole('button', {name: /^Review/}).getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', {name: /^Fix/}).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Fix:#3')).toBeNull();
  expect(screen.getByText('cargo test')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Failed'}));
  expect(screen.getByText('Review:#2')).toBeTruthy();
  expect(screen.queryByText('Review:#1')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'All'}));
  fireEvent.click(screen.getByRole('button', {name: /^Fix/}));
  expect(screen.getByText('Fix:#3')).toBeTruthy();
});

it('lists 20 agents of a long phase and keeps failed ones in view', () => {
  const agents = Array.from({length: 30}, (_, index) => agent(index, 'Review', index === 27 ? 'failed' : 'running'));
  show(work(agents));
  expect(screen.getAllByText(/^Review:#/)).toHaveLength(21);
  expect(screen.getByText('Review:#27')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Show 9 more agents'}));
  expect(screen.getAllByText(/^Review:#/)).toHaveLength(30);
});

it('opens an agent by its conversation file and goes back', () => {
  const onOpen = vi.fn(), onBack = vi.fn();
  show(work([agent(1, 'Review', 'done', {childPath: '/s/a1.jsonl'})]), onOpen, onBack);
  fireEvent.click(screen.getByRole('button', {name: 'Open conversation'}));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({childPath: '/s/a1.jsonl', label: 'review-fix · Review:#1'}));
  fireEvent.click(screen.getByRole('button', {name: 'Back to the conversation'}));
  expect(onBack).toHaveBeenCalled();
});

it('updates in place while the run goes and stops counting when it ends', () => {
  vi.useFakeTimers({now: Date.UTC(2026, 10, 11, 12, 0, 0)});
  const first = work([agent(1, 'Review', 'running')]);
  const {rerender} = show(first);
  expect(screen.getByText(/Running · 1:30/)).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
  const next = work([agent(1, 'Review', 'done')], [{title: 'Review', state: 'done'}], 'done');
  rerender(<AgentWorkflowExplorer work={next} id="w" onBack={vi.fn()} />);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
  expect(screen.getByText(/Done · /).textContent).toContain('1:30');
});

it('explores the recorded stopped run with its failed agents', () => {
  show(parseWork([{id: 'w', kind: 'workflow', title: 'x', state: 'stopped', events: [], workflow: recorded}])!);
  fireEvent.click(screen.getByRole('button', {name: 'Failed'}));
  const failed = recorded.agents.filter(item => item.state === 'failed' || item.state === 'stopped').length;
  expect(within(screen.getByRole('group', {name: 'Show agents'}).parentElement!).getAllByText('Failed').length).toBeGreaterThanOrEqual(failed);
});

it('shows each agent\'s prompt, result, error, attempt and model with bounded text behind Show more', () => {
  const long = `${'q'.repeat(200)}END`;
  show(work([
    agent(1, 'Review', 'done', {prompt: 'Review !360', result: 'No findings', model: 'claude-sonnet-5-5'}),
    agent(2, 'Review', 'failed', {error: 'ENOTFOUND', attempt: 2, prompt: long}),
  ]));
  expect(screen.getByText('Review !360')).toBeTruthy();
  expect(screen.getByText('No findings')).toBeTruthy();
  expect(screen.getByText('claude-sonnet-5-5')).toBeTruthy();
  expect(screen.getByText('ENOTFOUND')).toBeTruthy();
  expect(screen.getByText('Attempt 2')).toBeTruthy();
  expect(screen.queryByText(/END$/)).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Show more: Prompt'}));
  expect(screen.getByText(long)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Show fewer: Prompt'}));
  expect(screen.queryByText(long)).toBeNull();
});

it('shows the run\'s script, arguments, return value and error', () => {
  const [item] = work([agent(1, 'Review', 'failed')], undefined, 'failed');
  item.workflow = {...item.workflow!, args: '{"mr":"!360"}', result: '{"merged":false}', error: 'API Error', scriptPath: '/h/s/workflows/scripts/review-fix-wf_1.js'};
  show([item]);
  expect(screen.getByText('review-fix-wf_1.js')).toBeTruthy();
  expect(screen.getByText('{"mr":"!360"}')).toBeTruthy();
  expect(screen.getByText('{"merged":false}')).toBeTruthy();
  expect(screen.getByText('API Error')).toBeTruthy();
});

it('keeps a run of 150 agents lazy and its failed agents with their errors in view', () => {
  const agents = Array.from({length: 150}, (_, index) => agent(index, 'Review', index === 140 ? 'failed' : 'done', index === 140 ? {error: 'boom'} : {}));
  show(work(agents));
  expect(screen.getAllByText(/^Review:#/)).toHaveLength(21);
  expect(screen.getByText('boom')).toBeTruthy();
});

it('refuses detail text the companion would never send', () => {
  const bad = (extra: object) => () => work([agent(1, 'Review', 'done', extra as Partial<WorkflowAgent>)]);
  expect(bad({prompt: 'x'.repeat(5000)})).toThrow();
  expect(bad({attempt: 'two'})).toThrow();
  expect(bad({attempt: 2, prompt: 'ok'})).not.toThrow();
});

const open = (tree: WorkItem['workflow'], state: WorkItem['state']) => show(parseWork([{id: 'w', kind: 'workflow', title: 'x', state, events: [], workflow: tree}])!);

it('renders a recorded failed run with every field the TUI shows, the failed agent marked', () => {
  open(failedRun, 'failed');
  expect(screen.getByText(/Failed · .*2 agents · 6 tool calls · 2,400 tokens/)).toBeTruthy();
  expect(screen.getByText('review-fix-wf_1.js')).toBeTruthy();
  expect(screen.getByText('{"mr":"!360"}')).toBeTruthy();
  expect(screen.getByText('Agent fix:#2 failed after 2 attempts')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: /^Review/}));
  expect(screen.getByText('Review merge request !360')).toBeTruthy();
  expect(screen.getByText('No findings')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: /^Fix/}));
  expect(screen.getByText('ENOTFOUND api.example.com')).toBeTruthy();
  expect(screen.getByText('Attempt 2')).toBeTruthy();
  expect(screen.getByText('Retrying the request')).toBeTruthy();
});

it('renders the recorded stopped run with its phases, totals and stopped agents', () => {
  open(recorded as WorkItem['workflow'], 'stopped');
  expect(screen.getByText(/^Stopped · /)).toBeTruthy();
  expect(screen.getAllByRole('button', {name: /^phase0\d/})).toHaveLength(recorded.phases.length);
  expect(screen.getByText(new RegExp(`${recorded.totals.agents} agents`))).toBeTruthy();
});

it('renders the recorded stopped run of 159 agents, its failed agents in view with their errors', () => {
  open(recordedLarge as WorkItem['workflow'], 'stopped');
  expect(screen.getByText(/159 agents · 20 tool calls · 196,772 tokens/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Failed'}));
  // Failed agents are never folded behind Show more.
  expect(screen.getAllByText('redacted agent error')).toHaveLength(156);
});

it('renders a run of 120 agents lazily and keeps its failed agent and totals in view', () => {
  open(largeRun(), 'done');
  expect(screen.getByText(/120 agents · 360 tool calls · 144,000 tokens/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: /^Scan/}));
  expect(screen.getAllByText(/^scan:#/)).toHaveLength(20);
  expect(screen.getByRole('button', {name: 'Show 20 more agents'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button', {name: 'Failed'}));
  expect(screen.getByText('report:#77')).toBeTruthy();
  expect(screen.getByText('timeout')).toBeTruthy();
});

it('shows the run id, the start time of day and the run a resumed workflow continues', () => {
  const startedAt = new Date(2026, 10, 11, 14, 3).toISOString();
  show(parseWork([{id: 'w', kind: 'workflow', title: 'x', state: 'done', events: [], startedAt, runId: 'wf_new-1', resumedFromRunId: 'wf_old-1',
    workflow: {name: 'review-fix', phases: [], agents: [], totals: {agents: 0, tokens: 0, toolCalls: 0}}}])!);
  expect(screen.getByText(`Run wf_new-1 · Started ${formatDate(new Date(startedAt), {hour: 'numeric', minute: '2-digit'})}`)).toBeTruthy();
  expect(screen.getByText('Resumed from wf_old-1')).toBeTruthy();
});

it('shows neither a run row nor a resume row for a launch that has no run id yet', () => {
  open(failedRun, 'failed');
  expect(screen.queryByText(/^Run /)).toBeNull();
  expect(screen.queryByText(/^Resumed from/)).toBeNull();
});
