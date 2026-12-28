import { LocalUiError } from './i18n/localError';

export type ParakeetStatus = {
  available: boolean; reason: string; installed: boolean; ready: boolean; busy: boolean;
  stage: 'idle'|'downloading'|'preparing'|'loading'|'transcribing'|'removing'|'finishing';
  requestId: string|null; received: number; total: number;
};
export const PARAKEET_BYTES = 488140948;
// Download, verification snapshot and extracted files together; PEAK_DISK_BYTES in src-tauri/src/voice/parakeet/local.rs.
export const PARAKEET_PEAK_DISK_BYTES = 1647929997;
export function parakeetStatus(value: unknown): ParakeetStatus {
  const status = value as ParakeetStatus;
  if (!status || typeof status.available !== 'boolean' || typeof status.reason !== 'string' || status.reason.length > 1024
    || ['installed','ready','busy'].some(key => typeof status[key as 'installed'|'ready'|'busy'] !== 'boolean')
    || !['idle','downloading','preparing','loading','transcribing','removing','finishing'].includes(status.stage)
    || (status.requestId !== null && (typeof status.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(status.requestId)))
    || !Number.isSafeInteger(status.received) || status.received < 0 || status.total !== PARAKEET_BYTES || status.received > status.total)
    throw new LocalUiError('voiceInvalidParakeet');
  return status;
}
