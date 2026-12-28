// @vitest-environment jsdom
import {invoke} from '@tauri-apps/api/core';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,render,screen} from '@testing-library/react';
import ChatPanel from './ChatPanel';
import {chatFollowAccess} from './test/chatFollowAccess';
import {accessSnapshot,acknowledgeAccessReady} from './access';
import {forgetConversations} from './agentConversationCache';
import {readFileSync} from 'node:fs';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn(),Channel:class{onmessage:((event:unknown)=>void)|undefined;}}));

const bubble=(id:string,role:string,text:string)=>({id,role,blocks:[{type:'text',text}]});
const pageOf=(...messages:unknown[])=>({schemaVersion:1,agent:'claude',view:'active_branch',messages,nextOffset:0,hasMore:false,truncated:true});
const open=(path='/host/a.jsonl',sessionId='first')=>render(<ChatPanel sessionId={sessionId} bound={{agent:'claude',path}} timeline allowStage={false}/>);
const settle=()=>act(async()=>{await vi.advanceTimersByTimeAsync(0);});
const panel=()=>document.querySelector('section.chat-panel')!;
const cachedTurns=()=>pageOf(...Array.from({length:5},(_,i)=>[
  bubble(`prompt-${i}`,'user',`Cached prompt ${i}`),bubble(`answer-${i}`,'assistant',`Cached answer ${i}`),
]).flat());
let release: (() => void) | undefined;
/** The host answers `pages` in order; with `hold` the next answer waits until `release()`. */
function host(pages: unknown[], hold = false) {
  vi.mocked(invoke).mockImplementation(async command => {
    if (command !== 'agent_transcript' && command !== 'agent_reported_conversation') throw new Error(`Unexpected ${command}`);
    if (hold) await new Promise<void>(resolve => {release = resolve;});
    return pages.length > 1 ? pages.shift() : pages[0];
  });
}
beforeEach(()=>{vi.useFakeTimers();vi.mocked(invoke).mockReset();chatFollowAccess();forgetConversations();release=undefined;Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});});
afterEach(()=>{cleanup();vi.useRealTimers();});

it('does not offer cached prompt digests as receipt evidence before the source is freshly read',async()=>{
  const hash='a'.repeat(64), next='b'.repeat(64), onPrompts=vi.fn<(...args:unknown[])=>void>();
  const receipt=(id:string,sha256:string)=>({...bubble(id,'user',id),promptSha256:sha256});
  const openReceipt=()=>render(<ChatPanel sessionId="first" bound={{agent:'claude',path:'/host/a.jsonl'}} timeline onPrompts={onPrompts}/>);
  host([pageOf(receipt('cached',hash))]);openReceipt();await settle();
  expect(onPrompts.mock.lastCall?.[2]).toMatchObject({latest:true,prompts:[{id:'cached',sha256:hash}]});
  cleanup();host([pageOf(receipt('fresh',next))],true);openReceipt();await settle();
  expect(screen.getByText('cached')).toBeTruthy();
  expect(onPrompts.mock.lastCall?.[2]).toMatchObject({latest:false,prompts:[],messageIds:[]});
  release!();await settle();
  expect(onPrompts.mock.lastCall?.[2]).toMatchObject({latest:true,prompts:[{id:'fresh',sha256:next}]});
});

