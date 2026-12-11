import {$, browser} from '@wdio/globals';
import {adbFor, setNavigation} from './device';
import {inNative, inWebView} from './contexts';
import {screenSize, swipe} from './gestures';
import {relaunchApp} from './app';
import {parseFocusedPackage, parseSystemZones} from './zones';

export const OVERLAYS = ['threebutton', 'gestural', 'gestural_wide_back', 'gestural_extra_wide_back'] as const;
export type Overlay = (typeof OVERLAYS)[number];
export const isGestural = (overlay: Overlay) => overlay !== 'threebutton';
const CATEGORY = 'com.android.internal.systemui.navbar.';
const adb = () => adbFor(process.env.ANDROID_SERIAL ?? '');

/** device.ts restores the original overlay after the worker, even if a gesture fails. */
export async function useNavigation(overlay: Overlay) {
  const name = CATEGORY + overlay;
  const list = () => adb()('shell', 'cmd', 'overlay', 'list', '--user', '0');
  if (!(await list()).includes(name)) return false;
  await setNavigation(adb(), name);
  await browser.waitUntil(async () => (await list()).split('\n').some(line => line.trim() === '[x] ' + name),
    {timeoutMsg: `The ${overlay} navigation overlay was not enabled`});
  await relaunchApp();
  return true;
}

const windowDump = () => adb()('shell', 'dumpsys', 'window', 'displays');
export async function readSystemZones() { return parseSystemZones(await windowDump()); }
export async function foregroundPackage() { return parseFocusedPackage(await windowDump()); }

interface AppInsets {left: number; right: number; bottom: number; mandatoryBottom: number; navigation: 'gesture' | 'buttons' | 'unknown'}
export const readAppInsets = () => inWebView(() => browser.execute(async () =>
  (window as unknown as {__TAURI_INTERNALS__: {invoke(command: string): Promise<AppInsets>}}).__TAURI_INTERNALS__.invoke('edge_gesture_insets')));
export const devicePixelRatio = () => inWebView(() => browser.execute(() => window.devicePixelRatio));
export const webViewRect = () => inNative(async () => {
  const view = $('android=new UiSelector().className("android.webkit.WebView")', {strict: false});
  return {...await view.getLocation(), ...await view.getSize()};
});

/** The default inset mode uses an app band strictly beyond the system Back/Home strip, not a visible line. */
export async function appSwipe(edge: 'left' | 'bottom', overlay: Overlay) {
  const view = await webViewRect(), app = await readAppInsets(), ratio = await devicePixelRatio();
  const margin = isGestural(overlay) ? 4 : 0;
  if (edge === 'left') {
    const from = {x: view.x + (app.left + margin + 12) * ratio, y: view.y + view.height * 0.4};
    await swipe(from, {x: view.x + view.width * 0.7, y: from.y});
  } else {
    const from = {x: view.x + view.width / 2, y: view.y + view.height - (Math.max(app.bottom, app.mandatoryBottom) + margin + 12) * ratio};
    await swipe(from, {x: from.x, y: view.y + view.height * 0.4});
  }
}

export async function systemBack(overlay: Overlay) {
  if (!isGestural(overlay)) { await inNative(() => browser.back()); return; }
  const {width, height} = await screenSize();
  await swipe({x: 2, y: height * 0.4}, {x: width * 0.4, y: height * 0.4}, 180);
}
