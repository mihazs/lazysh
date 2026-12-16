// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import HostBrowserPanel from './HostBrowserPanel';
import {uiI18n, t} from './i18n/core';
import {frameBytes, jsonBytes, relayBridge} from './test/hostBrowserRelay';
import {setHostBrowserDataSaver} from './hostBrowserConfirmation';
vi.mock('@tauri-apps/api/core', async original => ({...await original<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn()}));

const drawImage = vi.fn();
const decoded = vi.fn(async (_blob: Blob) => ({width: 390, height: 700, close: vi.fn()}));
const visibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {configurable: true, value: state});
  document.dispatchEvent(new Event('visibilitychange'));
};
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({drawImage} as never);
  vi.stubGlobal('createImageBitmap', decoded);
});
afterEach(async () => {
  cleanup();
  setHostBrowserDataSaver(false);
  visibility('visible');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await uiI18n.changeLanguage('en');
});
const state = () => screen.getByRole('status').textContent;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function live(bridge = relayBridge()) {
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type: 'state', state: 'running'}));
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(frameBytes({sequence: 1}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_ack')).toHaveLength(1));
  return bridge;
}

it('keeps Firefox capability limits through pause and explains them without offering page zoom', async () => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type:'state',state:'running',capabilities:{pinch:false,composition:false,unavailable:{pinch:'NoPagePinch',composition:'NoTextInsertion'}}}));
  expect(await screen.findByText('This browser cannot apply zoom to the page. You can still zoom the view on this device.')).toBeTruthy();
  expect(screen.getByText('This browser cannot send text composition; finish composing on this device before sending text.')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Zoom page'})).toBeNull();
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(jsonBytes({type:'state',state:'paused'}));
  await vi.waitFor(() => expect(state()).toBe('Paused'));
  expect(screen.queryByRole('button',{name:'Zoom page'})).toBeNull();
  expect(screen.getByText('This browser cannot send text composition; finish composing on this device before sending text.')).toBeTruthy();
  await act(async () => { await uiI18n.changeLanguage('pt-BR'); });
  expect(screen.getByText('Este navegador não pode ampliar a página. Você ainda pode ampliar a visualização neste dispositivo.')).toBeTruthy();
  await act(async () => { await uiI18n.changeLanguage('es'); });
  expect(screen.getByText('Este navegador no puede enviar la composición de texto; termina de componer en este dispositivo antes de enviarlo.')).toBeTruthy();
  await act(async () => { await uiI18n.changeLanguage('en'); });
  fireEvent.click(screen.getByRole('button',{name:'Stop browser'}));
  fireEvent.click(screen.getByRole('button',{name:'Start again'}));
  await vi.waitFor(() => expect(screen.queryByText('This browser cannot apply zoom to the page. You can still zoom the view on this device.')).toBeNull());
  expect(screen.getByRole('button',{name:'Zoom page'})).toBeTruthy();
});

it('starts one browser the size of its stage, is starting until a frame is on the canvas, then live', async () => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  expect(bridge.calls('host_browser_start')).toEqual([{sessionId: 's1', viewport: {width: 390, height: 700, scale: 1}}]);
  expect(state()).toBe('Starting');
  expect(document.querySelector('canvas')!.hidden).toBe(true);
  bridge.push(jsonBytes({type: 'state', state: 'running'}));
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  expect(state()).toBe('Starting');
  bridge.push(frameBytes({sequence: 7}));
  await vi.waitFor(() => expect(state()).toBe('Live'));
  expect(drawImage).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('img', {name: t('hostBrowserCanvas')}).hasAttribute('hidden')).toBe(false);
  expect(screen.getByRole('button', {name: 'Stop browser'})).toBeTruthy();
});

it('holds one pull at a time and acknowledges each decoded frame once, after it is drawn', async () => {
  const bridge = await live();
  expect(bridge.calls('host_browser_ack')).toEqual([{sessionId: 's1', browserId: 'browser-1', sequence: 1, decodeMs: expect.any(Number)}]);
  for (const sequence of [2, 3]) {
    await vi.waitFor(() => expect(bridge.pulls()).toBe(sequence + 1));
    bridge.push(frameBytes({sequence}));
    await vi.waitFor(() => expect(bridge.calls('host_browser_ack')).toHaveLength(sequence));
  }
  expect(bridge.calls('host_browser_ack').map(ack => ack.sequence)).toEqual([1, 2, 3]);
  expect(drawImage).toHaveBeenCalledTimes(3);
  expect(decoded).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(5));
});

it('shows the page title and address as text, never as markup', async () => {
  const bridge = await live();
  const title = '<img src=x onerror="alert(1)"><b>Sign in</b>';
  const url = 'https://example.test/?q=<script>alert(1)</script>';
  bridge.push(jsonBytes({type: 'page', title, url}));
  const page = await screen.findByText(title);
  expect(page.tagName).toBe('DD');
  expect(page.querySelector('*')).toBeNull();
  expect(screen.getByText(url).querySelector('*')).toBeNull();
  expect(document.querySelector('img[src="x"], script, b')).toBeNull();
  bridge.push(jsonBytes({type: 'page', title: '', url: 'about:blank'}));
  expect(await screen.findByText('(no title)')).toBeTruthy();
});

