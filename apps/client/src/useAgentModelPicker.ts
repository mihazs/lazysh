import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {companionTooOld, listModels, setModel, type ModelCapability, type ModelChange, type ModelEntry, type ModelTarget} from './agentModels';

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type PickerNote = {kind: 'applying' | 'applied' | 'queued' | 'failed'; model?: string; reason?: string};
export type Shown = {model?: string; effort?: string};

/** The list's own id for a model the agent's transcript reports under another name (OpenCode reports no provider): the one listed
 * model with that name, or, when several share it, the one the host read from the session. An id that names one effort level of a
 * listed model (`agy` reports `gemini-3.8-flash-high`) is that model at that level. */
const listed = (shown: Shown, models: ModelEntry[], host?: Shown): Shown => {
  if (!shown.model || models.some(model => model.id === shown.model)) return shown;
  for (const model of models) {
    const level = model.efforts.find(effort => `${model.id}-${effort.id}` === shown.model);
    if (level) return {model: model.id, effort: level.id};
  }
  const named = models.filter(model => model.reportedAs === shown.model);
  const hit = named.length === 1 ? named[0] : named.find(model => model.id === host?.model);
  return hit ? {...shown, model: hit.id} : shown;
};
/** The listed model the agent's own screen names, and its variant or effort: OpenCode's model row (`Build · Beta Model Stand In · high`)
 * by name, `agy`'s footer by name or by id (`auto · claude-sonnet-5-5-max · max`). Of two providers' models with one name, only the one
 * already held is picked. */
const onModelRow = (row: string | undefined, models: ModelEntry[], held: Shown) => {
  const parts = row?.split(' · ') ?? [];
  for (const [index, part] of parts.entries()) {
    const named = models.filter(model => part === model.name || part.startsWith(`${model.name} `)).sort((a, b) => b.name.length - a.name.length);
    const byId = listed({model: part}, models);
    const same = named.filter(model => model.name === named[0].name);
    const hit = !named.length ? models.find(model => model.id === byId.model) : same.length === 1 ? same[0] : same.find(model => model.id === held.model);
    if (!named.length && !hit) continue;
    return hit && {id: hit.id, reportedAs: hit.reportedAs ?? hit.id, effort: byId.effort ?? hit.efforts.find(level => level.id === parts[index + 1])?.id};
  }
};
export type AgentModelPicker = {
  status: 'loading' | 'ready' | 'readonly' | 'error';
  models: ModelEntry[];
  capability?: ModelCapability;
  /** Why the chip is read-only: a host reason, or `companion_too_old`, or `no_input_path` for a view with no live pane. */
  readOnly?: string;
  /** The model and effort the agent's own settings name, for an agent that reports no session of its own. Configured, not confirmed. */
  configured?: Shown;
  /** What the agent itself confirmed: its own screen's model row, the transcript's value, or the host's read-back after a change. Never only what was asked. */
  current: Shown;
  /** The model and effort the screen's model row names, the model as a transcript would name it; absent without a row. */
  onScreen?: Shown;
  /** The change waiting for the host or for the end of the turn, shown muted until it is read back. */
  requested?: Shown;
  pending: boolean;
  note?: PickerNote;
  apply: (change: ModelChange) => void;
  retry: () => void;
  reload: () => void;
  /** Called when the picker opens: an agent that lists on open (`listsOnOpen`) is asked for its models now. */
  open: () => void;
};

/** The picker's state for one live pane: the host's model list, the change in flight and the value the agent confirmed.
 * `target` is absent when no live pane can be driven (a history view, Zellij, no multiplexer): the chip then says why. */
