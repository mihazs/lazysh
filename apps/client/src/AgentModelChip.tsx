import {useState} from 'react';
import type {AgentSessionInfo} from './agentSession';
import {t} from './i18n/core';

const effortLabels = {low: 'agentModelEffortLow', medium: 'agentModelEffortMedium', high: 'agentModelEffortHigh', xhigh: 'agentModelEffortMax', max: 'agentModelEffortMax'} as const;

function modelName(id: string) {
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)(?:-\d{8})?$/.exec(id);
  if (!claude) return id;
  const [, family, major, minor] = claude;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}.${minor}`;
}

export default function AgentModelChip({session, action, disabled}: {session: AgentSessionInfo; action?: () => void; disabled?: boolean}) {
  const [explain, setExplain] = useState(false);
  const model = session.model ? modelName(session.model) : t('agentModelUnknown');
  const rawEffort = session.model ? session.effort : undefined;
  const effort = rawEffort && Object.hasOwn(effortLabels, rawEffort)
    ? t(effortLabels[rawEffort as keyof typeof effortLabels]) : rawEffort;
  const label = effort ? t('agentModelChipEffort', {model, effort}) : t('agentModelChipName', {model});
  return <>
    <button type="button" className="agent-model-chip" aria-label={`${label}. ${t(action ? 'agentModelChipChange' : 'agentModelChipUnavailable')}`}
      aria-haspopup={action ? 'dialog' : undefined} aria-expanded={action ? undefined : explain} disabled={!!action && disabled} onClick={action ?? (() => setExplain(value => !value))}>
      <span>{session.model ? model : `${t('agentSessionModel')} · —`}</span>{effort && <small>· {effort}</small>}
    </button>
    {!action && explain && <span className="agent-model-chip-note" role="status">{t('agentModelChipUnavailable')}</span>}
  </>;
}
