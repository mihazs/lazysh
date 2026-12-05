// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import AgentWorkflowExplorer from './AgentWorkflowExplorer';
import {parseWork, type WorkItem, type WorkflowAgent} from './agentWork';
import recorded from '../../agent/tests/fixtures/claude-stopped-projection.json';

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
