import {useSyncExternalStore} from 'react';
import type {ScreenSource} from './AgentPickerDock';
import type {DialogAnswerer, TerminalControl} from './ChatTerminalInput';

/** The Agent view answers a dialog through the composer's bound input without either component holding the other's props:
 * the composer publishes its control, the view publishes whether the dialog may be answered (and re-checks the pane before each key),
 * and the conversation reads the combination. One entry per terminal session. A second guard, which only needs the pane to
 * still belong to the same reported session, lets the background-work panel send one message (a request to stop a task). */
export type TaskStopper = (text: string) => Promise<boolean>;
type Entry = {control?: TerminalControl; guard?: () => Promise<boolean>; answerer?: DialogAnswerer; blockingGuard?:()=>Promise<boolean>; blockingAnswerer?:DialogAnswerer; taskGuard?: () => Promise<boolean>; stopper?: TaskStopper; rewindGuard?: () => Promise<boolean>; rewinder?: DialogAnswerer; open?: boolean; questionCard?: boolean; screen?: ScreenSource; slot?: HTMLElement; docked?: readonly string[]; refocus?: boolean};
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function update(sessionId: string, change: Partial<Entry>) {
  const entry = {...entries.get(sessionId), ...change};
  const {control, guard, blockingGuard, taskGuard, rewindGuard} = entry;
  // A new answerer only when its inputs change, so subscribers do not re-render for nothing.
  if ('control' in change || 'guard' in change || 'blockingGuard' in change || 'taskGuard' in change || 'rewindGuard' in change || !('answerer' in entry)) {
    entry.answerer = control?.ready && guard ? async answer => await guard() && control.answer(answer) : undefined;
    entry.blockingAnswerer=control?.ready&&control.blockingNotes&&blockingGuard?async answer=>(answer.kind==='pick_blocking_question'||answer.kind==='navigate_blocking_question'||answer.kind==='toggle_blocking_notes'||answer.kind==='type_blocking_notes')&&await blockingGuard()&&control.answer(answer):undefined;
    entry.stopper = control?.ready && taskGuard ? async text => await taskGuard() && control.answer({kind: 'send', text}) : undefined;
    entry.rewinder = control?.ready && rewindGuard ? async answer => await rewindGuard() && control.answer(answer) : undefined;
  }
  entries.set(sessionId, entry);
  listeners.forEach(listener => listener());
}
export const publishComposerControl = (sessionId: string, control?: TerminalControl) => update(sessionId, {control});
export const publishBlockingQuestionGuard=(sessionId:string,blockingGuard?:()=>Promise<boolean>)=>update(sessionId,{blockingGuard});
export const publishAnswerGuard = (sessionId: string, guard?: () => Promise<boolean>) => update(sessionId, {guard});
/** Whether the terminal screen shows a dialog of the agent, which takes Enter and typed keys itself: the composer sends it nothing. */
export const publishDialogOpen = (sessionId: string, open: boolean) => update(sessionId, {open});
export const useDialogOpen = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => !!entries.get(sessionId)?.open);
/** The composer's bound input as it is now, for a surface that checks the dialog itself before and after each key. */
export const useComposerControl = (sessionId: string): TerminalControl | undefined => useSyncExternalStore(subscribe, () => entries.get(sessionId)?.control);
/** Whether the conversation draws an unanswered question as its own card, which then is the native surface for that question. */
export const publishQuestionCard = (sessionId: string, questionCard: boolean) => {if (!!entries.get(sessionId)?.questionCard !== questionCard) update(sessionId, {questionCard});};
export const useQuestionCard = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => !!entries.get(sessionId)?.questionCard);
/** The pane's screen, which the question card reads to follow the page the agent's dialog shows. */
export const publishAnswerScreen = (sessionId: string, screen?: ScreenSource) => update(sessionId, {screen});
export const useAnswerScreen = (sessionId: string): ScreenSource | undefined => useSyncExternalStore(subscribe, () => entries.get(sessionId)?.screen);
/** Where the Agent view puts the dialog the agent has open, in the place of the message box (the dialog dock). Without one a dialog draws where it is. */
export const publishDockSlot = (sessionId: string, slot?: HTMLElement) => {if (entries.get(sessionId)?.slot !== slot) update(sessionId, {slot});};
export const useDockSlot = (sessionId: string): HTMLElement | undefined => useSyncExternalStore(subscribe, () => entries.get(sessionId)?.slot);
/** A dialog (by id) is shown in the dock: the message box stays hidden for as long as any is. */
export const publishDocked = (sessionId: string, id: string, on: boolean) => {
  const now = entries.get(sessionId)?.docked ?? [];
  // The message box gives way to the first dialog: whether the person was typing in it is read before the dialog takes the focus.
  if (now.includes(id) !== on) update(sessionId, {docked: on ? [...now, id] : now.filter(item => item !== id), ...(on && !now.length ? {refocus: !!entries.get(sessionId)?.refocus || document.activeElement instanceof HTMLTextAreaElement && !!document.activeElement.closest('.agent-composer')} : {})});
};
/** Whether the card `id` is docked: one surface gives way to another that answers the same prompt. */
export const useDockedCard = (sessionId: string, id: string): boolean => useSyncExternalStore(subscribe, () => !!entries.get(sessionId)?.docked?.includes(id));
/** A focused typed answer returns to the composer when the last docked dialog closes. */
export const requestComposerRefocus = (sessionId: string) => {
  const entry = entries.get(sessionId);
  if (entry?.docked?.length) entry.refocus = true;
};
/** Consume the focus request after the last docked dialog closes. */
export const takeRefocus = (sessionId: string): boolean => {const entry = entries.get(sessionId); const refocus = !!entry?.refocus; if (entry) entry.refocus = false; return refocus;};
export const useDocked = (sessionId: string): boolean => useSyncExternalStore(subscribe, () => !!entries.get(sessionId)?.docked?.length);
/** Codex's rewind presses keys at an idle agent: its guard re-proves, before each key, that the pane is still this agent's and not working or waiting. */
export const publishRewindGuard = (sessionId: string, rewindGuard?: () => Promise<boolean>) => update(sessionId, {rewindGuard});
export const publishTaskGuard = (sessionId: string, taskGuard?: () => Promise<boolean>) => update(sessionId, {taskGuard});
const subscribe = (listener: () => void) => {listeners.add(listener); return () => {listeners.delete(listener);};};
export const useDialogAnswerer = (sessionId: string): DialogAnswerer | undefined => useSyncExternalStore(subscribe, () => entries.get(sessionId)?.answerer);
export const useTaskStopper = (sessionId: string): TaskStopper | undefined => useSyncExternalStore(subscribe, () => entries.get(sessionId)?.stopper);
export const useRewindAnswerer = (sessionId: string): DialogAnswerer | undefined => useSyncExternalStore(subscribe, () => entries.get(sessionId)?.rewinder);

export const useBlockingQuestionAnswerer=(sessionId:string):DialogAnswerer|undefined=>useSyncExternalStore(subscribe,()=>entries.get(sessionId)?.blockingAnswerer);
