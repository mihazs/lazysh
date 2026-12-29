import {beforeEach,expect,it,vi} from 'vitest';
const invoke=vi.hoisted(()=>vi.fn().mockResolvedValue(undefined));
vi.mock('@tauri-apps/api/core',()=>({invoke,isTauri:()=>true,Channel:class {onmessage?:unknown;}}));
import {api} from './bridge';
import {registerSessionOutput,disposeSessionOutput} from './pendingSessions';
import { accessSnapshot, acknowledgeAccessReady, applyAccessStatus, bindProtectedApi, captureAccess, StaleAccessError } from './access';
beforeEach(()=>invoke.mockClear());
it('passes typed Mosh entry separately from transport options on the owned native channel',async()=>{
  invoke.mockResolvedValueOnce({sessionId:'composed-mosh'});
  const entry={kind:'tmux' as const,name:'work',tmuxServer:'agents'};
  await api.connectMosh('entry-parent',{},()=>{},entry);
  expect(invoke).toHaveBeenLastCalledWith('connect_mosh',{sessionId:'entry-parent',options:{},cols:100,rows:30,events:expect.any(Object),entry},expect.anything());
});
it('attaches a multiplexer from a local session by starting a local terminal with the typed entry',async()=>{
  invoke.mockResolvedValue({sessionId:'local:attached'});
  await api.attachTmux('local:shell','work',()=>{},'agents');
  await api.attachMultiplexer('local:shell','zellij','dev',()=>{},true);
  expect(invoke.mock.calls.map(([command,args])=>[command,args.attach,args.sessionId])).toEqual([
    ['local_connect',{kind:'tmux',name:'work',tmuxServer:'agents'},undefined],
    ['local_connect',{kind:'zellij',name:'dev',createIfMissing:false},undefined],
  ]);
  invoke.mockClear();
  await api.muxSessions('local:shell');await api.tmuxJumpSnapshot('local:shell');
  expect(invoke.mock.calls.map(([command,args])=>[command,args.sessionId])).toEqual([['list_multiplexer_sessions','local:shell'],['tmux_jump_snapshot','local:shell']]);
});
it.each(['herdr','zellij'] as const)('lets the named Open action of a local session create a %s session',async kind=>{
  invoke.mockResolvedValue({sessionId:'local:attached'});
  await api.attachMultiplexer('local:shell',kind,'new-work',()=>{});
  expect(invoke.mock.calls.at(-1)![1].attach).toEqual({kind,name:'new-work',createIfMissing:true});
});
it('attaches a multiplexer from a WSL session inside that distribution',async()=>{
  invoke.mockResolvedValue({sessionId:'local:attached'});
  await api.attachTmux('local:shell','work',()=>{},undefined,'wsl:Ubuntu');
  await api.attachMultiplexer('local:shell','zellij','dev',()=>{},false,undefined,'wsl:Ubuntu');
  expect(invoke.mock.calls.map(([command,args])=>[command,args.target,args.attach.kind])).toEqual([
    ['local_connect','wsl:Ubuntu','tmux'],
    ['local_connect','wsl:Ubuntu','zellij'],
  ]);
});
it.each(['herdr','zellij'] as const)('passes existing-only intent to remote and local %s attachment',async kind=>{
  invoke.mockResolvedValue({sessionId:'attached'});
  await api.attachMultiplexer('ssh:owned',kind,'work',()=>{},true);
  await api.attachMultiplexer('local:owned',kind,'work',()=>{},true);
  expect(invoke.mock.calls.map(([command,args])=>[command,args.attach ?? {kind:args.kind,name:args.name,createIfMissing:args.createIfMissing}])).toEqual([
    ['attach_multiplexer',{kind,name:'work',createIfMissing:false}],
    ['local_connect',{kind,name:'work',createIfMissing:false}],
  ]);
});
it('sends a pane id with a Jump To request only when a pane row was chosen',async()=>{
  const generation='g'.repeat(36);
  await api.tmuxJump('display',generation,'$1','@2');
  await api.tmuxJump('display',generation,'$1','@2','%3');
  expect(invoke.mock.calls.map(([command,args])=>[command,args])).toEqual([
    ['tmux_jump',{sessionId:'display',generation,targetSessionId:'$1',windowId:'@2'}],
    ['tmux_jump',{sessionId:'display',generation,targetSessionId:'$1',windowId:'@2',paneId:'%3'}],
  ]);
});
it('asks the native side to inspect and open a sign-in page, which checks the tunnel itself',async()=>{
  invoke.mockResolvedValueOnce({host:'idp.example',warnings:[],callbackPorts:[8085],callbackPaths:['/cb']}).mockResolvedValueOnce('notified');
  expect(await api.inspectAuthUrl('https://idp.example/a')).toEqual({host:'idp.example',warnings:[],callbackPorts:[8085],callbackPaths:['/cb']});
  expect(await api.openAuthUrl('s1','https://idp.example/a',{tunnelId:'t1',browser:'system'})).toBe('notified');
  expect(invoke.mock.calls.map(([command,args])=>[command,args])).toEqual([
    ['inspect_auth_url',{url:'https://idp.example/a'}],
    ['open_auth_url',{sessionId:'s1',url:'https://idp.example/a',tunnelId:'t1',browser:'system'}],
  ]);
});
it('sends installation through one protected native command with no renderer URL or binary data',async()=>{
  const progress=vi.fn();
  await api.installCompanion('ssh-installer',progress);
  expect(invoke).toHaveBeenCalledWith('install_companion',{sessionId:'ssh-installer',progress:expect.any(Object)},expect.anything());
  expect(Object.keys(invoke.mock.calls[0][1]).sort()).toEqual(['progress','sessionId']);
  const channel=invoke.mock.calls[0][1].progress;
  channel.onmessage({stage:'uploading'});expect(progress).not.toHaveBeenCalled();
  invoke.mockClear();await api.installCompanion('local:wsl:Ubuntu',progress);expect(invoke).toHaveBeenCalledWith('install_companion',{sessionId:'local:wsl:Ubuntu',progress:expect.any(Object)},expect.anything());
  invoke.mockClear();await expect(api.installSetupManagedHerdr('local:owned',progress)).rejects.toThrow('SSH connection');expect(invoke).not.toHaveBeenCalled();
});
it('sends the offline fallback through its own protected command so the default never downloads on the device',async()=>{
  const progress=vi.fn();
  await api.installCompanionFromDevice('ssh-installer',progress);
  expect(invoke).toHaveBeenCalledWith('install_companion_from_device',{sessionId:'ssh-installer',progress:expect.any(Object)},expect.anything());
  expect(Object.keys(invoke.mock.calls[0][1]).sort()).toEqual(['progress','sessionId']);
  invoke.mockClear();await expect(api.installCompanionFromDevice('local:owned',progress)).rejects.toThrow('SSH connection');expect(invoke).not.toHaveBeenCalled();
});
it('sends the read-only check through a protected command',async()=>{
  await api.checkCompanionUpdate('ssh-installer');
  expect(invoke).toHaveBeenLastCalledWith('check_companion_update',{sessionId:'ssh-installer'},expect.anything());
  invoke.mockClear();
  await expect(api.checkCompanionUpdate('local:owned')).rejects.toThrow('SSH connection');
  expect(invoke).not.toHaveBeenCalled();
});
it('sends the rollback through its own protected command with only the session, the version shown and a progress channel',async()=>{
  const progress=vi.fn();
  await api.rollbackCompanion('ssh-installer','1.50.0',progress);
  expect(invoke).toHaveBeenCalledWith('rollback_companion',{sessionId:'ssh-installer',expectedPrevious:'1.50.0',progress:expect.any(Object)},expect.anything());
  expect(Object.keys(invoke.mock.calls[0][1]).sort()).toEqual(['expectedPrevious','progress','sessionId']);
  invoke.mockClear();await expect(api.rollbackCompanion('local:owned','1.50.0',progress)).rejects.toThrow('SSH connection');expect(invoke).not.toHaveBeenCalled();
});
it('sends the managed Herdr install and removal as protected commands that carry only the session and never a path or command',async()=>{
  const progress=vi.fn();
  await api.installManagedHerdr('ssh-herdr',progress);
  expect(invoke).toHaveBeenCalledWith('install_managed_herdr',{sessionId:'ssh-herdr',progress:expect.any(Object)},expect.anything());
  expect(Object.keys(invoke.mock.calls[0][1]).sort()).toEqual(['progress','sessionId']);
  invoke.mockClear();await api.removeManagedHerdr('ssh-herdr');
  expect(invoke).toHaveBeenCalledWith('remove_managed_herdr',{sessionId:'ssh-herdr'},expect.anything());
  // A local session sends the same two commands: the app installs on this device.
  invoke.mockClear();await api.installManagedHerdr('local:owned',progress);await api.removeManagedHerdr('local:owned');
  expect(invoke.mock.calls.map(([command,args])=>[command,args.sessionId])).toEqual([['install_managed_herdr','local:owned'],['remove_managed_herdr','local:owned']]);
});
it('asks whether the managed Herdr may be offered with only the session, and reads a strict boolean',async()=>{
  invoke.mockResolvedValueOnce({offered:true}).mockResolvedValueOnce({offered:'yes'});
  expect(await api.managedHerdrOffer('ssh-herdr')).toBe(true);
  expect(invoke).toHaveBeenCalledWith('managed_herdr_offer',{sessionId:'ssh-herdr'},expect.anything());
  await expect(api.managedHerdrOffer('ssh-herdr')).rejects.toThrow('Invalid managed Herdr offer');
  invoke.mockClear();await expect(api.managedHerdrOffer('local:owned')).rejects.toThrow('SSH connection');
  expect(invoke).not.toHaveBeenCalled();
});
it('submits a complete sequence through one protected native request for either transport',async()=>{
  for (const [id,command] of [['local:sequence','local_write'],['ssh-sequence','write_stdin']]) {
    await api.writeSequence(id,['\x02','T']);
    expect(invoke).toHaveBeenLastCalledWith(command,{sessionId:id,data:'',steps:['\x02','T']},expect.anything());
  }
  expect(invoke).toHaveBeenCalledTimes(2);
});
function delayedAdmission() {
  let resolve!:()=>void, reject!:(reason:unknown)=>void;
  invoke.mockImplementationOnce(()=>new Promise<void>((ok,fail)=>{resolve=ok;reject=fail;}));
  return {resolve:()=>resolve(),reject:(reason:unknown)=>reject(reason)};
}
it('drops retired repeat writes waiting for native admission without disturbing later input',async()=>{
  const delayed=delayedAdmission(),id='ordered-repeat';
  let held=true;
  const pending=[
    api.write(id,'first'),
    api.write(id,'\x1b[C',()=>held),
    api.write(id,'\x1b[A',()=>true),
    api.write(id,'last'),
  ];
  expect(invoke).toHaveBeenCalledTimes(1);
  held=false;
  delayed.resolve();
  await Promise.all(pending);
  expect(invoke.mock.calls.map(([,args])=>args.data)).toEqual(['first','\x1b[A','last']);
});
it.each(['ssh-ordered','local:ordered'])('does not let a later Enter overtake delayed native admission for %s',async id=>{
  const delayed=delayedAdmission();
  const steps=[' 01234567','\r'];
  const first=api.write(id,'hold'),last=api.writeSequence(id,steps);
  steps[0]='changed after acceptance';
  await api.write('independent-session','x');
  const before=invoke.mock.calls.map(([,args])=>args.sessionId);
  delayed.resolve();await Promise.all([first,last]);
  expect(before).toEqual([id,'independent-session']);
  expect(invoke.mock.calls.filter(([,args])=>args.sessionId===id).map(([,args])=>[args.data,args.steps])).toEqual([['hold',undefined],['',[' 01234567','\r']]]);
});
it('does not dispatch a queued suffix after a failed native admission and allows a new attempt',async()=>{
  const delayed=delayedAdmission(),id='ordered-failure';
  const pending=Promise.allSettled([api.write(id,'hold'),api.write(id,'\r')]);
  const failure={kind:'backpressure',message:'Owned queue full'};
  delayed.reject(failure);
  expect(await pending).toEqual(Array(2).fill({status:'rejected',reason:failure}));
  expect(invoke).toHaveBeenCalledTimes(1);
  await api.write(id,'fresh');expect(invoke).toHaveBeenCalledTimes(2);
});
it('delivers a burst of terminal keys exactly once before Enter during a slow admission',async()=>{
  const delayed=delayedAdmission(),id='ordered-key-burst';
  const text='Ab_09 漢😀!'.repeat(180);
  const keys=Array.from(text,char=>api.write(id,char));
  const receipts=Promise.allSettled([...keys,api.writeSequence(id,['\x02','T']),api.write(id,'\r')]);
  expect(invoke).toHaveBeenCalledTimes(1);
  delayed.resolve();
  expect((await receipts).filter(result=>result.status==='rejected')).toHaveLength(0);
  const payloads=invoke.mock.calls.map(([,args])=>args);
  expect(payloads.slice(-2).map(({data,steps})=>[data,steps])).toEqual([['',['\x02','T']],['\r',undefined]]);
  const typed=payloads.slice(0,-2).map(({data})=>data);
  expect(typed.join('')).toBe(text);
  expect(typed.length).toBeGreaterThan(2);
  expect(typed.every(data=>data.length<=1024)).toBe(true);
});
it('bounds queued native admissions and refuses the remaining burst after overflow',async()=>{
  const delayed=delayedAdmission(),id='ordered-capacity';
  // Control keys continue to use individual queue slots.
  const pending=Array.from({length:32},()=>api.write(id,'\x13'));
  await expect(api.write(id,'overflow')).rejects.toMatchObject({kind:'backpressure'});
  expect(invoke).toHaveBeenCalledTimes(1);
  delayed.resolve();await pending[0];
  await expect(api.write(id,'later')).rejects.toMatchObject({kind:'backpressure'});
  await Promise.all(pending);
  expect(invoke).toHaveBeenCalledTimes(32);
  await api.write(id,'fresh');expect(invoke).toHaveBeenCalledTimes(33);
});
it('routes local terminal IO exclusively through its native registry',async()=>{
  const id='local:7d019ac3-f86f-41fb-82be-49531d36b459';
  await api.write(id,'hello');await api.resize(id,80,24);await api.ackOutput(id,5);await api.disconnect(id);
  expect(invoke.mock.calls.map(([command])=>command)).toEqual(['local_write','local_resize','local_ack','local_disconnect']);
});
it('preserves the existing SSH terminal IO contract',async()=>{
  await api.write('ssh-id','hello');await api.resize('ssh-id',80,24);await api.ackOutput('ssh-id',5);await api.disconnect('ssh-id');
  expect(invoke.mock.calls.map(([command])=>command)).toEqual(['write_stdin','resize','ack_output','disconnect']);
});
it('rejects local sessions before invoking SSH-only file or transport tools',async()=>{
  const id='local:7d019ac3-f86f-41fb-82be-49531d36b459';
  for(const operation of [()=>api.hostClipboardCopy(id,'receipt'),()=>api.attachDefaultMultiplexer(id,{kind:'tmux',name:'work'},()=>{}),()=>api.connectEt(id,{},()=>{}),()=>api.connectMosh(id,{},()=>{})]) {
    await expect(operation()).rejects.toThrow('requires an SSH connection');
  }
  expect(invoke).not.toHaveBeenCalled();
});
it('sends local uploads to the native host context and keeps the host clipboard for SSH',async()=>{
  const id='local:7d019ac3-f86f-41fb-82be-49531d36b459';
  await api.reserveUpload(id,3);await api.uploadFile(id,'shot.png',[1,2,3],'receipt',true);await api.cancelUpload(id,'receipt');
  expect(invoke.mock.calls.map(([command,args])=>[command,args])).toEqual([['upload_reserve',{sessionId:id,size:3}],['upload_file',{sessionId:id,path:'shot.png',data:[1,2,3],uploadId:'receipt',temporary:true}],['upload_cancel',{sessionId:id,uploadId:'receipt'}]]);
});
it('sends local file reads and Git diffs to the native host context',async()=>{
  const id='local:7d019ac3-f86f-41fb-82be-49531d36b459';
  await api.listDirectory(id,'/');await api.readFile(id,'/a');await api.diff(id,'/repo',true);
  expect(invoke.mock.calls.map(([command,args])=>[command,args])).toEqual([['list_directory',{sessionId:id,path:'/'}],['read_file',{sessionId:id,path:'/a'}],['get_diff',{sessionId:id,path:'/repo',staged:true}]]);
});
it('retains the same terminal channel and ordered output across lock and acknowledges delivered bytes safely',async()=>{
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked:false,reason:'',generation:'1',nonce:'a'.repeat(64)});
  acknowledgeAccessReady(accessSnapshot().epoch);
  const output: number[]=[];
  invoke.mockResolvedValueOnce({sessionId:'same-native-session'});
  await api.connect('host',{},event=>{if(event.type==='data')output.push(...event.data);});
  const events=(invoke.mock.calls[0][1] as {events:{onmessage:(event:unknown)=>void}}).events;
  events.onmessage({type:'data',data:[1]});
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked:true,reason:'',generation:'2'});
  events.onmessage({type:'data',data:[2]});events.onmessage({type:'data',data:[3,4]});
  await api.ackOutput('same-native-session',1);
  expect(invoke).toHaveBeenLastCalledWith('ack_output',{sessionId:'same-native-session',bytes:1});
  expect(output).toEqual([1]);
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked:false,reason:'',generation:'3',nonce:'b'.repeat(64)});
  expect(output).toEqual([1]);acknowledgeAccessReady(accessSnapshot().epoch);
  expect(output).toEqual([1,2,3,4]);
  expect(invoke.mock.calls.filter(([command])=>command==='connect')).toHaveLength(1);
});

