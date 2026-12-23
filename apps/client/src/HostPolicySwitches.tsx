import {Fragment,useEffect,useRef,useState} from 'react';
import {t,useUi,type UiKey} from './i18n/core';
import {captureUiError,uiErrorText} from './i18n/localError';
import {useProtectedInvoke} from './access';
import {useHostSwitchStatus} from './hostSwitchStatus';

type Versioned={revision:number};
// Keys without interpolation values, which `t` takes alone.
type FormKey=Extract<UiKey,`notifications${string}`|`accountQuota${string}`>;
export type HostPolicyForm<P extends Versioned,D extends Record<string,boolean>>={
  get:string;update:string;companionRequired:string;
  parse:(value:unknown)=>P;draft:(policy:P)=>D;payload:(draft:D)=>Record<string,boolean>;
  legend:FormKey;switches:{field:keyof D;label:FormKey;hint:FormKey}[];
  save:FormKey;saved:FormKey;unsupported:FormKey;
};

/**
 * Switches the host companion keeps in their own file with their own revision, so they are read and saved by their
 * own commands and never travel with the three host switches. Nothing is offered unless the companion answers the read.
 * `form` must be a module constant.
 */
export default function HostPolicySwitches<P extends Versioned,D extends Record<string,boolean>>({form,sessionId,visible,reload}:{form:HostPolicyForm<P,D>;sessionId:string;visible:boolean;reload:number}) {
  useUi();
  const invoke=useProtectedInvoke();
  const [policy,setPolicy]=useState<P>();
  const [draft,setDraft]=useState<D>();
  const {outdatedCompanion,setOutdatedCompanion,error,setError,busy,setBusy,saved,setSaved}=useHostSwitchStatus();
  const request=useRef(0);
  const pendingSave=useRef<Promise<unknown>|undefined>(undefined);
  const owns=(current:number)=>current===request.current;
  function adopt(value:P) {setPolicy(value);setDraft(form.draft(value));}
  async function load() {
    const current=++request.current;setBusy(true);setError('');setSaved(false);setOutdatedCompanion(false);
    try {
      await pendingSave.current?.catch(()=>undefined);
      if(!owns(current))return;
      const value=form.parse(await invoke(form.get,{sessionId}));
      if(owns(current))adopt(value);
    } catch(failure) {
      if(!owns(current))return;
      setPolicy(undefined);
      if(!!failure && typeof failure==='object' && 'kind' in failure && failure.kind===form.companionRequired)setOutdatedCompanion(true);
      else setError(captureUiError(failure));
    } finally {if(owns(current))setBusy(false);}
  }
  // A hidden panel or another session retires whatever is in flight; showing the panel again reads the host again.
  useEffect(()=>{
    request.current++;setBusy(false);
    if(visible){setPolicy(undefined);void load();}
    return()=>{request.current++;};
  },[sessionId,visible,reload]);
  async function save() {
    if(!policy || !draft || busy || pendingSave.current)return;
    const current=++request.current;setBusy(true);setError('');setSaved(false);
    let pending:Promise<unknown>|undefined;
    try {
      pending=invoke(form.update,{sessionId,policy:{expectedRevision:policy.revision,...form.payload(draft)}});
      pendingSave.current=pending;
      const value=form.parse(await pending);
      if(owns(current)){adopt(value);setSaved(true);}
    } catch(failure) {if(owns(current))setError({refresh:captureUiError(failure)});}
    finally {if(pendingSave.current===pending)pendingSave.current=undefined;if(owns(current))setBusy(false);}
  }
  const failure=error&&<p role="alert" className="inline-error">{typeof error==='object'&&'refresh' in error?t('companionRefreshWarning',{error:uiErrorText(error.refresh)}):uiErrorText(error)}</p>;
  if(outdatedCompanion)return <p role="status">{t(form.unsupported)}</p>;
  if(!policy || !draft)return <>{failure}</>;
  return <form className="form-stack" onSubmit={event=>{event.preventDefault();void save();}}><fieldset disabled={busy || !visible}>
    <legend>{t(form.legend)}</legend>
    {form.switches.map(({field,label,hint})=><Fragment key={String(field)}>
      <label><input type="checkbox" checked={draft[field]} onChange={event=>{setSaved(false);setDraft({...draft,[field]:event.target.checked});}}/>{t(label)}</label>
      <p>{t(hint)}</p>
    </Fragment>)}
    {failure}
    <button type="submit">{t(form.save)}</button>
    {saved&&<p role="status">{t(form.saved)}</p>}
  </fieldset></form>;
}
