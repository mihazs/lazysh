// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import AgentStatusPanel from './AgentStatusPanel';
import {fromWork} from './agentBackgroundWork';
import {parseWork, type WorkItem} from './agentWork';
import {workflowProgress} from './agentWorkflowProgress';
import recorded from '../../agent/tests/fixtures/claude-stopped-projection.json';
import concurrent from '../../agent/tests/fixtures/claude-concurrent-projection.json';
import launchForms from '../../agent/tests/fixtures/claude-launch-forms-projection.json';

afterEach(() => {cleanup(); vi.useRealTimers();});
const start = Date.UTC(2026, 10, 11, 12, 0, 0);
const run = (id: string, title: string, workflow?: WorkItem['workflow'], state: WorkItem['state'] = 'running', ago = 65, endedAgo?: number): WorkItem =>
  ({id, kind: 'workflow', title, state, events: [], startedAt: new Date(start - ago * 1000).toISOString(), ...(endedAgo === undefined ? {} : {endedAt: new Date(start - endedAgo * 1000).toISOString()}), workflow});
const tree = (review: ('done' | 'running' | 'failed')[], fix: ('running' | 'done')[] = []): NonNullable<WorkItem['workflow']> => ({name: 'review-fix',
  phases: [{title: 'Review', state: review.includes('running') ? 'running' : 'done'}, {title: 'Fix', state: fix.length ? 'running' : 'pending'}],
  agents: [...review.map((state, index) => ({agentId: `r${index}`, label: `review:#${index}`, phase: 'Review', state})), ...fix.map((state, index) => ({agentId: `f${index}`, label: `fix:#${index}`, phase: 'Fix', state}))],
  totals: {agents: review.length + fix.length, tokens: 0, toolCalls: 0}});
const panel = (work: WorkItem[], onExplore = vi.fn()) => {
  vi.useFakeTimers({now: start});
  render(<AgentStatusPanel messages={[]} work={parseWork(work)} onExplore={onExplore} />);
  return onExplore;
};
const badge = (name: string | RegExp) => screen.getByRole('button', {name});

it('collapses every workflow into one badge with a running indicator and the elapsed time of the longest run, and opens nothing until tapped', () => {
  panel([run('a', 'older', {...tree(['running']), name: 'older'}, 'running', 600), run('b', 'newer', {...tree(['running']), name: 'newer'}, 'running', 5), run('c', 'ended', tree(['done']), 'done', 900, 800)]);
  const chip = badge(/workflows/);
  expect(chip.textContent).toBe('2 workflows' + '10:00');
  expect(chip.getAttribute('aria-expanded')).toBe('false');
  expect(chip.querySelector('.agent-workflow-pulse')).not.toBeNull();
  expect(screen.queryByRole('list', {name: '2 workflows'})).toBeNull();
  // Nothing else is running, so there is no sub-agent toggle beside it.
  expect(screen.queryByRole('button', {name: /running/})).toBeNull();
});

