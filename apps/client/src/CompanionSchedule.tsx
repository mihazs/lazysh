import { useEffect, useRef, useState } from 'react';
import { useProtectedInvoke } from './access';
import { t, useUi } from './i18n/core';
import { captureUiError, uiErrorText, type UiErrorCause } from './i18n/localError';

type Schedule = { revision:number; policy:'install'|'notify'|'off'; channel:'stable'|'prerelease'; intervalHours:number; window:string|null; timer:{supported:boolean;installed:boolean;enabled:boolean;drift:boolean} };
type Draft = { channel:Schedule['channel']; intervalHours:string; window:string };
const pending=new Map<string,Promise<void>>();
const deferred=new Map<string,{error:UiErrorCause;draft?:Draft;previous?:Schedule}>();
const draftOf=(value:Schedule):Draft=>({channel:value.channel,intervalHours:String(value.intervalHours),window:value.window??''});
const rebaseDraft=(draft:Draft, previous:Schedule, current:Schedule):Draft=>({channel:draft.channel===previous.channel?current.channel:draft.channel,intervalHours:draft.intervalHours===String(previous.intervalHours)?String(current.intervalHours):draft.intervalHours,window:draft.window===(previous.window??'')?(current.window??''):draft.window});
export default function CompanionSchedule({sessionId,visible,revision,reload,onRevision=()=>{}}:{sessionId:string;visible:boolean;revision:number;reload:number;onRevision?:(revision:number,policy:Schedule['policy'])=>void}) {
  useUi();const invoke=useProtectedInvoke();const [current,setCurrent]=useState<Schedule|null>();const [draft,setDraft]=useState<Draft>();
  const [busy,setBusy]=useState(false);const [needsRefresh,setNeedsRefresh]=useState(false);const retainedDraft=useRef<{draft:Draft;previous:Schedule}|undefined>(undefined);const [error,setError]=useState<UiErrorCause>('');const [notice,setNotice]=useState('');const request=useRef(0);
  useEffect(()=>{ if(!visible)return;const id=++request.current;setBusy(true);
    void (async()=>{await pending.get(sessionId);if(request.current!==id)return null;return invoke<Schedule|null>('get_companion_schedule',{sessionId});})().then(value=>{if(request.current===id){const old=deferred.get(sessionId);deferred.delete(sessionId);const held=retainedDraft.current??(old?.draft&&old.previous?{draft:old.draft,previous:old.previous}:undefined);setCurrent(value);setDraft(value?(held?rebaseDraft(held.draft,held.previous,value):draftOf(value)):undefined);retainedDraft.current=undefined;setNeedsRefresh(false);setError(old?t('companionScheduleReview',{error:uiErrorText(old.error)}):'');}}).catch(e=>{if(request.current===id){setCurrent(null);setError(captureUiError(e));}}).finally(()=>{if(request.current===id)setBusy(false);});
    return()=>{request.current++;};
  },[sessionId,visible,revision,reload,invoke]);
  const save=async()=>{
    if(!current||!draft||busy||!visible||needsRefresh||pending.has(sessionId))return;
    const hours=Number(draft.intervalHours), window=draft.window.trim();
    if(!Number.isInteger(hours)||hours<1||hours>720 || (window!==''&&!/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(window)) || (window!==''&&window.slice(0,5)===window.slice(6))) {setError(t('companionScheduleInvalid'));return;}
    const change={expectedRevision:current.revision,policy:current.policy,...(draft.channel!==current.channel?{channel:draft.channel}:{}),...(hours!==current.intervalHours?{intervalHours:hours}:{}),...((window||null)!==current.window?{window:window||'none'}:{})};
    if(Object.keys(change).length===2)return;
    const id=++request.current;let settle!:()=>void;pending.set(sessionId,new Promise<void>(resolve=>{settle=resolve;}));setBusy(true);setError('');setNotice('');
    try {const value=await invoke<Schedule>('update_companion_schedule',{sessionId,change});if(request.current===id){setCurrent(value);setDraft(draftOf(value));onRevision(value.revision,value.policy);setNotice((change.channel===undefined||change.channel===value.channel)&&(change.intervalHours===undefined||change.intervalHours===value.intervalHours)&&(change.window===undefined||(change.window==='none'?value.window===null:change.window===value.window))?t('companionScheduleSaved'):t('companionScheduleUnconfirmed'));}}
    catch(e){
      if(request.current!==id){deferred.set(sessionId,{error:captureUiError(e),draft,previous:current});}
      else try {
        const value=await invoke<Schedule|null>('get_companion_schedule',{sessionId});
        if(request.current!==id)deferred.set(sessionId,{error:captureUiError(e),draft,previous:current});
        else if(value){setCurrent(value);setDraft(rebaseDraft(draft,current,value));setError(t('companionScheduleReview',{error:uiErrorText(captureUiError(e))}));}
        else {retainedDraft.current={draft,previous:current};setNeedsRefresh(true);setError(t('companionScheduleRefreshFailed'));}
      } catch {
        if(request.current!==id)deferred.set(sessionId,{error:captureUiError(e),draft,previous:current});
        else {retainedDraft.current={draft,previous:current};setNeedsRefresh(true);setError(t('companionScheduleRefreshFailed'));}
      }
    }
    finally{pending.delete(sessionId);settle();if(request.current===id)setBusy(false);}
  };
  const timer=async(enabled:boolean)=>{if(!current||busy||!visible||pending.has(sessionId))return;const id=++request.current;let settle!:()=>void;pending.set(sessionId,new Promise<void>(resolve=>{settle=resolve;}));setBusy(true);setError('');setNotice('');
    try{const value=await invoke<Schedule>('set_companion_timer',{sessionId,enabled});if(request.current===id){setCurrent(value);onRevision(value.revision,value.policy);setNotice(value.timer.enabled===enabled&&!value.timer.drift&&(enabled?value.timer.installed:!value.timer.installed)?t('companionTimerSaved'):t('companionTimerUnconfirmed'));}}
    catch(e){if(request.current===id)setError(t('companionTimerFailed',{error:uiErrorText(captureUiError(e))}));else deferred.set(sessionId,{error:captureUiError(e)});}
    finally{pending.delete(sessionId);settle();if(request.current===id)setBusy(false);}
  };
  if(!current||!draft)return error?<p role="alert">{uiErrorText(error)}</p>:null;
  return <fieldset disabled={busy||!visible}>
    <legend>{t('companionSchedule')}</legend>
    <label>{t('companionScheduleChannel')}<select value={draft.channel} onChange={e=>setDraft({...draft,channel:e.target.value as Draft['channel']})}><option value="stable">{t('companionScheduleStable')}</option><option value="prerelease">{t('companionSchedulePrerelease')}</option></select></label>
    <label>{t('companionScheduleInterval')}<input type="number" min="1" max="720" value={draft.intervalHours} onChange={e=>setDraft({...draft,intervalHours:e.target.value})}/></label>
    <label>{t('companionScheduleWindow')}<input type="text" placeholder="22:00-06:00" value={draft.window} onChange={e=>setDraft({...draft,window:e.target.value})}/></label>
    <button type="button" disabled={needsRefresh} onClick={()=>void save()}>{t('companionScheduleSave')}</button>
    <p>{!current.timer.supported?t('companionTimerUnsupported'):current.timer.drift?t('companionTimerDrift'):current.timer.enabled?t('companionTimerEnabled'):t('companionTimerDisabled')}</p>
    {current.timer.supported&&<><button type="button" disabled={current.policy==='off'||(current.timer.enabled&&!current.timer.drift)} onClick={()=>void timer(true)}>{t('companionTimerEnable')}</button><button type="button" disabled={!current.timer.installed&&!current.timer.enabled} onClick={()=>void timer(false)}>{t('companionTimerDisable')}</button></>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{uiErrorText(error)}</p>}
  </fieldset>;
}
