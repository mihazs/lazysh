// @vitest-environment jsdom
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import TerminalSelectionTools from './TerminalSelectionTools';
import type {TerminalAdapter, TerminalRange} from './terminalAdapter';

/** A 10 by 4 screen drawn at (100, 100) with 10 px cells, whose cells 2..4 of row 1 are selected. */
function fakeAdapter() {
  let range: TerminalRange | undefined = {start: {x: 2, y: 1}, end: {x: 4, y: 1}};
  const adapter = {
    subscribe: () => ({dispose() {}}),
    getSelection: () => range && {range, text: 'abc'},
    selectionRange: () => range,
    screenBounds: () => ({left: 100, top: 100, width: 100, height: 40}),
    size: () => ({columns: 10, rows: 4}),
    viewport: () => ({top: 0, rows: 4, length: 4, following: true}),
    cellAt: (x: number, y: number) => ({x: Math.floor((x - 100) / 10), y: Math.floor((y - 100) / 10)}),
    selectedText: () => 'abc',
    select: vi.fn(),
    selectAll: vi.fn(),
    scroll: vi.fn(),
    clearSelection: vi.fn(() => { range = undefined; }),
  };
  return adapter;
}

let now = 0;
beforeEach(() => {
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number; isPrimary: boolean;
    constructor(type: string, options: MouseEventInit & {pointerId?: number; isPrimary?: boolean} = {}) { super(type, options); this.pointerId = options.pointerId ?? 1; this.isPrimary = options.isPrimary ?? true; }
  });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  now = 1000;
  // Pointer events carry a monotonic timestamp: the tests move it by hand.
  vi.spyOn(Event.prototype, 'timeStamp', 'get').mockImplementation(() => now);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(adapter = fakeAdapter()) {
  const outside = document.createElement('button');
  document.body.append(outside);
  render(<TerminalSelectionTools adapter={adapter as unknown as TerminalAdapter} handles onCopy={vi.fn()} onDone={vi.fn()} />);
  const tap = (target: Element, x: number, y: number, {hold = 50, dx = 0} = {}) => {
    fireEvent.pointerDown(target, {pointerId: 1, clientX: x, clientY: y});
    now += hold;
    fireEvent.pointerUp(target, {pointerId: 1, clientX: x + dx, clientY: y});
  };
  return {adapter, outside, tap};
}

it('positions Copy and both handles without waiting for an animation frame', () => {
  mount();
  const tools = screen.getByRole('toolbar', {name: 'Selection actions'});
  expect(tools.style.transform).toBe('translate(120px, 104px)');
  expect(screen.getByRole('button', {name: 'Selection start handle'}).style.transform).toBe('translate(106px, 120px)');
  expect(screen.getByRole('button', {name: 'Selection end handle'}).style.transform).toBe('translate(136px, 120px)');
});

it('parks the controls offscreen, still reachable, until terminal bounds are available', () => {
  const adapter = fakeAdapter();
  vi.spyOn(adapter, 'screenBounds').mockReturnValueOnce({left: 0, top: 0, width: 0, height: 0});
  const requestFrame = vi.fn((_callback: FrameRequestCallback) => 1);
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  mount(adapter);
  const tools = screen.getByRole('toolbar', {name: 'Selection actions'});
  expect(tools.style.transform).toBe('translate(-9999px, -9999px)');
  expect(screen.getByRole('button', {name: 'Selection end handle'}).style.transform).toBe('translate(-9999px, -9999px)');
  expect(screen.getByRole('button', {name: 'Copy screen'})).toBeTruthy();
  requestFrame.mock.calls[0][0](0);
  expect(tools.style.transform).toBe('translate(120px, 104px)');
});

describe('a tap that ends a text selection', () => {
  it('clears it when the tap lands on a control outside the selection', () => {
    const {adapter, outside, tap} = mount();
    tap(outside, 20, 20);
    expect(adapter.clearSelection).toHaveBeenCalledTimes(1);
  });

  it('clears it when the tap lands on unselected cells of the terminal', () => {
    const {adapter, tap} = mount();
    tap(document.body, 105, 135);
    expect(adapter.clearSelection).toHaveBeenCalledTimes(1);
  });

  it('keeps it for a tap on a selected cell, a handle, the actions or a control that asks to keep it', () => {
    const {adapter, outside, tap} = mount();
    tap(document.body, 125, 115);
    tap(document.querySelector('[data-selection-handle="end"]')!, 20, 20);
    tap(screen.getByRole('button', {name: 'Select all'}), 20, 20);
    outside.setAttribute('data-selection-keep', '');
    tap(outside, 20, 20);
    expect(adapter.clearSelection).not.toHaveBeenCalled();
  });

  it('keeps it through a drag that starts outside, which scrolls, and through a long press, which extends it', () => {
    const {adapter, outside, tap} = mount();
    tap(outside, 20, 20, {dx: 40});
    tap(outside, 20, 20, {hold: 600});
    expect(adapter.clearSelection).not.toHaveBeenCalled();
  });

  it('stops listening once the tools are gone', () => {
    const {adapter, outside, tap} = mount();
    cleanup();
    tap(outside, 20, 20);
    expect(adapter.clearSelection).not.toHaveBeenCalled();
  });
});
