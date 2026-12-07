import {useEffect, useRef, useState} from 'react';
import {liftInputBox, type InputBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** What each conversation's composer and the agent's input box last agreed on, as text: it outlives the composer, as its draft does. */
const synced = new Map<string, string>();
/** The composer sent `text`: the box still showing it for a moment is not something to take back. */
export const settleMirror = (key: string, text: string) => void synced.set(key, text);

export type MirrorNote = 'synced' | 'skipped';
/** One reading of the agent's input box against the composer draft and the text both last held: the view the person typed in last wins.
 * The box is taken into the composer only when the composer holds nothing typed since (it is empty or still the last text), and a box
 * that is unchanged since the last sync never overwrites the composer. `unknown` changes nothing. */
export function mirrorStep(box: InputBox, draft: string, last: string): {set?: string; caret?: number; last: string; skipped?: true} | undefined {
  if (box.kind === 'unknown') return undefined;
  const text = box.kind === 'text' ? box.text : '';
  if (text === draft) return {last: text};
  if (text === last) return {last};
  if (draft === '' || draft === last) return {set: text, caret: box.kind === 'text' ? box.caret : undefined, last: text};
  return {last, skipped: true};
}

/** Takes the text of the agent's own input box into the composer while the Agent view is shown (TUI to Agent): read when the view appears,
 * which is the switch from the terminal, and again about 150 ms after output. `hold` (a dialog, a send in flight) and `paused` (an IME
 * composition) read nothing, and a pause that ends reads again. The caret lands where the terminal cursor was in the box, else at the end of the text taken. */
export function useInputMirror({screen, agent, active, mirrorKey, draft, hold, paused, adopt}: {
  screen?: ScreenSource; agent?: string; active: boolean; mirrorKey: string; draft: string; hold: boolean; paused: boolean;
  /** Puts the text into the composer, caret where the terminal's caret was (else at its end). */ adopt: (text: string, caret?: number) => void;
}): MirrorNote | undefined {
  // `taken` is the text last put into the composer, and `skipped` that the box held other text than a draft typed here.
  const [state, setState] = useState<{key: string; taken?: string; skipped?: true}>({key: mirrorKey});
  const latest = useRef({draft, hold, paused, adopt, mirrorKey});
  latest.current = {draft, hold, paused, adopt, mirrorKey};
  const read = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!screen?.readRows || !agent || !active) {read.current = undefined; return;}
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false;
    read.current = () => {
      timer = undefined;
      const now = latest.current;
      if (gone || now.hold || now.paused) return;
      const {length, rows} = screen.viewport();
      const step = mirrorStep(liftInputBox(agent, screen.readRows!(length - rows, rows), screen.cursor?.()), now.draft, synced.get(now.mirrorKey) ?? '');
      if (!step) return;
      synced.set(now.mirrorKey, step.last);
      if (step.set !== undefined) now.adopt(step.set, step.caret);
      setState(previous => {
        const taken = step.set ? step.set : previous.key === now.mirrorKey ? previous.taken : undefined;
        return previous.key === now.mirrorKey && previous.taken === taken && previous.skipped === step.skipped ? previous : {key: now.mirrorKey, taken, skipped: step.skipped};
      });
    };
    // A screen read from the host is read again first: what it holds from the last time is older than the terminal.
    void (screen.readAgain?.() ?? Promise.resolve()).then(() => read.current?.());
    const subscription = screen.subscribe(() => {timer ??= setTimeout(() => read.current?.(), 150);}, ['output']);
    return () => {gone = true; subscription.dispose(); clearTimeout(timer); read.current = undefined;};
  }, [screen, agent, active, mirrorKey]);
  // A composition or a dialog that ends reads the box again.
  useEffect(() => {if (!hold && !paused) read.current?.();}, [hold, paused]);
  if (state.key !== mirrorKey) return undefined;
  // The line about text taken goes once the person edits it.
  return state.skipped ? 'skipped' : state.taken !== undefined && draft === state.taken ? 'synced' : undefined;
}
