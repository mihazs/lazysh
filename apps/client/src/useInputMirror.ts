import {useEffect, useRef, useState} from 'react';
import {claudeBoxViewport,readScreenBox, type InputBox} from './agentInputLift';
import type {ScreenSource} from './AgentPickerDock';

/** What each conversation's composer and the agent's input box last agreed on, as text: it outlives the composer, as its draft does. */
const synced = new Map<string, {text: string; sent?: string}>();
const attempted = new Set<string>();
/** Risk indicator only, never authority to submit the box. */
export const mirrorMayContainDraft = (key: string) => attempted.has(key);
export const markMirrorDraftRisk = (key:string) => {attempted.add(key);};
/** Until the pane redraws, it can still show either the previous editor contents or what was sent. */
/** The text the composer and the box last agreed on: what the box still holds if nothing was typed there since. */
export const mirroredText = (key: string) => synced.get(key)?.text;
export const settleMirror = (key: string, sent: string) => void synced.set(key, {text: synced.get(key)?.text ?? '', sent});

/** How the composer text goes into the agent's own input box, without Enter: the text is pasted, after the box was emptied (guarded Ctrl+U, caret to the end of its line first when `end`) unless it only grows. */
export type BoxWriter = Readonly<{clear: (lines: number, end?: true) => Promise<boolean>; insert: (text: string) => Promise<boolean>}>;
/** The composer text settles this long before it is written into the box (the Both layout shows the terminal beside it). */
export const writeDelayMs = 600;
/** A write the host failed is tried again this long after, up to `maxRetries` times. */
export const retryDelayMs = 1500;
const maxRetries = 2;
type Wait = (ms: number) => Promise<void>;
/** Reads the box until `done` holds for it (the pane draws a moment after the keys), or about 1.2 s pass. */
const until = async (read: () => InputBox, wait: Wait, done: (box: InputBox) => boolean) => {
  for (let attempt = 0; attempt < 8; attempt++) {await wait(150); if (done(read())) return true;}
  return false;
};
const textOf = (box: InputBox) => box.kind === 'text' ? box.text : '';
/** Whether a box that reads `read` may hold `text`: the screen shows no blank at the end of a row, and some readers drop the blank rows at the end. */
export const boxShows = (read: string, text: string) => {
  if (read === text) return true;
  const rows = read.split('\n'), lines = text.split('\n');
  return rows.length <= lines.length && lines.every((line, index) => line.trimEnd() === (rows[index] ?? ''));
};
export type WriteOutcome = 'synced' | 'skipped' | 'stuck' | 'failed' | 'unreadable' | 'unverified';
/** The most clear rounds (Ctrl+E, then Ctrl+U for each line and break) one write makes: each one removes at least a line, and a round that changes nothing is tried once more. */
const clearRounds = 4;
/** Whether the agent shows one paste of `text` as a token (`[Pasted ~3 lines]`, `[Pasted Content 1001 chars]`) that cannot be read back (measured on OpenCode 2.6.7 and Codex 0.180.0). Claude Code is pasted in chunks.
 * Grok Build 1.0.116 makes four lines a token (`[Pasted: 4 lines]`) and draws a tab as spaces, which reads back as other text. */
const collapses=(agent:string|undefined,text:string)=>agent==='OpenCode'&&(text.length>150||text.split('\n').length>2)||agent==='Codex'&&text.length>1000||agent==='Grok Build'&&(text.split('\n').length>3||text.includes('\t'));
// Claude Code 2.1.326 collapses >800 chars or >3 lines. Leave margin, and split inside text, never at a newline or trailing blank.
const claudeNeedsChunks=(text:string)=>text.length>650||text.split('\n').length>3;
function claudeChunks(text:string):string[]|undefined {
  if(!claudeNeedsChunks(text))return [text];
  // shortcut: plain pane rows cannot verify a long draft with wide characters or ambiguous whitespace.
  if(!/^[ -ɏ\n]+$/.test(text)||text.trim()!==text||/ $/m.test(text))return undefined;
  const parts:string[]=[];
  for(let start=0;start<text.length;){
    let end=Math.min(start+650,text.length),breaks=0;
    for(let at=start;at<end;at++)if(text[at]==='\n'&&++breaks===3){end=at;break;}
    if(end<text.length)while(end>start&&(/\s/.test(text[end])||/\s/.test(text[end-1])))end--;
    if(end===start)return undefined;
    parts.push(text.slice(start,end));start=end;
  }
  return parts;
}

