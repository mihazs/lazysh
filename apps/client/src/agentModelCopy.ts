import {t} from './i18n/core';
import {failureReasons, readOnlyReasons, type ModelEntry} from './agentModels';

const efforts = {none: 'agentModelEffortNone', minimal: 'agentModelEffortMinimal', low: 'agentModelEffortLow', medium: 'agentModelEffortMedium', high: 'agentModelEffortHigh',
  xhigh: 'agentModelEffortXhigh', max: 'agentModelEffortMax', ultra: 'agentModelEffortUltra'} as const;
/** An effort level in the person's language; a level with no key shows the agent's own word. */
export const effortLabel = (id: string, own?: string | null) => Object.hasOwn(efforts, id) ? t(efforts[id as keyof typeof efforts]) : own ?? id;

const failures = {not_confirmed: 'agentModelReasonNotConfirmed', dialog_closed: 'agentModelReasonDialogClosed', unknown_model: 'agentModelReasonUnknownModel',
  unsupported_effort: 'agentModelReasonUnsupportedEffort', pane_busy: 'agentModelReasonPaneBusy', timeout: 'agentModelReasonTimeout'} as const satisfies Record<typeof failureReasons[number], string>;
const readOnly = {agent_cannot_switch: 'agentModelReadOnlyAgent', no_input_path: 'agentModelReadOnlyNoInput', unsupported_version: 'agentModelReadOnlyVersion',
  catalog_missing: 'agentModelReadOnlyCatalog', companion_too_old: 'agentModelReadOnlyOld'} as const satisfies Record<typeof readOnlyReasons[number], string>;
/** Why a change failed, in words; a reason this client does not know reads as "the agent did not confirm". */
export const failureText = (reason: string) => t(failures[Object.hasOwn(failures, reason) ? reason as keyof typeof failures : 'not_confirmed']);
/** Why the model cannot be changed from here, naming the agent. */
export const readOnlyText = (reason: string, agent: string) => t(readOnly[Object.hasOwn(readOnly, reason) ? reason as keyof typeof readOnly : 'agent_cannot_switch'], {agent});

const claudeName = (id: string) => {
  const match = /^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)(?:-\d{8})?$/.exec(id);
  return match ? `${match[1][0].toUpperCase()}${match[1].slice(1)} ${match[2]}.${match[3]}` : id;
};
/** The host's own name for a model when its list is known, else a readable form of the id. */
export const modelLabel = (id: string, models: readonly ModelEntry[]) => models.find(model => model.id === id)?.name ?? claudeName(id);
