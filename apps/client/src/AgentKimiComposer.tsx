import {useState} from 'react';
import {SendHorizontal} from 'lucide-react';
import './AgentComposer.css';
import {useDocked, useRewindAnswerer} from './agentDialogAnswer';
import {readKimiBox} from './agentDialogLiftKimi';
import {sendKimiDraft, type KimiSend} from './agentKimiSend';
import {useScreenValue} from './usePromptSuggestion';
import type {ScreenSource} from './AgentPickerDock';
import {t, useUi} from './i18n/core';

const rowsOf = (screen: ScreenSource) => {
  const {length, rows} = screen.viewport();
  return screen.readRows?.(length - rows, rows) ?? [];
};
const draftOf = (screen: ScreenSource) => readKimiBox(rowsOf(screen))?.text;
/** The field is as tall as its text, up to the composer's limit (CSS). */
const grow = (field: HTMLTextAreaElement | null) => {
  if (field) {field.style.height = 'auto'; field.style.height = `${field.scrollHeight}px`;}
};
const notes = {changed: 'agentKimiDraftChanged', terminal: 'agentKimiDraftInTerminal', refused: 'agentKimiDraftNotSent', screen: 'agentKimiDraftNotSent'} as const;

/** Kimi Code's records have no composer: a draft in its own input box, such as the prompt a rewind puts back, is edited and sent from here.
 * Nothing is written into the box before Send, and it goes through the rewind's guard: an idle agent in the same pane. */
export default function AgentKimiComposer({sessionId, shown, paneId, screen, onRefused}: {sessionId: string; shown: boolean; paneId: string; screen: ScreenSource; /** A refused key can retire the hidden input, which has no Reconnect of its own. */onRefused: () => void}) {
  useUi();
  const answer = useRewindAnswerer(sessionId), docked = useDocked(sessionId);
  const box = useScreenValue(screen, paneId, draftOf);
  // Until the person types, the field follows the box; `from` is what the box held when they did.
  const [edit, setEdit] = useState<{from: string; text: string}>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Exclude<KimiSend, 'sent'>>();
  const text = edit?.text ?? box ?? '';
  // Hidden, not unmounted: an unsent edit survives a recheck of the pane.
  if (!shown || docked || !edit && !box) return null;
  const send = async () => {
    if (!answer) return;
    setBusy(true); setNote(undefined);
    const read = async () => {await screen.readAgain?.(); return rowsOf(screen);};
    const outcome = await sendKimiDraft({read, answer}, edit?.from ?? box ?? '', text);
    // A draft that did not go stays here, over whatever the box holds now.
    if (outcome === 'sent') setEdit(undefined);
    else {setEdit({from: draftOf(screen) ?? '', text}); setNote(outcome);}
    if (outcome === 'refused') onRefused();
    setBusy(false);
  };
  return <section className="agent-composer" aria-label={t('agentKimiDraft')}>
    <div className="agent-composer-row">
      <div className="agent-composer-field"><textarea aria-label={t('agentKimiDraft')} rows={1} ref={grow} value={text} readOnly={busy}
        onChange={event => {setNote(undefined); setEdit({from: edit?.from ?? box ?? '', text: event.target.value});}}/></div>
      <button type="button" className="agent-composer-send" aria-label={t('chatTerminalSend')} title={t('chatTerminalSend')} disabled={busy || !answer || !text.trim()} onClick={() => void send()}><SendHorizontal size={20} aria-hidden="true"/></button>
    </div>
    {note && <p role="alert" className="agent-composer-note">{t(notes[note])}</p>}
  </section>;
}
