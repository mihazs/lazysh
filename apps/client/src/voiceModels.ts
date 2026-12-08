import {LocalUiError} from './i18n/localError';

export type Model = { id: string; bytes: number };
export type CatalogModel = {id:string;file:string;label:string;bytes:number;sha256:string;revision:string};
export type DownloadProgress = {requestId:string;received:number;total:number;stage:'downloading'|'verifying'|'installed'};
export const MAX_MODELS = 3;

export function validateModels(value: unknown): Model[] {
  if (!Array.isArray(value) || value.length > MAX_MODELS || value.some(item => !item || typeof item.id !== 'string'
    || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.bin$/.test(item.id) || !Number.isSafeInteger(item.bytes) || item.bytes < 1024 || item.bytes > 160 * 1024 * 1024))
    throw new LocalUiError('voiceInvalidModels');
  return value;
}

export function validateCatalog(entries: unknown): CatalogModel[] {
  if (!Array.isArray(entries) || entries.length > 4 || entries.some(entry => !entry || !['tiny','tiny.en','base','base.en'].includes(entry.id)
    || entry.file !== `ggml-${entry.id}.bin` || typeof entry.label !== 'string' || entry.label.length > 80
    || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1024 || entry.bytes > 160 * 1024 * 1024
    || !/^[0-9a-f]{64}$/.test(entry.sha256) || !/^[0-9a-f]{40}$/.test(entry.revision))
    || new Set(entries.map(entry => entry.id)).size !== entries.length) throw new LocalUiError('voiceInvalidCatalog');
  return entries;
}
