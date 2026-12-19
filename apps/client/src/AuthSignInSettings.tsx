import {Fragment, useCallback, useEffect, useState, type ReactNode} from 'react';
import {Download, Power, RefreshCw, Wrench} from 'lucide-react';
import {formatDateTime, t, useUi, type UiKey} from './i18n/core';
import {clearAuthAudit, useAuthAudit, type AuditDecision, type AuditOutcome} from './authAudit';
import {authChoices, defaultAuthChoice, ownAuthChoice, setDefaultAuthChoice, setHostAuthChoice, useAuthPolicy, type AuthChoice, type AuthPolicyKind} from './authPolicy';
import {api, type BrowserShimStatus} from './bridge';
import {browserWatches, useBrowserWatchStates, type WatchState} from './browserWatch';
import {companionInstallError} from './CompanionInstallPanel';
import {setUpHost} from './hostSetupFlow';
import {uiErrorText, type UiErrorCause} from './i18n/localError';
import HostSetupSection from './HostSetupSection';

const choiceKeys = {ask: 'authChoiceAsk', always: 'authChoiceAlways', never: 'authChoiceNever'} as const satisfies Record<AuthChoice, UiKey>;
/** The target stores Ask for this device and Always for the Host browser, and has no Never (see `AuthPolicyKind`). */
const targetKeys = {ask: 'authTargetDevice', always: 'authTargetHostBrowser'} as const satisfies Partial<Record<AuthChoice, UiKey>>;
const decisionKeys = {
  asked: 'authDecisionAsked', allowed: 'authDecisionAllowed', always: 'authDecisionAlways', denied: 'authDecisionDenied',
  automatic: 'authDecisionAutomatic', blocked: 'authDecisionBlocked', expired: 'authDecisionExpired',
} as const satisfies Record<AuditDecision, UiKey>;
const outcomeKeys = {
  pending: 'authOutcomePending', none: 'authOutcomeNone', opened: 'authOutcomeOpened', completed: 'authOutcomeCompleted', timeout: 'authOutcomeTimeout', stopped: 'authOutcomeStopped',
  hostStopped: 'authOutcomeHostStopped', noForwarding: 'authOutcomeNoForwarding', connectionLost: 'authOutcomeConnectionLost', failed: 'authOutcomeFailed',
} as const satisfies Record<AuditOutcome, UiKey>;
const settings = [
  {kind: 'tunnel', title: 'authSettingsTunnel', hint: 'authSettingsTunnelHint', host: 'authSettingsHostLabel'},
  {kind: 'browser', title: 'authSettingsBrowser', hint: 'authSettingsBrowserHint', host: 'authSettingsHostBrowserLabel'},
  {kind: 'hostBrowser', title: 'authSettingsTarget', hint: 'authSettingsTargetHint', host: 'authSettingsHostTargetLabel'},
] as const satisfies readonly {kind: AuthPolicyKind; title: UiKey; hint: UiKey; host: UiKey}[];
const watchKeys = {
  live: 'authShimWatchLive', connecting: 'authShimWatchConnecting', retrying: 'authShimWatchRetrying', unavailable: 'authShimWatchUnavailable', replaced: 'authShimWatchReplaced',
} as const satisfies Record<WatchState, UiKey>;

