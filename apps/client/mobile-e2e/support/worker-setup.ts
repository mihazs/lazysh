import {browser} from '@wdio/globals';
import {markGestureTourSeen} from './app';
import {forbidPause} from './guards';

// A Mocha root hook fails the suite if setup fails; WDIO's global before hook only logs errors.
export const mochaHooks = {beforeAll: async () => { forbidPause(browser); await markGestureTourSeen(); }};