it.each([
  ['PageClosed', undefined, 'The page was closed on the host.'],
  ['BrowserExited', undefined, 'The browser on the host exited.'],
  ['CaptureStartRefused', 'private capture error fixture', 'The browser on the host refused to start sharing the page.'],
  ['BrowserStalled', undefined, 'The browser on the host stopped responding and was ended.'],
  ['PageCrashed', undefined, 'The page crashed on the host.'],
  ['BrowserNotFound', undefined, 'No Chrome or Chromium was found on this host. Install one or put it on the PATH.'],
  ['HostBrowserDisabled', undefined, 'The host browser is turned off on this host. Turn it on in Host settings, then start again.'],
  ['BrowserVersionUnsupported', 'Chrome/99.0', "This host's browser version (Chrome/99.0) is not supported. Chrome or Chromium 111 or newer is needed."],
  ['CompanionRequired', undefined, "This host's companion is too old for the host browser. Update the companion on the host."],
  ['Disconnected', undefined, 'The connection to the host ended.'],
  ['StartTimeout', undefined, 'The browser did not start in time. Start again.'],
  ['SomethingNew', undefined, 'The host browser ended (SomethingNew).'],
])('names why the browser closed: %s', async (reason, detail, words) => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type: 'closed', reason, ...detail ? {detail} : {}}));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(words);
  expect(state()).toBe('Closed');
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toEqual([{sessionId: 's1', browserId: 'browser-1'}]));
  expect(bridge.pulls()).toBe(1);
  expect(screen.getByRole('button', {name: 'Start again'})).toBeTruthy();
});

it('words the states and a reason in every locale, with the relay detail as text', async () => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type: 'closed', reason: 'BrowserVersionUnsupported', detail: '<i>Chrome/99</i>'}));
  await screen.findByRole('alert');
  for (const [locale, closed, stop, text] of [
    ['pt-BR', 'Encerrado', 'Iniciar de novo', 'A versão do navegador deste host (<i>Chrome/99</i>) não é compatível. É preciso Chrome ou Chromium 111 ou mais recente.'],
    ['es', 'Cerrado', 'Iniciar de nuevo', 'La versión del navegador de este host (<i>Chrome/99</i>) no es compatible. Se necesita Chrome o Chromium 111 o más reciente.'],
    ['en', 'Closed', 'Start again', "This host's browser version (<i>Chrome/99</i>) is not supported. Chrome or Chromium 111 or newer is needed."],
  ] as const) {
    await act(async () => { await uiI18n.changeLanguage(locale); });
    expect(state()).toBe(closed);
    expect(screen.getByRole('button', {name: stop})).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(screen.getByRole('alert').querySelector('i')).toBeNull();
  }
});

it('pauses within a second when the view is hidden, drops the frame on its way and resumes when shown', async () => {
  vi.useFakeTimers();
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  bridge.push(frameBytes({sequence: 1}));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(bridge.calls('host_browser_ack')).toHaveLength(1);

  visibility('hidden');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(bridge.calls('host_browser_pause')).toEqual([{sessionId: 's1', browserId: 'browser-1'}]);
  const drawn = drawImage.mock.calls.length, decodes = decoded.mock.calls.length;
  bridge.push(frameBytes({sequence: 2}));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect([drawImage.mock.calls.length, decoded.mock.calls.length, bridge.calls('host_browser_ack').length]).toEqual([drawn, decodes, 1]);
  expect(bridge.calls('host_browser_resume')).toHaveLength(0);

  visibility('visible');
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(bridge.calls('host_browser_resume')).toEqual([{sessionId: 's1', browserId: 'browser-1'}]);
  bridge.push(frameBytes({sequence: 3}));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(bridge.calls('host_browser_ack').map(ack => ack.sequence)).toEqual([1, 3]);
  expect(drawImage).toHaveBeenCalledTimes(drawn + 1);
});

it('does not draw or acknowledge a frame whose decoding ended after the view was hidden', async () => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  let finish!: () => void;
  decoded.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({width: 390, height: 700, close: vi.fn()}); }));
  bridge.push(frameBytes({sequence: 1}));
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  visibility('hidden');
  await act(async () => { finish(); });
  await settle();
  expect(drawImage).not.toHaveBeenCalled();
  expect(bridge.calls('host_browser_ack')).toHaveLength(0);
  expect(bridge.calls('host_browser_pause')).toHaveLength(1);
});

it('pauses for the tool being hidden, not only for the app, and starts paused when it was hidden to begin with', async () => {
  const bridge = relayBridge();
  const view = render(<HostBrowserPanel sessionId="s1" visible={false}/>);
  await vi.waitFor(() => expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  expect(view.container.querySelector('section')!.hasAttribute('hidden')).toBe(true);
  bridge.push(frameBytes({sequence: 1}));
  await settle();
  expect(drawImage).not.toHaveBeenCalled();
  view.rerender(<HostBrowserPanel sessionId="s1" visible/>);
  await vi.waitFor(() => expect(bridge.calls('host_browser_resume')).toHaveLength(1));
  view.rerender(<HostBrowserPanel sessionId="s1" visible/>);
  expect(bridge.calls('host_browser_pause')).toHaveLength(1);
});

it('stops the browser when the tool is left, and when its button is pressed, and starts a new one on request', async () => {
  const bridge = await live();
  fireEvent.click(screen.getByRole('button', {name: 'Stop browser'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toEqual([{sessionId: 's1', browserId: 'browser-1'}]));
  expect(state()).toBe('Closed');
  expect(screen.getByText('The browser was stopped.').getAttribute('role')).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Start again'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_start')).toHaveLength(2));
  expect(state()).toBe('Starting');
  cleanup();
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toHaveLength(2));
});

it('stops a browser whose start finished after the tool was left', async () => {
  let begin!: (token: string) => void;
  vi.mocked(invoke).mockImplementation(async command => command === 'host_browser_start' ? new Promise(resolve => { begin = resolve as typeof begin; }) : undefined);
  render(<HostBrowserPanel sessionId="s1"/>);
  cleanup();
  await act(async () => begin('late'));
  await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'host_browser_stop').map(([, args]) => args)).toEqual([{sessionId: 's1', browserId: 'late'}]));
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'host_browser_next')).toHaveLength(0);
});

