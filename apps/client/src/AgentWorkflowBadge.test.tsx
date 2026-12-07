// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import AgentStatusPanel from './AgentStatusPanel';
import {fromWork} from './agentBackgroundWork';
import {parseWork, type WorkItem} from './agentWork';
import {workflowProgress} from './agentWorkflowProgress';
import recorded from '../../agent/tests/fixtures/claude-stopped-projection.json';

afterEach(() => {cleanup(); vi.useRealTimers();});
const start = Date.UTC(2026, 10, 11, 12, 0, 0);
const run = (id: string, title: string, workflow?: WorkItem['workflow'], state: WorkItem['state'] = 'running', ago = 65): WorkItem =>
  ({id, kind: 'workflow', title, state, events: [], startedAt: new Date(start - ago * 1000).toISOString(), workflow});
const tree = (review: ('done' | 'running' | 'failed')[], fix: ('running' | 'done')[] = []): NonNullable<WorkItem['workflow']> => ({name: 'review-fix',
  phases: [{title: 'Review', state: review.includes('running') ? 'running' : 'done'}, {title: 'Fix', state: fix.length ? 'running' : 'pending'}],
  agents: [...review.map((state, index) => ({agentId: `r${index}`, label: `review:#${index}`, phase: 'Review', state})), ...fix.map((state, index) => ({agentId: `f${index}`, label: `fix:#${index}`, phase: 'Fix', state}))],
  totals: {agents: review.length + fix.length, tokens: 0, toolCalls: 0}});
const panel = (work: WorkItem[], onExplore = vi.fn()) => {
  vi.useFakeTimers({now: start});
  render(<AgentStatusPanel messages={[]} work={parseWork(work)} onExplore={onExplore} />);
  return onExplore;
};

it('shows a progress bar for the running phase without opening the list, and opens the explorer on a tap', () => {
  const explore = panel([run('w', 'x', tree(['done', 'done', 'running', 'running'], ['running']))]);
  const bar = screen.getByRole('progressbar', {name: 'Workflow review-fix progress'});
  expect(bar.getAttribute('aria-valuenow')).toBe('2');
  expect(bar.getAttribute('aria-valuemax')).toBe('5');
  expect(bar.getAttribute('aria-valuetext')).toBe('2 of 5 agents finished');
  const strip = screen.getByRole('button', {name: /review-fix/});
  expect(strip.textContent).toBe('review-fix' + 'Review 1 of 2' + '2/5 agents' + '1:05');
  fireEvent.click(strip);
  expect(explore).toHaveBeenCalledWith(expect.objectContaining({id: 'w'}));
});

it('fills each phase by the share of its agents that finished', () => {
  expect(workflowProgress(tree(['done', 'running'], ['running'])).fills).toEqual([0.5, 0]);
  expect(workflowProgress(tree(['done', 'failed'], ['done'])).fills).toEqual([1, 1]);
  expect(workflowProgress(tree(['done', 'failed'], ['running'])).phase).toBe(1);
});

it('counts the recorded run from its own agents', () => {
  const progress = workflowProgress(parseWork([{...run('r', 'r'), workflow: recorded as never}])![0].workflow!);
  expect([progress.finished, progress.known]).toEqual([26, 27]);
});

it('shows a launch with no details as an indeterminate bar that cannot be explored', () => {
  panel([run('w', 'ship')]);
  const bar = screen.getByRole('progressbar');
  expect(bar.hasAttribute('aria-valuenow')).toBe(false);
  expect(screen.queryByRole('button', {name: /ship/})).toBeNull();
  expect(screen.getByText('ship')).toBeTruthy();
});

it('shows the latest of several workflows with a count of the others, and nothing once a run has ended', () => {
  panel([run('a', 'older', {...tree(['running']), name: 'older'}, 'running', 600), run('b', 'newer', {...tree(['running']), name: 'newer'}, 'running', 5), run('c', 'ended', tree(['done']), 'done')]);
  const strip = screen.getByRole('button', {name: /newer/});
  expect(strip.textContent).toContain('+1 more');
  cleanup();
  for (const state of ['done', 'failed', 'stopped'] as const) {
    render(<AgentStatusPanel messages={[]} work={parseWork([run('x', 'x', tree(['done']), state), {id: 's', kind: 'shell', title: 'sh', state: 'running', events: []}])} onExplore={vi.fn()} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
    cleanup();
  }
  expect(fromWork([run('x', 'x')])[0].state).toBe('running');
});

it('keeps counting the elapsed time while it runs', () => {
  panel([run('w', 'x', tree(['running']))]);
  expect(screen.getByRole('button', {name: /review-fix/}).textContent).toContain('1:05');
  act(() => {vi.advanceTimersByTime(5000);});
  expect(screen.getByRole('button', {name: /review-fix/}).textContent).toContain('1:10');
});