// Conservative capacity estimate; every actual prefix must still read back exactly.
function claudeFits(text:string,viewport:{columns:number;rows:number}):boolean {
  const width=viewport.columns-4;
  let rows=0;
  if(width<2)return false;
  for(const line of text.split('\n')){
    let used=0;rows++;
    for(const word of line.split(' ')){
      if(word.length>=width)return false;
      const next=used+1+word.length;
      if(next>=width){rows++;used=word.length;}else used=next;
    }
  }
  return rows<=viewport.rows;
}

/** Makes the agent's input box hold `text` (Agent to TUI). Fails closed: a box that cannot be lifted, that shows a recalled history entry, or that holds text
 * typed there since the last sync (`last`), is left as it is; a box that does not empty after the clear rounds is not written to. Nothing is submitted.
 * A paste the agent would collapse is not made: the box is emptied of the earlier text and the draft stays in the composer (`unverified`), so Send goes as for an unmirrored draft.
 * Text the box already holds, with the caret at its end, is not cleared: only what the composer added is pasted and the box is read back (a mismatch clears and pastes the whole text).
 * Every clear round starts with Ctrl+E (the caret to the end of its line, so the text after it is not left) and is read back: the text that is left is cleared again, as many rounds as it takes.
 * Text that two rounds do not move, or that is not a part of what was cleared and stays, is the agent's own suggestion drawn back into the emptied box (Claude Code does,
 * and a screen with no faint cells reads it as text): it is typed over by the paste, and the paste is read back. `onBox` is told what the box holds after each round, so the caller's record never differs from it.
 * shortcut: a box that swallows the keys looks the same as a suggestion; the read back after the paste then says `stuck`, with the pasted text mixed into it. */
export async function replaceBox({read, writer, text, last, agent, viewport, current=()=>true, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), onBox}: {
  read: () => InputBox; writer: BoxWriter; text: string; last: string; agent?:string; viewport?:{columns:number;rows:number}; current?:()=>boolean; wait?: Wait; onBox?: (text: string) => void;
}): Promise<WriteOutcome> {
  let box = read();
  if (box.kind === 'unknown' || box.kind === 'text' && box.history) return 'unreadable';
  // A reading that may be the text last written is taken as it, so the blanks the screen cannot show are not lost.
  const held = (now: InputBox) => boxShows(textOf(now), last) ? last : textOf(now);
  let shown = held(box);
  if (shown === text) return 'synced';
  if (shown !== last) return 'skipped';
  const claude=agent==='Claude Code', full=claude?claudeChunks(text):[text];
  if(!full||(claude&&full.length>1&&viewport&&!claudeFits(text,viewport)))return 'unverified';
  const chunked=full.length>1;
  if(chunked&&box.kind==='text'&&box.caret===undefined)return 'unverified';
  const pasteChunks=async(prefix:string,parts:readonly string[]):Promise<WriteOutcome>=>{
    const exact=(now:InputBox)=>now.kind==='text'&&!now.history&&boxShows(now.text,prefix)&&now.caret===now.text.length;
    for(const [index,part] of parts.entries()){
      if(!current())return 'skipped';
      if((index>0||!!prefix)&&!exact(read()))return 'unverified';
      if(!await writer.insert(part))return 'failed';
      prefix+=part;
      if(!await until(read,wait,exact))return 'unverified';
      onBox?.(prefix);
    }
    return 'synced';
  };
  const atEnd = box.kind === 'text' && (box.caret === undefined || box.caret >= box.text.length);
  const suffix=text.slice(shown.length);
  // Grok Build takes the whole text every time: only the paste below is read back and undone.
  if (shown && atEnd && agent!=='Grok Build' && text.startsWith(shown) && !collapses(agent,suffix) && (!claude||!suffix.startsWith('\n'))) {
    if(claude&&(chunked||claudeNeedsChunks(suffix))){
      const chunks=claudeChunks(suffix);
      if(chunks)return pasteChunks(shown,chunks);
      // A suffix starting in whitespace may be valid as part of the whole draft.
    } else {
      if (!await writer.insert(suffix)) return 'failed';
      if (await until(read, wait, now => boxShows(textOf(now), text))) return 'synced';
      // The box is not what was pasted: whatever it holds now is cleared and the whole text pasted, unless it was typed in.
      box = read();
      if (box.kind === 'unknown' || box.kind === 'text' && box.history) return 'unreadable';
      shown = held(box);
      if (shown === text) return 'synced';
      if (!shown.startsWith(last) || !text.startsWith(shown)) return 'skipped';
      onBox?.(shown);
    }
  }
  let inert = false;
  for (let round = 0, unmoved = 0; shown; round++) {
    if (round === clearRounds) return 'stuck';
    if(chunked&&!current())return 'skipped';
    if (!await writer.clear(shown.split('\n').length, true)) return 'failed';
    if (await until(read, wait, now => now.kind === 'empty')) {onBox?.(''); break;}
    // What is left: text a caret that was not at the end, or a box taller than the rows cleared, left behind (a part of what was shown, cleared once more), or text that came
    // back whole (a suggestion): either way the same text after another round is text the keys do not move.
    box = read();
    const left = textOf(box);
    if (box.kind !== 'text' || box.history || !left) return 'stuck';
    unmoved = left === shown ? unmoved + 1 : shown.includes(left) ? 0 : 1;
    if (unmoved === 2) {inert = true; break;}
    shown = left;
    onBox?.(left);
  }
  if (!text) return 'synced';
  if(chunked)return pasteChunks('',full);
  if(collapses(agent,text))return 'unverified';
  if (!await writer.insert(text)) return 'failed';
  // Grok Build's box is not read once it scrolls, fills a wrapped row or draws a command's argument hint, and Send takes a draft back only from a box it reads.
  if (agent==='Grok Build' && !await until(read, wait, now => now.kind === 'text') && read().kind === 'unknown')
    return await writer.clear(text.split('\n').length, true) && await until(read, wait, now => now.kind === 'empty') ? 'unverified' : 'stuck';
  return !inert || await until(read, wait, now => boxShows(textOf(now), text)) ? 'synced' : 'stuck';
}

