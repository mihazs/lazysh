import {useCallback,useEffect,useRef,useState} from 'react';
import {Trash2,Wrench} from 'lucide-react';
import {useProtectedApi} from './access';
import {api as nativeApi} from './bridge';
import {t,useUi} from './i18n/core';
import {hostSetupChangedEvent} from './hostSetupRepair';
import type {HostSetupReport} from './hostSetup';

type Result='repaired'|'removed'|'incomplete'|'failed';
const resultKeys={repaired:'hostSetupRepaired',removed:'hostSetupRemoved',incomplete:'hostSetupIncomplete',failed:'hostSetupUnreachable'} as const;
/** Only what the record names counts: a shim someone installed by hand is not lazysh's to repair or remove. */
function summary(report:HostSetupReport) {
  const {recorded,items}=report;
  const present=recorded.shim||recorded.hooks.length>0;
  const stale=(recorded.shim&&items.shim?.state!=='installed')||items.hooks.some(row=>recorded.hooks.includes(row.agent)&&row.state!=='installed'&&row.state!=='configured');
  return {present,stale};
}

/** Settings, "Sign-in on hosts": the setup lazysh did on the host the user is connected to, with its repair and its removal (#3942).
 * Nothing shows for a host lazysh never set up, or whose companion has no `setup` yet. */
export default function HostSetupSection({session}:{session?:{id:string;hostName:string}}) {
  useUi();
  const api=useProtectedApi(nativeApi);
  const [report,setReport]=useState<HostSetupReport>();
  const [confirming,setConfirming]=useState(false);
  const [purge,setPurge]=useState(false);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<Result>();
  const id=session?.id;
  const latest=useRef(id);latest.current=id;
  const read=useCallback(()=>{
    if(!id)return;
    const keep=(value?:HostSetupReport)=>{if(latest.current===id)setReport(value);};
    void Promise.resolve().then(()=>api.companionSetup(id,{action:'check'})).then(outcome=>keep(outcome.status==='report'?outcome:undefined),()=>keep());
  },[api,id]);
  useEffect(()=>{
    setReport(undefined);setConfirming(false);setPurge(false);setResult(undefined);read();
    window.addEventListener(hostSetupChangedEvent,read);
    return()=>window.removeEventListener(hostSetupChangedEvent,read);
  },[read]);
  async function run(request:{action:'repair'}|{action:'uninstall';purge:boolean},done:Result) {
    if(!id||busy)return;
    setBusy(true);
    try {
      const outcome=await api.companionSetup(id,request);
      const ok=outcome.status==='report'&&outcome.complete&&(request.action!=='uninstall'||!request.purge||outcome.purged===true);
      setResult(ok?done:outcome.status==='report'?'incomplete':'failed');
      if(ok)setConfirming(false);
    } catch {setResult('failed');}
    setBusy(false);
    window.dispatchEvent(new CustomEvent(hostSetupChangedEvent,{detail:{sessionId:id}}));
  }
  const {present,stale}=report?summary(report):{present:false,stale:false};
  // After a purge the companion is gone, so the check that follows finds nothing: the answer to the click stays.
  if(!session||(!present&&!result))return null;
  const host=session.hostName;
  return <section aria-label={t('hostSetupSectionTitle')} aria-busy={busy}>
    <h3 className="settings-group-title">{t('hostSetupSectionTitle')}</h3>
    {present&&<p role="status">{t(stale?'hostSetupNeedsRepair':'hostSetupReady',{host})}</p>}
    {result&&<p role={result==='failed'||result==='incomplete'?'alert':'status'}>{t(resultKeys[result],{host})}</p>}
    {present&&!confirming&&<>
      {stale&&<button type="button" className="subtle-button" disabled={busy} onClick={()=>void run({action:'repair'},'repaired')}><Wrench size={18} aria-hidden="true"/>{t('hostSetupRepair')}</button>}
      <button type="button" className="subtle-button" disabled={busy} onClick={()=>{setResult(undefined);setConfirming(true);}}><Trash2 size={18} aria-hidden="true"/>{t('hostSetupRemove')}</button>
    </>}
    {present&&confirming&&<div role="group" aria-label={t('hostSetupRemove')}>
      <p>{t('hostSetupRemoveBody',{host})}</p>
      <label><input type="checkbox" checked={purge} disabled={busy} onChange={event=>setPurge(event.target.checked)}/>{t('hostSetupPurge',{host})}</label>
      <button type="button" className="subtle-button" disabled={busy} onClick={()=>void run({action:'uninstall',purge},'removed')}><Trash2 size={18} aria-hidden="true"/>{t('hostSetupRemoveConfirm')}</button>
      <button type="button" className="subtle-button" disabled={busy} onClick={()=>{setConfirming(false);setPurge(false);}}>{t('appCancel')}</button>
    </div>}
  </section>;
}