it('requests only the typed named default entry through the existing native attachment command',async()=>{
  invoke.mockResolvedValueOnce({sessionId:'named-child'});
  await api.attachDefaultMultiplexer('verified-parent',{kind:'tmux',name:'exact-work'},()=>{});
  expect(invoke).toHaveBeenCalledWith('attach_multiplexer',expect.objectContaining({sessionId:'verified-parent',kind:'tmux',name:'exact-work',createIfMissing:true,cols:100,rows:30}),expect.anything());
  expect(invoke.mock.calls[0][1]).not.toHaveProperty('command');
});

it('opens a launched agent terminal through the native command with the request and no command text',async()=>{
  invoke.mockResolvedValueOnce({sessionId:'agent-child'});
  const request={target:{type:'directory',label:'x',directory:'/srv/x'},agent:{kind:'codex',name:'codex-a1'}};
  await api.agentTerminal('verified-parent',request,()=>{});
  expect(invoke).toHaveBeenLastCalledWith('agent_terminal',expect.objectContaining({sessionId:'verified-parent',request,cols:100,rows:30}),expect.anything());
  expect(invoke.mock.calls.at(-1)?.[1]).not.toHaveProperty('command');
});

it('opens a local session\'s launched agent in a new local terminal through the native command, with the request and no command text',async()=>{
  invoke.mockResolvedValueOnce({sessionId:'local:agent-child'});
  const request={target:{type:'directory',label:'x',directory:'/srv/x'},agent:{kind:'codex',name:'codex-a1'}};
  await api.agentTerminal('local:parent',request,()=>{});
  expect(invoke).toHaveBeenLastCalledWith('local_agent_terminal',expect.objectContaining({sessionId:'local:parent',request,cols:100,rows:30}),expect.anything());
  expect(invoke.mock.calls.at(-1)?.[1]).not.toHaveProperty('command');
});

