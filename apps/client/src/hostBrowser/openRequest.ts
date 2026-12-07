import {webUrl} from '../webPage';

/**
 * A page that the app should show in the Host browser tool instead of on this device (docs/host-browser.md, "Open in
 * host browser"). A request is made by a tap: on the terminal's link menu, or on the host-request banner. Only the
 * app's own `http` and `https` links pass; the address is held in memory for the one listener and never stored.
 */
export type HostBrowserOpen = {sessionId: string; url: string};
/** A listener answers `true` when it took the request, so a caller that must not lose the page can fall back. */
const listeners = new Set<(request: HostBrowserOpen) => boolean | void>();

/** Asks the app to open `url` in the Host browser of `sessionId`. `false` for anything but a plain web address, or when no listener took it. */
export function requestHostBrowserOpen(sessionId: string, url: string): boolean {
  const checked = webUrl(url);
  if (!checked) return false;
  return [...listeners].map(listener => listener({sessionId, url: checked})).some(taken => taken === true);
}

export function onHostBrowserOpenRequest(listener: (request: HostBrowserOpen) => boolean | void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
