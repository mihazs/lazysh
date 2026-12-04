// @vitest-environment jsdom
import {act,cleanup,render,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {acknowledgeAccessReady,accessSnapshot,applyAccessStatus} from './access';
import RemoteTapMonitor from './RemoteTapMonitor';
import type {PushTapOpen,PushTapSession} from './pushTapResolution';

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),isTauri:()=>true}));
vi.mock('./isAndroidApp',()=>({isAndroidApp:()=>true}));
const receiptId='44444444-4444-4444-8444-444444444444';
const tap={eventId:'11111111-1111-4111-8111-111111111111',accountId:'22222222-2222-4222-8222-222222222222',sourceId:'33333333-3333-4333-8333-333333333333',kind:'needs_attention'};
const host:PushTapSession={id:'ssh-one',hostId:'host-one',connected:true,attached:{kind:'tmux',tmuxServer:'work'}};
const owner={agent:'Codex',sessionId:'agent-one',paneId:'%7',paneServer:'tmux:work'};
const snapshot={schemaVersion:1,sessions:[{...owner,project:'/project',state:'needs_attention',updatedAt:'2026-11-25T12:00:00Z',summary:'Waiting',eventCount:1}]};
let next:unknown;
function access(locked=false){
  const generation=String(BigInt(accessSnapshot().status?.generation??'0')+1n);
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked,reason:'fixture',generation,...(!locked?{nonce:'a'.repeat(64)}:{})});
  if(!locked)acknowledgeAccessReady(accessSnapshot().epoch);
}
beforeEach(()=>{
  access();next={tapped:false};
  vi.mocked(invoke).mockImplementation(async(command)=>{
    if(command==='push_take_open')return next as never;
    if(command==='push_ack_open'){next={tapped:false};return undefined as never;}
    if(command==='agent_relay_resolve')return owner as never;
    if(command==='agent_snapshot')return snapshot as never;
    throw new Error('Unexpected command');
  });
});
afterEach(()=>{cleanup();vi.clearAllMocks();});
it('retains a cold-start receipt while workspace restoration runs and opens the verified pane',async()=>{
  next={tapped:true,receiptId,event:tap};const opened=vi.fn(async(_target:PushTapOpen)=>true),fallback=vi.fn(async()=>true);
  try {
    const view=render(<RemoteTapMonitor sessions={[]} ready={false} onOpen={opened} onFallback={fallback}/>);
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('push_take_open',undefined,expect.anything()));
    expect(opened).not.toHaveBeenCalled();expect(fallback).not.toHaveBeenCalled();
    view.rerender(<RemoteTapMonitor sessions={[host]} ready onOpen={opened} onFallback={fallback}/>);
    await waitFor(()=>expect(opened).toHaveBeenCalledOnce());
    expect(opened.mock.calls[0][0]).toEqual({sessionId:'ssh-one',paneId:'%7',paneServer:'tmux:work',waiting:true,openTerminal:true});
    expect(fallback).not.toHaveBeenCalled();
  } finally {cleanup();}
});
it('handles a warm tap and provides a generic fallback for a legacy event',async()=>{
  const fallback=vi.fn(async()=>true),opened=vi.fn(async()=>true);render(<RemoteTapMonitor sessions={[host]} ready onOpen={opened} onFallback={fallback}/>);
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('push_take_open',undefined,expect.anything()));
  next={tapped:true,receiptId,event:null};act(()=>window.dispatchEvent(new Event('lazysh-remote-push-tap')));
  await waitFor(()=>expect(fallback).toHaveBeenCalledOnce());
  expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='agent_relay_resolve')).toHaveLength(0);
});
it('keeps a receipt pending during lock and retries it after access returns',async()=>{
  let release!:(value:unknown)=>void;let reads=0;
  vi.mocked(invoke).mockImplementation(async(command)=>{
    if(command==='push_take_open')return next as never;
    if(command==='push_ack_open'){next={tapped:false};return undefined as never;}
    if(command==='agent_relay_resolve')return (++reads===1 ? await new Promise<unknown>(resolve=>{release=resolve;}) : owner) as never;
    if(command==='agent_snapshot')return snapshot as never;
    throw new Error('Unexpected command');
  });
  next={tapped:true,receiptId,event:tap};const fallback=vi.fn(async()=>true),opened=vi.fn(async()=>true);
  try {
    render(<RemoteTapMonitor sessions={[host]} ready onOpen={opened} onFallback={fallback}/>);
    await waitFor(()=>expect(release).toBeTypeOf('function'));
    act(()=>access(true));await act(async()=>release(owner));
    expect(opened).not.toHaveBeenCalled();expect(fallback).not.toHaveBeenCalled();
    act(()=>access());
    await waitFor(()=>expect(opened).toHaveBeenCalledOnce());
    await waitFor(()=>expect(vi.mocked(invoke).mock.calls.some(([command])=>command==='push_ack_open')).toBe(true));
  } finally {cleanup();}
});

it('acknowledges only after navigation confirms completion under the same access lease',async()=>{
  next={tapped:true,receiptId,event:tap};let finish!:(value:boolean)=>void;
  const opened=vi.fn(()=>new Promise<boolean>(resolve=>{finish=resolve;})),fallback=vi.fn(async()=>true);
  render(<RemoteTapMonitor sessions={[host]} ready onOpen={opened} onFallback={fallback}/>);
  await waitFor(()=>expect(opened).toHaveBeenCalledOnce());
  expect(vi.mocked(invoke).mock.calls.some(([command])=>command==='push_ack_open')).toBe(false);
  act(()=>access(true));await act(async()=>finish(true));
  expect(vi.mocked(invoke).mock.calls.some(([command])=>command==='push_ack_open')).toBe(false);
});

it('opens the inbox if the verified destination disappears during navigation',async()=>{
  next={tapped:true,receiptId,event:tap};
  const opened=vi.fn(async()=>false),fallback=vi.fn(async()=>true);
  render(<RemoteTapMonitor sessions={[host]} ready onOpen={opened} onFallback={fallback}/>);
  await waitFor(()=>expect(fallback).toHaveBeenCalledOnce());
  expect(opened).toHaveBeenCalledOnce();
  await waitFor(()=>expect(vi.mocked(invoke).mock.calls.some(([command])=>command==='push_ack_open')).toBe(true));
});
