import {DockPortal} from './AgentDialogDock';
import {t, useUi, formatDateTime, formatNumber} from './i18n/core';
import { Clock, RefreshCw, ShieldAlert, SquareTerminal } from 'lucide-react';
import { formatCountdown, formatRelativeTime, pathBasename, useNow } from './relativeTime';
import './ApprovalPanel.css';
import {captureUiError, LocalUiError, uiErrorText, type UiErrorCause} from './i18n/localError';
import { useProtectedInvoke } from './access';
import { useEffect, useRef, useState } from "react";
import {ApprovalActions, parseOptions, type Answer, type Suggestion} from './ApprovalChoices';
import {validPaneIdentity} from './agentPaneIdentity';
import {useAccountUsage} from './useAccountUsage';
import {accountUsageHeadline,accountUsageMessages,accountUsageStale,type AccountUsageResponse} from './accountUsageReport';


type Approval = {
  id: string;
  expectedHash: string;
  agent: string;
  sessionId: string;
  project: string;
  paneId: string | null;
  paneServer?: string;
  paneServerInstance?: string;
  /** The usage report entry of the account the hook's agent signs in with; absent when the host could not tell. */
  usageAccount?: string;
  toolName: string;
  toolInput: unknown;
  options: readonly Suggestion[];
  /** Only a companion that lists `options` (even empty) takes a denial message. */
  canMessage: boolean;
  createdAt: string;
  expiresAt: string;
};
export function parseApprovals(value: unknown): Approval[] {
  if (
    !value ||
    typeof value !== "object" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("requests" in value) ||
    !Array.isArray(value.requests) ||
    value.requests.length > 20
  )
    throw new LocalUiError('approvalsUnsupported');
  return value.requests.map((item) => {
    if (!item || typeof item !== "object") throw new LocalUiError('approvalsInvalid');
    for (const key of [
      "id",
      "agent",
      "sessionId",
      "project",
      "toolName",
      "createdAt",
      "expiresAt",
    ])
      if (typeof item[key] !== "string" || item[key].length > 4096)
        throw new LocalUiError('approvalsInvalidContext');
    if (
      !/^[\da-f-]{36}$/i.test(item.id) ||
      !/^[\da-f]{64}$/i.test(item.expectedHash) ||
      (item.paneId !== null && !validPaneIdentity(item.paneId)) ||
      ((item.paneServer !== undefined || item.paneServerInstance !== undefined) &&
        (typeof item.paneServer !== 'string' || !/^tmux:[^/\x00-\x1f\x7f-\x9f]{1,64}$/.test(item.paneServer) || new TextEncoder().encode(item.paneServer.slice(5)).length > 64 ||
         /^tmux:\.{1,2}$/.test(item.paneServer) || typeof item.paneServerInstance !== 'string' ||
         !/^[a-f0-9]{64}$/.test(item.paneServerInstance) || !/^%\d{1,10}$/.test(item.paneId))) ||
      !Number.isFinite(Date.parse(item.expiresAt)) ||
      JSON.stringify(item.toolInput ?? null).length > 32768
    )
      throw new LocalUiError('approvalsInvalidIdentity');
    return {...item, options: parseOptions(item.options), canMessage: Array.isArray(item.options)} as Approval;
  });
}
/** Opens the terminal whose pane raised a request; resolves false, with nothing opened, unless the connected terminal is that pane on that server. */
export type ApprovalTerminalOpener = (target: {paneId: string; paneServer?: string}) => Promise<boolean>;
/** `onOpenTerminal` adds an explicit Open terminal action to each card; `match` shows only the requests of one agent (the approvals store's `claude` or `codex`) session in one pane (any pane when it names none; with `unnamed`, also the requests that name no pane: a companion older than the exact-pane approvals); `validate` must hold again when a decision is sent. */
export default function ApprovalPanel({ sessionId, visible=true, compactEmpty=false, match, validate, delay=0, onOpenTerminal, dock=false, focusRequest }: { sessionId: string; /** Draw a pending request in the Agent view's dialog dock, in place of the message box. */ dock?:boolean; visible?:boolean; compactEmpty?:boolean; match?:{agent:'claude'|'codex';agentSessionId:string;paneId?:string;unnamed?:boolean}; validate?:()=>Promise<boolean>; delay?:number; onOpenTerminal?:ApprovalTerminalOpener; /** A request to bring into view once the host lists it; a new object asks again. */ focusRequest?:{id:string} }) {
  useUi();
  const invoke = useProtectedInvoke();
  const [requests, setRequests] = useState<Approval[]>([]);
  const [error, setError] = useState<UiErrorCause>('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const running = useRef(false);
  const [elsewhere, setElsewhere] = useState(false);
  const shown = useRef<Approval[]>([]);
  const decided = useRef(new Set<string>());
  const wanted = useRef<string>(undefined);
  const section = useRef<HTMLElement>(null);
  const scope=useRef({sessionId,visible});scope.current={sessionId,visible};
  const owns=(current:number)=>current===generation.current && scope.current.visible && scope.current.sessionId===sessionId;
  function beginRequest() {
    if (running.current || !scope.current.visible || scope.current.sessionId!==sessionId) return null;
    running.current=true;setBusy(true);setError('');
    return generation.current;
  }
  async function list() {
    const rows = parseApprovals(await invoke("agent_approvals", { sessionId }));
    return match ? rows.filter(row=>row.agent===match.agent && row.sessionId===match.agentSessionId && (match.paneId===undefined || row.paneId===match.paneId || (!!match.unnamed && row.paneId===null))) : rows;
  }
  /** Shows `rows`; a request this view showed that is gone, was not answered here and had not expired was answered at the host. */
  function show(rows: Approval[]) {
    const left=shown.current.some(item=>!decided.current.has(item.id) && Date.parse(item.expiresAt)>Date.now() && !rows.some(row=>row.id===item.id));
    shown.current=rows;
    setRequests(rows);
    if(wanted.current && !rows.some(row=>row.id===wanted.current)){wanted.current=undefined;setElsewhere(true);}
    else if(match)setElsewhere(rows.length===0 ? left || elsewhere : false);
  }
  async function refresh() {
    const current=beginRequest();if(current===null)return;
    try {
      const rows = await list();
      if (owns(current)) show(rows);
    } catch (e) {
      if (owns(current)) setError(captureUiError(e));
    } finally {
      if (owns(current)) {
        setBusy(false);
        running.current = false;
      }
    }
  }
  useEffect(() => {
    generation.current++;
    running.current = false;
    setRequests([]);shown.current=[];setElsewhere(false);setBusy(false);setError("");
    if(!visible)return ()=>{generation.current++;};
    void refresh();
    const interval = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 10000);
    return () => {
      generation.current++;
      window.clearInterval(interval);
    };
  }, [sessionId,visible,match?.agent,match?.agentSessionId,match?.paneId,match?.unnamed]);
  useEffect(()=>{
    if(!focusRequest)return;
    wanted.current=focusRequest.id;
    void refresh();
  },[focusRequest]);
  useEffect(()=>{
    const card=wanted.current && section.current?.querySelector<HTMLElement>(`[aria-labelledby="approval-${wanted.current}"]`);
    if(card){wanted.current=undefined;card.focus();}
  },[requests,focusRequest]);
  async function decide(request: Approval, {decision, option, message}: Answer) {
    const current=beginRequest();if(current===null)return;
    try {
      if (validate && (!await validate() || !owns(current) || Date.parse(request.expiresAt)<=Date.now())) throw new LocalUiError('approvalsNotAccepted');
      if (match) {
        // The terminal may have answered it since the last poll: send nothing for a request the host no longer lists.
        const rows = await list();
        if (!owns(current)) return;
        if (!rows.some(row=>row.id===request.id && row.expectedHash===request.expectedHash)) {show(rows);setElsewhere(true);return;}
      }
      decided.current.add(request.id);
      const result = await invoke<{ schemaVersion: number; accepted: boolean }>(
        "resolve_agent_approval",
        {
          sessionId,
          id: request.id,
          expectedHash: request.expectedHash,
          agentSessionId: request.sessionId,
          paneId: request.paneId,
          decision,
          ...(option === undefined ? {} : { option }),
          ...(message === undefined ? {} : { message }),
        },
      );
      if (result?.schemaVersion !== 1 || result.accepted !== true)
        throw new LocalUiError('approvalsNotAccepted');
      if (owns(current)) {
        shown.current = shown.current.filter((item) => item.id !== request.id);
        setRequests(shown.current);
      }
    } catch (e) {
      if (owns(current)) setError(captureUiError(e));
    } finally {
      if (owns(current)) {
        running.current = false;
        setBusy(false);
      }
    }
  }
  /** Revalidates the request against the host's current list first, so a replaced or answered request, or one whose pane moved, opens nothing. */
  async function openTerminal(request: Approval) {
    const current=beginRequest();if(current===null||!onOpenTerminal)return;
    try {
      const row=(await list()).find(item=>item.id===request.id && item.expectedHash===request.expectedHash);
      if (!owns(current)) return;
      const opened = !!row?.paneId && await onOpenTerminal({paneId: row.paneId, ...(row.paneServer===undefined ? {} : {paneServer: row.paneServer})});
      if (!opened && owns(current)) setError(t('approvalsOpenTerminalUnavailable'));
    } catch (e) {
      if (owns(current)) setError(captureUiError(e));
    } finally {
      if (owns(current)) {
        running.current = false;
        setBusy(false);
      }
    }
  }
  // Quota is read only while a request names an account.
  const usage=useAccountUsage(requests.some(usageAccount) ? sessionId : null,visible);
  const now=useNow(1000,visible && requests.length>0);
  useEffect(()=>{if(!elsewhere)return;const timer=window.setTimeout(()=>setElsewhere(false),8000);return ()=>window.clearTimeout(timer);},[elsewhere]);
  if(compactEmpty && requests.length===0 && !error && !elsewhere)return null;
  return (
    <DockPortal sessionId={dock ? sessionId : undefined} id="approval" pending={visible && requests.length>0}>
    <section ref={section} hidden={!visible} style={visible?undefined:{display:'none'}} aria-label={t('approvalsTitle')} className="approval-panel">
      <div className="approval-header">
        <h3>{t('approvalsTitle')}{requests.length>0 && <span className="approval-count">{formatNumber(requests.length)}</span>}</h3>
        <button type="button" className="icon-button" aria-label={t('approvalsRefresh')} title={t('approvalsRefresh')} disabled={busy || !visible} onClick={() => void refresh()}>
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
      <p className="approval-hint">
        {t('approvalsHint')}
      </p>
      {elsewhere && <p role="status" className="approval-note">{t('approvalsAnsweredElsewhere')}</p>}
      {error && (
        <p role="alert" className="inline-error">
          {uiErrorText(error)}
        </p>
      )}
      {requests.map((request) => {
        const expires=Date.parse(request.expiresAt);
        const expired=expires<=Math.max(now,Date.now());
        const titleId=`approval-${request.id}`;
        return (
        <article className="approval-card" tabIndex={-1} key={request.id} aria-labelledby={titleId} data-expired={expired?'true':undefined}>
          <header className="approval-identity">
            <span className="approval-mark" aria-hidden="true"><ShieldAlert size={18} /></span>
            <div className="approval-heading">
              <h4 id={titleId}>{request.agent} · {request.toolName}</h4>
              <p className="approval-origin">
                <span>{pathBasename(request.project)}</span>
                <time dateTime={request.createdAt} title={formatDateTime(new Date(request.createdAt))}>{formatRelativeTime(request.createdAt,now)}</time>
              </p>
            </div>
            <span className="approval-kind">{t('approvalsPermission')}</span>
          </header>
          <pre className="approval-input">{JSON.stringify(request.toolInput, null, 2)}</pre>
          <p className="approval-expiry">
            <Clock size={14} aria-hidden="true" />
            <time dateTime={request.expiresAt} title={t('approvalsExpires',{time:formatDateTime(new Date(expires))})}>
              {expired?t(dock?'agentApprovalExpired':'approvalsExpired'):t('approvalsExpiresIn',{time:formatCountdown(expires-now)})}
            </time>
          </p>
          <ApprovalActions key={`${request.id}:${request.expectedHash}`} options={request.options} canMessage={request.canMessage} disabled={!visible || busy || expired} delay={delay} decide={answer=>void decide(request,answer)} />
          {onOpenTerminal && <OpenTerminal request={request} disabled={!visible || busy} open={()=>void openTerminal(request)} />}
          <dl className="approval-facts">
            <div><dt>{t('approvalsProjectLabel')}</dt><dd>{request.project}</dd></div>
            <div><dt>{t('approvalsSessionLabel')}</dt><dd>{request.sessionId}</dd></div>
            {request.paneId && <div><dt>{t('approvalsPaneLabel')}</dt><dd>{request.paneId}</dd></div>}
            <div className="approval-usage"><dt>{t('approvalsUsageLabel')}</dt><dd>{usageSummary(request, usage.response)}</dd></div>
          </dl>
        </article>
        );
      })}
    </section>
    </DockPortal>
  );
}

