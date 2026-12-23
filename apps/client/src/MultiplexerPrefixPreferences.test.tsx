// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, it} from 'vitest';
import MultiplexerShortcuts from './MultiplexerShortcuts';
import PreferencesPanel from './PreferencesPanel';

afterEach(() => { cleanup(); localStorage.clear(); });

it('saves each multiplexer prefix from Preferences without a session, and an open shortcut panel follows', () => {
  localStorage.setItem('lazysh.multiplexer.prefix.herdr', 'Ctrl+s');
  render(<><MultiplexerShortcuts sessionId="attached" kind="rmux" /><PreferencesPanel initialPage="muxPrefix" /></>);
  const panel = within(screen.getByRole('region', {name: 'rmux prefix shortcuts'}));
  const tmux = within(screen.getByRole('region', {name: 'tmux prefix shortcuts'}));
  const herdr = within(screen.getByRole('region', {name: 'herdr prefix shortcuts'}));
  expect(herdr.getByLabelText('Multiplexer prefix key')).toHaveProperty('value', 'Ctrl+s');

  fireEvent.change(tmux.getByLabelText('Multiplexer prefix key'), {target: {value: 'Ctrl+b n'}});
  expect(tmux.getByRole('button', {name: 'Save prefix key'})).toHaveProperty('disabled', true);
  fireEvent.change(tmux.getByLabelText('Multiplexer prefix key'), {target: {value: 'Ctrl+a'}});
  fireEvent.click(tmux.getByRole('button', {name: 'Save prefix key'}));

  expect(localStorage.getItem('lazysh.multiplexer.prefix.tmux')).toBe('Ctrl+a');
  expect(localStorage.getItem('lazysh.multiplexer.prefix.herdr')).toBe('Ctrl+s');
  expect(panel.getByLabelText('Multiplexer prefix key')).toHaveProperty('value', 'Ctrl+a');
});
