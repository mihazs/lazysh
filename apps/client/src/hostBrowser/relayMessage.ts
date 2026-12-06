import {LocalUiError} from '../i18n/localError';
import {untrusted, type Blocked, type PageDialog, type View} from './model';

/**
 * One answer to `host_browser_next` (docs/host-browser.md, "App bridge"): `0` alone is nothing, `1` and a JSON
 * object, or `2` and a frame (`sequence:u32be width:u16be height:u16be scrollY:f32be timestampMs:u64be`, then the
 * JPEG). The app already validated every field; they are read again here because the web view is the last
 * boundary before the page's text reaches the screen.
 */
export type RelayMessage =
  | {kind: 'idle'}
  | {kind: 'state'; run: 'running' | 'paused' | 'awaitingApproval'; capabilities?: BrowserCapabilities}
  | {kind: 'page'; title: string; url: string}
  | {kind: 'quality'; rung: 'high' | 'balanced' | 'low' | 'minimal'; pinned: boolean}
  | {kind: 'tabs'; view: View}
  | {kind: 'dialog'; dialog: PageDialog}
  | {kind: 'dialogClosed'}
  | {kind: 'notice'; notice: Blocked}
  | {kind: 'refused'; reason: string; count: number}
  | {kind: 'loadFailed'; reason: LoadFailure; url: string}
  | {kind: 'loaded'}
  | {kind: 'closed'; reason: string; detail?: string}
  | {kind: 'frame'; sequence: number; width: number; height: number; scrollY: number; timestampMs: number; jpeg: Uint8Array};

/** Why the shown page did not load: the relay's closed set, never the browser's own words. */
export const LOAD_FAILURES = ['Unreachable', 'NameNotResolved', 'Refused', 'CertificateInvalid', 'TimedOut', 'Other'] as const;
export type LoadFailure = typeof LOAD_FAILURES[number];
const HEADER = 20;
const MAX_TITLE = 512;
const MAX_URL = 2048;
const MAX_DETAIL = 256;
const invalid = () => new LocalUiError('hostBrowserInvalidMessage');
const text = (value: unknown, most: number) => typeof value === 'string' && [...value].length <= most;
export type BrowserCapabilities = {attached?: boolean; pinch?: boolean; composition?: boolean; unavailable?: {pinch?: 'NoPagePinch' | 'Other'; composition?: 'NoTextInsertion' | 'Other'}};

function capabilities(value: unknown): BrowserCapabilities {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  if ((row.attached !== undefined && typeof row.attached !== 'boolean') || (row.pinch !== undefined && typeof row.pinch !== 'boolean') || (row.composition !== undefined && typeof row.composition !== 'boolean')) throw invalid();
  const result: BrowserCapabilities = {...row.attached === undefined ? {} : {attached: row.attached}, pinch: row.pinch as boolean | undefined, composition: row.composition as boolean | undefined};
  if (row.unavailable !== undefined) {
    if (!row.unavailable || typeof row.unavailable !== 'object' || Array.isArray(row.unavailable)) throw invalid();
    const reasons = row.unavailable as Record<string, unknown>;
    if ((reasons.pinch !== undefined && reasons.pinch !== 'NoPagePinch' && reasons.pinch !== 'Other')
      || (reasons.composition !== undefined && reasons.composition !== 'NoTextInsertion' && reasons.composition !== 'Other')) throw invalid();
    result.unavailable = {pinch: reasons.pinch as 'NoPagePinch' | 'Other' | undefined, composition: reasons.composition as 'NoTextInsertion' | 'Other' | undefined};
  }
  return result;
}

