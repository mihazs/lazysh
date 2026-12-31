import {browser} from '@wdio/globals';
import {inWebView} from './contexts';
import {adbFor, APP_PACKAGE, forceStop, setPermission} from './device';

// App lifecycle through Appium `mobile:` commands and device.ts, never through the Appium adb_shell feature.

const serial = () => process.env.ANDROID_SERIAL ?? '';

/** Installs (or replaces) the x86_64 debug APK named by LAZYSH_E2E_APK. */
export function installApp(apk = process.env.LAZYSH_E2E_APK) {
  if (!apk) throw new Error('Set LAZYSH_E2E_APK to the x86_64 debug APK (bun run build:android:emulator)');
  return browser.installApp(apk);
}

export const terminateApp = () => browser.terminateApp(APP_PACKAGE);
export const launchApp = () => browser.activateApp(APP_PACKAGE);
/** Stops the app and starts it again with its data intact. */
export async function relaunchApp() { await terminateApp(); await launchApp(); }

/**
 * Clears the app's data (hosts, vault, preferences) and starts it on the empty home. Use it in `after` (or `afterEach` when each
 * test connects its own host) so hosts made by one test never reach the next.
 */
export async function resetApp() {
  // A wait that timed out mid-poll can leave the WebView selected, and clearing the app ends that ChromeDriver session (#5726).
  await browser.switchContext('NATIVE_APP');
  await browser.execute('mobile: clearApp', {appId: APP_PACKAGE});
  await launchApp();
  await markGestureTourSeen();
}

/** Stops the apps a test handed the screen to (a browser a link opened), so the next spec starts with the app in front. `resetApp` brings it back. */
export const stopForeignApps = (packages: Iterable<string>) => Promise.all([...packages].map(pkg => forceStop(adbFor(serial()), pkg)));

/** Marks the first-run gesture tour as seen (same key and version as `gestureTourModel.ts`), so it never covers a session a test drives. */
export const markGestureTourSeen = () => inWebView(() => browser.execute(() => localStorage.setItem('lazysh.gestureTour.v1', '999')));

/** Turns on "Show the action bar on phones" (same key and event as `sideMenuMode.ts`), as the Preferences checkbox does. */
export const showActionBar = () => inWebView(() => browser.execute(() => {
  localStorage.setItem('lazysh.show-action-bar.v1', 'true');
  window.dispatchEvent(new Event('lazysh-show-action-bar'));
}));

/** Runtime permissions change through device.ts, which restores the baseline afterwards. Revoking stops the app. */
export const grantPermission = (permission: string) => setPermission(adbFor(serial()), permission, true);
export const revokePermission = (permission: string) => setPermission(adbFor(serial()), permission, false);
