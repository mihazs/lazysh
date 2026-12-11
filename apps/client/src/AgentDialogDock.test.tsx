// @vitest-environment jsdom
import {useCallback, useEffect} from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import DialogDock, {type DockDialog} from './AgentDialogDock';
import {publishComposerControl, publishDockSlot, useDocked} from './agentDialogAnswer';
import type {TerminalControl} from './ChatTerminalInput';

afterEach(() => {cleanup(); publishComposerControl('s', undefined);});
/** The Agent view's side of the contract: one dock under the dialog and a witness of whether the message box has to give way. */
function View({dialog, dock = true}: {dialog?: DockDialog; dock?: boolean}) {
  const slot = useCallback((element: HTMLDivElement | null) => {publishDockSlot('s', dock ? element ?? undefined : undefined);}, [dock]);
  const docked = useDocked('s');
  useEffect(() => () => publishDockSlot('s', undefined), []);
  return <main><div data-testid="dock" ref={slot}/><p data-testid="box" hidden={docked}>box</p>{dialog && <DialogDock sessionId="s" dialog={dialog}/>}</main>;
}
const base: DockDialog = {id: 'd', title: 'Pick one', options: [{label: 'Red', detail: 'warm', onSelect: () => undefined}, {label: 'Blue', onSelect: () => undefined}]};

it('draws the dialog in the dock and hides the message box for as long as it is open', () => {
  const view = render(<View dialog={base}/>);
  const dock = screen.getByTestId('dock');
  expect(within(dock).getByRole('region', {name: 'Pick one'})).toBeTruthy();
  expect(screen.getByTestId('box').hidden).toBe(true);
  view.rerender(<View/>);
  expect(dock.childElementCount).toBe(0);
  expect(screen.getByTestId('box').hidden).toBe(false);
});

it('draws in place and leaves the message box alone when the view has no dock', () => {
  render(<View dialog={base} dock={false}/>);
  expect(screen.getByRole('region', {name: 'Pick one'}).parentElement?.tagName).toBe('MAIN');
  expect(screen.getByTestId('box').hidden).toBe(false);
});

it('chooses the row of a number key, but not while a field has the keys', () => {
  const chosen: string[] = [];
  const dialog: DockDialog = {...base, options: ['Red', 'Blue'].map(label => ({label, onSelect: () => chosen.push(label)})), other: {label: 'Your answer', submit: 'Send', onSubmit: text => chosen.push(`typed:${text}`)}};
  render(<View dialog={dialog}/>);
  fireEvent.keyDown(window, {key: '2'});
  fireEvent.keyDown(window, {key: '9'});
  fireEvent.keyDown(screen.getByLabelText('Your answer'), {key: '1'});
  expect(chosen).toEqual(['Blue']);
  fireEvent.change(screen.getByLabelText('Your answer'), {target: {value: '  Teal '}});
  fireEvent.click(screen.getByRole('button', {name: 'Send'}));
  expect(chosen).toEqual(['Blue', 'typed:Teal']);
});

it('keeps the entire typed answer and only submits text the guarded dialog can carry', () => {
  const send = vi.fn();
  render(<View dialog={{...base, other: {label: 'Your answer', submit: 'Send', onSubmit: send}}}/>);
  const field = screen.getByRole<HTMLInputElement>('textbox', {name: 'Your answer'});
  const button = screen.getByRole<HTMLButtonElement>('button', {name: 'Send'});
  // This fits a 1000-character field but is 1002 UTF-8 bytes.
  const boundary = 'é'.repeat(500), oversized = boundary + 'é';
  fireEvent.change(field, {target: {value: oversized}});
  fireEvent.submit(field.form!);
  expect(send).not.toHaveBeenCalled();
  expect(button.disabled).toBe(true);
  expect(field.maxLength).toBe(-1);
  expect(field.value).toBe(oversized);
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain('Your full draft is still here');
  const longPaste='A'.repeat(1600)+'tail';
  fireEvent.change(field, {target: {value: longPaste}});
  expect(field.value).toBe(longPaste);
  expect(button.disabled).toBe(true);
  fireEvent.change(field, {target: {value: boundary}});
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(button);
  expect(send).toHaveBeenCalledExactlyOnceWith(boundary);
});

it('numbers pages, checks several rows and sends them with the page action', () => {
  const sent = vi.fn();
  const toggled: string[] = [];
  render(<View dialog={{...base, progress: {page: 2, pages: 3}, multiple: true, options: [{label: 'Red', checked: true, onSelect: () => toggled.push('Red')}, {label: 'Blue', onSelect: () => toggled.push('Blue')}],
    actions: [{id: 'next', label: 'Send answer', tone: 'primary', onClick: sent}]}}/>);
  expect(screen.getByText('2 of 3')).toBeTruthy();
  expect((screen.getByRole('checkbox', {name: 'Red'}) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', {name: 'Blue'}));
  fireEvent.click(screen.getByRole('button', {name: 'Send answer'}));
  expect(toggled).toEqual(['Blue']);
  expect(sent).toHaveBeenCalledOnce();
});

it('keeps a way to stop the agent in the dock, asking twice', () => {
  const stop = vi.fn();
  publishComposerControl('s', {ready: true, busy: false, failed: false, stop} as unknown as TerminalControl);
  render(<View dialog={base}/>);
  fireEvent.click(screen.getByRole('button', {name: 'Request stop'}));
  expect(stop).not.toHaveBeenCalled();
  act(() => {fireEvent.click(screen.getByRole('button', {name: 'Tap again to stop the agent'}));});
  expect(stop).toHaveBeenCalledOnce();
});
