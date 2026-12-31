import {DockPortal} from './AgentDialogDock';
import {useState, type FormEvent} from 'react';
import {Check, MessageSquareText, X} from 'lucide-react';
import {t, useUi} from './i18n/core';
import {parseSnapshot, type AgentSession} from './AgentPanel';
import {parseTerminalSnapshot} from './ChatTerminalInput';
import type {AccessLease, bindProtectedInvoke} from './access';
import {FormAnswer, parseField, ServiceCard, ServiceNotes, ServiceStop, useServiceRequests, useShownLongEnough, type Field} from './serviceDock';

type Identity = {id: string; expectedHash: string; expiresAt: string; supported: boolean};
type Permission = Identity & {kind: 'permission'; action: string; resources: string[]; save: string[]; message?: string};
type Form = Identity & {kind: 'form'; title: string | null; fields: Field[]};
type Request = Permission | Form;
type Listing = {running: boolean; requests: Request[]};

const reasons = {gone: 'openCodeGone', changed: 'openCodeChanged', expired: 'openCodeExpired', pane: 'openCodePane', invalid: 'openCodeInvalid', unsupported: 'openCodeNativeReadOnly', unavailable: 'openCodeUnavailable', idle: 'openCodeIdle', refused: 'openCodeRefused'} as const;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 64 && value.every(item => typeof item === 'string' && item.length <= 8192);

/** The listing as the host companion prints it. An unreadable listing grants no native input authority. */
export function parseListing(value: unknown): Listing | undefined {
  const listing = value as {schemaVersion?: number; service?: {available?: boolean}; running?: boolean; requests?: Request[]} | null;
  if (listing?.schemaVersion !== 1 || listing.service?.available !== true || !Array.isArray(listing.requests) || listing.requests.length > 20) return undefined;
  try {
    const requests = listing.requests.map((item): Request => {
      if (!/^(per|frm)_[A-Za-z0-9_]{1,124}$/.test(item.id) || !/^[\da-f]{64}$/i.test(item.expectedHash) || !Number.isFinite(Date.parse(item.expiresAt)) || typeof item.supported !== 'boolean') throw new Error('identity');
      if (item.kind === 'permission' && item.id.startsWith('per_') && typeof item.action === 'string' && strings(item.resources) && strings(item.save)) return item;
      if (item.kind === 'form' && item.id.startsWith('frm_') && Array.isArray(item.fields) && item.fields.length <= 20) return {...item, fields: item.fields.map(parseField)};
      throw new Error('kind');
    });
    return {running: listing.running === true, requests};
  } catch { return undefined; }
}

type Choice = {decision: 'once' | 'always' | 'reject'; message?: string};
/** Allow once, Always allow and Reject. Always allow keeps rules, so it first shows exactly which ones; none is a default. */
function PermissionActions({request, disabled, decide}: {request: Permission; disabled: boolean; decide: (choice: Choice) => void}) {
  const [step, setStep] = useState<'always' | {message: string} | null>(null);
  const message = typeof step === 'object' && step ? step.message.trim() : '';
  const send = (event: FormEvent) => { event.preventDefault(); if (message && !disabled) decide({decision: 'reject', message}); };
  return <>
    <div className="approval-actions">
      <button type="button" className="approval-deny" disabled={disabled} onClick={() => decide({decision: 'reject'})}><X size={16} aria-hidden="true" />{t('openCodeReject')}</button>
      <button type="button" className="approval-allow" disabled={disabled} onClick={() => decide({decision: 'once'})}><Check size={16} aria-hidden="true" />{t('openCodeAllowOnce')}</button>
    </div>
    {!step && <div className="approval-more">
      {request.save.length > 0 && <button type="button" className="approval-option" disabled={disabled} onClick={() => setStep('always')}>{t('openCodeAllowAlways')}</button>}
      <button type="button" className="approval-option" disabled={disabled} onClick={() => setStep({message: ''})}><MessageSquareText size={16} aria-hidden="true" />{t('openCodeRejectMessage')}</button>
    </div>}
    {step === 'always' && <section className="approval-confirm" aria-label={t('openCodeAllowAlways')}>
      <p>{t('openCodeAlwaysConfirm')}</p>
      <ul>{request.save.map(rule => <li key={rule}><code>{rule}</code></li>)}</ul>
      <div className="approval-actions">
        <button type="button" className="approval-deny" onClick={() => setStep(null)}>{t('approvalsConfirmCancel')}</button>
        <button type="button" className="approval-allow" disabled={disabled} onClick={() => decide({decision: 'always'})}>{t('openCodeAllowAlways')}</button>
      </div>
    </section>}
    {typeof step === 'object' && step && <form className="approval-confirm" onSubmit={send}>
      <label>{t('approvalsMessageLabel')}
        <input type="text" value={step.message} maxLength={500} autoFocus autoComplete="off" onChange={event => setStep({message: event.target.value})} />
      </label>
      <div className="approval-actions">
        <button type="button" className="approval-deny" onClick={() => setStep(null)}>{t('approvalsConfirmCancel')}</button>
        <button type="submit" className="approval-deny" disabled={disabled || !message}>{t('openCodeRejectSend')}</button>
      </div>
    </form>}
  </>;
}

