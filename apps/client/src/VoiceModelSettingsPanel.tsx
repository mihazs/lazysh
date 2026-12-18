import { useEffect, useRef, useState } from 'react';
import { Channel } from '@tauri-apps/api/core';
import { captureAccess, useProtectedCallback, useProtectedInvoke } from './access';
import { formatNumber, t, useUi } from './i18n/core';
import { captureUiError, LocalUiError, uiErrorText, type UiErrorCause } from './i18n/localError';
import ToolHelp from './ToolHelp';
import ParakeetModelSettings from './ParakeetModelSettings';
import AppleSpeechModelSettings from './AppleSpeechModelSettings';
import { validModelFile } from './voice';
import { MAX_MODELS, validateCatalog, validateModels, type CatalogModel, type DownloadProgress, type Model } from './voiceModels';

type Progress = {key: 'voiceConnectingPublisher' | 'voiceVerifyingModel' | 'voiceModelInstalled' | 'voiceCancellingModel' | 'voiceAlreadyInstalled'} | {key: 'voiceDownloadProgress' | 'voiceImportProgress'; percent: number};

export function ModelOptions({ models }: { models: Model[] }) {
  return <>
    <option value="">{t('voiceChooseModel')}</option>
    {models.map(item => <option key={item.id} value={item.id}>{t('voiceCatalogOption', { label: item.id, size: formatNumber(Math.round(item.bytes / 1024 / 1024)), installed: '' })}</option>)}
  </>;
}

/**
 * Session-free management of the local Whisper models. It owns only its own download and import
 * requests and never calls the global dictation cancels, so opening Settings cannot interrupt a recording.
 */
