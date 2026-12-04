// @vitest-environment jsdom
import {fireEvent, render, screen} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import FirstRun from './FirstRun';

it('offers setup in order and collapses after all observed steps complete', () => {
  const actions={addHost:vi.fn(),connectHost:vi.fn(),openCompanion:vi.fn(),openInbox:vi.fn()};
  const view=render(<FirstRun {...actions} hasHost={false} connected={false} companionReady={false} monitoring={false} native />);
  fireEvent.click(screen.getByRole('button',{name:'Add a host'}));
  expect(actions.addHost).toHaveBeenCalledOnce();
  expect((screen.getByRole('button',{name:'Set up the companion'}) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<FirstRun {...actions} hasHost connected companionReady={false} monitoring={false} native />);
  fireEvent.click(screen.getByRole('button',{name:'Set up the companion'}));
  fireEvent.click(screen.getByRole('button',{name:'Enable inbox monitoring'}));
  expect(actions.openCompanion).toHaveBeenCalledOnce();
  expect(actions.openInbox).toHaveBeenCalledOnce();
  view.rerender(<FirstRun {...actions} hasHost connected companionReady monitoring native />);
  expect(screen.queryByRole('region',{name:'Get started'})).toBeNull();
});