/** Answers the OpenCode permission requests and question forms of the agent in this terminal's pane, and stops its turn, through the
 * OpenCode background service on the host. Nothing is typed into the terminal, so switching to the terminal shows the prompt closed. */
export default function AgentOpenCodeDock({sessionId, shown, row, access, invoke}: {sessionId: string; shown: boolean; row?: AgentSession; access: AccessLease; invoke: ReturnType<typeof bindProtectedInvoke>}) {
  useUi();
  const match = row?.agent === 'OpenCode' && row.paneId && /^%\d+$/.test(row.paneId) ? {agentSessionId: row.sessionId, paneId: row.paneId} : undefined;
  /** The pane this terminal shows still runs this one reported OpenCode session, read again right before anything is sent. */
  async function stillShows() {
    if (!match || !access.current()) return false;
    const pane = parseTerminalSnapshot(await invoke('tmux_chat', {sessionId, action: {kind: 'snapshot'}})).destination.paneId;
    if (pane !== match.paneId) return false;
    const rows = parseSnapshot(await invoke('agent_snapshot', {sessionId})).filter(item => item.paneId === pane);
    return rows.length === 1 && rows[0].agent === 'OpenCode' && rows[0].sessionId === match.agentSessionId && access.current();
  }
  const {listing, reason, error, busy, send} = useServiceRequests<Listing, keyof typeof reasons>({
    target: match && JSON.stringify(match), shown, state: row?.state, access, invoke, stillShows, reasons,
    read: async () => parseListing(await invoke('opencode_service_list', {sessionId, agentSessionId: match!.agentSessionId})),
  });
  const requests = listing?.requests ?? [];
  // What the person is shown, without the hash and expiry the host refreshes with every read: a tap that landed as a card
  // appeared, or as its text changed, must not decide it.
  const content = (request: Request) => JSON.stringify(request.kind === 'permission' ? [request.id, request.supported, request.action, request.resources, request.save, request.message] : [request.id, request.supported, request.title, request.fields]);
  const ready = useShownLongEnough(requests.map(content).join('|'));
  const act = (command: string, args: Record<string, unknown>) => void send(command, {sessionId, agentSessionId: match!.agentSessionId, paneId: match!.paneId, ...args});
  const reply = (request: Request, extra: Record<string, unknown>) => act('opencode_service_reply', {id: request.id, expectedHash: request.expectedHash, expiresAt: request.expiresAt, ...extra});
  const unverified=!listing&&row?.state==='needs_attention';
  if (!shown || !match || (!requests.length && !listing?.running && !reason && !error && !unverified)) return null;
  const blocked = busy || !ready;
  return <DockPortal sessionId={sessionId} id={requests.some(request => request.kind === 'permission') ? 'opencode-permission' : requests.some(request => request.kind === 'form') ? 'opencode-form' : 'opencode'} pending={requests.length > 0 || unverified}><section className="approval-panel" aria-label={t('openCodeTitle')}>
    {listing?.running && <ServiceStop key={match.agentSessionId} busy={busy} stop={() => act('opencode_service_abort', {})} />}
    <ServiceNotes reason={reason && t(reasons[reason])} error={error} />
    {unverified && <p role="status" className="approval-note">{t('openCodeUnverified')}</p>}
    {requests.map(request => <ServiceCard key={request.id} id={`opencode-${request.id}`} title={`OpenCode · ${request.kind === 'permission' ? request.action : request.title ?? t('openCodeQuestion')}`} kind={t(request.kind === 'permission' ? 'approvalsPermission' : 'openCodeQuestion')}>
      {request.kind === 'permission' && <pre className="approval-input">{request.resources.join('\n')}</pre>}
      {request.kind === 'permission' && request.message && <p className="approval-hint">{request.message}</p>}
      {!request.supported ? <p className="approval-hint">{t('openCodeNativeReadOnly')}</p>
        : request.kind === 'permission' ? <PermissionActions key={content(request)} request={request} disabled={blocked} decide={choice => reply(request, {decision: choice.decision, ...(choice.message === undefined ? {} : {message: choice.message})})} />
        : <FormAnswer key={content(request)} fields={request.fields} disabled={blocked} decide={answer => reply(request, {answer: JSON.stringify(answer)})} />}
    </ServiceCard>)}
  </section></DockPortal>;
}
