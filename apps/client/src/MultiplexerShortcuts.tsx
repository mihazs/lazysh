import { useRef, useState, useSyncExternalStore } from 'react';
import { api as nativeApi } from './bridge';
import { useMountedAccess, useProtectedApi } from './access';
import { prefixedSteps, savePrefix, storedPrefix, subscribePrefix, validPrefix } from './multiplexerGestures';
import { errorMessage } from './SessionTools';

import {t, useUi, formatNumber} from './i18n/core';
import {LocalUiError, uiErrorText, type UiErrorCause} from './i18n/localError';

type Kind = 'tmux' | 'rmux' | 'herdr';

/** The saved prefix until edited here; a save made elsewhere shows in every unedited field. */
function usePrefixDraft(kind: Kind) {
  const { access, mounted } = useMountedAccess();
  const stored = useSyncExternalStore(subscribePrefix, () => storedPrefix(kind));
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<UiErrorCause>('');
  const prefix = draft ?? stored;
  const valid = validPrefix(prefix);
  function save() {
    if (!mounted.current || !access.current()) return;
    if (!valid) { setError(new LocalUiError('muxShortcutInvalid')); return; }
    try { savePrefix(kind, prefix); setDraft(undefined); setError(''); }
    catch { setError(new LocalUiError('muxShortcutSaveFailed')); }
  }
  return { prefix, valid, error, setDraft, setError, save };
}

function PrefixField({ state: { prefix, valid, error, setDraft, save }, busy = false }: { state: ReturnType<typeof usePrefixDraft>; busy?: boolean }) {
  return <>
    <label>{t('muxShortcutPrefix')}<input maxLength={64} value={prefix} disabled={busy} onChange={e => setDraft(e.target.value)} placeholder={'Ctrl+b'} /></label><button className="subtle-button" disabled={busy || !valid} onClick={save}>{t('muxShortcutSave')}</button>
    {!valid && <p>{t('muxShortcutHint')}</p>}{error && <p className="inline-error" role="alert">{uiErrorText(error)}</p>}
  </>;
}

/** The prefix alone, for Preferences: no session needed. tmux's value also serves rmux. */
export function MultiplexerPrefixSetting({ kind }: { kind: Kind }) {
  useUi();
  const state = usePrefixDraft(kind);
  return <section aria-label={t('muxShortcutRegion', {kind})}><h3>{t('muxShortcutHeading', {kind})}</h3><PrefixField state={state} /></section>;
}

export default function MultiplexerShortcuts({ sessionId, kind }: { sessionId: string; kind: Kind }) {
  const tmuxKeys = kind !== 'herdr';
  useUi();
  const api = useProtectedApi(nativeApi);
  const { access, mounted } = useMountedAccess();
  const state = usePrefixDraft(kind);
  const { prefix, valid, setError } = state;
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const controls = tmuxKeys
    ? [['muxShortcutNewWindow', 'c'], ['muxShortcutPreviousWindow', 'p'], ['muxShortcutNextWindow', 'n'], ['muxShortcutNextPane', 'o'], ['muxShortcutSplitHorizontal', '%'], ['muxShortcutSplitVertical', '"'], ['muxShortcutZoom', 'z'], ['muxShortcutCopy', '['], ['muxShortcutDetach', 'd']] as const
    : [['muxShortcutNewTab', 'c'], ['muxShortcutPreviousTab', 'p'], ['muxShortcutNextTab', 'n'], ['muxShortcutLeft', 'h'], ['muxShortcutDown', 'j'], ['muxShortcutUp', 'k'], ['muxShortcutRight', 'l'], ['muxShortcutSplitRight', 'v'], ['muxShortcutSplitDown', '-'], ['muxShortcutZoom', 'z'], ['muxShortcutDetach', 'q']] as const;
  async function send(step: string) {
    if (!valid || locked.current || !mounted.current || !access.current()) return;
    locked.current = true; setBusy(true); setError('');
    try { await api.writeSequence(sessionId, prefixedSteps(prefix, step)); }
    catch (e) { if (mounted.current && access.current()) setError(errorMessage(e)); }
    finally { if (mounted.current && access.current()) {locked.current = false; setBusy(false);} }
  }
  return <section aria-label={t('muxShortcutRegion',{kind})}><h3>{t('muxShortcutHeading',{kind})}</h3><p>{t('muxShortcutBindings')}</p>
    <PrefixField state={state} busy={busy} />
    <div className="mux-shortcuts">{controls.map(([label, step]) => <button className="subtle-button" key={label} disabled={busy || !valid} onClick={() => void send(step)}>{t(label)}</button>)}
      {Array.from({ length: tmuxKeys ? 10 : 9 }, (_, index) => index + (tmuxKeys ? 0 : 1)).map(index => <button className="subtle-button" key={index} disabled={busy || !valid} onClick={() => void send(String(index))}>{t(tmuxKeys ? 'muxShortcutWindow' : 'muxShortcutTab',{index:formatNumber(index)})}</button>)}
    </div>
  </section>;
}
