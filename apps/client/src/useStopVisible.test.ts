// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,renderHook} from '@testing-library/react';
import {STOP_GRACE_MS,stopWanted,useStopVisible} from './useStopVisible';

beforeEach(()=>{vi.useFakeTimers();});
afterEach(()=>{vi.useRealTimers();});

it('wants Stop only for a stoppable agent that runs a turn with no dialog open',()=>{
  const ok={stoppable:true,running:true,dialog:false};
  expect(stopWanted(ok)).toBe(true);
  // Idle, waiting, blocked and unknown states all arrive as running=false.
  expect(stopWanted({...ok,running:false})).toBe(false);
  expect(stopWanted({...ok,dialog:true})).toBe(false);
  expect(stopWanted({...ok,stoppable:false})).toBe(false);
});

it('shows Stop at once and hides it only after the grace has passed without work',()=>{
  const {result,rerender}=renderHook(({wanted})=>useStopVisible(wanted),{initialProps:{wanted:false}});
  expect(result.current).toBe(false);
  rerender({wanted:true});expect(result.current).toBe(true);
  rerender({wanted:false});expect(result.current).toBe(true);
  act(()=>{vi.advanceTimersByTime(STOP_GRACE_MS-1);});expect(result.current).toBe(true);
  act(()=>{vi.advanceTimersByTime(1);});expect(result.current).toBe(false);
});

it('keeps Stop through a state that blinks off and on inside the grace',()=>{
  const {result,rerender}=renderHook(({wanted})=>useStopVisible(wanted),{initialProps:{wanted:true}});
  rerender({wanted:false});act(()=>{vi.advanceTimersByTime(STOP_GRACE_MS-100);});
  rerender({wanted:true});act(()=>{vi.advanceTimersByTime(STOP_GRACE_MS*2);});
  expect(result.current).toBe(true);
});