it('fails on a command error or a message it cannot read, and starts again from the button', async () => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(new Error('The host browser belongs to another session'));
  expect((await screen.findByRole('alert')).textContent).toContain('another session');
  expect(state()).toBe('Failed');
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', {name: 'Start again'}));
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(new Uint8Array([1, 0xff, 0xfe]));
  expect((await screen.findByRole('alert')).textContent).toBe(t('hostBrowserInvalidMessage'));
  expect(state()).toBe('Failed');
  expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
});


it('pauses and pins Data saver before displaying a first frame, then sends auto when disabled', async () => {
  setHostBrowserDataSaver(true);
  const bridge=relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(()=>expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(1));
  bridge.push(frameBytes({sequence:1}));
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(2));
  expect(drawImage).not.toHaveBeenCalled();
  bridge.push(jsonBytes({type:'state',state:'paused'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_quality')).toEqual([{sessionId:'s1',browserId:'browser-1',dataSaver:true}]));
  bridge.push(jsonBytes({type:'quality',rung:'minimal',pinned:true}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_resume')).toHaveLength(1));
  expect(screen.getByText('Quality: Minimal (fixed)')).toBeTruthy();
  bridge.push(frameBytes({sequence:2}));
  await vi.waitFor(()=>expect(drawImage).toHaveBeenCalledTimes(1));
  act(()=>setHostBrowserDataSaver(false));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_quality')).toEqual([
    {sessionId:'s1',browserId:'browser-1',dataSaver:true},{sessionId:'s1',browserId:'browser-1',dataSaver:false},
  ]));
});

it('restarts an idle-released browser when the hidden tool is shown again', async () => {
  const bridge=relayBridge();
  const view=render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(1));
  view.rerender(<HostBrowserPanel sessionId="s1" visible={false}/>);
  await vi.waitFor(()=>expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  bridge.push(jsonBytes({type:'closed',reason:'IdleReleased'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_stop')).toHaveLength(1));
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(<HostBrowserPanel sessionId="s1" visible/>);
  await vi.waitFor(()=>expect(bridge.calls('host_browser_start')).toHaveLength(2));
  expect(screen.getByText('The browser was released after being hidden.')).toBeTruthy();
});


async function pendingSaver() {
  setHostBrowserDataSaver(true);
  const bridge=relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type:'state',state:'paused'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_quality')).toHaveLength(1));
  return bridge;
}

it('fails safely if a companion refuses the initial quality command',async()=>{
  const bridge=await pendingSaver();
  bridge.push(jsonBytes({type:'refused',reason:'Unlisted',count:1}));
  expect((await screen.findByRole('alert')).textContent).toContain('could not enable Data saver');
  expect(drawImage).not.toHaveBeenCalled();
  await vi.waitFor(()=>expect(bridge.calls('host_browser_stop')).toHaveLength(1));
});


it('stops the browser and reports an error if changing quality fails',async()=>{
  const bridge=await live();
  const original=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,...args)=>command==='host_browser_quality' ? Promise.reject(new Error('quality failed')) : original(command,...args));
  act(()=>setHostBrowserDataSaver(true));
  expect((await screen.findByRole('alert')).textContent).toContain('quality failed');
  await vi.waitFor(()=>expect(bridge.calls('host_browser_stop')).toHaveLength(1));
});

it('applies the latest Data saver choice made while initial quality is being confirmed',async()=>{
  const bridge=await pendingSaver();
  act(()=>setHostBrowserDataSaver(false));
  bridge.push(jsonBytes({type:'quality',rung:'minimal',pinned:true}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_quality')).toEqual([
    {sessionId:'s1',browserId:'browser-1',dataSaver:true},{sessionId:'s1',browserId:'browser-1',dataSaver:false},
  ]));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_resume')).toHaveLength(1));
});

async function expectSaverTimeout(bridge:ReturnType<typeof relayBridge>) {
  await act(async()=>{await vi.advanceTimersByTimeAsync(150000);});
  expect(screen.getByRole('alert').textContent).toContain('could not enable Data saver');
  expect(drawImage).not.toHaveBeenCalled();
  expect(bridge.calls('host_browser_stop')).toHaveLength(1);
}

it('stops waiting for a companion that never confirms Data saver',async()=>{
  vi.useFakeTimers();
  setHostBrowserDataSaver(true);
  const bridge=relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
  bridge.push(jsonBytes({type:'state',state:'paused'}));
  await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
  expect(bridge.calls('host_browser_quality')).toHaveLength(1);
  await expectSaverTimeout(bridge);
});

it('orders a hide behind the initial resume when that request is still in flight',async()=>{
  setHostBrowserDataSaver(true);
  const bridge=relayBridge();
  const original=vi.mocked(invoke).getMockImplementation()!;
  let finish!:()=>void;
  vi.mocked(invoke).mockImplementation((command,...args)=>command==='host_browser_resume'
    ? new Promise(resolve=>{finish=()=>resolve(undefined);}) : original(command,...args));
  const view=render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type:'state',state:'paused'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_quality')).toHaveLength(1));
  bridge.push(jsonBytes({type:'quality',rung:'minimal',pinned:true}));
  await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
  view.rerender(<HostBrowserPanel sessionId="s1" visible={false}/>);
  expect(bridge.calls('host_browser_pause')).toHaveLength(2);
  await act(async()=>finish());
  await vi.waitFor(()=>expect(bridge.calls('host_browser_pause')).toHaveLength(3));
});

it('does not let an old quality failure close a replacement browser',async()=>{
  const bridge=await live();
  const original=vi.mocked(invoke).getMockImplementation()!;
  let fail!:(error:Error)=>void;
  vi.mocked(invoke).mockImplementation((command,...args)=>command==='host_browser_quality'
    ? new Promise((_,reject)=>{fail=reject;}) : original(command,...args));
  act(()=>setHostBrowserDataSaver(true));
  await vi.waitFor(()=>expect(fail).toBeTypeOf('function'));
  fireEvent.click(screen.getByRole('button',{name:'Stop browser'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_stop')).toHaveLength(1));
  fireEvent.click(screen.getByRole('button',{name:'Start again'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_start')).toHaveLength(2));
  await act(async()=>fail(Error('old request failed')));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('localizes the reported pinned quality without moving focus',async()=>{
  const bridge=await live();
  const button=screen.getByRole('button',{name:'Stop browser'});
  button.focus();
  bridge.push(jsonBytes({type:'quality',rung:'minimal',pinned:true}));
  const status=await screen.findByText('Quality: Minimal (fixed)');
  const changes=vi.fn();const observer=new MutationObserver(changes);
  observer.observe(status,{childList:true,characterData:true,subtree:true});
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(4));
  bridge.push(jsonBytes({type:'quality',rung:'minimal',pinned:true}));
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(5));
  expect(changes).not.toHaveBeenCalled();observer.disconnect();
  for(const [locale,text] of [['pt-BR','Qualidade: Mínima (fixa)'],['es','Calidad: Mínima (fija)']] as const){
    await act(async()=>{await uiI18n.changeLanguage(locale);});
    expect(screen.getByText(text)).toBeTruthy();
    expect(document.activeElement).toBe(button);
  }
});

it('keeps a replacement browser active when the previous pull ends late',async()=>{
  const bridge=await live();
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(3));
  fireEvent.click(screen.getByRole('button',{name:'Stop browser'}));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_stop')).toHaveLength(1));
  fireEvent.click(screen.getByRole('button',{name:'Start again'}));
  await vi.waitFor(()=>expect(bridge.pulls()).toBe(4));
  await act(async()=>{bridge.push(new Uint8Array([0]));await Promise.resolve();});
  act(()=>visibility('hidden'));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_pause')).toEqual([
    {sessionId:'s1',browserId:'browser-1'},
  ]));
});


it('pauses immediately when hidden even if a quality request is stalled',async()=>{
  const bridge=await live();
  const original=vi.mocked(invoke).getMockImplementation()!;
  let release!:()=>void;
  vi.mocked(invoke).mockImplementation((command,...args)=>command==='host_browser_quality'
    ? new Promise(resolve=>{release=()=>resolve(undefined);}) : original(command,...args));
  act(()=>setHostBrowserDataSaver(true));
  await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
  act(()=>visibility('hidden'));
  await vi.waitFor(()=>expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  await act(async()=>release());
  await vi.waitFor(()=>expect(bridge.calls('host_browser_pause')).toHaveLength(2));
});

function stalledPause() {
  vi.useFakeTimers();
  setHostBrowserDataSaver(true);
  const bridge=relayBridge();
  const original=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,...args)=>command==='host_browser_pause'
    ? new Promise(()=>{}) : original(command,...args));
  return {bridge,view:render(<HostBrowserPanel sessionId="s1"/>)};
}

it('bounds a stalled initial pause before showing any frame',async()=>{
  const {bridge}=stalledPause();
  await expectSaverTimeout(bridge);
});


it('clears the handshake deadline when a stalled browser is closed',async()=>{
  const {bridge,view}=stalledPause();
  await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
  view.unmount();
  await act(async()=>{await Promise.resolve();});
  expect(vi.getTimerCount()).toBe(0);
  expect(bridge.calls('host_browser_stop')).toHaveLength(1);
});

const controlSwitch = () => screen.getByRole('switch', {name: t('hostBrowserControl')});
async function sendOwnedText() {
  fireEvent.click(controlSwitch());
  await settle();
  fireEvent.input(screen.getByLabelText(t('hostBrowserKeyboardInput')), {target: {value: 'owned'}});
}
function rejectInput(restart = false) {
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (restart && command === 'host_browser_start') return Promise.resolve('browser-2') as never;
    if (command === 'host_browser_input') return Promise.reject(new Error('fixture busy'));
    return original(command, args);
  });
}
/** A touch of the picture at a point of the view: down, then up. */
const tapPage = (x: number, y: number) => {
  const picture = screen.getByRole('img', {hidden: true});
  for (const fire of [fireEvent.pointerDown, fireEvent.pointerUp]) fire(picture, {pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, button: 0});
};

