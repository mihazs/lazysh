import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {Ban,Check,Clock,Download,Globe,RotateCw,SquareTerminal,Upload,X} from 'lucide-react';
import {api as nativeApi} from './bridge';
import {useMountedAccess,useProtectedApi} from './access';
import {t,useUi} from './i18n/core';
import {LocalUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import {companionUpdatedEvent} from './companionUpdate';
import {companionInstallError,companionInstallFailure,fallbackKinds} from './CompanionInstallPanel';
import {useConsent} from './CompanionUpdateConsent';
import {setupConsent,type SetupPlan} from './hostSetup';
import {readHostSetup,setUpHost,type SetupRoute,type SetupStep} from './hostSetupFlow';
import Spinner from './Spinner';
import {holdUpdateConsent} from './hostSetupHold';
import {installAndSelectManagedHerdr} from './hostHerdr';

type Phase='idle'|'running'|'done'|'failed';
const stepKeys={companion:'hostSetupStepCompanion',shim:'hostSetupStepShim',herdr:'hostSetupStepHerdr'} as const;

/** First connect to a host (#3940): what lazysh would put there, and one answer remembered for the host on this device. Nothing is written before Always. */
export default function HostSetupCard({sessionId,host,label,visible}:{sessionId:string;host:string;label:string;visible:boolean}) {
  useUi();const api=useProtectedApi(nativeApi);const {access,mounted}=useMountedAccess();
  const consent=useConsent(host,setupConsent);const titleId=useId();
  const [checked,setChecked]=useState<'pending'|'none'|'plan'>('pending');
  const [plan,setPlan]=useState<SetupPlan>();
  const [phase,setPhase]=useState<Phase>('idle');const [step,setStep]=useState<SetupStep>('companion');
  const [error,setError]=useState<UiErrorCause>('');const [fallback,setFallback]=useState(false);
  const [declined,setDeclined]=useState(false);const [herdr,setHerdr]=useState(false);const [herdrSelection,setHerdrSelection]=useState<'selected'|'skipped'>();
  const read=useRef(false);const running=useRef(false);const herdrOptIn=useRef(false);const baseSetupComplete=useRef(false);
  useEffect(()=>{
    if(!visible || consent==='never' || read.current)return;
    read.current=true;
    void readHostSetup(api,sessionId,consent!=='always').then(found=>{if(mounted.current){setPlan(found);setChecked(found?'plan':'none');}});
  },[visible,consent]);
  async function run(route:SetupRoute) {
    if(!plan || running.current || !access.current())return;
    running.current=true;setPhase('running');setError('');setFallback(false);
    try {
      if(!baseSetupComplete.current) {
        await setUpHost(api,sessionId,plan,route,setStep);
        if(!mounted.current || !access.current())return;
        baseSetupComplete.current=true;
        if(plan.companion)window.dispatchEvent(new CustomEvent(companionUpdatedEvent,{detail:{sessionId}}));
      }
      if(plan.herdr && herdrOptIn.current) {
        setStep('herdr');
        const selected=await installAndSelectManagedHerdr(api,sessionId);
        if(!mounted.current)return;
        setHerdrSelection(selected?'selected':'skipped');
      }
      setPhase('done');
    } catch(cause) {
      if(!mounted.current)return;
      setFallback(!baseSetupComplete.current && route==='host' && plan.companion && fallbackKinds.includes(companionInstallFailure(cause).failure));
      setError(cause && typeof cause==='object' && 'kind' in cause && cause.kind==='herdr_setup_target_changed'
        ? new LocalUiError('hostSetupHerdrChanged') : companionInstallError(cause));setPhase('failed');
    } finally {running.current=false;}
  }
  useEffect(()=>{if(plan && consent==='always' && phase==='idle')void run('host');},[plan,consent,phase]);
  // The update question waits while this card may still install the companion, and stays gone once it did.
  const holding=visible && consent!=='never' && (checked==='pending' || (checked==='plan' && !!plan?.companion && !baseSetupComplete.current));
  useLayoutEffect(()=>{holdUpdateConsent(sessionId,holding);return()=>holdUpdateConsent(sessionId,false);},[sessionId,holding]);
  const choose=(choice:'always'|'never'|'later')=>{
    if(choice==='later'){setDeclined(true);return;}
    if(choice==='always')herdrOptIn.current=herdr;
    setupConsent.write(host,choice);
  };
  if(!plan || declined)return null;
  if(phase==='running')return <p className="agent-note host-setup" role="status" aria-busy="true"><Spinner/>{t(stepKeys[step],{host:label})}</p>;
  if(phase==='done')return <div className="agent-note host-setup" role="status">
    <p><Check size={16} aria-hidden="true"/>{t('hostSetupDone',{host:label})}</p>
    {herdrSelection && <p><SquareTerminal size={16} aria-hidden="true"/>{t(herdrSelection==='selected'?'hostSetupDoneHerdr':'hostSetupHerdrInstalledOnly',{host:label})}</p>}
    <div className="tool-bar"><button type="button" className="subtle-button" onClick={()=>setDeclined(true)}><X size={15} aria-hidden="true"/>{t('appDismiss')}</button></div>
  </div>;
  if(phase==='failed')return <div className="agent-note host-setup inline-error" role="alert">
    {baseSetupComplete.current && <p><Check size={16} aria-hidden="true"/>{t('hostSetupDone',{host:label})}</p>}
    <p>{uiErrorText(error)}</p>
    <div className="tool-bar">
      <button type="button" className="subtle-button" onClick={()=>void run('host')}><RotateCw size={15} aria-hidden="true"/>{t('hostSetupRetry')}</button>
      {fallback && <button type="button" className="subtle-button" onClick={()=>void run('device')}><Upload size={15} aria-hidden="true"/>{t('companionInstallFallbackButton')}</button>}
      <button type="button" className="subtle-button" onClick={()=>setDeclined(true)}><X size={15} aria-hidden="true"/>{t('appDismiss')}</button>
    </div>
  </div>;
  if(consent)return null;
  return <section className="agent-note host-setup" aria-labelledby={titleId}>
    <h4 id={titleId}>{t('hostSetupTitle',{host:label})}</h4>
    <ul className="host-setup-items">
      {plan.companion && <li><Download size={16} aria-hidden="true"/>{t('hostSetupItemCompanion')}</li>}
      {plan.shim && <li><Globe size={16} aria-hidden="true"/>{t('hostSetupItemShim')}</li>}
    </ul>
    {plan.herdr && <label className="host-setup-herdr"><input type="checkbox" checked={herdr} onChange={event=>setHerdr(event.target.checked)}/><SquareTerminal size={16} aria-hidden="true"/>{t('hostSetupItemHerdr')}</label>}
    <div className="tool-bar">
      <button type="button" onClick={()=>choose('always')}><Check size={15} aria-hidden="true"/>{t('companionConsentAlways')}</button>
      <button type="button" className="subtle-button" onClick={()=>choose('later')}><Clock size={15} aria-hidden="true"/>{t('companionConsentNotNow')}</button>
      <button type="button" className="subtle-button" onClick={()=>choose('never')}><Ban size={15} aria-hidden="true"/>{t('companionConsentNever')}</button>
    </div>
  </section>;
}
