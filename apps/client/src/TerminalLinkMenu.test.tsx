// @vitest-environment jsdom
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import TerminalLinkMenu from './TerminalLinkMenu';

afterEach(cleanup);
const url = 'https://example.com/a/very/long/path?token=abc&next=%2Fx#frag';
const popoverBox = {width: 300, height: 200, left: 0, top: 0, right: 300, bottom: 200, x: 0, y: 0, toJSON() {}};
const mount = (props: Partial<Parameters<typeof TerminalLinkMenu>[0]> = {}) => {
  const actions = {onCopy: vi.fn(), onOpen: vi.fn(), onOpenHost: vi.fn(), onClose: vi.fn()};
  render(<div className="terminal-pane"><TerminalLinkMenu url={url} x={20} y={30} sheet={false} {...actions} {...props} /></div>);
  return actions;
};

describe('the link menu', () => {
  it('names the whole target and offers Copy and Open, plus Open on host only when it is given', () => {
    mount({onOpenHost: undefined});
    expect(screen.getByRole('menu', {name: url})).toBeTruthy();
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy', 'Open']);
    cleanup();
    const {onOpenHost} = mount();
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy', 'Open', 'Open on host']);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Open on host'}));
    expect(onOpenHost).toHaveBeenCalledOnce();
  });

  it('runs one action and closes, giving the terminal its focus back only for the popover', () => {
    const popover = mount();
    fireEvent.click(screen.getByRole('menuitem', {name: 'Open'}));
    expect(popover.onOpen).toHaveBeenCalledOnce();
    expect(popover.onClose).toHaveBeenCalledWith(true);
    cleanup();
    const sheet = mount({sheet: true});
    fireEvent.click(screen.getByRole('menuitem', {name: 'Copy'}));
    expect(sheet.onCopy).toHaveBeenCalledOnce();
    expect(sheet.onClose).toHaveBeenCalledWith(false);
  });

  it('takes focus as a popover, moves with the arrow keys and closes on Escape', () => {
    const {onClose} = mount();
    const [copy, open, host] = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(copy);
    fireEvent.keyDown(copy, {key: 'ArrowDown'});
    expect(document.activeElement).toBe(open);
    fireEvent.keyDown(open, {key: 'End'});
    expect(document.activeElement).toBe(host);
    fireEvent.keyDown(host, {key: 'ArrowDown'});
    expect(document.activeElement).toBe(copy);
    fireEvent.keyDown(copy, {key: 'ArrowUp'});
    expect(document.activeElement).toBe(host);
    fireEvent.keyDown(host, {key: 'Escape'});
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('as a sheet leaves focus alone, so the soft keyboard stays open, and follows the visual viewport above the keyboard', () => {
    const input = document.createElement('textarea');
    document.body.append(input); input.focus();
    const viewport = new EventTarget() as EventTarget & {height: number; offsetTop: number};
    viewport.height = window.innerHeight - 280; viewport.offsetTop = 0;
    vi.stubGlobal('visualViewport', viewport);
    mount({sheet: true});
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole('menu').parentElement!.style.bottom).toBe('280px');
    const down = new MouseEvent('mousedown', {bubbles: true, cancelable: true});
    screen.getByRole('menuitem', {name: 'Copy'}).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    viewport.height = window.innerHeight;
    act(() => {viewport.dispatchEvent(new Event('resize'));});
    expect(screen.getByRole('menu').parentElement!.style.bottom).toBe('0px');
    vi.unstubAllGlobals(); input.remove();
  });

  it('closes on a press elsewhere or a key meant for the terminal, not on one inside', () => {
    const {onClose} = mount();
    fireEvent.pointerDown(screen.getByRole('menuitem', {name: 'Copy'}));
    fireEvent.keyDown(screen.getByRole('menuitem', {name: 'Copy'}), {key: 'ArrowDown'});
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(document.body, {key: 'a'});
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('opens the popover at the pointer and keeps every edge on screen', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(popoverBox);
    mount({x: window.innerWidth - 10, y: window.innerHeight - 10});
    const style = screen.getByRole('menu').parentElement!.style;
    expect(parseFloat(style.left)).toBe(window.innerWidth - 308);
    expect(parseFloat(style.top)).toBe(window.innerHeight - 10 - 200);
    vi.restoreAllMocks();
  });

  it('keeps the open popover and its focused action in view as the desktop viewport shrinks', () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 1000);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(popoverBox);
    try {
      const {onClose} = mount({x: 1190, y: 950});
      const [copy, open] = screen.getAllByRole('menuitem');
      expect(document.activeElement).toBe(copy);
      fireEvent.keyDown(copy, {key: 'ArrowDown'});
      const style = screen.getByRole('menu').parentElement!.style;
      expect(parseFloat(style.left)).toBe(892);
      expect(parseFloat(style.top)).toBe(750);

      vi.stubGlobal('innerWidth', 800);
      vi.stubGlobal('innerHeight', 480);
      act(() => {window.dispatchEvent(new Event('resize'));});

      expect(parseFloat(style.left)).toBe(492);
      expect(parseFloat(style.top)).toBe(272);
      expect(document.activeElement).toBe(open);
      fireEvent.keyDown(open, {key: 'Escape'});
      expect(onClose).toHaveBeenCalledWith(true);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
