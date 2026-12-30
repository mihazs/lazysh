import {useEffect, useRef, useState} from 'react';
import {useComposerControl} from './agentDialogAnswer';
import {readDialog, type AgentDialog, type DialogAgent} from './agentDialogModel';
import {t} from './i18n/core';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';
import type {ScreenSource} from './AgentPickerDock';
import DialogDock from './AgentDialogDock';

export type Phase = 'idle' | 'sending' | 'stale' | 'notMoved' | 'still' | 'failed' | 'notTyped' | 'notTicked';
export const phaseNote = (phase: Exclude<Phase, 'idle' | 'sending'>) => ({stale: t('agentPickerStale'), notMoved: t('agentPickerNotMoved'), still: t('agentPickerStill'), failed: t('agentPickerFailed'), notTyped: t('agentAsyncQuestionNotTyped'), notTicked: t('agentFormNotTicked')})[phase];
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
 * did is read back from the screen. A box that takes a key, token or code stays read-only until a secure native entry path exists. */
export default function AgentFormDock({sessionId, terminal, agent, dialog, answerable, guard, fresh}: {
  sessionId: string; terminal: ScreenSource; agent: DialogAgent; dialog: AgentDialog; answerable: boolean; fresh?: boolean;
  /** Re-checks that the bound pane is still the one the agent's report names. */ guard: () => Promise<boolean>;
}) {
  const control = useComposerControl(sessionId);
  const [phase, setPhase] = useState<Phase>('idle');
  const [readyFor, setReadyFor] = useState<string>();
  const [approval, setApproval] = useState<AgentDialog>();
  const {signature, kind} = dialog;
  // A tap that landed as the dialog appeared, or as it changed under the finger, must not answer.
  useEffect(() => {setReadyFor(undefined); setApproval(undefined); setPhase('idle'); const timer = setTimeout(() => setReadyFor(signature), 400); return () => clearTimeout(timer);}, [signature, terminal, guard, sessionId]);
  const confirming = approval && same(approval, dialog) ? approval : undefined;
  useEffect(() => {if (approval && !confirming) setApproval(undefined);}, [approval, confirming]);
  const live = !!control?.ready && !control.busy && answerable;
  const checklist=kind==='multi', canToggle=control?.pickSpace!==false;
  const busy = readyFor !== signature || phase === 'sending' || !live;
  const latest = useRef({control, dialog});
  latest.current = {control, dialog};

  /** One step on the dialog as it is now: refused (`stale`) unless the screen still shows the dialog that was tapped. `done` reads the result back. */
  async function act(step: (now: AgentDialog) => DialogAnswer[] | undefined, done: (now?: AgentDialog) => boolean, failed: Phase = 'still', approved?: AgentDialog) {
    const {control: bound, dialog: shown} = latest.current;
    if (!answerable || !bound?.ready || bound.busy || readyFor!==signature || phase === 'sending') return false;
    setPhase('sending');
    const read = async () => {await terminal.readAgain?.(); return readForm(terminal, agent);};
    const settles = async () => {for (let attempt = 0; attempt < 20; attempt++) {await pause(150); if (done(await read())) return true;} return false;};
    const now = await read();
    if (!now || !same(shown, now) || (approved && !same(approved, now)) || !await guard()) {setPhase('stale'); return false;}
    const answers = step(now);
    if (!answers) {setPhase('notMoved'); return false;}
    for (const answer of answers) if (!await bound.answer(answer)) {setPhase(same(shown, await read()) ? 'failed' : 'stale'); return false;}
    const verified = await settles();
    setPhase(verified ? 'idle' : failed);
    return verified;
  }
  const toggle = (index: number) => {
    if (!canToggle) return;
    setApproval(undefined);
    return act(now => [{kind: 'pick', rows: index - now.selected, enter: false, space: true, seen: now.rows}], now => !!now && now.options[index]?.checked !== dialog.options[index]?.checked, 'notTicked');
  };
  async function submit(approved: AgentDialog) {
    setApproval(undefined);
    // Without a confirming row the highlight stays where it is.
    const last = approved.enterSubmits ? approved.selected : approved.options.length;
    if (approved.selected !== last && !await act(
      now => now.selected === last ? [] : [{kind: 'pick', rows: last - now.selected, enter: false, seen: now.rows}],
      now => now?.selected === last && same(approved, now), 'notMoved', approved,
    )) return;
    await act(
      now => now.selected === last ? [{kind: 'pick', rows: 0, enter: true, seen: now.rows}] : undefined,
      now => !now || now.kind !== kind, 'still', approved,
    );
  }
  function reviewSubmission() {
    if (busy) return;
    if (dialog.submit?.danger !== 'none' && dialog.options.some(option => option.checked)) setApproval(dialog);
    else void submit(dialog);
  }
  const send = (text: string) => {if(!textOk)return;return act(() => [{kind: 'type', text}], now => !now || now.kind !== 'input');};
  // The value goes only into this one answer: no draft, history or state of this view holds it, and the page it was typed on is read again afterwards.
  const sendSecret = (text: string) => act(now => [{kind: 'type_secret', text, seen: now.rows}], now => !now || now.kind !== 'input');
  const cancel = () => act(now => [{kind: 'dismiss', seen: now.rows}], now => !now || now.kind !== kind);
  const field = dialog.input;
  const secretEntry = !!field?.secret && !!control?.secretText;
  // First-run pages have no conversation, so the plain line is refused there; the guarded secret line is not.
  const textOk = secretEntry || control?.dialogText !== false;
  return <DialogDock sessionId={sessionId} dialog={{
    id: 'form:'+signature, title: dialog.title, body: dialog.body, fresh, multiple: checklist,
    options: dialog.options.map((option, index) => ({label: option.label, detail: option.detail, checked: option.checked, current: index === dialog.selected, ...live || checklist ? {disabled: busy || (checklist&&!canToggle), onSelect: () => void toggle(index)} : {}})),
    other: field && (secretEntry || !field.secret) ? {label: field.label, submit: t('agentFormSend'), secret: secretEntry, disabled: busy||!textOk, onSubmit: text => void (secretEntry ? sendSecret(text) : send(text))} : undefined,
    hints: dialog.hint, note: field?.secret ? t(secretEntry ? 'agentFormSecretNative' : 'agentFormSecret') : checklist ?
      (!answerable ? t('agentAsyncQuestionUnavailable') : control?.ready&&!canToggle ? t('agentFormChecklistUnavailable') : control?.failed ? t('agentAsyncQuestionDisconnected') : !control?.ready ? t('agentAsyncQuestionBinding') : undefined)
      : undefined,
    status: (!field?.secret||secretEntry)&&!checklist ? nativeDialogStatus(control,answerable&&textOk,phase==='sending') : undefined,
    alert: phase !== 'idle' && phase !== 'sending' ? phaseNote(phase) : undefined,
    children: confirming && <section className="agent-dialog-confirm" aria-label={t('agentPickerDangerTitle')}>
      <p>{t(dialog.id === 'github-app' ? 'agentFormWorkflowsConfirm' : 'agentFormMcpConfirm')}</p>
      <ul>{confirming.options.filter(option => option.checked).map((option, index) => <li key={index}>{option.label}</li>)}</ul>
      <div className="button-row">
        <button type="button" onClick={() => setApproval(undefined)}>{t('agentPickerRememberCancel')}</button>
        <button type="button" disabled={busy} onClick={() => void submit(confirming)}>{t('agentPickerDangerApply')}</button>
      </div>
    </section>,
    actions: [
      ...dialog.submit && (live||checklist) ? [{id: 'submit', label: dialog.enterSubmits ? t('filesContinue') : dialog.submit.label, tone: 'primary' as const, disabled: busy || !!confirming, onClick: reviewSubmission}] : [],
      ...(live||checklist||!field?.secret) && dialog.cancel ? [{id: 'cancel', label: t(dialog.back ? 'navigationBack' : 'agentPickerCancel'), disabled: busy, onClick: () => void cancel()}] : [],
      ...!field?.secret||secretEntry ? reconnectDialog(control) : [],
    ],
  }}/>;
}
