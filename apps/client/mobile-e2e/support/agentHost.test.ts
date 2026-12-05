import {expect, test} from 'bun:test';
import {parseAgentStarts, parseTmuxWindows} from './agentHost';

test('the stub agent log is read record by record, and a first argument keeps its equals signs and spaces', () => {
  const log = 'argc=1\ncwd=/h/launch/a\narg1=fix "x"; echo $HOME = ok\nargc=0\ncwd=/h/launch/b\narg1=\n';
  expect(parseAgentStarts(log)).toEqual([{argc: 1, cwd: '/h/launch/a', arg1: 'fix "x"; echo $HOME = ok'}, {argc: 0, cwd: '/h/launch/b', arg1: ''}]);
  expect(parseAgentStarts('')).toEqual([]);
  expect(() => parseAgentStarts('argc=1\ncwd=/h\n')).toThrow('partial record');
  expect(() => parseAgentStarts('cwd=/h\nargc=1\narg1=\n')).toThrow('unexpected line');
});

test('tmux windows are read from the bar-separated list and anything else is refused', () => {
  expect(parseTmuxWindows('0|%0|alpha|/h\n2|%7|agent|/h/launch/a b\n')).toEqual([{index: 0, name: 'alpha', path: '/h', paneId: '%0'}, {index: 2, name: 'agent', path: '/h/launch/a b', paneId: '%7'}]);
  expect(() => parseTmuxWindows('x|%0|alpha|/h\n')).toThrow('Unexpected tmux window row');
});
