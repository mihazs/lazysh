import {describe,expect,it,vi} from 'vitest';
import {parsePushTap,resolvePushTap,type PushTapSession} from './pushTapResolution';

const tap={eventId:'11111111-1111-4111-8111-111111111111',accountId:'22222222-2222-4222-8222-222222222222',sourceId:'33333333-3333-4333-8333-333333333333',kind:'needs_attention' as const};
const first:PushTapSession={id:'one',hostId:'host-a',connected:true,attached:{kind:'tmux',tmuxServer:'work'}};
const second:PushTapSession={id:'two',hostId:'host-b',connected:true,attached:{kind:'tmux',tmuxServer:'work'}};
const owner={agent:'Codex',sessionId:'agent-one',paneId:'%7',paneServer:'tmux:work'};
const snapshot={schemaVersion:1,sessions:[{...owner,project:'/owned',state:'needs_attention',updatedAt:'2026-11-25T12:00:00Z',summary:'Waiting',eventCount:1}]};

describe('remote notification tap',()=>{
  it('rejects malformed IDs, missing identity, and unsupported kinds',()=>{
    expect(parsePushTap(tap)).toEqual(tap);
    for(const value of [null,{}, {...tap,eventId:'NOT-A-UUID'}, {...tap,sourceId:undefined}, {...tap,kind:'working'}])expect(parsePushTap(value)).toBeUndefined();
  });
  it('resolves the unique source, verifies the current agent and scopes the pane to its host',async()=>{
    const invoke=vi.fn(async(command:string,args:Record<string,unknown>)=>command==='agent_snapshot' ? snapshot : args.sessionId==='one' ? owner : null);
    expect(await resolvePushTap(tap,[first,second],invoke,()=>true)).toEqual({sessionId:'one',paneId:'%7',paneServer:'tmux:work',waiting:true,openTerminal:true});
    expect(invoke).toHaveBeenCalledWith('agent_relay_resolve',{sessionId:'one',eventId:tap.eventId,accountId:tap.accountId,sourceId:tap.sourceId});
    expect(invoke).toHaveBeenCalledWith('agent_relay_resolve',{sessionId:'two',eventId:tap.eventId,accountId:tap.accountId,sourceId:tap.sourceId});
    expect(invoke).toHaveBeenCalledWith('agent_snapshot',{sessionId:'one'});
  });
  it('opens the verified rmux pane only on its own pane server',async()=>{
    const session={...first,attached:{kind:'rmux',tmuxServer:'work'}};
    const record={...owner,paneServer:'rmux:work'};
    const invoke=vi.fn(async(command:string)=>command==='agent_snapshot'
      ? {...snapshot,sessions:[{...snapshot.sessions[0],paneServer:record.paneServer}]}
      : record);
    expect(await resolvePushTap(tap,[session],invoke,()=>true)).toEqual({
      sessionId:'one',paneId:'%7',paneServer:'rmux:work',waiting:true,openTerminal:true,
    });
    for(const otherServer of [first,{...session,attached:{kind:'rmux',tmuxServer:'other'}}]) {
      expect(await resolvePushTap(tap,[otherServer],invoke,()=>true)).toMatchObject({paneId:null,fallback:true});
    }
    expect(invoke.mock.calls.filter(([command])=>command==='agent_snapshot')).toHaveLength(1);
  });
  it('opens the terminal of the exact Rex block, never the Agent view or another block',async()=>{
    const record={agent:'Codex',sessionId:'agent-one',paneId:'rex:block:00000000-0000-7000-8000-000000000002',paneServer:null};
    const tab={...first,attached:{kind:'rex',name:'block:00000000-0000-7000-8000-000000000002'}};
    const invoke=vi.fn(async(command:string)=>command==='agent_snapshot'
      ? {...snapshot,sessions:[{...snapshot.sessions[0],paneId:record.paneId,paneServer:undefined}]}
      : record);
    expect(await resolvePushTap(tap,[tab],invoke,()=>true)).toEqual({sessionId:'one',paneId:record.paneId,paneServer:null,waiting:false,openTerminal:true});
    const elsewhere={...first,attached:{kind:'rex',name:'block:00000000-0000-7000-8000-000000000003'}};
    expect(await resolvePushTap(tap,[elsewhere],invoke,()=>true)).toMatchObject({paneId:null,fallback:true});
  });
  it('does not guess between duplicate owners, disconnected or failed hosts, or stale access',async()=>{
    const both=vi.fn(async()=>owner);
    expect(await resolvePushTap(tap,[first,second],both,()=>true)).toBeUndefined();
    expect(await resolvePushTap(tap,[{...first,connected:false}],both,()=>true)).toBeUndefined();
    expect(await resolvePushTap(tap,[first,second],async(_command,args)=>{if(args.sessionId==='two')throw Error('offline');return owner;},()=>true)).toBeUndefined();
    expect(await resolvePushTap(tap,[first],both,()=>false)).toBeUndefined();
  });
  it('refuses a different server, a stale agent, a deleted pane, and a malformed owner',async()=>{
    for(const value of [{...owner,paneServer:'tmux:other'}, {...owner,paneId:null}, {...owner,sessionId:'deleted'}, {...owner,paneId:'%7;inject'}]){
      const invoke=vi.fn(async(command:string)=>command==='agent_snapshot'?snapshot:value);
      const result=await resolvePushTap(tap,[first],invoke,()=>true);
      if(value.paneId==='%7;inject')expect(result).toBeUndefined();
      else expect(result).toMatchObject({sessionId:'one',paneId:null,waiting:false,fallback:true});
    }
  });
  it('opens any open connection of the host a restart or a lost multiplexer came from',async()=>{
    const other={...first,id:'other',attached:undefined};
    const placeholder={agent:'Host',sessionId:tap.eventId,paneId:null,paneServer:null};
    for(const kind of ['host_restarted','multiplexer_failed'] as const) {
      const event=parsePushTap({...tap,kind});
      expect(event).toEqual({...tap,kind});
      const invoke=vi.fn(async(_command:string,args:Record<string,unknown>)=>args.sessionId==='two'?null:placeholder);
      expect(await resolvePushTap(event!,[first,other,second],invoke,()=>true)).toEqual({sessionId:'one',paneId:null,paneServer:null,waiting:false,openTerminal:true,fallback:true});
    }
  });
  it('tries another authenticated session for a host when the first transport lacks host tools',async()=>{
    const secondConnection={...first,id:'ssh-fallback',attached:undefined};
    const invoke=vi.fn(async(command:string,args:Record<string,unknown>)=>{
      if(command==='agent_snapshot')return snapshot;
      if(args.sessionId==='ssh-fallback')throw Error('Host tools unavailable');
      return owner;
    });
    expect(await resolvePushTap(tap,[secondConnection,first],invoke,()=>true)).toMatchObject({sessionId:'one',paneId:'%7'});
  });
  it('bounds the number of hosts queried',async()=>{
    const invoke=vi.fn(async()=>null);
    const hosts=Array.from({length:33},(_,i)=>({...first,id:`session-${i}`,hostId:`host-${i}`}));
    expect(await resolvePushTap(tap,hosts,invoke,()=>true)).toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('does not guess among multiple attached terminals for the same pane server',async()=>{
    expect(await resolvePushTap(tap,[first,{...first,id:'other-tab'}],async()=>owner,()=>true)).toBeUndefined();
  });
});
