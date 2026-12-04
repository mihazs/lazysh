// @vitest-environment jsdom
import {beforeAll, describe, expect, it, vi} from 'vitest';
import {runTerminalAdapterContract} from './terminalAdapter.contract';
import {XtermTerminalAdapter} from './xtermTerminalAdapter';
import {xtermContractHarness} from './xterm/contractHarness';
import {terminalEditorSelector, terminalRootSelector} from './terminalAdapter';
import {Terminal} from '@xterm/xterm';

beforeAll(() => {
  // jsdom has no matchMedia or canvas; xterm's DOM renderer needs only the former.
  window.matchMedia = ((query: string) => ({matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}})) as never;
});

runTerminalAdapterContract('xterm', xtermContractHarness);

describe('xterm backend specifics', () => {
  it('exposes the typed-input editor and the drawn screen once mounted, and measures nothing without layout', async () => {
    const adapter = new XtermTerminalAdapter(new Terminal({cols: 20, rows: 5}));
    expect(adapter.inputElement()).toBeUndefined();
    const element = document.createElement('div');
    document.body.append(element);
    await adapter.attach({kind: 'dom', element});
    expect(adapter.inputElement()).toBeInstanceOf(HTMLTextAreaElement);
    expect(adapter.screenElement()?.classList.contains('xterm-screen')).toBe(true);
    // App code finds the editor and the root through these markers, not through xterm's class names.
    expect(adapter.inputElement()!.matches(terminalEditorSelector)).toBe(true);
    expect(element.querySelector(terminalRootSelector)).toBe(element.firstElementChild);
    // jsdom lays nothing out: no proposal, no row height, and fitting or re-syncing the view changes nothing.
    expect(adapter.proposeSize()).toBeUndefined();
    expect(adapter.layoutRowHeight()).toBe(0);
    adapter.fit(); adapter.syncViewport();
    expect(adapter.size()).toEqual({columns: 20, rows: 5});
    await adapter.detach();
    expect(element.querySelector('.xterm')).toBeNull();
    await adapter.attach({kind: 'dom', element});
    expect(element.querySelector('.xterm')).not.toBeNull();
    await adapter.dispose();
  });

  it('retires its display-scale subscription with the renderer', async () => {
    const addListener = vi.fn(), removeListener = vi.fn();
    const matchMedia = window.matchMedia;
    const query = vi.spyOn(window, 'matchMedia').mockImplementation(value => ({
      ...matchMedia(value),
      addListener,
      removeListener,
    }));
    const adapter = await xtermContractHarness.create();
    try {
      await adapter.attach(xtermContractHarness.target());
      expect(query).toHaveBeenCalledWith(expect.stringContaining('resolution:'));
      expect(addListener).toHaveBeenCalledOnce();
      await adapter.dispose();
      expect(removeListener).toHaveBeenCalledWith(addListener.mock.calls[0][0]);
    } finally {
      query.mockRestore();
      await adapter.dispose();
    }
  });

  async function mountedAdapter() {
    const adapter = new XtermTerminalAdapter(new Terminal({cols: 20, rows: 5}));
    const element = document.createElement('div');
    document.body.append(element);
    await adapter.attach({kind: 'dom', element});
    return {adapter, element};
  }

  it('ignores a scheduled fit after the terminal renderer is disposed', async () => {
    const {adapter} = await mountedAdapter();
    await adapter.dispose();
    expect(() => adapter.fit()).not.toThrow();
    expect(adapter.proposeSize()).toBeUndefined();
  });

  it('delivers a wheel notch to the mounted element', async () => {
    const {adapter, element} = await mountedAdapter();
    const seen: WheelEvent[] = [];
    element.addEventListener('wheel', event => seen.push(event as WheelEvent));
    adapter.wheel({clientX: 3, clientY: 4, deltaY: -2, unit: 'line'});
    expect(seen.map(event => [event.clientX, event.clientY, event.deltaY, event.deltaMode])).toEqual([[3, 4, -2, WheelEvent.DOM_DELTA_LINE]]);
    await adapter.dispose();
  });

  it('moves a selection with its text when a resize re-wraps the line, and keeps it on the alternate screen', async () => {
    const adapter = await xtermContractHarness.create();
    await adapter.attach(xtermContractHarness.target());
    const write = (data: string) => adapter.write!(new TextEncoder().encode(data));
    await write('abcdefghijklmnopqrstuvwxy\r\n');
    adapter.select({start: {x: 15, y: 0}, end: {x: 2, y: 1}});
    adapter.requestSize({columns: 10, rows: 5});
    // 'pqrst' is columns 5..9 of the second row at 10 columns; 'uvw' starts the third.
    expect(adapter.getSelection()).toEqual({range: {start: {x: 5, y: 1}, end: {x: 2, y: 2}}, text: 'pqrstuvw'});
    adapter.requestSize({columns: 30, rows: 5});
    expect(adapter.getSelection()).toEqual({range: {start: {x: 15, y: 0}, end: {x: 22, y: 0}}, text: 'pqrstuvw'});
    adapter.clearSelection();
    // An alternate-screen program redraws the cells under the selection: the chosen text and cells stay.
    await write('\x1b[?1049h\x1b[1;1Hfirst row\x1b[2;1Hsecond');
    adapter.select({start: {x: 0, y: 0}, end: {x: 8, y: 0}});
    await write('\x1b[1;1H\x1b[2Kother');
    adapter.requestSize({columns: 20, rows: 4});
    expect(adapter.getSelection()).toEqual({range: {start: {x: 0, y: 0}, end: {x: 8, y: 0}}, text: 'first row'});
    await adapter.dispose();
  });

  it('refuses a native mount target', async () => {
    const adapter = new XtermTerminalAdapter(new Terminal());
    await expect(adapter.attach({kind: 'native', anchorId: 'x'})).rejects.toThrow('DOM');
    await adapter.dispose();
    expect(adapter.capabilities.nativeRendering).toBe(false);
  });
});
