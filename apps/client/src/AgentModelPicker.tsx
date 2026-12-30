import {Check, ChevronDown} from 'lucide-react';
import {useEffect, useRef, useState, type KeyboardEvent} from 'react';
import Modal from './Modal';
import {effortLabel, failureText, modelLabel} from './agentModelCopy';
import type {ModelEntry} from './agentModels';
import type {AgentModelPicker as Picker} from './useAgentModelPicker';
import {t} from './i18n/core';
import './AgentModelPicker.css';

const FIRST = 5;

/** The model and effort choice for one live agent, from the host's own list: a bottom sheet on a phone, a dialog on a desktop
 * (the shared sheet dialog, with its focus trap and Escape). One tap on a model or a level applies that one change and closes;
 * a failure stays open with its reason. Efforts are the selected model's own, never one global scale. */
export default function AgentModelPicker({picker, agent, onClose}: {picker: Picker; agent: string; onClose: () => void}) {
  const {models, current, note} = picker;
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const head = models.filter(model => model.section !== 'more');
  const shownHead = head.slice(0, FIRST);
  // The current model is always in view, whatever section it is in.
  const mine = models.find(model => model.id === current.model);
  const rows = all ? models : mine && !shownHead.includes(mine) ? [...shownHead, mine] : shownHead;
  const hidden = models.length - rows.length;
  // Models an agent groups (OpenCode: by provider) sit under their heading; one without groups is a plain list.
  const sections = rows.reduce<{group?: string; items: ModelEntry[]}[]>((out, model) => {
    const last = out[out.length - 1];
    if (last && last.group === model.group) last.items.push(model); else out.push({group: model.group, items: [model]});
    return out;
  }, []);
  const efforts = mine?.efforts ?? [];
  const asked = useRef(false);
  const choose = (change: Parameters<Picker['apply']>[0]) => { asked.current = true; picker.apply(change); };
  // Close once the host answered applied or queued; stay with the reason when it failed.
  useEffect(() => { if (asked.current && !picker.pending && (note?.kind === 'applied' || note?.kind === 'queued')) onClose(); }, [picker.pending, note, onClose]);
  useEffect(() => { const timer = setTimeout(() => (list.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.current?.querySelector<HTMLElement>('[role="option"]'))?.focus(), 0); return () => clearTimeout(timer); }, [picker.status]);
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const options = [...list.current!.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = options.indexOf(event.currentTarget);
    const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    options[Math.max(0, Math.min(options.length - 1, next))]?.focus();
  };
  const busy = picker.pending || picker.status !== 'ready';
  return <Modal title={t('agentModelPickerTitle')} close={onClose} step="model" presentation="sheet">
    <div className="agent-model-picker" aria-busy={picker.pending || undefined}>
      <p className="agent-model-picker-agent">{agent}</p>
      <h3 id="agent-model-section">{t('agentModelSection')}</h3>
      {picker.status === 'error' && <p role="alert">{t('agentModelListFailed')} <button type="button" className="subtle-button" onClick={picker.reload}>{t('agentModelRetry')}</button></p>}
      {models.length === 0 && picker.status !== 'error' && <div className="agent-model-skeleton" aria-hidden="true"><span /><span /><span /></div>}
      <div ref={list} role="listbox" aria-labelledby="agent-model-section" aria-disabled={busy || undefined}>
        {sections.map(section => <div key={section.group ?? ''} role={section.group ? 'group' : 'presentation'} aria-label={section.group}>
          {section.group && <div className="agent-model-group" aria-hidden="true">{section.group}</div>}
          {section.items.map(model => <div key={model.id} role="option" tabIndex={model.id === (mine?.id ?? rows[0].id) ? 0 : -1} aria-selected={model.id === current.model} data-busy={busy || undefined}
          onClick={() => !busy && model.id !== current.model && choose({model: model.id})} onKeyDown={event => { move(event); if (!busy && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); if (model.id !== current.model) choose({model: model.id}); } }}>
          <span><strong>{model.name}</strong>{model.description && <small>{model.description}</small>}</span>
          {model.id === current.model && <Check size={18} aria-hidden="true" />}
        </div>)}
        </div>)}
      </div>
      {hidden > 0 && <button type="button" className="agent-model-more" onClick={() => setAll(true)}><ChevronDown size={16} aria-hidden="true" />{t('agentModelMore')}</button>}
      {mine && efforts.length > 0 && <>
        <h3 id="agent-model-effort">{t('agentModelEffortSection')}</h3>
        <div role="radiogroup" aria-labelledby="agent-model-effort" className="agent-model-efforts">
          {efforts.map((level, index) => {
            const on = level.id === current.effort;
            return <button key={level.id} type="button" role="radio" aria-checked={on} tabIndex={on || (!current.effort && index === 0) ? 0 : -1} disabled={busy} title={level.description ?? undefined}
              onClick={() => !on && choose({model: mine.id, effort: level.id})}
              onKeyDown={event => {
                const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                if (!step) return;
                event.preventDefault();
                const siblings = [...event.currentTarget.parentElement!.querySelectorAll<HTMLElement>('[role="radio"]')];
                siblings[(index + step + siblings.length) % siblings.length]?.focus();
              }}>{effortLabel(level.id, level.name)}</button>;
          })}
        </div>
        <p className="agent-model-hint">{t('agentModelEffortHint')}</p>
      </>}
      {picker.status === 'ready' && (picker.capability?.mechanism === 'grokModelCommand' || picker.capability?.mechanism === 'agyModelCommand') && <p className="agent-model-hint">{t('agentModelSavesDefault', {agent})}</p>}
      {picker.status === 'ready' && picker.capability?.canEffort === false && <p className="agent-model-hint">{t('agentModelNoEffort', {agent})}</p>}
      <div role="status" className="agent-model-picker-note">
        {note?.kind === 'failed' && <>{t('agentModelNoteFailed', {reason: failureText(note.reason ?? 'not_confirmed')})} <button type="button" className="subtle-button" onClick={picker.retry}>{t('agentModelRetry')}</button></>}
        {note?.kind === 'applying' && t('agentModelNoteApplying', {model: modelLabel(note.model ?? '', models)})}
      </div>
    </div>
  </Modal>;
}
