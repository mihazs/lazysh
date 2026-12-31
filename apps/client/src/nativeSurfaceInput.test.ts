// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from 'vitest';
import {createHeadlessCore} from './xterm/nativeCoreHeadless';
import {openNativeTerminalAdapter} from './nativeTerminalAdapter';
import {SurfaceInput} from './nativeSurfaceInput';
import type {SurfaceInputEvent} from './terminalSurfaceAnchor';

const key = (code: string, k: string, release = false, mods: Partial<Record<'shift' | 'ctrl' | 'alt' | 'meta', boolean>> = {}): SurfaceInputEvent =>
  ({type: 'key', code, key: k, mods: {shift: false, ctrl: false, alt: false, meta: false, ...mods}, repeat: false, release, composing: false});
/** A chord's press and release, as the shell delivers them. */
const chord = (code: string, k: string, mods: Parameters<typeof key>[3]) => [key(code, k, false, mods), key(code, k, true, mods)];

/** A shell whose batches the test hands out one wait at a time, as the Kotlin relay does. */
function shell() {
  const batches: (SurfaceInputEvent[] | Error)[] = [];
  const focus: boolean[] = [];
  const releases: boolean[] = [];
  let wake: (() => void) | undefined;
  const api = {
    markInput: vi.fn(async (_session: string, _ticket: number) => {}),
    forgetInput: vi.fn(async (_session: string) => {}),
    takeInput: vi.fn(async () => {
      while (!batches.length) await new Promise<void>(resolve => { wake = resolve; });
      const next = batches.shift()!;
      if (next instanceof Error) throw next;
      return {events: next};
    }),
    focus: vi.fn(async (_session: string, focused: boolean, keyboard = true) => { focus.push(focused); if (!focused) releases.push(keyboard); }),
  };
  return {api, focus, releases, push: (batch: SurfaceInputEvent[] | Error) => { batches.push(batch); wake?.(); }};
}

