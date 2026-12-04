// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import AgentStarting from './AgentStarting';
import {startingTimeoutMs} from './startingProgress';

beforeEach(()=>vi.useFakeTimers());
afterEach(()=>{cleanup();vi.useRealTimers();});

describe('the starting row of the Agent view',()=>{
  it('spins with the agent and folder, then offers the terminal and a dismissal when the agent has not reported in time',()=>{
    const show=vi.fn(),dismiss=vi.fn();
    render(<AgentStarting starting={{agent:'Codex',folder:'/srv/api',since:Date.now()}} onShowTerminal={show} onDismiss={dismiss}/>);
    const row=screen.getByRole('status');
    expect(row.textContent).toContain('Starting Codex…');
    expect(row.textContent).toContain('/srv/api');
    expect(row.querySelector('.spinner')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    act(()=>{vi.advanceTimersByTime(startingTimeoutMs-1);});
    expect(row.textContent).toContain('Starting Codex…');
    act(()=>{vi.advanceTimersByTime(1);});
    expect(row.textContent).toContain('Codex has not reported yet');
    expect(row.querySelector('.spinner')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Show terminal'}));
    fireEvent.click(screen.getByRole('button',{name:'Dismiss'}));
    expect(show).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
  it('starts in the late state when the launch is already older than the timeout',()=>{
    render(<AgentStarting starting={{agent:'Codex',folder:'',since:Date.now()-startingTimeoutMs-1}} onShowTerminal={vi.fn()} onDismiss={vi.fn()}/>);
    expect(screen.getByRole('status').textContent).toContain('Codex has not reported yet');
  });
});
