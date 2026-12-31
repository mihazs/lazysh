import {useCallback, useEffect, useRef, useState} from 'react';
import {useAnswerScreen, useComposerControl, useRewindAnswerer} from './agentDialogAnswer';
import {liftGrokDialog} from './agentDialogLiftGrok';
import {liftOpenCodeDialog} from './agentDialogLiftOpenCode';
import {dismissRewind, rewindClaude, rewindCodex, rewindGemini, rewindGrok, rewindKimi, rewindOpenCode, type Dependencies, type RewindFailure, type Rewound} from './agentRewind';
import type {DialogAnswer} from './ChatTerminalInput';

/** Rewind through the guarded input: Codex returns the chosen prompt; Claude, Gemini, OpenCode, Grok Build and Kimi Code open or highlight their native picker.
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
  const supported = agent === 'codex' || agent === 'kimi-code' || agent === 'gemini' || agent === 'claude' && control?.claudeRewind===true || (agent === 'opencode' || agent === 'grok-acp') && control?.tmuxRewind===true && !!screen?.readStyledRows;
  const available = supported && !!answer && !!screen?.readRows;
  const perform=useCallback(async(task:(dependencies:Omit<Dependencies,'answer'>&{answer:(key:DialogAnswer)=>Promise<boolean>})=>Promise<Rewound>,stillCurrent?:()=>boolean|Promise<boolean>)=>{
    if (!screen?.readRows || running.has(sessionId)) return undefined;
    running.add(sessionId); setBusy(true); setNote(undefined);
    try {
      const read = async () => {await screen.readAgain?.(); const {length, rows} = screen.viewport(); return screen.readRows!(length - rows, rows);};
      const result=await task({read,answer:async (key:DialogAnswer)=>!!answer&&mounted.current&&(!stillCurrent||await stillCurrent())&&answer(key)});
      if (mounted.current) setNote(result.ok ? result.same === false ? 'different' : undefined : result.reason);
      return result;
    } finally {running.delete(sessionId); if (mounted.current) setBusy(false);}
  }, [answer, screen, sessionId]);
  const run=useCallback((steps?:number,expected?:string,stillCurrent?:()=>boolean|Promise<boolean>)=>{
    if(!supported||!answer)return Promise.resolve(undefined);
    if(agent==='kimi-code')return perform(dependencies=>rewindKimi(dependencies,steps,expected),stillCurrent);
    if(agent!=='codex'){
      // The composer draft must be empty too: the prompt that comes back is mirrored into it.
      if(control?.draftEmpty!==true){setNote('draft');return Promise.resolve(undefined);}
      // OpenCode and Grok Build mark the highlighted row of their lists by colour alone.
      const styled=(read:Dependencies['read'],lift:typeof liftOpenCodeDialog)=>async()=>{
        const rows=await read(),view=screen!.viewport();
        return {rows,lift:lift(rows,screen!.readStyledRows!(view.length-view.rows,view.rows))};
      };
      if(agent==='opencode')return perform(({read,answer})=>rewindOpenCode({answer,read:styled(read,liftOpenCodeDialog)},steps,expected),stillCurrent);
      if(agent==='grok-acp')return perform(({read,answer})=>rewindGrok({answer,read:styled(read,liftGrokDialog)},expected),stillCurrent);
      return perform(dependencies=>agent==='claude'?rewindClaude(dependencies,steps,expected):rewindGemini(dependencies,expected),stillCurrent);
    }
    return perform(dependencies=>rewindCodex({...dependencies,answer:async key=>{
      const accepted=await dependencies.answer(key);
      if(accepted&&key.key==='open')cancellationSpent.current=false;
      return accepted;
    }},steps,expected),stillCurrent);
  },[agent,answer,control?.draftEmpty,perform,screen,supported]);
  const cancel=useCallback((allowed:boolean,stillCurrent?:()=>boolean|Promise<boolean>)=>perform(dependencies=>dismissRewind({...dependencies,answer:async key=>{
    cancellationSpent.current=true;return dependencies.answer(key);
  }},allowed&&!cancellationSpent.current),stillCurrent),[perform]);
  return {available, busy, note, run, cancel, clear: () => setNote(undefined)};
}
