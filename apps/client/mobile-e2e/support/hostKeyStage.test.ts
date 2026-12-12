import {expect, test} from 'bun:test';
import {remote} from 'webdriverio';
import {boundedHostKeyStage, deviceEvidence, hostKeyStage, hostKeyObservation, hostKeyProblems, readHostKeyStage} from './hostKeyStage';

test('host-key failure stages contain only fixed labels', async () => {
  const empty = {review:false, form:false, alertVisible:false, disabled:false, terminal:false};
  expect(hostKeyStage({...empty, review:true, secret:'PRIVATE'})).toBe('review');
  expect(hostKeyStage({...empty, form:true, alertVisible:true})).toBe('form-error');
  expect(hostKeyStage({...empty, form:true, disabled:true})).toBe('submit-disabled');
  expect(hostKeyStage({...empty, form:true})).toBe('form-ready');
  expect(hostKeyStage({...empty, terminal:true})).toBe('terminal');
  expect(hostKeyStage({...empty, secret:'PRIVATE'})).toBe('other');
  expect(hostKeyStage({secret:'PRIVATE'})).toBe('unavailable');
  expect(await boundedHostKeyStage(() => Promise.reject(new Error('PRIVATE')))).toBe('unavailable');
});


test('stops only on a visible review or an idle form error carrying a closed reason', () => {
  const failed = {review:false, form:true, alertVisible:true, disabled:false, terminal:false};
  expect(hostKeyObservation({...failed,problem:'refused',secret:'PRIVATE'})).toEqual({stage:'form-error',problem:'refused',done:true});
  expect(hostKeyObservation({...failed,problem:'PRIVATE'})).toEqual({stage:'form-error',problem:'unclassified',done:true});
  expect(hostKeyObservation({...failed,problem:'timeout',disabled:true})).toEqual({stage:'form-error',problem:'timeout',done:false});
  expect(hostKeyObservation({...failed,review:true,problem:'hostKey'})).toEqual({stage:'review',done:true});
  expect(hostKeyObservation({...failed,alertVisible:false,problem:'hostKey'})).toEqual({stage:'form-ready',done:false});
  expect(hostKeyObservation({privateKey:'PRIVATE'})).toEqual({stage:'unavailable',done:false});
});

test('WebDriver delivers an idle connection refusal from the page probe', async () => {
  const shown = {getClientRects: () => [{}]};
  const formFields = new Map<string, object>([
    ['[role="alert"]', {...shown, getAttribute: () => 'refused'}],
    ['button[type="submit"]', {...shown, disabled: false}],
  ]);
  const form = {...shown, querySelector: (selector: string) => formFields.get(selector)};
  const document = {querySelector: (selector: string) => selector === 'form .destination' ? {closest: () => form} : null};
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      switch (new URL(request.url).pathname) {
        case '/session':
          return Response.json({value: {sessionId: 'host-key', capabilities: {browserName: 'chrome'}}});
        case '/session/host-key/window':
          return Response.json({value: 'fixture-window'});
        case '/session/host-key/execute/sync': {
          const {script, args} = await request.json() as {script: string; args: unknown[]};
          const execute = new Function('document', 'getComputedStyle', 'args',
            `return (function () { ${script} }).apply(null, args);`);
          const value = execute(document, () => ({visibility: 'visible'}), args);
          return Response.json({value});
        }
        default:
          return new Response(null, {status: 404});
      }
    },
  });
  try {
    const browser = await remote({
      hostname: '127.0.0.1', port: server.port, path: '/', logLevel: 'silent',
      capabilities: {browserName: 'chrome'}, connectionRetryCount: 0,
    });
    const value = await browser.execute(readHostKeyStage, [...hostKeyProblems]).catch(() => undefined);
    expect(hostKeyObservation(value)).toEqual({stage: 'form-error', problem: 'refused', done: true});
  } finally {
    await server.stop(true);
  }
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
