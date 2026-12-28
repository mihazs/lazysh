import {useCallback, useEffect, useRef, useState} from 'react';
import {useAnswerScreen, useComposerControl, useRewindAnswerer} from './agentDialogAnswer';
import type {DialogAnswer} from './ChatTerminalInput';
import {dismissRewind, rewindClaude, rewindCodex, rewindKimi, type Dependencies, type RewindFailure, type Rewound} from './agentRewind';

/** Rewind through the guarded input: Codex returns the chosen prompt; Claude and Kimi Code open or highlight their native picker.
 * A failure names why no more keys were sent. One rewind runs at a time per terminal. */
const running = new Set<string>();
/** The words for each reason a rewind stopped. */
export const rewindNotes = {busy: 'agentRewindBusy', draft: 'agentRewindDraft', screen: 'agentRewindScreen', refused: 'agentRewindRefused', unread: 'agentRewindUnread', recovery:'agentRewindRecoveryUnavailable', different: 'agentRewindDifferent'} as const;
export function useRewind(sessionId: string, agent?: string) {
  const answer = useRewindAnswerer(sessionId), screen = useAnswerScreen(sessionId), control=useComposerControl(sessionId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<RewindFailure | 'different'>();
  const mounted = useRef(true);
  const cancellationSpent=useRef(false);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const supported = agent === 'codex' || agent === 'kimi-code' || agent === 'claude' && control?.claudeRewind===true;
  const available = supported && !!answer && !!screen?.readRows;
  const perform=useCallback(async(task:(dependencies:Omit<Dependencies,'answer'>&{answer:(answer:DialogAnswer)=>Promise<boolean>})=>Promise<Rewound>,stillCurrent?:()=>boolean|Promise<boolean>)=>{
    if (!screen?.readRows || running.has(sessionId)) return undefined;
    running.add(sessionId); setBusy(true); setNote(undefined);
    try {
      const read = async () => {await screen.readAgain?.(); const {length, rows} = screen.viewport(); return screen.readRows!(length - rows, rows);};
      const result=await task({read,answer:async key=>!!answer&&mounted.current&&(!stillCurrent||await stillCurrent())&&answer(key)});
      if (mounted.current) setNote(result.ok ? result.same === false ? 'different' : undefined : result.reason);
      return result;
    } finally {running.delete(sessionId); if (mounted.current) setBusy(false);}
  }, [answer, screen, sessionId]);
  const run=useCallback((steps?:number,expected?:string,stillCurrent?:()=>boolean|Promise<boolean>)=>{
    if(!supported||!answer)return Promise.resolve(undefined);
    if(agent==='claude'){
      if(control?.draftEmpty!==true){setNote('draft');return Promise.resolve(undefined);}
      return perform(dependencies=>rewindClaude(dependencies,steps,expected),stillCurrent);
    }
    if(agent==='kimi-code')return perform(dependencies=>rewindKimi(dependencies,steps,expected),stillCurrent);
    return perform(dependencies=>rewindCodex({...dependencies,answer:async key=>{
      const accepted=await dependencies.answer(key);
      if(accepted&&key.key==='open')cancellationSpent.current=false;
      return accepted;
    }},steps,expected),stillCurrent);
  },[agent,answer,control?.draftEmpty,perform,supported]);
  const cancel=useCallback((allowed:boolean,stillCurrent?:()=>boolean|Promise<boolean>)=>perform(dependencies=>dismissRewind({...dependencies,answer:async key=>{
    cancellationSpent.current=true;return dependencies.answer(key);
  }},allowed&&!cancellationSpent.current),stillCurrent),[perform]);
  return {available, busy, note, run, cancel, clear: () => setNote(undefined)};
}
