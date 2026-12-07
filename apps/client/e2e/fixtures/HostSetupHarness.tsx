import {agentBoardContainer} from './agentBoardContainer';
import {createRoot} from 'react-dom/client';
import type {Host} from '../../src/bridge';
import HostSetupCard from '../../src/HostSetupCard';
import HostSetupSection from '../../src/HostSetupSection';
import {accessSnapshot,acknowledgeAccessReady,applyAccessStatus} from '../../src/access';

/** The first-connect card against a fake host: a companion that is absent until installed, and a shim that is off until enabled. */
export function mountHostSetup(host:{key:string;label:string;agents?:string[];/** The fake release lists a managed Herdr for this host. */herdrRelease?:boolean}) {
  const calls:{command:string;args:unknown}[]=[];
  // The fake host outlives a reconnection: what was installed stays installed.
  const fake=((window as unknown as {fakeHost?:{companion:boolean;shim:boolean;hooks:string[];herdr:boolean;defaultMultiplexer?:Host['defaultMultiplexer']}}).fakeHost??={companion:false,shim:false,hooks:[],herdr:false});
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked:false,reason:'Synthetic host setup authority',generation:String(BigInt(accessSnapshot().status?.generation??'0')+1n),nonce:'d'.repeat(64)});
  acknowledgeAccessReady(accessSnapshot().epoch);
  const report=(action:string)=>({status:'report',schemaVersion:1,action,version:'9.9.9',complete:true,recorded:{shim:fake.shim,hooks:fake.hooks},items:{shim:{state:fake.shim?'installed':'absent',reason:null},hooks:(host.agents??[]).map(agent=>({agent,state:fake.hooks.includes(agent)?'installed':'absent',profileRoot:`/home/me/.${agent}`}))}});
  Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,value:{transformCallback:()=>1,unregisterCallback:()=>{},invoke:async(command:string,args:{request?:{action:string;shim?:boolean;hooks?:string[];purge?:boolean}})=>{
    calls.push({command,args});
    if(command==='install_companion'){fake.companion=true;return {schemaVersion:1,status:'installed',version:'9.9.9',path:'/home/me/.local/share/lazysh/companion/lazysh-agent',cleanup:'complete'};}
    if(command==='managed_herdr_offer')return {offered:!!host.herdrRelease&&!fake.herdr&&!fake.defaultMultiplexer};
    if(command==='install_setup_managed_herdr'){
      fake.herdr=true;
      fake.defaultMultiplexer={kind:'herdr',name:'main',backend:'managed'};
      return {install:{schemaVersion:1,status:'installed',version:'9.9.9',path:'/home/me/.local/share/lazysh/herdr/herdr',cleanup:'complete'},selected:true};
    }
    if(command==='companion_setup'){
      if(!fake.companion)return {status:'companionTooOld'};
      if(args.request?.action==='apply'&&args.request.shim)fake.shim=true;
      if(args.request?.action==='apply')fake.hooks.push(...(args.request.hooks??[]));
      if(args.request?.action==='uninstall'){fake.shim=false;fake.hooks=[];if(args.request.purge)fake.companion=false;}
      return report(args.request!.action);
    }
    throw new Error('Unexpected host setup fixture command');
  }}});
  const container=agentBoardContainer();container.className='host-setup-fixture';
  const root=createRoot(container);
  root.render(<><HostSetupCard sessionId="owned-session" host={host.key} label={host.label} visible/><HostSetupSection session={{id:'owned-session',hostName:host.label}}/></>);
  return {calls,fake,dispose(){root.unmount();container.remove();}};
}