export default function VoiceModelSettingsPanel({ disabled, onBusy }: { disabled: boolean; onBusy: (busy: boolean) => void }) {
  useUi();
  const [models, setModels] = useState<Model[]>([]);
  const [model, setModel] = useState('');
  const [catalog, setCatalog] = useState<CatalogModel[]>([]);
  const [catalogId, setCatalogId] = useState('tiny.en');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [cancellingDownload, setCancellingDownload] = useState(false);
  const [downloadBytes, setDownloadBytes] = useState(0);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<UiErrorCause>('');
  const invoke = useProtectedInvoke();
  const guardCallback = useProtectedCallback();
  const access = useRef(captureAccess()).current;
  const generation = useRef(0);
  const importId = useRef('');
  const downloadRequest = useRef('');
  const mounted = useRef(true);
  const canPublish = () => mounted.current && access.current();
  const fail = (cause: unknown) => setError(captureUiError(cause));
  const locked = disabled || busy;
  const selected = catalog.find(entry => entry.id === catalogId);
  async function refresh() {
    const value = validateModels(await invoke<Model[]>('voice_models'));
    if (!canPublish()) return;
    setModels(value);
    setModel(previous => value.some(item => item.id === previous) ? previous : value[0]?.id || '');
  }
  useEffect(() => {
    mounted.current = true; onBusy(true);
    void refresh().catch(e => { if (canPublish()) fail(e); });
    void invoke<CatalogModel[]>('voice_model_catalog').then(entries => {
      const value = validateCatalog(entries);
      if (!canPublish()) return;
      setCatalog(value);
      setCatalogId(previous => value.some(entry => entry.id === previous) ? previous : value[0]?.id ?? '');
    }).catch(e => { if (canPublish()) fail(e); });
    return () => {
      mounted.current = false; generation.current++; onBusy(false);
      const requestId = downloadRequest.current; downloadRequest.current = '';
      if (requestId) void invoke('voice_download_cancel', { requestId }).catch(() => {});
      if (importId.current) void invoke('voice_import_finish', { id: importId.current, cancel: true }).catch(() => {});
    };
  }, []);
  async function downloadModel() {
    if (!selected || downloadRequest.current || locked) return;
    const requestId = crypto.randomUUID(); const current = ++generation.current;
    downloadRequest.current = requestId; setBusy(true); setDownloading(true); setCancellingDownload(false); setDownloadBytes(0); setError(''); setProgress({ key: 'voiceConnectingPublisher' });
    try {
      const events = new Channel<DownloadProgress>();
      events.onmessage = guardCallback((event: DownloadProgress) => {
        if (current !== generation.current || downloadRequest.current !== requestId || event?.requestId !== requestId || event.total !== selected.bytes
          || !Number.isSafeInteger(event.received) || event.received < 0 || event.received > event.total
          || !['downloading', 'verifying', 'installed'].includes(event.stage)) return;
        setDownloadBytes(event.received);
        setProgress(event.stage === 'verifying' ? { key: 'voiceVerifyingModel' } : event.stage === 'installed' ? { key: 'voiceModelInstalled' } : { key: 'voiceDownloadProgress', percent: Math.floor(event.received / event.total * 100) });
      });
      await invoke('voice_download_model', { id: selected.id, requestId, events });
      if (downloadRequest.current === requestId) {
        await refresh();
        if (current === generation.current && canPublish()) setModel(selected.file);
      }
    } catch (e) { if (current === generation.current && downloadRequest.current === requestId && canPublish()) fail(e); }
    finally {
      if (downloadRequest.current === requestId && canPublish()) { downloadRequest.current = ''; setDownloading(false); setCancellingDownload(false); setBusy(false); setProgress(null); }
    }
  }
  async function importModel(file?: File) {
    if (!file || locked) return;
    const current = ++generation.current;
    setError(''); setBusy(true);
    let id = '';
    try {
      validModelFile(file);
      id = await invoke<string>('voice_import_begin', { name: file.name, bytes: file.size });
      importId.current = id;
      for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
        if (current !== generation.current) throw new LocalUiError('voiceImportCancelled');
        const bytes = Array.from(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
        await invoke('voice_import_chunk', { id, offset, bytes });
        if (current === generation.current) setProgress({ key: 'voiceImportProgress', percent: Math.round((Math.min(file.size, offset + bytes.length) / file.size) * 100) });
      }
      if (current !== generation.current) throw new LocalUiError('voiceImportCancelled');
      await invoke('voice_import_finish', { id, cancel: false });
      id = ''; importId.current = '';
      if (current === generation.current) await refresh();
    } catch (e) {
      if (id) await invoke('voice_import_finish', { id, cancel: true }).catch(() => {});
      if (current === generation.current && canPublish()) fail(e);
    } finally {
      importId.current = '';
      if (current === generation.current && canPublish()) { setBusy(false); setProgress(null); }
    }
  }
  function cancel() {
    generation.current++; // late events and results of the cancelled request are stale
    const requestId = downloadRequest.current;
    if (!requestId) { setBusy(false); setProgress(null); return; }
    setCancellingDownload(true); setProgress({ key: 'voiceCancellingModel' });
    void invoke<boolean>('voice_download_cancel', { requestId }).then(cancelled => {
      if (!cancelled && downloadRequest.current === requestId) { setProgress({ key: 'voiceAlreadyInstalled' }); void refresh().catch(() => {}); }
    }).catch(e => { if (downloadRequest.current === requestId) { setCancellingDownload(false); fail(e); } });
  }
  const full = models.length >= MAX_MODELS;
  return <>
  <section className="tool-panel voice-panel" aria-label={t('voiceModelSettingsTitle')}>
    <h3>{t('voiceModelSettingsTitle')}</h3>
    <p>{t('voiceWhisperHint')}</p>
    <ToolHelp label={t('voiceWhisperAbout')}>{t('voiceWhisperDetails')}</ToolHelp>
    {error && <p role="alert" className="inline-error">{uiErrorText(error)}</p>}
    {catalog.length > 0 && <>
      <label>{t('voiceDownloadableModel')}<select value={catalogId} disabled={locked} onChange={event => setCatalogId(event.target.value)}>
        {catalog.map(entry => <option key={entry.id} value={entry.id}>{t('voiceCatalogOption', { label: entry.label, size: formatNumber(entry.bytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), installed: models.some(item => item.id === entry.file) ? t('voiceInstalledSuffix') : '' })}</option>)}
      </select></label>
      <button disabled={locked || !selected || full || models.some(item => item.id === selected.file)} onClick={() => void downloadModel()}>{t('voiceDownloadSelected')}</button>
      {full && <p>{t('voiceMaximumModels')}</p>}
      {downloading && <progress aria-label={t('voiceModelDownload')} value={downloadBytes} max={selected?.bytes ?? 1} />}
    </>}
    <label>{t('voiceImportModel')}<input type="file" accept=".bin" disabled={locked} onChange={event => { void importModel(event.target.files?.[0]); event.target.value = ''; }} /></label>
    <label>{t('voiceModel')}<select value={model} disabled={locked} onChange={event => setModel(event.target.value)}>
      <ModelOptions models={models}/>
    </select></label>
    <button disabled={!model || locked} onClick={() => { void invoke('voice_remove_model', { id: model }).then(refresh).catch(fail); }}>{t('voiceRemoveSelected')}</button>
    {busy && <button disabled={cancellingDownload} onClick={cancel}>{downloading ? (cancellingDownload ? t('voiceCancellingDownload') : t('voiceCancelDownload')) : t('voiceCancel')}</button>}
    {progress && <p role="status">{'percent' in progress ? t(progress.key, { percent: formatNumber(progress.percent) }) : t(progress.key)}</p>}
  </section>
  <ParakeetModelSettings disabled={disabled} />
  <AppleSpeechModelSettings disabled={disabled} />
  </>;
}
