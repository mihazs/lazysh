import {describe,expect,it} from 'vitest';
import {startingDone,startingRemaining,startingTimeoutMs} from './startingProgress';

describe('when a launched agent counts as reported',()=>{
  it('is not done while the view still follows the pane it followed before, or none',()=>{
    expect(startingDone('%3','%3')).toBe(false);
    expect(startingDone('%3',undefined)).toBe(false);
    expect(startingDone(undefined,undefined)).toBe(false);
  });
  it('is done once an agent is followed in another pane, or in any pane when none was followed',()=>{
    expect(startingDone('%3','%7')).toBe(true);
    expect(startingDone(undefined,'%7')).toBe(true);
  });
  it('waits the timeout from the launch, never a negative time',()=>{
    expect(startingRemaining(1000,1000)).toBe(startingTimeoutMs);
    expect(startingRemaining(1000,1000+startingTimeoutMs-1)).toBe(1);
    expect(startingRemaining(1000,1000+startingTimeoutMs+5000)).toBe(0);
  });
});
