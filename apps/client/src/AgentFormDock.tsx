import {useEffect, useRef, useState} from 'react';
import {useComposerControl} from './agentDialogAnswer';
import {readDialog, type AgentDialog, type DialogAgent} from './agentDialogModel';
import {t} from './i18n/core';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import type {ScreenSource} from './AgentPickerDock';
import DialogDock from './AgentDialogDock';

export type Phase = 'idle' | 'sending' | 'stale' | 'notMoved' | 'still' | 'failed' | 'notTicked';
export const phaseNote = (phase: Exclude<Phase, 'idle' | 'sending'>) => ({stale: t('agentPickerStale'), notMoved: t('agentPickerNotMoved'), still: t('agentPickerStill'), failed: t('agentPickerFailed'), notTicked: t('agentFormNotTicked')})[phase];
/** The same dialog with the same rows ticked (the highlight may have moved). */
const same = (a: AgentDialog, b?: AgentDialog) => !!b && a.kind === b.kind && a.signature === b.signature && a.options.every((option, index) => option.checked === b.options[index]?.checked);
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
export function nativeDialogStatus(control:TerminalControl|undefined,answerable:boolean,sending:boolean) {
  return !answerable ? t('agentDialogUnavailable') : control?.busy||sending ? t('agentAsyncQuestionBusy') :
    control?.failed ? t('agentDialogDisconnected') : !control?.ready ? t('agentAsyncQuestionBinding') : undefined;
}
export function reconnectDialog(control:TerminalControl|undefined,asyncQuestion=false) {
  return control?.failed&&control.rebind?[{id:'reconnect',label:t(asyncQuestion?'agentAsyncQuestionReconnect':'agentDialogReconnect'),disabled:control.busy,onClick:control.rebind}]:[];
}


/** The dialog the agent has open on the terminal screen as the typed model reads it, now. */
export const readForm = (terminal: ScreenSource, agent: DialogAgent): AgentDialog | undefined => {
  if (!terminal.readRows) return undefined;
  const {length, rows} = terminal.viewport();
  return readDialog(agent, terminal.readRows(length - rows, rows));
};

/** A check list (Claude Code's project MCP approval) or a text box (/add-dir) the agent has open, in the dialog dock. A row is ticked with the arrows that reach it and Space,
 * the list is confirmed on its own row with Enter, and a line is typed only when it is sent; each key is sent only while the screen still shows this dialog, and what a key
 * did is read back from the screen. A box that takes a key, a token or a code has no field here: that is typed in the terminal and never passes through this view. */
export default function AgentFormDock({sessionId, terminal, agent, dialog, answerable, guard, fresh, onShowTerminal}: {
  sessionId: string; terminal: ScreenSource; agent: DialogAgent; dialog: AgentDialog; answerable: boolean; fresh?: boolean;
  /** Re-checks that the bound pane is still the one the agent's report names. */ guard: () => Promise<boolean>; onShowTerminal: () => void;
}) {
  const control = useComposerControl(sessionId);
  const [phase, setPhase] = useState<Phase>('idle');
  const [readyFor, setReadyFor] = useState<string>();
  const {signature, kind} = dialog;
  // A tap that landed as the dialog appeared, or as it changed under the finger, must not answer.
  useEffect(() => {setReadyFor(undefined); setPhase('idle'); const timer = setTimeout(() => setReadyFor(signature), 400); return () => clearTimeout(timer);}, [signature, terminal, guard, sessionId]);
  const live = !!control?.ready && !control.busy && answerable;
  const checklist=kind==='multi', canToggle=control?.pickSpace!==false;
  const busy = readyFor !== signature || phase === 'sending' || !live;
  const latest = useRef({control, dialog});
  latest.current = {control, dialog};

  /** One step on the dialog as it is now: refused (`stale`) unless the screen still shows the dialog that was tapped. `done` reads the result back. */
  async function act(step: (now: AgentDialog) => DialogAnswer[], done: (now?: AgentDialog) => boolean, failed: Phase = 'still') {
    const {control: bound, dialog: shown} = latest.current;
    if (!answerable || !bound?.ready || bound.busy || readyFor!==signature || phase === 'sending') return;
    setPhase('sending');
    const read = async () => {await terminal.readAgain?.(); return readForm(terminal, agent);};
    const settles = async () => {for (let attempt = 0; attempt < 20; attempt++) {await pause(150); if (done(await read())) return true;} return false;};
    const now = await read();
    if (!now || !same(shown, now) || !await guard()) {setPhase('stale'); return;}
    for (const answer of step(now)) if (!await bound.answer(answer)) {setPhase(same(shown, await read()) ? 'failed' : 'stale'); return;}
    setPhase(await settles() ? 'idle' : failed);
  }
  const toggle = (index: number) => {if(!canToggle)return;return act(now => [{kind: 'pick', rows: index - now.selected, enter: false, space: true, seen: now.rows}], now => now?.options[index]?.checked !== dialog.options[index]?.checked, 'notTicked');};
  const submit = async () => {
    // The highlight goes to the confirming row first and is read back; Enter is pressed only once the screen shows it there.
    const last = dialog.options.length;
    if (dialog.selected !== last) await act(now => [{kind: 'pick', rows: last - now.selected, enter: false, seen: now.rows}], now => now?.selected === last, 'notMoved');
    const now = readForm(terminal, agent);
    if (now?.selected === last && same(dialog, now)) await act(then => [{kind: 'pick', rows: 0, enter: true, seen: then.rows}], now => !now || now.kind !== kind);
  };
  const send = (text: string) => {if(control?.dialogText===false)return;return act(() => [{kind: 'type', text}], now => !now || now.kind !== 'input');};
  const cancel = () => act(now => [{kind: 'dismiss', seen: now.rows}], now => !now || now.kind !== kind);
  const field = dialog.input;
  return <DialogDock sessionId={sessionId} dialog={{
    id: 'form:'+signature, title: dialog.title, body: dialog.body, fresh, multiple: checklist,
    options: dialog.options.map((option, index) => ({label: option.label, checked: option.checked, current: index === dialog.selected, ...live || checklist ? {disabled: busy || (checklist&&!canToggle), onSelect: () => void toggle(index)} : {}})),
    other: field && !field.secret ? {label: field.label, submit: t('agentFormSend'), disabled: busy||control?.dialogText===false, onSubmit: text => void send(text)} : undefined,
    hints: dialog.hint, note: field?.secret ? t('agentFormSecret') : checklist ?
      (!answerable ? t('agentAsyncQuestionUnavailable') : control?.ready&&!canToggle ? t('agentFormChecklistUnavailable') : control?.failed ? t('agentAsyncQuestionDisconnected') : !control?.ready ? t('agentAsyncQuestionBinding') : undefined)
      : undefined,
    status: !field?.secret&&!checklist ? nativeDialogStatus(control,answerable&&control?.dialogText!==false,phase==='sending') : undefined,
    alert: phase !== 'idle' && phase !== 'sending' ? phaseNote(phase) : undefined,
    actions: [
      ...dialog.submit && (live||checklist) ? [{id: 'submit', label: dialog.submit.label, tone: 'primary' as const, disabled: busy, onClick: () => void submit()}] : [],
      ...(live||checklist||!field?.secret) && dialog.cancel ? [{id: 'cancel', label: t('agentPickerCancel'), disabled: busy, onClick: () => void cancel()}] : [],
      ...!field?.secret ? reconnectDialog(control) : [{id: 'terminal', label: t('agentViewShowTerminal'), tone: 'quiet' as const, onClick: onShowTerminal}],
    ],
  }}/>;
}
