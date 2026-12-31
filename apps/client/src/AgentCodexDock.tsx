import {Check, X} from 'lucide-react';
import {DockPortal} from './AgentDialogDock';
import {requestPane} from './AgentApprovalDock';
import {approvalRecorder} from './agentDialogApproval';
import {t, useUi} from './i18n/core';
import {FormAnswer, parseField, ServiceCard, ServiceNotes, ServiceStop, useServiceRequests, useShownLongEnough, type Field} from './serviceDock';

const decisions = ['accept', 'acceptForSession', 'decline', 'cancel'] as const;
type Decision = typeof decisions[number];
type Identity = {id: number; hash: string};
type Approval = Identity & {kind: 'command' | 'files'; detail: string; decisions: Decision[]};
type Question = Identity & {kind: 'question'; fields: Field[]};
type Listing = {turnId?: string; requests: (Approval | Question)[]};

const reasons = {gone: 'openCodeGone', changed: 'openCodeChanged', pane: 'codexRequestPane', idle: 'codexRequestIdle', invalid: 'codexRequestUnconfirmed', unsupported: 'openCodeNativeReadOnly', unavailable: 'codexRequestUnconfirmed', refused: 'codexRequestUnconfirmed'} as const;

/** The listing as the host companion prints it. An unreadable listing grants no native input authority. */
export function parseListing(value: unknown): Listing | undefined {
  const listing = value as {schemaVersion?: number; service?: {available?: boolean}; turnId?: unknown; requests?: (Approval | Question)[]} | null;
  if (listing?.schemaVersion !== 1 || listing.service?.available !== true || !Array.isArray(listing.requests) || listing.requests.length > 8) return undefined;
  try {
    const requests = listing.requests.map((item): Approval | Question => {
      if (!Number.isSafeInteger(item.id) || item.id < 0 || !/^[\da-f]{64}$/i.test(item.hash)) throw new Error('identity');
      if ((item.kind === 'command' || item.kind === 'files') && typeof item.detail === 'string' && item.detail.length <= 16384 && Array.isArray(item.decisions) && item.decisions.every(one => decisions.includes(one))) return item;
      if (item.kind === 'question' && Array.isArray(item.fields) && item.fields.length <= 8) return {...item, fields: item.fields.map(parseField)};
      throw new Error('kind');
    });
    return {turnId: typeof listing.turnId === 'string' ? listing.turnId : undefined, requests};
  } catch { return undefined; }
}

/** Answers the approval or question a Codex turn waits on, and stops that turn, through the app-server daemon the terminal
 * uses. Nothing is typed into the terminal: the daemon resolves the request and the terminal closes its prompt. Without a
 * daemon nothing is shown, and the other cards answer as before. */
export default function AgentCodexDock(props: Parameters<typeof requestPane>[0]) {
  useUi();
  const {sessionId, shown, row, access, invoke} = props;
  const pane = requestPane(props);
  const match = pane.match?.agent === 'codex' ? pane.match : undefined;
  const {listing, reason, error, busy, send} = useServiceRequests<Listing, keyof typeof reasons>({
    target: match && JSON.stringify(match), shown, state: row?.state, access, invoke, stillShows: pane.validate, reasons,
    read: async () => parseListing(await invoke('codex_service_list', {sessionId, agentSessionId: match!.agentSessionId})),
  });
  const requests = listing?.requests ?? [];
  // What the person is shown: a tap that landed as a card appeared, or as its text changed, must not decide it.
  const blocked = !useShownLongEnough(requests.map(request => request.hash).join('|')) || busy;
  if (!shown || !match || (!requests.length && !reason && !error)) return null;
  const {agentSessionId, paneId} = match;
  const reply = (request: Identity, extra: Record<string, unknown>) => send('codex_service_reply', {sessionId, agentSessionId, id: request.id, expectedHash: request.hash, ...extra});
  async function decide(request: Approval, decision: Decision) {
    if (await reply(request, {decision})) approvalRecorder(invoke, sessionId, agentSessionId, paneId)({agent: 'codex', decision: decision === 'accept' || decision === 'acceptForSession' ? 'allow' : 'deny', prompt: request.detail});
  }
  const turnId = listing?.turnId;
  return <DockPortal sessionId={sessionId} id="codex-daemon" pending={requests.length > 0}><section className="approval-panel" aria-label={t('codexRequestTitle')}>
    {turnId && requests.length > 0 && <ServiceStop key={turnId} busy={busy} stop={() => void send('codex_service_interrupt', {sessionId, agentSessionId, turnId})} />}
    <ServiceNotes reason={reason && t(reasons[reason])} error={error} />
    {requests.map(request => <ServiceCard key={request.hash} id={`codex-${request.id}`} title={`Codex · ${t(request.kind === 'command' ? 'codexRequestRun' : request.kind === 'files' ? 'codexRequestEdit' : 'openCodeQuestion')}`} kind={t(request.kind === 'question' ? 'openCodeQuestion' : 'approvalsPermission')}>
      {request.kind === 'question' ? <FormAnswer fields={request.fields} disabled={blocked} decide={answer => void reply(request, {answer: JSON.stringify(answer)})} /> : <>
        <pre className="approval-input">{request.detail}</pre>
        <div className="approval-actions">
          {request.decisions.includes('decline') && <button type="button" className="approval-deny" disabled={blocked} onClick={() => void decide(request, 'decline')}><X size={16} aria-hidden="true" />{t('openCodeReject')}</button>}
          {request.decisions.includes('accept') && <button type="button" className="approval-allow" disabled={blocked} onClick={() => void decide(request, 'accept')}><Check size={16} aria-hidden="true" />{t('openCodeAllowOnce')}</button>}
        </div>
        <div className="approval-more">
          {request.decisions.includes('acceptForSession') && <button type="button" className="approval-option" disabled={blocked} onClick={() => void decide(request, 'acceptForSession')}>{t('codexRequestAllowSession')}</button>}
          {request.decisions.includes('cancel') && <button type="button" className="approval-option" disabled={blocked} onClick={() => void decide(request, 'cancel')}>{t('codexRequestCancel')}</button>}
        </div>
      </>}
    </ServiceCard>)}
  </section></DockPortal>;
}
