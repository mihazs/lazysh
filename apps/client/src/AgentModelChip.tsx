import {Loader, Lock} from 'lucide-react';
import {useId, useState} from 'react';
import type {AgentSessionInfo} from './agentSession';
import AgentModelPicker from './AgentModelPicker';
import {effortLabel, failureText, modelLabel, readOnlyText} from './agentModelCopy';
import type {AgentModelPicker as Picker, PickerNote} from './useAgentModelPicker';
import {t} from './i18n/core';

const noteText = (note: PickerNote, models: Picker['models']) => {
  const model = note.model ? modelLabel(note.model, models) : '';
  return note.kind === 'applying' ? t('agentModelNoteApplying', {model}) : note.kind === 'applied' ? t('agentModelNoteApplied', {model})
    : note.kind === 'queued' ? t('agentModelNoteQueued', {model}) : t('agentModelNoteFailed', {reason: failureText(note.reason ?? 'not_confirmed')});
};

/** The model and effort the agent reports, as one chip. With a picker it opens the host's list of models and efforts; without one
 * (no live pane to drive, or an agent with no verified way) it is read-only and says why. `action` is the `/model` send an old
 * companion falls back to. */
export default function AgentModelChip({session, picker, agent, action, disabled}: {session: AgentSessionInfo; picker?: Picker; agent: string; action?: () => void; disabled?: boolean}) {
  const [open, setOpen] = useState(false);
  const [explain, setExplain] = useState(false);
  const hintId = useId();
  const reported = picker?.requested ?? picker?.current ?? session;
  const configured = !reported.model && !!picker?.configured;
  const shown = configured ? picker!.configured! : reported;
  const models = picker?.models ?? [];
  const model = shown.model ? modelLabel(shown.model, models) : t('agentModelUnknown');
  const effort = shown.model && shown.effort ? effortLabel(shown.effort, models.find(entry => entry.id === shown.model)?.efforts.find(level => level.id === shown.effort)?.name) : undefined;
  const label = effort ? t('agentModelChipEffort', {model, effort}) : t('agentModelChipName', {model});
  // Read-only unless the host lists models for this pane; the `/model` send stands in only for a companion that cannot.
  const readOnly = !picker || picker.status === 'readonly';
  const legacy = readOnly && !!action;
  const locked = readOnly && !legacy;
  const reason = readOnlyText(picker?.readOnly ?? 'no_input_path', agent);
  const hint = configured ? t('agentModelConfiguredHint', {agent}) : !shown.model ? t(locked ? 'agentModelUnknownHint' : 'agentModelUnknownChoose') : undefined;
  const state = locked ? 'readonly' : picker?.requested ? 'pending' : picker?.note?.kind === 'failed' ? 'failed' : picker?.note?.kind === 'applied' ? 'applied' : 'normal';
  const click = legacy ? action : locked ? () => setExplain(value => !value) : () => { picker?.open(); setOpen(true); };
  return <>
    <button type="button" className="agent-model-chip" data-state={state} aria-label={`${label}. ${locked ? reason : t('agentModelChipChange')}`} title={hint}
      aria-describedby={hint ? hintId : undefined} aria-haspopup={locked ? undefined : 'dialog'} aria-expanded={locked ? explain : legacy ? undefined : open}
      aria-busy={picker?.pending || undefined} disabled={legacy && disabled} onClick={click}>
      <span>{shown.model ? model : `${t('agentSessionModel')} · —`}</span>{effort && <small>· {effort}</small>}
      {picker?.pending ? <Loader size={14} className="agent-model-spin" aria-hidden="true" /> : locked ? <Lock size={14} aria-hidden="true" /> : null}
    </button>
    {hint && <span id={hintId} hidden>{hint}</span>}
    {locked && explain && <span className="agent-model-chip-note" role="status">{configured ? `${hint} ${reason}` : reason}</span>}
    {picker?.note && !open && <span className="agent-model-chip-note" role="status" data-kind={picker.note.kind}>{noteText(picker.note, models)}
      {picker.note.kind === 'failed' && <> <button type="button" className="subtle-button" onClick={picker.retry}>{t('agentModelRetry')}</button></>}</span>}
    {open && picker && <AgentModelPicker picker={picker} agent={agent} onClose={() => setOpen(false)} />}
  </>;
}
