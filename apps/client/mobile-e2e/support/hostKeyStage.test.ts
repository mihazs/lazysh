import {expect, test} from 'bun:test';
import {boundedHostKeyStage, hostKeyStage} from './hostKeyStage';

test('host-key failure stages contain only fixed labels', async () => {
  const empty = {review:false, form:false, error:false, disabled:false, terminal:false};
  expect(hostKeyStage({...empty, review:true, secret:'PRIVATE'})).toBe('review');
  expect(hostKeyStage({...empty, form:true, error:true})).toBe('form-error');
  expect(hostKeyStage({...empty, form:true, disabled:true})).toBe('submit-disabled');
  expect(hostKeyStage({...empty, form:true})).toBe('form-ready');
  expect(hostKeyStage({...empty, terminal:true})).toBe('terminal');
  expect(hostKeyStage({...empty, secret:'PRIVATE'})).toBe('other');
  expect(hostKeyStage({secret:'PRIVATE'})).toBe('unavailable');
  expect(await boundedHostKeyStage(() => Promise.reject(new Error('PRIVATE')))).toBe('unavailable');
});

test('a stuck WebView diagnostic is bounded', async () => {
  expect(await boundedHostKeyStage(() => new Promise(() => {}))).toBe('unavailable');
});
