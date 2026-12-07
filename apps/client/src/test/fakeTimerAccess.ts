import {afterEach,beforeEach,vi} from 'vitest';
import {cleanup} from '@testing-library/react';
import {applyAccessStatus} from '../access';

/** Registers the hooks a polling-hook test needs: fake timers, a fresh unlocked access generation per test, and a clean DOM and mock state afterwards. */
export function installFakeTimerAccess() {
  let revision=0;
  beforeEach(()=>{vi.useFakeTimers();applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(++revision),nonce:'b'.repeat(64)});});
  afterEach(()=>{cleanup();vi.clearAllMocks();vi.useRealTimers();});
}
