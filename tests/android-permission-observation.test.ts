import {expect, test} from 'bun:test';
import {permissionObservation} from '../apps/client/mobile-e2e/support/permissions';

const permission = 'android.permission.POST_NOTIFICATIONS';
test('permission evidence distinguishes a missing, denied or mixed package entry without exposing the dump', () => {
  const entry = (granted: boolean) => `  ${permission}: granted=${granted}, flags=[private]`;
  expect(permissionObservation('private text', permission)).toEqual({granted: false, state: 'missing'});
  expect(permissionObservation(entry(false), permission)).toEqual({granted: false, state: 'denied'});
  expect(permissionObservation(entry(true), permission)).toEqual({granted: true, state: 'granted'});
  expect(permissionObservation(`${entry(true)}\n${entry(false)}`, permission)).toEqual({granted: true, state: 'mixed'});
});
