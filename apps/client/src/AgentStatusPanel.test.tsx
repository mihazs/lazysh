// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import AgentStatusPanel from './AgentStatusPanel';
import {deriveStatus} from './agentBackgroundWork';
import {parseWork, type WorkItem} from './agentWork';
import {parseTranscript} from './ChatPanel';
import recordedWorkflow from '../../agent/tests/fixtures/claude-stopped-projection.json';

const at = (seconds: number) => new Date(Date.UTC(2026, 10, 11, 12, 0, seconds)).toISOString();
const use = (id: string, name: string, input: object, seconds: number) => ({role: 'assistant', timestamp: at(seconds), blocks: [{type: 'tool_use', id, name, text: JSON.stringify(input)}]});
const result = (id: string, text: string, seconds: number) => ({role: 'tool', timestamp: at(seconds), blocks: [{type: 'tool_result', id, text}]});
const note = (toolUse: string, task: string, status: string, seconds: number, extra = '') => ({role: 'user', timestamp: at(seconds), blocks: [{type: 'text',
  text: `<system-reminder><task-notification><task-id>${task}</task-id><tool-use-id>${toolUse}</tool-use-id><status>${status}</status><summary>Background command "${task}" ${status}</summary>${extra}</task-notification></system-reminder>`}]});
const usage = '<usage><subagent_tokens>131015</subagent_tokens><tool_uses>23</tool_uses><duration_ms>182903</duration_ms></usage>';

const session = [
  use('sh1', 'Bash', {command: 'gh run watch 1', description: 'Watch CI', run_in_background: true}, 0), result('sh1', 'Command running in background with ID: bsh1. Output is being written to: /tmp/x', 1),
  use('sh2', 'Bash', {command: 'sleep 9', run_in_background: true}, 2), result('sh2', 'Command running in background with ID: bsh2.', 3),
  use('fg', 'Bash', {command: 'ls'}, 4), result('fg', 'a b', 5),
  use('mon', 'Monitor', {description: 'Wait for tests', command: 'tail -f log'}, 6), result('mon', 'Monitor started (task bmon, expires in 30m)', 7),
  use('ag1', 'Agent', {description: 'Review the diff', subagent_type: 'general-purpose', run_in_background: true}, 8), result('ag1', 'Async agent launched', 9),
  use('ag2', 'Agent', {description: 'Foreground audit', subagent_type: 'Explore'}, 10),
  use('wf', 'Workflow', {script: "export const meta = {\n  name: 'ship-release',\n};"}, 11), result('wf', 'Workflow started', 12),
  note('sh1', 'bsh1', 'completed', 60),
  note('ag1', 'bag1', 'completed', 100, usage),
];

describe('deriveStatus', () => {
  it('tracks only background work, resolving each from its notification, result or TaskStop', () => {
    const items = deriveStatus([...session, use('stop', 'TaskStop', {task_id: 'bsh2'}, 70)]);
    expect(items.map(({id, kind, state}) => [id, kind, state])).toEqual([
      ['sh1', 'shell', 'done'], ['sh2', 'shell', 'stopped'], ['mon', 'monitor', 'running'], ['ag1', 'agent', 'done'], ['ag2', 'agent', 'running'], ['wf', 'workflow', 'running']]);
    const done = items.find(item => item.id === 'ag1')!;
    // The notification's duration and token count win over the notification's own timestamp.
    expect([done.tokens, done.endedAt! - done.startedAt!, done.type]).toEqual([131015, 182903, 'general-purpose']);
    expect(items.find(item => item.id === 'wf')!.label).toBe('ship-release');
  });
  it('ends a foreground agent with its result and marks a failed one', () => {
    const items = deriveStatus([use('a', 'Task', {description: 'x'}, 0), {role: 'tool', blocks: [{type: 'tool_result', id: 'a', isError: true, text: 'boom'}]}]);
    expect(items[0].state).toBe('failed');
  });
});

