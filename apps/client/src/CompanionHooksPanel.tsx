import {useMountedAccess,useProtectedApi} from './access';
import {api as nativeApi} from './bridge';
import {formatDateTime,t,useUi} from './i18n/core';
import {captureUiError,LocalUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Webhook} from 'lucide-react';
type Agent='claude'|'codex'|'droid'|'gemini'|'cursor'|'opencode'|'cline'|'copilot'|'amp'|'kimi-code'|'grok'|'antigravity';
export const providers={claude:'Claude Code',codex:'Codex',droid:'Droid',gemini:'Gemini CLI',cursor:'Cursor CLI',opencode:'OpenCode',cline:'Cline',kimi:'Kimi',copilot:'GitHub Copilot',amp:'Amp',grok:'Grok Build',antigravity:'Antigravity',aider:'Aider'} as const;
type DetectedAgent=keyof typeof providers;
type Profile={path:string|null;source:string;state:'directory'|'missing'|'unavailable'|'invalid'};
type Discovery={schemaVersion:1|2|3|4|5|6;supported:boolean;managedSetupSupported:boolean;agents:{agent:DetectedAgent;setup:'managed'|'manual'|'healthOnly';executable:{path:string;source:'path'|'codexStandalone'}|null;profiles:Profile[]}[];truncated:boolean};
function managedAgent(agent:DetectedAgent):Agent{return(agent==='kimi'?'kimi-code':agent) as Agent;}
const managed=new Set<string>(['claude','codex','droid','gemini','cursor','opencode','cline']);
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new LocalUiError('hooksInvalid');return value as Record<string,unknown>;}
function closed(value:Record<string,unknown>,keys:string[]){if(Object.keys(value).some(key=>!keys.includes(key)))throw new LocalUiError('hooksInvalid');}
function boundedText(value:unknown,maximum=4096):value is string{return typeof value==='string'&&value.length>0&&value.length<=maximum&&!/[\x00-\x1f\x7f]/.test(value);}
// A POSIX path, or on a Windows host a drive path or a UNC share; the companion and the app command apply the same rules.
function absoluteProfile(value:string){
  if(!boundedText(value))return false;
  const dot=(part:string)=>part==='.'||part==='..';
  const drive=/^[A-Za-z]:[\\/](.+)$/s.exec(value),share=/^\\\\([^\\]+)\\[^\\]+\\(.+)$/s.exec(value);
  const rest=drive?.[1]??(share&&!['?','.'].includes(share[1])?share[2]:undefined);
  if(rest!==undefined)return !rest.includes(':')&&!rest.split(/[\\/]/).some(dot);
  return value.startsWith('/')&&!value.split('/').some(dot);
}
export function parseHookDiscovery(value:unknown,expectedVersion:1|2|3|4|5|6=1):Discovery {
  if(![1,2,3,4,5,6].includes(expectedVersion))throw new LocalUiError('hooksInvalid');
  const v=object(value);closed(v,['schemaVersion','supported','managedSetupSupported','agents','truncated']);
  if(v.schemaVersion!==expectedVersion||typeof v.supported!=='boolean'||typeof v.managedSetupSupported!=='boolean'||typeof v.truncated!=='boolean'||!Array.isArray(v.agents)||v.agents.length>13||(!v.supported&&(v.managedSetupSupported||v.agents.length)))throw new LocalUiError('hooksInvalid');
  const seen=new Set<string>();
  const agents=v.agents.map(raw=>{
    const a=object(raw),id=a.agent;closed(a,['agent','setup','executable','profiles']);
    if(typeof id!=='string'||!Object.hasOwn(providers,id)||seen.has(id)||(id==='grok'&&expectedVersion<5)||(id==='antigravity'&&expectedVersion<6)||!(((managed.has(id)||(expectedVersion>=2&&id==='copilot')||(expectedVersion>=3&&id==='amp')||(expectedVersion>=4&&id==='kimi')||(expectedVersion>=5&&id==='grok')||(expectedVersion>=6&&id==='antigravity'))?['managed','manual']:id==='aider'?['healthOnly']:['manual']) as unknown[]).includes(a.setup)||!Array.isArray(a.profiles)||a.profiles.length>8)throw new LocalUiError('hooksInvalid');
    seen.add(id);
    let executable:Discovery['agents'][number]['executable']=null;
    if(a.executable!==null){const e=object(a.executable);closed(e,['path','source']);if(!boundedText(e.path)||!absoluteProfile(e.path)||!['path','codexStandalone'].includes(e.source as string)||(e.source==='codexStandalone'&&id!=='codex'))throw new LocalUiError('hooksInvalid');executable={path:e.path,source:e.source as 'path'|'codexStandalone'};}
    const paths=new Set<string>();
    const profiles=a.profiles.map(rawProfile=>{const p=object(rawProfile);closed(p,['path','source','state']);if(!['directory','missing','unavailable','invalid'].includes(p.state as string)||!boundedText(p.source,64)||(p.path!==null&&!boundedText(p.path))||((p.state==='directory'||p.state==='missing')&&(typeof p.path!=='string'||!absoluteProfile(p.path))))throw new LocalUiError('hooksInvalid');const key=JSON.stringify([p.path,p.source]);if(paths.has(key))throw new LocalUiError('hooksInvalid');paths.add(key);return {path:p.path,source:p.source,state:p.state} as Profile;});
    return {agent:id as DetectedAgent,setup:a.setup as Discovery['agents'][number]['setup'],executable,profiles};
  });
  const result:Discovery={schemaVersion:expectedVersion,supported:v.supported,managedSetupSupported:v.managedSetupSupported,agents,truncated:v.truncated};
  if(new TextEncoder().encode(JSON.stringify(result)).length>65536)throw new LocalUiError('hooksInvalid');
  return result;
}
type LocalEvent={state:'received';lastEventAt:number}|{state:'none'|'notChecked'};
type Status={supported:boolean;reason?:'HooksAclUnsupported'|'HooksDroidStandaloneRequired'|'HooksKimiConfigRequired'|'HooksAmpShadow'|'HooksForeignRecord';state:null|'prepared'|'configured'|'removed'|'conflict';installPlan?:string;removePlan?:string;localEvent?:LocalEvent};
/** Additive and advisory: an absent, newer or malformed report from the companion reads as not checked and never fails the status. */
function parseLocalEvent(value:unknown):LocalEvent|undefined{
  const report=value as {schemaVersion?:unknown;localEvent?:{state?:unknown;lastEventAt?:unknown}}|null|undefined;
  const event=report?.schemaVersion===1?report.localEvent:undefined;
  if(event?.state==='none'||event?.state==='notChecked')return {state:event.state};
  const at=event?.state==='received'&&typeof event.lastEventAt==='string'?Date.parse(event.lastEventAt):NaN;
  return Number.isFinite(at)?{state:'received',lastEventAt:at}:undefined;
}
export function parseHookStatus(value:unknown,expectedAgent?:Agent):Status {
  if(!value || typeof value!=='object')throw new LocalUiError('hooksInvalid');
  const v=value as Record<string,unknown>;
  if(v.schemaVersion!==1 || typeof v.supported!=='boolean' || v.reporting!=='notChecked' || v.trust!=='notChecked')throw new LocalUiError('hooksInvalid');
  if(!v.supported){if(v.reason!=='HooksAclUnsupported' && v.reason!=='HooksForeignRecord' && v.reason!=='HooksDroidStandaloneRequired' && !(v.reason==='HooksKimiConfigRequired'&&expectedAgent==='kimi-code'))throw new LocalUiError('hooksInvalid');return {supported:false,state:null,reason:v.reason};}
  if(![null,'prepared','configured','removed','conflict'].includes(v.state as null))throw new LocalUiError('hooksInvalid');
  if(v.reason==='HooksAmpShadow'){
    if(expectedAgent!=='amp'||v.agent!=='amp'||v.state==='conflict'||v.installPlan!==null||typeof v.removePlan!=='string'||!/^[a-f0-9]{64}$/.test(v.removePlan))throw new LocalUiError('hooksInvalid');
    return {supported:true,state:v.state as Status['state'],reason:'HooksAmpShadow',removePlan:v.removePlan,localEvent:parseLocalEvent(v.readiness)};
  }
  if(v.state==='conflict')return {supported:true,state:'conflict',localEvent:parseLocalEvent(v.readiness)};
  if(![v.installPlan,v.removePlan].every(plan=>typeof plan==='string' && /^[a-f0-9]{64}$/.test(plan)))throw new LocalUiError('hooksInvalid');
  return {supported:true,state:v.state as Status['state'],installPlan:v.installPlan as string,removePlan:v.removePlan as string,localEvent:parseLocalEvent(v.readiness)};
}
/** Hook setup failures from the companion read `lazysh-agent: <Kind>: operation failed`; show what to do, never the kind. */
const hookErrors:Readonly<Record<string,'hooksForeignRecord'|'hooksErrStale'|'hooksErrBusy'|'hooksErrConfiguration'|'hooksErrUnsafeFile'|'hooksErrBinary'|'hooksErrRecord'|'hooksErrForeignPlugin'>>={
  HooksForeignRecord:'hooksForeignRecord',HooksForeignPlugin:'hooksErrForeignPlugin',HooksBusy:'hooksErrBusy',
  HooksStalePlan:'hooksErrStale',HooksChangedFile:'hooksErrStale',HooksChangedBinary:'hooksErrStale',HooksChangedGroup:'hooksErrStale',HooksChangedRecord:'hooksErrStale',HooksChangedStage:'hooksErrStale',HooksConflict:'hooksErrStale',
  HooksInvalidConfiguration:'hooksErrConfiguration',HooksInvalidRecord:'hooksErrRecord',HooksModifiedRecord:'hooksErrRecord',
  HooksUnsafeFile:'hooksErrUnsafeFile',HooksUnsafeLock:'hooksErrUnsafeFile',HooksUnhandledAcl:'hooksErrUnsafeFile',HooksReadOnlyConfiguration:'hooksErrUnsafeFile',
  HooksUnsafeBinary:'hooksErrBinary',HooksInvalidBinary:'hooksErrBinary',
};
function hookError(error:unknown):UiErrorCause{
  const cause=captureUiError(error);
  const kind=typeof cause==='string'?/lazysh-agent: (Hooks\w+):/.exec(cause)?.[1]:undefined;
  return kind?new LocalUiError(hookErrors[kind]??'hooksErrGeneric'):cause;
}
export default function CompanionHooksPanel({sessionId,visible,reveal}:{sessionId:string;visible:boolean;reveal?:Readonly<{sessionId:string}>}) {
  useUi();const api=useProtectedApi(nativeApi),{access,mounted}=useMountedAccess();
  const [agent,setAgent]=useState<Agent|''>(''),[profile,setProfile]=useState(''),[status,setStatus]=useState<Status>(),[busy,setBusy]=useState(false),[error,setError]=useState<UiErrorCause>(''),[uncertain,setUncertain]=useState(false);
  const [opened,setOpened]=useState(false),[discovery,setDiscovery]=useState<Discovery>(),[detecting,setDetecting]=useState(false),[discoveryError,setDiscoveryError]=useState(false);
  const discoveryRevision=useRef(0);
  const revision=useRef(0),flight=useRef<number|null>(null);
  const disclosure=useRef<HTMLDetailsElement>(null),inspect=useRef<HTMLButtonElement>(null),focusInspection=useRef(false);
  const selection=useRef({sessionId,visible,agent,profile});selection.current={sessionId,visible,agent,profile};
  useEffect(()=>{
    const current=selection.current;
    if(!reveal || reveal.sessionId!==current.sessionId || !current.visible || !mounted.current || !access.current())return;
    if(disclosure.current){disclosure.current.open=true;setOpened(true);}
    disclosure.current?.querySelector('summary')?.focus();
  },[reveal]);
  // A layout effect: a passive one leaves its updates pending after each keystroke, and React gives up after 50 in a row.
  useLayoutEffect(()=>{revision.current++;flight.current=null;setBusy(false);setStatus(undefined);setError('');setUncertain(false);},[sessionId,visible,agent,profile]);
  useEffect(()=>{
    const id=++discoveryRevision.current;setDiscovery(undefined);setDiscoveryError(false);setDetecting(false);
    if(!visible||!opened||!access.current())return;
    const owns=()=>mounted.current&&access.current()&&id===discoveryRevision.current&&selection.current.visible&&selection.current.sessionId===sessionId&&disclosure.current?.open;
    setDetecting(true);
    void (async()=>{
      // Newest first; only a companion that rejects the schema falls back, never a malformed or failed answer.
      for(const version of [6,5,4,3,2] as const){
        try {
          const value=await api.companionHookDiscovery(sessionId,version);
          if(owns())setDiscovery(parseHookDiscovery(value,version));
          return;
        } catch(error){
          if(!owns())return;
          if(version===2||!error||typeof error!=='object'||!('kind' in error)||error.kind!=='remote_command_failed')throw error;
        }
      }
    })().catch(()=>{if(owns())setDiscoveryError(true);}).finally(()=>{if(owns())setDetecting(false);});
    return ()=>{discoveryRevision.current++;};
  },[sessionId,visible,opened]);
  useEffect(()=>{setAgent('');setProfile('');},[sessionId]);
  useEffect(()=>{if(!focusInspection.current)return;focusInspection.current=false;if(visible&&access.current()&&disclosure.current?.open)inspect.current?.focus();},[agent,profile]);
  function selectDetected(candidate:Discovery['agents'][number],target:Profile,index:number){
    if(busy||!visible||!disclosure.current?.open||!access.current()||!discovery?.managedSetupSupported||candidate.setup!=='managed'||target.state!=='directory'||!target.path||!absoluteProfile(target.path)||(candidate.agent==='kimi'&&index>0))return;
    revision.current++;setStatus(undefined);setError('');setUncertain(false);
    if(agent===managedAgent(candidate.agent)&&profile===target.path){focusInspection.current=false;setAgent('');setProfile('');return;}
    focusInspection.current=true;setAgent(managedAgent(candidate.agent));setProfile(target.path);
  }
  const copilotSupported=!!discovery&&discovery.schemaVersion>=2&&discovery.supported&&discovery.managedSetupSupported;
  const ampSupported=!!discovery&&discovery.schemaVersion>=3&&discovery.supported&&discovery.managedSetupSupported;
  const kimiSupported=!!discovery&&discovery.schemaVersion>=4&&discovery.supported&&discovery.managedSetupSupported;
  const antigravitySupported=discovery?.schemaVersion===6&&discovery.supported&&discovery.managedSetupSupported;
  const grokSupported=!!discovery&&discovery.schemaVersion>=5&&discovery.supported&&discovery.managedSetupSupported;
  const providerCapable=agent==='antigravity'?antigravitySupported:agent==='grok'?grokSupported:agent==='amp'?ampSupported:agent==='kimi-code'?kimiSupported:agent!=='copilot'||copilotSupported;
  // A host qualifies providers one by one: a Windows host manages only Claude Code, Copilot CLI, Gemini CLI and the plugin providers and lists the rest as manual.
  const hostManual=!!agent&&providerCapable&&discovery?.agents.find(candidate=>managedAgent(candidate.agent)===agent)?.setup==='manual';
  const providerAllowed=providerCapable&&!hostManual;
  async function run(action:'status'|'install'|'remove') {
    if(!providerAllowed || flight.current!==null || !visible || !access.current() || !agent || !absoluteProfile(profile) || discovery?.managedSetupSupported===false)return;
    const expectedPlan=action==='install'?status?.installPlan:status?.removePlan;
    if(action!=='status' && !expectedPlan)return;
    const id=++revision.current;flight.current=id;setBusy(true);setError('');setUncertain(false);
    const owns=()=>mounted.current && access.current() && revision.current===id && selection.current.visible && selection.current.sessionId===sessionId && selection.current.agent===agent && selection.current.profile===profile;
    try {
      const response=await api.companionHooks(sessionId,{agent,action,profileRoot:profile,...(action==='status'?{}:{expectedPlan})});
      if(!owns())return;
      if(action==='status')setStatus(parseHookStatus(response,agent));
      else {
        setStatus(undefined);
        const value=response as {schemaVersion?:unknown;outcome?:{status?:unknown};reporting?:unknown;trust?:unknown};
        if(value?.schemaVersion!==1 || value.reporting!=='notChecked' || value.trust!=='notChecked' || !['configured','reused','removed','absent','uncertain'].includes(value.outcome?.status as string))throw new LocalUiError('hooksInvalid');
        if(value.outcome?.status==='uncertain')setUncertain(true);
        else {const refreshed=await api.companionHooks(sessionId,{agent,action:'status',profileRoot:profile});if(owns())setStatus(parseHookStatus(refreshed,agent));}
      }
    } catch(error){if(owns()){setStatus(undefined);setError(hookError(error));}}
    finally {if(owns())setBusy(false);if(flight.current===id)flight.current=null;}
  }
  return <details ref={disclosure} className="companion-install" onToggle={()=>setOpened(disclosure.current?.open??false)} hidden={!visible} aria-label={t('hooksTitle')}>
    <summary><span className="settings-icon" data-tone="2" aria-hidden="true"><Webhook size={17}/></span>{t('hooksTitle')}</summary>
    <section aria-label={t('hooksDetected')}>
      {detecting&&<p className="agent-note" role="status">{t('hooksDetecting')}</p>}
      {discoveryError&&<p className="agent-note" role="status">{t('hooksDetectionUnavailable')}</p>}
      {discovery&&!discovery.supported&&<p className="agent-note">{t('hooksDetectionUnavailable')}</p>}
      {discovery?.supported&&<>
        {!discovery.managedSetupSupported&&<p className="agent-note">{t('hooksUnsupported')}</p>}
        {discovery.agents.length===0&&<p className="agent-note">{t('hooksNoneDetected')}</p>}
        <div role="list" aria-label={t('hooksDetected')} style={{display:'grid',gap:6,maxHeight:'min(34dvh, 260px)',overflowY:'auto',overscrollBehavior:'contain'}}>
          {discovery.agents.flatMap(candidate=>(candidate.profiles.length?candidate.profiles:[{path:null,source:'',state:'unavailable'} as Profile]).map((target,index)=>{
            // Kimi lists its current profile first; the legacy 1.52 profile is metadata only.
            const enabled=discovery.managedSetupSupported&&candidate.setup==='managed'&&target.state==='directory'&&!!target.path&&absoluteProfile(target.path)&&(candidate.agent!=='kimi'||index===0);
            return <div role="listitem" key={`${candidate.agent}:${index}`}><button type="button" className="subtle-button" style={{display:'block',width:'100%',minHeight:44,textAlign:'left',overflowWrap:'anywhere',whiteSpace:'normal',lineHeight:1.4,borderColor:agent===managedAgent(candidate.agent)&&profile===target.path?'var(--theme-accent)':undefined}} disabled={busy||!enabled} aria-pressed={agent===managedAgent(candidate.agent)&&profile===target.path} onClick={()=>selectDetected(candidate,target,index)}>
              <strong>{providers[candidate.agent]}</strong>{' · '}{t(candidate.executable?'hooksExecutableFound':'hooksExecutableMissing')}
              <br/>{target.path&&<code>{target.path}</code>}{target.path&&' · '}{target.source&&<>{target.source} · </>}{t(target.state==='directory'?'hooksProfileFound':target.state==='missing'?'hooksProfileMissing':'hooksProfileUnavailable')}
              {candidate.setup!=='managed'&&<> · {t(candidate.setup==='healthOnly'?'hooksHealthOnly':'hooksManualOnly')}</>}
            </button></div>;
          }))}
        </div>
        {discovery.truncated&&<p className="agent-note">{t('hooksDiscoveryTruncated')}</p>}
      </>}
    </section>
    <p className="agent-note">{t('hooksManualPath')}</p>
    <div className="tool-bar">
      <label>{t('hooksProvider')}<select value={agent} disabled={busy} onChange={e=>setAgent(e.target.value as Agent|'')}><option value="">{t('hooksChooseProvider')}</option><option value="codex">Codex</option><option value="claude">Claude Code</option><option value="droid">Droid</option><option value="gemini">Gemini CLI</option><option value="cursor">Cursor CLI</option><option value="opencode">OpenCode</option><option value="cline">Cline CLI</option><option value="copilot" disabled={!copilotSupported}>GitHub Copilot CLI</option><option value="amp" disabled={!ampSupported}>Amp</option><option value="kimi-code" disabled={!kimiSupported}>Kimi Code</option><option value="grok" disabled={!grokSupported}>Grok Build</option><option value="antigravity" disabled={!antigravitySupported}>Antigravity</option></select></label>
      <label>{t('hooksProfile')}<input value={profile} disabled={busy} autoCapitalize="none" autoCorrect="off" placeholder={!agent?t('hooksProfilePlaceholder'):agent==='codex'?'/home/user/.codex':agent==='claude'?'/home/user/.claude':agent==='droid'?'/home/user/.factory':agent==='gemini'?'/home/user/.gemini':agent==='cursor'?'/home/user/.cursor':agent==='cline'?'/home/user/.cline':agent==='copilot'?'/home/user/.copilot':agent==='amp'?'/home/user/.config/amp':agent==='kimi-code'?'/home/user/.kimi-code':agent==='antigravity'?'/home/user/.gemini/config':agent==='grok'?'/home/user/.grok':'/home/user/.config/opencode'} onChange={e=>setProfile(e.target.value)}/></label>
      <button ref={inspect} className="subtle-button" disabled={busy || !providerAllowed || !agent || !absoluteProfile(profile) || discovery?.managedSetupSupported===false} onClick={()=>void run('status')}>{t('hooksInspect')}</button>
    </div>
    {hostManual&&<p className="agent-note" role="status">{t('hooksProviderUnqualified')}</p>}
    {agent==='copilot'&&!copilotSupported&&<p className="agent-note" role="status">{t('hooksCopilotCapability')}</p>}
    {agent==='amp'&&!ampSupported&&<p className="agent-note" role="status">{t('hooksAmpCapability')}</p>}
    {agent==='kimi-code'&&!kimiSupported&&<p className="agent-note" role="status">{t('hooksKimiCodeCapability')}</p>}
    {agent==='antigravity'&&!antigravitySupported&&<p className="agent-note" role="status">{t('hooksAntigravityCapability')}</p>}
    {agent==='grok'&&!grokSupported&&<p className="agent-note" role="status">{t('hooksGrokCapability')}</p>}
    {status?.reason==='HooksAmpShadow'&&<p className="agent-note" role="status">{t('hooksAmpShadow')}</p>}
    {status && <p className="agent-note" role="status">{t(!status.supported?(status.reason==='HooksDroidStandaloneRequired'?'hooksDroidStandaloneRequired':status.reason==='HooksKimiConfigRequired'?'hooksKimiCodeConfigRequired':status.reason==='HooksForeignRecord'?'hooksForeignRecord':'hooksUnsupported'):status.state==='conflict'?'hooksConflict':status.state==='configured'?'hooksConfigured':'hooksNotConfigured')}</p>}
    {status?.supported && <ul className="agent-note" aria-label={t('hooksReadinessTitle')} style={{margin:0,paddingLeft:'1.2em'}}>
      {([['hooksReadinessCompanion',t('hooksReadinessYes')],['hooksReadinessHooks',t(status.state==='configured'?'hooksReadinessYes':status.state==='conflict'?'hooksReadinessConflict':'hooksReadinessNo')],['hooksReadinessReloaded',t('hooksReadinessNotChecked')],['hooksReadinessTrusted',t('hooksReadinessNotChecked')],['hooksReadinessEvent',status.localEvent?.state==='received'?t('hooksReadinessLastEvent',{time:formatDateTime(status.localEvent.lastEventAt)}):t(status.localEvent?.state==='none'?'hooksReadinessNone':'hooksReadinessNotChecked')],['hooksReadinessPane',t('hooksReadinessNotChecked')],['hooksReadinessRemote',t('hooksReadinessNotChecked')]] as const).map(([label,value])=><li key={label}>{t(label)}: {value}</li>)}
    </ul>}
    {status?.supported && status.state==='configured' && status.localEvent?.state==='none' && <p className="agent-note">{t('hooksReadinessSilent')}</p>}
    {status?.supported && providerAllowed && discovery?.managedSetupSupported!==false && status.state!=='conflict' && <div className="tool-bar"><button className="subtle-button" disabled={busy||!status.installPlan} onClick={()=>void run('install')}>{t('hooksInstall')}</button><button className="subtle-button" disabled={busy||!status.removePlan} onClick={()=>void run('remove')}>{t('hooksRemove')}</button></div>}
    {uncertain && <p className="agent-note" role="alert">{t('hooksUncertain')}</p>}
    {error && <p className="agent-note inline-error" role="alert">{uiErrorText(error)}</p>}
    <p className="agent-note">{t(status?.supported && status.state==='configured' ? agent==='codex'?'hooksCodexGuide':agent==='claude'?'hooksClaudeGuide':agent==='opencode'?'hooksOpenCodeGuide':agent==='cline'?'hooksClineGuide':agent==='copilot'?'hooksCopilotGuide':agent==='amp'?'hooksAmpGuide':agent==='kimi-code'?'hooksKimiCodeGuide':agent==='grok'?'hooksGrokGuide':agent==='antigravity'?'hooksAntigravityGuide':'hooksTrust' : 'hooksTrust')}</p>
  </details>;
}