export function useAgentModelPicker({target, session, turnRunning, invoke, lazy = false, modelRow, footerModel}: {target?: ModelTarget; session: Shown; turnRunning: boolean; invoke: Invoke; lazy?: boolean; modelRow?: string; footerModel?: string}): AgentModelPicker {
  const key = target ? JSON.stringify(target) : '';
  const [state, setState] = useState<{key: string; status: AgentModelPicker['status']; models: ModelEntry[]; capability?: ModelCapability; readOnly?: string; hostCurrent?: Shown; configured?: Shown}>(target ? {key, status: 'loading', models: []} : {key, status: 'readonly', models: [], readOnly: 'no_input_path'});
  const [confirmed, setConfirmed] = useState<{shown: Shown; baseline: Shown}>();
  const [requested, setRequested] = useState<Shown>();
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<PickerNote>();
  const [queued, setQueued] = useState<ModelChange>();
  const [reloads, setReloads] = useState(0);
  const latest = useRef({target, key, last: undefined as ModelChange | undefined});
  latest.current.target = target; latest.current.key = key;
  const flight = useRef(0);
  const asked = useRef('');

  useEffect(() => {
    flight.current++;
    setConfirmed(undefined); setRequested(undefined); setPending(false); setNote(undefined); setQueued(undefined);
    if (!target) { setState({key, status: 'readonly', models: [], readOnly: 'no_input_path'}); return; }
    if (lazy && asked.current !== key) { setState({key, status: 'loading', models: []}); return; }
    let alive = true;
    setState(previous => ({key, status: 'loading', models: previous.key === key ? previous.models : []}));
    listModels(invoke, target).then(catalog => {
      if (!alive) return;
      if (!catalog) setState({key, status: 'error', models: []});
      else if (catalog.capability.readOnly || !catalog.capability.canModel) setState({key, status: 'readonly', models: catalog.models, capability: catalog.capability, readOnly: catalog.capability.readOnly ?? 'agent_cannot_switch', configured: catalog.current});
      else if (!catalog.models.length) setState({key, status: 'readonly', models: [], capability: catalog.capability, readOnly: 'catalog_missing'});
      else setState({key, status: 'ready', models: catalog.models, capability: catalog.capability, hostCurrent: catalog.current});
    }).catch(error => { if (alive) setState(companionTooOld(error) ? {key, status: 'readonly', models: [], readOnly: 'companion_too_old'} : {key, status: 'error', models: []}); });
    return () => { alive = false; };
  }, [key, reloads, invoke, lazy]); // eslint-disable-line react-hooks/exhaustive-deps -- `target` is represented by `key`.

  // The agent's own report wins as soon as it differs from what it reported when the host's read-back arrived, and for good: a later
  // change in the TUI back to that value is again the agent's report, not the read-back.
  useEffect(() => { setConfirmed(held => held && held.baseline.model === session.model && held.baseline.effort === session.effort ? held : undefined); }, [session.model, session.effort]);
  // A list read from the agent's own screen also says what the session uses, which stands in while nothing else reports it.
  const reported = lazy && !session.model ? state.hostCurrent ?? session : session;
  const held = useMemo<Shown>(() => listed(confirmed && confirmed.baseline.model === session.model && confirmed.baseline.effort === session.effort ? confirmed.shown : reported, state.models, state.hostCurrent),
    [confirmed, session, reported, state.models, state.hostCurrent]);
  // The next message uses what the agent's screen names, also over a read-back its screen did not take.
  // Gemini CLI's footer names the model itself, also before its list was ever opened.
  const row = footerModel ? {id: state.models.find(model => model.name === footerModel)?.id ?? footerModel, reportedAs: footerModel, effort: undefined}
    : onModelRow(modelRow, state.models, held);
  const current = row ? {model: row.id, effort: row.effort} : held;
  // A switch the host answered for is not confirmed while the row names something else: with no pane it can read, only this screen can tell.
  const sent = latest.current.last;
  const shownNote: PickerNote | undefined = row && sent && (note?.kind === 'applied' || note?.kind === 'queued') && (row.id !== sent.model || row.effort !== sent.effort)
    ? {kind: 'failed', model: note.model, reason: 'not_confirmed'} : note;

  const run = useCallback(async (change: ModelChange) => {
    const at = latest.current;
    if (!at.target) return;
    const mine = ++flight.current;
    at.last = change;
    const name = change.model;
    setPending(true); setRequested({model: change.model, effort: change.effort}); setNote({kind: 'applying', model: name});
    const done = () => flight.current === mine && latest.current.key === at.key;
    try {
      const outcome = await setModel(invoke, at.target, change);
      if (!done()) return;
      setPending(false);
      // `queued` with a read-back is a switch the agent holds for its next turn: what it now holds is shown, with the note.
      if ((outcome?.result === 'applied' || outcome?.result === 'queued') && outcome.observed) {
        setConfirmed({shown: {model: outcome.observed.model, effort: outcome.observed.effort}, baseline: {model: session.model, effort: session.effort}});
        setRequested(undefined); setNote({kind: outcome.result, model: name});
      } else if (outcome?.result === 'queued') setNote({kind: 'queued', model: name});
      else { setRequested(undefined); setNote({kind: 'failed', model: name, reason: outcome?.reason ?? 'not_confirmed'}); }
    } catch (error) {
      if (!done()) return;
      setPending(false); setRequested(undefined);
      if (companionTooOld(error)) setState(previous => ({...previous, status: 'readonly', readOnly: 'companion_too_old'}));
      else setNote({kind: 'failed', model: name, reason: 'not_confirmed'});
    }
  }, [invoke, session.model, session.effort]);

  const apply = useCallback((change: ModelChange) => {
    if (state.status !== 'ready' || pending) return;
    // An agent that allows changes only between turns gets the change when the turn ends; nothing is typed into a running turn.
    if (turnRunning && state.capability?.midTurn === 'refuse') { setQueued(change); setRequested({model: change.model, effort: change.effort}); setNote({kind: 'queued', model: change.model}); return; }
    void run(change);
  }, [state.status, state.capability?.midTurn, pending, turnRunning, run]);

  useEffect(() => { if (queued && !turnRunning && state.status === 'ready') { setQueued(undefined); void run(queued); } }, [queued, turnRunning, state.status, run]);
  // A confirmation fades from the note after a moment; a failure stays until the next try.
  useEffect(() => { if (shownNote?.kind !== 'applied') return; const timer = setTimeout(() => setNote(undefined), 2500); return () => clearTimeout(timer); }, [shownNote]);

  return {status: state.key === key ? state.status : 'loading', models: state.models, capability: state.capability, readOnly: state.readOnly, configured: state.configured, current, onScreen: row && {model: row.reportedAs, effort: row.effort}, requested, pending, note: shownNote, apply,
    retry: () => { if (latest.current.last) void run(latest.current.last); }, reload: () => setReloads(count => count + 1), open: () => { if (lazy) { asked.current = key; setReloads(count => count + 1); } }};
}