describe('shells Claude Code moves to the background', () => {
  afterEach(cleanup);
  const moved = [
    use('sh', 'Bash', {command: 'gh run watch 1', run_in_background: true}, 0), result('sh', 'Command running in background with ID: bsh.', 1),
    use('long', 'Bash', {command: 'cargo test', timeout: 600000}, 2),
    result('long', 'running 3 tests\nCommand did not complete within its 600s timeout and was moved to the background (ID: blong). Output is being written to: /tmp/blong.output', 3),
    use('mon', 'Monitor', {description: 'Wait for tests', command: 'tail -f log'}, 4), result('mon', 'Monitor started (task bmon, expires in 30m)', 5),
    use('ls', 'Bash', {command: 'ls'}, 6), result('ls', 'a b', 7),
    use('grep', 'Bash', {command: 'grep -r moved .'}, 8), result('grep', 'notes.md:3: Command was moved to the background (ID: bx)', 9),
  ];
  it('counts a foreground command the harness moved to the background, and ends it at its notice', () => {
    vi.useFakeTimers({now: Date.parse(at(30))});
    const {rerender} = render(<AgentStatusPanel messages={moved} />);
    const panel = screen.getByRole('region', {name: 'Background work'});
    expect(within(panel).getByRole('button', {name: '2 shells'})).toBeTruthy();
    expect(within(panel).getByRole('button', {name: '1 monitor'})).toBeTruthy();
    expect(deriveStatus(moved).find(item => item.id === 'long')).toMatchObject({kind: 'shell', taskId: 'blong', startedAt: Date.parse(at(2))});
    rerender(<AgentStatusPanel messages={[...moved, note('long', 'blong', 'completed', 20)]} />);
    expect(within(panel).getByRole('button', {name: '1 shell'})).toBeTruthy();
    vi.useRealTimers();
  });
});