it.each(['files','hostTools'] as const)('restores %s through a guarded ordinary request without replacing terminal output ownership',async purpose=>{
  const original=vi.fn();registerSessionOutput('original-mosh',original);
  invoke.mockResolvedValueOnce({schemaVersion:1,status:'restored'});
  await (purpose==='files'?api.restoreFileTransfer:api.restoreHostTools)('original-mosh',{privateKey:'owned-ephemeral-key'},{useSavedCredentials:false});
  expect(invoke).toHaveBeenLastCalledWith(purpose==='files'?'restore_file_transfer':'restore_host_tools',{sessionId:'original-mosh',privateKey:'owned-ephemeral-key',useSavedCredentials:false},expect.anything());
  expect(invoke.mock.calls.at(-1)?.[1]).not.toHaveProperty('events');
  disposeSessionOutput('original-mosh');expect(original).toHaveBeenCalledOnce();
});

it('preserves native discovery rejection identity through both guarded layers and lets revocation win',async()=>{
  const generation=BigInt(accessSnapshot().status?.generation??'0')+1n;
  const unlocked={initialized:true,supported:true,enabled:true,locked:false,reason:'',generation:String(generation),nonce:'c'.repeat(64)};
  applyAccessStatus(unlocked);
  const guarded=bindProtectedApi(api,captureAccess());
  const failure=Object.freeze({kind:'remote_command_failed',message:'owned unsupported schema'});
  invoke.mockRejectedValueOnce(failure);
  await expect(guarded.companionHookDiscovery('owned-discovery',2)).rejects.toBe(failure);
  expect(invoke).toHaveBeenLastCalledWith('companion_hook_discovery',{sessionId:'owned-discovery',schemaVersion:2},expect.anything());
  let reject!:(value:unknown)=>void;
  invoke.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}));
  const pending=expect(guarded.companionHookDiscovery('owned-discovery',2)).rejects.toBeInstanceOf(StaleAccessError);
  applyAccessStatus({...unlocked,locked:true,generation:String(generation+1n),nonce:undefined});
  reject(failure);await pending;
  applyAccessStatus({...unlocked,generation:String(generation+2n)});
});
it('sends hook discovery and setup for a local session to the native companion while keeping its SSH-only helpers rejected',async()=>{
  const id='local:7d019ac3-f86f-41fb-82be-49531d36b459';
  await api.companionHookDiscovery(id,3);
  await api.companionHooks(id,{agent:'claude',action:'status',profileRoot:'/home/user/.claude'});
  expect(invoke.mock.calls.map(([command,args])=>[command,args])).toEqual([
    ['companion_hook_discovery',{sessionId:id,schemaVersion:3}],
    ['companion_hooks',{sessionId:id,request:{agent:'claude',action:'status',profileRoot:'/home/user/.claude'}}],
  ]);
  invoke.mockClear();
  for(const operation of [()=>api.connectMosh(id,{},()=>{}),()=>api.connectEt(id,{},()=>{})])await expect(operation()).rejects.toThrow('requires an SSH connection');
  expect(invoke).not.toHaveBeenCalled();
});
it('runs host setup on the host or this device and hands back only a strictly parsed result',async()=>{
  const report={status:'report',schemaVersion:1,action:'apply',version:'1.2.3',complete:true,recorded:{shim:true,hooks:[]},items:{shim:{state:'installed',reason:null},hooks:[]}};
  invoke.mockResolvedValueOnce(report).mockResolvedValueOnce({status:'companionTooOld'}).mockResolvedValueOnce({status:'report'});
  expect(await api.companionSetup('host-1',{action:'apply',shim:true})).toEqual(report);
  expect(await api.companionSetup('local:7',{action:'check'})).toEqual({status:'companionTooOld'});
  await expect(api.companionSetup('host-1',{action:'repair'})).rejects.toThrow('Invalid host setup response');
  expect(invoke.mock.calls.map(([command,args])=>[command,args])).toEqual([
    ['companion_setup',{sessionId:'host-1',request:{action:'apply',shim:true}}],
    ['companion_setup',{sessionId:'local:7',request:{action:'check'}}],
    ['companion_setup',{sessionId:'host-1',request:{action:'repair'}}],
  ]);
});
it('starts a session on the native data path with the core\'s own channel and binds the session it started',async()=>{
  const events={};const bind=vi.fn();
  invoke.mockResolvedValueOnce({sessionId:'local:9'});
  await api.connectLocal(Object.assign(()=>{},{link:{events,bind}}));
  expect(invoke).toHaveBeenLastCalledWith('local_connect',expect.objectContaining({events}),expect.anything());
  expect(invoke.mock.calls.at(-1)![1].events).toBe(events);
  await expect(bind.mock.calls[0][0]).resolves.toBe('local:9');
});
it('binds the failure of a native-path start so the core\'s commands do not wait for a session that never came',async()=>{
  const bind=vi.fn();
  invoke.mockRejectedValueOnce(new Error('refused'));
  await expect(api.connectLocal(Object.assign(()=>{},{link:{events:{},bind}}))).rejects.toThrow('refused');
  await expect(bind.mock.calls[0][0]).rejects.toThrow('refused');
});

