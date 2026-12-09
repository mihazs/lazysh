import {useEffect, useRef, useState} from 'react';
import {readScreenBox, type InputBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** What each conversation's composer and the agent's input box last agreed on, as text: it outlives the composer, as its draft does. */
const synced = new Map<string, string>();
/** The composer sent `text`: the box still showing it for a moment is not something to take back. */
export const settleMirror = (key: string, text: string) => void synced.set(key, text);

/** How the composer text goes into the agent's own input box, without Enter: the text is pasted, after the box was emptied (guarded Ctrl+U, caret to the end of its line first when `end`) unless it only grows. */
export type BoxWriter = Readonly<{clear: (lines: number, end?: true) => Promise<boolean>; insert: (text: string) => Promise<boolean>}>;
/** The composer text settles this long before it is written into the box (the Both layout shows the terminal beside it). */
export const writeDelayMs = 600;
type Wait = (ms: number) => Promise<void>;
/** Reads the box until `done` holds for it (the pane draws a moment after the keys), or about 1.2 s pass. */
const until = async (read: () => InputBox, wait: Wait, done: (box: InputBox) => boolean) => {
  for (let attempt = 0; attempt < 8; attempt++) {await wait(150); if (done(read())) return true;}
  return false;
};
const textOf = (box: InputBox) => box.kind === 'text' ? box.text : '';
export type WriteOutcome = 'synced' | 'skipped' | 'stuck' | 'failed' | 'unreadable';
/** Makes the agent's input box hold `text` (Agent to TUI). Fails closed: a box that cannot be lifted, that shows a recalled history entry, or that holds text
 * typed there since the last sync (`last`), is left as it is; a box that does not empty after the clear is not written to. Nothing is submitted.
 * Text the box already holds, with the caret at its end, is not cleared: only what the composer added is pasted and the box is read back (a mismatch clears and pastes the whole text).
 * shortcut: a caret in the middle of a multi-line box is cleared line by line (Ctrl+E moves within its line only), twice at most, then `stuck`. */
export async function replaceBox({read, writer, text, last, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), emptied: onEmptied}: {
  read: () => InputBox; writer: BoxWriter; text: string; last: string; wait?: Wait; emptied?: () => void;
}): Promise<WriteOutcome> {
  let box = read();
  if (box.kind === 'unknown' || box.kind === 'text' && box.history) return 'unreadable';
  let shown = textOf(box);
  if (shown === text) return 'synced';
  if (shown !== last) return 'skipped';
  const atEnd = box.kind === 'text' && (box.caret === undefined || box.caret >= shown.length);
  if (shown && atEnd && text.startsWith(shown)) {
    if (!await writer.insert(text.slice(shown.length))) return 'failed';
    if (await until(read, wait, now => textOf(now) === text)) return 'synced';
    // The box is not what was pasted: whatever it holds now is cleared and the whole text pasted, unless it was typed in.
    box = read();
    if (box.kind === 'unknown' || box.kind === 'text' && box.history) return 'unreadable';
    shown = textOf(box);
    if (shown === text) return 'synced';
    if (!shown.startsWith(last) || !text.startsWith(shown)) return 'skipped';
  }
  for (let attempt = 0; shown; attempt++) {
    const middle = box.kind === 'text' && box.caret !== undefined && box.caret < shown.length;
    if (!await writer.clear(shown.split('\n').length, middle || attempt ? true : undefined)) return 'failed';
    if (await until(read, wait, now => now.kind === 'empty')) break;
    // Text left behind by a caret that was not at the end: once more for what is left, never for text that is not a part of the box.
    box = read();
    const left = textOf(box);
    if (attempt || box.kind !== 'text' || box.history || !left || left.length >= shown.length || !shown.includes(left)) return 'stuck';
    shown = left;
  }
  if (last) onEmptied?.();
  return !text || await writer.insert(text) ? 'synced' : 'failed';
}

/** What the line under the field says: text taken, a write running, or why one did not happen (`other` text in the box, the terminal `failed` to take it, the box would not empty). */
export type MirrorNote = 'synced' | 'syncing' | 'other' | 'failed' | 'stuck';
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
}): {note: MirrorNote; retry?: () => void} | undefined {
  // `taken` is the text last put into the composer, `problem` why the box does not hold the draft, `syncing` that a write is running.
  const [state, setState] = useState<{key: string; taken?: string; problem?: 'other' | 'failed' | 'stuck'; syncing?: true}>({key: mirrorKey});
  const retrying = useRef(false);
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
      const step = mirrorStep(readScreenBox(screen, agent).box, now.draft, synced.get(now.mirrorKey) ?? '');
      if (!step) return;
      synced.set(now.mirrorKey, step.last);
      if (step.set !== undefined) now.adopt(step.set, step.caret);
      setState(previous => {
        const taken = step.set ? step.set : previous.key === now.mirrorKey ? previous.taken : undefined;
        // A refused or stuck write stays on the line until the box and the draft agree again, or Retry.
        const agreed = step.set !== undefined || step.last === now.draft;
        const problem = step.skipped ? 'other' as const : agreed || previous.key !== now.mirrorKey ? undefined : previous.problem;
        return previous.key === now.mirrorKey && previous.taken === taken && previous.problem === problem && !previous.syncing ? previous : {key: now.mirrorKey, taken, problem};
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
    const delay = retrying.current ? 0 : writeDelayMs;
    retrying.current = false;
    if (!writable || draft === (synced.get(mirrorKey) ?? '') || (tried.current?.key === mirrorKey && tried.current.draft === draft)) return;
    const timer = setTimeout(() => {
      const writerForKey = writerNow.current;
      if (!writerForKey || writing.current) return;
      writing.current = true;
      tried.current = {key: mirrorKey, draft};
      setState(previous => ({key: mirrorKey, taken: previous.key === mirrorKey ? previous.taken : undefined, syncing: true}));
      const read = () => readScreenBox(screen!, agent!).box;
      void replaceBox({read, writer: writerForKey, text: draft, last: synced.get(mirrorKey) ?? '', emptied: () => synced.set(mirrorKey, '')})
        .catch(() => 'failed' as const).then(outcome => {
          writing.current = false;
          // A box that cannot be lifted (no agent screen there yet, a recalled history entry) is not "other text in the box": no note.
          const problem = ({skipped: 'other', failed: 'failed', stuck: 'stuck'} as const)[outcome as 'skipped' | 'failed' | 'stuck'];
          if (outcome === 'synced') synced.set(mirrorKey, draft);
          setState({key: mirrorKey, problem});
          setWritten(count => count + 1);
        });
    }, delay);
    return () => clearTimeout(timer);
  }, [writable, draft, mirrorKey, written, screen, agent]);
  // A composition or a dialog that ends reads the box again.
  useEffect(() => {if (!hold && !paused) read.current?.();}, [hold, paused]);
  if (state.key !== mirrorKey) return undefined;
  // Try the write again now, whatever the box holds then: the line goes with the next outcome.
  const retry = () => {tried.current = undefined; retrying.current = true; setState({key: mirrorKey}); setWritten(count => count + 1);};
  if (state.syncing) return {note: 'syncing'};
  if (state.problem) return {note: state.problem, retry};
  // The line about text taken goes once the person edits it.
  return state.taken !== undefined && draft === state.taken ? {note: 'synced'} : undefined;
}
