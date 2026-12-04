import {adbFor, APP_PACKAGE} from './device';

type PermissionObservation = {granted: boolean; state: 'granted' | 'denied' | 'missing' | 'mixed'};

/** Classify only the requested permission; never return package-manager output. */
export function permissionObservation(dump: string, permission: string): PermissionObservation {
  const pattern = permission.replace(/\./g, '\\.');
  const granted = new RegExp(`${pattern}: granted=true`).test(dump);
  const denied = new RegExp(`${pattern}: granted=false`).test(dump);
  return {granted, state: granted && denied ? 'mixed' : granted ? 'granted' : denied ? 'denied' : 'missing'};
}

/** Read the permission and a bounded diagnostic from the package manager. */
export async function observePermission(permission: string) {
  const dump = await adbFor(process.env.ANDROID_SERIAL ?? '')('shell', 'dumpsys', 'package', APP_PACKAGE);
  return permissionObservation(dump, permission);
}

/** Whether the app holds `permission` right now, read from the package manager. */
export async function isGranted(permission: string) {
  return (await observePermission(permission)).granted;
}
