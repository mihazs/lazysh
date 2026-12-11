import {expect, test} from 'bun:test';
import {boundedHostKeyStage, deviceEvidence, hostKeyStage, hostKeyObservation} from './hostKeyStage';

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


test('stops only on a visible review or an idle form error carrying a closed reason', () => {
  const failed = {review:false, form:true, error:true, disabled:false, terminal:false};
  expect(hostKeyObservation({...failed,problem:'refused',secret:'PRIVATE'})).toEqual({stage:'form-error',problem:'refused',done:true});
  expect(hostKeyObservation({...failed,problem:'PRIVATE'})).toEqual({stage:'form-error',problem:'unclassified',done:true});
  expect(hostKeyObservation({...failed,problem:'timeout',disabled:true})).toEqual({stage:'form-error',problem:'timeout',done:false});
  expect(hostKeyObservation({...failed,review:true,problem:'hostKey'})).toEqual({stage:'review',done:true});
  expect(hostKeyObservation({...failed,error:false,problem:'hostKey'})).toEqual({stage:'form-ready',done:false});
  expect(hostKeyObservation({privateKey:'PRIVATE'})).toEqual({stage:'unavailable',done:false});
});

test('a stuck WebView diagnostic is bounded', async () => {
  expect(await boundedHostKeyStage(() => new Promise(() => {}))).toBe('unavailable');
});

const reply = (answers: Record<string, string | Error>) => async (...args: string[]) => {
  const answer = answers[args.join(' ')];
  if (answer === undefined || answer instanceof Error) throw answer ?? new Error('unexpected');
  return answer;
};
const PIDOF = 'shell pidof app.test || echo -', SOCKETS = 'shell grep -c webview_devtools_remote /proc/net/unix || true';

test('a healthy device reports its app process and WebView sockets', async () => {
  const adb = reply({'get-state': 'device\n', [PIDOF]: '4242\n', [SOCKETS]: '1\n'});
  expect(await deviceEvidence(adb, 'app.test')).toEqual({adb: 'device', app: 'alive', webviews: 1});
});

test('a lost emulator is told apart from a dead app, and nothing but labels and a count is kept', async () => {
  const offline = Object.assign(new Error('Command failed: adb -s emulator-5580 get-state'), {stderr: 'error: device offline\n'});
  expect(await deviceEvidence(reply({'get-state': offline, [PIDOF]: new Error('PRIVATE'), [SOCKETS]: new Error('PRIVATE')}), 'app.test'))
    .toEqual({adb: 'offline', app: 'unknown', webviews: 'unknown'});
  const missing = Object.assign(new Error('x'), {stderr: "error: device 'emulator-5580' not found"});
  expect(await deviceEvidence(reply({'get-state': missing, [PIDOF]: '-\n', [SOCKETS]: '0\n'}), 'app.test'))
    .toEqual({adb: 'missing', app: 'dead', webviews: 0});
  expect(await deviceEvidence(reply({'get-state': 'device', [PIDOF]: 'PRIVATE', [SOCKETS]: 'PRIVATE'}), 'app.test'))
    .toEqual({adb: 'device', app: 'unknown', webviews: 'unknown'});
});

test('a hung adb is bounded', async () => {
  expect(await deviceEvidence(() => new Promise(() => {}), 'app.test')).toEqual({adb: 'unknown', app: 'unknown', webviews: 'unknown'});
});