/** Takes the mirrored draft back out of the box, only while the box holds exactly it, so an ordinary Send cannot double it. True once the box reads empty. */
export async function takeBackMirror(key: string, {draft, ...box}: {read: () => InputBox; writer: BoxWriter; draft: string; agent?: string}): Promise<boolean> {
  const outcome = await replaceBox({...box, text: '', last: draft, onBox: text => void synced.set(key, {text})});
  if (outcome !== 'synced' || box.read().kind !== 'empty') return false;
  synced.set(key, {text: ''});
  attempted.delete(key);
  return true;
}

/** What the line under the field says: text taken, a write running, or why one did not happen (`other` text in the box, the terminal `failed` to take it, the box would not empty). */
export type MirrorNote = 'synced' | 'syncing' | 'other' | 'failed' | 'stuck' | 'unverified' | 'clipped';
/** One reading of the agent's input box against the composer draft and the text both last held. A screen reading can lag or be partial, so
 * an empty one never replaces a draft. A draft unchanged since the last sync takes other box text, but never while the person is in the
 * composer (`typing`), and not a part of the draft (a partial reading) unless the view just `appeared`. `unknown` changes nothing. */
export function mirrorStep(box: InputBox, draft: string, last: string, {typing = false, appeared = false} = {}): {set?: string; caret?: number; last: string; skipped?: true} | undefined {
  if (box.kind === 'unknown') return undefined;
  const text = box.kind === 'text' ? box.text : '';
  // `last` first: a blank deleted in the composer is still in the box, and is written out of it.
  if (boxShows(text, last)) return {last};
  if (boxShows(text, draft)) return {last: text};
  if (draft === '' || draft === last && text !== '' && !typing && (appeared || !draft.includes(text))) return {set: text, caret: box.kind === 'text' ? box.caret : undefined, last: text};
  return {last, skipped: true};
}

/** Takes the text of the agent's own input box into the composer while the Agent view is shown (TUI to Agent): read when the view appears,
 * which is the switch from the terminal, and again about 150 ms after output. `hold` (a dialog, a send in flight) and `paused` (an IME
 * composition) read nothing, and a pause that ends reads again. The caret lands where the terminal cursor was in the box, else at the end of the text taken. */