export function decodeRelayMessage(answer: ArrayBuffer | Uint8Array | number[]): RelayMessage {
  const bytes = answer instanceof Uint8Array ? answer : new Uint8Array(answer);
  if (bytes.length === 1 && bytes[0] === 0) return {kind: 'idle'};
  if (bytes[0] === 2) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (bytes.length <= 1 + HEADER || view.getUint16(5) === 0 || view.getUint16(7) === 0) throw invalid();
    return {kind: 'frame', sequence: view.getUint32(1), width: view.getUint16(5), height: view.getUint16(7), scrollY: view.getFloat32(9),
      timestampMs: Number(view.getBigUint64(13)), jpeg: bytes.subarray(1 + HEADER)};
  }
  if (bytes[0] !== 1) throw invalid();
  let value: Record<string, unknown>;
  try { value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(1))); } catch { throw invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  switch (value.type) {
    case 'state':
      if (value.state !== 'running' && value.state !== 'paused' && value.state !== 'awaitingApproval') throw invalid();
      return {kind: 'state', run: value.state, ...value.capabilities === undefined ? {} : {capabilities: capabilities(value.capabilities)}};
    case 'quality':
      if (typeof value.rung !== 'string' || !['high', 'balanced', 'low', 'minimal'].includes(value.rung) || typeof value.pinned !== 'boolean') throw invalid();
      return {kind: 'quality', rung: value.rung as 'high' | 'balanced' | 'low' | 'minimal', pinned: value.pinned};
    case 'page':
      if (!text(value.title, MAX_TITLE) || !text(value.url, MAX_URL)) throw invalid();
      return {kind: 'page', title: value.title as string, url: value.url as string};
    case 'tabs': {
      if (!Array.isArray(value.tabs) || value.tabs.length > 16 || typeof value.activeId !== 'string' || new TextEncoder().encode(value.activeId).length > 64
        || typeof value.canGoBack !== 'boolean' || typeof value.canGoForward !== 'boolean' || typeof value.loading !== 'boolean') throw invalid();
      const tabs = value.tabs.map((tab: unknown) => {
        if (!tab || typeof tab !== 'object' || Array.isArray(tab)) throw invalid();
        const row = tab as Record<string, unknown>;
        if (typeof row.id !== 'string' || new TextEncoder().encode(row.id).length > 64 || !text(row.title, 200) || !text(row.url, MAX_URL)
          || untrusted(row.url, MAX_URL + 1) !== row.url) throw invalid();
        return {id: row.id, title: untrusted(row.title, 200), url: row.url as string};
      });
      return {kind: 'tabs', view: {tabs, activeId: value.activeId, canGoBack: value.canGoBack, canGoForward: value.canGoForward, loading: value.loading}};
    }
    case 'dialog':
      if (!['alert','confirm','prompt','beforeunload'].includes(value.kind as string) || !text(value.message, 1000) || !text(value.defaultPrompt, 1000)) throw invalid();
      return {kind: 'dialog', dialog: {kind: value.kind as PageDialog['kind'], message: untrusted(value.message, 1000, true), defaultPrompt: untrusted(value.defaultPrompt, 1000, true)}};
    case 'dialogClosed': return {kind: 'dialogClosed'};
    case 'notice':
      if ((value.kind !== 'download' && value.kind !== 'fileChooser') || !Number.isSafeInteger(value.count) || (value.count as number) < 1) throw invalid();
      return {kind: 'notice', notice: value.kind};
    case 'refused':
      if (typeof value.reason !== 'string' || !Number.isSafeInteger(value.count) || (value.count as number) < 1) throw invalid();
      return {kind: 'refused', reason: value.reason, count: value.count as number};
    case 'loadFailed': {
      // A reason this app does not know is `Other`: a later relay may name more.
      const reason = (LOAD_FAILURES as readonly unknown[]).includes(value.reason) ? value.reason as LoadFailure : 'Other';
      if (!text(value.url, MAX_URL)) throw invalid();
      return {kind: 'loadFailed', reason, url: value.url as string};
    }
    case 'loaded': return {kind: 'loaded'};
    case 'closed':
      if (typeof value.reason !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(value.reason)
        || (value.detail !== undefined && !text(value.detail, MAX_DETAIL))) throw invalid();
      return {kind: 'closed', reason: value.reason, ...value.detail === undefined ? {} : {detail: value.detail as string}};
    // A later relay may add messages; the app already skips what it does not know.
    default: return {kind: 'idle'};
  }
}