/** The request's `usageAccount`, only when it is an account of the request's own provider. */
function usageAccount({agent, usageAccount}: Approval): string | undefined {
  const provider = agent === 'claude' ? 'anthropic' : agent === 'codex' ? 'openai' : null;
  return provider && typeof usageAccount === 'string' && (usageAccount === provider || usageAccount.startsWith(`${provider}@`)) ? usageAccount : undefined;
}

/** The quota of that exact account, never another entry of the report; says why when there is none. */
function usageSummary(request: Approval, response: AccountUsageResponse | null): string {
  const account = usageAccount(request);
  if (!account) return t('approvalsUsageNoAccount');
  const entry = response?.report?.entries.find(item => item.id === account);
  if (entry) {
    const stale = accountUsageStale(entry) || response?.state !== 'ready';
    return `${entry.name} · ${accountUsageHeadline(entry).text}${stale ? ` · ${t('accountUsageStaleShort')}` : ''}`;
  }
  if (!response) return t('accountUsageLoading');
  return t(response.state === 'ready' ? 'approvalsUsageNotReported' : accountUsageMessages[response.state]);
}

/** The tmux ids (`%N`) are only a destination together with the server that numbered them. */
function OpenTerminal({request, disabled, open}: {request: Approval; disabled: boolean; open: () => void}) {
  const reason = !request.paneId ? 'approvalsOpenTerminalNoPane' : /^%/.test(request.paneId) && request.paneServer === undefined ? 'approvalsOpenTerminalNoServer' : null;
  return <div className="approval-terminal">
    <button type="button" className="subtle-button" disabled={disabled || !!reason} aria-describedby={reason ? `approval-${request.id}-terminal` : undefined} onClick={open}><SquareTerminal size={15} aria-hidden="true" />{t('approvalsOpenTerminal')}</button>
    {reason && <p id={`approval-${request.id}-terminal`} className="approval-note">{t(reason)}</p>}
  </div>;
}
