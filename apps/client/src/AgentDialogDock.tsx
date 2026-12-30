import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Square} from 'lucide-react';
import {publishDocked, requestComposerRefocus, useComposerControl, useDockSlot} from './agentDialogAnswer';
import {formatNumber,t} from './i18n/core';
import {DIALOG_TEXT_BYTES} from './ChatTerminalInput';
import './AgentDialogDock.css';

/** One row the person can choose. Without `onSelect` the row is only shown (a dialog the view cannot answer). */
export type DockOption = Readonly<{label: string; detail?: string; /** The row the terminal highlights. */ current?: boolean; checked?: boolean; disabled?: boolean; onSelect?: () => void}>;
export type DockAction = Readonly<{id: string; label: string; onClick: () => void; tone?: 'primary' | 'quiet'; disabled?: boolean}>;
/** What the dialog dock draws for any dialog of any agent. A dialog is data: the code that reads it from the terminal, the transcript or a host
 * service builds one of these and keeps the answering to itself; the dock owns the place (where the message box is), the layout, the number
 * shortcuts, the free-text row and the way to stop the agent. Another kind of dialog plugs in by building this and rendering `<DialogDock>`. */
export type DockDialog = Readonly<{
  /** Names the dialog while it is open; the message box stays hidden for as long as one dialog with an id is. */ id: string;
  title: string; /** Accessible name of the region, when it is not the title. */ label?: string;
  /** The page of a dialog that has several, shown as "2 of 3". */ progress?: Readonly<{page: number; pages: number}>;
  body?: readonly string[];
  options?: readonly DockOption[];
  /** An update dialog focuses its first safe option when it becomes answerable. */
  focusFirstOption?: boolean;
  /** Options are checkboxes, answered together by an action. */ multiple?: boolean;
  /** The free-text answer ("Other…"); the field belongs to the dialog's page. */ other?: Readonly<{label: string; submit: string; disabled?: boolean; /** A key or code: masked, never autofilled, and dropped from the field once sent. */ secret?: boolean; maxLength?: number; onSubmit: (text: string) => void}>;
  /** Plain lines under the options, `note` a remark about the dialog, `status` progress and `alert` a failure. */ hints?: readonly string[]; note?: string; status?: string; alert?: string;
  actions?: readonly DockAction[];
  /** Content only this dialog has (a confirmation, a screen copy), drawn after the options. */ children?: ReactNode;
  /** Some closed native operations must not expose an unrelated Stop key. */ allowStop?:boolean;
  /** The dialog is the whole content of the view (a fresh agent has no conversation). */ fresh?: boolean;
}>;

const typing = (target: EventTarget | null) => target instanceof Element && !!target.closest('input, textarea, select, [contenteditable="true"]');

/** Puts `children` in the dock of the Agent view `sessionId`, and keeps the message box hidden while `pending`; draws them in place when there is no dock. For a dialog
 * that is not data the dock can draw (a card with its own actions, such as a permission request): it keeps its own markup and still takes the message box's place. */
export function DockPortal({sessionId, id, pending = true, children}: {sessionId?: string; id: string; pending?: boolean; children: ReactNode}) {
  const slot = useDockSlot(sessionId ?? '');
  const docked = !!sessionId && !!slot;
  useEffect(() => {
    if (!docked || !pending) return;
    publishDocked(sessionId, id, true);
    return () => publishDocked(sessionId, id, false);
  }, [docked, pending, sessionId, id]);
  return docked ? createPortal(children, slot) : children;
}

/** Draws a dialog in the dock of the Agent view `sessionId`, where the message box is (the box is hidden while the dialog is up and comes back with its draft).
 * Without a session or a dock, as in a conversation shown on its own, it draws where it is. Number keys choose the first nine rows. */