type Shim = {phase: 'checking'} | {phase: 'failed'} | {phase: 'ready'; status: BrowserShimStatus};
/** The host's own answer, read when the page opens and whenever the user asks again. */
function useShim(sessionId: string | undefined) {
  const [shim, setShim] = useState<Shim>({phase: 'checking'});
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    setShim({phase: 'checking'});
    Promise.resolve().then(() => api.browserShimStatus(sessionId)).then(status => current && setShim({phase: 'ready', status}), () => current && setShim({phase: 'failed'}));
    return () => { current = false; };
  }, [sessionId, round]);
  return [shim, useCallback(() => setRound(value => value + 1), [])] as const;
}
function ShimState({session}: {session?: {id: string; hostName: string}}) {
  const watch = useBrowserWatchStates();
  const [shim, check] = useShim(session?.id);
  const [work, setWork] = useState<{phase: 'idle' | 'running' | 'done'; error?: UiErrorCause}>({phase: 'idle'});
  if (!session) return <p>{t('authShimNoSession')}</p>;
  const host = session.hostName;
  const state = watch[session.id];
  const status = shim.phase === 'checking' ? t('authShimChecking', {host}) : shim.phase === 'failed' ? t('authShimFailed', {host})
    : shim.status === null ? t('authShimNeedsCompanion', {host}) : t(shim.status.installed ? 'authShimInstalled' : 'authShimNotInstalled', {host});
  const act = shim.phase !== 'ready' ? undefined : shim.status === null
    ? {plan: {companion: true, shim: true}, label: 'authShimSetUp', Icon: Download} as const
    : {plan: {companion: false, shim: true}, label: shim.status.installed ? 'authShimRepair' : 'authShimEnable', Icon: shim.status.installed ? Wrench : Power} as const;
  const run = async (plan: {companion: boolean; shim: boolean}) => {
    setWork({phase: 'running'});
    try { await setUpHost(api, session.id, plan, 'host'); setWork({phase: 'done'}); check(); } catch (cause) { setWork({phase: 'idle', error: companionInstallError(cause)}); }
  };
  return <>
    <p role="status">{status}</p>
    {work.phase === 'done' && <p role="status">{t('authShimRestart', {host})}</p>}
    {work.error && <p role="alert">{uiErrorText(work.error)}</p>}
    {act && <button type="button" disabled={work.phase === 'running'} aria-busy={work.phase === 'running'} onClick={() => void run(act.plan)}><act.Icon size={15} aria-hidden="true"/>{t(act.label)}</button>}
    <p>{state ? t(watchKeys[state], {host}) : t('authShimWatchOff', {host})}</p>
    <button type="button" onClick={() => { browserWatches.retry(session.id); check(); }}><RefreshCw size={15} aria-hidden="true"/>{t(state === 'replaced' ? 'authShimUseThisDevice' : 'authShimRecheck')}</button>
  </>;
}

/** Settings, "Sign-in on hosts" (#1514): what a host's sign-in and browser requests may do on this device, and what recently happened. */
export function AuthSignInSettings({hosts, session}: {hosts: readonly {id: string; name: string}[]; session?: {id: string; hostName: string}}) {
  useUi();
  useAuthPolicy();
  const audit = useAuthAudit();
  const target = (kind: AuthPolicyKind) => kind === 'hostBrowser';
  const choice = (value: AuthChoice, kind: AuthPolicyKind) => t(target(kind) ? targetKeys[value === 'always' ? 'always' : 'ask'] : choiceKeys[value]);
  const options = (kind: AuthPolicyKind, extra?: ReactNode) => <>{extra}{authChoices.filter(value => !target(kind) || value !== 'never').map(value => <option key={value} value={value}>{choice(value, kind)}</option>)}</>;
  return <section aria-label={t('authSettingsTitle')}>
    <p>{t('authSettingsIntro')}</p>
    {settings.map(({kind, title, hint, host}) => <Fragment key={kind}>
      <h3 className="settings-group-title">{t(title)}</h3>
      <label>{t(title)}<select value={defaultAuthChoice(kind)} aria-describedby={`auth-${kind}-help`} onChange={event => setDefaultAuthChoice(kind, event.target.value as AuthChoice)}>{options(kind)}</select></label>
      <p id={`auth-${kind}-help`}>{t(hint)}</p>
      {hosts.map(entry => <label key={entry.id}>{t(host, {host: entry.name})}
        <select value={ownAuthChoice(entry.id, kind) ?? ''} onChange={event => setHostAuthChoice(entry.id, kind, event.target.value ? event.target.value as AuthChoice : undefined)}>
          {options(kind, <option value="">{t('authSettingsHostDefault', {choice: choice(defaultAuthChoice(kind), kind)})}</option>)}
        </select></label>)}
      {!hosts.length && <p>{t('authSettingsNoHosts')}</p>}
    </Fragment>)}
    <h3 className="settings-group-title">{t('authShimTitle')}</h3>
    <ShimState session={session}/>
    <HostSetupSection session={session}/>
    <h3 className="settings-group-title">{t('authAuditTitle')}</h3>
    <p>{t('authAuditPrivacy')}</p>
    {audit.blocked > 0 && <p>{t('authAuditBlocked', {count: audit.blocked})}</p>}
    {audit.entries.length ? <>
      <ol aria-label={t('authAuditTitle')}>{audit.entries.map(row => <li key={row.id}>
        <time dateTime={new Date(row.at).toISOString()}>{formatDateTime(row.at)}</time>{' '}
        {row.page === undefined
          ? t('authAuditRow', {host: row.hostName, port: row.port, decision: t(decisionKeys[row.decision]), outcome: t(outcomeKeys[row.outcome])})
          : t('authAuditRowPage', {host: row.hostName, page: row.page, decision: t(decisionKeys[row.decision]), outcome: t(outcomeKeys[row.outcome])})}
      </li>)}</ol>
      <button type="button" onClick={clearAuthAudit}>{t('authAuditClear')}</button>
    </> : <p>{t('authAuditEmpty')}</p>}
  </section>;
}