it('sends no input and no control message while Control is off, and a tap reaches the relay as the page point once it is on', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({left: 0, top: 0, right: 195, bottom: 350, width: 195, height: 350, x: 0, y: 0, toJSON: () => ({})});
  const bridge = await live();
  expect(controlSwitch().getAttribute('aria-checked')).toBe('false');
  tapPage(150, 300);
  fireEvent.input(screen.getByLabelText(t('hostBrowserKeyboardInput')), {target: {value: 'héllo'}});
  expect([bridge.calls('host_browser_input'), bridge.calls('host_browser_control')]).toEqual([[], []]);

  fireEvent.click(controlSwitch());
  expect(bridge.calls('host_browser_control')).toEqual([{sessionId: 's1', browserId: 'browser-1', on: true, generation: 1}]);
  tapPage(50, 100);
  // The view is drawn at half the page's size (390 by 700 CSS pixels), so a point of it is twice that on the page.
  await vi.waitFor(() => expect(bridge.calls('host_browser_input')).toHaveLength(3));
  const sent = bridge.calls('host_browser_input').map(call => call.input as {type: string; kind: string; x: number; y: number});
  expect(sent.map(({type, kind, x, y}) => `${type} ${kind} ${x},${y}`)).toEqual(['pointer move 100,200', 'pointer press 100,200', 'pointer release 100,200']);

  fireEvent.click(controlSwitch());
  expect(bridge.calls('host_browser_control').map(call => call.on)).toEqual([true, false]);
  tapPage(50, 100);
  expect(bridge.calls('host_browser_input')).toHaveLength(3);
});

