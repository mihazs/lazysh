// @vitest-environment jsdom
import {expect,it} from 'vitest';
import {parseWork,type WorkItem} from './agentWork';

const item = (state: WorkItem['state'], agents: NonNullable<WorkItem['workflow']>['agents'], phases: NonNullable<WorkItem['workflow']>['phases']): WorkItem => ({
  id: 'w1', kind: 'workflow', title: 'Review then fix', state, events: [],
  workflow: {name: 'review-fix', phases, agents, totals: {agents: agents.length, tokens: 12_345, toolCalls: 9}},
});
const raw = item('running', [
  {agentId: 'a1', label: 'review:#1', phase: 'Review', state: 'done', tokens: 500, toolCalls: 7, durationMs: 83_000, last: 'No findings', childPath: '/s/a1.jsonl'},
  {agentId: 'a2', label: 'review:#2', phase: 'Review', state: 'failed'},
  {agentId: 'a3', label: 'fix:#1', phase: 'Fix', state: 'running', last: 'cargo test'},
], [{title: 'Review', state: 'failed'}, {title: 'Fix', state: 'running'}, {title: 'Report', state: 'pending'}]);

it('refuses a workflow tree that is not what the companion sends', () => {
  expect(parseWork([raw])).toEqual([raw]);
  const bad = (change: object) => () => parseWork([{...raw, workflow: {...raw.workflow, ...change}}]);
  expect(bad({agents: [{agentId: 'a', label: 'x', state: 'paused'}]})).toThrow();
  expect(bad({totals: {agents: -1, tokens: 0, toolCalls: 0}})).toThrow();
  expect(bad({phases: [{title: 'x', state: 'weird'}]})).toThrow();
});

// A run that is still going has a journal but no summary file yet, and the companion before the fix sent that as `name: null`.
it('opens a workflow with no name, whether the companion omits it or sends null, and still refuses a name that is not text', () => {
  const unnamed = {...raw, workflow: {...raw.workflow, name: undefined}};
  expect(parseWork([unnamed])).toHaveLength(1);
  expect(parseWork([{...raw, workflow: {...raw.workflow, name: null}}])).toHaveLength(1);
  expect(() => parseWork([{...raw, workflow: {...raw.workflow, name: 7}}])).toThrow();
});
