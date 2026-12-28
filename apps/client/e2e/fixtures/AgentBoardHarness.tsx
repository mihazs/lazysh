import {agentBoardContainer} from './agentBoardContainer';
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {t} from '../../src/i18n/core';
import AgentPanel from '../../src/AgentPanel';
import {accessSnapshot,acknowledgeAccessReady,applyAccessStatus} from '../../src/access';
import {agentApproval,agentBoardRecord,agentBoardSession,companionSettings,notificationPolicy,inactiveBoardDisplay} from '../../src/test/agentBoardData';

/** Real board with synthetic host records and deliberately held native decisions. */
export function mountAgentBoard(host?:{key:string;label:string}, withSchedule=false){
  const calls:{command:string;args:unknown}[]=[];
  let hostSettings:typeof companionSettings & {autoUpdate?:{revision:number;policy:'install'|'notify'|'off'}}={...companionSettings};
  let conflict=false;
  let timerFailure=false;
  let schedule={schemaVersion:1,revision:2,policy:'install',channel:'stable',intervalHours:24,window:null as string|null,timer:{kind:'systemd',supported:true,installed:false,enabled:false,drift:false}};
  let hostBrowser={schemaVersion:1,revision:0,hostBrowserEnabled:false};
  let keptProfile=true;
  let reports=[agentBoardRecord];
  let update:{state:string;from:string;to:string;reason?:string}|undefined;
  let notice:{version:string;available:string|null}|undefined;
  let companion:string|undefined;
  const approval=agentApproval();let decided=false;let finish!:(value:unknown)=>void;
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked:false,reason:'Synthetic agent board authority',generation:String(BigInt(accessSnapshot().status?.generation??'0')+1n),nonce:'c'.repeat(64)});
  acknowledgeAccessReady(accessSnapshot().epoch);
  Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,value:{transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command:string,args:unknown)=>{
    calls.push({command,args});
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:reports,...(update?{update}:{})};
    if(command==='companion_version')return {schemaVersion:1,version:companion??null,installable:true};
    if(command==='install_companion'){companion=undefined;return {};}
    if(command==='agent_approvals')return {schemaVersion:1,requests:decided?[]:[approval]};
    if(command==='get_companion_settings')return withSchedule?{...hostSettings,autoUpdate:{revision:schedule.revision,policy:schedule.policy}}:hostSettings;
    if(command==='get_companion_schedule'&&withSchedule)return schedule;
    if(command==='update_companion_schedule'&&withSchedule){const {expectedRevision,...change}=(args as {change:{expectedRevision:number;intervalHours?:number;window?:string}}).change;if(expectedRevision!==schedule.revision)throw {message:'SettingsConflict'};schedule={...schedule,...change,window:change.window==='none'?null:change.window??schedule.window,revision:schedule.revision+1};return schedule;}
    if(command==='set_companion_timer'&&withSchedule){if(timerFailure){timerFailure=false;throw {message:'scheduler unavailable'};}const {enabled}=(args as {enabled:boolean});schedule={...schedule,timer:{...schedule.timer,enabled,installed:enabled}};return schedule;}
    if(command==='companion_update_notice')return notice??null;
    if(command==='get_notification_policy')return notificationPolicy;
    if(command==='get_account_quota_policy')return {schemaVersion:1,revision:0,accountQuotaEnabled:true,collectorEnabled:true,collectorIntervalMinutes:30};
    if(command==='update_companion_settings'){
      if(conflict){conflict=false;throw {message:'SettingsConflict'};}
      const {expectedRevision:_,autoUpdate,...settings}=(args as {settings:Omit<typeof hostSettings,'autoUpdate'> & {expectedRevision:number;autoUpdate?:{expectedRevision:number;policy:'install'|'notify'|'off'}}}).settings;
      hostSettings={...hostSettings,...settings,revision:hostSettings.revision+1,...(autoUpdate?{autoUpdate:{revision:autoUpdate.expectedRevision+1,policy:autoUpdate.policy}}:{})};
      return hostSettings;
    }
    if(command==='get_host_browser_settings')return hostBrowser;
    if(command==='update_host_browser_settings'){const {hostBrowserEnabled}=(args as {settings:{hostBrowserEnabled:boolean}}).settings;hostBrowser={...hostBrowser,revision:hostBrowser.revision+1,hostBrowserEnabled};return hostBrowser;}
    if(command==='host_browser_clear_data'){const answer={schemaVersion:1,cleared:keptProfile};keptProfile=false;return answer;}
    if(command==='resolve_agent_approval')return new Promise(resolve=>{finish=resolve;});
    if(command==='board_keep_awake_status')return inactiveBoardDisplay;
    throw new Error('Unexpected agent board fixture command');
  }}});
  const container=agentBoardContainer();
  const root=createRoot(container);
  function Fixture() {
    const [target,setTarget]=useState<HTMLDivElement|null>(null),[opened,setOpened]=useState(false);
    return <><button onClick={()=>setOpened(true)}>{t('agentsSetupAction')}</button><AgentPanel sessionId={agentBoardSession} inboxSessions={[{id:agentBoardSession,hostId:agentBoardSession,name:'Board host',connected:true}]} hostKey={host?.key} hostLabel={host?.label} settingsTarget={target} settingsActive={opened} onOpenSetup={()=>setOpened(true)}/><div ref={setTarget} hidden={!opened}/></>;
  }
  root.render(<Fixture/>);
  return {calls,setSchedule(next:Partial<typeof schedule>){schedule={...schedule,...next};},failNextTimer(){timerFailure=true;},setUpdateNotice(next?:typeof notice){notice=next;if(next && !hostSettings.autoUpdate)hostSettings={...hostSettings,autoUpdate:{revision:1,policy:'notify'}};},setCompanionSettings(next:typeof hostSettings){hostSettings=next;},failNextCompanionSave(){conflict=true;},setReports(rows:typeof reports){reports=rows;},setUpdate(next?:typeof update){update=next;},setCompanionVersion(next?:string){companion=next;},complete(){decided=true;finish({schemaVersion:1,accepted:true});},dispose(){root.unmount();container.remove();}};
}
