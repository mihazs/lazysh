import {useCallback, useEffect, useRef, useState} from 'react';
import {useAnswerScreen, useRewindAnswerer} from './agentDialogAnswer';
import {dismissRewind, rewindCodex, type Dependencies, type RewindFailure, type Rewound} from './agentRewind';

/** Codex's rewind from the Agent view, through the guarded input: `run(steps, text)` takes the prompt `steps` back from the last one
 * and returns its text. `failure` names why nothing (more) was pressed; `different` says the prompt that came back is not the one chosen. One rewind runs at a time per terminal. */
const running = new Set<string>();
/** The words for each reason a rewind stopped. */
export const rewindNotes = {busy: 'agentRewindBusy', draft: 'agentRewindDraft', screen: 'agentRewindScreen', refused: 'agentRewindRefused', unread: 'agentRewindUnread', recovery:'agentRewindRecoveryUnavailable', different: 'agentRewindDifferent'} as const;
export function useRewind(sessionId: string) {
  const answer = useRewindAnswerer(sessionId), screen = useAnswerScreen(sessionId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<RewindFailure | 'different'>();
  const mounted = useRef(true);
  const cancellationSpent=useRef(false);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const available = !!answer && !!screen?.readRows;
  const perform=useCallback(async(task:(dependencies:Dependencies)=>Promise<Rewound>,stillCurrent?:()=>boolean|Promise<boolean>)=>{
    if (!screen?.readRows || running.has(sessionId)) return undefined;
    running.add(sessionId); setBusy(true); setNote(undefined);
    try {
      const read = async () => {await screen.readAgain?.(); const {length, rows} = screen.viewport(); return screen.readRows!(length - rows, rows);};
      const result=await task({read,answer:async key=>!!answer&&mounted.current&&(!stillCurrent||await stillCurrent())&&answer(key)});
      if (mounted.current) setNote(result.ok ? result.same === false ? 'different' : undefined : result.reason);
      return result;
    } finally {running.delete(sessionId); if (mounted.current) setBusy(false);}
  }, [answer, screen, sessionId]);
  const run=useCallback((steps:number,expected:string,stillCurrent?:()=>boolean|Promise<boolean>)=>answer?perform(dependencies=>rewindCodex({...dependencies,answer:async key=>{
    const accepted=await dependencies.answer(key);
    if(accepted&&key.key==='open')cancellationSpent.current=false;
    return accepted;
  }},steps,expected),stillCurrent):Promise.resolve(undefined),[answer,perform]);
  const cancel=useCallback((allowed:boolean,stillCurrent?:()=>boolean|Promise<boolean>)=>perform(dependencies=>dismissRewind({...dependencies,answer:async key=>{
    cancellationSpent.current=true;return dependencies.answer(key);
  }},allowed&&!cancellationSpent.current),stillCurrent),[perform]);
  return {available, busy, note, run, cancel, clear: () => setNote(undefined)};
}
