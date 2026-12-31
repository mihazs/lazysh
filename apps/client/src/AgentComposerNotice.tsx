import {AlertTriangle,WifiOff,X} from 'lucide-react';
import {t} from './i18n/core';
import type {TerminalProblem} from './ChatTerminalInput';

type Action='retry'|'reconnect';
type Title='agentNoticeNotSentTitle'|'agentNoticeStopRefusedTitle'|'agentNoticeOfflineTitle'|'agentNoticeUnconfirmedTitle';
type Reason='agentNoticeGuard'|'agentComposerWrongPane'|'agentNoticeBlocked'|'agentNoticeChanged'|'agentNoticeBusy'|'agentNoticeOffline'|'agentNoticeRejected'|'agentNoticeInvalid'|'agentNoticeClaudeCollapsedPaste'|'agentNoticeUnconfirmed'|'agentNoticeOther'|'chatTerminalStreamUnavailable'|'chatTerminalOneLineOnly'|'chatTerminalContextUnavailable'|'chatTerminalFirstPromptSpent'|'chatHerdrPromptRefused'|'agentPtyNotForeground'|'agentPtyGone'|'agentPtyUnverified'|'agentNoticeStopRefused';
type Copy=Readonly<{title?:Title;reason:Reason;actions:readonly Action[]}>;
const notSent:Copy={reason:'agentNoticeOther',actions:['retry']};
/** One plain-language entry per way a send can fail; the first action is the one that gets the person unstuck. */
const copies:Partial<Record<TerminalProblem['key'],Copy>>={
  chatHerdrUnavailable:{reason:'agentNoticeGuard',actions:['reconnect']},
  agentComposerWrongPane:{reason:'agentComposerWrongPane',actions:['reconnect']},
  chatHerdrBlocked:{reason:'agentNoticeBlocked',actions:['reconnect']},
  chatTerminalStale:{reason:'agentNoticeChanged',actions:['retry','reconnect']},
  chatTerminalBusy:{reason:'agentNoticeBusy',actions:['retry']},
  chatTerminalStreamUnavailable:{reason:'chatTerminalStreamUnavailable',actions:['reconnect']},
  chatTerminalOneLineOnly:{reason:'chatTerminalOneLineOnly',actions:['reconnect']},
  chatTerminalContextUnavailable:{reason:'chatTerminalContextUnavailable',actions:['reconnect']},
  chatTerminalFirstPromptSpent:{reason:'chatTerminalFirstPromptSpent',actions:[]},
  chatHerdrOffline:{title:'agentNoticeOfflineTitle',reason:'agentNoticeOffline',actions:['retry']},
  chatHerdrPromptRefused:{reason:'chatHerdrPromptRefused',actions:['reconnect']},
  chatHerdrRejected:{reason:'agentNoticeRejected',actions:['retry']},
  chatTerminalInvalid:{reason:'agentNoticeInvalid',actions:[]},
  chatTerminalInvalidDraft:{reason:'agentNoticeInvalid',actions:[]},
  agentNoticeClaudeCollapsedPaste:{reason:'agentNoticeClaudeCollapsedPaste',actions:['retry']},
  agentPtyNotForeground:{reason:'agentPtyNotForeground',actions:['retry']},
  agentPtyGone:{reason:'agentPtyGone',actions:[]},
  agentPtyUnverified:{reason:'agentPtyUnverified',actions:[]},
  agentNoticeStopRefused:{title:'agentNoticeStopRefusedTitle',reason:'agentNoticeStopRefused',actions:[]},
};
const unconfirmed:Copy={title:'agentNoticeUnconfirmedTitle',reason:'agentNoticeUnconfirmed',actions:['reconnect']};

/** The single inline notice of the composer for a refused or unconfirmed send. The draft stays in the field. */
export default function AgentComposerNotice({problem,busy,onRetry,onReconnect,onDismiss,reconnectOnly=false}:{
  problem:TerminalProblem;busy:boolean;onRetry?:()=>void;onReconnect?:()=>void;onDismiss:()=>void;reconnectOnly?:boolean;
}) {
  // After a failure while writing, delivery is unknown, so nothing here resends on its own.
  const unknown=!!problem.uncertain || problem.key==='chatHerdrUncertain';
  const copy=unknown?unconfirmed:copies[problem.key] ?? notSent;
  const offline=copy.title==='agentNoticeOfflineTitle';
  const run:Record<Action,{label:'agentReceiptRetry'|'agentReceiptInputReconnect';onClick:()=>void;disabled?:boolean}|undefined>={
    retry:onRetry?{label:'agentReceiptRetry',onClick:onRetry,disabled:busy}:undefined,
    reconnect:onReconnect?{label:'agentReceiptInputReconnect',onClick:onReconnect,disabled:busy}:undefined,
  };
  const actions=(reconnectOnly?['reconnect'] as const:copy.actions).map(name=>run[name]).filter(action=>!!action);
  const details=[problem.uncertain==='paste'?t('agentNoticePasteUnconfirmedDetail'):problem.uncertain?t('agentNoticeUnconfirmedDetail'):'',problem.raw ?? ''].filter(Boolean);
  const Icon=offline?WifiOff:AlertTriangle;
  return <div role="alert" className="agent-composer-notice" data-tone={unknown?'danger':'warning'}>
    <Icon size={18} aria-hidden="true"/>
    <div className="agent-composer-notice-text"><strong>{t(copy.title ?? 'agentNoticeNotSentTitle')}</strong><span>{t(copy.reason)}</span></div>
    {actions.length>0 && <div className="agent-composer-notice-actions">{actions.map((action,index)=><button key={action.label} type="button" className={index===0?'primary-button':'subtle-button'} disabled={action.disabled} onClick={action.onClick}>{t(action.label)}</button>)}</div>}
    <button type="button" className="icon-button agent-composer-notice-close" aria-label={t('appDismiss')} title={t('appDismiss')} onClick={onDismiss}><X size={16} aria-hidden="true"/></button>
    {details.length>0 && <details className="agent-composer-notice-details"><summary>{t('agentNoticeDetails')}</summary>{details.map(line=><p key={line}>{line}</p>)}</details>}
  </div>;
}
