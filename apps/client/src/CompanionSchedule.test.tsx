// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import CompanionSchedule from './CompanionSchedule';
import {answer,calls} from './test/routedInvoke';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));
afterEach(()=>{cleanup();vi.clearAllMocks();});
const schedule={revision:4,policy:'install',channel:'stable',intervalHours:24,window:null,timer:{kind:'systemd',supported:true,installed:false,enabled:false,drift:false}};
it('sends only changed schedule fields with the host revision and confirms timer state',async()=>{
  answer({get_companion_schedule:[schedule],update_companion_schedule:[{...schedule,revision:5,intervalHours:6}],set_companion_timer:[{...schedule,revision:5,intervalHours:6,timer:{...schedule.timer,installed:true,enabled:true}}]});
  render(<CompanionSchedule sessionId="a" visible revision={4} reload={0}/>);
  fireEvent.change(await screen.findByLabelText('Check interval (hours)'),{target:{value:'6'}});fireEvent.click(screen.getByRole('button',{name:'Save schedule'}));
  await screen.findByText('Schedule saved.');expect(calls('update_companion_schedule')[0][1]).toEqual({sessionId:'a',change:{expectedRevision:4,policy:'install',intervalHours:6}});
  fireEvent.click(screen.getByRole('button',{name:'Enable scheduled timer'}));await screen.findByText('Timer state confirmed.');
});
it('keeps a conflicting draft while loading the current revision for review',async()=>{
  answer({get_companion_schedule:[schedule,{...schedule,revision:5,channel:'prerelease'}],update_companion_schedule:[()=>Promise.reject('conflict'),{...schedule,revision:6,channel:'prerelease',intervalHours:3}]});
  render(<CompanionSchedule sessionId="a" visible revision={4} reload={0}/>);
  fireEvent.change(await screen.findByLabelText('Check interval (hours)'),{target:{value:'3'}});fireEvent.click(screen.getByRole('button',{name:'Save schedule'}));
  await screen.findByText(/Review your draft/);expect(screen.getByLabelText('Check interval (hours)')).toHaveProperty('value','3');
  fireEvent.click(screen.getByRole('button',{name:'Save schedule'}));await waitFor(()=>expect(calls('update_companion_schedule')).toHaveLength(2));
  expect(calls('update_companion_schedule')[1][1]).toEqual({sessionId:'a',change:{expectedRevision:5,policy:'install',intervalHours:3}});
});
it('rejects invalid input and does not promise a timer state the host did not confirm',async()=>{
  answer({get_companion_schedule:[schedule],set_companion_timer:[schedule]});render(<CompanionSchedule sessionId="a" visible revision={4} reload={0}/>);
  fireEvent.change(await screen.findByLabelText('Install window in host local time (optional)'),{target:{value:'12:00-12:00'}});fireEvent.click(screen.getByRole('button',{name:'Save schedule'}));
  expect(screen.getByRole('alert').textContent).toContain('valid window');expect(calls('update_companion_schedule')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:'Enable scheduled timer'}));await screen.findByText('The host did not confirm the requested timer state.');
});

it('waits for a hidden save and preserves the rejected draft when reopened',async()=>{
  let reject!:(error:unknown)=>void;
  answer({get_companion_schedule:[schedule,{...schedule,revision:5,channel:'prerelease'}],update_companion_schedule:[()=>new Promise((_,no)=>{reject=no;})]});
  const view=render(<CompanionSchedule sessionId="hidden" visible revision={4} reload={0}/>);
  fireEvent.change(await screen.findByLabelText('Check interval (hours)'),{target:{value:'3'}});fireEvent.click(screen.getByRole('button',{name:'Save schedule'}));
  view.rerender(<CompanionSchedule sessionId="hidden" visible={false} revision={4} reload={0}/>);
  view.rerender(<CompanionSchedule sessionId="hidden" visible revision={4} reload={0}/>);
  expect(calls('get_companion_schedule')).toHaveLength(1);
  await act(async()=>reject('conflict'));
  await screen.findByText(/Review your draft/);
  expect(screen.getByLabelText('Check interval (hours)')).toHaveProperty('value','3');
  expect(screen.getByLabelText('Release channel')).toHaveProperty('value','prerelease');
});
it('hides controls for an older companion and reports failed timer operations',async()=>{
  answer({get_companion_schedule:[null]});const view=render(<CompanionSchedule sessionId="old" visible revision={0} reload={0}/>);
  await waitFor(()=>expect(calls('get_companion_schedule')).toHaveLength(1));expect(screen.queryByRole('button',{name:'Save schedule'})).toBeNull();view.unmount();
  answer({get_companion_schedule:[schedule],set_companion_timer:[()=>Promise.reject('scheduler unavailable')]});render(<CompanionSchedule sessionId="new" visible revision={4} reload={0}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Enable scheduled timer'}));await screen.findByText(/Timer operation failed/);
  expect(screen.queryByText('Timer state confirmed.')).toBeNull();
});
it('does not claim success if the host reports a different schedule',async()=>{
  answer({get_companion_schedule:[schedule],update_companion_schedule:[{...schedule,revision:5,intervalHours:12}]});render(<CompanionSchedule sessionId="a" visible revision={4} reload={0}/>);
  fireEvent.change(await screen.findByLabelText('Check interval (hours)'),{target:{value:'6'}});fireEvent.click(screen.getByRole('button',{name:'Save schedule'}));
  await screen.findByText('The host did not confirm the requested schedule. Review its current values.');
});
