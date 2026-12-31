import {useCallback, useEffect, useRef, useState} from 'react';
import {ShieldAlert, Square} from 'lucide-react';
import type {ReactNode} from 'react';
import {t} from './i18n/core';
import {captureUiError, uiErrorText, type UiErrorCause} from './i18n/localError';
import type {AccessLease, bindProtectedInvoke} from './access';
import './ApprovalPanel.css';

/** What the docks share that answer an agent's requests through a service on the host (OpenCode's background service,
 * Codex's app-server daemon): the list is read every 4 s, a card is held back for 400 ms after it appears or changes,
 * and one answer at a time is sent, after the pane is checked again. */
export function useServiceRequests<L, R extends string>({target, shown, state, access, invoke, read, stillShows, reasons}: {
  /** Names the agent session and pane the requests belong to; nothing is read or sent without it. */
  target: string | undefined; shown: boolean; /** The hook report's state: a change is read at once. */ state?: string;
  access: AccessLease; invoke: ReturnType<typeof bindProtectedInvoke>; read: () => Promise<L | undefined>;
  stillShows: () => Promise<boolean>; reasons: Readonly<Record<R, string>>;
}) {
  const [listing, setListing] = useState<L>();
  const [reason, setReason] = useState<R | ''>('');
  const [error, setError] = useState<UiErrorCause>('');
  const [busy, setBusy] = useState(false);
  const scope = useRef({target, shown});scope.current = {target, shown};
  const reader = useRef(read);reader.current = read;
  const generation = useRef(0);
  const same = (current: string | undefined) => !!current && scope.current.shown && scope.current.target === current;
  const refresh = useCallback(async () => {
    if (!target || !shown || !access.current() || document.visibilityState === 'hidden') return;
    const current = ++generation.current;
    try {
      const next = await reader.current();
      if (current === generation.current && same(target)) setListing(next);
    } catch { if (current === generation.current && same(target)) setListing(undefined); }
  }, [target, shown, access]);
  useEffect(() => { setListing(undefined); setReason(''); setError(''); }, [target]);
  // A new hook report (the agent started waiting, or finished) is read at once, between the regular reads.
  useEffect(() => {
    if (!target || !shown) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => {generation.current++;window.clearInterval(timer);};
  }, [refresh, state]);
  /** True when the host accepted it. */
  async function send(command: string, args: Record<string, unknown>) {
    if (busy || !target) return false;
    setBusy(true);setReason('');setError('');
    try {
      if (!same(target) || !await stillShows() || !same(target)) { setReason('pane' as R); return false; }
      const result = await invoke<{schemaVersion: number; accepted: boolean; reason?: string}>(command, args);
      if (result?.schemaVersion !== 1 || typeof result.accepted !== 'boolean') throw new Error('reply');
      if (!result.accepted) setReason((result.reason !== undefined && result.reason in reasons ? result.reason : 'refused') as R);
      return result.accepted;
    } catch (e) { if (same(target)) setError(captureUiError(e)); return false; }
    finally { setBusy(false);void refresh(); }
  }
  return {listing, reason, error, busy, send};
}

/** True once the person has been shown `content` long enough for a tap to mean it. */
export function useShownLongEnough(content: string) {
  const [ready, setReady] = useState('');
  useEffect(() => { setReady(''); if (!content) return; const timer = window.setTimeout(() => setReady(content), 400); return () => window.clearTimeout(timer); }, [content]);
  return ready === content;
}

export function ServiceNotes({reason, error}: {reason: string; error: UiErrorCause}) {
  return <>
    {reason && <p role="status" className="approval-note">{reason}</p>}
    {error && <p role="alert" className="inline-error">{uiErrorText(error)}</p>}
  </>;
}

/** Stop takes a second press within 4 s, because it interrupts the running turn. */
export function ServiceStop({busy, stop}: {busy: boolean; stop: () => void}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const timer = window.setTimeout(() => setArmed(false), 4000); return () => window.clearTimeout(timer); }, [armed]);
  return <div className="approval-actions">
    <button type="button" className="approval-deny" data-armed={armed || undefined} disabled={busy} onClick={() => { setArmed(!armed); if (armed) stop(); }}><Square size={16} aria-hidden="true" />{t(armed ? 'agentComposerStopConfirm' : 'chatTerminalStop')}</button>
  </div>;
}

