import {describe, expect, it} from 'vitest';
import {parseSnapshot} from './agentReports';

const report = (extra: Record<string, unknown>) => ({schemaVersion: 1, sessions: [{sessionId: 's1', agent: 'Antigravity', project: '/work', state: 'working', updatedAt: '2026-12-07T10:00:00Z', summary: 'Working', paneId: '%1', eventCount: 1, ...extra}]});

describe('a reported model', () => {
  it('is kept when it is a plain identifier', () => expect(parseSnapshot(report({model: 'gemini-3.6-flash-medium'}))[0].model).toBe('gemini-3.6-flash-medium'));
  it.each([['markup', '<b>x</b>'], ['control characters', 'x\u001b[31m'], ['too long', 'm'.repeat(65)], ['empty', ''], ['not text', 7]])('is dropped, never rejecting the report, when it is %s', (_, model) => {
    const [row] = parseSnapshot(report({model}));
    expect(row.sessionId).toBe('s1');
    expect(row.model).toBeUndefined();
  });
});

it('keeps a live-process marker only for a literal true and remains compatible with older peers', () => {
  expect(parseSnapshot(report({liveProcess:true}))[0].liveProcess).toBe(true);
  for (const value of [undefined, false, null, 'true', 1, {pid:1}]) {
    const [row] = parseSnapshot(report({liveProcess:value}));
    expect(row).not.toHaveProperty('liveProcess');
    expect(row.sessionId).toBe('s1');
  }
});