it('tags control changes and discards queued input while enabling is unresolved', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let release!: () => void;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_control' && (args as {on?: boolean}).on) return new Promise<void>(resolve => { release = resolve; }) as never;
    return original(command, args);
  });
  fireEvent.click(controlSwitch());
  tapPage(50, 100);
  fireEvent.click(controlSwitch());
  expect(bridge.calls('host_browser_control').map(call => [call.on, call.generation])).toEqual([[true, 1], [false, 2]]);
  expect(bridge.calls('host_browser_input')).toEqual([]);
  await act(async () => release());
  await vi.waitFor(() => expect(bridge.calls('host_browser_control').map(call => call.on)).toEqual([true, false]));
  expect(bridge.calls('host_browser_input')).toEqual([]);
});

it('stops the browser if the current control command fails', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_control') return Promise.reject(new Error('busy'));
    return original(command, args);
  });
  fireEvent.click(controlSwitch());
  tapPage(50, 100);
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop').length).toBeGreaterThan(0));
  expect(bridge.calls('host_browser_input')).toEqual([]);
});

it('reports rejected input and stops without retrying it', async () => {
  const bridge = await live();
  rejectInput();
  await sendOwnedText();
  await vi.waitFor(() => expect(state()).toBe('Failed'));
  expect(screen.getByRole('alert')).toBeTruthy();
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop').length).toBeGreaterThan(0));
  expect(bridge.calls('host_browser_input')).toHaveLength(1);
});

it('ends the session when hiding cannot pause the relay', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_pause') return Promise.reject(new Error('fixture busy'));
    return original(command, args);
  });
  visibility('hidden');
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop').length).toBeGreaterThan(0));
  visibility('visible');
  await vi.waitFor(() => expect(state()).toBe('Failed'));
  expect(screen.getByRole('alert')).toBeTruthy();
});

it('orders rapid hide and show commands while an earlier pause is unresolved', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let release!: () => void;
  let first = true;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_pause' && first) {
      first = false;
      return new Promise<void>(resolve => { release = resolve; }) as never;
    }
    return original(command, args);
  });
  act(() => visibility('hidden'));
  await vi.waitFor(() => expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  act(() => visibility('visible'));
  act(() => visibility('hidden'));
  expect(bridge.calls('host_browser_resume')).toHaveLength(0);
  expect(bridge.calls('host_browser_pause')).toHaveLength(1);
  await act(async () => release());
  await settle();
  expect(bridge.calls('host_browser_pause')).toHaveLength(1);
  expect(bridge.calls('host_browser_resume')).toHaveLength(0);
});

it('ends the session if hiding interrupts an unresolved resume', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_resume') return new Promise<void>(() => {}) as never;
    return original(command, args);
  });
  act(() => visibility('hidden'));
  await vi.waitFor(() => expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  await settle();
  act(() => visibility('visible'));
  await vi.waitFor(() => expect(bridge.calls('host_browser_resume')).toHaveLength(1));
  act(() => visibility('hidden'));
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop').length).toBeGreaterThan(0));
  expect(state()).toBe('Failed');
});

it('ends a session if a visibility change never completes', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_pause') return new Promise<void>(() => {}) as never;
    return original(command, args);
  });
  vi.useFakeTimers();
  act(() => visibility('hidden'));
  await act(async () => { await Promise.resolve(); await vi.advanceTimersByTimeAsync(3001); });
  expect(state()).toBe('Failed');
  expect(bridge.calls('host_browser_stop').length).toBeGreaterThan(0);
});

it('uses the same ordered pause when the browser starts hidden', async () => {
  visibility('hidden');
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.calls('host_browser_pause')).toHaveLength(1));
  visibility('visible');
  await vi.waitFor(() => expect(bridge.calls('host_browser_resume')).toHaveLength(1));
});

it('ignores an input rejection from an older control generation', async () => {
  const bridge = await live();
  const original = vi.mocked(invoke).getMockImplementation()!;
  let reject!: (error: Error) => void;
  vi.mocked(invoke).mockImplementation((command, args) => {
    if (command === 'host_browser_input') return new Promise<void>((_, fail) => { reject = fail; }) as never;
    return original(command, args);
  });
  await sendOwnedText();
  fireEvent.click(controlSwitch());
  fireEvent.click(controlSwitch());
  await act(async () => reject(new Error('old input rejected')));
  expect(state()).toBe('Live');
  expect(bridge.calls('host_browser_stop')).toEqual([]);
});