export default function DialogDock({sessionId, dialog, pending = true}: {sessionId?: string; dialog: DockDialog; pending?: boolean}) {
  const slot = useDockSlot(sessionId ?? '');
  const docked = pending && !!sessionId && !!slot;
  const {id, options = []} = dialog;
  const name = useId();
  const section = useRef<HTMLElement>(null);
  // The message box is about to be hidden: a keyboard that was in it continues in the dialog, and a soft keyboard closes.
  const firstReady = dialog.focusFirstOption && !!options[0]?.onSelect && !options[0].disabled;
  useEffect(() => {
    if (firstReady) {section.current?.querySelector<HTMLButtonElement>('.agent-dialog-options button:not(:disabled)')?.focus({preventScroll: true}); return;}
    const active = document.activeElement;
    if (docked && (!active || active === document.body || active.closest('.agent-composer'))) section.current?.focus({preventScroll: true});
  }, [docked, id, firstReady]);
  // A soft keyboard opens after the field takes focus and shrinks the dock, which scrolls: the field being typed in is brought back into it.
  useEffect(() => {
    const dock = docked ? section.current?.parentElement : undefined;
    if (!dock || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {if (typing(document.activeElement) && section.current?.contains(document.activeElement)) document.activeElement?.scrollIntoView?.({block: 'nearest'});});
    observer.observe(dock);
    return () => observer.disconnect();
  }, [docked, id]);
  const digit = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || typing(event.target)) return;
    const option = /^[1-9]$/.test(event.key) ? options[Number(event.key) - 1] : undefined;
    if (option?.onSelect && !option.disabled) {event.preventDefault(); option.onSelect();}
  };
  const latest = useRef(digit);
  latest.current = digit;
  useEffect(() => {
    const key = (event: KeyboardEvent) => latest.current(event);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const control = useComposerControl(sessionId ?? '');
  const [armed, setArmed] = useState(false);
  useEffect(() => {if (!armed) return; const timer = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(timer);}, [armed]);
  const [text, setText] = useState('');
  useEffect(() => setText(''), [id]);
  const {other} = dialog;
  const answer = text.trim();
  const tooLong = !!other && (answer.length > DIALOG_TEXT_BYTES || new TextEncoder().encode(answer).length > DIALOG_TEXT_BYTES);
  const canSubmit = !!other && !other.disabled && !!answer && !tooLong;
  const answerable = options.some(option => option.onSelect);
  const card = <section ref={section} tabIndex={-1} className="agent-dialog" aria-label={dialog.label ?? dialog.title} aria-labelledby={dialog.label ? undefined : name}
    data-fresh={dialog.fresh || undefined} data-readonly={!answerable || undefined}>
    <header className="agent-dialog-head">
      <h4 id={name}>{dialog.title}</h4>
      {dialog.progress && <p className="agent-dialog-progress" role="status">{t('agentDialogProgress', {n: dialog.progress.page, m: dialog.progress.pages})}</p>}
    </header>
    <div className="agent-dialog-scroll">
      {dialog.body && dialog.body.length > 0 && <div className="agent-dialog-body">{dialog.body.map((line, index) => <p key={index}>{line}</p>)}</div>}
      {options.length > 0 && <ol className="agent-dialog-options">{options.map((option, index) => {
        const row = <>
          <span className="agent-dialog-text"><strong>{option.label}</strong>{option.detail && <small>{option.detail}</small>}</span>
        </>;
        const current = option.current || undefined;
        return <li key={index} data-checked={option.checked || undefined}>
          {!option.onSelect ? <p className="agent-dialog-row" aria-current={current}>{row}</p>
            : dialog.multiple ? <label className="agent-dialog-row" aria-current={current}><input type="checkbox" aria-label={option.label} aria-keyshortcuts={index < 9 ? String(index + 1) : undefined} disabled={option.disabled} checked={!!option.checked} onChange={option.onSelect}/>{row}</label>
            : <button type="button" className="agent-dialog-row" aria-current={current} aria-label={option.label} aria-keyshortcuts={index < 9 ? String(index + 1) : undefined} disabled={option.disabled} onClick={option.onSelect}>{row}</button>}
        </li>;
      })}</ol>}
      {other && <>
        <form className="agent-dialog-other" onSubmit={event => {
          event.preventDefault();
          if (!canSubmit) return;
          if (docked && section.current?.contains(document.activeElement)) requestComposerRefocus(sessionId);
          other.onSubmit(answer);
          if (other.secret) setText('');
        }}>
          <input type={other.secret ? 'password' : 'text'} maxLength={other.maxLength} autoComplete={other.secret ? 'off' : undefined} aria-label={other.label} placeholder={t('agentDialogOtherPlaceholder')} disabled={other.disabled} value={text}
            aria-invalid={tooLong || undefined} aria-describedby={tooLong ? `${name}-answer-length` : undefined} onChange={event => setText(event.target.value)}
            onFocus={event => event.currentTarget.scrollIntoView?.({block: 'nearest'})}/>
          <button type="submit" disabled={!canSubmit}>{other.submit}</button>
        </form>
        {tooLong && <p className="agent-dialog-note" id={`${name}-answer-length`} role="status">{t('agentDialogAnswerTooLong', {limit: formatNumber(DIALOG_TEXT_BYTES)})}</p>}
      </>}
      {dialog.children}
    </div>
    {dialog.hints?.map((hint, index) => <p key={index} className="agent-dialog-note">{hint}</p>)}
    {dialog.note && <p className="agent-dialog-note" role="note">{dialog.note}</p>}
    {dialog.status && <p className="agent-dialog-note" role="status">{dialog.status}</p>}
    {dialog.alert && <p className="agent-dialog-note" role="alert">{dialog.alert}</p>}
    <footer className="agent-dialog-actions">
      {dialog.actions?.map(action => <button key={action.id} type="button" className={action.tone === 'primary' ? 'primary-button' : undefined} disabled={action.disabled} onClick={action.onClick}>{action.label}</button>)}
      {/* A turn can keep running behind a dialog, so the way to interrupt it stays, as on the message box it replaces. */}
      {docked && !dialog.fresh && dialog.allowStop!==false && control?.ready && <button type="button" className="agent-dialog-stop" data-armed={armed || undefined} disabled={control.busy}
        onClick={() => {if (armed) {setArmed(false); control.stop();} else setArmed(true);}}><Square size={16} aria-hidden="true"/>{t(armed ? 'agentComposerStopConfirm' : 'chatTerminalStop')}</button>}
    </footer>
  </section>;
  return <DockPortal sessionId={sessionId} id={id} pending={pending}>{card}</DockPortal>;
}
