import {useSyncExternalStore} from 'react';
import {deviceSettingSubscriber} from './deviceSetting';

/** "Show top bar": phones in a session hide the bar for the side menu unless this device keeps it. Device-local; sync never carries it. */
export const topBarKey = 'lazysh.show-top-bar.v1';
const changed = 'lazysh-show-top-bar';
let fallback = false;

function read() {
  try { return localStorage.getItem(topBarKey) === 'true'; } catch { return fallback; }
}

export function setShowTopBar(value: boolean) {
  fallback = value;
  try { localStorage.setItem(topBarKey, String(value)); } catch { /* Storage is blocked: the choice holds until the app restarts. */ }
  window.dispatchEvent(new Event(changed));
}

const subscribe = deviceSettingSubscriber(changed);

export function useShowTopBar() { return useSyncExternalStore(subscribe, read, () => false); }

/** "Show the action bar": the strip of menu, view and bottom-menu buttons above the terminal on phones. Off by default; device-local. */
export const actionBarKey = 'lazysh.show-action-bar.v1';
const actionBarChanged = 'lazysh-show-action-bar';
let actionBarFallback = false;

function readActionBar() {
  try { return localStorage.getItem(actionBarKey) === 'true'; } catch { return actionBarFallback; }
}

export function setShowActionBar(value: boolean) {
  actionBarFallback = value;
  try { localStorage.setItem(actionBarKey, String(value)); } catch { /* Storage is blocked: the choice holds until the app restarts. */ }
  window.dispatchEvent(new Event(actionBarChanged));
}

const subscribeActionBar = deviceSettingSubscriber(actionBarChanged);

export function useShowActionBar() { return useSyncExternalStore(subscribeActionBar, readActionBar, () => false); }

const coarse = '(pointer: coarse)';
function watchPointer(callback: () => void) {
  const media = typeof window.matchMedia === 'function' ? window.matchMedia(coarse) : undefined;
  media?.addEventListener('change', callback);
  return () => media?.removeEventListener('change', callback);
}
const hasTouchPointer = () => typeof window.matchMedia === 'function' && window.matchMedia(coarse).matches;

export const useTouchScreen = () => useSyncExternalStore(watchPointer, hasTouchPointer, () => false);

/** A phone is a narrow window with a touch screen: a narrowed desktop window keeps its top bar, as nothing there could swipe. */
export function useSideMenuMode(hasSession: boolean, narrow: boolean) {
  const touch = useTouchScreen();
  const topBar = useShowTopBar();
  return hasSession && narrow && touch && !topBar;
}
