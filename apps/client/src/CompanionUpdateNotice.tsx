import {useEffect,useState} from 'react';
import {Download} from 'lucide-react';
import {useProtectedInvoke} from './access';
import {t,useUi} from './i18n/core';
import {companionUpdatedEvent} from './companionUpdate';

type Notice={version:string|null;available:string|null};
const version=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function parse(value:unknown):Notice|undefined {
  if(!value || typeof value!=='object')return;
  const row=value as Record<string,unknown>;
  if(![row.version,row.available].every(v=>v===null || typeof v==='string' && version.test(v)))return;
  return {version:row.version as string|null,available:row.available as string|null};
}

export function useCompanionUpdateNotice({sessionId,visible,refresh}:{sessionId:string;visible:boolean;refresh?:unknown}) {
  const invoke=useProtectedInvoke();
  const [notice,setNotice]=useState<{sessionId:string;value:Notice}>();
  useEffect(()=>{
    let active=true;let request=0;setNotice(undefined);
    if(!visible)return;
    const read=()=>{const current=++request;setNotice(undefined);void invoke('companion_update_notice',{sessionId}).then(value=>{const parsed=parse(value);if(active && current===request && parsed)setNotice({sessionId,value:parsed});},()=>{});};
    read();window.addEventListener(companionUpdatedEvent,read);
    return()=>{active=false;window.removeEventListener(companionUpdatedEvent,read);};
  },[sessionId,visible,refresh]);
  return visible && notice?.sessionId===sessionId?notice.value:undefined;
}

export function CompanionUpdateNoticeView({value,onOpen}:{value:Notice|undefined;onOpen?:()=>void}) {
  useUi();
  return value && (value.version || (value.available && onOpen)) && <span className="companion-update-notice">
    {value.available && onOpen && <button type="button" className="subtle-button" aria-label={t('companionNoticeAvailable',{version:value.available})} onClick={onOpen}><span>{t('companionNoticeAvailable',{version:value.available})}</span><Download className="companion-update-icon" size={18} aria-hidden="true"/></button>}
    {value.version && <span aria-label={t('companionNoticeVersion',{version:value.version})}><span className="companion-version-full">{t('companionNoticeVersion',{version:value.version})}</span><span className="companion-version-short" aria-hidden="true">{value.version}</span></span>}
  </span>;
}

export default function CompanionUpdateNotice({sessionId,visible,onOpen,refresh}:{sessionId:string;visible:boolean;onOpen?:()=>void;refresh?:unknown}) {
  const value=useCompanionUpdateNotice({sessionId,visible,refresh});
  return <CompanionUpdateNoticeView value={value} onOpen={onOpen}/>;
}