export function useInputMirror({screen, agent, active: shown, mirrorKey, draft, hold, paused, typing, adopt, writer, readClipped, sent = false}: {
  screen?: ScreenSource; agent?: string; active: boolean; mirrorKey: string; draft: string; hold: boolean; paused: boolean;
  /** The conversation took exactly this draft as a prompt since it was written: with the box empty, it was entered in the terminal. */
  sent?: boolean;
  /** Where the draft can be written into the box (Agent to TUI); absent when the draft is not exactly the text the agent would get, or no guarded write exists. */
  writer?: BoxWriter;
  /** Reads the whole draft of a clipped Claude editor through the host; absent where it cannot. */
  readClipped?: (seen: readonly string[]) => Promise<string | undefined>;
  /** Whether the person is in the composer now. */ typing?: () => boolean;
  /** Puts the text into the composer, caret where the terminal's caret was (else at its end). */ adopt: (text: string, caret?: number) => void;
}): {note: MirrorNote; retry?: () => void; /** The view was left with a write still to make: the guarded input stays bound until it ends. */ leaving?: true} | undefined {
  // `taken` is the text last put into the composer, `problem` why the box does not hold the draft, `syncing` that a write is running.
  const [state, setState] = useState<{key: string; taken?: string; problem?: 'other' | 'failed' | 'stuck' | 'unverified' | 'clipped'; syncing?: true}>({key: mirrorKey});
  const retrying = useRef(false);
  const writing = useRef(false);
  /** The draft last written (or refused): one try for each text, so a refusal is not repeated until the person types on. A write the host failed
   * (`retries` so far) is the exception: it is tried again after a pause, up to `maxRetries` times, before the note says so. */
  const tried = useRef<{key: string; draft: string; retries: number} | undefined>(undefined);
  const again = useRef(false);
  const wasClipped = useRef(false);
  const [written, setWritten] = useState(0);
  const latest = useRef({draft, hold, paused, typing, adopt, mirrorKey,screen,sent});
  latest.current = {draft, hold, paused, typing, adopt, mirrorKey,screen,sent};
  const read = useRef<(() => void) | undefined>(undefined);
  const reader = useRef(readClipped);
  reader.current = readClipped;
  // Leaving the view drops no write: one still settling runs at once, and one running is not cut off between its clear and its paste.
  const untried = tried.current?.key !== mirrorKey || tried.current.draft !== draft || again.current;
  const unwritten = !!writer && !hold && !paused && untried && synced.get(mirrorKey)?.sent === undefined && draft !== (synced.get(mirrorKey)?.text ?? '');
  const leaving = !shown && !!screen?.readRows && !!agent && (writing.current || unwritten);
  const active = shown || leaving;
  useEffect(() => {
    if (!screen?.readRows || !agent || !active) {read.current = undefined; return;}
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false, appeared = true, unread = true;
    read.current = () => {
      timer = undefined;
      const now = latest.current;
      if (gone || now.hold || now.paused || writing.current) return;
      const reading = readScreenBox(screen, agent), box = reading.box;
      // A clipped Claude editor hides rows, and the host reads it whole by moving its caret: only for an empty composer, and only as the first
      // thing this appearance reads, so the caret never moves later, under someone typing in the terminal. A refused read is not repeated.
      const clipped = !!reading.clipped;
      if (unread && (reading.clipped ? !!reader.current : box.kind !== 'unknown')) {
        unread = false;
        if (reading.clipped && now.draft === '') void reader.current!(reading.clipped).then(text => {
          const after = latest.current;
          if (!text || gone || after.mirrorKey !== now.mirrorKey || after.draft !== '') return;
          synced.set(now.mirrorKey, {text});
          attempted.add(now.mirrorKey);
          after.adopt(text);
        });
      }
      setState(previous => previous.key !== now.mirrorKey ? clipped ? {key: now.mirrorKey, problem: 'clipped'} : previous
        : (previous.problem === 'clipped') === clipped ? previous : {key: previous.key, taken: previous.taken, problem: clipped ? 'clipped' : undefined});
      if (reading.clipped) {wasClipped.current = true; return;}
      // Once whole again, the draft refused while it was clipped gets its one write.
      if (wasClipped.current) {wasClipped.current = false; tried.current = undefined; setWritten(count => count + 1);}
      if (box.kind==='empty') attempted.delete(now.mirrorKey);
      else if (box.kind==='text') attempted.add(now.mirrorKey);
      const previous = synced.get(now.mirrorKey);
      if (previous?.sent !== undefined) {
        if (box.kind === 'unknown' || (box.kind === 'text' && (boxShows(box.text, previous.text) || boxShows(box.text, previous.sent)))) return;
        setWritten(count => count + 1);
      }
      // Entered in the terminal: what both held is in the conversation now, so the draft goes as after a Send.
      if (now.sent && box.kind === 'empty' && previous?.sent === undefined && previous?.text === now.draft) {
        synced.set(now.mirrorKey, {text: ''});
        now.adopt('');
        setState({key: now.mirrorKey});
        return;
      }
      const step = mirrorStep(box, now.draft, previous?.sent === undefined ? previous?.text ?? '' : '', {typing: now.typing?.(), appeared});
      if (!step) return;
      appeared = false;
      synced.set(now.mirrorKey, {text: step.last});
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
    const triedNow = tried.current?.key === mirrorKey && tried.current.draft === draft ? tried.current : undefined;
    const redo = again.current && !!triedNow;
    const delay = retrying.current ? 0 : redo ? retryDelayMs : leaving ? 0 : writeDelayMs;
    retrying.current = false;
    const previous = synced.get(mirrorKey);
    if (!writable || previous?.sent !== undefined || draft === (previous?.text ?? '') || triedNow && !redo) return;
    const timer = setTimeout(() => {
      const writerForKey = writerNow.current;
      if (!writerForKey || writing.current || synced.get(mirrorKey)?.sent !== undefined) return;
      writing.current = true;
      again.current = false;
      const retries = tried.current?.key === mirrorKey && tried.current.draft === draft ? tried.current.retries : 0;
      tried.current = {key: mirrorKey, draft, retries};
      setState(previous => ({key: mirrorKey, taken: previous.key === mirrorKey ? previous.taken : undefined, syncing: true}));
      const read = () => readScreenBox(screen!, agent!).box;
      // What the box holds after the write, as the clear rounds left it: the record of the last sync never differs from it.
      let boxText = synced.get(mirrorKey)?.text ?? '';
      const onBox = (text: string) => {
        boxText = text;
        if (synced.get(mirrorKey)?.sent === undefined) synced.set(mirrorKey, {text});
      };
      const writer: BoxWriter = {
        clear:(lines,end)=>{attempted.add(mirrorKey);return writerForKey.clear(lines,end);},
        insert:text=>{attempted.add(mirrorKey);return writerForKey.insert(text);},
      };
      void replaceBox({read, writer, text: draft, last: boxText, agent,viewport:agent==='Claude Code'?claudeBoxViewport(screen!):undefined,current:()=>latest.current.screen===screen&&latest.current.mirrorKey===mirrorKey&&latest.current.draft===draft&&!latest.current.hold&&!latest.current.paused,onBox})
        .catch(() => 'failed' as const).then(outcome => {
          writing.current = false;
          if (synced.get(mirrorKey)?.sent !== undefined) return;
          // A write the host failed is tried again, a pause apart, before the line says so.
          if (outcome === 'failed' && retries < maxRetries) {
            tried.current = {key: mirrorKey, draft, retries: retries + 1};
            again.current = true;
            setState(previous => ({key: mirrorKey, taken: previous.key === mirrorKey ? previous.taken : undefined, syncing: true}));
            setWritten(count => count + 1);
            return;
          }
          // A box that cannot be lifted (no agent screen there yet, a recalled history entry) is not "other text in the box": no note.
          const problem = outcome === 'unreadable' && readScreenBox(screen!, agent!).clipped ? 'clipped' as const
            : ({skipped: 'other', failed: 'failed', stuck: 'stuck', unverified:'unverified'} as const)[outcome as 'skipped' | 'failed' | 'stuck' | 'unverified'];
          // An emptied draft over a box that shows its agent's suggestion again: the box holds that, and it is not taken as a draft.
          if (outcome === 'synced') synced.set(mirrorKey, {text: draft || boxText});
          setState({key: mirrorKey, problem});
          setWritten(count => count + 1);
        });
    }, delay);
    return () => clearTimeout(timer);
  }, [writable, draft, mirrorKey, written, screen, agent, leaving]);
  // A composition holds a failed write's retry back, so nothing is running and Send must not wait for it (#1840).
  useEffect(() => {
    if (paused && !writing.current) setState(previous => previous.syncing ? {key: previous.key, taken: previous.taken} : previous);
  }, [paused, state.syncing]);
  // A composition or a dialog that ends reads the box again, as does the conversation taking the draft or a host that becomes able to read a clipped one.
  const canReadClipped = !!readClipped;
  useEffect(() => {if (!hold && !paused) read.current?.();}, [hold, paused, sent, canReadClipped]);
  if (leaving) return {note: 'syncing', leaving};
  if (state.key !== mirrorKey) return undefined;
  // Try the write again now, whatever the box holds then: the line goes with the next outcome.
  const retry = () => {tried.current = undefined; retrying.current = true; setState({key: mirrorKey}); setWritten(count => count + 1);};
  if (state.syncing) return {note: 'syncing'};
  if (state.problem) return {note: state.problem, retry};
  // The line about text taken goes once the person edits it.
  return state.taken !== undefined && draft === state.taken ? {note: 'synced'} : undefined;
}