describe('AgentStatusPanel', () => {
  afterEach(() => {cleanup(); vi.useRealTimers();});
  it('shows counters, opens the output list and expands the tree with live elapsed time', () => {
    vi.useFakeTimers({now: Date.parse(at(130))});
    render(<AgentStatusPanel messages={session} />);
    const panel = screen.getByRole('region', {name: 'Background work'});
    expect(within(panel).getByText('4 running')).toBeTruthy();
    // sh1 finished; sh2 and the monitor still run.
    fireEvent.click(within(panel).getByRole('button', {name: '1 shell'}));
    const list = within(panel).getByRole('list', {name: '1 shell'});
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Watch CI'), expect.stringContaining('Done')]));
    fireEvent.click(within(panel).getByRole('button', {name: '1 monitor'}));
    expect(within(panel).getByText('Wait for tests')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', {name: '4 running'}));
    // Running agents first, then the finished one with its recorded duration and tokens.
    expect(within(panel).getByText('Foreground audit').closest('li')!.textContent).toContain('Running · 2:00');
    expect(within(panel).getByText('Review the diff').closest('li')!.textContent).toContain('Done · 3:03 · 131K tokens');
  });
  it('collapses extra rows behind "N more" and renders nothing when no work runs', () => {
    const many = Array.from({length: 5}, (_, index) => use(`a${index}`, 'Agent', {description: `Agent ${index}`, run_in_background: true}, index));
    render(<AgentStatusPanel messages={many} />);
    fireEvent.click(screen.getByRole('button', {name: '5 running'}));
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', {name: '2 more'}));
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    cleanup();
    const {container} = render(<AgentStatusPanel messages={[use('x', 'Bash', {command: 'ls'}, 0)]} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('active monitors', () => {
  afterEach(() => {cleanup(); vi.useRealTimers();});
  const clock = Date.parse(at(7200));
  const agoIso = (ms: number) => new Date(clock - ms).toISOString();
  const monitor = (id: string, title: string, extra: Partial<WorkItem> = {}): WorkItem => ({id, kind: 'monitor', title, state: 'running', startedAt: agoIso(600_000), events: [], ...extra});
  const expiry = '[Monitor expired after 30m with no events delivered]';
  it('counts and lists the running monitors first and folds the history behind "N more"', () => {
    vi.useFakeTimers({now: clock});
    render(<AgentStatusPanel messages={[]} work={[
      monitor('gone-1', 'Gone 1', {state: 'stopped', endedAt: agoIso(500_000)}), monitor('gone-2', 'Gone 2', {state: 'done', endedAt: agoIso(400_000)}),
      monitor('gone-3', 'Gone 3', {state: 'failed', endedAt: agoIso(300_000)}), monitor('gone-4', 'Gone 4', {state: 'done', endedAt: agoIso(200_000)}),
      monitor('timed-out', 'Timed out', {events: ['lint: pass', expiry]}), monitor('lost', 'Lost', {startedAt: agoIso(13 * 3600_000)}),
      monitor('live', 'Live', {startedAt: agoIso(60_000), timeoutMs: 1_800_000, events: ['lint: pass']})]} />);
    fireEvent.click(screen.getByRole('button', {name: '1 monitor'}));
    const list = screen.getByRole('list', {name: '1 monitor'});
    const titles = () => within(list).getAllByRole('listitem').map(row => row.querySelector('.agent-status-label')!.textContent);
    // Running, then not confirmed, then the history newest end first; the oldest are folded, and a monitor past its deadline is history.
    expect(titles()).toEqual(['Live', 'Lost', 'Gone 4', 'Gone 3', 'Gone 2']);
    fireEvent.click(screen.getByRole('button', {name: '2 more'}));
    expect(titles().slice(-2)).toEqual(['Gone 1', 'Timed out']);
    expect(screen.getByRole('button', {name: 'Show fewer'})).toBeTruthy();
  });
  it('has no monitor counter when none runs, and does not count a launch that is not confirmed', () => {
    vi.useFakeTimers({now: clock});
    render(<AgentStatusPanel messages={[]} work={[monitor('lost', 'Lost', {startedAt: agoIso(13 * 3600_000)}), monitor('shell', 'Server', {kind: 'shell', state: 'unknown'}),
      monitor('a', 'Agent', {kind: 'agent'})]} />);
    expect(screen.queryByRole('button', {name: /monitor/})).toBeNull();
    expect(screen.queryByRole('button', {name: /shell/})).toBeNull();
    expect(screen.getByRole('button', {name: '1 running'})).toBeTruthy();
  });
  it('ends a monitor read from the loaded messages only at its expiry notice, not at an event', () => {
    vi.useFakeTimers({now: Date.parse(at(100))});
    const launch = [use('m', 'Monitor', {description: 'Wait for tests', command: 'tail -f log'}, 0), result('m', 'Monitor started (task bmon, expires in 30m)', 1)];
    const notice = (event: string, seconds: number) => ({role: 'user', timestamp: at(seconds), blocks: [{type: 'text',
      text: `<task-notification><task-id>bmon</task-id><summary>Monitor event: "Wait for tests"</summary><event>${event}</event></task-notification>`}]});
    expect(deriveStatus([...launch, notice('lint: pass', 20)]).map(({state, last}) => [state, last])).toEqual([['running', 'lint: pass']]);
    const ended = deriveStatus([...launch, notice('lint: pass', 20), notice('[Monitor expired after 30m with no events delivered]', 50)]);
    expect(ended.map(({state, events}) => [state, events?.length])).toEqual([['done', 2]]);
    render(<AgentStatusPanel messages={[...launch, notice('lint: pass', 20)]} />);
    expect(screen.getByRole('button', {name: '1 monitor'})).toBeTruthy();
    cleanup();
    expect(render(<AgentStatusPanel messages={[...launch, notice(expiry, 50)]} />).container.firstChild).toBeNull();
  });
  it('reads a monitor that ended at its deadline as done even when the companion still reports it running', () => {
    vi.useFakeTimers({now: clock});
    const {container} = render(<AgentStatusPanel messages={[]} work={[monitor('old', 'Old companion', {timeoutMs: 1_800_000, events: [expiry]})]} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('AgentStatusPanel from the companion work list', () => {
  afterEach(() => {cleanup(); vi.useRealTimers();});
  const clock = Date.parse(at(600));
  const agoIso = (ms: number) => new Date(clock - ms).toISOString();
  const work: WorkItem[] = [
    {id: 'sh', kind: 'shell', title: 'Wait for CI', command: 'gh run watch 1', state: 'running', startedAt: agoIso(300_000), events: [], last: 'checks pending'},
    {id: 'mo', kind: 'monitor', title: 'PR checks', command: 'gh pr checks 1', state: 'running', startedAt: agoIso(240_000), timeoutMs: 1_800_000, events: ['lint: pass', 'tests: pass'], last: 'tests: pass'},
    {id: 'ag', kind: 'agent', title: 'Review the diff', subtitle: 'general-purpose', state: 'done', startedAt: agoIso(500_000), endedAt: agoIso(400_000), events: [], tokens: 131015, durationMs: 182_903},
    {id: 'old', kind: 'shell', title: 'Forgotten server', state: 'running', startedAt: agoIso(13 * 3600_000), events: []},
  ];
  it('shows the command and recorded output of a shell or monitor, and an old launch as not confirmed instead of running', () => {
    vi.useFakeTimers({now: clock});
    render(<AgentStatusPanel messages={[]} work={work} />);
    const panel = screen.getByRole('region', {name: 'Background work'});
    expect(within(panel).getByRole('button', {name: '2 running'})).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', {name: '1 shell'}));
    const shells = within(panel).getByRole('list', {name: '1 shell'});
    const old = within(shells).getByText('Forgotten server').closest('li')!;
    expect(old.textContent).toContain('Not confirmed');
    fireEvent.click(within(shells).getByText('Wait for CI'));
    expect(within(shells).getByText('gh run watch 1')).toBeTruthy();
    expect(within(shells).getByLabelText('Recorded output').textContent).toBe('checks pending');
    fireEvent.click(within(panel).getByRole('button', {name: '1 monitor'}));
    fireEvent.click(within(panel).getByText('PR checks'));
    expect(within(panel).getByLabelText('Recorded output').textContent).toBe('lint: pass\ntests: pass');
  });
  it('takes a sub-agent run time and tokens from the notice and falls back to the loaded messages without a work list', () => {
    vi.useFakeTimers({now: clock});
    const {rerender} = render(<AgentStatusPanel messages={[]} work={work} />);
    fireEvent.click(screen.getByRole('button', {name: '2 running'}));
    expect(screen.getByText('Review the diff').closest('li')!.textContent).toContain('Done · 3:03 · 131K tokens');
    rerender(<AgentStatusPanel messages={session} />);
    expect(screen.getByRole('button', {name: '4 running'})).toBeTruthy();
  });
  it('offers Open conversation only on a sub-agent whose own conversation the host found', () => {
    vi.useFakeTimers({now: clock});
    const opened: string[] = [];
    render(<AgentStatusPanel messages={[]} onOpen={item => opened.push(item.childPath!)}
      work={[{...work[2], childPath: '/s/subagents/agent-1.jsonl'}, {...work[1], kind: 'agent', id: 'x', title: 'No files yet'}]} />);
    fireEvent.click(screen.getByRole('button', {name: '1 running'}));
    expect(screen.getAllByRole('button', {name: 'Open conversation'})).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', {name: 'Open conversation'}));
    expect(opened).toEqual(['/s/subagents/agent-1.jsonl']);
  });
  it('lists a Codex sub-agent with its nickname and role, and a stopped one as stopped, each beside its title', () => {
    vi.useFakeTimers({now: clock});
    render(<AgentStatusPanel messages={[]} work={[
      {...work[2], kind: 'agent', id: 't1', title: 'auth_review', subtitle: 'Bacon (reviewer)', state: 'running', startedAt: agoIso(5000)},
      {...work[2], kind: 'agent', id: 't2', title: 'closure_review', subtitle: 'Hume', state: 'stopped', startedAt: agoIso(60_000), endedAt: agoIso(1000)}]} />);
    fireEvent.click(screen.getByRole('button', {name: '1 running'}));
    const rows = screen.getAllByRole('listitem');
    expect(rows[0].textContent).toContain('auth_review');
    expect(rows[0].textContent).toContain('Bacon (reviewer)');
    expect(rows[1].textContent).toMatch(/Hume.*Stopped/);
  });
  it('shows no panel while nothing is running or unconfirmed, and says not confirmed when only that is left', () => {
    vi.useFakeTimers({now: clock});
    const {container, rerender} = render(<AgentStatusPanel messages={[]} work={[work[2]]} />);
    expect(container.firstChild).toBeNull();
    rerender(<AgentStatusPanel messages={[]} work={[work[3]]} />);
    expect(screen.getByRole('button', {name: '1 not confirmed'})).toBeTruthy();
  });
  it('lists every concurrent workflow, running ones newest first, and says when a launch has no details yet', () => {
    vi.useFakeTimers({now: clock});
    const run = (id: string, title: string, startedAgo: number, extra: Partial<WorkItem> = {}): WorkItem => ({id, kind: 'workflow', title, state: 'running', startedAt: agoIso(startedAgo), events: [], ...extra});
    const tree = {name: 'review-fix', phases: [{title: 'Review', state: 'running' as const}], agents: [], totals: {agents: 2, tokens: 10, toolCalls: 3}};
    render(<AgentStatusPanel messages={[]} work={[
      run('w1', 'old-run', 300_000, {state: 'done', endedAt: agoIso(200_000)}), run('w2', 'launch-only', 120_000), run('w3', 'review-fix', 60_000, {workflow: tree})]} />);
    fireEvent.click(screen.getByRole('button', {name: '2 running'}));
    const text = screen.getByRole('region', {name: 'Background work'}).textContent ?? '';
    const at = (label: string) => text.indexOf(label);
    expect(at('review-fix')).toBeGreaterThan(-1);
    expect([at('review-fix'), at('launch-only'), at('old-run')]).toEqual([...[at('review-fix'), at('launch-only'), at('old-run')]].sort((x, y) => x - y));
    expect(at('old-run')).toBeGreaterThan(at('launch-only'));
    expect(text.match(/details are not available/g)).toHaveLength(1);
    expect(screen.getByText('launch-only').closest('li')!.textContent).toContain('Started; details are not available yet');
  });
  it('renders a workflow reported from a bound sub-agent', () => {
    const work = parseWork([{id: 'subagent:child1:child-workflow', kind: 'workflow', title: 'child review', state: 'running', events: [],
      workflow: {phases: [], agents: [{agentId: 'worker1', label: 'reviewer', state: 'running'}], totals: {agents: 1, tokens: 0, toolCalls: 0}}}]);
    render(<AgentStatusPanel messages={[]} work={work} />);
    fireEvent.click(screen.getByRole('button', {name: '1 running'}));
    expect(screen.getByRole('region', {name: 'Workflow child review'})).toBeTruthy();
    expect(screen.getByText('reviewer')).toBeTruthy();
  });
  it('renders the recorded stopped workflow with its phases and outcomes', () => {
    const work = parseWork([
      {id: 'active', kind: 'agent', title: 'Active', state: 'running', events: []},
      {id: 'recorded', kind: 'workflow', title: 'redacted', state: 'stopped', events: [], workflow: recordedWorkflow},
    ]);
    render(<AgentStatusPanel messages={[]} work={work} />);
    fireEvent.click(screen.getByRole('button', {name: '1 running'}));
    const workflow = screen.getByRole('region', {name: 'Workflow redacted workflow'});
    expect(within(workflow).getByText(/27 agents/)).toBeTruthy();
    const phases = Array.from(workflow.querySelectorAll('.agent-workflow-phases > li'));
    const labels = phases.map(phase => Array.from(phase.querySelectorAll(':scope > ul > li strong')).map(label => label.textContent));
    expect(labels).toEqual([
      ['agent01', 'agent02', 'agent03', 'agent04', 'agent05', 'agent06', 'agent08', 'agent14', 'agent17', 'agent19', 'agent21', 'agent22', 'agent23', 'agent24', 'agent25'],
      ['agent07', 'agent10', 'agent11', 'agent12', 'agent13', 'agent16', 'agent26', 'agent27'],
      ['agent09', 'agent15', 'agent18', 'agent20'], [],
    ]);
    const states = phases.flatMap(phase => Array.from(phase.querySelectorAll(':scope > ul > li .agent-status-state')).map(state => state.getAttribute('data-state')));
    expect(states.filter(state => state === 'done')).toHaveLength(23);
    expect(states.filter(state => state === 'failed')).toHaveLength(3);
    expect(states.filter(state => state === 'unknown')).toHaveLength(1);
  });
  it('counts a workflow from its own start, live while it runs and frozen at its end once stopped or failed', () => {
    vi.useFakeTimers({now: clock});
    const tree = (name: string, state: 'running' | 'failed' | 'stopped') => ({name, phases: [{title: 'Review', state}], agents: [{agentId: `${name}-1`, label: 'review:#1', phase: 'Review', state}], totals: {agents: 1, tokens: 10, toolCalls: 3}});
    const run = (id: string, state: WorkItem['state'], startedAgo: number, endedAgo?: number): WorkItem => ({id, kind: 'workflow', title: id, state, startedAt: agoIso(startedAgo), ...(endedAgo === undefined ? {} : {endedAt: agoIso(endedAgo)}), events: [], workflow: tree(id, state as 'running' | 'failed' | 'stopped')});
    render(<AgentStatusPanel messages={[]} work={[run('live-run', 'running', 90_000), run('broke', 'failed', 600_000, 540_000), run('halted', 'stopped', 300_000, 120_000)]} />);
    fireEvent.click(screen.getByRole('button', {name: '1 running'}));
    const header = (name: string) => screen.getByRole('region', {name: `Workflow ${name}`}).querySelector('h5')!.textContent;
    expect(header('live-run')).toBe('live-run Running 1:30');
    expect(header('broke')).toBe('broke Failed 1:00');
    expect(header('halted')).toBe('halted Stopped 3:00');
    act(() => {vi.advanceTimersByTime(5000);});
    expect(header('live-run')).toBe('live-run Running 1:35');
    expect(header('broke')).toBe('broke Failed 1:00');
    expect(header('halted')).toBe('halted Stopped 3:00');
  });
  it('titles a workflow launched from a script file by the file name', () => {
    const items = deriveStatus([use('wf', 'Workflow', {scriptPath: '/repo/.claude/workflows/ship-release.js'}, 0)]);
    expect(items.map(item => [item.kind, item.label])).toEqual([['workflow', 'ship-release']]);
  });
  it('refuses a work list that is not what the companion sends', () => {
    expect(parseWork(undefined)).toBeUndefined();
    expect(parseWork(work)).toEqual(work);
    expect(() => parseWork([{...work[0], state: 'paused'}])).toThrow();
    expect(() => parseWork([{...work[0], events: [1]}])).toThrow();
    expect(() => parseWork([{...work[0], tokens: -1}])).toThrow();
  });
  it('takes the sub-agents of a Codex conversation from the page like those of a Claude one', () => {
    const agent = {id: 'thread-1', kind: 'agent', title: 'audit_diff_review', state: 'running', startedAt: agoIso(60_000), events: []};
    const page = parseTranscript({schemaVersion: 1, agent: 'codex', view: 'active_branch', messages: [], nextOffset: 0, hasMore: false, work: [agent]});
    expect(page.work).toEqual([agent]);
  });
});