async function setup() {
  const core = createHeadlessCore();
  const adapter = await openNativeTerminalAdapter(core);
  const anchor = document.createElement('div');
  document.body.append(anchor);
  const fake = shell();
  const intercepts = vi.fn((_event: KeyboardEvent) => false);
  const input = new SurfaceInput(adapter, 's1', anchor, {intercepts, preferences: () => undefined}, fake.api as never);
  return {core, adapter, anchor, input, intercepts, ...fake};
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

describe('Android surface input', () => {
  it('sends committed text and keys to the core once, in the order the keyboard produced them', async () => {
    const {core, push, input} = await setup();
    push([{type: 'text', text: 'ls'}, key('Enter', 'Enter'), key('Enter', 'Enter', true), {type: 'text', text: '\x7f'}]);
    await settle();
    expect(core.inputs).toEqual([{data: 'ls', origin: 'ime'}, {data: '\x7f', origin: 'ime'}]);
    expect(core.keys.map(k => [k.key, k.release])).toEqual([['Enter', false], ['Enter', true]]);
    input.dispose();
  });

  it('tells the pane of an edit the keyboard editor skipped, and sends the core nothing for it', async () => {
    const {core, adapter, push, input} = await setup();
    const events: unknown[] = [];
    adapter.subscribe(event => events.push(event), ['unappliedEdit']);
    push([{type: 'unapplied', text: 'caf', truncated: false}]);
    await settle();
    expect(events).toEqual([{type: 'unappliedEdit', text: 'caf', truncated: false}]);
    expect(core.inputs).toEqual([]);
    input.dispose();
  });

  it('raises a hardware chord to the app first, as a key pressed in xterm.js would, and sends the core only what nobody took', async () => {
    const {core, adapter, push, input} = await setup();
    const scroll = vi.spyOn(adapter, 'scroll'), captured: string[] = [], bubbled: string[] = [];
    const capture = (event: KeyboardEvent) => { if (event.ctrlKey && event.shiftKey && event.key === 'A') { captured.push(event.key); event.preventDefault(); event.stopPropagation(); } };
    const bubble = (event: KeyboardEvent) => { bubbled.push(event.code); if (event.code === 'Digit2') event.preventDefault(); };
    window.addEventListener('keydown', capture, true); window.addEventListener('keydown', bubble);
    push([
      ...chord('KeyA', 'A', {ctrl: true, shift: true}), ...chord('Digit2', '2', {ctrl: true}), ...chord('KeyK', 'k', {ctrl: true}),
      ...chord('PageUp', 'PageUp', {shift: true}), ...chord('KeyV', 'v', {meta: true}),
    ]);
    await settle();
    window.removeEventListener('keydown', capture, true); window.removeEventListener('keydown', bubble);
    expect(captured).toEqual(['A']);
    // The shell keeps Ctrl+K: only what xterm.js lets through reaches the page's bubbling shortcuts.
    expect(bubbled).toEqual(['Digit2', 'KeyV']);
    expect(scroll.mock.calls).toEqual([[{kind: 'pages', delta: -1}]]);
    expect(core.keys.map(k => [k.code, k.release])).toEqual([['KeyK', false], ['KeyK', true]]);
    input.dispose();
  });

  it('keeps a key the pane took from the core and writes what it raised before the rest of the batch', async () => {
    const {core, adapter, intercepts, api, push, input} = await setup();
    intercepts.mockImplementation(event => {
      if (event.key !== 'c') return false;
      input.afterInput(async () => { adapter.sendInput('\x03', 'keyboard'); });
      event.preventDefault();
      return true;
    });
    push([...chord('KeyC', 'c', {}), {type: 'text', text: 'ls'}]);
    await settle();
    expect(core.keys).toEqual([]);
    expect(core.inputs.map(({data}) => data)).toEqual(['\x03', 'ls']);
    expect(api.markInput).not.toHaveBeenCalled();
    input.dispose();
  });

  it('runs a toolbar action after delayed IME delivery and before processing later input', async () => {
    const {adapter, core, api, push, input} = await setup();
    const action = vi.fn(async () => { adapter.sendInput('\r', 'keyboard'); });
    input.afterInput(action);
    await vi.waitFor(() => expect(api.markInput).toHaveBeenCalledOnce());
    const ticket = api.markInput.mock.calls[0][1];
    expect(action).not.toHaveBeenCalled();
    push([{type: 'text', text: 'a'}, {type: 'barrier', ticket}, {type: 'barrier', ticket}, {type: 'text', text: 'b'}]);
    await vi.waitFor(() => expect(core.inputs.map(({data}) => data)).toEqual(['a', '\r', 'b']));
    expect(action).toHaveBeenCalledOnce();
    input.dispose();
  });

  it('makes the keyboard editor forget a letter an armed modifier sent as something else, and keeps the text that went as typed', async () => {
    const {core, adapter, api, push, input} = await setup();
    let armed = false;
    adapter.setInputModifier(typed => armed ? '\x03' : typed);
    push([{type: 'text', text: 'ls '}]);
    await settle();
    expect(api.forgetInput).not.toHaveBeenCalled();
    armed = true;
    push([{type: 'text', text: 'c'}]);
    await settle();
    expect(core.inputs.map(({data}) => data)).toEqual(['ls ', '\x03']);
    expect(api.forgetInput.mock.calls).toEqual([['s1']]);
    input.dispose();
  });

  it('tells the core when the terminal gains and loses the keyboard, once per change', async () => {
    const {core, input} = await setup();
    input.focus(); input.focus();
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    input.focus(); input.blur(); input.blur();
    await settle();
    expect(core.focuses).toEqual([true, false, true, false]);
    input.dispose();
  });

  it('draws the composing text at the cursor and removes it when the keyboard commits, without sending it', async () => {
    const {core, push, anchor, input} = await setup();
    push([{type: 'preedit', text: 'にほ'}]);
    await settle();
    const preedit = anchor.querySelector<HTMLElement>('[data-terminal-preedit]')!;
    expect(preedit.textContent).toBe('にほ');
    expect(preedit.hidden).toBe(false);
    expect(core.inputs).toEqual([]);
    push([{type: 'preedit', text: null}, {type: 'text', text: '日本'}]);
    await settle();
    expect(preedit.hidden).toBe(true);
    expect(core.inputs).toEqual([{data: '日本', origin: 'ime'}]);
    input.dispose();
  });

  it('asks again after a refusal and applies what arrives next, with no duplicate', async () => {
    vi.useFakeTimers();
    const {core, push, input} = await setup();
    push(new Error('native_surface_session'));
    await vi.advanceTimersByTimeAsync(0);
    expect(core.inputs).toEqual([]);
    push([{type: 'text', text: 'a'}]);
    await vi.advanceTimersByTimeAsync(600);
    expect(core.inputs).toEqual([{data: 'a', origin: 'ime'}]);
    input.dispose();
  });

  it('gives the keyboard to a surface placed after the page asked for it', async () => {
    const {push, focus, input} = await setup();
    input.focus();
    await settle();
    focus.length = 0;
    push([]);
    await settle();
    expect(focus).toEqual([true]);
    input.blur();
    await settle();
    expect(focus.at(-1)).toBe(false);
    input.dispose();
  });

  it('stops forwarding once disposed', async () => {
    const {core, push, input} = await setup();
    input.dispose();
    push([{type: 'text', text: 'late'}]);
    await settle();
    expect(core.inputs).toEqual([]);
  });

  it('sends a paste through the adapter, bracketed only when the program asked, and after the text typed before it', async () => {
    const {core, adapter, push, input} = await setup();
    push([{type: 'text', text: 'echo '}, {type: 'paste', text: 'a\nb'}]);
    await settle();
    await adapter.write!(new TextEncoder().encode('\x1b[?2004h'));
    push([{type: 'paste', text: 'c'}]);
    await settle();
    expect(core.inputs).toEqual([{data: 'echo ', origin: 'ime'}, {data: 'a\rb', origin: 'paste'}, {data: '\x1b[200~c\x1b[201~', origin: 'paste'}]);
    input.dispose();
  });

  it('lets go of the keyboard editor, keeping the keyboard open, when a field of the page takes focus, and not for the terminal or a non-field', async () => {
    const {anchor, releases, push, input} = await setup();
    input.focus();
    const field = document.body.appendChild(document.createElement('input'));
    const button = document.body.appendChild(document.createElement('button'));
    const inside = anchor.appendChild(document.createElement('input'));
    button.focus(); inside.focus();
    await settle();
    expect(releases).toEqual([]);
    field.focus();
    await settle();
    expect(releases).toEqual([false]);
    // The page's field no longer wants the editor back when the surface appears later.
    push([]);
    await settle();
    input.dispose();
    field.focus(); button.focus();
    expect(releases).toEqual([false]);
  });

  it('puts the page field back in focus when the WebView regaining focus restores the element focused before', async () => {
    const {input} = await setup();
    const field = document.body.appendChild(document.createElement('input'));
    const button = document.body.appendChild(document.createElement('button'));
    field.focus();
    // What the page does when the WebView takes Android's focus: it restores the last focused element over the field.
    button.focus();
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(document.activeElement).toBe(field);
    input.dispose();
  });
});