it('does not let an old pull clear the restarted browser', async () => {
  const bridge = await live();
  rejectInput(true);
  await sendOwnedText();
  await vi.waitFor(() => expect(state()).toBe('Failed'));
  fireEvent.click(screen.getByRole('button', {name: 'Start again'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_start')).toHaveLength(2));
  await vi.waitFor(() => expect(bridge.pulls()).toBe(4));
  bridge.push(jsonBytes({type: 'state', state: 'running'}));
  bridge.push(jsonBytes({type: 'state', state: 'running'}));
  await vi.waitFor(() => expect(bridge.pulls()).toBe(5));
  bridge.push(frameBytes({sequence: 2}));
  await vi.waitFor(() => expect(state()).toBe('Live'));
  fireEvent.click(controlSwitch());
  expect(bridge.calls('host_browser_control').at(-1)?.browserId).toBe('browser-2');
});

it('turns Control off at the relay when the view is hidden or its browser stops, and starts every browser with it off', async () => {
  const bridge = await live();
  fireEvent.click(controlSwitch());
  visibility('hidden');
  await vi.waitFor(() => expect(bridge.calls('host_browser_control').map(call => call.on)).toEqual([true, false]));
  expect(bridge.calls('host_browser_pause')).toHaveLength(1);
  visibility('visible');
  await vi.waitFor(() => expect(bridge.calls('host_browser_resume')).toHaveLength(1));
  bridge.push(jsonBytes({type: 'state', state: 'running'}));
  await vi.waitFor(() => expect(controlSwitch().hasAttribute('disabled')).toBe(false));
  expect(controlSwitch().getAttribute('aria-checked')).toBe('false');

  fireEvent.click(controlSwitch());
  fireEvent.click(screen.getByRole('button', {name: 'Stop browser'}));
  await vi.waitFor(() => expect(state()).toBe('Closed'));
  expect(controlSwitch().getAttribute('aria-checked')).toBe('false');
  expect(controlSwitch().hasAttribute('disabled')).toBe(true);
});

it('drives navigation and displays a blocked download from the owned relay', async () => {
  const bridge = await live();
  bridge.push(jsonBytes({type:'tabs',tabs:[{id:'tab-1',title:'Example',url:'https://example.test/'}],activeId:'tab-1',canGoBack:true,canGoForward:false,loading:false}));
  const address = await screen.findByRole('textbox', {name:'Address'});
  fireEvent.change(address, {target:{value:'https://example.org/'}});
  fireEvent.submit(address.closest('form')!);
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId:'s1',browserId:'browser-1',action:{type:'navigate',url:'https://example.org/'}}));
  fireEvent.click(screen.getByRole('button',{name:'Back'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId:'s1',browserId:'browser-1',action:{type:'back'}}));
  bridge.push(jsonBytes({type:'notice',kind:'download',count:1}));
  expect(await screen.findByText(/download/i)).toBeTruthy();
  bridge.push(jsonBytes({type:'tabs',tabs:[{id:'tab-1',title:'Example',url:'https://example.test/'},{id:'tab-2',title:'Other',url:'https://example.org/'}],activeId:'tab-1',canGoBack:true,canGoForward:false,loading:false}));
  fireEvent.click(await screen.findByText('Other'));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId:'s1',browserId:'browser-1',action:{type:'activateTab',id:'tab-2'}}));
  fireEvent.click(screen.getByRole('button',{name:'Reload'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId:'s1',browserId:'browser-1',action:{type:'reload'}}));
  bridge.push(jsonBytes({type:'dialog',kind:'prompt',message:'Question',defaultPrompt:''}));
  const dialog = await screen.findByRole('alertdialog',{name:'Page asks for text'});
  fireEvent.change(within(dialog).getByLabelText('Your answer'),{target:{value:'answer'}});
  fireEvent.click(within(dialog).getByRole('button',{name:'OK'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId:'s1',browserId:'browser-1',action:{type:'answerDialog',accept:true,text:'answer'}}));
  bridge.push(jsonBytes({type:'dialogClosed'}));
  await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it('confirms an external address before handing it to the device', async () => {
  const bridge = relayBridge(), open = vi.fn();
  render(<HostBrowserPanel sessionId="s1" onOpenOnDevice={open}/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type:'tabs',tabs:[{id:'a',title:'Site',url:'https://example.org/a'}],activeId:'a',canGoBack:false,canGoForward:false,loading:false}));
  fireEvent.click(await screen.findByRole('button',{name:'Open on this device'}));
  const confirm = screen.getByRole('alertdialog',{name:'Open example.org on this device?'});
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole('button',{name:'Open'}));
  expect(open).toHaveBeenCalledWith({kind:'external',host:'example.org',url:'https://example.org/a'});
});

