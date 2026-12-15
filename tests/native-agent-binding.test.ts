import {expect,test} from 'bun:test';
import {runInNewContext} from 'node:vm';
import {finishNativeBinding,watchNativeBinding} from '../apps/client/native-e2e/bindingObservation';

test.each(['OpenCode','Claude Code'] as const)('the %s observer compares both native replies without returning raw report data',async agent=>{
  const response=(body:unknown,status='ok')=>Response.json(body,{headers:{'Tauri-Response':status}});
  const otherAgent=agent==='OpenCode'?'Claude Code':'OpenCode';
  const snapshots=[
    response({schemaVersion:1,sessions:[
      {agent,sessionId:'owned-session',paneId:'%7',summary:'private fixture input'},
      {agent:otherAgent,sessionId:'owned-session',paneId:'%8',summary:'private other agent input'},
    ]}),
    response({schemaVersion:1,sessions:[{agent,sessionId:'owned-session',paneId:'%8',paneServer:'tmux:default',summary:'private fixture input'}]}),
    response({schemaVersion:1,sessions:[{agent,sessionId:'owned-session',paneId:'%7',paneServer:'tmux:second'}]}),
    response({message:'private fixture report error'},'error'),
  ];
  const destinations=[
    response({kind:'destination',destination:{paneId:'%8'}}),
    response({kind:'destination',destination:{paneId:'%7'}}),
    response({kind:'tmux_unavailable',message:'private destination detail'},'error'),
    response({kind:'private-fixture-kind',message:'private destination detail'},'error'),
    response('App access is locked or this operation belongs to an earlier unlock','error'),
  ];
  const original=(url:RequestInfo|URL,_init?:RequestInit)=>url==='ipc:agent_snapshot'
    ? snapshots.length?Promise.resolve(snapshots.shift()!):new Promise<Response>(()=>{})
    : Promise.resolve(destinations.shift()!);
  const host={fetch:original,__TAURI_INTERNALS__:{convertFileSrc:(command:string)=>`ipc:${command}`}};
  const context={window:host,Response};
  const start=runInNewContext(`(${watchNativeBinding.toString()})`,context) as typeof watchNativeBinding;
  const finish=runInNewContext(`(${finishNativeBinding.toString()})`,context) as typeof finishNativeBinding;

  expect(start('owned-session','%7',agent)).toBe(true);
  await host.fetch('ipc:agent_snapshot');
  await host.fetch('ipc:tmux_chat',{body:'{"action":{"kind":"snapshot"}}'} as RequestInit);
  await Bun.sleep(0);
  expect(finish()).toEqual({
    reports:{rows:2,fixtureReport:'matching',eligiblePaneMatches:1},destination:'different',
    inFlight:{reports:false,destination:false},
  });

  start('owned-session','%7',agent);
  const wire=await host.fetch('ipc:agent_snapshot');
  await host.fetch('ipc:tmux_chat',{body:'{"action":{"kind":"snapshot"}}'} as RequestInit);
  await Bun.sleep(0);
  expect(wire.bodyUsed).toBe(false);
  expect(finish()).toMatchObject({reports:{rows:1,fixtureReport:'different-pane',eligiblePaneMatches:0},destination:'matching'});
  expect(host.fetch).toBe(original);

  start('owned-session','%7',agent);
  await host.fetch('ipc:agent_snapshot');
  await Bun.sleep(0);
  expect(finish()).toMatchObject({reports:{rows:1,fixtureReport:'different-server',eligiblePaneMatches:0},destination:'unobserved'});

  start('owned-session','%7',agent);
  await host.fetch('ipc:agent_snapshot');
  await Bun.sleep(0);
  void host.fetch('ipc:agent_snapshot');
  const pending=finish();
  expect(pending?.reports).toBe('refused');
  expect(pending?.inFlight).toEqual({reports:true,destination:false});

  for(const refused of ['tmux_unavailable','other','access-changed']) {
    start('owned-session','%7',agent);
    const raw=await host.fetch('ipc:tmux_chat',{body:'{"action":{"kind":"snapshot"}}'} as RequestInit);
    await Bun.sleep(0);
    expect(raw.bodyUsed).toBe(false);
    expect(finish()?.destination).toEqual({refused});
  }
});
