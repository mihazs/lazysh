import { useEffect, useState } from 'react';
import { useOwnedNativeRequest } from './useOwnedNativeRequest';
import { t, useUi } from './i18n/core';
import { uiErrorText } from './i18n/localError';
import { appleCapability, type AppleCapability } from './voiceApple';

/**
 * Session-free Apple SpeechAnalyzer language asset install and release. It owns only the request id it
 * creates, so closing it cancels its own install and never an Apple transcription started by Voice;
 * Voice passes `disabled` while it records or transcribes.
 */
export default function AppleSpeechModelSettings({ disabled }: { disabled: boolean }) {
  useUi();
  const [apple, setApple] = useState<AppleCapability>();
  const [language, setLanguage] = useState('');
  const [working, setWorking] = useState<'' | 'voiceReleasingApple' | 'voiceDownloadingApple'>('');
  const { invoke, canPublish, request, error, setError, fail } = useOwnedNativeRequest('apple_speech_cancel');
  async function refresh() {
    const value = appleCapability(await invoke<unknown>('apple_speech_capability'));
    if (!canPublish()) return;
    setApple(value);
    setLanguage(previous => value.supportedLanguages.includes(previous) ? previous : value.supportedLanguages[0] ?? '');
  }
  useEffect(() => { void refresh().catch(fail); }, []);
  const locked = disabled || working !== '' || !apple?.available;
  async function run(remove: boolean) {
    if (locked || !language || request.current) return;
    const requestId = crypto.randomUUID();
    request.current = requestId; setError(''); setWorking(remove ? 'voiceReleasingApple' : 'voiceDownloadingApple');
    try {
      await invoke(remove ? 'apple_speech_remove' : 'apple_speech_install', { language, requestId });
      if (request.current === requestId) await refresh();
    } catch (e) { if (request.current === requestId) fail(e); }
    finally {
      if (request.current === requestId) { request.current = ''; if (canPublish()) setWorking(''); }
    }
  }
  function cancel() {
    const requestId = request.current;
    if (requestId) void invoke('apple_speech_cancel', { requestId }).catch(fail);
  }
  return <section className="tool-panel voice-panel" aria-label={t('voiceAppleSettingsTitle')}>
    <h3>{t('voiceAppleSettingsTitle')}</h3>
    {error && <p role="alert" className="inline-error">{uiErrorText(error)}</p>}
    {apple && <>
      <p>{apple.reason || t('voiceAppleInitial')}</p>
      <label>{t('voiceAppleLanguage')}<select value={language} disabled={disabled || working !== ''} onChange={event => setLanguage(event.target.value)}>
        {apple.supportedLanguages.map(code => <option key={code} value={code}>{code}</option>)}
      </select></label>
      {apple.available && <p>{apple.installedLanguages.includes(language) ? t('voiceAppleAssetsInstalled') : t('voiceAppleAssetsNeeded')}</p>}
      <button disabled={locked || !language} onClick={() => void run(false)}>{t('voiceDownloadAppleLanguage')}</button>
      <button disabled={locked || !apple.reservedLanguages.includes(language)} onClick={() => void run(true)}>{t('voiceReleaseAppleLanguage')}</button>
      {working && <button disabled={disabled} onClick={cancel}>{t('voiceCancel')}</button>}
      {working && <p role="status">{t(working)}</p>}
    </>}
  </section>;
}