describe('coming back to a conversation',()=>{
  it('shows the last known messages before the host answers, then replaces them with its answer',async()=>{
    host([pageOf(bubble('p','user','Old question'),bubble('a','assistant','Old answer'))]);
    open();await settle();
    expect(screen.getByText('Old answer')).toBeTruthy();expect(panel().hasAttribute('data-stale')).toBe(false);
    cleanup();
    host([pageOf(bubble('p','user','Old question'),bubble('a','assistant','Old answer'),bubble('b','assistant','New answer'))],true);
    open();await settle();
    // The host has not answered: the old messages are up, marked as not yet refreshed.
    expect(screen.getByText('Old answer')).toBeTruthy();expect(screen.queryByText('New answer')).toBeNull();
    expect(panel().hasAttribute('data-stale')).toBe(true);
    expect(screen.getByText('Showing last known messages; they may be out of date.').getAttribute('role')).toBe('status');
    release!();await settle();
    expect(screen.getByText('New answer')).toBeTruthy();expect(panel().hasAttribute('data-stale')).toBe(false);
    expect(screen.queryByText('Showing last known messages; they may be out of date.')).toBeNull();
  });

  it('paints the newest complete cached turn before the older cached turns, then reveals every turn before refresh',async()=>{
    host([cachedTurns()]);open();await settle();cleanup();
    host([pageOf(bubble('new','assistant','Refreshed answer'))],true);
    open();await settle();
    expect(panel().hasAttribute('data-stale')).toBe(true);
    expect(screen.getByText('Cached prompt 4')).toBeTruthy();
    expect(screen.getByText('Cached answer 4')).toBeTruthy();
    expect(screen.queryByText('Cached prompt 3')).toBeNull();
    expect(screen.queryByText('Cached prompt 0')).toBeNull();
    await act(async()=>{await vi.advanceTimersByTimeAsync(64);});
    expect(screen.getByText('Cached prompt 0')).toBeTruthy();
    expect(screen.getByText('Cached answer 4')).toBeTruthy();
    expect(panel().hasAttribute('data-stale')).toBe(true);
    release!();await settle();
    expect(screen.getByText('Refreshed answer')).toBeTruthy();
    expect(screen.queryByText('Cached answer 4')).toBeNull();
  });

  it('stays at the latest message when the host answers while the older turns are still mounting',async()=>{
    host([cachedTurns()]);open();await settle();cleanup();
    host([cachedTurns()],true);open();await settle();
    const list=document.querySelector<HTMLElement>('.chat-messages')!;
    // Every mounted bubble takes 100px of a 100px high list.
    Object.defineProperty(list,'clientHeight',{configurable:true,value:100});
    Object.defineProperty(list,'scrollHeight',{configurable:true,get:()=>list.querySelectorAll('.agent-bubble').length*100});
    await act(async()=>{await vi.advanceTimersByTimeAsync(64);release!();await vi.advanceTimersByTimeAsync(0);});
    expect(screen.getByText('Cached prompt 0')).toBeTruthy();
    expect(list.scrollTop).toBe(list.scrollHeight);
  });

  it('does not mount the deferred cached turns after an access epoch closes',async()=>{
    host([cachedTurns()]);open();await settle();cleanup();
    host([pageOf()],true);open();await settle();
    expect(screen.queryByText('Cached prompt 0')).toBeNull();
    chatFollowAccess(true);
    await act(async()=>{await vi.advanceTimersByTimeAsync(64);});
    expect(screen.queryByText('Cached prompt 0')).toBeNull();
    release!();await settle();
    expect(screen.queryByText('Cached prompt 0')).toBeNull();
  });

  it('reveals older cached turns for an explicit search without staging them again on search close',async()=>{
    host([cachedTurns()]);open();await settle();cleanup();
    host([pageOf()],true);const view=open();await settle();
    expect(screen.queryByText('Cached prompt 0')).toBeNull();
    const reading=(search:boolean)=><ChatPanel sessionId="first" bound={{agent:'claude',path:'/host/a.jsonl'}} timeline allowStage={false}
      reading={{full:true,search,query:''}} onReading={()=>{}}/>;
    view.rerender(reading(true));await settle();
    expect(screen.getByText('Cached prompt 0')).toBeTruthy();
    view.rerender(reading(false));await settle();
    expect(screen.getByText('Cached prompt 0')).toBeTruthy();
    release!();await settle();
  });

  it('keeps the last known messages when the host cannot answer, with its error beside them',async()=>{
    host([pageOf(bubble('p','user','Remembered prompt'),bubble('a','assistant','Remembered answer'))]);
    open();await settle();cleanup();
    vi.mocked(invoke).mockRejectedValue(new Error('offline'));
    open();await settle();
    expect(screen.getByText('Remembered answer')).toBeTruthy();expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Showing last known messages; they may be out of date.').getAttribute('role')).toBe('status');
  });

  it('shows nothing of another conversation, another session, or after the app was locked',async()=>{
    const private_=()=>host([pageOf(bubble('p','user','Private prompt'),bubble('a','assistant','Private answer'))]);
    /** Opens `path` in `session` while the host holds its answer, and says whether the private answer is up. */
    const showsPrivate=async(path:string,session:string)=>{
      host([pageOf()],true);open(path,session);await settle();
      const shown=!!screen.queryByText('Private answer');
      release!();await settle();cleanup();
      return shown;
    };
    private_();open();await settle();cleanup();
    expect(await showsPrivate('/host/a.jsonl','first')).toBe(true);
    private_();open();await settle();cleanup();
    expect(await showsPrivate('/host/other.jsonl','first')).toBe(false);
    expect(await showsPrivate('/host/a.jsonl','second')).toBe(false);
    private_();open();await settle();cleanup();
    chatFollowAccess(true);chatFollowAccess();
    expect(await showsPrivate('/host/a.jsonl','first')).toBe(false);
  });

  it('keeps the cache when readiness is acknowledged in the same access epoch',async()=>{
    host([pageOf(bubble('a','assistant','Remembered answer'))]);open();await settle();cleanup();
    acknowledgeAccessReady(accessSnapshot().epoch);
    host([pageOf()],true);open();await settle();
    expect(screen.getByText('Remembered answer')).toBeTruthy();
    release!();await settle();
  });

  it('does not restore messages from an earlier unlocked access epoch',async()=>{
    host([pageOf(bubble('a','assistant','Private answer'))]);open();await settle();cleanup();
    chatFollowAccess();
    host([pageOf()],true);open();await settle();
    expect(screen.queryByText('Private answer')).toBeNull();
    release!();await settle();
  });

  it('removes the cached status when the bound conversation changes before refresh',async()=>{
    host([cachedTurns()]);open();await settle();cleanup();
    host([pageOf()],true);
    const view=open();await settle();
    expect(screen.getByText('Showing last known messages; they may be out of date.')).toBeTruthy();
    expect(screen.getByText('Cached answer 4')).toBeTruthy();
    view.rerender(<ChatPanel sessionId="first" bound={{agent:'claude',path:'/host/other.jsonl'}} timeline allowStage={false}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(64);});
    expect(screen.queryByText('Cached answer 4')).toBeNull();
    expect(screen.queryByText('Cached prompt 0')).toBeNull();
    expect(screen.queryByText('Showing last known messages; they may be out of date.')).toBeNull();
    release!();await settle();
  });

  it('does not show a different OpenCode session from the same database',async()=>{
    host([{...pageOf(bubble('a','assistant','First session answer')),agent:'opencode',branchId:'first'}]);
    render(<ChatPanel sessionId="host" bound={{agent:'opencode',path:'/host/opencode.db',transcriptSessionId:'first'}} timeline/>);
    await settle();expect(screen.getByText('First session answer')).toBeTruthy();cleanup();
    host([{...pageOf(),agent:'opencode',branchId:'second'}],true);
    render(<ChatPanel sessionId="host" bound={{agent:'opencode',path:'/host/opencode.db',transcriptSessionId:'second'}} timeline/>);
    await settle();expect(screen.queryByText('First session answer')).toBeNull();
    release!();await settle();
  });

  it('does not restore an image-bearing conversation after images are turned off',async()=>{
    const imagePreview={mimeType:'image/png',data:readFileSync('e2e/fixtures/recorded-images/regions.png').toString('base64'),width:32,height:16};
    host([pageOf({id:'p',role:'user',blocks:[{type:'text',text:'Image prompt'},{type:'image',text:'Image attachment',imagePreview}]})]);
    render(<ChatPanel sessionId="host" bound={{agent:'claude',path:'/host/a.jsonl'}} images timeline/>);
    await settle();expect(screen.getByText('Image prompt')).toBeTruthy();cleanup();
    host([pageOf()],true);
    render(<ChatPanel sessionId="host" bound={{agent:'claude',path:'/host/a.jsonl'}} images={false} timeline/>);
    await settle();expect(screen.queryByText('Image prompt')).toBeNull();
    release!();await settle();
  });

  it('keeps reported references separate from transcript paths with the same value',async()=>{
    host([pageOf(bubble('a','assistant','Path answer'))]);open();await settle();cleanup();
    host([pageOf()],true);
    render(<ChatPanel sessionId="first" bound={{agent:'claude',path:'/host/a.jsonl',reference:true}} timeline/>);
    await settle();expect(screen.queryByText('Path answer')).toBeNull();
    release!();await settle();
  });
});
