import {Chrome, Globe, RefreshCw} from 'lucide-react';
import {useEffect, useId, useState} from 'react';
import {useProtectedInvoke} from '../access';
import {CopyButton} from '../AgentReading';
import {t, useUi} from '../i18n/core';
import {captureUiError, uiErrorText, type UiErrorCause} from '../i18n/localError';
import {discoverHostBrowsers, type AttachRequest, type BrowserKind, type DiscoveredBrowser} from './attach';
import './HostBrowserAttach.css';

const kindTexts = {chrome: 'hostBrowserKindChrome', firefox: 'hostBrowserKindFirefox'} as const satisfies Record<BrowserKind, string>;
const chromeCommand = 'google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.config/lazysh-chrome"';
const firefoxCommand = 'firefox --remote-debugging-port=9222';
const inspectAddress = 'chrome://inspect/#remote-debugging';

/** What to do on the host when no browser accepts a connection: the way to give Chrome or Firefox a loopback debug endpoint. */
function Guidance() {
  return <section className="host-browser-attach-guide" aria-label={t('hostBrowserAttachGuideTitle')}>
    <h4>{t('hostBrowserAttachGuideTitle')}</h4>
    <p>{t('hostBrowserAttachGuideChrome')}</p>
    <div className="host-browser-attach-command"><code>{chromeCommand}</code><CopyButton text={chromeCommand} label={t('hostBrowserCopyChrome')}/></div>
    <p>{t('hostBrowserAttachGuideInspect')}</p>
    <div className="host-browser-attach-command"><code>{inspectAddress}</code><CopyButton text={inspectAddress} label={t('hostBrowserCopyInspect')}/></div>
    <p>{t('hostBrowserAttachGuideFirefox')}</p>
    <div className="host-browser-attach-command"><code>{firefoxCommand}</code><CopyButton text={firefoxCommand} label={t('hostBrowserCopyFirefox')}/></div>
  </section>;
}

/**
 * The screen that attaches the Host browser to a browser the user already runs (docs/host-browser.md, "Attaching to
 * the normal profile"): it lists what the host discovered, states what attaching exposes and passes the pick on only
 * after the user acknowledged it. It names no port or path, and it starts nothing itself.
 */
export function HostBrowserAttach({sessionId, onAttach, onBlank}: {sessionId: string; onAttach: (request: AttachRequest) => void; onBlank: () => void}) {
  useUi();
  const invoke = useProtectedInvoke();
  const legend = useId();
  const [scan, setScan] = useState(0);
  const [found, setFound] = useState<DiscoveredBrowser[]>();
  const [failure, setFailure] = useState<UiErrorCause>();
  const [picked, setPicked] = useState<string>();
  const [acknowledged, setAcknowledged] = useState(false);
  useEffect(() => {
    let stale = false;
    setFound(undefined); setFailure(undefined);
    discoverHostBrowsers(invoke, sessionId).then(list => { if (!stale) setFound(list); }, error => { if (!stale) setFailure(captureUiError(error)); });
    return () => { stale = true; };
  }, [invoke, sessionId, scan]);
  // The only browser there is needs no pick.
  const chosen = found?.find(browser => browser.id === picked) ?? (found?.length === 1 ? found[0] : undefined);
  return <section className="host-browser-attach" aria-label={t('hostBrowserAttachTitle')}>
    <h4>{t('hostBrowserAttachTitle')}</h4>
    {!found && !failure && <p role="status">{t('hostBrowserAttachScanning')}</p>}
    {failure && <p className="inline-error" role="alert">{t('hostBrowserAttachDiscoverFailed')} {uiErrorText(failure)}</p>}
    {found && found.length > 0 && <>
      <fieldset className="host-browser-attach-list">
        <legend id={legend}>{t('hostBrowserAttachList')}</legend>
        {found.map(browser => <label key={browser.id} className="host-browser-attach-option">
          <input type="radio" name="host-browser-attach" checked={chosen?.id === browser.id} onChange={() => setPicked(browser.id)}/>
          {browser.browser === 'chrome' ? <Chrome size={20} aria-hidden="true"/> : <Globe size={20} aria-hidden="true"/>}
          <span><bdi>{browser.name}</bdi><small>{t(kindTexts[browser.browser])}</small></span>
        </label>)}
      </fieldset>
      <div className="host-browser-attach-warning" role="note">
        <strong>{t('hostBrowserAttachWarningTitle')}</strong>
        <ul>
          <li>{t('hostBrowserAttachWarningExposes')}</li>
          <li>{t('hostBrowserAttachWarningLoopback')}</li>
          <li>{t('hostBrowserAttachWarningKeeps')}</li>
          <li>{t('hostBrowserAttachWarningApproval')}</li>
        </ul>
        <label className="host-browser-attach-acknowledge">
          <input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}/>
          <span>{t('hostBrowserAttachAcknowledge')}</span>
        </label>
      </div>
    </>}
    {found?.length === 0 && <><p>{t('hostBrowserAttachNone')}</p><Guidance/></>}
    <div className="host-browser-attach-actions">
      {chosen && <button type="button" className="primary-button" disabled={!acknowledged} onClick={() => onAttach({id: chosen.id, kind: chosen.browser, acknowledged: true})}>{t('hostBrowserAttachConfirm')}</button>}
      <button type="button" className="subtle-button" onClick={() => { setPicked(undefined); setAcknowledged(false); setScan(before => before + 1); }}><RefreshCw size={16} aria-hidden="true"/>{t('hostBrowserAttachRefresh')}</button>
      <button type="button" className="subtle-button" onClick={onBlank}>{t('hostBrowserAttachBlank')}</button>
    </div>
  </section>;
}
