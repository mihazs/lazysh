import {LocalUiError} from '../i18n/localError';
import {untrusted} from './model';

/**
 * Attaching to a browser the user already runs (docs/host-browser.md, "Attaching to the normal profile"). The
 * phone never names a port or a path: it picks an id that discovery printed and passes it back with the kind that
 * came with it.
 */
export type BrowserKind = 'chrome' | 'firefox';
export type DiscoveredBrowser = {id: string; browser: BrowserKind; name: string};
/** `acknowledged` is the user's confirmation of what attaching exposes; the bridge refuses the open without it. */
export type AttachRequest = {id: string; kind: BrowserKind; acknowledged: true};

const MAX_BROWSERS = 16;
const MAX_NAME = 128;
const invalid = () => new LocalUiError('hostBrowserInvalidMessage');

/** The answer of `host_browser_discover`, read again because the web view is the last boundary before the picker. */
export function decodeDiscovery(answer: unknown): DiscoveredBrowser[] {
  const row = answer as {schemaVersion?: unknown; browsers?: unknown} | null;
  if (!row || typeof row !== 'object' || row.schemaVersion !== 1 || !Array.isArray(row.browsers) || row.browsers.length > MAX_BROWSERS) throw invalid();
  return row.browsers.map((found: unknown) => {
    const item = found as Record<string, unknown> | null;
    if (!item || typeof item !== 'object' || Object.keys(item).sort().join() !== 'browser,id,name'
      || (item.browser !== 'chrome' && item.browser !== 'firefox')
      || typeof item.id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(item.id)
      || typeof item.name !== 'string' || untrusted(item.name, MAX_NAME) !== item.name || !item.name) throw invalid();
    return {id: item.id, browser: item.browser, name: item.name};
  });
}

/** Lists the browsers the host can attach to; it starts nothing. Failures keep the bridge's own error, such as the switch being off. */
export async function discoverHostBrowsers(invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>, sessionId: string) {
  return decodeDiscovery(await invoke('host_browser_discover', {sessionId}));
}