const chromeFound = {id: 'chrome-9222', browser: 'chrome', name: 'Google Chrome'};
const firefoxFound = {id: 'firefox-6000', browser: 'firefox', name: 'Firefox'};
const tabs = (...ids: string[]) => jsonBytes({type: 'tabs', tabs: ids.map(id => ({id, title: `Tab ${id}`, url: `https://example.test/${id}`})), activeId: ids[0], canGoBack: false, canGoForward: false, loading: false});
/** Opens the chooser from a managed session that is starting; the managed browser it stops answers its pull with a closing message. */
async function chooser(found: unknown[]) {
  const bridge = relayBridge('browser-1', {host_browser_discover: {schemaVersion: 1, browsers: found}});
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  fireEvent.click(screen.getByRole('button', {name: 'Attach to your browser'}));
  bridge.push(jsonBytes({type: 'closed', reason: 'Stopped'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toHaveLength(1));
  return bridge;
}

/** Picks Chrome in the chooser, acknowledges the warning and attaches. */
async function attachChrome() {
  fireEvent.click(await screen.findByRole('radio', {name: /Google Chrome/}));
  fireEvent.click(screen.getByRole('checkbox', {name: 'I understand what attaching exposes'}));
  fireEvent.click(screen.getByRole('button', {name: 'Attach'}));
}

/** A panel in which Chrome was picked from the chooser and attached to: its attach is the second start. */
async function attachedPanel() {
  const bridge = relayBridge('browser-1', {host_browser_discover: {schemaVersion: 1, browsers: [chromeFound]}});
  const view = render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  fireEvent.click(screen.getByRole('button', {name: 'Attach to your browser'}));
  bridge.push(jsonBytes({type: 'closed', reason: 'Stopped'}));
  await attachChrome();
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  return {bridge, view};
}

it.each([[chromeFound, 'chrome'], [firefoxFound, 'firefox']])('attaches to the browser the user picked, after the warning is acknowledged: %o', async (found, kind) => {
  const bridge = await chooser([found]);
  expect(bridge.calls('host_browser_discover')).toEqual([{sessionId: 's1'}]);
  expect(await screen.findByRole('radio', {name: new RegExp(found.name)})).toBeTruthy();
  const attach = screen.getByRole('button', {name: 'Attach'});
  expect(attach.hasAttribute('disabled')).toBe(true);
  fireEvent.click(attach);
  expect(bridge.calls('host_browser_start')).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox', {name: 'I understand what attaching exposes'}));
  fireEvent.click(attach);
  await vi.waitFor(() => expect(bridge.calls('host_browser_start')).toHaveLength(2));
  expect(bridge.calls('host_browser_start')[1]).toMatchObject({sessionId: 's1', attach: {id: found.id, kind, acknowledged: true}});
  expect(screen.queryByRole('radio')).toBeNull();
});

it('shows the wait for the host, the browser\'s own tabs without a way to close them, and detaches without touching the browser', async () => {
  const bridge = await chooser([chromeFound, firefoxFound]);
  await attachChrome();
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(jsonBytes({type: 'state', state: 'awaitingApproval', capabilities: {attached: true}}));
  await vi.waitFor(() => expect(state()).toBe('Waiting for approval in the browser'));
  expect(screen.getByText(/click Allow in the "Allow remote debugging" dialog/)).toBeTruthy();
  await vi.waitFor(() => expect(bridge.pulls()).toBe(3));
  bridge.push(jsonBytes({type: 'state', state: 'running', capabilities: {attached: true}}));
  bridge.push(tabs('a', 'b'));
  fireEvent.click(await screen.findByText('Tab b'));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId: 's1', browserId: 'browser-1', action: {type: 'activateTab', id: 'b'}}));
  fireEvent.click(screen.getByRole('button', {name: 'New tab'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId: 's1', browserId: 'browser-1', action: {type: 'newTab'}}));
  expect(screen.queryByRole('button', {name: /Close tab/})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Detach'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toHaveLength(2));
  expect(bridge.calls('host_browser_navigate').map(call => call.action)).not.toContainEqual(expect.objectContaining({type: 'closeTab'}));
  expect(await screen.findByText('Detached. Your browser and its tabs were left as they were.')).toBeTruthy();
  // Attaching again goes through the chooser and its acknowledgement; nothing restarts by itself.
  expect(screen.queryByRole('button', {name: 'Start again'})).toBeNull();
  expect(bridge.calls('host_browser_start')).toHaveLength(2);
});

it('names why an attach ended and offers the chooser again instead of starting it again', async () => {
  const bridge = await chooser([chromeFound]);
  await attachChrome();
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(jsonBytes({type: 'closed', reason: 'AttachRefused'}));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Refused on the host. Nothing was connected.');
  fireEvent.click(screen.getByRole('button', {name: 'Attach to your browser'}));
  expect(await screen.findByRole('radio', {name: /Google Chrome/})).toBeTruthy();
  expect(screen.getByRole('button', {name: 'Attach'}).hasAttribute('disabled')).toBe(true);
});

it.each([
  ['BrowserEndpointUnreachable', 'The browser stopped answering on the host. It may have quit; start it again with remote debugging on, then pick it again.'],
  ['BrowserEndpointInvalid', 'Something other than the browser answered on its debugging port, so nothing was connected. Check that remote debugging is still on, then pick it again.'],
])('says %s in its own words, not as a refusal on the host', async (reason, text) => {
  const bridge = await chooser([chromeFound]);
  await attachChrome();
  await vi.waitFor(() => expect(bridge.pulls()).toBe(2));
  bridge.push(jsonBytes({type: 'closed', reason}));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', text);
});

