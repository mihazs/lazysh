import type {WorkflowAgent, WorkflowTree} from '../agentWork';

/** Recorded-style workflow runs for the detail view, shaped as the companion sends them (redacted: no real prompts or paths).
 * The stopped run is the recorded projection `apps/agent/tests/fixtures/claude-stopped-projection.json`; these two follow its shape. */

const agent = (index: number, phase: string, state: WorkflowAgent['state'], extra: Partial<WorkflowAgent> = {}): WorkflowAgent =>
  ({agentId: `agent${index}`, label: `${phase.toLowerCase()}:#${index}`, phase, state, toolCalls: 3, tokens: 1200, durationMs: 45_000, ...extra});

export const failedRun: WorkflowTree = {
  name: 'review-fix', args: '{"mr":"!360"}', error: 'Agent fix:#2 failed after 2 attempts', scriptPath: '/home/user/.claude/workflows/scripts/review-fix-wf_1.js',
  phases: [{title: 'Review', state: 'done'}, {title: 'Fix', state: 'failed'}],
  agents: [
    agent(1, 'Review', 'done', {prompt: 'Review merge request !360', result: 'No findings', model: 'claude-sonnet-5-5', childPath: '/fixture/wf/agent1.jsonl'}),
    agent(2, 'Fix', 'failed', {prompt: 'Fix the findings of review:#1', error: 'ENOTFOUND api.example.com', attempt: 2, last: 'Retrying the request'}),
  ],
  totals: {agents: 2, tokens: 2400, toolCalls: 6},
};

/** A finished run with `count` agents in three phases, one of them failed and one with no result (a null result is shown, not hidden). */
export const largeRun = (count = 120): WorkflowTree => ({
  name: 'sweep', result: '{"checked":120}',
  phases: ['Scan', 'Check', 'Report'].map(title => ({title, state: 'done' as const})),
  agents: Array.from({length: count}, (_, index) => agent(index, ['Scan', 'Check', 'Report'][index % 3], index === 77 ? 'failed' : 'done', index === 77 ? {error: 'timeout'} : {})),
  totals: {agents: count, tokens: count * 1200, toolCalls: count * 3},
});