export function ServiceCard({id, title, kind, children}: {id: string; title: string; kind: string; children: ReactNode}) {
  return <article className="approval-card" aria-labelledby={id}>
    <header className="approval-identity">
      <span className="approval-mark" aria-hidden="true"><ShieldAlert size={18} /></span>
      <div className="approval-heading"><h4 id={id}>{title}</h4></div>
      <span className="approval-kind">{kind}</span>
    </header>
    {children}
  </article>;
}

type Option = {value: string; label: string; description?: string | null};
export type Field = {key: string; type: 'string' | 'multiselect' | 'boolean' | 'number' | 'integer'; title?: string; description?: string; required?: boolean; custom?: boolean; options?: Option[]};
export function parseField(value: unknown): Field {
  const field = value as Field;
  const options = field?.options;
  if (!field || typeof field.key !== 'string' || !['string', 'multiselect', 'boolean', 'number', 'integer'].includes(field.type)
    || (options !== undefined && (!Array.isArray(options) || options.length > 50 || options.some(option => typeof option?.value !== 'string' || typeof option.label !== 'string')))) throw new Error('field');
  return field;
}

type Value = string | number | boolean | string[];
const filled = (value: Value | undefined) => value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0);
/** One control per field the host listed as answerable; the service checks the choices themselves. */
function FormFields({fields, values, set}: {fields: Field[]; values: Record<string, Value>; set: (key: string, value: Value | undefined) => void}) {
  return <>{fields.map(field => {
    const current = values[field.key];
    const label = field.title ?? field.key;
    const options = field.options ?? [];
    const named = <legend>{label}{field.required && ' *'}</legend>;
    const note = field.description && <p className="approval-hint">{field.description}</p>;
    if (field.type === 'multiselect' || (field.type === 'string' && options.length > 0)) {
      const many = field.type === 'multiselect';
      const chosen = (many ? current ?? [] : current === undefined ? [] : [current]) as string[];
      const pick = (value: string, on: boolean) => set(field.key, many ? (on ? [...chosen, value] : chosen.filter(item => item !== value)) : on ? value : undefined);
      return <fieldset key={field.key} className="opencode-field">{named}{note}
        {options.map(option => <label key={option.value}><input type={many ? 'checkbox' : 'radio'} name={field.key} checked={chosen.includes(option.value)} onChange={event => pick(option.value, event.target.checked)} />{option.label}{option.description && <small> {option.description}</small>}</label>)}
        {field.custom && !many && <label>{t('openCodeOther')}<input type="text" maxLength={4096} value={chosen.length === 1 && !options.some(option => option.value === chosen[0]) ? chosen[0] : ''} onChange={event => set(field.key, event.target.value || undefined)} /></label>}
      </fieldset>;
    }
    if (field.type === 'boolean') return <fieldset key={field.key} className="opencode-field">{named}{note}
      {[true, false].map(on => <label key={String(on)}><input type="radio" name={field.key} checked={current === on} onChange={() => set(field.key, on)} />{t(on ? 'openCodeYes' : 'openCodeNo')}</label>)}</fieldset>;
    const numeric = field.type !== 'string';
    return <label key={field.key} className="opencode-field">{label}{field.required && ' *'}{note}
      <input type={numeric ? 'number' : 'text'} step={field.type === 'integer' ? 1 : numeric ? 'any' : undefined} maxLength={numeric ? undefined : 4096} value={current === undefined ? '' : String(current)}
        onChange={event => set(field.key, event.target.value === '' ? undefined : numeric ? Number(event.target.value) : event.target.value)} /></label>;
  })}</>;
}
export function FormAnswer({fields, disabled, decide}: {fields: Field[]; disabled: boolean; decide: (answer: Record<string, Value>) => void}) {
  const [values, setValues] = useState<Record<string, Value>>({});
  const set = (key: string, value: Value | undefined) => setValues(previous => {
    const next = {...previous};
    if (value === undefined) delete next[key]; else next[key] = value;
    return next;
  });
  const ready = fields.every(field => !field.required || filled(values[field.key])) && Object.values(values).every(value => typeof value !== 'number' || Number.isFinite(value));
  return <form className="approval-confirm" onSubmit={event => { event.preventDefault(); if (ready && !disabled) decide(values); }}>
    <FormFields fields={fields} values={values} set={set} />
    <div className="approval-actions"><button type="submit" className="approval-allow" disabled={disabled || !ready}>{t('openCodeSend')}</button></div>
  </form>;
}
