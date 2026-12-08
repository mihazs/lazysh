import {useEffect, useRef, useState} from 'react';
import {liftInputBox, type InputBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** What each conversation's composer and the agent's input box last agreed on, as text: it outlives the composer, as its draft does. */
const synced = new Map<string, string>();
/** The composer sent `text`: the box still showing it for a moment is not something to take back. */
export const settleMirror = (key: string, text: string) => void synced.set(key, text);

/** How the composer text goes into the agent's own input box, without Enter: the box is emptied (guarded Ctrl+U), read back, and the text pasted. */
export type BoxWriter = Readonly<{clear: (lines: number) => Promise<boolean>; insert: (text: string) => Promise<boolean>}>;
/** The composer text settles this long before it is written into the box (the Both layout shows the terminal beside it). */
export const writeDelayMs = 600;
const emptied = async (read: () => InputBox, wait: (ms: number) => Promise<void>) => {
  for (let attempt = 0; attempt < 8; attempt++) {await wait(150); if (read().kind === 'empty') return true;}
  return false;
};
/** Makes the agent's input box hold `text` (Agent to TUI). Fails closed: a box that cannot be lifted, or that holds text typed there since the
 * last sync (`last`), is left as it is (`skipped`); a box that does not empty after the clear is not written to. Nothing is submitted. */
export async function replaceBox({read, writer, text, last, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), emptied: onEmptied}: {
  read: () => InputBox; writer: BoxWriter; text: string; last: string; wait?: (ms: number) => Promise<void>; emptied?: () => void;
}): Promise<'synced' | 'skipped' | 'failed' | 'unreadable'> {
  const box = read();
  if (box.kind === 'unknown') return 'unreadable';
  const shown = box.kind === 'text' ? box.text : '';
  if (shown === text) return 'synced';
  if (shown !== last) return 'skipped';
  if (shown) {
    if (!await writer.clear(shown.split('\n').length)) return 'failed';
    if (!await emptied(read, wait)) return 'skipped';
    onEmptied?.();
  }
  return !text || await writer.insert(text) ? 'synced' : 'failed';
}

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
export function useInputMirror({screen, agent, active, mirrorKey, draft, hold, paused, adopt, writer}: {
  screen?: ScreenSource; agent?: string; active: boolean; mirrorKey: string; draft: string; hold: boolean; paused: boolean;
  /** Where the draft can be written into the box (Agent to TUI); absent when the draft is not exactly the text the agent would get, or no guarded write exists. */
  writer?: BoxWriter;
  /** Puts the text into the composer, caret where the terminal's caret was (else at its end). */ adopt: (text: string, caret?: number) => void;
}): MirrorNote | undefined {
  // `taken` is the text last put into the composer, and `skipped` that the box held other text than a draft typed here.
  const [state, setState] = useState<{key: string; taken?: string; skipped?: true}>({key: mirrorKey});
  const writing = useRef(false);
  /** The draft last written (or refused): one try for each text, so a refusal is not repeated until the person types on. */
  const tried = useRef<{key: string; draft: string} | undefined>(undefined);
  const [written, setWritten] = useState(0);
  const latest = useRef({draft, hold, paused, adopt, mirrorKey});
  latest.current = {draft, hold, paused, adopt, mirrorKey};
  const read = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!screen?.readRows || !agent || !active) {read.current = undefined; return;}
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false;
    read.current = () => {
      timer = undefined;
      const now = latest.current;
      if (gone || now.hold || now.paused || writing.current) return;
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
  const writerNow = useRef(writer);
  writerNow.current = writer;
  const writable = !!writer && !!screen?.readRows && !!agent && active && !hold && !paused;
  // Agent to TUI: text typed here since the last sync goes into the box once it has settled.
  useEffect(() => {
    if (!writable || draft === (synced.get(mirrorKey) ?? '') || (tried.current?.key === mirrorKey && tried.current.draft === draft)) return;
    const timer = setTimeout(() => {
      const writerForKey = writerNow.current;
      if (!writerForKey || writing.current) return;
      writing.current = true;
      tried.current = {key: mirrorKey, draft};
      const read = () => {const {length, rows} = screen!.viewport(); return liftInputBox(agent!, screen!.readRows!(length - rows, rows));};
      void replaceBox({read, writer: writerForKey, text: draft, last: synced.get(mirrorKey) ?? '', emptied: () => synced.set(mirrorKey, '')})
        .catch(() => 'failed' as const).then(outcome => {
          writing.current = false;
          // A box that cannot be lifted (no agent screen there yet) is not "other text in the box": no note.
          const skipped = outcome === 'skipped' || outcome === 'failed' || undefined;
          if (outcome === 'synced') synced.set(mirrorKey, draft);
          setState(previous => previous.key === mirrorKey && previous.skipped === skipped ? previous : {key: mirrorKey, taken: undefined, skipped});
          setWritten(count => count + 1);
        });
    }, writeDelayMs);
    return () => clearTimeout(timer);
  }, [writable, draft, mirrorKey, written, screen, agent]);
  // A composition or a dialog that ends reads the box again.
  useEffect(() => {if (!hold && !paused) read.current?.();}, [hold, paused]);
  if (state.key !== mirrorKey) return undefined;
  // The line about text taken goes once the person edits it.
  return state.skipped ? 'skipped' : state.taken !== undefined && draft === state.taken ? 'synced' : undefined;
}
