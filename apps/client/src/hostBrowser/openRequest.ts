import {webUrl} from '../webPage';

/**
 * A page that the app should show in the Host browser tool instead of on this device (docs/host-browser.md, "Open in
 * host browser"). A request is made by a tap: on the terminal's link menu, or on the host-request banner. Only the
 * app's own `http` and `https` links pass; the address is held in memory for the one listener and never stored.
 */
export type HostBrowserOpen = {sessionId: string; url: string};
const listeners = new Set<(request: HostBrowserOpen) => void>();

/** Asks the app to open `url` in the Host browser of `sessionId`. `false` for anything but a plain web address. */
export function requestHostBrowserOpen(sessionId: string, url: string): boolean {
  const checked = webUrl(url);
  if (!checked) return false;
  for (const listener of [...listeners]) listener({sessionId, url: checked});
  return true;
}

export function onHostBrowserOpenRequest(listener: (request: HostBrowserOpen) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
