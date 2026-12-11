import {expect,test,type Page} from '@playwright/test';
import {installNativeBridge} from './nativeBridge';
import {openLocalFromConnections} from './localTerminal';
import {companionSettings} from '../../src/test/agentBoardData';

declare global { interface Window { companionCalls:{command:string;sessionId:unknown}[];reportedEvents:number;localConnects:number;localLaunchCalls:{command:string;sessionId:unknown;request:unknown}[] } }
export const tabs=['local:12345678-1234-4234-8234-123456789abc','local:87654321-1234-4234-8234-123456789abc'];
const report={sessionId:'claude-1',agent:'Claude Code',project:'/home/dev/lazysh',state:'needs_attention',updatedAt:'2026-10-25T12:34:56.000Z',summary:'Wants to run the tests',paneId:null,eventCount:1};
const companionCommands=['agent_snapshot','agent_approvals','get_companion_settings','notify_agent_attention'];

/** A local target whose reported tools are `companion`; the bridge records every companion call with the session it names. */
export async function openLocal(page:Page,companion:boolean|undefined,inbox:{monitoring:boolean;notifications:boolean}={monitoring:false,notifications:false},source:string|null=companion?'bundled':null) {
  await installNativeBridge(page);
  await page.addInitScript(({tabs,companion,source,report,settings,inbox,companionCommands})=>{
    window.companionCalls=[];
    window.localConnects=0;
    window.localLaunchCalls=[];
    let launched:{paneId:string;project:string}|undefined;
    window.reportedEvents=1;
    // The plugin trusts the web permission when it is not undecided; the fixture grants it.
    Object.defineProperty(window.Notification,'permission',{get:()=>'granted'});
    localStorage.setItem('lazysh.inbox.v1',JSON.stringify({version:1,...inbox,rows:[],latest:{}}));
    window.nativeFixtureInvoke=async(command,args)=>{
      if(command==='list_hosts')return [];
      if(command==='local_capability')return {available:true,reason:'Synthetic local fixture; no shell runs.',targets:[{id:'default',label:'bash',kind:'posix',tools:{files:false,repository:false,...(companion===undefined?{}:{companion,companionSource:source})}}]};
      if(command==='local_connect')return {sessionId:tabs[window.localConnects++]};
      if(command==='herdr_agent_kinds')return [{kind:'codex',label:'Codex',executable:'codex',prompt:true,installed:true}];
      if(command==='herdr_repository')return {root:'/work/app',main:'/work/app',head:'main',detached:false,worktrees:['/work/app']};
      if(['terminal_launch_plan','terminal_launch_prepare','local_agent_terminal'].includes(command)) {
        window.localLaunchCalls.push({command,sessionId:args.sessionId,request:args.request});
        if(command==='terminal_launch_plan')return {steps:[{stage:'terminal',argv:['codex'],command:"'codex'"}]};
        if(command==='terminal_launch_prepare')return {};
        const request=args.request as {terminalId:string;target:{type:string;path?:string;directory?:string}};
        launched={paneId:`lazysh:${request.terminalId}`,project:(request.target.type==='worktree'?request.target.path:request.target.directory)!};
        return {sessionId:tabs[1]};
      }
      if(command==='agent_reported_history_reference' && launched && args.sessionId===tabs[1] && args.agentSessionId==='local-launched-codex')return {schemaVersion:1,sessionId:'local-launched-codex',status:'available',reference:'7f0d5c1e-8a4b-4e57-9c1a-2b6f3d9e0a11',reportedAt:new Date().toISOString(),paneId:launched.paneId};
      if(command==='agent_reported_conversation' && launched && args.sessionId===tabs[1] && args.reference==='7f0d5c1e-8a4b-4e57-9c1a-2b6f3d9e0a11')return {schemaVersion:1,agent:'codex',view:'active_branch',nextOffset:0,hasMore:false,messages:[
        {id:'p',role:'user',blocks:[{type:'text',text:'hello local'}]},{id:'a',role:'assistant',blocks:[{type:'text',text:'hello from the selected local launch'}]}]};
      if(command.startsWith('plugin:')||['local_resize','local_ack','local_write','local_disconnect','notification_test'].includes(command))return;
      if(command==='account_usage')return {schemaVersion:1,state:'unavailable',source:null,report:null};
      if(command==='board_keep_awake_status')return {available:false,active:false,reason:'Synthetic',epoch:'0/11111111-1111-4111-8111-111111111111',ticket:1};
      if(companionCommands.includes(command)){
        window.companionCalls.push({command,sessionId:args.sessionId});
        if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{...report,eventCount:window.reportedEvents,updatedAt:new Date(Date.parse(report.updatedAt)+window.reportedEvents*60000).toISOString()},...(launched?[{...launched,sessionId:'local-launched-codex',agent:'Codex',state:'done',updatedAt:new Date().toISOString(),summary:'Turn finished',eventCount:1}]:[])]};
        if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
        if(command==='get_companion_settings')return settings;
        return;
      }
      throw new Error(`Unexpected local fixture command: ${command}`);
    };
  },{tabs,companion,source,report,settings:companionSettings,inbox,companionCommands});
  await page.goto('/');
  await openTab(page,1);
}
export async function openTab(page:Page,count:number) {
  await openLocalFromConnections(page,test.info());
  expect(await page.evaluate(()=>window.localConnects)).toBe(count);
}
export const calls=(page:Page,command:string)=>page.evaluate(command=>window.companionCalls.filter(call=>call.command===command),command);

