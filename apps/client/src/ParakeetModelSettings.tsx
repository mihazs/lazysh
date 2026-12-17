import { useEffect, useRef, useState } from 'react';
import { Channel } from '@tauri-apps/api/core';
import { captureAccess, useProtectedCallback, useProtectedInvoke } from './access';
import { formatNumber, t, useUi } from './i18n/core';
import { captureUiError, uiErrorText, type UiErrorCause } from './i18n/localError';
import { PARAKEET_BYTES, parakeetStatus, type ParakeetStatus } from './voiceParakeet';

/**
 * Session-free Parakeet model download and removal. It owns only the request ids it creates, so closing it
 * cancels its own work and never a transcription started by Voice; while native work it does not own is
 * running (a transcription, or cancelled work still finishing) every control stays disabled.
 */
export default function ParakeetModelSettings({ disabled }: { disabled: boolean }) {
  useUi();
  const [status, setStatus] = useState<ParakeetStatus>();
  const [error, setError] = useState<UiErrorCause>('');
  const invoke = useProtectedInvoke();
  const guardCallback = useProtectedCallback();
  const access = useRef(captureAccess()).current;
  const mounted = useRef(true);
  const request = useRef('');
  const cancelled = useRef(false);
  const revision = useRef(0);
  const canPublish = () => mounted.current && access.current();
  const fail = (cause: unknown) => { if (canPublish()) setError(captureUiError(cause)); };
  async function refresh() {
    const current = ++revision.current;
    try {
      const value = parakeetStatus(await invoke<unknown>('voice_parakeet_status'));
      if (canPublish() && current === revision.current) setStatus(value);
    } catch (e) { if (current === revision.current) throw e; }
  }
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(fail);
    return () => {
      mounted.current = false;
      const requestId = request.current; request.current = '';
      if (requestId) void invoke('voice_parakeet_cancel', { requestId }).catch(() => {});
    };
  }, []);
  const busy = status?.busy ?? false;
  useEffect(() => {
    if (!busy) return;
    const poll = setTimeout(() => void refresh().catch(fail), 1000);
    return () => clearTimeout(poll);
  }, [busy, status]);
  const owned = request.current !== '' && status?.requestId === request.current;
  const locked = disabled || busy || !status?.available;
  async function run(remove: boolean) {
    if (!status || locked || request.current) return;
    const requestId = crypto.randomUUID();
    request.current = requestId; cancelled.current = false; setError('');
    revision.current++;
    setStatus({ ...status, busy: true, requestId, stage: remove ? 'removing' : 'downloading', received: 0 });
    try {
      const events = new Channel<ParakeetStatus>();
      events.onmessage = guardCallback(event => {
        if (!canPublish() || request.current !== requestId || event?.requestId !== requestId) return;
        try { revision.current++; setStatus(parakeetStatus(event)); } catch (e) { fail(e); }
      });
      await invoke(remove ? 'voice_parakeet_remove' : 'voice_parakeet_install', remove ? { requestId } : { requestId, events });
    } catch (e) { if (request.current === requestId && !cancelled.current) fail(e); }
    finally {
      if (canPublish() && request.current === requestId) {
        request.current = '';
        await refresh().catch(fail);
      }
    }
  }
  function cancel() {
    const requestId = request.current;
    if (!requestId || !status) return;
    cancelled.current = true; revision.current++;
    setStatus({ ...status, busy: true, requestId, stage: 'finishing' });
    void invoke('voice_parakeet_cancel', { requestId }).then(() => refresh()).catch(fail);
  }
  return <section className="tool-panel voice-panel" aria-label={t('voiceParakeetSettingsTitle')}>
    <h3>{t('voiceParakeetSettingsTitle')}</h3>
    <p>{t('voiceParakeetHint')}</p>
    <p>{t('voiceParakeetWarning',{bytes:formatNumber(PARAKEET_BYTES),mib:formatNumber(PARAKEET_BYTES/1024/1024,{minimumFractionDigits:1,maximumFractionDigits:1}),diskBytes:formatNumber(1644999670),gib:formatNumber(1644999670/1024/1024/1024,{minimumFractionDigits:2,maximumFractionDigits:2})})}</p>
    {error && <p role="alert" className="inline-error">{uiErrorText(error)}</p>}
    {status && <>
      {!status.available && <p>{status.reason}</p>}
      {status.available && <p>{status.installed ? (status.ready ? t('voiceParakeetReady') : t('voiceParakeetInstalled')) : t('voiceParakeetNeedsModel')}</p>}
      <button disabled={locked || status.installed} onClick={() => void run(false)}>{t('voiceDownloadParakeet')}</button>
      <button disabled={locked || !status.installed} onClick={() => void run(true)}>{t('voiceRemoveParakeet')}</button>
      {status.stage === 'downloading' && <progress aria-label={t('voiceParakeetDownloadLabel')} value={status.received} max={PARAKEET_BYTES} />}
      {owned && status.stage !== 'finishing' && <button onClick={cancel}>{t('voiceCancel')}</button>}
      {busy && <p role="status">{status.stage === 'finishing' ? t('voiceParakeetFinishing')
        : status.stage === 'downloading' ? t('voiceParakeetProgress', { percent: formatNumber(Math.floor(status.received / PARAKEET_BYTES * 100)) })
        : status.stage === 'removing' ? t('voiceParakeetRemoving')
        : status.stage === 'preparing' ? t('voiceParakeetPreparing') : t('voiceEngineBusy')}</p>}
    </>}
  </section>;
}
