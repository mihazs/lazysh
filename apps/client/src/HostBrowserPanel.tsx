import './HostBrowserPanel.css';
import {useEffect, useId, useRef, useState} from 'react';
import {HostBrowserAttach} from './hostBrowser/HostBrowserAttach';
import type {AttachRequest} from './hostBrowser/attach';
import {t, useUi, type UiKey} from './i18n/core';
import {uiErrorText} from './i18n/localError';
import {HostBrowserInput} from './hostBrowser/HostBrowserInput';
import {useHostBrowser, type HostBrowserPhase} from './hostBrowser/useHostBrowser';
import {HostBrowserControls} from './hostBrowser/HostBrowserControls';
import type {DeviceOpen} from './hostBrowser/address';
import type {LoadFailure} from './hostBrowser/relayMessage';

const phaseLabel = (phase: HostBrowserPhase) => ({
  connecting: t('hostBrowserConnecting'), awaitingApproval: t('hostBrowserAwaitingApproval'), running: t('hostBrowserRunning'), paused: t('hostBrowserPaused'), closed: t('hostBrowserClosed'), failed: t('hostBrowserFailed'),
})[phase];
/** The reasons the relay and the app name, each with the words a person can act on; any other reason is shown as its code. */
const reasonTexts = {
  HostBrowserDisabled: 'hostBrowserReasonDisabled', BrowserNotFound: 'hostBrowserReasonNotFound', PageClosed: 'hostBrowserReasonPageClosed',
  CaptureStartRefused: 'hostBrowserReasonCaptureStartRefused',
  BrowserExited: 'hostBrowserReasonBrowserExited', BrowserStalled: 'hostBrowserReasonBrowserStalled', PageCrashed: 'hostBrowserReasonPageCrashed', AddressRefused: 'hostBrowserReasonAddress',
  ViewportInvalid: 'hostBrowserReasonViewport', HostBrowserUnsupported: 'hostBrowserReasonUnsupportedHost', ProtocolViolation: 'hostBrowserReasonProtocol',
  OpenTimeout: 'hostBrowserReasonTimeout', BrowserStartTimeout: 'hostBrowserReasonTimeout', StartTimeout: 'hostBrowserReasonTimeout',
  Disconnected: 'hostBrowserReasonDisconnected', ConnectFailed: 'hostBrowserReasonChannel', ChannelFailed: 'hostBrowserReasonChannel',
  ChannelEnded: 'hostBrowserReasonChannel', HostCommandFailed: 'hostBrowserReasonChannel', CompanionRequired: 'hostBrowserReasonCompanion',
  AttachNotAcknowledged: 'hostBrowserReasonAttachNotAcknowledged', AttachTargetNotFound: 'hostBrowserReasonAttachNotFound', AttachRefused: 'hostBrowserReasonAttachRefused',
  BrowserEndpointUnreachable: 'hostBrowserReasonEndpointUnreachable', BrowserEndpointInvalid: 'hostBrowserReasonEndpointInvalid',
  AttachApprovalTimeout: 'hostBrowserReasonAttachTimeout', BrowserUnsupported: 'hostBrowserReasonBrowserUnsupported',
  Stopped: 'hostBrowserReasonStopped', ClientClosed: 'hostBrowserReasonStopped', IdleReleased: 'hostBrowserReasonIdle',
} as const satisfies Record<string, UiKey>;

const loadFailureTexts = {
  Unreachable: 'hostBrowserLoadUnreachable', NameNotResolved: 'hostBrowserLoadNameNotResolved', Refused: 'hostBrowserLoadRefused',
  CertificateInvalid: 'hostBrowserLoadCertificateInvalid', TimedOut: 'hostBrowserLoadTimedOut', Other: 'hostBrowserLoadOther',
} as const satisfies Record<LoadFailure, UiKey>;

function reasonText(reason: string, detail?: string) {
  if (reason === 'BrowserVersionUnsupported') return t('hostBrowserReasonVersion', {version: detail ?? '?'});
  return reason in reasonTexts ? t(reasonTexts[reason as keyof typeof reasonTexts]) : t('hostBrowserReasonOther', {reason});
}

/** True while the app is in the foreground with its screen on, as far as the web view can tell. */
function useForeground() {
  const [foreground, setForeground] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const change = () => setForeground(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);
  return foreground;
}

/**
 * The Host browser tool: a live picture and navigation for a browser on the host (docs/host-browser.md).
 * The page's title and address are untrusted and are only ever text. The relay is paused while `visible` is false,
 * the app is in the background or the screen is off.
 */
