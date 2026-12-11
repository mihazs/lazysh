import {useCallback, useEffect, useRef, useState} from 'react';
import {useAnswerScreen, useComposerControl, useRewindAnswerer} from './agentDialogAnswer';
import {rewindClaude, rewindCodex, type RewindFailure} from './agentRewind';

/** Rewind through the guarded input: Codex returns the chosen prompt; Claude opens or highlights its native picker.
 * A failure names why no more keys were sent. One rewind runs at a time per terminal. */
const running = new Set<string>();
/** The words for each reason a rewind stopped. */
export const rewindNotes = {busy: 'agentRewindBusy', draft: 'agentRewindDraft', screen: 'agentRewindScreen', refused: 'agentRewindRefused', unread: 'agentRewindUnread', different: 'agentRewindDifferent'} as const;
export function useRewind(sessionId: string, agent?: string) {
  const answer = useRewindAnswerer(sessionId), screen = useAnswerScreen(sessionId), control=useComposerControl(sessionId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<RewindFailure | 'different'>();
  const mounted = useRef(true);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const supported = agent === 'codex' || agent === 'claude' && control?.claudeRewind===true;
  const available = supported && !!answer && !!screen?.readRows;
  const run = useCallback(async (steps?: number, expected?: string, stillCurrent?:()=>boolean) => {
    if (!supported || !answer || !screen?.readRows || running.has(sessionId)) return undefined;
    if(agent==='claude'&&control?.draftEmpty!==true){setNote('draft');return undefined;}
    running.add(sessionId); setBusy(true); setNote(undefined);
    try {
      const read = async () => {await screen.readAgain?.(); const {length, rows} = screen.viewport(); return screen.readRows!(length - rows, rows);};
      const result = await (agent === 'claude' ? rewindClaude : rewindCodex)({read, answer: async key => (!stillCurrent||stillCurrent()) && answer(key)}, steps, expected);
      if (mounted.current) setNote(result.ok ? result.same === false ? 'different' : undefined : result.reason);
      return result;
    } finally {running.delete(sessionId); if (mounted.current) setBusy(false);}
  }, [agent, answer, screen, sessionId, supported,control?.draftEmpty]);
  return {available, busy, note, run, clear: () => setNote(undefined)};
}