it('detaches the renderer callback when a terminal session retires', async () => {
  invoke.mockResolvedValueOnce({sessionId:'local:output-retirement'});
  await api.connectLocal(vi.fn());
  const active=invoke.mock.calls.at(-1)![1].events;
  const deliver=active.onmessage;
  disposeSessionOutput('local:output-retirement');
  expect(active.onmessage).not.toBe(deliver);

});

it('detaches the renderer callback when terminal startup fails', async () => {
  let deliver: unknown;
  invoke.mockImplementationOnce(async (_command, args) => {
    deliver = args.events.onmessage;
    throw new Error('start failed');
  });
  await expect(api.connectLocal(vi.fn())).rejects.toThrow('start failed');
  expect(deliver).toBeTypeOf('function');
  expect(invoke.mock.calls.at(-1)![1].events.onmessage).not.toBe(deliver);
});


it('never reauthorizes queued terminal input across access replacement',async()=>{
  const generation=BigInt(accessSnapshot().status?.generation??'0')+1n;
  const unlocked={initialized:true,supported:true,enabled:true,locked:false,reason:'',generation:String(generation),nonce:'d'.repeat(64)};
  applyAccessStatus(unlocked);
  const delayed=delayedAdmission(),id='ordered-access';
  const pending=Promise.allSettled([api.write(id,'old'),api.write(id,'a'),api.write(id,'b'),api.writeSequence(id,['old suffix','\r'])]);
  applyAccessStatus({...unlocked,locked:true,generation:String(generation+1n),nonce:undefined});
  applyAccessStatus({...unlocked,generation:String(generation+2n),nonce:'e'.repeat(64)});
  await api.write(id,'fresh');
  delayed.resolve();
  const results=await pending;
  for(const result of results)expect(result).toMatchObject({status:'rejected',reason:expect.any(StaleAccessError)});
  expect(invoke.mock.calls.map(([,args,options])=>[args.data,options.headers['X-Lazysh-Access']])).toEqual([['old','d'.repeat(64)],['fresh','e'.repeat(64)]]);
});