it('expands under the chip row with each workflow\'s state, phase, agents and elapsed time, running first, and keeps the ended one', () => {
  panel([run('w', 'x', tree(['done', 'done', 'running', 'running'], ['running'])), run('e', 'done-run', {...tree(['done']), name: 'done-run'}, 'done', 900, 800)]);
  fireEvent.click(badge(/workflows|workflow/));
  const list = screen.getByRole('list', {name: '1 workflow'});
  const rows = within(list).getAllByRole('listitem');
  expect(rows.map(row => row.textContent)).toEqual(['review-fixRunning · Review 1 of 2 · 2/5 agents · 1:05', 'done-runDone · Fix 2 of 2 · 1/1 agents · 1:40']);
  const bar = within(rows[0]).getByRole('progressbar', {name: 'Workflow review-fix progress'});
  expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax'), bar.getAttribute('aria-valuetext')]).toEqual(['2', '5', '2 of 5 agents finished']);
  expect(badge(/workflow/).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(badge(/workflow/));
  expect(screen.queryByRole('list')).toBeNull();
});

it('opens the explorer of the tapped workflow and keeps the keyboard on a button', () => {
  const explore = panel([run('w', 'x', tree(['done', 'running']))]);
  fireEvent.click(badge(/workflow/));
  const row = screen.getByRole('button', {name: /review-fix/});
  expect(row.tagName).toBe('BUTTON');
  fireEvent.click(row);
  expect(explore).toHaveBeenCalledWith(expect.objectContaining({id: 'w'}));
});

it('lists a launch with no details as a moving bar that cannot be explored', () => {
  const explore = panel([run('w', 'ship')]);
  fireEvent.click(badge(/workflow/));
  const row = screen.getByText('ship').closest('li')!;
  expect(row.textContent).toContain('Started; details are not available yet');
  expect(within(row).getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
  expect(within(row).queryByRole('button')).toBeNull();
  expect(explore).not.toHaveBeenCalled();
});

it('shows a workflow reported from a bound sub-agent in the same badge', () => {
  panel([{id: 'subagent:child1:child-workflow', kind: 'workflow', title: 'child review', state: 'running', events: [], startedAt: new Date(start - 5000).toISOString(),
    workflow: {phases: [], agents: [{agentId: 'worker1', label: 'reviewer', state: 'running'}], totals: {agents: 1, tokens: 0, toolCalls: 0}}}]);
  fireEvent.click(badge(/workflow/));
  expect(screen.getByRole('button', {name: /child review/}).textContent).toContain('0/1 agents');
});

it('lists the recorded stopped run with its outcome while another workflow runs', () => {
  panel([run('r', 'redacted', recorded as never, 'stopped', 300, 120), run('live', 'live', tree(['running']))]);
  fireEvent.click(badge(/workflow/));
  const rows = screen.getAllByRole('listitem').map(row => row.textContent);
  expect(rows[1]).toContain('Stopped');
  expect(rows[1]).toContain('26/27 agents');
  expect(rows[1]).toContain('3:00');
});

it('counts each workflow from its own start, live while it runs and frozen at its end', () => {
  panel([run('live-run', 'x', {...tree(['running']), name: 'live-run'}, 'running', 90), run('broke', 'x', {...tree(['done']), name: 'broke'}, 'failed', 600, 540), run('halted', 'x', {...tree(['done']), name: 'halted'}, 'stopped', 300, 120)]);
  fireEvent.click(badge(/workflow/));
  const facts = (name: string) => screen.getByText(name).closest('li')!.textContent;
  expect(facts('live-run')).toContain('Running · Review 1 of 2 · 0/1 agents · 1:30');
  expect(facts('broke')).toContain('Failed · Fix 2 of 2 · 1/1 agents · 1:00');
  expect(facts('halted')).toContain('Stopped · Fix 2 of 2 · 1/1 agents · 3:00');
  act(() => {vi.advanceTimersByTime(5000);});
  expect(facts('live-run')).toContain('1:35');
  expect(facts('broke')).toContain('1:00');
});

it('folds the ended workflows beyond three behind a button and closes with the last active one', () => {
  const ended = (n: number) => run(`e${n}`, `ended-${n}`, {...tree(['done']), name: `ended-${n}`}, 'done', 900 - n, 800 - n);
  const view = render(<AgentStatusPanel messages={[]} work={parseWork([run('w', 'x', tree(['running'])), ended(1), ended(2), ended(3), ended(4)])} />);
  fireEvent.click(badge(/workflow/));
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', {name: '1 more'}));
  expect(screen.getAllByRole('listitem')).toHaveLength(5);
  view.rerender(<AgentStatusPanel messages={[]} work={parseWork([run('w', 'x', tree(['done']), 'done', 65, 5), ended(1)])} />);
  expect(screen.queryByRole('list')).toBeNull();
});

it('fills each phase by the share of its agents that finished', () => {
  expect(workflowProgress(tree(['done', 'running'], ['running'])).fills).toEqual([0.5, 0]);
  expect(workflowProgress(tree(['done', 'failed'], ['done'])).fills).toEqual([1, 1]);
  expect(workflowProgress(tree(['done', 'failed'], ['running'])).phase).toBe(1);
});

it('counts the recorded run from its own agents', () => {
  const progress = workflowProgress(parseWork([{...run('r', 'r'), workflow: recorded as never}])![0].workflow!);
  expect([progress.finished, progress.known]).toEqual([26, 27]);
  expect(fromWork([run('x', 'x')], start)[0].state).toBe('running');
});

it('lists two recorded concurrent runs in launch order, the running one with its live figures and the thrown one as failed', () => {
  vi.useFakeTimers({now: Date.parse('2026-12-24T01:49:40.000Z')});
  render(<AgentStatusPanel messages={[]} work={parseWork(concurrent)} onExplore={vi.fn()} />);
  fireEvent.click(badge(/workflow/));
  const rows = screen.getAllByRole('listitem').map(row => row.textContent);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toBe('lazysh-live-checkRunning · Wait 1 of 1 · 0/2 agents · 0:14');
  expect(rows[1]).toMatch(/^lazysh-fail-checkFailed · Wait.* · 1\/1 agents/);
  expect(parseWork(concurrent)!.map(item => item.workflow?.totals.tokens)).toEqual([26620, 13216]);
});

it('lists the recorded inline, scriptPath, resumed and named launches as one row each, newest first', () => {
  vi.useFakeTimers({now: Date.parse('2026-11-11T10:05:00Z')});
  render(<AgentStatusPanel messages={[]} work={parseWork(launchForms)} onExplore={vi.fn()} />);
  fireEvent.click(badge(/workflows/));
  expect(badge(/workflows/).textContent).toMatch(/^4 workflows/);
  expect(screen.getAllByRole('listitem').map(row => row.textContent!.split('Running')[0])).toEqual(['named-review', 'resume-review', 'path-review', 'inline-review']);
});
