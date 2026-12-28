import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {Ban,Check,Clock,Download,Globe,RotateCw,SquareTerminal,Upload,Webhook,X} from 'lucide-react';
import {api as nativeApi} from './bridge';
import {useMountedAccess,useProtectedApi} from './access';
import {t,useUi} from './i18n/core';
import {LocalUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import {companionUpdatedEvent} from './companionUpdate';
import {companionInstallError,companionInstallFailure,fallbackKinds} from './CompanionInstallPanel';
import {useConsent} from './CompanionUpdateConsent';
import {setupConsent,type SetupAgent,type SetupPlan} from './hostSetup';
import {providers} from './CompanionHooksPanel';
import {readHostSetup,setUpHost,type SetupRoute,type SetupStep} from './hostSetupFlow';
import Spinner from './Spinner';
import {holdUpdateConsent} from './hostSetupHold';
import {installAndSelectManagedHerdr} from './hostHerdr';

type Phase='idle'|'running'|'done'|'failed';
const stepKeys={companion:'hostSetupStepCompanion',shim:'hostSetupStepShim',hooks:'hostSetupStepHooks',herdr:'hostSetupStepHerdr'} as const;
const agentName=(agent:SetupAgent)=>providers[agent==='kimi-code'?'kimi':agent];
/** The companion adds its product skills to these two with their hooks. */
const hooksItem=(agent:SetupAgent)=>agent==='claude'||agent==='codex'?'hostSetupItemHooksSkills':'hostSetupItemHooks';

/** First connect to a host (#3940): what lazysh would put there, and one answer remembered for the host on this device. Nothing is written before Always. */
export default function HostSetupCard({sessionId,host,label,visible}:{sessionId:string;host:string;label:string;visible:boolean}) {
  useUi();const api=useProtectedApi(nativeApi);const {access,mounted}=useMountedAccess();
  const consent=useConsent(host,setupConsent);const titleId=useId();
  const [checked,setChecked]=useState<'pending'|'none'|'plan'>('pending');
  const [plan,setPlan]=useState<SetupPlan>();
  const [phase,setPhase]=useState<Phase>('idle');const [step,setStep]=useState<SetupStep>('companion');
  const [error,setError]=useState<UiErrorCause>('');const [fallback,setFallback]=useState(false);
  const [declined,setDeclined]=useState(false);const [herdr,setHerdr]=useState(false);const [herdrSelection,setHerdrSelection]=useState<'selected'|'skipped'>();
  const [skipped,setSkipped]=useState<SetupAgent[]>([]);const [doneKey,setDoneKey]=useState<'hostSetupDone'|'hostSetupHooksDone'>('hostSetupDone');const [applied,setApplied]=useState('');
  const [found,setFound]=useState(true);const asked=useRef<SetupAgent[]|'found'|undefined>(undefined);const conflicted=useRef<SetupAgent[]>([]);
  const read=useRef(false);const running=useRef(false);const herdrOptIn=useRef(false);const baseSetupComplete=useRef(false);
  useEffect(()=>{
    if(!visible || consent==='never' || read.current)return;
    read.current=true;
    void readHostSetup(api,sessionId,consent!=='always').then(found=>{if(mounted.current){setPlan(found);setChecked(found?'plan':'none');}});
  },[visible,consent]);
  const chosen=():SetupAgent[]=>plan?.hooks.filter(agent=>!skipped.includes(agent))??[];
  /** `hooks` are the agents the user ticked; `undefined` is a run nobody ticked for (a remembered Always), which only does the companion and the shim and then offers the hooks. */
  async function run(route:SetupRoute,hooks:SetupAgent[]|'found'|undefined) {
    if(!plan || running.current || !access.current())return;
    running.current=true;asked.current=hooks;setPhase('running');setError('');setFallback(false);
    try {
      if(!baseSetupComplete.current) {
        const {hooks:agents,conflicts}=await setUpHost(api,sessionId,plan,route,hooks,setStep);
        conflicted.current=conflicts;
        if(!mounted.current || !access.current())return;
        baseSetupComplete.current=true;
        setDoneKey(plan.companion||plan.shim?'hostSetupDone':'hostSetupHooksDone');setApplied(agents.map(agentName).join(', '));
        if(plan.companion)window.dispatchEvent(new CustomEvent(companionUpdatedEvent,{detail:{sessionId}}));
      }
      // The managed Herdr is only ever installed on its own tick; a retry after it failed skips the setup that already finished.
      if(plan.herdr && herdrOptIn.current) {
        setStep('herdr');
        const selected=await installAndSelectManagedHerdr(api,sessionId);
        if(!mounted.current)return;
        setHerdrSelection(selected?'selected':'skipped');
      }
      // A host that had no companion could not name its agents before; ask it now. Otherwise only the unasked ones stay on offer.
      const next=plan.companion?await readHostSetup(api,sessionId):hooks===undefined?plan:undefined;
      if(!mounted.current)return;
      setPlan({companion:false,shim:false,hooks:next?.hooks??[],conflicts:next?.conflicts??conflicted.current});setPhase('done');baseSetupComplete.current=false;
    } catch(cause) {
      if(!mounted.current)return;
      setFallback(!baseSetupComplete.current && route==='host' && plan.companion && fallbackKinds.includes(companionInstallFailure(cause).failure));
      setError(cause && typeof cause==='object' && 'kind' in cause && cause.kind==='herdr_setup_target_changed'
        ? new LocalUiError('hostSetupHerdrChanged') : companionInstallError(cause));setPhase('failed');
    } finally {running.current=false;}
  }
  useEffect(()=>{if(plan && consent==='always' && phase==='idle' && (plan.companion || plan.shim))void run('host',undefined);},[plan,consent,phase]);
  // The update question waits while this card may still install the companion, and stays gone once it did.
  const holding=visible && consent!=='never' && (checked==='pending' || (checked==='plan' && !!plan?.companion && !baseSetupComplete.current));
  useLayoutEffect(()=>{holdUpdateConsent(sessionId,holding);return()=>holdUpdateConsent(sessionId,false);},[sessionId,holding]);
  const choose=(choice:'always'|'never'|'later')=>{
    if(choice==='later'){setDeclined(true);return;}
    if(choice==='always'){herdrOptIn.current=herdr;void run('host',plan?.companion&&found?'found':chosen());}
    setupConsent.write(host,choice);
  };
  const toggle=(agent:SetupAgent)=>setSkipped(list=>list.includes(agent)?list.filter(item=>item!==agent):[...list,agent]);
  if(!plan || declined)return null;
  const hooksOnly=!plan.companion && !plan.shim;
  const section=(heading:string,buttons:React.ReactNode)=><section className="agent-note host-setup" aria-labelledby={titleId}>
    <h4 id={titleId}>{heading}</h4>
    <ul className="host-setup-items">
      {plan.companion && <li><Download size={16} aria-hidden="true"/>{t('hostSetupItemCompanion')}</li>}
      {plan.shim && <li><Globe size={16} aria-hidden="true"/>{t('hostSetupItemShim')}</li>}
      {plan.hooks.map(agent=><li key={agent}><label><input type="checkbox" checked={!skipped.includes(agent)} onChange={()=>toggle(agent)}/><Webhook size={16} aria-hidden="true"/>{t(hooksItem(agent),{agent:agentName(agent)})}</label></li>)}
      {plan.companion && <li><label><input type="checkbox" checked={found} onChange={event=>setFound(event.target.checked)}/><Webhook size={16} aria-hidden="true"/>{t('hostSetupItemFoundHooks')}</label></li>}
      {plan.conflicts.map(agent=><li key={agent}><Ban size={16} aria-hidden="true"/>{t('hostSetupHooksConflict',{agent:agentName(agent)})}</li>)}
    </ul>
    {plan.herdr && <label className="host-setup-herdr"><input type="checkbox" checked={herdr} onChange={event=>setHerdr(event.target.checked)}/><SquareTerminal size={16} aria-hidden="true"/>{t('hostSetupItemHerdr')}</label>}
    <div className="tool-bar">{buttons}</div>
  </section>;
  const later=<button type="button" className="subtle-button" onClick={()=>choose('later')}><Clock size={15} aria-hidden="true"/>{t('companionConsentNotNow')}</button>;
  const hooksButtons=<><button type="button" disabled={!chosen().length} onClick={()=>void run('host',chosen())}><Check size={15} aria-hidden="true"/>{t('hostSetupHooksApply')}</button>{later}</>;
  if(phase==='running')return <p className="agent-note host-setup" role="status" aria-busy="true"><Spinner/>{t(stepKeys[step],{host:label})}</p>;
  if(phase==='done')return <>
    <div className="agent-note host-setup" role="status">
      <p><Check size={16} aria-hidden="true"/>{t(doneKey,{host:label,agents:applied})}</p>
      {doneKey==='hostSetupDone' && applied && <p><Webhook size={16} aria-hidden="true"/>{t('hostSetupHooksDone',{host:label,agents:applied})}</p>}
      {!plan.hooks.length && plan.conflicts.map(agent=><p key={agent}><Ban size={16} aria-hidden="true"/>{t('hostSetupHooksConflict',{agent:agentName(agent)})}</p>)}
      {herdrSelection && <p><SquareTerminal size={16} aria-hidden="true"/>{t(herdrSelection==='selected'?'hostSetupDoneHerdr':'hostSetupHerdrInstalledOnly',{host:label})}</p>}
      {!plan.hooks.length && <div className="tool-bar"><button type="button" className="subtle-button" onClick={()=>setDeclined(true)}><X size={15} aria-hidden="true"/>{t('appDismiss')}</button></div>}
    </div>
    {plan.hooks.length>0 && section(t('hostSetupHooksTitle',{host:label}),hooksButtons)}
  </>;
  if(phase==='failed')return <div className="agent-note host-setup inline-error" role="alert">
    {baseSetupComplete.current && <p><Check size={16} aria-hidden="true"/>{t(doneKey,{host:label,agents:applied})}</p>}
    <p>{uiErrorText(error)}</p>
    <div className="tool-bar">
      <button type="button" className="subtle-button" onClick={()=>void run('host',asked.current)}><RotateCw size={15} aria-hidden="true"/>{t('hostSetupRetry')}</button>
      {fallback && <button type="button" className="subtle-button" onClick={()=>void run('device',asked.current)}><Upload size={15} aria-hidden="true"/>{t('companionInstallFallbackButton')}</button>}
      <button type="button" className="subtle-button" onClick={()=>setDeclined(true)}><X size={15} aria-hidden="true"/>{t('appDismiss')}</button>
    </div>
  </div>;
  if(consent)return hooksOnly && plan.hooks.length>0?section(t('hostSetupHooksTitle',{host:label}),hooksButtons):null;
  return section(t('hostSetupTitle',{host:label}),<>
    <button type="button" onClick={()=>choose('always')}><Check size={15} aria-hidden="true"/>{t('companionConsentAlways')}</button>
    {later}
    <button type="button" className="subtle-button" onClick={()=>choose('never')}><Ban size={15} aria-hidden="true"/>{t('companionConsentNever')}</button>
  </>);
}
