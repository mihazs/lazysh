import {afterEach,expect,it,vi} from 'vitest';
import {applicationRetired,observeRelaunch,observeSessionOpen,staleSessionOutcome} from '../../native-e2e/relaunchObservation';

afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks();});

it('reports completed, rejected, missing and still-pending stale sessions without exposing errors',async()=>{
  expect(await staleSessionOutcome(undefined)).toBe('absent');
  expect(await staleSessionOutcome({deleteSession:async()=>{}})).toBe('completed');
  expect(await staleSessionOutcome({deleteSession:async()=>{throw Error('private session');}})).toBe('rejected');
  vi.useFakeTimers();
  const pending=staleSessionOutcome({deleteSession:()=>new Promise(()=>{})},5000);
  await vi.advanceTimersByTimeAsync(4999);
  let settled=false;void pending.then(()=>{settled=true;});await Promise.resolve();
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toBe('timed-out');
  expect(vi.getTimerCount()).toBe(0);
});

it('does not retire a killed application while its single-instance name is still owned',async()=>{
  const killed={start:'7'};
  const owned=vi.fn(async()=>true),released=async()=>false;
  expect(await applicationRetired(killed,{start:'7',state:'S'},owned)).toBeUndefined();
  expect(owned).not.toHaveBeenCalled();
  for(const gone of [{start:'7',state:'Z'},{start:'8',state:'S'},undefined]) {
    expect(await applicationRetired(killed,gone,owned)).toBeUndefined();
    expect(await applicationRetired(killed,gone,released)).toBe(true);
  }
});

it('logs only fixed outcome fields and preserves the original failure',async()=>{
  const log=vi.spyOn(console,'info').mockImplementation(()=>{});
  expect(await observeRelaunch('retirement',async()=>42)).toBe(42);
  const error=Error('private driver output');
  await expect(observeRelaunch('new-session-and-owner',async()=>{throw error;})).rejects.toBe(error);
  expect(log.mock.calls.map(([line])=>line)).toEqual([
    expect.stringMatching(/^Owned GUI relaunch: phase=retirement; outcome=completed; elapsedMs=\d+$/),
    expect.stringMatching(/^Owned GUI relaunch: phase=new-session-and-owner; outcome=failed; elapsedMs=\d+$/),
  ]);
});

it('does not replace the driver failure when logging fails',async()=>{
  vi.spyOn(console,'info').mockImplementation(()=>{throw Error('log failed');});
  const error=Error('driver failed');
  await expect(observeRelaunch('new-session-and-owner',async()=>{throw error;})).rejects.toBe(error);
});

it('samples owned WebDriver startup only after a refused session and preserves the startup error',async()=>{
  const log=vi.spyOn(console,'info').mockImplementation(()=>{});
  const sample=vi.fn(async()=>({tauriDriver:true,webKitDriver:true,application:false,singleton:'absent' as const}));
  expect(await observeSessionOpen(async()=>42,sample)).toBe(42);
  expect(sample).not.toHaveBeenCalled();

  const error=Error('private driver output');
  const open=async()=>{throw error;};
  await expect(observeSessionOpen(open,sample)).rejects.toBe(error);
  expect(sample).toHaveBeenCalledOnce();
  expect(log).toHaveBeenLastCalledWith('Owned GUI session open failed: tauriDriver=true; webKitDriver=true; application=false; singleton=absent');
  sample.mockRejectedValueOnce(Error('private process snapshot'));
  await expect(observeSessionOpen(open,sample)).rejects.toBe(error);
  expect(log).toHaveBeenLastCalledWith('Owned GUI session open failed: process or bus observation unavailable');
});