export default function HostBrowserPanel({sessionId, visible = true, open, onOpenOnDevice}: {sessionId: string; visible?: boolean; open?: {url: string; id: number}; onOpenOnDevice?: (target: DeviceOpen) => void}) {
  useUi();
  const heading = useId();
  const stage = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const foreground = useForeground();
  const live = visible && foreground;
  // A browser the user already runs is attached only through the chooser, which stops whatever this tool shows first.
  const [attach, setAttach] = useState<AttachRequest>();
  const [choosing, setChoosing] = useState(false);
  const {loadError, retry, load, phase, drawn, page, ended, quality, idleReleased, capabilities, view, dialog, blocked, navigation, dismiss, frame, send, control, stop, restart} = useHostBrowser({sessionId, canvas, stage, visible: live, attach, initialUrl: open?.url});
  // The first request starts the browser on its page; a later one loads its page in the browser that runs, or starts it again when none does.
  const opened = useRef(open?.id);
  useEffect(() => { if (open && open.id !== opened.current) { opened.current = open.id; load(open.url); } }, [open?.id]);
  const over = phase === 'closed' || phase === 'failed';
  const choose = () => { setAttach(undefined); setChoosing(true); stop(); };
  const start = (request?: AttachRequest) => { setAttach(request); setChoosing(false); restart(); };
  const detached = !!attach && !!ended && 'reason' in ended && ['Stopped', 'ClientClosed'].includes(ended.reason);
  const reason = ended && (detached ? t('hostBrowserDetached') : 'error' in ended ? uiErrorText(ended.error) : reasonText(ended.reason, ended.detail));
  const stopped = !!ended && 'reason' in ended && ['Stopped','IdleReleased'].includes(ended.reason);
  // A page that has not been asked for yet: the relay starts on `about:blank` when nothing gave it a first address.
  const empty = !over && drawn && !loadError && (!page || page.url === 'about:blank');
  const qualityKeys = {high:'hostBrowserQualityHigh',balanced:'hostBrowserQualityBalanced',low:'hostBrowserQualityLow',minimal:'hostBrowserQualityMinimal'} as const;
  return <section className="tool-panel host-browser" aria-labelledby={heading} hidden={!visible}>
    <div className="tool-bar">
      <h3 id={heading}>{t('appHostBrowser')}</h3>
      {!choosing && <span className="host-browser-state" role="status" data-phase={phase}>{phaseLabel(phase)}</span>}
      {quality && !over && !choosing && <span aria-live="polite">{t(quality.pinned ? 'hostBrowserQualityPinned' : 'hostBrowserQuality', {rung:t(qualityKeys[quality.rung])})}</span>}
      {!choosing && !attach && <button type="button" className="host-browser-tool-button" onClick={choose}>{t('hostBrowserAttachOpen')}</button>}
      {!choosing && <button type="button" className="host-browser-tool-button" onClick={over ? attach ? choose : () => start() : stop}>{over ? t(attach ? 'hostBrowserAttachOpen' : 'hostBrowserStart') : t(phase === 'awaitingApproval' ? 'appCancel' : attach ? 'hostBrowserDetach' : 'hostBrowserStopSession')}</button>}
    </div>
    {choosing && <HostBrowserAttach sessionId={sessionId} onAttach={start} onBlank={() => start()} />}
    {!choosing && phase === 'awaitingApproval' && <p className="host-browser-reason host-browser-approval" aria-live="polite">{t('hostBrowserApprovalHint')}</p>}
    {!choosing && over && reason && <p className="host-browser-reason" role={stopped ? undefined : 'alert'}>{reason}</p>}
    {!choosing && !over && idleReleased && <p className="host-browser-reason">{t('hostBrowserReasonIdle')}</p>}
    {!choosing && !over && view && <HostBrowserControls view={view} canCloseTabs={!attach} dialog={dialog} blocked={blocked} navigation={navigation} onDismiss={dismiss} onOpenOnDevice={onOpenOnDevice} />}
    {page && !over && !choosing && <dl className="host-browser-page">
      <dt>{t('hostBrowserPageTitle')}</dt><dd>{page.title || t('hostBrowserNoTitle')}</dd>
      <dt>{t('hostBrowserPageAddress')}</dt><dd>{page.url}</dd>
    </dl>}
    {!choosing && <div className="host-browser-stage" data-phase={phase}>
      <HostBrowserInput active={live && phase === 'running'} frame={frame} send={send} onControl={control} viewRef={stage} pageZoom={capabilities?.pinch}>
        <canvas ref={canvas} role="img" aria-label={t('hostBrowserCanvas')} hidden={over || !drawn} />
      </HostBrowserInput>
      {!over && loadError && <div className="host-browser-card" role="alert">
        <p>{t(loadFailureTexts[loadError.reason])}</p>
        <p className="host-browser-card-address" dir="auto">{loadError.url}</p>
        <button type="button" onClick={() => retry(loadError.url)}>{t('hostBrowserRetry')}</button>
      </div>}
      {empty && <div className="host-browser-card"><p>{t('hostBrowserEmpty')}</p></div>}
    </div>}
    {capabilities?.pinch === false && <p>{t('hostBrowserNoPageZoom')}</p>}
    {capabilities?.composition === false && <p>{t('hostBrowserNoComposition')}</p>}
    <p className="host-browser-note">{t('hostBrowserViewOnly')}</p>
  </section>;
}
