import {expect, it} from 'vitest';
import {LocalUiError} from '../i18n/localError';
import {decodeRelayMessage} from './relayMessage';
import {frameBytes, jsonBytes} from '../test/hostBrowserRelay';

it('reads what the bridge hands over: nothing, the four JSON messages and a frame with its header', () => {
  expect(decodeRelayMessage(new Uint8Array([0]))).toEqual({kind: 'idle'});
  expect(decodeRelayMessage(jsonBytes({type: 'state', state: 'paused', browser: 'Chrome/150'}))).toEqual({kind: 'state', run: 'paused'});
  expect(decodeRelayMessage(jsonBytes({type:'quality',rung:'minimal',pinned:true}))).toEqual({kind:'quality',rung:'minimal',pinned:true});
  expect(()=>decodeRelayMessage(jsonBytes({type:'quality',rung:'ultra',pinned:true}))).toThrow(LocalUiError);
  expect(()=>decodeRelayMessage(jsonBytes({type:'quality',rung:'low',pinned:'yes'}))).toThrow(LocalUiError);
  expect(decodeRelayMessage(jsonBytes({type: 'page', title: 'Sign in', url: 'https://example.test/'}))).toEqual({kind: 'page', title: 'Sign in', url: 'https://example.test/'});
  expect(decodeRelayMessage(jsonBytes({type: 'refused', reason: 'ControlOff', count: 4}))).toEqual({kind: 'refused', reason: 'ControlOff', count: 4});
  expect(decodeRelayMessage(jsonBytes({type: 'closed', reason: 'BrowserVersionUnsupported', detail: 'Chrome/99'}))).toEqual({kind: 'closed', reason: 'BrowserVersionUnsupported', detail: 'Chrome/99'});
  const frame = decodeRelayMessage(frameBytes({sequence: 4_000_000_000, width: 390, height: 700, scrollY: 12.5, timestampMs: 1_700_000_000_123}));
  expect(frame).toMatchObject({kind: 'frame', sequence: 4_000_000_000, width: 390, height: 700, scrollY: 12.5, timestampMs: 1_700_000_000_123});
  expect(frame.kind === 'frame' && [...frame.jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
});

it('retains bounded Firefox capability limits and rejects malformed capability data', () => {
  expect(decodeRelayMessage(jsonBytes({type:'state',state:'running',capabilities:{pinch:false,composition:false,unavailable:{pinch:'NoPagePinch',composition:'NoTextInsertion'}}}))).toEqual({kind:'state',run:'running',capabilities:{pinch:false,composition:false,unavailable:{pinch:'NoPagePinch',composition:'NoTextInsertion'}}});
  expect(() => decodeRelayMessage(jsonBytes({type:'state',state:'running',capabilities:{pinch:'false'}}))).toThrow(LocalUiError);
  expect(() => decodeRelayMessage(jsonBytes({type:'state',state:'running',capabilities:{unavailable:{pinch:'untrusted text'}}}))).toThrow(LocalUiError);
});

it('reads the same bytes whether the bridge gives an ArrayBuffer, a typed array or numbers', () => {
  const bytes = jsonBytes({type: 'state', state: 'running'});
  const expected = {kind: 'state', run: 'running'};
  expect(decodeRelayMessage(bytes.buffer as ArrayBuffer)).toEqual(expected);
  expect(decodeRelayMessage([...bytes])).toEqual(expected);
  expect(decodeRelayMessage(new Uint8Array([9, ...bytes]).subarray(1))).toEqual(expected);
});

it('skips a message type it does not know and refuses anything that breaks the format', () => {
  expect(decodeRelayMessage(jsonBytes({type: 'futureMessage'}))).toEqual({kind: 'idle'});
  const bad: (Uint8Array | number[])[] = [
    new Uint8Array([]), new Uint8Array([0, 0]), new Uint8Array([3, 1, 2]), new Uint8Array([1, 0xff, 0xfe]), new Uint8Array([1, ...new TextEncoder().encode('[]')]),
    jsonBytes({type: 'state', state: 'exploding'}), jsonBytes({type: 'page', title: 7, url: 'x'}), jsonBytes({type: 'page', title: 'x'.repeat(513), url: 'x'}),
    jsonBytes({type: 'page', title: 'x', url: 'x'.repeat(2049)}), jsonBytes({type: 'refused', reason: 'ControlOff', count: 0}),
    jsonBytes({type: 'closed', reason: 'has space'}), jsonBytes({type: 'closed', reason: 'x'.repeat(65)}), jsonBytes({type: 'closed', reason: 'Fine', detail: 'x'.repeat(257)}),
    frameBytes({width: 0}), frameBytes({height: 0}), new Uint8Array([2, ...new Uint8Array(20)]),
  ];
  for (const message of bad) expect(() => decodeRelayMessage(message), String(message.slice(0, 12))).toThrow(LocalUiError);
});

it('admits bounded navigation state, dialog and notices and rejects malformed fields', () => {
  const tabs = {type:'tabs',tabs:[{id:'a',title:'A',url:'https://example.test/'}],activeId:'a',canGoBack:true,canGoForward:false,loading:false};
  expect(decodeRelayMessage(jsonBytes(tabs))).toEqual({kind:'tabs',view:{tabs:tabs.tabs,activeId:'a',canGoBack:true,canGoForward:false,loading:false}});
  expect(decodeRelayMessage(jsonBytes({type:'dialog',kind:'prompt',message:'Question',defaultPrompt:''}))).toEqual({kind:'dialog',dialog:{kind:'prompt',message:'Question',defaultPrompt:''}});
  expect(decodeRelayMessage(jsonBytes({type:'dialogClosed'}))).toEqual({kind:'dialogClosed'});
  expect(decodeRelayMessage(jsonBytes({type:'notice',kind:'download',count:1}))).toEqual({kind:'notice',notice:'download'});
  for (const bad of [{...tabs,tabs:Array(17).fill(tabs.tabs[0])},{...tabs,tabs:[{...tabs.tabs[0],url:'https://bad\u202etest/'}]},{type:'notice',kind:'download',count:0},{type:'dialog',kind:'other',message:'',defaultPrompt:''}]) expect(() => decodeRelayMessage(jsonBytes(bad))).toThrow(LocalUiError);
});

it('reads the wait for the host as a state and whether the relay uses a browser that was already running', () => {
  expect(decodeRelayMessage(jsonBytes({type: 'state', state: 'awaitingApproval', capabilities: {attached: true}}))).toEqual({kind: 'state', run: 'awaitingApproval', capabilities: {attached: true, pinch: undefined, composition: undefined}});
  expect(() => decodeRelayMessage(jsonBytes({type: 'state', state: 'running', capabilities: {attached: 'yes'}}))).toThrow(LocalUiError);
});

it('reads a load failure with a reason from the closed set, an unknown reason as Other, and a loaded notice', () => {
  const json = (value: unknown) => new Uint8Array([1, ...new TextEncoder().encode(JSON.stringify(value))]);
  expect(decodeRelayMessage(json({type: 'loadFailed', reason: 'NameNotResolved', url: 'https://a.test/'}))).toEqual({kind: 'loadFailed', reason: 'NameNotResolved', url: 'https://a.test/'});
  expect(decodeRelayMessage(json({type: 'loadFailed', reason: 'net::ERR_X: secret page text', url: 'https://a.test/'}))).toMatchObject({reason: 'Other'});
  expect(() => decodeRelayMessage(json({type: 'loadFailed', reason: 'Refused', url: 'u'.repeat(2049)}))).toThrow();
  expect(decodeRelayMessage(json({type: 'loaded'}))).toEqual({kind: 'loaded'});
});