it('explains how to launch a debuggable browser when none is found, with copy buttons, and keeps the blank session', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', {...navigator, clipboard: {writeText}});
  const bridge = await chooser([]);
  expect(await screen.findByText('No browser on this host accepts a connection yet.')).toBeTruthy();
  expect(screen.queryByRole('button', {name: 'Attach'})).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: 'Copy the Chrome command'}));
  expect(writeText).toHaveBeenLastCalledWith('google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.config/lazysh-chrome"');
  fireEvent.click(screen.getByRole('button', {name: 'Copy the chrome://inspect address'}));
  expect(writeText).toHaveBeenLastCalledWith('chrome://inspect/#remote-debugging');
  fireEvent.click(screen.getByRole('button', {name: 'Copy the Firefox command'}));
  expect(writeText).toHaveBeenLastCalledWith('firefox --remote-debugging-port=9222');
  fireEvent.click(screen.getByRole('button', {name: 'Open a blank session instead'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_start')).toHaveLength(2));
  expect(bridge.calls('host_browser_start')[1]).not.toHaveProperty('attach');
  await act(async () => { await uiI18n.changeLanguage('pt-BR'); });
  expect(screen.getByRole('button', {name: 'Anexar ao seu navegador'})).toBeTruthy();
});

it('says so when the host cannot be asked for browsers', async () => {
  const bridge = relayBridge();
  render(<HostBrowserPanel sessionId="s1"/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  vi.mocked(invoke).mockImplementation(async command => { if (command === 'host_browser_discover') throw new Error('nope'); return undefined; });
  fireEvent.click(screen.getByRole('button', {name: 'Attach to your browser'}));
  expect(await screen.findByText(/Could not look for browsers on the host\./)).toBeTruthy();
  expect(screen.queryByRole('button', {name: 'Attach'})).toBeNull();
});

it('never re-attaches by itself after the relay released an attached browser while hidden', async () => {
  const {bridge, view} = await attachedPanel();
  view.rerender(<HostBrowserPanel sessionId="s1" visible={false}/>);
  bridge.push(jsonBytes({type: 'closed', reason: 'IdleReleased'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_stop')).toHaveLength(2));
  view.rerender(<HostBrowserPanel sessionId="s1" visible/>);
  await settle();
  expect(bridge.calls('host_browser_start')).toHaveLength(2);
  expect(screen.getByRole('button', {name: 'Attach to your browser'})).toBeTruthy();
});

it('never attaches again on a link, a failed navigation or Try again: each attach raises a dialog on the host', async () => {
  const {bridge, view} = await attachedPanel();
  bridge.push(jsonBytes({type: 'state', state: 'running', capabilities: {attached: true}}));
  bridge.push(jsonBytes({type: 'loadFailed', reason: 'Refused', url: 'http://127.0.0.1:9/'}));
  // Try again loads the address in the browser that is attached, it does not connect a second time.
  fireEvent.click(await screen.findByRole('button', {name: 'Try again'}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toContainEqual({sessionId: 's1', browserId: 'browser-1', action: {type: 'navigate', url: 'http://127.0.0.1:9/'}}));
  expect(bridge.calls('host_browser_start')).toHaveLength(2);
  // The attach ends (the user refused it); a link opened in the host browser meanwhile must not ask again.
  bridge.push(jsonBytes({type: 'closed', reason: 'AttachRefused'}));
  await screen.findByRole('alert');
  view.rerender(<HostBrowserPanel sessionId="s1" open={{url: 'https://example.com/next', id: 7}}/>);
  await settle();
  expect(bridge.calls('host_browser_start')).toHaveLength(2);
});

it('starts on the address it was given, and without one on no address at all', async () => {
  const bridge = relayBridge();
  const view = render(<HostBrowserPanel sessionId="s1" open={{url: 'http://localhost:3000/app', id: 1}}/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  expect(bridge.calls('host_browser_start')).toEqual([{sessionId: 's1', viewport: {width: 390, height: 700, scale: 1}, url: 'http://localhost:3000/app'}]);
  // The same request again changes nothing; a newer one loads its page in the browser that runs, without starting another.
  view.rerender(<HostBrowserPanel sessionId="s1" open={{url: 'http://localhost:3000/app', id: 1}}/>);
  view.rerender(<HostBrowserPanel sessionId="s1" open={{url: 'https://example.com/next', id: 2}}/>);
  await vi.waitFor(() => expect(bridge.calls('host_browser_navigate')).toEqual([{sessionId: 's1', browserId: 'browser-1', action: {type: 'navigate', url: 'https://example.com/next'}}]));
  expect(bridge.calls('host_browser_start')).toHaveLength(1);
});

it('starts the browser again on the page asked for when none is running', async () => {
  const bridge = relayBridge();
  const view = render(<HostBrowserPanel sessionId="s1" open={{url: 'https://example.com/first', id: 1}}/>);
  await vi.waitFor(() => expect(bridge.pulls()).toBe(1));
  bridge.push(jsonBytes({type: 'closed', reason: 'BrowserExited'}));
  await vi.waitFor(() => expect(state()).toBe(t('hostBrowserClosed')));
  view.rerender(<HostBrowserPanel sessionId="s1" open={{url: 'https://example.com/again', id: 2}}/>);
  await vi.waitFor(() => expect(bridge.calls('host_browser_start')).toHaveLength(2));
  expect(bridge.calls('host_browser_start')[1]).toMatchObject({url: 'https://example.com/again'});
  expect(bridge.calls('host_browser_navigate')).toEqual([]);
});

it('takes a stale load failure away when the user goes back, forward or to another tab', async () => {
  const bridge = await live();
  bridge.push(jsonBytes({type:'tabs',tabs:[{id:'a',title:'A',url:'https://a.test/'}],activeId:'a',canGoBack:true,canGoForward:false,loading:false}));
  bridge.push(jsonBytes({type: 'loadFailed', reason: 'Refused', url: 'http://127.0.0.1:9/'}));
  expect(await screen.findByRole('alert')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button',{name:'Back'}));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

it('says nothing is open instead of showing a silent blank page, until a page is', async () => {
  const bridge = await live();
  expect(screen.getByText(t('hostBrowserEmpty'))).toBeTruthy();
  bridge.push(jsonBytes({type: 'page', title: 'Docs', url: 'https://example.com/'}));
  await vi.waitFor(() => expect(screen.queryByText(t('hostBrowserEmpty'))).toBeNull());
});

it('names why a page did not load, shows its address as text, and starts again on that address when asked', async () => {
  const bridge = await live();
  bridge.push(jsonBytes({type: 'loadFailed', reason: 'Refused', url: 'http://127.0.0.1:9/<b>x</b>'}));
  const card = await screen.findByRole('alert');
  expect(within(card).getByText(t('hostBrowserLoadRefused'))).toBeTruthy();
  expect(within(card).getByText('http://127.0.0.1:9/<b>x</b>')).toBeTruthy();
  expect(card.querySelector('b')).toBeNull();
  fireEvent.click(within(card).getByRole('button', {name: t('hostBrowserRetry')}));
  await vi.waitFor(() => expect(bridge.calls('host_browser_start')).toHaveLength(2));
  expect(bridge.calls('host_browser_start')[1]).toMatchObject({url: 'http://127.0.0.1:9/<b>x</b>'});
  expect(screen.queryByRole('alert')).toBeNull();
});

it('takes the failure away when the page finishes loading after all', async () => {
  const bridge = await live();
  bridge.push(jsonBytes({type: 'loadFailed', reason: 'TimedOut', url: 'https://slow.test/'}));
  expect(await screen.findByText(t('hostBrowserLoadTimedOut'))).toBeTruthy();
  await vi.waitFor(() => expect(bridge.pulls()).toBeGreaterThanOrEqual(4));
  bridge.push(jsonBytes({type: 'loaded'}));
  await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
