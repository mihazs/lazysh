// @vitest-environment jsdom
import { StrictMode, useState } from "react";
import {uiI18n,useUi} from "./i18n/core";
import {LocalUiError,uiErrorText,type UiErrorCause} from "./i18n/localError";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {prepareClipboardPlatform} from "./deviceClipboard";
import TerminalPane, { terminalWebUrl } from "./TerminalPane";
import * as preferenceStore from "./preferences";
import { defaults, getPreferences, savePreferences, toolbarKeyLabel } from "./preferences";
import type { LiveSession } from "./terminal";
import type {TerminalAdapter} from "./terminalAdapter";
import {XtermTerminalAdapter} from "./xtermTerminalAdapter";
import {openNativeTerminalAdapter} from "./nativeTerminalAdapter";
import {handBackToXterm} from "./nativeHandback";
import {onHostBrowserOpenRequest} from "./hostBrowser/openRequest";
import {createHeadlessCore} from "./xterm/nativeCoreHeadless";
import {accessSnapshot,acknowledgeAccessReady,applyAccessStatus} from './access';
import {setGestureInsets,unknownInsets} from './gestureInsets';
import {draftKey,readDraft,saveDraft} from './agentDrafts';
import {tmuxChatSnapshot} from './test/tmuxChat';
const mocks = vi.hoisted(() => ({write: vi.fn(), writeSequence:vi.fn(), resize: vi.fn(), fit:vi.fn(), propose:vi.fn(), zellijNavigate: vi.fn(), invoke: vi.fn(), openWebUrl: vi.fn(), inspectAuthUrl: vi.fn(), openAuthUrl: vi.fn(), clipboardIsAndroid:vi.fn(),clipboardRead:vi.fn(),clipboardCancel:vi.fn(), link: undefined as undefined | ((event: MouseEvent, uri: string) => void), menu: undefined as undefined | ((uri: string, at: {x: number; y: number; pointer: 'mouse' | 'touch'}) => void)}));
const reader = vi.hoisted(() => ({ios: false, listen: vi.fn()}));
vi.mock('./isIosApp', () => ({isIosApp: () => reader.ios}));
vi.mock('@tauri-apps/api/event', async importOriginal => ({...await importOriginal<typeof import('@tauri-apps/api/event')>(), listen: reader.listen}));
vi.mock("@tauri-apps/api/core", async importOriginal => ({...await importOriginal<typeof import("@tauri-apps/api/core")>(), invoke:mocks.invoke}));
vi.mock("./bridge", () => ({api: mocks}));
vi.mock("@xterm/addon-fit", () => ({FitAddon: class {fit() {mocks.fit();} proposeDimensions(){return mocks.propose();} dispose() {}}}));
vi.mock("./xterm/links", () => ({installTerminalLinks: (_terminal: unknown, open: (uri: string) => void, _paths: unknown, menu: typeof mocks.menu) => {mocks.link = (_event, uri) => open(uri); mocks.menu = menu; return {dispose() {}};}}));
const adapters = new WeakMap<object, XtermTerminalAdapter>();
/** The real xterm backend over a mock terminal, one per terminal like a session's adapter. */
function adapterOf(mock: unknown) {
  let adapter = adapters.get(mock as object);
  if (!adapter) adapters.set(mock as object, adapter = new XtermTerminalAdapter(mock as never));
  return adapter;
}
let osc: (data: string) => boolean;
let terminal: ReturnType<typeof createMockTerminal>;
function createMockTerminal() {
  return {_core: {coreService: {onUserInput: (_listener:()=>void) => ({dispose() {}})}}, options: {}, modes:{mouseTrackingMode:'none'}, rows:24, hasSelection: vi.fn(() => false), clearSelection: vi.fn(), loadAddon: vi.fn(), parser: {registerOscHandler: vi.fn((code: number, handler: typeof osc) => {if (code === 52) osc = handler; return {dispose() {}};})}, attachCustomKeyEventHandler: vi.fn(), open: vi.fn(), onData: (_callback: (data:string)=>void) => ({dispose() {}}), onResize: (_listener:(size:{cols:number;rows:number})=>void) => ({dispose() {}}), onRender: (_listener:()=>void) => ({dispose() {}}), onScroll: (_listener:()=>void) => ({dispose() {}}), onSelectionChange: (_listener:()=>void) => ({dispose() {}}), onTitleChange: (_listener:(title:string)=>void) => ({dispose() {}}), onBell: (_listener:()=>void) => ({dispose() {}}), onWriteParsed: (_listener:()=>void) => ({dispose() {}}), focus: vi.fn(), blur: vi.fn(), paste: vi.fn(), getSelection: () => "selected", buffer: {onBufferChange: (_listener:()=>void) => ({dispose() {}}), active: {length: 2, getLine: (index: number) => ({translateToString: () => ["hello", "world"][index]})}}, scrollToLine: vi.fn(), scrollToBottom: vi.fn(), select: vi.fn()};
}
/** The same session over another terminal and its adapter. */
function withTerminal(session: LiveSession, mock: unknown): LiveSession {
  return {...session, terminal: mock, adapter: adapterOf(mock)} as unknown as LiveSession;
}
function access(locked=false) {
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked,
    generation:String(BigInt(accessSnapshot().status?.generation??'0')+1n),...(locked?{}:{nonce:'a'.repeat(64)})});
}
beforeEach(() => {
  access();
  vi.clearAllMocks(); mocks.invoke.mockReset();
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    pointerId: number; pointerType: string; isPrimary:boolean;
    constructor(type: string, options: MouseEventInit & {pointerId?: number; pointerType?: string; isPrimary?:boolean} = {}) {super(type, options); this.pointerId = options.pointerId ?? 1; this.pointerType = options.pointerType ?? "touch"; this.isPrimary=options.isPrimary??true;}
  });
  mocks.write.mockResolvedValue(undefined); mocks.writeSequence.mockResolvedValue(undefined); mocks.resize.mockResolvedValue(undefined);
  mocks.propose.mockReturnValue({cols:80,rows:24});
  mocks.openWebUrl.mockResolvedValue(undefined);
  mocks.zellijNavigate.mockResolvedValue(undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {callback(); return 1;});
  Object.defineProperty(navigator, "clipboard", {value: {writeText: vi.fn().mockResolvedValue(undefined), readText: vi.fn().mockResolvedValue("paste me")}, configurable: true});
  savePreferences({...defaults});
  terminal = createMockTerminal();
});
afterEach(async () => {cleanup(); await uiI18n.changeLanguage("en"); vi.useRealTimers(); vi.unstubAllGlobals();});
function mount(props: {hostBrowserOffered?: boolean} = {}) {
  return render(<TerminalPane session={{id: "ssh", name: "Host", connected: true, terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={vi.fn()} {...props} />);
}
it('asks for a program\'s clipboard write in the slot another view gives it while this pane is hidden', async () => {
  const slot = document.body.appendChild(document.createElement('div'));
  render(<TerminalPane session={{id: 'ssh', name: 'Host', connected: true, terminal, adapter: adapterOf(terminal)} as unknown as LiveSession} active={false} consentTarget={slot} reportError={vi.fn()} />);
  act(() => {osc('c;aGVsbG8=');});
  fireEvent.click(await within(slot).findByRole('button', {name: 'Allow this copy'}));
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hello');
  expect(slot.childElementCount).toBe(0);
  slot.remove();
});
it('mirrors a native session\'s rows for a screen reader while that preference is on, and declares accessibility only then',async()=>{
  // The shell answers the pane's surface commands.
  mocks.invoke.mockResolvedValue({});
  savePreferences({...defaults,screenReader:true});
  const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:3}));
  await adapter.write!(new TextEncoder().encode('$ uptime'));
  const view=render(<TerminalPane session={{id:'native',name:'Host',connected:true,adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
  const canvas=view.container.querySelector('.terminal-canvas')!;
  const rows=()=>[...canvas.querySelectorAll('[role=list] [role=listitem]')].map(item=>item.textContent);
  await waitFor(()=>expect(rows()).toEqual(['$ uptime','','']));
  expect(canvas.querySelector('[role=log]')).toBeTruthy();
  expect(adapter.capabilities.accessibility).toBe(true);
  act(()=>savePreferences({...getPreferences(),screenReader:false}));
  expect(rows()).toEqual([]);
  expect(canvas.querySelector('[role=log]')).toBeNull();
  expect(adapter.capabilities.accessibility).toBe(false);
  view.unmount();
  await adapter.dispose();
});
it.each([['Linux desktop', 'Mozilla/5.0 (X11; Linux x86_64)', false], ['Android app', 'Mozilla/5.0 (Linux; Android 14)', true]])('enables the xterm accessibility tree when the %s requests accessibility', async (_platform, agent, talkBack) => {
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  vi.stubGlobal('isTauri', true);
  mocks.invoke.mockImplementation(async command => command === 'screen_reader_active' ? true : undefined);
  try {
    const view = mount();
    await waitFor(() => expect(terminal.options).toHaveProperty('screenReaderMode', true));
    expect(getPreferences().screenReader).toBe(false);
    // Only TalkBack gets the live-region trim and the explore-by-touch rows.
    expect(view.container.querySelector('.terminal-canvas')!.hasAttribute('data-talkback')).toBe(talkBack);
    view.unmount();
  } finally {
    userAgent.mockRestore();
  }
});
/** An open native session on `agent`, mirrored or not, whose platform reader the test turns on and off. */
async function withReaderPane(agent: string, check: (view: ReturnType<typeof render>, reader: {active: boolean}) => Promise<void>) {
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  vi.stubGlobal('isTauri', true);
  const reader = {active: false};
  mocks.invoke.mockImplementation(async command => command === 'screen_reader_active' ? reader.active : {});
  const adapter = await openNativeTerminalAdapter(createHeadlessCore({rows: 3}));
  try {
    await adapter.write!(new TextEncoder().encode('$ uptime'));
    const view = render(<TerminalPane session={{id: 'reader', name: 'Host', connected: true, adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('screen_reader_active'));
    expect(view.queryByRole('log')).toBeNull();
    await check(view, reader);
    view.unmount();
  } finally {
    userAgent.mockRestore();
    await adapter.dispose();
  }
}
it('mirrors an open native session once the user returns with a screen reader turned on', () =>
  withReaderPane('Mozilla/5.0 (Linux; Android 14)', async (view, reader) => {
    reader.active = true;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(view.getByRole('log')).toBeTruthy());
    expect(view.getByText('$ uptime')).toBeTruthy();
    reader.active = false;
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(view.queryByRole('log')).toBeNull());
  }));
it('mirrors an open native session when a desktop reader is turned on with the app in front', () =>
  withReaderPane('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', async (view, reader) => {
    // Cmd+F5 fires neither focus nor visibilitychange.
    reader.active = true;
    await waitFor(() => expect(view.getByRole('log')).toBeTruthy(), {timeout: 4000});
    expect(view.getByText('$ uptime')).toBeTruthy();
  }));
it('exposes existing native rows when VoiceOver turns on and removes them when it turns off', async () => {
  reader.ios = true;
  let changed: ((event: {payload: boolean}) => void) | undefined;
  const unlisten = vi.fn();
  reader.listen.mockImplementation(async (_event, handler) => { changed = handler; return unlisten; });
  mocks.invoke.mockImplementation(async command => command === 'screen_reader_active' ? false : {});
  const adapter = await openNativeTerminalAdapter(createHeadlessCore({rows: 3}));
  const session = {id: 'voice-over', name: 'Host', connected: true, adapter} as unknown as LiveSession;
  try {
    await adapter.write!(new TextEncoder().encode('$ uptime'));
    const view = render(<TerminalPane session={session} active reportError={vi.fn()} />);
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('screen_reader_active'));
    expect(view.queryByRole('log')).toBeNull();
    act(() => changed?.({payload: true}));
    await waitFor(() => expect(view.getByRole('log')).toBeTruthy());
    expect(view.getByText('$ uptime')).toBeTruthy();
    act(() => changed?.({payload: false}));
    expect(view.queryByRole('log')).toBeNull();
    view.unmount();
    await waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
  } finally {
    reader.ios = false;
    reader.listen.mockReset();
    await adapter.dispose();
  }
});

describe('toolbar keys on a native session (#2493)',()=>{
  const keys = ['esc','tab','enter','backspace','left','up','down','right','Home','End','PageUp','PageDown','Insert','Delete','F1','F5','F12','c','|'] as const;
  const modifiers = [undefined,'ctrl','meta','shift'] as const;
  const arrows = {left: uiI18n.t('terminalArrowLeft'), up: uiI18n.t('terminalArrowUp'), down: uiI18n.t('terminalArrowDown'), right: uiI18n.t('terminalArrowRight')};
  const buttonName = (modifier: string) => modifier === 'meta' ? 'Alt' : modifier === 'shift' ? 'Shift' : modifier;

  /** What each toolbar key writes to the transport, alone and under each virtual modifier, for the engine the pane is mounted over. */
  async function written(engine: 'xterm' | 'native') {
    mocks.invoke.mockResolvedValue({});
    savePreferences({...defaults, toolbar: ['ctrl','meta','shift', ...keys]});
    const adapter = engine === 'native' ? await openNativeTerminalAdapter(createHeadlessCore({rows: 4, columns: 20, feed: true})) : adapterOf(terminal);
    const view = render(<TerminalPane session={{id: 'ssh', name: 'Host', connected: true, terminal, adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
    const out: Record<string, string[]> = {};
    for (const modifier of modifiers) for (const key of keys) {
      mocks.write.mockClear();
      if (modifier) {
        const button = screen.getByRole('button', {name: buttonName(modifier)}) as HTMLButtonElement;
        expect(button.disabled, `${modifier} is usable on ${engine}`).toBe(false);
        fireEvent.click(button);
      }
      fireEvent.click(screen.getByRole('button', {name: arrows[key as keyof typeof arrows] ?? toolbarKeyLabel(key)}));
      out[`${modifier ?? 'plain'}+${key}`] = mocks.write.mock.calls.map(call => call[1] as string);
    }
    view.unmount();
    return out;
  }

  it('writes the same bytes for every toolbar key alone and under Ctrl, Alt and Shift as the xterm.js pane does', async () => {
    const reference = await written('xterm');
    cleanup(); terminal = createMockTerminal();
    const native = await written('native');
    expect(native).toEqual(reference);
    expect(Object.values(reference).filter(bytes => bytes.length === 0).length, 'every key writes something').toBe(0);
  }, 60_000);

  it.each([['ctrl', '\x01'], ['Alt', '\x1ba']])(
    'lets an earlier Android IME commit consume sticky %s before toolbar Enter',
    async (label, expected) => {
      mocks.invoke.mockResolvedValue({});
      savePreferences({...defaults, toolbar: ['ctrl', 'meta', 'enter']});
      const core = createHeadlessCore({rows: 4, columns: 20, feed: true});
      const adapter = await openNativeTerminalAdapter(core);
      let afterInput: (() => Promise<void>) | undefined;
      adapter.afterSurfaceInput = action => { afterInput = action; return true; };
      render(<TerminalPane session={{id: 'ssh', name: 'Host', connected: true, adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', {name: label}));
      await act(async () => { await afterInput?.(); });
      fireEvent.click(screen.getByRole('button', {name: toolbarKeyLabel('enter')}));
      expect(mocks.write).not.toHaveBeenCalled();
      await act(async () => {
        adapter.sendInput('a', 'ime');
        await vi.waitFor(() => expect(core.inputs.map(({data}) => data)).toEqual([expected]));
        await afterInput?.();
      });
      expect(mocks.write).toHaveBeenCalledWith('ssh', '\r');
    },
  );

  it('applies a sticky Ctrl to the next character the soft keyboard types, once', async () => {
    mocks.invoke.mockResolvedValue({});
    savePreferences({...defaults, toolbar: ['ctrl']});
    const core = createHeadlessCore({rows: 4, columns: 20, feed: true});
    const adapter = await openNativeTerminalAdapter(core);
    render(<TerminalPane session={{id: 'ssh', name: 'Host', connected: true, terminal, adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', {name: 'ctrl'}));
    adapter.sendInput('c', 'ime');
    adapter.sendInput('c', 'ime');
    adapter.paste('c');
    await waitFor(() => expect(core.inputs.map(({data}) => data)).toEqual(['\x03', 'c', 'c']));
  });

  it('runs saved chords and long-press alternatives once, and pastes a snippet straight into a native terminal', async () => {
    mocks.invoke.mockResolvedValue({});
    savePreferences({...defaults,toolbar:['enter'],toolbarAlternates:{enter:{action:'custom',keys:'Escape'}},
      chords:[{label:'Interrupt process',keys:'Ctrl+C'}],snippets:[{label:'Open project',text:'cd project'}]});
    const core = createHeadlessCore({rows:4,columns:20,feed:true});
    const adapter = await openNativeTerminalAdapter(core);
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,adapter} as unknown as LiveSession} active reportError={vi.fn()} />);

    pressMore('Interrupt process');
    const enter = screen.getByRole('button',{name:'enter'});
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(enter,{pointerId:1,pointerType:'touch',button:0});
      act(()=>vi.advanceTimersByTime(550));
      fireEvent.contextMenu(enter);
      fireEvent.pointerUp(enter,{pointerId:1,pointerType:'touch'});
      fireEvent.click(enter,{detail:1});
    } finally { vi.useRealTimers(); }
    expect(mocks.writeSequence.mock.calls.map(call=>call[1])).toEqual([['\x03'],['\x1b']]);
    expect(mocks.write).not.toHaveBeenCalled();

    pressMore('Open project');
    await waitFor(()=>expect(core.inputs.map(({data})=>data)).toEqual(['cd project']));
    expect(screen.queryByRole('textbox',{name:'Compose text'})).toBeNull();
  });
});
describe('a skipped keyboard edit on a native session (#2489)',()=>{
  const spies:{mockRestore():void}[]=[];
  async function skipped() {
    mocks.invoke.mockResolvedValue(undefined);
    spies.push(vi.spyOn(document,'hasFocus').mockReturnValue(true));
    const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:4,columns:20,feed:true}));
    const session={id:'native',name:'Host',connected:true,adapter} as unknown as LiveSession;
    const view=render(<TerminalPane session={session} active reportError={vi.fn()} />);
    await act(async()=>{adapter.editRefused({text:'caf',truncated:false});});
    expect(screen.getByText('Keyboard edit skipped · Review').closest('details')!.querySelector('pre')!.textContent).toBe('caf');
    return {view,session};
  }
  afterEach(()=>{spies.splice(0).forEach(spy=>spy.mockRestore());});
  it('is offered for review and leaves when dismissed',async()=>{
    await skipped();
    fireEvent.click(screen.getByText('Dismiss'));
    expect(screen.queryByText('Keyboard edit skipped · Review')).toBeNull();
  });
  it.each(['hidden','inactive','disconnect','lock'] as const)('drops the local text at the %s boundary',async boundary=>{
    const {view,session}=await skipped();
    if(boundary==='hidden'){spies.push(vi.spyOn(document,'hidden','get').mockReturnValue(true));fireEvent(document,new Event('visibilitychange'));}
    else if(boundary==='lock')act(()=>access(true));
    else view.rerender(<TerminalPane session={boundary==='disconnect'?{...session,connected:false}:session} active={boundary!=='inactive'} reportError={vi.fn()} />);
    expect(screen.queryByText('Keyboard edit skipped · Review')).toBeNull();
  });
});
describe('selection on a native session',()=>{
  async function nativePane(output:string) {
    mocks.invoke.mockResolvedValue({});
    const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:4,columns:20,feed:true}));
    await adapter.write!(new TextEncoder().encode(output));
    const props = {session: {id:'native',name:'Host',connected:true,adapter} as unknown as LiveSession, active: true, reportError: vi.fn()};
    const view=render(<TerminalPane {...props} />);
    const canvas=view.container.querySelector<HTMLElement>('.terminal-canvas')!;
    // 20 columns of 10px and 4 rows of 10px.
    canvas.getBoundingClientRect=()=>({left:0,top:0,width:200,height:40,right:200,bottom:40,x:0,y:0,toJSON(){}});
    await act(async()=>{});
    return {adapter,canvas,view,props};
  }
  const touch=(canvas:HTMLElement,type:string,x:number,y:number)=>canvas.dispatchEvent(Object.assign(new Event(type,{bubbles:true,cancelable:true}),{touches:type==='touchend'?[]:[{clientX:x,clientY:y}],changedTouches:[{clientX:x,clientY:y}]}));

  /** A long press on "world" in the first row. */
  async function selectWorld(canvas:HTMLElement,adapter:Awaited<ReturnType<typeof nativePane>>['adapter']) {
    touch(canvas,'touchstart',72,5);
    await act(async()=>{await vi.advanceTimersByTimeAsync(700);});
    touch(canvas,'touchend',72,5);
    await act(async()=>{await vi.advanceTimersByTimeAsync(20);});
    expect(adapter.selectedText()).toBe('world');
  }

  it('selects the word under a long press, offers handles and Copy, copies the core\'s text and clears the selection',async()=>{
    vi.useFakeTimers({shouldAdvanceTime:true});
    const {adapter,canvas}=await nativePane('hello world');
    await selectWorld(canvas,adapter);
    expect(screen.getByLabelText('Selection start handle')).toBeTruthy();
    expect(screen.getByLabelText('Selection end handle')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('toolbar',{name:'Selection actions'})).getByRole('button',{name:'Copy'}));
    await waitFor(()=>expect(navigator.clipboard.writeText).toHaveBeenCalledWith('world'));
    expect(adapter.hasSelection()).toBe(false);
    vi.useRealTimers();
  });

  it('starts a fresh touch selection after copying the previous one',async()=>{
    vi.useFakeTimers({shouldAdvanceTime:true});
    try {
      const {adapter,canvas}=await nativePane('hello world\r\nsecond row');
      const hold=async(x:number,y:number)=>{
        const pointer=(type:string)=>canvas.dispatchEvent(Object.assign(
          new MouseEvent(type,{clientX:x,clientY:y,bubbles:true,cancelable:true}),{pointerType:'touch',pointerId:1},
        ));
        await act(async()=>{
          pointer('pointerdown');
          touch(canvas,'touchstart',x,y);
          await vi.advanceTimersByTimeAsync(700);
          pointer('pointerup');
          touch(canvas,'touchend',x,y);
        });
      };
      await hold(72,5);
      expect(adapter.selectedText()).toBe('world');
      fireEvent.click(within(screen.getByRole('toolbar',{name:'Selection actions'})).getByRole('button',{name:'Copy'}));
      expect(adapter.hasSelection()).toBe(false);
      await hold(15,15);
      expect(adapter.selectedText()).toBe('second');
    } finally { vi.useRealTimers(); }
  });

  it('selects the whole buffer, history included, and copies the visible screen, from the selection actions',async()=>{
    vi.useFakeTimers({shouldAdvanceTime:true});
    const {adapter,canvas}=await nativePane(Array.from({length:8},(_,i)=>`line ${i}`).join('\r\n'));
    // The first row of the live screen is row 4; its word "line" is under the finger.
    touch(canvas,'touchstart',15,5);
    await act(async()=>{await vi.advanceTimersByTimeAsync(700);});
    touch(canvas,'touchend',15,5);
    await act(async()=>{await vi.advanceTimersByTimeAsync(20);});
    const actions=within(screen.getByRole('toolbar',{name:'Selection actions'}));
    fireEvent.click(actions.getByRole('button',{name:'Select all'}));
    await act(async()=>{await vi.advanceTimersByTimeAsync(20);});
    expect(adapter.selectedText().split('\n').filter(Boolean)).toEqual(Array.from({length:8},(_,i)=>`line ${i}`));
    fireEvent.click(actions.getByRole('button',{name:'Copy screen'}));
    await waitFor(()=>expect(navigator.clipboard.writeText).toHaveBeenCalledWith(['line 4','line 5','line 6','line 7'].join('\n')));
    vi.useRealTimers();
  });

  it.each(['active', 'unmounted', 'locked then unlocked', 'reconnected'] as const)('starts native screen Copy on the click and checks ownership when %s', async state => {
    vi.useFakeTimers({shouldAdvanceTime:true});
    const {adapter,canvas,view,props} = await nativePane('hello world');
    try {
      await selectWorld(canvas,adapter);
      let answer!: (value: string) => void;
      vi.spyOn(adapter,'copyScreenText').mockReturnValue(new Promise(resolve => { answer = resolve; }));
      class DeferredClipboardItem {
        constructor(readonly data: Record<string, Promise<Blob>>) {}
      }
      vi.stubGlobal('ClipboardItem',DeferredClipboardItem);
      const received = vi.fn();
      const write = vi.fn(async ([item]: DeferredClipboardItem[]) => {
        const blob = await item.data['text/plain'];
        await new Promise<void>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => { received(reader.result); resolve(); };
          reader.onerror = () => reject(reader.error);
          reader.readAsText(blob);
        });
      });
      Object.defineProperty(navigator.clipboard,'write',{value:write});
      const toolbar = screen.getByRole('toolbar',{name:'Selection actions'});
      fireEvent.click(within(toolbar).getByRole('button',{name:'Copy screen'}));
      expect(write).toHaveBeenCalledTimes(1);
      expect(received).not.toHaveBeenCalled();
      if (state === 'unmounted') view.unmount();
      if (state === 'locked then unlocked') act(() => { access(true); access(); });
      if (state === 'reconnected') {
        view.rerender(<TerminalPane {...props} session={{...props.session, connected:false}} />);
        view.rerender(<TerminalPane {...props} />);
      }
      await act(async () => {
        answer('exact viewport\nsecond line');
        const completion = write.mock.results[0].value;
        if (state === 'active') await completion;
        else await expect(completion).rejects.toMatchObject({name: 'AbortError'});
      });
      if (state === 'active') expect(received).toHaveBeenCalledExactlyOnceWith('exact viewport\nsecond line');
      else expect(received).not.toHaveBeenCalled();
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      await adapter.dispose();
      vi.useRealTimers();
    }
  });

  it('extends the selection through the core when a handle is dragged', async()=>{
    vi.useFakeTimers({shouldAdvanceTime:true});
    const {adapter,canvas}=await nativePane('hello world');
    await selectWorld(canvas,adapter);
    const start=screen.getByLabelText('Selection start handle');
    fireEvent.pointerDown(start,{pointerId:7,pointerType:'touch',button:0,clientX:0,clientY:0});
    fireEvent.pointerMove(start,{pointerId:7,pointerType:'touch',clientX:-80,clientY:0});
    fireEvent.pointerUp(start,{pointerId:7,pointerType:'touch'});
    await act(async()=>{await vi.advanceTimersByTimeAsync(20);});
    expect(adapter.selectedText()).toBe('hello world');
    vi.useRealTimers();
  });
});
describe('the composer on a native session',()=>{
  async function composeOnNative(draft:string,bracketed=false,reportError=vi.fn()) {
    mocks.invoke.mockResolvedValue({});
    const core=createHeadlessCore({rows:4,columns:20,feed:true});
    const adapter=await openNativeTerminalAdapter(core);
    if (bracketed) await adapter.write!(new TextEncoder().encode('\x1b[?2004h'));
    render(<TerminalPane session={{id:'native',name:'Host',connected:true,adapter} as unknown as LiveSession} active reportError={reportError} />);
    fireEvent.click(screen.getByRole('button',{name:'Compose'}));
    fireEvent.change(screen.getByRole('textbox',{name:'Compose text'}),{target:{value:draft}});
    return core;
  }

  it('Send pastes the draft, presses Enter after it, and clears the composer',async()=>{
    const core=await composeOnNative('ls -l',true);
    fireEvent.click(screen.getByRole('button',{name:/Send/}));
    await waitFor(()=>expect(screen.queryByRole('textbox',{name:'Compose text'})).toBeNull());
    expect(core.inputs.map(({data})=>data)).toEqual(['\x1b[200~ls -l\x1b[201~','\r']);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('keeps a draft the core would refuse as too large, and sends no Enter',async()=>{
    const reportError=vi.fn(),draft='好'.repeat(22_000);
    const core=await composeOnNative(draft,false,reportError);
    fireEvent.click(screen.getByRole('button',{name:/Send/}));
    await waitFor(()=>expect(reportError).toHaveBeenCalledWith(new LocalUiError('terminalPasteLimit')));
    await act(async()=>{});
    expect((screen.getByRole('textbox',{name:'Compose text'}) as HTMLTextAreaElement).value).toBe(draft);
    expect(core.inputs).toEqual([]);
  });

  it('Insert pastes the draft without Enter and clears the composer',async()=>{
    const core=await composeOnNative('ls -l');
    fireEvent.click(screen.getByRole('button',{name:/Insert/}));
    await waitFor(()=>expect(screen.queryByRole('textbox',{name:'Compose text'})).toBeNull());
    expect(core.inputs.map(({data})=>data)).toEqual(['ls -l']);
  });
});

it('shows and hides the Android keyboard from the toolbar key of a native session',async()=>{
  const userAgent=vi.spyOn(navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 (Linux; Android 14)');
  vi.stubGlobal('isTauri',true);
  vi.stubGlobal('matchMedia',(query:string)=>({matches:query==='(pointer: coarse)',addEventListener(){},removeEventListener(){}}));
  let visible=false;
  // The surface takes the keyboard up with its focus, as the Android view does; the app asks for it to go.
  mocks.invoke.mockImplementation(async(command,args)=>{
    if(command==='native_terminal_surface_focus')visible=args.focused&&args.keyboard;
    if(command!=='soft_keyboard')return {};
    if(args.action==='hide')visible=false;
    return args.action==='status'?visible:null;
  });
  savePreferences({...defaults,toolbar:['keyboard']});
  const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:4,columns:20}));
  try {
    const view=render(<TerminalPane session={{id:'native',name:'Host',connected:true,adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
    const key=screen.getByRole('button',{name:'Toggle keyboard'});
    const press=()=>act(async()=>{fireEvent.click(key);});
    // Android resizes the web view as its keyboard moves, which is when the pane reads its state again.
    const settle=()=>act(async()=>{window.dispatchEvent(new Event('resize'));});
    await act(async()=>{adapter.blur();});
    await settle();
    expect(key.getAttribute('aria-pressed')).toBe('false');
    await press(); await settle();
    expect(visible).toBe(true);
    expect(key.getAttribute('aria-pressed')).toBe('true');
    await press(); await settle();
    expect(visible).toBe(false);
    expect(key.getAttribute('aria-pressed')).toBe('false');
    view.unmount();
  } finally {
    userAgent.mockRestore();
    await adapter.dispose();
  }
});

describe('a native session whose surface the shell cannot place',()=>{
  /** A pane on a native session over the stand-in core, in a container that has a box, with a shell that refuses every surface command. */
  async function refusedSurface() {
    vi.spyOn(Element.prototype,'getBoundingClientRect').mockReturnValue({x:0,y:0,left:0,top:0,right:300,bottom:100,width:300,height:100,toJSON:()=>({})});
    mocks.invoke.mockRejectedValue('no surface host');
    const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:3}));
    const leaveNative=vi.fn().mockResolvedValue(true),reportError=vi.fn();
    const view=render(<TerminalPane session={{id:'native',name:'Host',connected:true,adapter,leaveNative} as unknown as LiveSession} active reportError={reportError} />);
    return {adapter,leaveNative,reportError,view};
  }
  afterEach(()=>vi.restoreAllMocks());

  it('moves the session to xterm.js with the shell\'s reason, which the device records',async()=>{
    acknowledgeAccessReady(accessSnapshot().epoch);
    const {adapter,leaveNative,reportError,view}=await refusedSurface();
    await waitFor(()=>expect(leaveNative).toHaveBeenCalledWith('no surface host'));
    expect(reportError).toHaveBeenCalledWith('no surface host');
    view.unmount();
    await adapter.dispose();
  });

  it('reports nothing when the placement on its way finds the core released for xterm.js',async()=>{
    acknowledgeAccessReady(accessSnapshot().epoch);
    vi.spyOn(Element.prototype,'getBoundingClientRect').mockReturnValue({x:0,y:0,left:0,top:0,right:300,bottom:100,width:300,height:100,toJSON:()=>({})});
    vi.stubGlobal('__TAURI_INTERNALS__',{transformCallback:()=>1,unregisterCallback:()=>{}});
    let refuse:(()=>void)|undefined,released=false;
    mocks.invoke.mockImplementation((command:string)=>{
      if(command==='native_terminal_surface_place')return new Promise((_,reject)=>{refuse=()=>reject('The session has no native core to draw');});
      if(command==='terminal_core_release'){released=true;refuse!();return new Promise(resolve=>setTimeout(()=>resolve(null),20));}
      return Promise.resolve();
    });
    const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:3}));
    const reportError=vi.fn();
    const session={id:'native',name:'Host',connected:true,adapter} as unknown as LiveSession;
    const view=render(<TerminalPane session={session} active reportError={reportError} />);
    await waitFor(()=>expect(refuse).toBeDefined());
    // Any terminal stands in for xterm.js: the core answers no snapshot, so nothing is written to it.
    const next=await openNativeTerminalAdapter(createHeadlessCore({rows:3}));
    await act(async()=>{
      await handBackToXterm(session,{onEvent:()=>{},createXterm:async()=>next});
    });
    expect(released).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
    view.unmount();
    await Promise.all([adapter.dispose(),next.dispose()]);
    vi.unstubAllGlobals();
  });

  it('keeps the session where it is when the app is locked, which refuses the shell\'s commands without the engine failing',async()=>{
    access(true);
    const {adapter,leaveNative,reportError,view}=await refusedSurface();
    await waitFor(()=>expect(reportError).toHaveBeenCalledWith('no surface host'));
    expect(leaveNative).not.toHaveBeenCalled();
    view.unmount();
    await adapter.dispose();
  });
});
it('sizes the toolbar keys from the saved key height and follows a change without remounting',()=>{
  savePreferences({...defaults});
  mount();
  const keys=screen.getByLabelText('Terminal keys');
  const height=()=>keys.style.getPropertyValue('--terminal-key-height');
  expect(height()).toBe('32px');
  act(()=>savePreferences({...getPreferences(),toolbarKeyHeight:48}));
  expect(screen.getByLabelText('Terminal keys')).toBe(keys);
  expect(height()).toBe('48px');
  act(()=>savePreferences({...getPreferences(),toolbarKeyHeight:undefined}));
  expect(height()).toBe('32px');
});
/** A window of the given width class; every other media query is false. */
function stubWindow(phone:boolean) {
  vi.stubGlobal('matchMedia',(query:string)=>({matches:phone&&query==='(max-width: 600px)',media:query,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}));
}
describe('bottom menu',()=>{
  it('remembers a hidden toolbar on a phone for the next session, and a desktop window does not',()=>{
    stubWindow(true);
    const first=mount();
    fireEvent.click(screen.getByRole('button',{name:'Hide terminal keys'}));
    expect(screen.queryByLabelText('Terminal keys')).toBeNull();
    expect(getPreferences().toolbarHidden).toBe(true);
    first.unmount();
    const second=mount();
    expect(screen.queryByLabelText('Terminal keys')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Show terminal keys'}));
    expect(screen.getByLabelText('Terminal keys')).toBeTruthy();
    expect(getPreferences().toolbarHidden).toBe(false);
    second.unmount();
    savePreferences({...defaults});stubWindow(false);
    mount();
    fireEvent.click(screen.getByRole('button',{name:'Hide terminal keys'}));
    expect(screen.queryByLabelText('Terminal keys')).toBeNull();
    expect(getPreferences().toolbarHidden).toBeUndefined();
  });
  it.each(["resolves", "rejects"] as const)("honors both phone toolbar taps when the first write %s", async outcome => {
    stubWindow(true);
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const save = savePreferences;
    const mock = vi.spyOn(preferenceStore, "savePreferences")
      .mockImplementationOnce(value => first.promise.then(() => save(value)))
      .mockImplementationOnce(value => second.promise.then(() => save(value)));
    try {
      mount();
      fireEvent.click(screen.getByRole("button", {name: "Hide terminal keys"}));
      const nextTap = screen.getByRole("button", {name: /terminal keys/});
      expect(nextTap.getAttribute("aria-label")).toBe("Show terminal keys");
      fireEvent.click(nextTap);
      expect(screen.getByLabelText("Terminal keys")).toBeTruthy();
      await act(async () => {
        if (outcome === "resolves") first.resolve();
        else first.reject(new Error("first write rejected"));
      });
      expect(screen.getByLabelText("Terminal keys")).toBeTruthy();
      await act(async () => second.resolve());
      expect(getPreferences().toolbarHidden).toBe(false);
      act(() => save({...getPreferences(), toolbarHidden: true}));
      expect(screen.queryByLabelText("Terminal keys")).toBeNull();
    } finally {
      mock.mockRestore();
    }
  });
  it('offers the menu as a visible button in screen-reader mode, and its toolbar and composer actions drive the pane',()=>{
    stubWindow(true);
    savePreferences({...defaults,screenReader:true});
    mount();
    fireEvent.click(screen.getByRole('button',{name:'Open bottom menu'}));
    fireEvent.click(screen.getByRole('button',{name:'Show composer'}));
    expect(screen.getByRole('textbox',{name:/./})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Open bottom menu'}));
    fireEvent.click(screen.getByRole('button',{name:'Hide toolbar'}));
    expect(screen.queryByLabelText('Terminal keys')).toBeNull();
    expect(screen.getByRole('button',{name:'Hide composer',hidden:true})).toBeTruthy();
  });
  it('closes on Android Back before anything else, and the menu button reflects it',()=>{
    stubWindow(true);
    savePreferences({...defaults,screenReader:true});
    const onBackChange=vi.fn();
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={vi.fn()} onBackChange={onBackChange} />);
    expect(onBackChange).toHaveBeenLastCalledWith('ssh',null);
    const button=screen.getByRole('button',{name:'Open bottom menu'});
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const back=onBackChange.mock.lastCall?.[1] as ()=>boolean;
    act(()=>{expect(back()).toBe(true);});
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(onBackChange).toHaveBeenLastCalledWith('ssh',null);
  });
  /** #1380, #1435: a bottom menu opened by its visible action is closed by Back, which never leaves the app. */
  it('is closed by Android Back from the moment it opens, every time, and the scrim a system Back lands on does not close it',()=>{
    stubWindow(true);
    act(()=>setGestureInsets({left:32,right:32,bottom:48,mandatoryBottom:48,navigation:'gesture'}));
    const onBackChange=vi.fn();
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={vi.fn()} onBackChange={onBackChange} />);
    const state=()=>document.querySelector('.bottom-menu')?.getAttribute('data-open');
    const handler=()=>onBackChange.mock.lastCall?.[1] as (()=>boolean)|null;
    for(let cycle=0;cycle<100;cycle++){
      expect(handler(),`cycle ${cycle}: nothing to close, so Back is left to the system`).toBeNull();
      fireEvent.click(screen.getByRole('button',{name:'Open bottom menu'}));
      // The handler exists in the same commit that opens the menu: no moment where Back would leave the app.
      expect(state()).toBe('true');
      expect(handler(),`cycle ${cycle}`).toBeTypeOf('function');
      const scrim=document.querySelector('.bottom-menu-scrim')!;
      fireEvent.pointerDown(scrim);fireEvent.pointerCancel(scrim);
      expect(state()).toBe('true');
      act(()=>{expect(handler()!()).toBe(true);});
      expect(state()).toBe('false');
    }
    act(()=>setGestureInsets(unknownInsets));
  });
  describe('as a two-finger swipe from anywhere on the terminal',()=>{
    const swipeTwoUp=(canvas:HTMLElement)=>{
      fireEvent.pointerDown(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:300});
      fireEvent.pointerDown(canvas,{pointerId:2,pointerType:'touch',clientX:200,clientY:300});
      fireEvent.pointerMove(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:200});
      fireEvent.pointerMove(canvas,{pointerId:2,pointerType:'touch',clientX:200,clientY:200});
      fireEvent.pointerUp(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:200});
      fireEvent.pointerUp(canvas,{pointerId:2,pointerType:'touch',clientX:200,clientY:200});
    };
    const bind=(action:'bottomMenu'|'agentView')=>savePreferences({...defaults,pinchZoom:false,gestures:{...defaults.gestures,up:action}});
    const menu=()=>document.querySelector('.bottom-menu');
    it('opens the bottom menu on a phone, and not on a desktop window',()=>{
      stubWindow(true);bind('bottomMenu');
      mount();
      expect(menu()?.getAttribute('data-open')).toBe('false');
      swipeTwoUp(screen.getByLabelText('Terminal for Host'));
      expect(menu()?.getAttribute('data-open')).toBe('true');
      cleanup();
      stubWindow(false);
      mount();
      swipeTwoUp(screen.getByLabelText('Terminal for Host'));
      expect(menu()).toBeNull();
    });
    it('asks the app to switch between the terminal and the Agent view',()=>{
      stubWindow(true);bind('agentView');
      const action=vi.fn();window.addEventListener('lazysh-terminal-action',action);
      try{
        mount();
        swipeTwoUp(screen.getByLabelText('Terminal for Host'));
        expect(action.mock.calls.map(([event])=>(event as CustomEvent).detail)).toEqual([{sessionId:'ssh',action:'agentView'}]);
        expect(mocks.write).not.toHaveBeenCalled();
      }finally{window.removeEventListener('lazysh-terminal-action',action);}
    });
    it('keeps the typing and selection guard of the edge swipes',()=>{
      stubWindow(true);bind('bottomMenu');
      mount();
      const canvas=screen.getByLabelText('Terminal for Host');
      act(()=>{document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'a',bubbles:true}));});
      swipeTwoUp(canvas);
      expect(menu()?.getAttribute('data-open')).toBe('false');
      terminal.hasSelection.mockReturnValue(true);
      swipeTwoUp(canvas);
      expect(menu()?.getAttribute('data-open')).toBe('false');
    });
  });
  it('has no menu on a desktop window or for a session that ended',()=>{
    stubWindow(false);
    savePreferences({...defaults,screenReader:true});
    const {container,unmount}=mount();
    expect(container.querySelector('.bottom-menu')).toBeNull();
    unmount();
    stubWindow(true);
    const ended=render(<TerminalPane session={{id:'ssh',name:'Host',connected:false,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={vi.fn()} />);
    expect(ended.container.querySelector('.bottom-menu')).toBeNull();
    expect(screen.queryByRole('button',{name:'Open bottom menu'})).toBeNull();
  });
});
it.each(['write','resize'] as const)('keeps structured native and localized %s failures readable',async operation=>{
  let receive!:(data:string)=>void, resized!:(size:{cols:number;rows:number})=>void;
  terminal.onData=listener=>{receive=listener;return{dispose(){}};};
  terminal.onResize=(listener:(size:{cols:number;rows:number})=>void)=>{resized=listener;return{dispose(){}};};
  const reportError=vi.fn();
  render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={reportError} />);
  for(const cause of [{kind:'transport_error',message:'Owned transport unavailable'},new LocalUiError('hostToolsClosed')]) {
    mocks[operation].mockRejectedValueOnce(cause);
    await act(async()=>{if(operation==='write')receive('reply');else resized({cols:80,rows:24});});
    expect(reportError).toHaveBeenLastCalledWith(cause instanceof LocalUiError?cause:cause.message);
  }
});
function mountInputOwner(initial = "") {
  const element=document.createElement('div'), textarea=document.createElement('textarea');
  textarea.value=initial;
  element.append(textarea); Object.assign(terminal,{element,textarea});
  let mark!:()=>void, receive!:(data:string)=>void;
  terminal._core.coreService.onUserInput=(listener:()=>void)=>{mark=listener;return{dispose(){}};};
  terminal.onData=listener=>{receive=listener;return{dispose(){}};};
  terminal.focus.mockImplementation(()=>textarea.focus());
  const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
  const reportError=vi.fn();
  const view=render(<TerminalPane session={session} active reportError={reportError} />);
  const emit=(data:string,user=true)=>{if(user)mark();receive(data);};
  return {textarea,session,view,emit,reportError};
}
/** Find, Copy and the saved snippets and chords sit on toolbar pages after the keys; every page is in the document, so a press needs no slide. */
function pressMore(name:string){fireEvent.click(screen.getByRole('button',{name}));}
function installCompositionHelper(){Object.assign(terminal._core,{_compositionHelper:{_isComposing:false,_isSendingComposition:false,_compositionView:document.createElement('span')}});}
function skipLocalCorrection(textarea:HTMLTextAreaElement){act(()=>{
  textarea.value='local correction';textarea.setSelectionRange(16,16);
  textarea.dispatchEvent(new InputEvent('input',{data:'local correction',inputType:'insertReplacementText',bubbles:true}));
});}
it('preserves physical and toolbar Shift+Enter without submitting an ordinary Enter',()=>{
  savePreferences({...defaults,toolbar:['shift','enter']});
  const owner=mountInputOwner();owner.textarea.focus();
  const handle=terminal.attachCustomKeyEventHandler.mock.calls[0][0] as (event:KeyboardEvent)=>boolean;
  const event=new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,cancelable:true});
  expect(handle(event)).toBe(false);
  expect(event.defaultPrevented).toBe(true);
  expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\x1b[13;2u']);
  expect(handle(new KeyboardEvent('keyup',{key:'Enter',shiftKey:true}))).toBe(true);
  expect(handle(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,isComposing:true}))).toBe(true);
  expect(handle(new KeyboardEvent('keydown',{key:'Enter'}))).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Shift'}));
  fireEvent.click(screen.getByRole('button',{name:'enter'}));
  expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\x1b[13;2u','\x1b[13;2u']);
});
it.each([[undefined,2],[false,0]] as const)('returns toolbar keys and chord buttons to the live screen unless scrollOnUserInput is %s',(scrollOnUserInput,follows)=>{
  savePreferences({...defaults,toolbar:['enter'],chords:[{label:'Confirm',keys:'Enter'}]});
  mount();
  Object.assign(terminal.options,{scrollOnUserInput});
  fireEvent.click(screen.getByRole('button',{name:'enter'}));
  pressMore('Confirm');
  expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\r']);
  expect(mocks.writeSequence.mock.calls.map(call=>call[1])).toEqual([['\r']]);
  expect(terminal.scrollToBottom).toHaveBeenCalledTimes(follows);
});
it('applies one-shot Shift to keyless keyboard Enter without rewriting paste or terminal replies',()=>{
  const owner=mountInputOwner();owner.textarea.focus();
  fireEvent.click(screen.getByRole('button',{name:'Shift'}));
  for(const data of ['\r','\n']) {
    fireEvent.input(owner.textarea,{data,inputType:'insertLineBreak'});
    act(()=>owner.emit(data));
  }
  fireEvent.paste(owner.textarea);
  owner.emit('\n');
  owner.emit('\r',false);
  expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\x1b[13;2u','\n','\n','\r']);
  expect(screen.getByRole('button',{name:'Shift'}).getAttribute('aria-pressed')).toBe('false');
});
it('consumes one-shot toolbar Shift after a named key and a literal keyboard key',()=>{
  const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
  try {
    const owner=mountInputOwner();const shift=screen.getByRole('button',{name:'Shift'});
    fireEvent.click(shift);fireEvent.click(screen.getByRole('button',{name:'Arrow left'}));
    expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[1;2D');expect(shift.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button',{name:'Arrow right'}));expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[C');
    fireEvent.click(shift);fireEvent.input(owner.textarea,{data:'a',inputType:'insertText'});act(()=>owner.emit('a'));
    expect(mocks.write).toHaveBeenLastCalledWith('ssh','a');expect(shift.getAttribute('aria-pressed')).toBe('false');
  } finally {focused.mockRestore();}
});
it.each(['unapplied','composing'] as const)('disarms Shift locally while %s IME text is outstanding',mode=>{
  const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
  installCompositionHelper();
  try {
    const owner=mountInputOwner(mode==='unapplied'?'previous':'');Object.assign(terminal,{input:(data:string)=>owner.emit(data)});
    const shift=screen.getByRole('button',{name:'Shift'});fireEvent.click(shift);
    if(mode==='composing')fireEvent.compositionStart(owner.textarea);
    else act(()=>{owner.textarea.value='previous';owner.textarea.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertReplacementText',bubbles:true,cancelable:true}));});
    act(()=>{owner.textarea.value='local correction';owner.textarea.setSelectionRange(16,16);if(mode==='unapplied')fireEvent.input(owner.textarea,{data:'local correction',inputType:'insertReplacementText'});});
    if(mode==='unapplied')expect(screen.getByText('Keyboard edit skipped · Review')).toBeDefined();
    terminal.focus.mockClear();const currentShift=screen.getByRole('button',{name:'Shift'});expect(currentShift).toHaveProperty('disabled',false);fireEvent.click(currentShift);
    expect(screen.getByRole('button',{name:'Shift'}).getAttribute('aria-pressed')).toBe('false');expect(mocks.write).not.toHaveBeenCalled();expect(terminal.focus).not.toHaveBeenCalled();
    if(mode==='unapplied'){expect(screen.getByText('Keyboard edit skipped · Review')).toBeDefined();expect(owner.textarea.readOnly).toBe(false);}
    else expect(owner.textarea.value).toBe('local correction');
  } finally {focused.mockRestore();}
});
it('arms toolbar modifiers without restarting the focused keyboard editor',()=>{
  savePreferences({...defaults,toolbar:['ctrl','shift']});
  const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
  installCompositionHelper();
  try {
    const owner=mountInputOwner();owner.textarea.focus();
    Object.assign(terminal,{input:(data:string)=>owner.emit(data)});
    const native=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'readOnly')!;
    const readOnlyWrites:boolean[]=[],boundaries:string[]=[];
    Object.defineProperty(owner.textarea,'readOnly',{configurable:true,get(){return native.get!.call(this);},set(value:boolean){readOnlyWrites.push(value);native.set!.call(this,value);}});
    for(const name of ['blur','focus'])owner.textarea.addEventListener(name,()=>boundaries.push(name));
    act(()=>{owner.textarea.value='ls ';fireEvent.input(owner.textarea,{data:'ls ',inputType:'insertText'});});
    fireEvent.click(screen.getByRole('button',{name:'Shift'}));
    expect(screen.getByRole('button',{name:'Shift'}).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button',{name:'ctrl'}));
    expect(document.activeElement).toBe(owner.textarea);
    expect(boundaries).toEqual([]);
    expect(readOnlyWrites.every(value=>!value)).toBe(true);
    expect(owner.textarea.value).toBe('');
    act(()=>{owner.textarea.value='c';fireEvent.input(owner.textarea,{data:'c',inputType:'insertText'});});
    expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['ls ','\x03']);
  } finally {focused.mockRestore();}
});
it('still revokes an unfocused keyboard editor when a toolbar modifier is armed',()=>{
  savePreferences({...defaults,toolbar:['ctrl']});
  const documentFocus=vi.spyOn(document,'hasFocus').mockReturnValue(false);
  installCompositionHelper();
  try {
    const owner=mountInputOwner();owner.textarea.focus();owner.textarea.value='stale';
    Object.assign(terminal,{input:(data:string)=>owner.emit(data)});
    fireEvent.click(screen.getByRole('button',{name:'ctrl'}));
    expect([owner.textarea.readOnly,owner.textarea.value]).toEqual([true,'']);
    documentFocus.mockReturnValue(true);
    fireEvent.click(owner.textarea);owner.textarea.focus();
    expect(owner.textarea.readOnly).toBe(false);
    act(()=>{owner.textarea.value='c';fireEvent.input(owner.textarea,{data:'c',inputType:'insertText'});});
    expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\x03']);
  } finally {documentFocus.mockRestore();}
});

function dpadFixture(initial="") {
  vi.useFakeTimers();savePreferences({...defaults,toolbar:['dpad','ctrl','meta','shift']});
  return {...mountInputOwner(initial),...dpadControls()};
}
function dpadControls() {
  fireEvent.click(screen.getByRole('button',{name:'dpad'}));
  const pad=screen.getByRole('group',{name:'Terminal D-pad'});
  pad.setPointerCapture=vi.fn();
  const arrow=(direction:string)=>within(pad).getByRole('button',{name:`D-pad ${direction}`,hidden:true});
  const point={pointerId:41,pointerType:'touch',button:0,clientX:100,clientY:100};
  const down=()=>fireEvent.pointerDown(arrow('up'),point);
  const move=(x:number,y:number)=>fireEvent.pointerMove(pad,{...point,clientX:x,clientY:y});
  const up=()=>fireEvent.pointerUp(pad,point);
  const advance=(milliseconds:number)=>act(()=>vi.advanceTimersByTime(milliseconds));
  const bytes=()=>mocks.write.mock.calls.map(call=>call[1]);
  return {pad,arrow,point,down,move,up,advance,bytes};
}
describe('expanded D-pad pointer ownership',()=>{
  async function mountNativeDpad(toolbar:typeof defaults.toolbar) {
    mocks.invoke.mockResolvedValue({});
    savePreferences({...defaults,toolbar});
    const adapter=await openNativeTerminalAdapter(createHeadlessCore({rows:4,columns:20,feed:true}));
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
    return adapter;
  }

  it('drops deferred repeats from earlier holds, even when panning back to the same direction',async()=>{
    const adapter=await mountNativeDpad(['dpad']);
    const deferred:(()=>Promise<void>)[]=[];
    adapter.afterSurfaceInput=action=>{deferred.push(action);return true;};

    vi.useFakeTimers();
    try {
      const pad=dpadControls();
      pad.down();
      pad.advance(400);
      pad.move(100,140);
      pad.advance(80);
      pad.move(100,100);
      pad.move(100,65);
      pad.advance(80);
      expect(deferred).toHaveLength(3);
      await act(async()=>{for(const action of deferred.splice(0))await action();});
      expect(pad.bytes()).toEqual(['\x1b[A']);
      const [, , repeatCurrent] = mocks.write.mock.lastCall!;
      expect(repeatCurrent()).toBe(true);

      pad.advance(80);
      expect(deferred).toHaveLength(1);
      pad.up();
      expect(repeatCurrent()).toBe(false);
      await act(async()=>{await deferred[0]();});
      expect(pad.bytes()).toEqual(['\x1b[A']);
    } finally {vi.useRealTimers();}
  });

  it('repeats a shifted native D-pad hold and resets the modifier on release',async()=>{
    await mountNativeDpad(['dpad','shift']);
    vi.useFakeTimers();
    try {
      const pad=dpadControls();
      fireEvent.click(screen.getByRole('button',{name:'Shift'}));
      pad.down();pad.advance(480);pad.move(-24,0);pad.advance(160);pad.up();
      fireEvent.click(pad.arrow('up'),{detail:1});
      pad.advance(800);
      const shifted = ['\x1b[1;2A','\x1b[1;2A','\x1b[1;2D','\x1b[1;2D'];
      expect(pad.bytes()).toEqual(shifted);
      fireEvent.click(pad.arrow('right'),{detail:0});
      expect(pad.bytes()).toEqual([...shifted,'\x1b[C']);
    } finally { vi.useRealTimers(); }
  });

  function touchStart(target:Element,count=1) {
    const event=new Event('touchstart',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'touches',{value:Array.from({length:count},(_,identifier)=>({identifier}))});
    fireEvent(target,event);return event;
  }
  it('consumes only an admitted direction touchstart and retires its listener on teardown',()=>{
    const owner=dpadFixture(),arrow=owner.arrow('up');
    expect(touchStart(arrow).defaultPrevented).toBe(false);
    owner.down();expect(touchStart(arrow).defaultPrevented).toBe(true);
    expect(touchStart(screen.getByRole('button',{name:'D-pad left corner'})).defaultPrevented).toBe(false);
    expect(touchStart(owner.textarea).defaultPrevented).toBe(false);
    owner.advance(400);expect(owner.bytes()).toEqual(['\x1b[A']);
    owner.up();expect(touchStart(arrow).defaultPrevented).toBe(false);
    fireEvent.click(arrow,{detail:0});expect(owner.bytes()).toEqual(['\x1b[A','\x1b[A']);
    owner.down();owner.view.unmount();expect(touchStart(arrow).defaultPrevented).toBe(false);
    owner.advance(800);expect(owner.bytes()).toEqual(['\x1b[A','\x1b[A']);
  });
  it.each(['multitouch','disabled','reader','inactive','disconnected','revoked','stale'] as const)('leaves %s touchstarts to the browser without broad suppression',boundary=>{
    const owner=dpadFixture(),arrow=owner.arrow('up');owner.down();
    if(boundary==='disabled')(arrow as HTMLButtonElement).disabled=true;
    if(boundary==='reader')act(()=>savePreferences({...getPreferences(),screenReader:true}));
    if(boundary==='inactive')owner.view.rerender(<TerminalPane session={owner.session} active={false} reportError={owner.reportError}/>);
    if(boundary==='disconnected')owner.view.rerender(<TerminalPane session={{...owner.session,connected:false}} active reportError={owner.reportError}/>);
    if(boundary==='revoked')act(()=>access(true));
    if(boundary==='stale')owner.view.rerender(<TerminalPane session={{...owner.session,id:'other'}} active reportError={owner.reportError}/>);
    expect(touchStart(arrow,boundary==='multitouch'?2:1).defaultPrevented).toBe(false);
    expect(owner.bytes()).toEqual([]);
  });

  it('sends one tap, preserves accessible activation and modifiers without arrow toggles',()=>{
    const pad=dpadFixture();pad.down();pad.advance(399);expect(pad.bytes()).toEqual([]);pad.up();
    fireEvent.click(pad.arrow('up'),{detail:1});expect(pad.bytes()).toEqual(['\x1b[A']);
    fireEvent.click(screen.getByRole('button',{name:'Shift'}));
    fireEvent.click(pad.arrow('right'),{detail:0});expect(pad.bytes()).toEqual(['\x1b[A','\x1b[1;2C']);
    expect(pad.arrow('right').hasAttribute('aria-pressed')).toBe(false);
    fireEvent.click(screen.getByRole('button',{name:'D-pad left corner'}));expect(pad.bytes().at(-1)).toBe('\x03');
  });
  it('keeps Shift for one held D-pad pan and retires it at release',()=>{
    const pad=dpadFixture();const shift=screen.getByRole('button',{name:'Shift'});fireEvent.click(shift);
    pad.down();pad.advance(480);expect(shift.getAttribute('aria-pressed')).toBe('false');pad.move(-24,0);pad.advance(160);
    expect(pad.bytes()).toEqual(['\x1b[1;2A','\x1b[1;2A','\x1b[1;2D','\x1b[1;2D']);pad.up();
    fireEvent.click(pad.arrow('right'));expect(pad.bytes().at(-1)).toBe('\x1b[C');
  });
  it('preserves a corner touch click when its implicit pointer capture ends',()=>{
    const pad=dpadFixture(),corner=screen.getByRole('button',{name:'D-pad left corner'});
    fireEvent.pointerDown(corner,pad.point);fireEvent.pointerUp(corner,pad.point);
    fireEvent.lostPointerCapture(corner,pad.point);fireEvent.click(corner,{detail:1});
    expect(pad.bytes()).toEqual(['\x03']);
  });
  it('paces held arrows and direction changes independently of move event volume, pausing in the dead zone',()=>{
    const pad=dpadFixture();pad.down();pad.advance(399);expect(pad.bytes()).toEqual([]);
    pad.advance(1);expect(pad.bytes()).toEqual(['\x1b[A']);pad.advance(160);
    expect(pad.bytes()).toEqual(Array(3).fill('\x1b[A'));
    for(let x=120;x<150;x++)pad.move(x,101);
    expect(pad.bytes()).toHaveLength(3);pad.advance(79);expect(pad.bytes()).toHaveLength(3);pad.advance(1);
    expect(pad.bytes().at(-1)).toBe('\x1b[C');
    pad.move(100,100);pad.advance(800);expect(pad.bytes()).toHaveLength(4);
    pad.move(101,140);pad.advance(80);expect(pad.bytes().at(-1)).toBe('\x1b[B');
    pad.up();fireEvent.click(pad.arrow('down'),{detail:1});pad.advance(1000);expect(pad.bytes()).toHaveLength(5);
  });
  it('does not turn a pan without a delivered move event into an arrow tap',()=>{
    const pad=dpadFixture();pad.down();fireEvent.pointerUp(pad.pad,{...pad.point,clientX:150});
    fireEvent.click(pad.arrow('up'),{detail:1});pad.advance(1000);expect(pad.bytes()).toEqual([]);
  });
  it.each(['pending','repeating'] as const)('cancels every %s gesture at each input boundary',phase=>{
    // Each boundary starts with a fresh lease and gesture; no canceled timer may resume.
    for(const boundary of ['cancel','capture','blur','hidden','lock','inactive','disconnect','session','terminal','close','compose','keys','modal','dispose']){
      const pad=dpadFixture();pad.down();if(phase==='repeating')pad.advance(400);
      const sent=pad.bytes().length;let hidden:ReturnType<typeof vi.spyOn>|undefined,dialog:HTMLElement|undefined;
      if(boundary==='cancel')fireEvent.pointerCancel(pad.pad,pad.point);
      if(boundary==='capture')fireEvent.lostPointerCapture(pad.pad,pad.point);
      if(boundary==='blur')fireEvent(window,new Event('blur'));
      if(boundary==='hidden')hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
      if(boundary==='lock')act(()=>access(true));
      if(['inactive','disconnect','session','terminal'].includes(boundary)){
        const session=boundary==='session'?{...pad.session,id:'replacement'}:boundary==='terminal'?withTerminal(pad.session,createMockTerminal()):boundary==='disconnect'?{...pad.session,connected:false}:pad.session;
        pad.view.rerender(<TerminalPane session={session} active={boundary!=='inactive'} reportError={pad.reportError} />);
      }
      if(boundary==='close')fireEvent.click(screen.getByRole('button',{name:'dpad'}));
      if(boundary==='compose')fireEvent.click(screen.getByRole('button',{name:'Compose'}));
      if(boundary==='keys')fireEvent.click(screen.getByRole('button',{name:'Hide terminal keys'}));
      if(boundary==='modal'){dialog=document.createElement('div');dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');document.body.append(dialog);}
      if(boundary==='dispose')pad.view.unmount();
      pad.advance(1000);expect(pad.bytes(),`${phase}/${boundary}`).toHaveLength(sent);
      hidden?.mockRestore();dialog?.remove();
      fireEvent.pointerUp(document,pad.point);
      if(pad.pad.isConnected)fireEvent.click(pad.arrow('up'),{detail:1});
      pad.advance(1000);expect(pad.bytes(),`trailing ${phase}/${boundary}`).toHaveLength(sent);
      cleanup();act(()=>access());mocks.write.mockClear();
    }
  });
  it('switches expanded input tools without losing an unsent draft or sending bytes',()=>{
    const pad=dpadFixture();
    fireEvent.click(screen.getByRole('button',{name:'Compose'}));
    expect(screen.queryByRole('button',{name:'D-pad up'})).toBeNull();
    expect(screen.getByRole('button',{name:'dpad'}).getAttribute('aria-pressed')).toBe('false');
    fireEvent.change(screen.getByLabelText('Compose text'),{target:{value:'Unsent draft'}});
    fireEvent.click(screen.getByRole('button',{name:'dpad'}));
    expect(screen.queryByLabelText('Compose text')).toBeNull();
    expect(screen.getByRole('button',{name:'D-pad up'})).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Compose'}));
    expect((screen.getByLabelText('Compose text') as HTMLTextAreaElement).value).toBe('Unsent draft');
    expect(pad.bytes()).toEqual([]);
  });
  it('keeps the same live input owner across metadata replacement but retires a replaced terminal',()=>{
    const pad=dpadFixture();pad.down();pad.advance(400);
    const renamed={...pad.session,name:'Renamed host'};
    pad.view.rerender(<TerminalPane session={renamed} active reportError={pad.reportError} />);
    pad.move(140,100);pad.advance(80);expect(pad.bytes()).toEqual(['\x1b[A','\x1b[C']);
    pad.view.rerender(<TerminalPane session={withTerminal(renamed,createMockTerminal())} active reportError={pad.reportError} />);
    pad.advance(800);expect(pad.bytes()).toHaveLength(2);pad.up();
    pad.down();pad.advance(800);expect(pad.bytes()).toHaveLength(2);pad.up();
  });
  it('retains the initial hold deadline when panning before it, and permits a fresh gesture after cancellation',()=>{
    const pad=dpadFixture();pad.down();pad.advance(200);pad.move(60,100);pad.advance(199);expect(pad.bytes()).toEqual([]);
    pad.advance(1);expect(pad.bytes()).toEqual(['\x1b[D']);fireEvent(window,new Event('blur'));pad.up();
    pad.down();pad.advance(400);expect(pad.bytes()).toEqual(['\x1b[D','\x1b[A']);pad.up();
  });
  it('falls back to single accessible clicks when pointer capture is unavailable',()=>{
    const pad=dpadFixture();Object.defineProperty(pad.pad,'setPointerCapture',{value:undefined});
    pad.down();pad.advance(1000);expect(pad.bytes()).toEqual([]);pad.up();
    fireEvent.click(pad.arrow('up'),{detail:1});expect(pad.bytes()).toEqual(['\x1b[A']);
  });
  it('flushes the owned IME composition once before repeating named arrows',()=>{
    const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    installCompositionHelper();
    try {
      const pad=dpadFixture();screen.getByLabelText('Terminal for Host').append(pad.textarea.parentElement!);pad.textarea.focus();
      Object.assign(terminal,{input:(data:string)=>pad.emit(data)});
      fireEvent.compositionStart(pad.textarea);
      pad.textarea.value='owned composition';pad.textarea.setSelectionRange(17,17);
      pad.down();pad.advance(400);expect(pad.bytes()).toEqual(['owned composition','\x1b[A']);
      pad.advance(160);pad.up();expect(pad.bytes()).toEqual(['owned composition','\x1b[A','\x1b[A','\x1b[A']);
    } finally {focused.mockRestore();}
  });
  it('keeps the D-pad working after a skipped IME edit without sending it',()=>{
    const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    installCompositionHelper();
    try {
      const pad=dpadFixture('previous');
      skipLocalCorrection(pad.textarea);
      expect(screen.getByText('Keyboard edit skipped · Review')).toBeDefined();
      fireEvent.click(pad.arrow('up'),{detail:0});expect(pad.bytes()).toEqual(['\x1b[A']);
    } finally {focused.mockRestore();}
  });
  it('rejects a secondary finger that arrives before any D-pad-owned pointer',()=>{
    const pad=dpadFixture();fireEvent.pointerDown(document,{...pad.point,pointerId:40});
    fireEvent.pointerDown(pad.arrow('up'),{...pad.point,isPrimary:false});pad.advance(800);
    fireEvent.pointerUp(pad.pad,{...pad.point,isPrimary:false});fireEvent.click(pad.arrow('up'),{detail:1});
    expect(pad.bytes()).toEqual([]);
  });
  it.each(['blur','capture','hidden'] as const)('recovers after %s without requiring an undelivered old release',boundary=>{
    const pad=dpadFixture();pad.down();pad.advance(400);let hidden:ReturnType<typeof vi.spyOn>|undefined;
    if(boundary==='blur')fireEvent(window,new Event('blur'));
    if(boundary==='capture')fireEvent.lostPointerCapture(pad.pad,pad.point);
    if(boundary==='hidden'){hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);fireEvent(document,new Event('visibilitychange'));}
    pad.advance(800);expect(pad.bytes()).toHaveLength(1);hidden?.mockRestore();
    fireEvent.pointerDown(pad.arrow('up'),{...pad.point,pointerId:43,isPrimary:true});pad.advance(400);
    expect(pad.bytes()).toEqual(['\x1b[A','\x1b[A']);fireEvent.pointerUp(pad.pad,{...pad.point,pointerId:43});
  });
  it('does not confuse a different pointer type primary with release of held contacts',()=>{
    const pad=dpadFixture();pad.down();pad.advance(400);
    fireEvent.pointerDown(document,{...pad.point,pointerId:42,pointerType:'mouse',isPrimary:true});
    fireEvent.pointerDown(pad.arrow('up'),{...pad.point,pointerId:43,isPrimary:true});pad.advance(800);
    expect(pad.bytes()).toHaveLength(1);
    fireEvent.pointerUp(document,{...pad.point,pointerId:42,pointerType:'mouse'});fireEvent.pointerUp(document,{...pad.point,pointerId:43});
    pad.down();pad.advance(400);expect(pad.bytes()).toHaveLength(2);pad.up();
  });
  it('uses elapsed hold time across a wall-clock jump',()=>{
    const pad=dpadFixture();pad.down();pad.advance(200);vi.setSystemTime(new Date(Date.now()-60000));
    pad.move(140,100);pad.advance(200);expect(pad.bytes()).toEqual(['\x1b[C']);pad.up();
  });
  it('blocks rearming after another pointer until all involved pointers end',()=>{
    const pad=dpadFixture();pad.down();pad.advance(400);
    fireEvent.pointerDown(document,{...pad.point,pointerId:42,isPrimary:false});pad.advance(800);expect(pad.bytes()).toHaveLength(1);
    pad.up();fireEvent.pointerDown(pad.arrow('up'),{...pad.point,pointerId:44,isPrimary:false});pad.advance(800);expect(pad.bytes()).toHaveLength(1);fireEvent.pointerUp(document,{...pad.point,pointerId:44});
    fireEvent.pointerUp(document,{...pad.point,pointerId:42});pad.up();
    pad.down();pad.advance(400);expect(pad.bytes()).toHaveLength(2);pad.up();
  });
});
it.each(['terminal','composer','search'])('keeps a credential dialog focused when delayed %s focus runs',mode=>{
  const frames:Array<()=>void>=[];
  vi.stubGlobal('requestAnimationFrame',(callback:()=>void)=>{frames.push(callback);return frames.length;});
  const owner=mountInputOwner();
  screen.getByLabelText('Terminal for Host').append(owner.textarea);
  if(mode==='composer')fireEvent.click(screen.getByRole('button',{name:'Compose'}));
  if(mode==='search')pressMore('Find');
  const dialog=document.createElement('div'),password=document.createElement('input');
  dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');password.type='password';
  dialog.append(password);document.body.append(dialog);password.focus();terminal.focus.mockClear();
  try {
    act(()=>frames.splice(0).forEach(callback=>callback()));
    expect(document.activeElement).toBe(password);
    expect(terminal.focus).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
  } finally {dialog.remove();}
  fireEvent.click(screen.getByRole('button',{name:'tab'}));
  expect(terminal.focus).toHaveBeenCalledOnce();
  expect(mocks.write).toHaveBeenLastCalledWith('ssh','\t');
});
it.each(['terminal-user','terminal-nonuser','named-key','chord','gesture'] as const)('records content-free %s input failures without hiding the cause',async caller=>{
  const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  try {
    savePreferences({...defaults,chords:[{label:'Owned sequence',keys:'C-b T'}],bodyGestures:{...defaults.bodyGestures,tap:'escape',doubleTap:'none',tripleTap:'none'}});
    const owner=mountInputOwner();
    const send=()=>{
      if(caller.startsWith('terminal-'))owner.emit('private-content-😀',caller==='terminal-user');
      else if(caller==='named-key')fireEvent.click(screen.getByRole('button',{name:'tab'}));
      else if(caller==='chord')fireEvent.click(screen.getByRole('button',{name:'Owned sequence'}));
      else {
        const canvas=screen.getByLabelText('Terminal for Host');
        fireEvent.pointerDown(canvas,{pointerId:1,pointerType:'touch',clientX:10,clientY:10});
        fireEvent.pointerUp(canvas,{pointerId:1,pointerType:'touch',clientX:10,clientY:10});
      }
    };
    for(const [kind,cause,message] of [['backpressure','queue-full','Terminal input queue is full'],['input_closed','channel-closed','Terminal input channel is closed'],['transport_error','other','private native failure']]) {
      mocks[caller==='chord'?'writeSequence':'write'].mockRejectedValueOnce({kind,message,hostId:'private-host',sessionId:'private-session'});
      await act(async()=>send());
      const raw=warn.mock.calls.at(-1)!;
      expect(raw).toHaveLength(1);
      const receipt=JSON.parse((raw[0] as string).replace('lazysh-terminal-input ',''));
      expect(receipt).toEqual({caller,cause,utf16Units:caller.startsWith('terminal-')?18:caller==='chord'?2:1,
        dispatch:{active:true,connected:true,disposed:false,currentOwner:true},receipt:{active:true,connected:true,disposed:false,currentOwner:true}});
      expect(raw[0]).not.toMatch(/private|ssh|Host|😀/);
      expect(owner.reportError).toHaveBeenLastCalledWith(message);
    }
  } finally {focused.mockRestore();warn.mockRestore();}
});
it.each(['inactive','disconnect','replacement','dispose'] as const)('captures dispatch and %s receipt ownership without retaining the rejected input',async boundary=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  let reject!:(error:unknown)=>void;
  mocks.write.mockImplementationOnce(()=>new Promise<void>((_resolve,fail)=>{reject=fail;}));
  try {
    const owner=mountInputOwner();
    act(()=>owner.emit('x'.repeat(70000),false));
    if(boundary==='dispose')owner.view.unmount();
    else owner.view.rerender(<TerminalPane session={boundary==='replacement'?{...owner.session,id:'private-replacement'}:boundary==='disconnect'?{...owner.session,connected:false}:owner.session} active={boundary!=='inactive'} reportError={owner.reportError} />);
    await act(async()=>reject({kind:'input_closed',message:'private failure'}));
    const receipt=JSON.parse((warn.mock.calls.at(-1)![0] as string).replace('lazysh-terminal-input ',''));
    expect(receipt).toEqual({caller:'terminal-nonuser',cause:'channel-closed',utf16Units:65536,
      dispatch:{active:true,connected:true,disposed:false,currentOwner:true},
      receipt:{active:boundary!=='inactive'&&boundary!=='dispose',connected:boundary!=='disconnect',disposed:boundary==='replacement'||boundary==='dispose',currentOwner:boundary!=='replacement'&&boundary!=='dispose'}});
    expect(owner.reportError).toHaveBeenLastCalledWith('private failure');
    expect(warn.mock.calls.at(-1)![0]).not.toContain('private');
  } finally {warn.mockRestore();}
});
it('distinguishes renderer admission overflow from native queue rejection without retrying input',async()=>{
  const {api}=await vi.importActual<typeof import('./bridge')>('./bridge');
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const report='Terminal input queue is full';
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const nativeWrite=vi.fn().mockResolvedValue(undefined).mockReturnValueOnce(pending);
  mocks.invoke.mockImplementation((command:string)=>command==='write_stdin'?nativeWrite():Promise.resolve());
  mocks.write.mockImplementation(api.write);
  const owner=mountInputOwner();
  try {
    await act(async()=>{for(let i=0;i<33;i++)owner.emit('\x13',false);});
    expect(nativeWrite).toHaveBeenCalledTimes(1);
    expect(owner.reportError).toHaveBeenCalledWith(report);
    await act(async()=>release());
    expect(nativeWrite).toHaveBeenCalledTimes(32);
    nativeWrite.mockRejectedValueOnce({kind:'backpressure',message:report});
    await act(async()=>owner.emit('\x13',false));
    expect(nativeWrite).toHaveBeenCalledTimes(33);
    expect(owner.reportError.mock.calls).toEqual([[report],[report]]);
    const receipts=warn.mock.calls.map(([line])=>JSON.parse(line.slice('lazysh-terminal-input '.length)));
    expect(receipts.map(receipt=>receipt.cause)).toEqual(['renderer-queue-full','queue-full']);
  } finally {await act(async()=>release());warn.mockRestore();}
});
/** A Herdr host whose guarded history requests fail with this error kind. */
function herdrHistoryFails(kind:string) {
  mocks.invoke.mockRejectedValue({kind,message:'Herdr history unavailable'});
}
const swipe=async(touch:(type:string,x:number,y:number)=>void)=>act(async()=>{touch('touchstart',100,100);touch('touchmove',100,60);touch('touchend',100,60);});
function touchScrollFixture(height?:number, herdr=false, reportError=vi.fn()) {
  const target = document.createElement('div');
  Object.assign(terminal, {element: target});
  if(height) {const surface=document.createElement('div');surface.className='xterm-screen';surface.getBoundingClientRect=()=>({height,width:800,left:0,top:0} as DOMRect);target.append(surface);}
  const wheels: WheelEvent[] = [];
  // Pixel travel in order: xterm wheels, or history rows scrolled directly.
  const moves: number[] = [];
  target.addEventListener('wheel', event => {wheels.push(event); moves.push(event.deltaY);});
  Object.assign(terminal, {scrollLines: vi.fn((lines: number) => moves.push(lines * (target.querySelector('.xterm-screen')?.getBoundingClientRect().height ?? 0) / terminal.rows))});
  if(herdr) Object.assign(terminal,{cols:80});
  const view = herdr ? render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,attached:{kind:'herdr',name:'owned'},terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={reportError}/>) : mount();
  const canvas = screen.getByLabelText('Terminal for Host');
  const touch = (type: string, x: number, y: number) => canvas.dispatchEvent(new TouchEvent(type, {
    bubbles:true,cancelable:true,touches:type==='touchend'||type==='touchcancel'?[]:[{identifier:1,clientX:x,clientY:y}] as Touch[],
  }));
  return {view, canvas, wheels, moves, touch, target};
}
function overscrollFixture(enabled=true,supported=true) {
  const focused=vi.spyOn(document,'hasFocus').mockReturnValue(true);
  savePreferences({...defaults,dismissKeyboardOnOverscroll:enabled,bodyGestures:{...defaults.bodyGestures,tap:'interrupt'}});
  Object.assign(terminal.buffer.active,{type:'normal',baseY:2,viewportY:2});
  if(supported)Object.assign(terminal._core,{_compositionHelper:{_isComposing:false,_isSendingComposition:false,_compositionView:document.createElement('span')}});
  const area=document.createElement('textarea');Object.assign(terminal,{textarea:area});
  const fixture=touchScrollFixture();fixture.target.append(area);fixture.canvas.append(fixture.target);area.focus();
  terminal.blur.mockImplementation(()=>area.blur());
  return {...fixture,area,focused};
}
describe("terminal interactions", () => {
  it.each(['hidden','inactive','disconnect','lock','dispose'] as const)('clears unapplied local context at the %s boundary',boundary=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
    try {
      installCompositionHelper();
      const owner=mountInputOwner('previous');
      const announcement=screen.getByRole('status');expect(announcement.textContent).toBe('');
      skipLocalCorrection(owner.textarea);
      expect(screen.getByText('Keyboard edit skipped · Review')).toBeDefined();
      expect(announcement.textContent).toBe('Keyboard edit skipped');
      expect(document.activeElement).toBe(owner.textarea);
      expect(owner.textarea.readOnly).toBe(false);expect(mocks.write).not.toHaveBeenCalled();
      if(boundary==='hidden'){hidden.mockReturnValue(true);fireEvent(document,new Event('visibilitychange'));}
      else if(boundary==='lock')act(()=>access(true));
      else if(boundary==='dispose')owner.view.unmount();
      else owner.view.rerender(<TerminalPane session={boundary==='disconnect'?{...owner.session,connected:false}:owner.session} active={boundary!=='inactive'} reportError={vi.fn()} />);
      expect(screen.queryByText('Keyboard edit skipped · Review')).toBeNull();
      if(boundary==='dispose')expect(announcement.isConnected).toBe(false);
      else expect(announcement.textContent).toBe('');
      expect(owner.textarea.value).toBe('');expect(mocks.write).not.toHaveBeenCalled();
    } finally {windowFocus.mockRestore();hidden.mockRestore();}
  });
  it.each([false,true])('fades a skipped edit notice after typing resumes unless it is being reviewed (expanded=%s)',expanded=>{
    vi.useFakeTimers();
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    try {
      installCompositionHelper();
      const owner=mountInputOwner('previous');Object.assign(terminal,{input:(data:string)=>owner.emit(data)});
      skipLocalCorrection(owner.textarea);
      const review=screen.getByText('Keyboard edit skipped · Review').closest('details')!;
      if(expanded)review.open=true;
      act(()=>{owner.textarea.value='a';fireEvent.input(owner.textarea,{data:'a',inputType:'insertText'});});
      expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['a']);
      act(()=>vi.advanceTimersByTime(8000));
      expect(screen.queryByText('Keyboard edit skipped · Review')===null).toBe(!expanded);
    } finally {windowFocus.mockRestore();vi.useRealTimers();}
  });
  it.each(['hidden','inactive','unfocused window','unfocused editor'] as const)('rejects user input for an %s context while preserving protocol replies',boundary=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(false);
    try {
      const owner=mountInputOwner();
      owner.emit('foreground');expect(mocks.write).toHaveBeenLastCalledWith('ssh','foreground');mocks.write.mockClear();
      if(boundary==='hidden'){hidden.mockReturnValue(true);fireEvent(document,new Event('visibilitychange'));}
      else if(boundary==='inactive')owner.view.rerender(<TerminalPane session={owner.session} active={false} reportError={vi.fn()} />);
      else if(boundary==='unfocused window')windowFocus.mockReturnValue(false);
      else owner.textarea.blur();
      owner.emit('late IME commit');expect(mocks.write).not.toHaveBeenCalled();
      owner.emit('\x1b[1;1R',false);expect(mocks.write).toHaveBeenCalledExactlyOnceWith('ssh','\x1b[1;1R');
    } finally {windowFocus.mockRestore();hidden.mockRestore();}
  });
  it.each(['Send','Insert'])('%s delivers a composer draft as one bracketed paste, with Enter only for Send',action=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    try {
      // xterm brackets the literal paste itself while the remote enables mode 2004.
      const owner=mountInputOwner();terminal.paste.mockImplementation(text=>owner.emit(`\x1b[200~${text}\x1b[201~`));
      fireEvent.click(screen.getByRole('button',{name:'Compose'}));
      const composer=screen.getByLabelText('Compose text');fireEvent.change(composer,{target:{value:'first line\nsecond line'}});composer.focus();
      expect(document.activeElement).toBe(composer);
      fireEvent.click(screen.getByRole('button',{name:action}));
      expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('first line\nsecond line');
      if(action==='Send'){
        expect(mocks.writeSequence).toHaveBeenCalledExactlyOnceWith('ssh',['\x1b[200~first line\nsecond line\x1b[201~','\r']);
        expect(mocks.write).not.toHaveBeenCalled();
      } else {
        expect(mocks.write).toHaveBeenCalledExactlyOnceWith('ssh','\x1b[200~first line\nsecond line\x1b[201~');
        expect(mocks.writeSequence).not.toHaveBeenCalled();
      }
      return waitFor(()=>expect(screen.queryByLabelText('Compose text')).toBeNull()).then(()=>{
        expect(document.activeElement).toBe(owner.textarea);
        fireEvent.click(screen.getByRole('button',{name:'Compose'}));
        expect(screen.getByLabelText('Compose text')).toHaveProperty('value','');
      });
    } finally {windowFocus.mockRestore();}
  });
  async function sendEditedDraft(send:HTMLElement,stored:string) {
    fireEvent.click(send);
    await waitFor(()=>expect(screen.queryByLabelText('Compose text')).toBeNull());
    expect(mocks.writeSequence).toHaveBeenCalledExactlyOnceWith('ssh',['edited in the terminal','\r']);
    expect(readDraft(stored)).toBeUndefined();
  }
  const tmuxReport=(paneId:string,sessionId:string)=>({sessionId,agent:'Claude Code',project:'/work',state:'done',updatedAt:'2026-11-11T10:00:00.000000Z',summary:'Turn finished',paneId,eventCount:2});
  /** A connected terminal of host-a, attached to `attached`, whose pastes reach the input owner. */
  function mountAttached(attached:{kind:string;name:string}) {
    const owner=mountInputOwner();terminal.paste.mockImplementation(text=>owner.emit(text));
    const session={...owner.session,hostId:'host-a',attached} as unknown as LiveSession;
    owner.view.rerender(<TerminalPane session={session} active reportError={owner.reportError} />);
    fireEvent.click(screen.getByRole('button',{name:'Compose'}));
  }
  it('shares its draft with the Agent composer of the tmux pane it is verified for, and sends nothing while that pane is unverified',async()=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    const stored=draftKey('host-a','claude','s1');
    try {
      saveDraft(stored,{text:'started in the Agent view'});
      mocks.invoke.mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions:[tmuxReport('%3','s1')]}:command==='tmux_chat'?tmuxChatSnapshot:undefined);
      mountAttached({kind:'tmux',name:'work'});
      const send=screen.getByRole('button',{name:'Send'});
      fireEvent.change(screen.getByLabelText('Compose text'),{target:{value:'x'}});
      expect(send).toHaveProperty('disabled',true);
      await waitFor(()=>expect(screen.getByLabelText('Compose text')).toHaveProperty('value','started in the Agent view'));
      fireEvent.change(screen.getByLabelText('Compose text'),{target:{value:'edited in the terminal'}});
      expect(readDraft(stored)?.text).toBe('edited in the terminal');
      await sendEditedDraft(send,stored);
    } finally {windowFocus.mockRestore();}
  });
  it('sends nothing from the shared draft when the tmux pane was switched without a focus event',async()=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    const stored=draftKey('host-a','claude','s1');
    let snapshot=tmuxChatSnapshot;
    try {
      saveDraft(stored,{text:'for the first pane'});
      mocks.invoke.mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions:[tmuxReport('%3','s1'),tmuxReport('%9','s9')]}:command==='tmux_chat'?snapshot:undefined);
      mountAttached({kind:'tmux',name:'work'});
      await waitFor(()=>expect(screen.getByLabelText('Compose text')).toHaveProperty('value','for the first pane'));
      snapshot={...tmuxChatSnapshot,destination:{...tmuxChatSnapshot.destination,paneId:'%9'}};
      fireEvent.click(screen.getByRole('button',{name:'Send'}));
      await waitFor(()=>expect(screen.getByLabelText('Compose text')).toHaveProperty('value',''));
      expect(terminal.paste).not.toHaveBeenCalled();expect(mocks.writeSequence).not.toHaveBeenCalled();
      expect(readDraft(stored)?.text).toBe('for the first pane');
    } finally {windowFocus.mockRestore();}
  });
  it('shares its draft with the Agent composer of the Herdr pane it is verified for, and sends nothing once the pane moved on',async()=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    const stored=draftKey('host-a','codex','s1');
    const destination={workspace:'w1',tab:'w1:t1',pane:'w1:p1',terminal:'terminal-1',runtimeGeneration:'1',viewport:{x:0,y:0,width:80,height:24}};
    const row=(pane:string,value:string)=>({terminal_id:'terminal-1',pane_id:pane,workspace_id:'w1',tab_id:'w1:t1',agent_status:'idle',agent:'codex',agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value}});
    let pane='w1:p1';
    try {
      saveDraft(stored,{text:'started in the Agent view'});
      mocks.invoke.mockImplementation(async(command,args)=>command==='herdr_tree'?{workspaces:[],tabs:[],panes:[{workspace_id:'w1',tab_id:'w1:t1',pane_id:pane,terminal_id:'terminal-1',focused:true,agent_status:'idle'}],agents:[row(pane,pane==='w1:p1'?'s1':'s2')]}
        :command==='herdr_chat'&&(args as {action:{kind:string}}).action.kind==='observe'?{kind:'observed',server:'default',destination:{...destination,pane}}:undefined);
      mountAttached({kind:'herdr',name:'default'});
      await waitFor(()=>expect(screen.getByLabelText('Compose text')).toHaveProperty('value','started in the Agent view'));
      fireEvent.change(screen.getByLabelText('Compose text'),{target:{value:'edited in the terminal'}});
      expect(readDraft(stored)?.text).toBe('edited in the terminal');
      // Herdr gave no focus event: the pane is read again at the send, and a pane that moved on keeps the draft and sends nothing.
      pane='w1:p2';
      fireEvent.click(screen.getByRole('button',{name:'Send'}));
      await waitFor(()=>expect(screen.getByLabelText('Compose text')).toHaveProperty('value',''));
      expect(mocks.writeSequence).not.toHaveBeenCalled();expect(terminal.paste).not.toHaveBeenCalled();
      expect(readDraft(stored)?.text).toBe('edited in the terminal');
      pane='w1:p1';
      act(()=>{window.dispatchEvent(new CustomEvent('lazysh-pane-focus-changed',{detail:'ssh'}));});
      await waitFor(()=>expect(screen.getByLabelText('Compose text')).toHaveProperty('value','edited in the terminal'));
      await sendEditedDraft(screen.getByRole('button',{name:'Send'}),stored);
    } finally {windowFocus.mockRestore();}
  });
  it.each(['Send','Insert'])('keeps the draft and the composer when %s could not write',async action=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    try {
      const owner=mountInputOwner();terminal.paste.mockImplementation(text=>owner.emit(text));
      (action==='Send'?mocks.writeSequence:mocks.write).mockRejectedValueOnce(new Error('queue full'));
      fireEvent.click(screen.getByRole('button',{name:'Compose'}));
      const composer=screen.getByLabelText('Compose text');fireEvent.change(composer,{target:{value:'keep me'}});
      fireEvent.click(screen.getByRole('button',{name:action}));
      await waitFor(()=>expect(owner.reportError).toHaveBeenCalled());
      expect(screen.getByLabelText('Compose text')).toHaveProperty('value','keep me');
    } finally {windowFocus.mockRestore();}
  });
  it('never sends Enter for a whitespace-only draft or a paste the terminal did not accept',()=>{
    const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
    try {
      const owner=mountInputOwner();
      fireEvent.click(screen.getByRole('button',{name:'Compose'}));
      const composer=screen.getByLabelText('Compose text');fireEvent.change(composer,{target:{value:'  \n '}});
      const send=screen.getByRole('button',{name:'Send'});
      expect(send).toHaveProperty('disabled',true);
      fireEvent.keyDown(composer,{key:'Enter',ctrlKey:true});
      expect(terminal.paste).not.toHaveBeenCalled();
      // A rejected view drops the paste, so no bare Enter may follow it.
      terminal.paste.mockImplementation(()=>{});
      fireEvent.change(composer,{target:{value:'ls'}});fireEvent.keyDown(composer,{key:'Enter',ctrlKey:true});
      expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('ls');
      expect(mocks.write).not.toHaveBeenCalled();expect(mocks.writeSequence).not.toHaveBeenCalled();
      expect(owner.reportError).not.toHaveBeenCalled();
    } finally {windowFocus.mockRestore();}
  });

  it('offers a metadata-only retry, reports loading, and requires a new Paste gesture after readiness', async () => {
    vi.stubGlobal('isTauri', true);
    mocks.clipboardIsAndroid.mockRejectedValueOnce(new Error('private metadata failure'));
    const view = mount();
    fireEvent.click(screen.getByRole('button', {name:'Retry clipboard check'}));
    await waitFor(() => expect(screen.getByRole('button', {name:'Retry clipboard check'})).toHaveProperty('disabled',false));
    let finish!: (value:boolean)=>void;
    mocks.clipboardIsAndroid.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    fireEvent.click(screen.getByRole('button', {name:'Retry clipboard check'}));
    expect(screen.getByRole('button', {name:'Checking clipboard support…'})).toHaveProperty('disabled',true);
    expect(navigator.clipboard.readText).not.toHaveBeenCalled(); expect(mocks.clipboardRead).not.toHaveBeenCalled();
    await act(async()=>finish(false));
    expect(screen.getByRole('button', {name:'paste'})).toHaveProperty('disabled',false);
    expect(navigator.clipboard.readText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name:'paste'}));
    expect(navigator.clipboard.readText).toHaveBeenCalledOnce();
    await waitFor(()=>expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('paste me'));
    view.unmount();
  });
  it.each(['current', 'current failure', 'inactive then active', 'unmounted'] as const)('exposes owned native paste progress until its %s completion', async outcome => {
    vi.stubGlobal('isTauri', true);
    mocks.clipboardIsAndroid.mockResolvedValue(true); await prepareClipboardPlatform(); mocks.clipboardCancel.mockResolvedValue(undefined);
    let finish!: (value: unknown) => void;
    let reject!: (error: string) => void;
    mocks.clipboardRead.mockImplementation(() => new Promise((resolve, fail) => { finish = resolve; reject = fail; }));
    const session = {id:'native-paste',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
    const reportError = vi.fn();
    const view = render(<TerminalPane session={session} active reportError={reportError} />);
    const paste = screen.getByRole('button', {name:'paste'});
    fireEvent.click(paste);
    await waitFor(() => expect(mocks.clipboardRead).toHaveBeenCalledOnce());
    expect(paste).toHaveProperty('disabled', true); expect(paste.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(paste); expect(mocks.clipboardRead).toHaveBeenCalledOnce();
    if (outcome === 'inactive then active') {
      view.rerender(<TerminalPane session={session} active={false} reportError={reportError} />);
      view.rerender(<TerminalPane session={session} active reportError={reportError} />);
    } else if (outcome === 'unmounted') view.unmount();
    terminal.focus.mockClear();
    await act(async () => {
      if (outcome === 'current failure') reject('clipboard_unavailable');
      else finish({kind:'text',text:'literal $native clipboard'});
    });
    if (outcome === 'current') {
      expect(terminal.paste).toHaveBeenCalledExactlyOnceWith('literal $native clipboard');
      expect(terminal.focus).toHaveBeenCalledOnce(); expect(mocks.clipboardCancel).not.toHaveBeenCalled();
    } else if (outcome === 'current failure') {
      expect(terminal.paste).not.toHaveBeenCalled(); expect(terminal.focus).not.toHaveBeenCalled();
      expect(reportError).toHaveBeenCalledOnce();
    } else {
      expect(terminal.paste).not.toHaveBeenCalled(); expect(terminal.focus).not.toHaveBeenCalled();
      expect(mocks.clipboardCancel).toHaveBeenCalledWith(mocks.clipboardRead.mock.calls[0][0].token);
    }
    if (outcome !== 'unmounted') {
      expect(paste).toHaveProperty('disabled',false); expect(paste.getAttribute('aria-busy')).toBe('false');
    }
    if (outcome !== 'current failure') expect(reportError).not.toHaveBeenCalled();
    expect(navigator.clipboard.readText).not.toHaveBeenCalled();
  });
  it.each(['active tab', 'connection', 'terminal context'] as const)('discards a held paste after %s leaves and returns to the original state', async change => {
    let finish!: (value: string) => void;
    vi.mocked(navigator.clipboard.readText).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const original = { id: 'clipboard-original', name: 'Host', connected: true, terminal, adapter: adapterOf(terminal) } as unknown as LiveSession;
    const reportError = vi.fn();
    const view = render(<TerminalPane session={original} active reportError={reportError} />);
    fireEvent.click(screen.getByRole('button', {name: 'paste'}));
    expect(navigator.clipboard.readText).toHaveBeenCalledOnce();
    const replacement = change === 'terminal context' ? withTerminal(original, createMockTerminal())
      : change === 'connection' ? {...original, connected: false} : original;
    view.rerender(<TerminalPane session={replacement} active={change !== 'active tab'} reportError={reportError} />);
    view.rerender(<TerminalPane session={original} active reportError={reportError} />);
    await act(async () => finish('literal delayed clipboard'));
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });
  it.each(['toolbar','custom D-pad'] as const)('fences held timed %s failures and dispatch on the same stale mount after lock/unlock',async source=>{
    savePreferences({...defaults,toolbar:[...defaults.toolbar,'dpad'],chords:[{label:'Timed',keys:'C-b T'}],dpadCorners:{...defaults.dpadCorners,left:'custom'},gestureChords:{cornerLeft:'C-b T'}});
    let reject!:(error:Error)=>void;
    mocks.writeSequence.mockImplementationOnce(()=>new Promise<void>((_resolve,fail)=>{reject=fail;}));
    const reportError=vi.fn();
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={reportError} />);
    if(source==='custom D-pad')fireEvent.click(screen.getByRole('button',{name:'dpad'}));
    const send=()=>{if(source==='toolbar')pressMore('Timed');else fireEvent.click(screen.getByRole('button',{name:'D-pad left corner'}));};
    send();expect(mocks.writeSequence).toHaveBeenCalledTimes(1);
    access(true);access();
    await act(async()=>reject(new Error('old request failure')));
    expect(reportError).not.toHaveBeenCalled();terminal.focus.mockClear();
    send();await act(async()=>{});
    expect(mocks.writeSequence).toHaveBeenCalledTimes(1);expect(reportError).not.toHaveBeenCalled();
    expect(terminal.focus).not.toHaveBeenCalled();
  });
  it('does not paste an old clipboard read into the fresh terminal handler after lock and unlock',async()=>{
    let resolve!: (text:string)=>void;
    const pending=new Promise<string>(done=>{resolve=done;});
    vi.mocked(navigator.clipboard.readText).mockReturnValueOnce(pending);
    let receive:((data:string)=>void)|undefined;
    terminal.onData=callback=>{receive=callback;return{dispose(){if(receive===callback)receive=undefined;}};};
    terminal.paste.mockImplementation(text=>receive?.(text));
    const old=mount();
    fireEvent.click(screen.getByRole('button',{name:'paste'}));
    expect(navigator.clipboard.readText).toHaveBeenCalledTimes(1);
    access(true);old.unmount();access();mount();
    terminal.focus.mockClear();
    await act(async()=>{resolve('stale clipboard');await pending;});
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(terminal.focus).not.toHaveBeenCalled();
    vi.mocked(navigator.clipboard.readText).mockResolvedValueOnce('fresh clipboard');
    fireEvent.click(screen.getByRole('button',{name:'paste'}));
    await waitFor(()=>expect(mocks.write).toHaveBeenCalledExactlyOnceWith('ssh','fresh clipboard'));
  });
  it('fences a deferred clipboard read when the pane remains mounted across an access change',async()=>{
    let resolve!: (text:string)=>void;
    const pending=new Promise<string>(done=>{resolve=done;});
    vi.mocked(navigator.clipboard.readText).mockReturnValueOnce(pending);
    mount();
    fireEvent.click(screen.getByRole('button',{name:'paste'}));
    access(true);access();terminal.focus.mockClear();
    await act(async()=>{resolve('old lease');await pending;});
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(terminal.focus).not.toHaveBeenCalled();
  });
  it('rejects stale clipboard starts and suppresses late read and write errors',async()=>{
    let rejectRead!: (reason:Error)=>void, rejectWrite!: (reason:Error)=>void;
    vi.mocked(navigator.clipboard.readText).mockReturnValueOnce(new Promise((_,reject)=>{rejectRead=reject;}));
    vi.mocked(navigator.clipboard.writeText).mockReturnValueOnce(new Promise((_,reject)=>{rejectWrite=reject;}));
    const reportError=vi.fn();
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={reportError} />);
    fireEvent.click(screen.getByRole('button',{name:'paste'}));
    pressMore('Copy');
    expect(navigator.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('selected');
    access(true);access();
    fireEvent.click(screen.getByRole('button',{name:'paste'}));
    pressMore('Copy');
    expect(navigator.clipboard.readText).toHaveBeenCalledTimes(1);
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    await act(async()=>{rejectRead(new Error('old read'));rejectWrite(new Error('old write'));});
    expect(reportError).not.toHaveBeenCalled();
    expect(terminal.paste).not.toHaveBeenCalled();
  });
  it.each([
    ['nextZellijTab','nextTab'],['previousZellijTab','previousTab'],
    ['nextZellijPane','nextPane'],['previousZellijPane','previousPane'],
  ] as const)('routes %s through the attached Zellij command without writing terminal bytes', async (action, command) => {
    savePreferences({...defaults,bodyGestures:{...defaults.bodyGestures,swipeLeft:action}});
    render(<StrictMode><TerminalPane session={{id:'ssh',name:'Host',connected:true,attached:{kind:'zellij',name:"literal'$(touch nope)"},terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={vi.fn()} /></StrictMode>);
    const canvas=screen.getByLabelText('Terminal for Host');
    fireEvent.pointerDown(canvas,{pointerId:1,pointerType:'touch',clientX:200,clientY:100});
    fireEvent.pointerUp(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:100});
    await waitFor(()=>expect(mocks.zellijNavigate).toHaveBeenCalledWith('ssh',"literal'$(touch nope)",command));
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it('serializes two-finger Zellij actions, reports failures and permits another attempt', async () => {
    savePreferences({...defaults,pinchZoom:false,gestures:{...defaults.gestures,left:'nextZellijPane'}});
    const {reject, reportError, canvas} = pendingZellijNavigation();
    const swipe=()=>swipeTwoLeft(canvas);
    swipe(); swipe();
    expect(mocks.zellijNavigate).toHaveBeenCalledTimes(1);
    await act(async()=>reject(new Error('Fixture unavailable')));
    expect(reportError).toHaveBeenCalledWith(expect.stringContaining('Fixture unavailable'));
    swipe();
    await waitFor(()=>expect(mocks.zellijNavigate).toHaveBeenCalledTimes(2));
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it('rejects Zellij navigation on plain, local Herdr and other multiplexer terminals and ignores inactive, disconnected, selected or composing views', () => {
    savePreferences({...defaults,bodyGestures:{...defaults.bodyGestures,swipeLeft:'nextZellijTab'}});
    const reportError=vi.fn();
    const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
    const view=render(<TerminalPane session={session} active reportError={reportError} />);
    const swipe=()=>{
      const canvas=screen.getByLabelText('Terminal for Host');
      fireEvent.pointerDown(canvas,{pointerId:1,pointerType:'touch',clientX:200,clientY:100});
      fireEvent.pointerUp(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:100});
    };
    // A local Herdr terminal is a plain terminal; a local Zellij one navigates like an SSH one.
    const rejected=[['tmux',false],['herdr',false],['herdr',true]] as const;
    swipe();
    for(const [kind,local] of rejected){
      session.attached={kind,name:'test'}; session.local=local?true:undefined;
      view.rerender(<TerminalPane session={session} active reportError={reportError} />); swipe();
    }
    expect(reportError).toHaveBeenCalledTimes(4);
    session.local=undefined;
    view.rerender(<TerminalPane session={session} active={false} reportError={reportError} />); swipe();
    session.connected=false;
    view.rerender(<TerminalPane session={session} active reportError={reportError} />); swipe();
    session.connected=true;
    view.rerender(<TerminalPane session={session} active reportError={reportError} />);
    terminal.hasSelection.mockReturnValue(true); swipe(); terminal.hasSelection.mockReturnValue(false);
    fireEvent.compositionStart(screen.getByLabelText('Terminal for Host')); swipe();
    expect(reportError).toHaveBeenCalledTimes(4);
    expect(mocks.zellijNavigate).not.toHaveBeenCalled(); expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it('refuses the Herdr zoom gesture when discovery allows navigation only', () => {
    savePreferences({...defaults,pinchZoom:false,gestures:{...defaults.gestures,left:'zoomPane'}});
    const reportError=vi.fn();
    const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal),attached:{kind:'herdr',name:'work'}} as unknown as LiveSession;
    render(<TerminalPane session={session} active reportError={reportError} herdrNavigationOnly />);
    swipeTwoLeft(screen.getByLabelText('Terminal for Host'));
    expect(reportError).toHaveBeenCalledOnce();
    expect(reportError.mock.calls[0][0]).toMatchObject({key:'muxLimitedHerdr'});
    expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it('discards old Zellij errors and starts after an access generation changes', async () => {
    savePreferences({...defaults,bodyGestures:{...defaults.bodyGestures,swipeLeft:'nextZellijTab'}});
    const {reject, reportError, canvas} = pendingZellijNavigation();
    const swipe=()=>{
      fireEvent.pointerDown(canvas,{pointerId:1,pointerType:'touch',clientX:200,clientY:100});
      fireEvent.pointerUp(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:100});
    };
    swipe();
    access(true); access();
    await act(async()=>reject(new Error('Old native navigation failure')));
    swipe();
    await act(async()=>{});
    expect(mocks.zellijNavigate).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
  });
  it('suppresses a late navigation failure after the terminal becomes inactive', async () => {
    savePreferences({...defaults,bodyGestures:{...defaults.bodyGestures,swipeLeft:'nextZellijTab'}});
    const {reject, reportError, canvas, session, view} = pendingZellijNavigation();
    fireEvent.pointerDown(canvas,{pointerId:1,pointerType:'touch',clientX:200,clientY:100});
    fireEvent.pointerUp(canvas,{pointerId:1,pointerType:'touch',clientX:100,clientY:100});
    view.rerender(<TerminalPane session={session} active={false} reportError={reportError} />);
    await act(async()=>reject({kind:'fixture',message:'Late private error'}));
    expect(reportError).not.toHaveBeenCalled();
    expect(mocks.zellijNavigate).toHaveBeenCalledTimes(1);
  });
  it("distinguishes configured single, double and triple taps without firing lower-count actions", () => {
    vi.useFakeTimers();
    savePreferences({...defaults, bodyGestures: {...defaults.bodyGestures, tap: "escape", doubleTap: "tab", tripleTap: "interrupt"}});
    mount();
    const canvas = screen.getByLabelText("Terminal for Host");
    const tap = () => {fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10}); fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10});};
    tap(); act(() => vi.advanceTimersByTime(100)); tap(); act(() => vi.advanceTimersByTime(100)); tap();
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x03");
    tap(); act(() => vi.advanceTimersByTime(351));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x1b");
    tap(); act(() => vi.advanceTimersByTime(100)); tap(); act(() => vi.advanceTimersByTime(351));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\t");
  });
  it("cancels delayed tap actions on selection, composition, long presses and scrolling", () => {
    vi.useFakeTimers();
    savePreferences({...defaults, bodyGestures: {...defaults.bodyGestures, tap: "escape", doubleTap: "tab"}});
    mount();
    const canvas = screen.getByLabelText("Terminal for Host");
    const down = () => fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10});
    const up = () => fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: "touch", clientX: 10, clientY: 10});
    down(); up(); fireEvent.compositionStart(canvas); act(() => vi.advanceTimersByTime(400)); fireEvent.compositionEnd(canvas);
    down(); act(() => vi.advanceTimersByTime(600)); up(); act(() => vi.advanceTimersByTime(400));
    down(); fireEvent.pointerMove(canvas, {pointerId: 1, pointerType: "touch", clientX: 10, clientY: 100}); up(); act(() => vi.advanceTimersByTime(400));
    down(); up(); terminal.hasSelection.mockReturnValue(true); act(() => vi.advanceTimersByTime(400));
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it("dispatches session swipes and sends exact per-slot custom two-finger chords", () => {
    savePreferences({...defaults, pinchZoom: false, bodyGestures: {...defaults.bodyGestures, swipeLeft: "nextSession"}, gestures: {...defaults.gestures, left: "custom"}, gestureChords: {twoLeft: "C-b, T"}});
    const action = vi.fn(); window.addEventListener("lazysh-terminal-action", action);
    mount();
    const canvas = screen.getByLabelText("Terminal for Host");
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 200, clientY: 100});
    fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: "touch", clientX: 100, clientY: 100});
    expect(action.mock.calls[0][0].detail).toEqual({sessionId: "ssh", action: "nextSession"});
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
    swipeTwoLeft(canvas, false);
    expect(mocks.writeSequence).toHaveBeenCalledWith("ssh", ["\x02","T"]);
    window.removeEventListener("lazysh-terminal-action", action);
  });
  it("supports configured D-pad corners and a Control lock released explicitly", () => {
    savePreferences({...defaults, toolbar: [...defaults.toolbar, "dpad"], dpadCorners: {left: "custom", right: "backspace"}, gestureChords: {cornerLeft: "C-b, T"}});
    mount();
    fireEvent.click(screen.getByRole("button", {name: "dpad"}));
    fireEvent.click(screen.getByRole("button", {name: "D-pad left corner"}));
    expect(mocks.writeSequence).toHaveBeenLastCalledWith("ssh", ["\x02","T"]);
    fireEvent.click(screen.getByRole("button", {name: "D-pad right corner"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x7f");
    fireEvent.click(screen.getByRole("button", {name: "ctrl"}));
    fireEvent.click(screen.getByRole("button", {name: "ctrl"}));
    fireEvent.click(screen.getByRole("button", {name: "c"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x03");
    fireEvent.click(screen.getByRole("button", {name: "d"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x04");
    fireEvent.click(screen.getByRole("button", {name: "ctrl · lock"}));
    fireEvent.click(screen.getByRole("button", {name: "c"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "c");
  });
  it("uses terminal modifier sequences for toolbar arrows and Backspace", () => {
    savePreferences({...defaults, toolbar: [...defaults.toolbar, "backspace"]});
    mount();
    fireEvent.click(screen.getByRole("button", {name: "ctrl"}));
    fireEvent.click(screen.getByRole("button", {name: "Arrow left"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x1b[1;5D");
    fireEvent.click(screen.getByRole("button", {name: "Alt"}));
    fireEvent.click(screen.getByRole("button", {name: "Arrow right"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\x1b[1;3C");
    fireEvent.click(screen.getByRole("button", {name: "ctrl"}));
    fireEvent.click(screen.getByRole("button", {name: "backspace"}));
    expect(mocks.write).toHaveBeenLastCalledWith("ssh", "\b");
  });
  it("stages only bounded drafts for this exact session and preserves existing text without sending", () => {
    mount();
    for (const detail of [null, {sessionId: "other", text: "wrong"}, {sessionId: "ssh", text: 42}, {sessionId: "ssh", text: "a".repeat(65537)}]) {
      act(() => {window.dispatchEvent(new CustomEvent("lazysh-prompt-draft", {detail}));});
    }
    expect(screen.queryByLabelText("Compose text")).toBeNull();
    act(() => {window.dispatchEvent(new CustomEvent("lazysh-prompt-draft", {detail: {sessionId: "ssh", text: "Review file.ts:7"}}));});
    const input = screen.getByLabelText("Compose text") as HTMLTextAreaElement;
    expect(input.value).toBe("Review file.ts:7");
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, {target: {value: "My existing prompt"}});
    act(() => {window.dispatchEvent(new CustomEvent("lazysh-prompt-draft", {detail: {sessionId: "ssh", text: "Image: /tmp/photo.png"}}));});
    expect(input.value).toBe("My existing prompt\n\nImage: /tmp/photo.png");
    fireEvent.change(input, {target: {value: "x".repeat(65530)}});
    act(() => {window.dispatchEvent(new CustomEvent("lazysh-prompt-draft", {detail: {sessionId: "ssh", text: "overflow"}}));});
    expect(input.value).toBe("x".repeat(65530));
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it('optionally dismisses at the local bottom after deliberate bottomward travel without terminal input',()=>{
    const {focused,touch,wheels,area}=overscrollFixture();
    try {
      touch('touchstart',100,200);touch('touchmove',100,170);
      expect(terminal.blur).not.toHaveBeenCalled();expect(wheels.map(event=>event.deltaY)).toEqual([30]);
      touch('touchmove',100,152);touch('touchmove',100,130);touch('touchend',100,130);
      expect(terminal.blur).toHaveBeenCalledOnce();expect(mocks.write).not.toHaveBeenCalled();expect(mocks.writeSequence).not.toHaveBeenCalled();
      expect(terminal.paste).not.toHaveBeenCalled();expect(document.activeElement).not.toBe(area);
    } finally {focused.mockRestore();}
  });
  it.each(['off','historyward','short','horizontal','not-bottom','alternate','tracking','unknown-buffer','nonempty','readonly','composition','selection','multitouch','cancel','hidden','access','blur','input','inactive','disconnected','session','terminal'] as const)('preserves scroll without dismissing for %s',boundary=>{
    const fixture=overscrollFixture(boundary!=='off');const {focused,touch,canvas,area,view}=fixture;
    let hidden:ReturnType<typeof vi.spyOn>|undefined;
    try {
      touch('touchstart',100,200);touch('touchmove',100,180);
      if(boundary==='not-bottom')Object.assign(terminal.buffer.active,{viewportY:1});
      if(boundary==='alternate'||boundary==='unknown-buffer')Object.assign(terminal.buffer.active,{type:boundary==='alternate'?'alternate':undefined});
      if(boundary==='tracking')terminal.modes.mouseTrackingMode='vt200';
      if(boundary==='nonempty')area.value='owned preedit';
      if(boundary==='readonly')area.readOnly=true;
      if(boundary==='composition')fireEvent.compositionStart(canvas);
      if(boundary==='selection')terminal.hasSelection.mockReturnValue(true);
      if(boundary==='multitouch')canvas.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[{clientX:100,clientY:180},{clientX:140,clientY:180}] as Touch[]}));
      if(boundary==='cancel')touch('touchcancel',100,180);
      if(boundary==='hidden'){hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);fireEvent(document,new Event('visibilitychange'));hidden.mockReturnValue(false);}
      if(boundary==='access')act(()=>{access(true);access();});
      if(boundary==='blur'){fireEvent(window,new Event('blur'));area.focus();}
      if(boundary==='input')fireEvent.input(area,{inputType:'insertText',data:''});
      if(['inactive','disconnected','session','terminal'].includes(boundary))view.rerender(<TerminalPane session={{id:boundary==='session'?'new':'ssh',name:'Host',connected:boundary!=='disconnected',...(()=>{const next=boundary==='terminal'?createMockTerminal():terminal;return {terminal:next,adapter:adapterOf(next)};})()} as unknown as LiveSession} active={boundary!=='inactive'} reportError={vi.fn()} />);
      touch('touchmove',boundary==='horizontal'?180:100,boundary==='historyward'?260:boundary==='short'?160:140);
      expect(terminal.blur, boundary).not.toHaveBeenCalled();expect(mocks.write).not.toHaveBeenCalled();
      expect(terminal.paste).not.toHaveBeenCalled();expect(mocks.writeSequence).not.toHaveBeenCalled();
      if(boundary==='nonempty')expect(area.value).toBe('owned preedit');
      if(['off','historyward','alternate','tracking','unknown-buffer'].includes(boundary))expect(fixture.wheels.map(event=>[event.deltaY,event.clientX,event.clientY])).toEqual([[20,100,200],[boundary==='historyward'?-80:40,100,200]]);
    } finally {hidden?.mockRestore();focused.mockRestore();}
  });
  it.each(['unknown','composing','sending'] as const)('requires explicit idle authority when the IME adapter is %s',state=>{
    const {focused,touch}=overscrollFixture(true,state!=='unknown');
    try {
      if(state!=='unknown')Object.assign((terminal._core as unknown as {_compositionHelper:object})._compositionHelper,{[state==='composing'?'_isComposing':'_isSendingComposition']:true});
      touch('touchstart',100,200);touch('touchmove',100,130);expect(terminal.blur).not.toHaveBeenCalled();expect(mocks.write).not.toHaveBeenCalled();
    } finally {focused.mockRestore();}
  });
  it.each(['buffer','selection','composition','input','focus'] as const)('retires a candidate across transient %s changes even after idle returns',boundary=>{
    vi.useFakeTimers();let changed=()=>{};
    Object.assign(terminal.buffer,{onBufferChange:(listener:()=>void)=>{changed=listener;return{dispose(){}};}});
    const {focused,touch,canvas,area}=overscrollFixture();
    try {
      touch('touchstart',100,200);touch('touchmove',100,180);
      if(boundary==='buffer')changed();
      if(boundary==='selection'){terminal.hasSelection.mockReturnValue(true);fireEvent(document,new Event('selectionchange'));terminal.hasSelection.mockReturnValue(false);}
      if(boundary==='composition'){fireEvent.compositionStart(area);fireEvent.compositionEnd(area);}
      if(boundary==='input')fireEvent.input(area,{inputType:'insertText',data:''});
      if(boundary==='focus'){area.blur();area.focus();}
      act(()=>vi.advanceTimersByTime(100));touch('touchmove',100,140);
      expect(terminal.blur).not.toHaveBeenCalled();expect(mocks.write).not.toHaveBeenCalled();
      expect(canvas.isConnected).toBe(true);
    } finally {focused.mockRestore();}
  });
  it('keeps the optional gesture available with configurable touch bindings and pinch disabled',()=>{
    const {focused,touch}=overscrollFixture();
    try {
      act(()=>savePreferences({...getPreferences(),pinchZoom:false,bodyGestures:{...defaults.bodyGestures}}));
      touch('touchstart',100,200);touch('touchmove',100,152);expect(terminal.blur).toHaveBeenCalledOnce();
      expect(mocks.write).not.toHaveBeenCalled();
    } finally {focused.mockRestore();}
  });
  it('requires a fresh bottom-started gesture after scrolling from history to bottom',()=>{
    const {focused,touch,area}=overscrollFixture();
    try {
      Object.assign(terminal.buffer.active,{viewportY:1});touch('touchstart',100,200);touch('touchmove',100,180);
      Object.assign(terminal.buffer.active,{viewportY:2});touch('touchmove',100,130);expect(terminal.blur).not.toHaveBeenCalled();
      touch('touchend',100,130);area.focus();touch('touchstart',100,200);touch('touchmove',100,152);expect(terminal.blur).toHaveBeenCalledOnce();
    } finally {focused.mockRestore();}
  });
  it("routes vertical touch through xterm wheel handling even with configurable gestures disabled", () => {
    savePreferences({...defaults, pinchZoom: false, gestures: {left:'none',right:'none',up:'none',down:'none'}, bodyGestures: {...defaults.bodyGestures,tap:'none',doubleTap:'none',tripleTap:'none',swipeLeft:'none',swipeRight:'none'}});
    const {view, canvas, wheels, touch} = touchScrollFixture();
    touch('touchstart',100,100);
    expect(touch('touchmove',101,70)).toBe(false);
    touch('touchmove',102,130);
    expect(wheels.map(event=>[event.deltaY,event.clientX,event.clientY])).toEqual([[30,100,100],[-60,100,100]]);
    touch('touchend',102,130);
    touch('touchmove',102,160);
    expect(wheels).toHaveLength(2);
    touch('touchstart',100,100); touch('touchmove',180,103);
    expect(wheels).toHaveLength(2);
    fireEvent.compositionStart(canvas);
    touch('touchstart',100,100); touch('touchmove',100,160);
    expect(wheels).toHaveLength(3);
    fireEvent.compositionEnd(canvas);
    view.rerender(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active={false} reportError={vi.fn()} />);
    touch('touchstart',100,100); touch('touchmove',100,160);
    expect(wheels).toHaveLength(3);
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each(['none','vt200'])('routes selected vertical drags through xterm wheels in %s mode without consuming taps or horizontal selection gestures',mode=>{
    terminal.modes.mouseTrackingMode=mode;
    terminal.hasSelection.mockReturnValue(true);
    const {wheels,touch}=touchScrollFixture();
    touch('touchstart',100,100); touch('touchmove',100,105); touch('touchend',100,105);
    touch('touchstart',100,100); touch('touchmove',180,103); touch('touchend',180,103);
    expect(wheels).toHaveLength(0);
    touch('touchstart',100,100);
    for (const offset of [5,8,15,60]) touch('touchmove',100,100+offset);
    expect(wheels.length).toBeGreaterThan(0);
    expect(terminal.hasSelection()).toBe(true);
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each(['none','x10'])('retains rounded sub-row travel across lifts in %s mode without reversing rounding debt',mode=>{
    terminal.modes.mouseTrackingMode=mode;
    const {wheels,moves,touch}=touchScrollFixture(486);
    const row=20.25;
    for(const segments of [1,360]) {
      moves.length=0;touch('touchstart',100,300);
      for(let step=1;step<=segments;step++)touch('touchmove',100,300-row*9*step/segments);
      expect(moves.reduce((sum,delta)=>sum+delta,0)).toBe(row*9);
      // Normal history scrolls synchronously instead of through a DOM wheel.
      expect(wheels).toHaveLength(0);
      touch('touchend',100,120);
    }
    moves.length=0;touch('touchstart',100,300);touch('touchmove',100,291);
    expect(moves).toHaveLength(0);
    touch('touchmove',100,270);touch('touchmove',100,285);touch('touchmove',100,290);touch('touchmove',100,291);
    expect([...moves]).toEqual([row,-row]);
    touch('touchend',100,290);moves.length=0;
    touch('touchstart',100,300);touch('touchmove',100,289);touch('touchend',100,289);
    touch('touchstart',100,300);touch('touchmove',100,289);
    expect([...moves]).toEqual([row]);
    touch('touchcancel',100,289);moves.length=0;touch('touchmove',100,200);expect(moves).toHaveLength(0);
  });
  it.each(['none','x10','vt200'])('keeps first short drag responsive and repeated travel proportional in %s mode',mode=>{
    terminal.modes.mouseTrackingMode=mode;
    const {moves,touch}=touchScrollFixture(480);
    for(const direction of [-1,1]) {
      touch('touchcancel',100,100);moves.length=0;
      for(let gesture=0;gesture<5;gesture++) {
        touch('touchstart',100,100);touch('touchmove',100,100-direction*16);
        const count=moves.length;touch('touchmove',100,100-direction*16);expect(moves).toHaveLength(count);
        if(gesture===0)expect([...moves]).toEqual(mode==='vt200'?[]:[direction*20]);
        touch('touchend',100,100-direction*16);
      }
      expect(moves.reduce((sum,delta)=>sum+delta,0)).toBe(direction*(mode==='vt200'?4:80));
    }
  });
  it.each(['none','vt200'])('retires short-drag debt at ownership and gesture boundaries in %s mode',mode=>{
    terminal.modes.mouseTrackingMode=mode;
    const {view,canvas,moves,touch,target}=touchScrollFixture(480);
    const show=(id='ssh',active=true,connected=true)=>view.rerender(<TerminalPane session={{id,name:'Host',connected,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active={active} reportError={vi.fn()} />);
    for(const boundary of ['cancel','multitouch','tap','horizontal','mode','height','buffer','scrollback','inactive','disconnect','session','preferences','reader']) {
      terminal.modes.mouseTrackingMode=mode;
      Object.assign(terminal.buffer.active,{type:'normal'});Object.assign(terminal.options,{scrollback:1000});
      target.querySelector('.xterm-screen')!.getBoundingClientRect=()=>({height:480} as DOMRect);
      touch('touchcancel',100,100);show();
      touch('touchstart',100,100);touch('touchmove',100,86);touch('touchend',100,86);
      if(boundary==='cancel')touch('touchcancel',100,86);
      if(boundary==='multitouch')canvas.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,touches:[{identifier:1},{identifier:2}] as Touch[]}));
      if(boundary==='tap'||boundary==='horizontal') {touch('touchstart',100,100);touch('touchmove',boundary==='horizontal'?180:100,boundary==='horizontal'?100:95);touch('touchend',100,100);}
      if(boundary==='mode')terminal.modes.mouseTrackingMode=mode==='none'?'x10':'drag';
      if(boundary==='height')target.querySelector('.xterm-screen')!.getBoundingClientRect=()=>({height:600} as DOMRect);
      if(boundary==='buffer')Object.assign(terminal.buffer.active,{type:'alternate'});
      if(boundary==='scrollback')Object.assign(terminal.options,{scrollback:0});
      if(boundary==='inactive'){show('ssh',false);show();}
      if(boundary==='disconnect'){show('ssh',true,false);show();}
      if(boundary==='session')show('another');
      if(boundary==='preferences')act(()=>savePreferences({...getPreferences(),bodyGestures:{...getPreferences().bodyGestures,tap:'escape'}}));
      if(boundary==='reader'){act(()=>savePreferences({...getPreferences(),screenReader:true}));act(()=>savePreferences({...getPreferences(),screenReader:false}));}
      moves.length=0;touch('touchstart',100,100);touch('touchmove',100,86);
      expect([...moves],boundary).toEqual(mode==='vt200'||boundary==='buffer'||boundary==='scrollback'?[]:[boundary==='height'?25:20]);
      touch('touchcancel',100,86);
    }
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each(['alternate','zero-scrollback'])('keeps untracked %s wheel arrow input on whole notches',route=>{
    const {wheels,touch}=touchScrollFixture(480);
    if(route==='alternate')Object.assign(terminal.buffer.active,{type:'alternate'});
    else Object.assign(terminal.options,{scrollback:0});
    for(let gesture=0;gesture<5;gesture++) {
      touch('touchstart',100,100);touch('touchmove',100,84);touch('touchend',100,84);
      if(gesture===0)expect(wheels).toHaveLength(0);
    }
    expect(wheels.map(event=>[event.deltaY,event.deltaMode])).toEqual(Array.from({length:4},()=>[20,WheelEvent.DOM_DELTA_PIXEL]));
  });
  const herdrDestination={workspace:'w1',tab:'w1:t1',pane:'owned',terminal:'terminal-1',runtimeGeneration:'1',viewport:{x:0,y:0,width:80,height:24}};
  const observedHerdr=(destination:unknown=herdrDestination)=>({kind:'observed',server:'default',destination});
  it('refuses guarded Herdr history when the destination has no runtime generation',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const {runtimeGeneration: _generation,...destination}=herdrDestination;
    mocks.invoke.mockResolvedValueOnce(observedHerdr(destination));
    const {touch,wheels}=touchScrollFixture(480,true);
    await swipe(touch);
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([{kind:'observe'}]);
    expect(wheels).toHaveLength(0);expect(mocks.write).not.toHaveBeenCalled();
  });
  it('sends Herdr touch history through the owned display without wheel or terminal input',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const destination=herdrDestination;
    mocks.invoke.mockResolvedValueOnce(observedHerdr(destination)).mockResolvedValue({kind:'scrolled'});
    const {wheels,touch}=touchScrollFixture(480,true);
    await act(async()=>{touch('touchstart',100,100);touch('touchmove',100,60);touch('touchmove',100,80);touch('touchend',100,80);});
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([
      {kind:'observe'},
      {kind:'scroll_history',destination,x:10,y:5,lines:2},
      {kind:'scroll_history',destination,x:10,y:5,lines:-1},
    ]);
    expect(wheels).toHaveLength(0);expect(mocks.write).not.toHaveBeenCalled();
  });
  it('sends a Herdr history swipe over a native pane to the owned display, with no mouse report or terminal input',async()=>{
    const core=createHeadlessCore({rows:24,columns:80}),adapter=await openNativeTerminalAdapter(core);
    // Herdr draws on the alternate screen and tracks the mouse, so a wheel would reach it as a report.
    await adapter.write!(new TextEncoder().encode('\x1b[?1049h\x1b[?1000h'));
    mocks.invoke.mockImplementation(async(_command,args)=>args?.action?.kind==='observe'?observedHerdr():args?.action?{kind:'scrolled'}:{});
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,attached:{kind:'herdr',name:'owned'},adapter} as unknown as LiveSession} active reportError={vi.fn()}/>);
    const canvas=screen.getByLabelText('Terminal for Host');
    canvas.getBoundingClientRect=()=>({left:0,top:0,width:800,height:480} as DOMRect);
    const touch=(type:string,y:number)=>canvas.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,touches:type==='touchend'?[]:[{identifier:1,clientX:100,clientY:y}] as Touch[]}));
    await act(async()=>{touch('touchstart',100);touch('touchmove',60);touch('touchend',60);});
    expect(mocks.invoke.mock.calls.flatMap(([,args])=>args?.action?[args.action]:[])).toEqual([
      {kind:'observe'}, {kind:'scroll_history',destination:herdrDestination,x:10,y:5,lines:2},
    ]);
    expect(core.mice).toEqual([]);expect(core.inputs).toEqual([]);expect(mocks.write).not.toHaveBeenCalled();
    await adapter.dispose();
  });
  it('coalesces queued Herdr scroll rows without changing their distance',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const destination=herdrDestination;
    mocks.invoke.mockResolvedValueOnce(observedHerdr(destination)).mockResolvedValue({kind:'scrolled'});
    const {touch}=touchScrollFixture(480,true);
    await act(async()=>{touch('touchstart',100,100);touch('touchmove',100,80);touch('touchmove',100,60);touch('touchmove',100,40);});
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([
      {kind:'observe'}, {kind:'scroll_history',destination,x:10,y:5,lines:3},
    ]);
  });
  it('caps a Herdr history request at the native protocol limit',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const destination=herdrDestination;
    mocks.invoke.mockResolvedValueOnce(observedHerdr(destination)).mockResolvedValue({kind:'released'});
    const {touch}=touchScrollFixture(24,true);
    await act(async()=>{touch('touchstart',100,10);touch('touchmove',100,-290);touch('touchend',100,-290);});
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([
      {kind:'observe'}, {kind:'scroll_history',destination,x:10,y:10,lines:200},
    ]);
  });
  it('drops a pending Herdr swipe when access is revoked and leaves physical wheels alone',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    let observe!:(value:unknown)=>void;
    mocks.invoke.mockImplementationOnce(()=>new Promise(resolve=>{observe=resolve;}));
    const {target,wheels,touch}=touchScrollFixture(480,true);
    await act(async()=>{touch('touchstart',100,100);touch('touchmove',100,60);});
    target.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1}));
    expect(wheels).toHaveLength(1);
    access(true);
    await act(async()=>observe(observedHerdr()));
    expect(mocks.invoke).toHaveBeenCalledTimes(1);expect(mocks.write).not.toHaveBeenCalled();
  });
  it('does not apply a Herdr swipe after touch cancellation',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    let observe!:(value:unknown)=>void;
    mocks.invoke.mockImplementationOnce(()=>new Promise(resolve=>{observe=resolve;}));
    const {touch}=touchScrollFixture(480,true);
    await act(async()=>{touch('touchstart',100,100);touch('touchmove',100,60);});
    touch('touchcancel',100,60);
    await act(async()=>observe(observedHerdr()));
    expect(mocks.invoke).toHaveBeenCalledTimes(1);expect(mocks.write).not.toHaveBeenCalled();
  });
  it.each([
    ['tracking','herdr_chat_unavailable'],['alternate','herdr_chat_unavailable'],['tracking','herdr_chat_uncertain'],['tracking','herdr_chat_protocol'],
  ])('scrolls like a wheel in %s mode after guarded history cannot be observed (%s) and reports nothing',async(mode,kind)=>{
    if(mode==='tracking')terminal.modes.mouseTrackingMode='vt200';
    else Object.assign(terminal.buffer.active,{type:'alternate'});
    herdrHistoryFails(kind);
    const reportError=vi.fn(),{wheels,touch}=touchScrollFixture(480,true,reportError);
    await swipe(touch);
    expect(wheels).toHaveLength(0);
    await swipe(touch);
    expect(reportError).not.toHaveBeenCalled();
    expect(wheels.length).toBeGreaterThan(0);
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([{kind:'observe'}]);
  });
  it('keeps trying guarded history after a busy guard and reports it',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    herdrHistoryFails('herdr_chat_busy');
    const reportError=vi.fn(),{wheels,touch}=touchScrollFixture(480,true,reportError);
    await swipe(touch);await swipe(touch);
    expect(reportError).toHaveBeenCalledTimes(2);
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([{kind:'observe'},{kind:'observe'}]);
    expect(wheels).toHaveLength(0);
  });
  it.each(['tracking','alternate'])('reports a failed Herdr history scroll in %s mode without forwarding the swipe into the menu',async mode=>{
    if(mode==='tracking')terminal.modes.mouseTrackingMode='vt200';
    else Object.assign(terminal.buffer.active,{type:'alternate'});
    mocks.invoke.mockResolvedValueOnce(observedHerdr()).mockRejectedValue({kind:'herdr_chat_unavailable',message:'Herdr history unavailable'});
    const reportError=vi.fn(),{wheels,touch}=touchScrollFixture(480,true,reportError);
    await swipe(touch);
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({key:'unavailable'}));
    await uiI18n.changeLanguage('pt-BR');
    expect(uiErrorText(reportError.mock.calls[0][0])).toBe('Indisponível.');
    expect(wheels).toHaveLength(0);expect(mocks.write).not.toHaveBeenCalled();
  });
  const shrink=(target:HTMLElement,rows:number)=>{
    terminal.rows=rows;
    target.querySelector('.xterm-screen')!.getBoundingClientRect=()=>({height:rows*20,width:800,left:0,top:0} as DOMRect);
  };
  it('keeps the mouse reports of a held drag on the same part of a screen the keyboard shortens',()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const {target,wheels,touch}=touchScrollFixture(480);
    touch('touchstart',100,400);touch('touchmove',100,380);
    shrink(target,12);
    touch('touchmove',100,360);
    // Left at y=400 the report clamps to the new last row: the tmux status line, where a wheel switches windows.
    expect(wheels.map(event=>[event.clientX,event.clientY])).toEqual([[100,400],[100,200]]);
    touch('touchend',100,360);
  });
  it('observes the resized Herdr pane again instead of dropping the rest of a held drag',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const reportError=vi.fn(),stale={kind:'herdr_chat_stale'};
    const resized={...herdrDestination,viewport:{...herdrDestination.viewport,height:12}};
    mocks.invoke.mockResolvedValueOnce(observedHerdr()).mockResolvedValueOnce({kind:'released'}).mockRejectedValueOnce(stale)
      .mockResolvedValueOnce(observedHerdr(resized)).mockResolvedValue({kind:'released'});
    const {target,touch}=touchScrollFixture(480,true,reportError);
    await act(async()=>{touch('touchstart',100,400);touch('touchmove',100,380);});
    shrink(target,12);
    await act(async()=>{touch('touchmove',100,360);});
    await act(async()=>{touch('touchmove',100,340);touch('touchend',100,340);});
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action)).toEqual([
      {kind:'observe'}, {kind:'scroll_history',destination:herdrDestination,x:10,y:20,lines:1},
      {kind:'scroll_history',destination:herdrDestination,x:10,y:10,lines:1},
      {kind:'observe'}, {kind:'scroll_history',destination:resized,x:10,y:10,lines:1},
    ]);
    expect(reportError).not.toHaveBeenCalled();
  });
  it('observes Herdr again when only the container has shrunk and a Mosh grid is still waiting for the server',async()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const reportError=vi.fn();
    mocks.invoke.mockResolvedValueOnce(observedHerdr()).mockRejectedValueOnce({kind:'herdr_chat_stale'}).mockResolvedValueOnce(observedHerdr()).mockResolvedValue({kind:'released'});
    const {touch}=touchScrollFixture(480,true,reportError);
    await act(async()=>{touch('touchstart',100,400);});
    mocks.propose.mockReturnValue({cols:80,rows:12});
    await act(async()=>{touch('touchmove',100,380);});
    await act(async()=>{touch('touchmove',100,360);touch('touchend',100,360);});
    expect(mocks.invoke.mock.calls.map(([,args])=>args.action.kind)).toEqual(['observe','scroll_history','observe','scroll_history']);
    expect(reportError).not.toHaveBeenCalled();
  });
  it.each([
    ['the screen kept its size',false,herdrDestination],
    ['another pane took the focus',true,{...herdrDestination,pane:'other',terminal:'terminal-2'}],
  ] as const)('drops a stale Herdr drag when %s',async(_name,resize,next)=>{
    terminal.modes.mouseTrackingMode='vt200';
    const reportError=vi.fn();
    mocks.invoke.mockResolvedValueOnce(observedHerdr()).mockRejectedValueOnce({kind:'herdr_chat_stale'}).mockResolvedValue(observedHerdr(next));
    const {target,touch}=touchScrollFixture(480,true,reportError);
    if(resize){
      await act(async()=>{touch('touchstart',100,400);});
      shrink(target,12);
      await act(async()=>{touch('touchmove',100,380);});
    } else await act(async()=>{touch('touchstart',100,400);touch('touchmove',100,380);});
    await act(async()=>{touch('touchmove',100,360);});
    await act(async()=>{touch('touchmove',100,340);touch('touchend',100,340);});
    expect(mocks.invoke.mock.calls.filter(([,args])=>args.action.kind==='scroll_history')).toHaveLength(1);
    expect(reportError).toHaveBeenCalledTimes(1);
  });
  it('does not carry capped whole notches from an ended drag into a new gesture',()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const {wheels,touch}=touchScrollFixture(480);
    touch('touchstart',100,1500);touch('touchmove',100,300);touch('touchend',100,300);
    wheels.length=0;touch('touchstart',100,100);touch('touchmove',100,86);
    expect(wheels).toHaveLength(0);
  });
  it('uses touch distance rather than move frequency for mouse wheel notches, preserving direction and gesture ownership',()=>{
    terminal.modes.mouseTrackingMode='vt200';
    const {wheels,touch}=touchScrollFixture(480);
    for(const segments of [1,2,8,48]) {
      wheels.length=0;touch('touchstart',100,300);
      for(let step=1;step<=segments;step++)touch('touchmove',100,300-180*step/segments);
      expect(wheels.map(event=>[event.deltaY,event.deltaMode,event.clientX,event.clientY])).toEqual(Array.from({length:9},()=>[1,WheelEvent.DOM_DELTA_LINE,100,300]));
      touch('touchend',100,120);
    }
    wheels.length=0;touch('touchstart',100,300);touch('touchmove',100,290);
    expect(wheels).toHaveLength(0);
    touch('touchmove',100,295);touch('touchmove',100,310);
    expect(wheels.map(event=>event.deltaY)).toEqual([-1]);
    touch('touchcancel',100,310);touch('touchmove',100,100);
    expect(wheels).toHaveLength(1);
    wheels.length=0;touch('touchstart',100,100);
    for(let step=1;step<=20;step++)touch('touchmove',100+step*.8,100-step);
    expect(wheels.map(event=>event.deltaY)).toEqual([1]);
    touch('touchend',116,80);
    wheels.length=0;touch('touchstart',100,1500);touch('touchmove',100,300);
    expect(wheels).toHaveLength(Math.ceil(innerHeight/20));
    touch('touchmove',100,299);expect(wheels).toHaveLength(60);
    touch('touchend',100,299);wheels.length=0;
    touch('touchstart',100,300);touch('touchmove',100,290);expect(wheels).toHaveLength(0);
  });
  it('keeps one continuous drag routed to its original pane across boundaries and reversal until end or cancel', () => {
    const {wheels, touch} = touchScrollFixture();
    touch('touchstart',140,180);
    const trace=[[142,168],[144,145],[245,100],[280,55],[281,12],[280,90],[141,190]];
    for (const [x,y] of trace) expect(touch('touchmove',x,y)).toBe(false);
    // Herdr dispatches each wheel to the pane under that report's coordinates.
    const originalPane = wheels.filter(event=>event.clientX>=80&&event.clientX<200&&event.clientY>=120&&event.clientY<300);
    expect(originalPane).toHaveLength(trace.length);
    expect(wheels.map(event=>[event.clientX,event.clientY])).toEqual(trace.map(()=>[140,180]));
    expect(wheels.map(event=>event.deltaY)).toEqual([12,23,45,45,43,-78,-100]);
    touch('touchend',141,190); touch('touchmove',141,210);
    expect(wheels).toHaveLength(trace.length);
    touch('touchstart',310,240); touch('touchmove',315,200);
    expect([wheels.at(-1)!.clientX,wheels.at(-1)!.clientY,wheels.at(-1)!.deltaY]).toEqual([310,240,40]);
    touch('touchcancel',315,200); touch('touchmove',315,100);
    expect(wheels).toHaveLength(trace.length+1);
    expect(mocks.write).not.toHaveBeenCalled();
  });
  it("preserves system touch gestures in screen-reader mode and reserves configured multitouch", () => {
    savePreferences({...defaults, screenReader: true});
    const view = mount();
    let canvas = screen.getByLabelText("Terminal for Host");
    expect(canvas.style.touchAction).toBe("auto");
    expect(canvas.classList.contains("terminal-screen-reader")).toBe(true);
    const accessiblePinch = new TouchEvent("touchmove", {bubbles: true, cancelable: true, touches: [{identifier: 1}, {identifier: 2}] as Touch[]});
    canvas.dispatchEvent(accessiblePinch);
    expect(accessiblePinch.defaultPrevented).toBe(false);
    view.unmount();
    savePreferences({...defaults});
    mount();
    canvas = screen.getByLabelText("Terminal for Host");
    expect(canvas.classList.contains("terminal-screen-reader")).toBe(false);
    const oneTouch = new TouchEvent("touchmove", {bubbles: true, cancelable: true, touches: [{identifier: 1}] as Touch[]});
    canvas.dispatchEvent(oneTouch);
    expect(oneTouch.defaultPrevented).toBe(false);
    const twoTouches = new TouchEvent("touchmove", {bubbles: true, cancelable: true, touches: [{identifier: 1}, {identifier: 2}] as Touch[]});
    canvas.dispatchEvent(twoTouches);
    expect(twoTouches.defaultPrevented).toBe(true);
  });
  it("handles two-touch swipes without changing font size, and clamps pinch zoom", () => {
    savePreferences({...defaults, gestures: {...defaults.gestures, left: "tab"}});
    mount();
    const canvas = screen.getByLabelText("Terminal for Host");
    swipeTwoLeft(canvas);
    expect(mocks.write).toHaveBeenCalledWith("ssh", "\t");
    expect(getPreferences().fontSize).toBe(14);
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 100, clientY: 100});
    fireEvent.pointerDown(canvas, {pointerId: 2, pointerType: "touch", clientX: 200, clientY: 100});
    fireEvent.pointerMove(canvas, {pointerId: 1, pointerType: "touch", clientX: 0, clientY: 100});
    fireEvent.pointerMove(canvas, {pointerId: 2, pointerType: "touch", clientX: 300, clientY: 100});
    expect(getPreferences().fontSize).toBe(32);
    fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: "touch", clientX: 0, clientY: 100});
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });
  it("leaves selection, composition and single-touch gestures alone; sends configured chords only on click", () => {
    savePreferences({...defaults, gestures: {...defaults.gestures, left: "tab"}, chords: [{label: "Next window", keys: "Ctrl+b n"}]});
    mount();
    const canvas = screen.getByLabelText("Terminal for Host");
    terminal.hasSelection.mockReturnValue(true);
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 100});
    fireEvent.pointerDown(canvas, {pointerId: 2, pointerType: "touch", clientX: 200});
    fireEvent.pointerMove(canvas, {pointerId: 2, pointerType: "touch", clientX: 400});
    expect(getPreferences().fontSize).toBe(14);
    terminal.hasSelection.mockReturnValue(false);
    fireEvent.compositionStart(canvas);
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 100});
    fireEvent.pointerDown(canvas, {pointerId: 2, pointerType: "touch", clientX: 200});
    fireEvent.pointerUp(canvas, {pointerId: 2, pointerType: "touch", clientX: 400});
    expect(getPreferences().fontSize).toBe(14);
    fireEvent.compositionEnd(canvas);
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 100});
    fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: "touch", clientX: 0});
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
    pressMore("Next window");
    expect(mocks.writeSequence).toHaveBeenCalledWith("ssh", ["\x02","n"]);
  });
  it("requires one explicit approval per remote clipboard write and ignores read requests", () => {
    mount();
    act(() => {osc("c;?");});
    expect(screen.queryByRole("region", {name: "Remote clipboard request"})).toBeNull();
    act(() => {osc("c;aGVsbG8=");});
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    // A later escape cannot replace the exact text the user is reviewing.
    act(() => {osc("c;c3dhcHBlZA==");});
    expect(screen.getByText("hello")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", {name: "Allow this copy"}));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("hello");
    act(() => {osc("c;c2Vjb25k");});
    fireEvent.click(screen.getByRole("button", {name: "Deny"}));
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
  });
  it("opens a tapped http(s) URL at once, with no confirmation, and never a non-HTTP one", async () => {
    mount();
    act(() => {mocks.link?.(new MouseEvent("click"), "javascript:alert(1)");});
    act(() => {mocks.link?.(new MouseEvent("click"), "file:///etc/passwd");});
    expect(mocks.openWebUrl).not.toHaveBeenCalled();
    act(() => {mocks.link?.(new MouseEvent('click'), 'HTTPS://Example.COM');});
    // The link is checked for a sign-in redirect first, so the opener runs a moment after the tap.
    await waitFor(() => expect(mocks.openWebUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
  });
  it("reports a link the OS browser cannot open", async () => {
    mocks.openWebUrl.mockRejectedValue('No browser is installed.');
    const reportError = vi.fn();
    render(<TerminalPane session={{id: 'ssh', name: 'Host', connected: true, terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={reportError} />);
    act(() => {mocks.link?.(new MouseEvent('click'), 'https://example.com/a');});
    await waitFor(() => expect(reportError).toHaveBeenCalledWith('No browser is installed.'));
  });
  it("shows the full target in a menu for a held or right-clicked URL: Copy and Open, Open on host only when the Host browser is on, and nothing for a non-HTTP target", async () => {
    mount();
    act(() => {mocks.menu?.('javascript:alert(1)', {x: 5, y: 5, pointer: 'mouse'});});
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => {mocks.menu?.('https://example.com/a?q=1#frag', {x: 5, y: 5, pointer: 'mouse'});});
    expect(screen.getByRole('menu', {name: 'https://example.com/a?q=1#frag'})).toBeTruthy();
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy', 'Open']);
    expect(mocks.openWebUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Copy'}));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://example.com/a?q=1#frag');
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => {mocks.menu?.('https://example.com/a', {x: 5, y: 5, pointer: 'mouse'});});
    fireEvent.click(screen.getByRole('menuitem', {name: 'Open'}));
    await waitFor(() => expect(mocks.openWebUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/a'));
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it("offers Open on host in the link menu only when the Host browser is on, and a tap asks for exactly that link", () => {
    const heard = vi.fn();
    const off = onHostBrowserOpenRequest(heard);
    mount({hostBrowserOffered: true});
    act(() => {mocks.menu?.('https://example.com/a?x=1', {x: 5, y: 5, pointer: 'mouse'});});
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy', 'Open', 'Open on host']);
    expect(heard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Open on host'}));
    expect(heard).toHaveBeenCalledExactlyOnceWith({sessionId: 'ssh', url: 'https://example.com/a?x=1'});
    expect(mocks.openWebUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    off();
  });
  it("rejects userinfo, ambiguous URLs and non-browser protocols before confirmation", () => {
    for (const uri of ['https://user:pass@example.com', 'https://@example.com', 'https:///example.com', 'https://example.com\\@evil.example', 'https://exa\nmple.com', 'https://example.com:99999', 'file:///tmp/file', 'javascript:alert(1)', 'mailto:user@example.com', `https://example.com/${'x'.repeat(4096)}`]) expect(terminalWebUrl(uri)).toBeUndefined();
    expect(terminalWebUrl('http://localhost:3000/@user?x=%20')).toBe('http://localhost:3000/@user?x=%20');
  });
  it("pastes a snippet into the terminal without opening the composer or touching a draft, then searches retained history", async () => {
    savePreferences({...defaults, snippets: [{label: "project", text: "cd hello"}]});
    mount();
    pressMore("Compose");
    fireEvent.change(screen.getByLabelText("Compose text"), {target: {value: "你好"}});
    fireEvent.click(screen.getByRole("button", {name: "Close composer"}));
    pressMore("project");
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith("cd hello"));
    expect(screen.queryByLabelText("Compose text")).toBeNull();
    pressMore("Compose");
    expect((screen.getByLabelText("Compose text") as HTMLTextAreaElement).value).toBe("你好");
    fireEvent.click(screen.getByRole("button", {name: "Send"}));
    expect(terminal.paste).toHaveBeenCalledWith("你好");
    fireEvent.click(screen.getByRole("button", {name: "Close composer"}));
    pressMore("Find");
    fireEvent.change(screen.getByLabelText("Search terminal history"), {target: {value: "world"}});
    fireEvent.click(screen.getByRole("button", {name: "Next"}));
    expect(terminal.scrollToLine).toHaveBeenCalledWith(1);
    expect(within(screen.getByLabelText("Search terminal history").closest("form")!).getByRole("status").textContent).toBe("Match on line 2");
  });
});

function pendingZellijNavigation() {
  let reject!: (error: unknown) => void;
  mocks.zellijNavigate.mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
  const reportError = vi.fn();
  const session = {id:'ssh',name:'Host',connected:true,attached:{kind:'zellij',name:'test'},terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
  const view = render(<TerminalPane session={session} active reportError={reportError} />);
  return {reject: (error: unknown) => reject(error), reportError, session, view, canvas: screen.getByLabelText('Terminal for Host')};
}
function swipeTwoLeft(canvas: HTMLElement, releaseSecond = true) {
  fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: "touch", clientX: 100, clientY: 100});
  fireEvent.pointerDown(canvas, {pointerId: 2, pointerType: "touch", clientX: 200, clientY: 100});
  fireEvent.pointerMove(canvas, {pointerId: 1, pointerType: "touch", clientX: 0, clientY: 100});
  fireEvent.pointerMove(canvas, {pointerId: 2, pointerType: "touch", clientX: 100, clientY: 100});
  fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: "touch", clientX: 0, clientY: 100});
  if (releaseSecond) fireEvent.pointerUp(canvas, {pointerId: 2, pointerType: "touch", clientX: 100, clientY: 100});
}

function LocaleTerminal() {
  useUi();
  const [session]=useState(()=>({id:"ssh",name:"Host <raw> {{name}} 中文",connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession));
  const [error,setError]=useState<UiErrorCause>("");
  return <><TerminalPane session={session} active reportError={setError}/>{error && <p role="alert">{uiErrorText(error)}</p>}</>;
}
it('shows the sign-in tunnel guidance and leaves the browser closed when a callback has no tunnel',async()=>{
  mocks.inspectAuthUrl.mockResolvedValueOnce({callbackPorts:[8085]});
  render(<LocaleTerminal/>);
  act(()=>{mocks.link!(new MouseEvent('click'),'https://example.com/sign-in');});
  const alert=await screen.findByRole('alert');
  expect(alert.textContent).toContain('localhost:8085 on the host. Allow the sign-in tunnel in the banner first');
  expect(mocks.openAuthUrl).not.toHaveBeenCalled();
  expect(mocks.openWebUrl).not.toHaveBeenCalled();
});
it.each([
  ["pt-BR","Compor","Compor texto","Enviar"],
  ["es","Redactar","Redactar texto","Enviar"],
] as const)("renders actual %s terminal controls while retaining draft and terminal identity",async(locale,compose,label,paste)=>{
  render(<LocaleTerminal/>);
  const canvas=document.querySelector(".terminal-canvas");
  const registrations=terminal.parser.registerOscHandler.mock.calls.length;
  await act(async()=>{await uiI18n.changeLanguage(locale);});
  fireEvent.click(screen.getByRole("button",{name:compose}));
  const draft=screen.getByRole("textbox",{name:label});
  fireEvent.change(draft,{target:{value:"raw Ctrl+b <draft> {{name}} 中文"}});draft.focus();
  await act(async()=>{await uiI18n.changeLanguage("en");});
  expect(screen.getByRole("textbox",{name:"Compose text"})).toBe(draft);
  expect((draft as HTMLTextAreaElement).value).toBe("raw Ctrl+b <draft> {{name}} 中文");expect(document.activeElement).toBe(draft);
  expect(document.querySelector(".terminal-canvas")).toBe(canvas);
  expect(terminal.parser.registerOscHandler).toHaveBeenCalledTimes(registrations);
  expect(terminal.paste).not.toHaveBeenCalled();expect(mocks.write).not.toHaveBeenCalled();
  await act(async()=>{await uiI18n.changeLanguage(locale);});
  fireEvent.click(screen.getByRole("button",{name:paste}));
  expect(terminal.paste).toHaveBeenCalledWith("raw Ctrl+b <draft> {{name}} 中文");
});

it('retains search result, modifier state and exact input bytes across language changes',async()=>{
  render(<LocaleTerminal/>);
  const ctrl=screen.getByRole('button',{name:'ctrl'});fireEvent.click(ctrl);fireEvent.click(ctrl);
  pressMore('Find');
  const input=screen.getByRole('textbox',{name:'Search terminal history'});
  fireEvent.change(input,{target:{value:'world'}});input.focus();fireEvent.submit(input.closest('form')!);
  expect(screen.getByText('Match on line 2')).toBeTruthy();
  await act(async()=>{await uiI18n.changeLanguage('pt-BR');});
  expect(screen.getByText('Resultado na linha 2')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'Buscar no histórico do terminal'})).toBe(input);
  expect((input as HTMLInputElement).value).toBe('world');expect(document.activeElement).toBe(input);
  expect(terminal.select).toHaveBeenCalledTimes(1);expect(mocks.write).not.toHaveBeenCalled();
  await act(async()=>{await uiI18n.changeLanguage('es');});
  expect(screen.getByText('Coincidencia en la línea 2')).toBeTruthy();
  expect(ctrl.getAttribute('aria-label')).toBe('ctrl · bloqueado');
  fireEvent.click(screen.getByRole('button',{name:'c'}));expect(mocks.write).toHaveBeenCalledWith('ssh','\x03');
  fireEvent.change(input,{target:{value:'raw-no-match'}});fireEvent.submit(input.closest('form')!);
  await act(async()=>{await uiI18n.changeLanguage('en');});
  expect(screen.getByText('No match in retained history.')).toBeTruthy();
});
it('asks a backend that searches its whole buffer and shows each answer when it arrives',async()=>{
  const adapter=adapterOf(terminal) as TerminalAdapter;
  const searchBuffer=vi.fn<NonNullable<TerminalAdapter['searchBuffer']>>(async()=>({row:41,column:0,length:5}));
  adapter.searchBuffer=searchBuffer;
  try {
    render(<LocaleTerminal/>);
    pressMore('Find');
    fireEvent.change(screen.getByRole('textbox',{name:'Search terminal history'}),{target:{value:'world'}});
    const next=()=>act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Next'}));});
    await next();
    expect(screen.getByText('Match on line 42')).toBeTruthy();
    expect(terminal.scrollToLine).toHaveBeenCalledWith(41);
    searchBuffer.mockRejectedValueOnce(new Error('the core is gone'));
    await next();
    expect(screen.getByText('No match in retained history.')).toBeTruthy();
    expect(searchBuffer.mock.calls).toEqual([['world',1,undefined],['world',1,41]]);
  } finally { delete adapter.searchBuffer; }
});
it('keeps one explicit OSC copy through a held write and retranslates only its local failure',async()=>{
  let reject!:(error:Error)=>void;
  vi.mocked(navigator.clipboard.writeText).mockImplementationOnce(()=>new Promise<void>((_resolve,fail)=>{reject=fail;}));
  render(<LocaleTerminal/>);
  const raw='raw Ctrl+b {{clipboard}} 中文';
  act(()=>{osc(`c;${btoa(String.fromCharCode(...new TextEncoder().encode(raw)))}`);});
  const region=screen.getByRole('region',{name:'Remote clipboard request'});
  await act(async()=>{await uiI18n.changeLanguage('pt-BR');});
  expect(screen.getByRole('region',{name:'Solicitação remota da área de transferência'})).toBe(region);
  expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Permitir esta cópia'}));
  await act(async()=>{await uiI18n.changeLanguage('es');});
  expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);expect(navigator.clipboard.writeText).toHaveBeenCalledWith(raw);
  await act(async()=>{reject(new Error('owned clipboard rejection'));});
  expect(screen.getByRole('alert').textContent).toContain('El acceso al portapapeles no estaba disponible.');
  await act(async()=>{await uiI18n.changeLanguage('en');});
  expect(screen.getByRole('alert').textContent).toBe('Clipboard access was unavailable. Use your system copy menu.');
  expect(terminal.parser.registerOscHandler.mock.calls.filter(([code])=>code===52)).toHaveLength(1);
  expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
});
it('retains a held paste and a failed link open without translating raw diagnostics',async()=>{
  let resolve!:(text:string)=>void;
  vi.mocked(navigator.clipboard.readText).mockImplementationOnce(()=>new Promise<string>(done=>{resolve=done;}));
  render(<LocaleTerminal/>);
  fireEvent.click(screen.getByRole('button',{name:'paste'}));
  await act(async()=>{await uiI18n.changeLanguage('pt-BR');});
  expect(navigator.clipboard.readText).toHaveBeenCalledTimes(1);expect(terminal.paste).not.toHaveBeenCalled();
  await act(async()=>{resolve('raw <paste> {{text}} 中文');});
  expect(terminal.paste).toHaveBeenCalledWith('raw <paste> {{text}} 中文');
  let reject!:(error:string)=>void;
  mocks.openWebUrl.mockImplementationOnce(()=>new Promise<void>((_resolve,fail)=>{reject=fail;}));
  act(()=>{mocks.link!(new MouseEvent('click'),'https://example.com/raw');});
  await waitFor(()=>expect(mocks.openWebUrl).toHaveBeenCalledTimes(1));
  await act(async()=>{await uiI18n.changeLanguage('es');});
  expect(mocks.openWebUrl).toHaveBeenCalledTimes(1);expect(mocks.openWebUrl).toHaveBeenCalledWith('https://example.com/raw');
  const raw='RAW denied <native> {{token}} 中文';await act(async()=>{reject(raw);});
  expect(screen.getByRole('alert').textContent).toBe(raw);
  await act(async()=>{await uiI18n.changeLanguage('en');});
  expect(screen.getByRole('alert').textContent).toBe(raw);expect(mocks.openWebUrl).toHaveBeenCalledTimes(1);
});

it('rerenders retained font warning data without recreating its node or terminal handlers',async()=>{
  const fonts=await import('./fonts');
  const snapshot={...fonts.getDeviceFonts(),selection:{primary:'11111111-1111-4111-8111-111111111111'},warnings:[{kind:'missing',role:'primary'} as const]};
  const subscription=vi.spyOn(fonts,'useDeviceFonts').mockReturnValue(snapshot);
  try {
    mount();const note=screen.getByRole('note');const addons=terminal.loadAddon.mock.calls.length;
    const handlers=terminal.parser.registerOscHandler.mock.calls.length;
    for(const locale of ['pt-BR','es','en']){
      await act(async()=>{await uiI18n.changeLanguage(locale);});
      expect(screen.getByRole('note')).toBe(note);
      expect(note.textContent).toBe(fonts.fontWarningText(snapshot.warnings[0]));
      expect(terminal.loadAddon).toHaveBeenCalledTimes(addons);
      expect(terminal.parser.registerOscHandler).toHaveBeenCalledTimes(handlers);
      expect(mocks.write).not.toHaveBeenCalled();expect(mocks.writeSequence).not.toHaveBeenCalled();
    }
  }finally{subscription.mockRestore();}
});

it.each(['key','chord'] as const)('retains a synchronous %s parser cause without repeating terminal dispatch',async(branch)=>{
  const parser=await import('./preferences');const{LocalUiError}=await import('./i18n/localError');
  savePreferences({...defaults,chords:[{label:'Parser fixture',keys:'C-z 2'}]});render(<LocaleTerminal/>);
  if(branch==='key')fireEvent.click(screen.getByRole('button',{name:'ctrl'}));
  const parse=vi.spyOn(parser,branch==='key'?'parseChord':'parseChordSteps').mockImplementation(()=>{throw new LocalUiError('validationUnknownKeyValue1','{{<literal>}}');});
  try{
    if(branch==='key')fireEvent.click(screen.getByRole('button',{name:'tab'}));else pressMore('Parser fixture');
    expect(parse).toHaveBeenCalledTimes(1);
    for(const locale of ['pt-BR','es','en']){
      await act(async()=>{await uiI18n.changeLanguage(locale);});
      expect(screen.getByRole('alert').textContent).toBe((await import('./i18n/core')).t('validationUnknownKeyValue1',{value1:'{{<literal>}}'}));
      expect(parse).toHaveBeenCalledTimes(1);expect(mocks.write).not.toHaveBeenCalled();expect(mocks.writeSequence).not.toHaveBeenCalled();
    }
  }finally{parse.mockRestore();}
});
it.each(['key','chord'] as const)('preserves the original raw formatting of the synchronous %s parser catch',async(branch)=>{
  const parser=await import('./preferences');const raw=new Error('RAW parser <{{literal}}>');
  savePreferences({...defaults,chords:[{label:'Raw parser fixture',keys:'F4'}]});render(<LocaleTerminal/>);
  if(branch==='key')fireEvent.click(screen.getByRole('button',{name:'ctrl'}));
  const parse=vi.spyOn(parser,branch==='key'?'parseChord':'parseChordSteps').mockImplementation(()=>{throw raw;});
  try{
    if(branch==='key')fireEvent.click(screen.getByRole('button',{name:'tab'}));else pressMore('Raw parser fixture');
    await act(async()=>{await uiI18n.changeLanguage('es');});
    expect(screen.getByRole('alert').textContent).toBe(branch==='key'?String(raw):raw.message);
  }finally{parse.mockRestore();}
});


describe("extended touch toolbar", () => {
  it("keeps Tab, arrows and Attach momentary and dispatches only once after a touch release", () => {
    vi.useFakeTimers(); const onOpenAttachments=vi.fn();
    render(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active reportError={vi.fn()} onOpenAttachments={onOpenAttachments} />);
    for (const name of ['tab','Arrow right','Attach']) {
      const button=screen.getByRole('button',{name});
      fireEvent.pointerDown(button,{pointerId:11,pointerType:'touch'});
      fireEvent.pointerUp(button,{pointerId:11,pointerType:'touch'}); fireEvent.click(button,{detail:1});
      expect(button.getAttribute('aria-pressed')).toBeNull();
      act(()=>vi.advanceTimersByTime(1200));
    }
    expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\t','\x1b[C']);
    expect(onOpenAttachments).toHaveBeenCalledOnce();
  });
  it("cycles Control and Alt locks, consumes one-shot Shift, and sends named keys", () => {
    savePreferences({...defaults, toolbar:[...defaults.toolbar,"altgr","F12","PageUp",","]}); mount();
    const key=(name:string)=>screen.getByRole('button',{name});
    fireEvent.click(key('ctrl')); fireEvent.click(key('ctrl'));
    expect(key('ctrl · lock').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(key('F12')); fireEvent.click(key('PageUp'));
    expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\x1b[24;5~','\x1b[5;5~']);
    fireEvent.click(key('ctrl · lock')); fireEvent.click(key('Shift')); fireEvent.click(key('Arrow left'));
    expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[1;2D');
    expect(key('Shift').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(key('Shift'));fireEvent.click(key('tab')); expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[Z');
    expect(key('Shift').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(key('AltGr')); fireEvent.click(key('Arrow right'));
    expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[1;7C');
    fireEvent.click(key(',')); expect(mocks.write).toHaveBeenLastCalledWith('ssh',',');
    fireEvent.click(key('ctrl')); fireEvent.click(key('ctrl')); fireEvent.click(key('AltGr'));
    expect(key('ctrl · lock').getAttribute('aria-pressed')).toBe('true');
    expect(key('Alt').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(key('PageUp')); expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[5;7~');
  });
  it('keeps the initial Shift snapshot for one held toolbar key without lending it to another key',()=>{
    vi.useFakeTimers();mount();const shift=screen.getByRole('button',{name:'Shift'}),left=screen.getByRole('button',{name:'Arrow left'});
    fireEvent.click(shift);fireEvent.pointerDown(left,{pointerId:7});act(()=>vi.advanceTimersByTime(560));
    expect(mocks.write.mock.calls.map(call=>call[1])).toEqual(['\x1b[1;2D','\x1b[1;2D','\x1b[1;2D']);expect(shift.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button',{name:'Arrow right'}));expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[C');
    act(()=>vi.advanceTimersByTime(80));expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[1;2D');
    fireEvent.pointerUp(left,{pointerId:7});fireEvent.click(left,{detail:1});act(()=>vi.advanceTimersByTime(800));expect(mocks.write).toHaveBeenCalledTimes(5);
    fireEvent.click(left);expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[D');
  });
  it.each(['cancel','blur','inactive','disconnect','lock'] as const)('retires held Shift at the %s boundary without leaking it to the next key',boundary=>{
    vi.useFakeTimers();const owner=mountInputOwner();const left=screen.getByRole('button',{name:'Arrow left'});
    fireEvent.click(screen.getByRole('button',{name:'Shift'}));fireEvent.pointerDown(left,{pointerId:17});act(()=>vi.advanceTimersByTime(400));
    expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[1;2D');
    if(boundary==='cancel')fireEvent.pointerCancel(left,{pointerId:17});
    else if(boundary==='blur')fireEvent.blur(left);
    else if(boundary==='lock'){act(()=>access(true));act(()=>access(false));}
    else {
      owner.view.rerender(<TerminalPane session={boundary==='disconnect'?{...owner.session,connected:false}:owner.session} active={boundary!=='inactive'} reportError={owner.reportError} />);
      owner.view.rerender(<TerminalPane session={owner.session} active reportError={owner.reportError} />);
    }
    act(()=>vi.advanceTimersByTime(800));expect(mocks.write).toHaveBeenCalledOnce();
    if(boundary==='lock'){fireEvent.click(screen.getByRole('button',{name:'Arrow right'}));expect(mocks.write).toHaveBeenCalledOnce();owner.view.unmount();terminal=createMockTerminal();mountInputOwner();}
    fireEvent.click(screen.getByRole('button',{name:'Arrow right'}));expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[C');
  });
  it("repeats held navigation and stops on pointer cancellation and inactive sessions", () => {
    vi.useFakeTimers(); const view=mount();
    const left=screen.getByRole('button',{name:'Arrow left'});
    fireEvent.pointerDown(left,{pointerId:7});
    expect(mocks.write).not.toHaveBeenCalled();
    act(()=>vi.advanceTimersByTime(560)); expect(mocks.write).toHaveBeenCalledTimes(3);
    fireEvent.pointerCancel(left,{pointerId:7}); act(()=>vi.advanceTimersByTime(800)); expect(mocks.write).toHaveBeenCalledTimes(3);
    fireEvent.pointerDown(left,{pointerId:8});
    view.rerender(<TerminalPane session={{id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession} active={false} reportError={vi.fn()} />);
    act(()=>vi.advanceTimersByTime(800)); expect(mocks.write).toHaveBeenCalledTimes(3);
  });
  it.each((["pending", "repeating"] as const).flatMap(phase=>[true,false].map(notify=>({phase,notify}))))("cancels a $phase held key when hidden (visibility event=$notify)", ({phase,notify}) => {
    vi.useFakeTimers(); mount();
    for (const name of ['ctrl','Alt']) {
      const modifier=screen.getByRole('button',{name}); fireEvent.click(modifier); fireEvent.click(modifier);
    }
    fireEvent.click(screen.getByRole('button',{name:'Shift'}));
    const left=screen.getByRole('button',{name:'Arrow left'});
    fireEvent.pointerDown(left,{pointerId:9});
    if (phase === 'repeating') act(()=>vi.advanceTimersByTime(560));
    const sent=mocks.write.mock.calls.length;
    expect(sent).toBe(phase === 'pending' ? 0 : 3);
    const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
    try {
      if(notify)fireEvent(document,new Event('visibilitychange'));
      act(()=>vi.advanceTimersByTime(2000)); expect(mocks.write).toHaveBeenCalledTimes(sent);
      for (const name of ['ctrl','Alt','Shift']) expect(screen.getByRole('button',{name}).getAttribute('aria-pressed')).toBe('false');
      hidden.mockReturnValue(false); fireEvent(document,new Event('visibilitychange'));
      act(()=>vi.advanceTimersByTime(800)); expect(mocks.write).toHaveBeenCalledTimes(sent);
      fireEvent.pointerUp(left,{pointerId:9}); fireEvent.click(left,{detail:1});
      expect(mocks.write).toHaveBeenCalledTimes(sent);
      fireEvent.click(screen.getByRole('button',{name:'Arrow right'}));
      expect(mocks.write).toHaveBeenLastCalledWith('ssh','\x1b[C');
    } finally {hidden.mockRestore();}
  });
  it("opens toolbar attachments for connected local and remote terminals with an attachment handler", () => {
    const onOpenAttachments=vi.fn();
    const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
    const local: LiveSession={...session,id:'local',name:'Local terminal',local:true};
    const props={active:true,reportError:vi.fn()};
    const attach=()=>screen.getByRole('button',{name:'Attach'});
    const view=render(<TerminalPane session={session} {...props} onOpenAttachments={onOpenAttachments} />);
    fireEvent.click(attach());
    expect(onOpenAttachments).toHaveBeenCalledOnce();

    view.rerender(<TerminalPane session={local} {...props} onOpenAttachments={onOpenAttachments} />);
    expect(attach()).toHaveProperty('disabled',false);
    fireEvent.click(attach());
    expect(onOpenAttachments).toHaveBeenCalledTimes(2);

    view.rerender(<TerminalPane session={local} {...props} />);
    expect(attach()).toHaveProperty('disabled',true);
    fireEvent.click(attach());
    view.rerender(<TerminalPane session={{...local,connected:false}} {...props} onOpenAttachments={onOpenAttachments} />);
    expect(attach()).toHaveProperty('disabled',true);
    fireEvent.click(attach());
    expect(onOpenAttachments).toHaveBeenCalledTimes(2);
  });
});

it("keeps ordinary terminal input usable and disables virtual modifiers when xterm provenance is unavailable", () => {
  terminal._core.coreService.onUserInput = () => {throw new Error('different xterm internals');}; mount();
  for (const name of ['ctrl','Alt','Shift']) expect(screen.getByRole('button',{name})).toHaveProperty('disabled',true);
  fireEvent.click(screen.getByRole('button',{name:'esc'})); expect(mocks.write).toHaveBeenCalledWith('ssh','\x1b');
});

it("portals only the active terminal controls into the existing header and retains literal drafts", async () => {
  const target=document.createElement('div'); document.body.append(target);
  const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
  // The terminal accepts the literal paste, as xterm does, so the draft leaves with it.
  let mark!:()=>void, receive!:(data:string)=>void;
  terminal._core.coreService.onUserInput=(listener:()=>void)=>{mark=listener;return{dispose(){}};};
  terminal.onData=listener=>{receive=listener;return{dispose(){}};};
  terminal.paste.mockImplementation(text=>{mark();receive(text);});
  const windowFocus=vi.spyOn(document,'hasFocus').mockReturnValue(true);
  const reportError=vi.fn(); const view=render(<TerminalPane session={session} active reportError={reportError} controlsTarget={target} />);
  try {
    expect(within(target).getAllByRole('button')).toHaveLength(3);
    fireEvent.click(within(target).getByRole('button',{name:'Compose'}));
    fireEvent.change(screen.getByLabelText('Compose text'),{target:{value:'c'}});
    const send=screen.getByRole('button',{name:'Send'});
    expect(send.textContent).toBe('Send'); expect(send.querySelector('svg')).not.toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Close composer'}));
    fireEvent.click(within(target).getByRole('button',{name:'Compose'}));
    expect(screen.getByLabelText('Compose text')).toHaveProperty('value','c');
    fireEvent.click(screen.getByRole('button',{name:'Send'})); expect(terminal.paste).toHaveBeenCalledWith('c');
    await waitFor(()=>expect(screen.queryByLabelText('Compose text')).toBeNull());
    view.rerender(<TerminalPane session={session} active={false} reportError={reportError} controlsTarget={target} />);
    expect(target.childElementCount).toBe(0);
    view.rerender(<TerminalPane session={session} active reportError={reportError} controlsTarget={target} />);
    expect(within(target).getAllByRole('button')).toHaveLength(3);
    view.unmount(); expect(target.childElementCount).toBe(0);
  } finally {windowFocus.mockRestore();target.remove();}
});

it('publishes only the active local overlay Back handler and keeps its draft without sending',()=>{
  const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
  const onBackChange=vi.fn(),reportError=vi.fn();
  const view=render(<TerminalPane session={session} active reportError={reportError} onBackChange={onBackChange}/>);
  expect(onBackChange).toHaveBeenLastCalledWith('ssh',null);
  fireEvent.click(screen.getByRole('button',{name:'Compose'}));
  fireEvent.change(screen.getByLabelText('Compose text'),{target:{value:'retained draft'}});
  const close=onBackChange.mock.lastCall?.[1] as ()=>boolean;
  act(()=>expect(close()).toBe(true));expect(screen.queryByLabelText('Compose text')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Compose'}));
  expect(screen.getByLabelText('Compose text')).toHaveProperty('value','retained draft');
  const stale=onBackChange.mock.lastCall?.[1] as ()=>boolean;
  view.rerender(<TerminalPane session={session} active={false} reportError={reportError} onBackChange={onBackChange}/>);
  expect(onBackChange).toHaveBeenLastCalledWith('ssh',null);act(()=>expect(stale()).toBe(false));
  view.rerender(<TerminalPane session={session} active reportError={reportError} onBackChange={onBackChange}/>);
  expect(screen.getByLabelText('Compose text')).toHaveProperty('value','retained draft');
  view.unmount();expect(onBackChange).toHaveBeenLastCalledWith('ssh',null);
  expect(mocks.write).not.toHaveBeenCalled();expect(terminal.paste).not.toHaveBeenCalled();
});


it('routes every Mosh fit path through proposals and guarded intents without clearing or echoing canonical resizes',async()=>{
  const width=vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(400);
  let observe!:()=>void,receive!:(size:{cols:number;rows:number})=>void;
  vi.stubGlobal('ResizeObserver',class {constructor(callback:()=>void){observe=callback;}observe(){}disconnect(){}});
  const stop=vi.fn(),controller={onResizeIntent:vi.fn(callback=>{receive=callback;return{dispose:stop};}),requestSize:vi.fn(),dispose:vi.fn()};
  const session={id:'mosh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal),moshResize:controller} as unknown as LiveSession;
  const resized=vi.spyOn(terminal,'onResize'),reportError=vi.fn();
  try {
    const view=render(<TerminalPane session={session} active reportError={reportError}/>);
    const initial=controller.requestSize.mock.calls.length;expect(initial).toBeGreaterThan(0);
    act(()=>observe());expect(controller.requestSize.mock.calls.length).toBeGreaterThan(initial);
    act(()=>savePreferences({...defaults,fontSize:18}));
    await act(async()=>view.rerender(<TerminalPane session={session} active={false} reportError={reportError}/>));
    await act(async()=>view.rerender(<TerminalPane session={session} active reportError={reportError}/>));
    expect(controller.requestSize).toHaveBeenLastCalledWith(80,24);expect(mocks.fit).not.toHaveBeenCalled();expect(resized).not.toHaveBeenCalled();
    await act(async()=>receive({cols:91,rows:17}));expect(mocks.resize).toHaveBeenLastCalledWith('mosh',91,17);
    access(true);await act(async()=>receive({cols:92,rows:18}));expect(mocks.resize).toHaveBeenCalledTimes(1);
    const count=controller.requestSize.mock.calls.length;session.connected=false;act(()=>observe());expect(controller.requestSize).toHaveBeenCalledTimes(count);
    view.unmount();expect(stop).toHaveBeenCalledOnce();expect(controller.dispose).not.toHaveBeenCalled();
    access();session.connected=true;render(<TerminalPane session={session} active reportError={reportError}/>);
    expect(controller.onResizeIntent).toHaveBeenCalledTimes(2);expect(controller.requestSize.mock.calls.length).toBeGreaterThan(count);
  } finally {width.mockRestore();}
});

it('covers the output while composing without fitting the terminal, then fits once it is visible again',()=>{
  const width=vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(400);
  try{
    mount();
    fireEvent.click(screen.getByRole('button',{name:'Compose'}));
    const canvas=screen.getByLabelText('Terminal for Host');
    expect(canvas.hasAttribute('inert')).toBe(true);
    mocks.fit.mockClear();
    act(()=>savePreferences({...getPreferences(),fontSize:18}));
    expect(mocks.fit).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Compose text'),{key:'Escape'});
    expect(canvas.hasAttribute('inert')).toBe(false);
    expect(mocks.fit).toHaveBeenCalled();
  }finally{width.mockRestore();}
});

it.each(['refused', 'admitted', 'uncertain', 'superseded', 'retired', 'left alone', 'dropped while locked'] as const)(
  'fits a native local pane after its previous resize was %s', async outcome => {
    let pixels = 650;
    vi.stubGlobal('devicePixelRatio', 2.625);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(412);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
      new DOMRect(0, 0, 1082 / window.devicePixelRatio, pixels / window.devicePixelRatio));
    let observed: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) {
        if (target.classList.contains('terminal-canvas')) observed ??= this.callback;
      }
      disconnect() { if (observed === this.callback) observed = undefined; }
    });
    let admit!: () => void, refuse!: (error: unknown) => void;
    const first = new Promise<void>((resolve, reject) => { admit = resolve; refuse = reject; });
    mocks.invoke.mockResolvedValue({});
    const adapter = await openNativeTerminalAdapter(createHeadlessCore({columns:49,rows:14,feed:false}), {
      cell: async () => ({width:22,height:44}),
    });
    const reportError = vi.fn();
    const session = {id:'local:resize',name:'Owned local',connected:true,adapter} as unknown as LiveSession;
    const pane = <TerminalPane session={session} active reportError={reportError} />;
    const fit = () => act(() => { expect(observed).toBeDefined(); observed!(); });

    try {
      const view = render(pane);
      await waitFor(() => expect(adapter.proposeSize()).toEqual({columns:49,rows:14}));
      mocks.resize.mockClear().mockImplementationOnce(() => first);
      if (outcome === 'left alone') mocks.resize.mockImplementationOnce(() => Promise.reject({kind:'backpressure',message:'Local terminal input queue is full'}));
      pixels = 1254;
      fit();
      expect(mocks.resize.mock.calls).toEqual([['local:resize',49,28]]);
      if (outcome === 'left alone') {
        // No layout change follows: the refused size is sent again by itself.
        await act(async () => refuse({kind:'backpressure',message:'Local terminal input queue is full'}));
        await waitFor(() => expect(mocks.resize.mock.calls).toEqual(Array(3).fill(['local:resize',49,28])));
        expect(reportError).toHaveBeenCalledTimes(1);
        return;
      }
      if (outcome === 'dropped while locked') {
        await act(async () => admit());
        act(() => access(true));
        pixels = 1424;
        fit();
        expect(mocks.resize).toHaveBeenCalledTimes(1);
        view.unmount();
        act(() => access());
        render(pane);
        await waitFor(() => expect(mocks.resize).toHaveBeenLastCalledWith('local:resize',49,32));
        return;
      }
      if (outcome === 'superseded') {
        pixels = 1424;
        fit();
        expect(mocks.resize).toHaveBeenLastCalledWith('local:resize',49,32);
        pixels = 1254;
        fit();
        expect(mocks.resize).toHaveBeenLastCalledWith('local:resize',49,28);
      } else if (outcome === 'retired') {
        view.unmount();
        render(pane);
      }
      const sent = mocks.resize.mock.calls.length;
      expect(sent).toBe(outcome === 'superseded' ? 3 : 1);
      await act(async () => {
        if (outcome === 'admitted') admit();
        else if (outcome === 'uncertain') refuse({kind:'native_terminal',message:'Outcome unknown'});
        else refuse({kind:'backpressure',message:'Local terminal input queue is full'});
      });
      expect(mocks.resize).toHaveBeenCalledTimes(sent);

      fit();
      const expected = sent + (outcome === 'refused' ? 1 : 0);
      expect(mocks.resize).toHaveBeenCalledTimes(expected);
      if (outcome === 'refused') expect(mocks.resize).toHaveBeenLastCalledWith('local:resize',49,28);
      fit();
      expect(mocks.resize).toHaveBeenCalledTimes(expected);
    } finally {
      cleanup();
      width.mockRestore();
      rect.mockRestore();
      await adapter.dispose();
    }
  });

it('sends an xterm.js size dropped while locked when the next pane mounts',async()=>{
  let resize!:(size:{cols:number;rows:number})=>void;
  terminal.onResize=callback=>{resize=callback;return{dispose(){}};};
  const session={id:'ssh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal)} as unknown as LiveSession;
  const pane=<TerminalPane session={session} active reportError={vi.fn()}/>;
  const view=render(pane);
  act(()=>access(true));
  // xterm.js takes the size, so no later fit of the same pane size raises another intent.
  Object.assign(terminal,{cols:72,rows:19});
  await act(async()=>resize({cols:72,rows:19}));
  expect(mocks.resize).not.toHaveBeenCalled();
  view.unmount();
  act(()=>access());
  render(pane);
  await waitFor(()=>expect(mocks.resize).toHaveBeenCalledWith('ssh',72,19));
});

it('keeps ordinary non-Mosh fits and resize notifications on the stock path',async()=>{
  const width=vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(400);let resize!:(size:{cols:number;rows:number})=>void;
  terminal.onResize=callback=>{resize=callback;return{dispose(){}};};
  try{mount();expect(mocks.fit).toHaveBeenCalled();expect(mocks.propose).not.toHaveBeenCalled();await act(async()=>resize({cols:72,rows:19}));expect(mocks.resize).toHaveBeenCalledWith('ssh',72,19);}finally{width.mockRestore();}
});

it('reports an unsupported measured Mosh size without clearing the canonical screen or issuing remote resize',()=>{
  const width=vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(6000),reportError=vi.fn();
  const controller={onResizeIntent:()=>({dispose(){}}),requestSize:()=>{throw new Error('unsupported measured grid');}};
  const session={id:'mosh',name:'Host',connected:true,terminal,adapter:adapterOf(terminal),moshResize:controller} as unknown as LiveSession;
  try{render(<TerminalPane session={session} active reportError={reportError}/>);expect(reportError).toHaveBeenCalled();expect(mocks.fit).not.toHaveBeenCalled();expect(mocks.resize).not.toHaveBeenCalled();}finally{width.mockRestore();}
});

describe('soft keyboard on a touch screen', () => {
  const touchScreen = () => vi.stubGlobal('matchMedia', (query: string) => ({matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {}}));
  // Each test starts long after the last one, so a keyboard carried by an earlier test has expired.
  let clock = 0;
  let now: { mockReturnValue(value: number): unknown; mockRestore(): void };
  beforeEach(() => {clock += 100_000; now = vi.spyOn(performance, 'now').mockReturnValue(clock);});
  afterEach(() => now.mockRestore());
  function editableTerminal() {
    const element = document.createElement('div'), textarea = document.createElement('textarea');
    element.append(textarea);
    const mock = Object.assign(createMockTerminal(), {element, textarea});
    mock.focus.mockImplementation(() => textarea.focus());
    return mock;
  }
  const pair = (first = editableTerminal(), second = editableTerminal()) => ({
    first, second,
    panes: (shown: 'first' | 'second', typing?: 'first') => <>{([['first', first], ['second', second]] as const).map(([id, mock]) =>
      <TerminalPane key={id} session={{id, name: id, connected: true, terminal: mock, adapter: adapterOf(mock)} as unknown as LiveSession} active={shown === id} typingActivation={typing === id} reportError={vi.fn()} />)}</>,
  });

  it.each(['open', 'closed', 'focus moved'] as const)('restores the held link editor only for its own previously open keyboard (%s)', async state => {
    touchScreen(); vi.stubGlobal('isTauri', true); vi.useFakeTimers();
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const mock = editableTerminal(), adapter = adapterOf(mock);
    vi.spyOn(adapter, 'cellAt').mockReturnValue({x: 0, y: 0});
    vi.spyOn(adapter, 'urlAt').mockResolvedValue('https://example.com/');
    let open = state !== 'closed';
    mocks.invoke.mockImplementation(async (command, args) => command === 'soft_keyboard' && args?.action === 'status' ? open : undefined);
    try {
      await act(async () => {render(<TerminalPane session={{id: 'held', name: 'Held', connected: true, adapter} as unknown as LiveSession} active reportError={vi.fn()} />);});
      await act(async () => {mock.textarea.focus(); fireEvent.resize(window);});
      expect(document.activeElement).toBe(mock.textarea);
      expect(document.hidden).toBe(false);
      expect(mocks.invoke.mock.calls.some(([command,args]) => command === 'soft_keyboard' && args?.action === 'status')).toBe(true);
      const canvas = screen.getByLabelText('Terminal for Held');
      fireEvent.touchStart(canvas, {touches: [{identifier: 1, clientX: 8, clientY: 8}]});
      await act(async () => {await vi.advanceTimersByTimeAsync(700); open = false; fireEvent.resize(window);});
      if (state === 'focus moved') act(() => mock.textarea.blur());
      fireEvent.touchEnd(canvas, {touches: []});
      expect(screen.getByRole('menu', {name: 'https://example.com/'})).toBeTruthy();
      expect(mocks.invoke.mock.calls.filter(([command, args]) => command === 'soft_keyboard' && args?.action === 'show')).toHaveLength(state === 'open' ? 1 : 0);
    } finally {focus.mockRestore();}
  });

  it('never focuses a terminal that navigation activates, and keeps the keyboard it already holds', () => {
    touchScreen();
    const {first, second, panes} = pair();
    const view = render(panes('first'));
    expect(first.focus).not.toHaveBeenCalled();
    // The user taps the terminal, which raises the keyboard.
    act(() => first.textarea.focus());
    view.rerender(panes('second'));
    expect(second.focus).toHaveBeenCalled();
    expect(document.activeElement).toBe(second.textarea);
    // A terminal activated with no keyboard open stays unfocused.
    act(() => second.textarea.blur());
    now.mockReturnValue(clock + 10_000);
    first.focus.mockClear();
    view.rerender(panes('first'));
    expect(first.focus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(first.textarea);
  });

  it('focuses a terminal opened to type in once, and treats every later activation as navigation', () => {
    touchScreen();
    const {first, second, panes} = pair();
    const view = render(panes('first', 'first'));
    expect(first.focus).toHaveBeenCalled();
    act(() => first.textarea.blur());
    view.rerender(panes('second'));
    first.focus.mockClear();
    view.rerender(panes('first'));
    expect(first.focus).not.toHaveBeenCalled();
    expect(second.focus).not.toHaveBeenCalled();
  });

  it('keeps focusing an activated terminal with a mouse', () => {
    const {first, panes} = pair();
    const view = render(panes('second'));
    view.rerender(panes('first'));
    expect(first.focus).toHaveBeenCalled();
  });
});

describe('the Herdr switch in the session header', () => {
  const session = (attached?: {kind: string; name: string}) => ({id: 'ssh', name: 'Host', connected: true, terminal, adapter: adapterOf(terminal), ...(attached ? {attached} : {})}) as unknown as LiveSession;
  it('opens Spaces for a Herdr terminal and is absent from any other terminal', () => {
    const action = vi.fn(); window.addEventListener('lazysh-terminal-action', action);
    try {
      const view = render(<TerminalPane session={session()} active reportError={vi.fn()} />);
      expect(screen.queryByRole('button', {name: 'Switch Herdr workspace, tab or pane'})).toBeNull();
      view.rerender(<TerminalPane session={session({kind: 'tmux', name: 'work'})} active reportError={vi.fn()} />);
      expect(screen.queryByRole('button', {name: 'Switch Herdr workspace, tab or pane'})).toBeNull();
      view.rerender(<TerminalPane session={session({kind: 'herdr', name: 'work'})} active reportError={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', {name: 'Switch Herdr workspace, tab or pane'}));
      expect(action.mock.calls.map(([event]) => (event as CustomEvent).detail)).toEqual([{sessionId: 'ssh', action: 'openWorkspaces'}]);
      // Opening Spaces is navigation: it writes nothing to the terminal.
      expect(mocks.write).not.toHaveBeenCalled(); expect(mocks.writeSequence).not.toHaveBeenCalled();
    } finally {window.removeEventListener('lazysh-terminal-action', action);}
  });
});

describe('page features over a native pane', () => {
  /** A pane on a native session over the stand-in core, after the program printed `output`. */
  async function nativePane(output: string, options?: Parameters<typeof openNativeTerminalAdapter>[1]) {
    mocks.invoke.mockResolvedValue({});
    const core = createHeadlessCore({rows: 4, columns: 20, feed: true});
    const adapter = await openNativeTerminalAdapter(core, options);
    await adapter.write!(new TextEncoder().encode(output));
    render(<TerminalPane session={{id: 'native', name: 'Host', connected: true, adapter} as unknown as LiveSession} active reportError={vi.fn()} />);
    return {adapter, core};
  }

  it('focuses the native editor on a plain touch with default tap settings', async () => {
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('matchMedia', (query: string) => ({matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {}}));
    const {adapter} = await nativePane('shell prompt');
    vi.spyOn(adapter, 'inputElement').mockReturnValue(undefined);
    const focus = vi.spyOn(adapter, 'focus');
    const canvas = screen.getByLabelText('Terminal for Host');
    const touch = {pointerId: 1, pointerType: 'touch', clientX: 8, clientY: 8};
    fireEvent.pointerDown(canvas, touch);
    fireEvent.pointerUp(canvas, touch);
    expect(focus).toHaveBeenCalledOnce();
    expect(mocks.invoke.mock.calls.some(([command, args]) => command === "soft_keyboard" && args?.action === "show")).toBe(false);
  });

  it('requests idle-only keyboard dismissal after an upward native overscroll', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {}}));
    savePreferences({...defaults, dismissKeyboardOnOverscroll: true});
    const {adapter} = await nativePane('shell prompt');
    vi.spyOn(adapter, 'inputElement').mockReturnValue(undefined);
    const dismiss = vi.fn();
    Object.assign(adapter, {dismissKeyboardIfIdle: dismiss});
    const canvas = screen.getByLabelText('Terminal for Host');
    vi.stubGlobal('innerHeight', window.innerHeight - 240);
    fireEvent.resize(window);
    fireEvent.touchStart(canvas, {touches: [{identifier: 1, clientX: 8, clientY: 100}]});
    fireEvent.touchMove(canvas, {touches: [{identifier: 1, clientX: 8, clientY: 48}]});
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('finds a word in the whole buffer, scrolls to it and selects its row, and wraps to the first match', async () => {
    const {adapter} = await nativePane(`${Array.from({length: 30}, (_, i) => i === 3 || i === 20 ? `row ${i} needle` : `row ${i}`).join('\r\n')}`);
    pressMore('Find');
    fireEvent.change(screen.getByLabelText('Search terminal history'), {target: {value: 'needle'}});
    const status = () => within(screen.getByLabelText('Search terminal history').closest('form')!).getByRole('status').textContent;
    fireEvent.click(screen.getByRole('button', {name: 'Next'}));
    await waitFor(() => expect(status()).toBe('Match on line 4'));
    expect(adapter.selectionRange()?.start.y).toBe(3);
    expect(adapter.viewport().top).toBe(3);
    fireEvent.click(screen.getByRole('button', {name: 'Next'}));
    await waitFor(() => expect(status()).toBe('Match on line 21'));
    fireEvent.click(screen.getByRole('button', {name: 'Next'}));
    await waitFor(() => expect(status()).toBe('Match on line 4'));
  });

  it('pastes the clipboard with the toolbar key, bracketed only while the program asked for it', async () => {
    const {core} = await nativePane('');
    fireEvent.click(screen.getByRole('button', {name: 'paste'}));
    await waitFor(() => expect(core.inputs).toEqual([{data: 'paste me', origin: 'paste'}]));
    cleanup();
    const bracketed = await nativePane('\x1b[?2004h');
    fireEvent.click(screen.getByRole('button', {name: 'paste'}));
    await waitFor(() => expect(bracketed.core.inputs).toEqual([{data: '\x1b[200~paste me\x1b[201~', origin: 'paste'}]));
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('offers a program\'s clipboard write for consent, copies it only on Allow, and ignores a read request', async () => {
    const {adapter} = await nativePane('');
    await adapter.write!(new TextEncoder().encode('\x1b]52;c;?\x07'));
    expect(screen.queryByRole('region', {name: 'Remote clipboard request'})).toBeNull();
    await act(async () => { await adapter.write!(new TextEncoder().encode('\x1b]52;c;aGVsbG8=\x07')); });
    expect(screen.getByText('hello')).toBeTruthy();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Allow this copy'}));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hello');
    await act(async () => { await adapter.write!(new TextEncoder().encode('\x1b]52;c;c2Vjb25k\x07')); });
    fireEvent.click(screen.getByRole('button', {name: 'Deny'}));
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
  });

  it('resizes the text with a pinch, up to the largest size, and sends the renderer the new look', async () => {
    const look = vi.fn().mockResolvedValue(undefined);
    await nativePane('', {look, cell: async (fontSize, dpr) => ({width: fontSize * 0.6 * dpr, height: fontSize * 1.2 * dpr})});
    const canvas = screen.getByLabelText('Terminal for Host');
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100});
    fireEvent.pointerDown(canvas, {pointerId: 2, pointerType: 'touch', clientX: 120, clientY: 100});
    fireEvent.pointerMove(canvas, {pointerId: 1, pointerType: 'touch', clientX: 90, clientY: 100});
    fireEvent.pointerMove(canvas, {pointerId: 2, pointerType: 'touch', clientX: 130, clientY: 100});
    expect(getPreferences().fontSize).toBe(28);
    fireEvent.pointerMove(canvas, {pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 100});
    fireEvent.pointerMove(canvas, {pointerId: 2, pointerType: 'touch', clientX: 300, clientY: 100});
    expect(getPreferences().fontSize).toBe(32);
    await waitFor(() => expect(look).toHaveBeenLastCalledWith('native', expect.objectContaining({fontSize: 32})));
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it('keeps a delayed Herdr navigation tap from opening the keyboard after the pane redraws', async () => {
    savePreferences({...defaults, bodyGestures: {...defaults.bodyGestures, tap: 'keyboard', doubleTap: 'escape'}});
    const {adapter} = await nativePane('\x1b[2;11H│ switch  ');
    const focus = vi.spyOn(adapter, 'focus');
    vi.spyOn(adapter, 'cellAt').mockReturnValue({x: 17, y: 1});
    const canvas = screen.getByLabelText('Terminal for Host');
    const tap = () => {
      const touch = {pointerId: 1, pointerType: 'touch', clientX: 60, clientY: 40};
      fireEvent.pointerDown(canvas, touch);
      fireEvent.pointerUp(canvas, touch);
    };
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      tap();
      await act(async () => { await adapter.write!(new TextEncoder().encode('\x1b[2Jordinary terminal')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(focus).not.toHaveBeenCalled();

      tap();
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs a configured two-finger swipe, tap and swipe action, and nothing while text is selected', async () => {
    savePreferences({...defaults, pinchZoom: false, gestures: {...defaults.gestures, left: 'tab'}, bodyGestures: {...defaults.bodyGestures, tap: 'escape', swipeLeft: 'tab'}});
    const {adapter} = await nativePane('hello world');
    const canvas = screen.getByLabelText('Terminal for Host');
    swipeTwoLeft(canvas);
    await waitFor(() => expect(mocks.write).toHaveBeenLastCalledWith('native', '\t'));
    fireEvent.pointerDown(canvas, {pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 100});
    fireEvent.pointerUp(canvas, {pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100});
    await waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(2));
    vi.useFakeTimers({shouldAdvanceTime: true});
    fireEvent.pointerDown(canvas, {pointerId: 3, pointerType: 'touch', clientX: 50, clientY: 50});
    fireEvent.pointerUp(canvas, {pointerId: 3, pointerType: 'touch', clientX: 50, clientY: 50});
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(mocks.write).toHaveBeenLastCalledWith('native', '\x1b');
    vi.useRealTimers();
    adapter.select({start: {x: 0, y: 0}, end: {x: 4, y: 0}});
    const before = mocks.write.mock.calls.length;
    swipeTwoLeft(canvas);
    expect(mocks.write).toHaveBeenCalledTimes(before);
  });
});
