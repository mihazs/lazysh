// @vitest-environment jsdom
import {invoke} from '@tauri-apps/api/core';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {chatFollowAccess as access} from './test/chatFollowAccess';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import ChatPanel from './ChatPanel';
import {publishComposerControl,publishTaskGuard} from './agentDialogAnswer';
import {opencodeDatabase,opencodePage,opencodeSession,opencodeToolPage,opencodeToolSession} from './test/opencodeRecorded';
import {openFolds} from './test/openFolds';
import {tmuxChatSnapshot} from './test/tmuxChat';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn(),Channel:class{onmessage:((event:unknown)=>void)|undefined;}}));

// Counts how often each message body is rendered: an update must not re-render the unchanged ones.
const markdownRenders=vi.hoisted(()=>new Map<string,number>());
vi.mock('react-markdown',()=>({default:({children}:{children:string})=>{markdownRenders.set(children,(markdownRenders.get(children)??0)+1);return <p>{children}</p>;}}));

type Channel={onmessage:(event:unknown)=>void};
const text=(id:string,role:string,value:string)=>({id,role,blocks:[{type:'text',text:value}]});
const entry=(message:ReturnType<typeof text>&{promptSha256?:string},rev=1)=>({id:message.id,rev,message});
const polled=(...messages:unknown[])=>({schemaVersion:1,agent:'claude',view:'active_branch',messages,nextOffset:0,hasMore:false});
let channel:Channel,starts:unknown[],stops:unknown[],watchFails:boolean,pollFails:boolean,poll:unknown;
const calls=(name:string)=>vi.mocked(invoke).mock.calls.filter(([command])=>command===name).map(([,args])=>args);
const advance=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});};
const send=(frame:unknown)=>act(async()=>{channel.onmessage({type:'frame',frame});});
const hello={type:'hello',protocol:1,agent:'claude'};
const snapshot=(gen:number,seq:number,entries:unknown[],activity?:string)=>({type:'snapshot',gen,seq,entries,...(activity?{activity}:{})});
const delta=(gen:number,seq:number,upserts:unknown[],extra={})=>({type:'delta',gen,seq,upserts,drops:[],...extra});
const first=[text('p1','user','Question'),text('a1','assistant','Answer')];
/** The stream opens and carries the first two messages. */
const goLive=async()=>{await send(hello);await send(snapshot(1,1,first.map(message=>entry(message))));};
/** The list as a 400 px window onto 2000 px of thread. */
const sizedList=()=>{
  const list=document.querySelector<HTMLElement>('.chat-messages')!;
  Object.defineProperty(list,'scrollHeight',{configurable:true,get:()=>2000});Object.defineProperty(list,'clientHeight',{configurable:true,value:400});
  return list;
};
async function jumpToStart() {
  const list=sizedList();
  list.scrollTop=100;
  fireEvent.scroll(list);
  fireEvent.click(screen.getByRole('button',{name:'Jump to start'}));
  await advance(0);
  return list;
}
function serveFirstPage(page: ReturnType<typeof polled> & {hasNewer: boolean}) {
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_transcript' && (args as {window?:{fromStart?:boolean}}).window?.fromStart)return page;
    return fallback(command,args);
  });
}
function render_(sessionId='host',shown=true,onOpenCompanion?:()=>void) {
  const bound={agent:'claude' as const,path:'/host/session.jsonl'};
  const view=render(<ChatPanel sessionId={sessionId} shown={shown} bound={bound} timeline onOpenCompanion={onOpenCompanion}/>);
  return {rerender:(props:{shown:boolean})=>view.rerender(<ChatPanel sessionId={sessionId} shown={props.shown} bound={bound} timeline onOpenCompanion={onOpenCompanion}/>)};
}
beforeEach(()=>{
  vi.useFakeTimers();vi.mocked(invoke).mockReset();access();starts=[];stops=[];watchFails=false;pollFails=false;poll=polled(...first);
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_transcript' || command==='agent_reported_conversation'){if(pollFails)throw new Error('offline');return poll;}
    if(command==='agent_watch_start'){
      const stream=args as {page?:unknown;events:Channel};
      if(stream.page){stream.events.onmessage({type:'unavailable',reason:'companion_required'});return 'old-page-watch';}
      if(watchFails)throw new Error('no channel');
      starts.push(args);channel=stream.events;return `watch-${starts.length}`;
    }
    if(command==='agent_watch_stop'){stops.push(args);return;}
    throw new Error(`Unexpected ${command}`);
  });
});
afterEach(()=>{
  cleanup();
  publishComposerControl('host',undefined);
  publishTaskGuard('host',undefined);
  vi.useRealTimers();
});

it.each(['claude','opencode'] as const)('reports exact %s receipt identities from newest watch frames and replaces them on a branch change',async agent=>{
  const hash='a'.repeat(64), other='b'.repeat(64), onPrompts=vi.fn<(...args:unknown[])=>void>();
  const prompt={...first[0],promptSha256:hash}, next={...text('p2','user','Same clipped text'),promptSha256:hash};
  const bound=agent==='opencode'?{agent,path:opencodeDatabase,transcriptSessionId:opencodeSession}:{agent,path:'/host/session.jsonl'};
  poll={...polled(prompt,first[1]),agent,...agent==='opencode'&&{branchId:opencodeSession,truncated:false}};
  const view=render(<ChatPanel sessionId="host" bound={bound} timeline onPrompts={onPrompts}/>);
  const proof=()=>onPrompts.mock.lastCall?.[2];
  await advance(0);
  expect(proof()).toEqual({latest:true,prompts:[{id:'p1',sha256:hash}],messageIds:['p1','a1'],queued:[]});
  await send({...hello,agent});
  await send({...snapshot(1,1,[entry(prompt),entry(first[1])]),queued:agent==='claude'?[{text:'queued',promptSha256:other}]:[]});
  await send(delta(1,2,[entry(next)]));
  expect(proof()).toEqual({latest:true,prompts:[{id:'p1',sha256:hash},{id:'p2',sha256:hash}],messageIds:['p1','a1','p2'],queued:agent==='claude'?[other]:[]});
  await send(delta(1,3,[],{drops:['p1']}));
  expect(proof()).toEqual({latest:true,prompts:[{id:'p2',sha256:hash}],messageIds:['a1','p2'],queued:agent==='claude'?[other]:[]});
  await send(snapshot(2,4,[entry({...text('new','user','New branch'),promptSha256:other})]));
  expect(proof()).toEqual({latest:true,prompts:[{id:'new',sha256:other}],messageIds:['new'],queued:[]});
  view.rerender(<ChatPanel sessionId="host" bound={bound} timeline shown={false} onPrompts={onPrompts}/>);
  await advance(0);expect(proof()).toEqual({latest:false,prompts:[],messageIds:[],queued:[]});
});

it('keeps the live Codex prompt queue current while the transcript shows an older page', async()=>{
  const onPrompts=vi.fn<(...args:unknown[])=>void>();
  const bound={agent:'codex' as const,path:'/host/queue.jsonl'};
  const earliest=text('earlier','user','Earlier prompt');
  poll={...polled(...first),agent:'codex',truncated:true};
  serveFirstPage({...polled(earliest),agent:'codex',hasNewer:true});
  render(<ChatPanel sessionId="host" bound={bound} timeline onPrompts={onPrompts}/>);
  await advance(0);
  await send({...hello,agent:'codex'});
  await send({...snapshot(1,1,first.map(message=>entry(message))),truncated:true});
  const list=await jumpToStart();
  const oldArticle=screen.getByText('Earlier prompt').closest('article');
  list.scrollTop=80;

  const queued={text:'A newly queued prompt',promptSha256:'a'.repeat(64)};
  const latestPatch=entry(text('newer','assistant','A reply from the newest page'));
  const noReceipt={latest:false,prompts:[],messageIds:[],queued:[]};
  const expectQueue=(texts:string[])=>expect(onPrompts).toHaveBeenLastCalledWith(['Earlier prompt'],texts,noReceipt);
  await send(delta(1,2,[latestPatch],{queued:[queued]}));
  expect(screen.getByRole('region',{name:'Queued messages'}).textContent).toContain(queued.text);
  expectQueue([queued.text]);
  await send(delta(1,3,[]));
  expectQueue([queued.text]);
  await send(delta(1,4,[],{queued:[]}));
  expectQueue([]);
  expect(screen.queryByRole('region',{name:'Queued messages'})).toBeNull();

  await send(delta(1,5,[],{queued:[queued]}));
  expectQueue([queued.text]);
  await send(snapshot(2,6,[latestPatch]));
  expectQueue([]);
  expect(screen.queryByRole('region',{name:'Queued messages'})).toBeNull();
  expect(screen.getByText('Earlier prompt').closest('article')).toBe(oldArticle);
  expect(screen.queryByText('A reply from the newest page')).toBeNull();
  expect(list.scrollTop).toBe(80);
  expect(calls('agent_transcript')).toHaveLength(2);
});

describe('a conversation bound by the companion reference',()=>{
  const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310';
  it.each([[false,{}],[true,{inlineImages:true}]])('reads, watches and polls it by reference only (previews %s)',async(images,extra)=>{
    render(<ChatPanel sessionId="host" bound={{agent:'claude',path:reference,reference:true}} images={images} timeline/>);
    await advance(0);
    expect(calls('agent_reported_conversation')).toEqual([{sessionId:'host',agent:'claude',reference,...extra}]);
    expect(starts).toEqual([{sessionId:'host',target:{kind:'reference',agent:'claude',reference,...extra},events:expect.anything()}]);
    // The stream goes down: the next poll still names the reference, and the path-taking command is never used.
    await goLive();await send({type:'end',gen:1,seq:2,reason:'ended'});await advance(2000);
    expect(calls('agent_reported_conversation').length).toBeGreaterThan(1);
    expect(calls('agent_reported_conversation').every(args=>JSON.stringify(args)===JSON.stringify({sessionId:'host',agent:'claude',reference,...extra}))).toBe(true);
    expect(calls('agent_transcript')).toEqual([]);
  });
});

const liveTask={id:'b1',kind:'shell',taskId:'btask',title:'Wait for CI',state:'running',events:[]};
const taskSnapshot=()=>({...snapshot(1,1,first.map(message=>entry(message)),'working'),work:[liveTask],truncated:true});
async function openTaskHistory() {
  const earlier=[text('old','user','Earlier prompt'),
    {id:'launch',role:'assistant',blocks:[{type:'tool_use',id:liveTask.id,name:'Bash',text:'{"description":"Wait for CI","run_in_background":true}'}]},
    {id:'result',role:'tool',blocks:[{type:'tool_result',id:liveTask.id,text:'Command running in background with ID: btask.'}]}];
  serveFirstPage({...polled(...earlier),hasNewer:true});
  const answer=vi.fn(async()=>true);
  publishComposerControl('host',{ready:true,busy:false,failed:false,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:async()=>undefined});
  publishTaskGuard('host',async()=>true);

  const onTurnWorking=vi.fn();
  const bound={agent:'claude' as const,path:'/host/session.jsonl'};
  const panel=(liveState?: Parameters<typeof ChatPanel>[0]['liveState'])=>
    <ChatPanel sessionId="host" bound={bound} timeline onTurnWorking={onTurnWorking} liveState={liveState}/>;
  poll={...polled(...first),truncated:true};
  const view=render(panel());
  await advance(0);
  await send(hello);
  await send(taskSnapshot());
  const list=await jumpToStart();
  const article=screen.getByText('Earlier prompt').closest('article');
  fireEvent.click(screen.getByRole('button',{name:'1 shell'}));
  fireEvent.click(screen.getByRole('button',{name:'Stop Wait for CI'}));
  const confirm=()=>screen.queryByRole('button',{name:'Ask the agent to stop it'});
  expect(confirm()).toBeTruthy();
  list.scrollTop=80;
  return {answer,article,confirm,list,onTurnWorking,renderState:(state?: Parameters<typeof ChatPanel>[0]['liveState'])=>view.rerender(panel(state))};
}

describe('a bound conversation with a live watch',()=>{
  it('opens one channel for the bound conversation and patches a reply that grows in parts without a reload, a poll or a scroll jump',async()=>{
    render_();await advance(0);
    expect(starts).toEqual([{sessionId:'host',target:{kind:'path',agent:'claude',path:'/host/session.jsonl'},events:expect.anything()}]);
    await goLive();
    const list=sizedList();
    // The reader is looking at earlier text: 1500 px above the tail.
    list.scrollTop=100;fireEvent.scroll(list);
    const article=screen.getByText('Answer').closest('article')!;
    await send(delta(1,2,[entry(text('a1','assistant','Answer, part one'),2)]));
    expect(screen.getByText('Answer, part one').closest('article')).toBe(article);
    await send(delta(1,3,[entry(text('a1','assistant','Answer, part one and part two'),3)]));
    expect(screen.getByText('Answer, part one and part two').closest('article')).toBe(article);
    expect(list.scrollTop).toBe(100);expect(screen.getByRole('button',{name:'Jump to latest'})).toBeTruthy();
    // The stream carries it all: no page was fetched after the first read, however long it runs.
    await advance(20_000);expect(calls('agent_transcript')).toHaveLength(1);
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe('live');
    expect(screen.queryByText(/Live updates are unavailable/)).toBeNull();
  });
  it('retires a completed live task and never reactivates it from the older displayed messages', async () => {
    const {answer,article,confirm,list}=await openTaskHistory();
    await send(delta(1,2,[entry(text('later','assistant','A newer reply'))]));
    expect(confirm()).toBeTruthy();
    await send(delta(1,3,[],{work:[{...liveTask,state:'done'}]}));
    expect(confirm()).toBeNull();
    expect(screen.queryByRole('button',{name:'1 running'})).toBeNull();
    await send(delta(1,4,[],{work:null}));
    expect(screen.queryByRole('button',{name:'1 running'})).toBeNull();
    expect(screen.getByText('Earlier prompt').closest('article')).toBe(article);
    expect(screen.queryByText('A newer reply')).toBeNull();
    expect(list.scrollTop).toBe(80);
    expect(answer).not.toHaveBeenCalled();
  });
  it('withdraws stale task controls and restores them on reconnect without leaving the older page',async()=>{
    const {answer,article,confirm,list,onTurnWorking,renderState}=await openTaskHistory();
    expect(onTurnWorking).toHaveBeenLastCalledWith(true);
    await act(async()=>{channel.onmessage({type:'closed',reason:'disconnected'});});
    expect(confirm()).toBeNull();
    expect(screen.queryByRole('button',{name:'Stop Wait for CI'})).toBeNull();
    expect(onTurnWorking).toHaveBeenLastCalledWith(false);
    expect(screen.getByText('Wait for CI')).toBeTruthy();
    expect(screen.getByText('Live updates are unavailable while you read earlier messages. Reconnecting…')).toBeTruthy();

    renderState({state:'working'});
    expect(onTurnWorking).toHaveBeenLastCalledWith(true);
    expect(screen.queryByRole('button',{name:'Stop Wait for CI'})).toBeNull();
    renderState();
    await advance(2000);
    expect(calls('agent_transcript')).toHaveLength(2);
    await send(hello);
    expect(screen.queryByRole('button',{name:'Stop Wait for CI'})).toBeNull();
    await send(taskSnapshot());
    expect(screen.getByRole('button',{name:'Stop Wait for CI'})).toBeTruthy();
    expect(confirm()).toBeNull();
    expect(onTurnWorking).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('Earlier prompt').closest('article')).toBe(article);
    expect(list.scrollTop).toBe(80);
    expect(answer).not.toHaveBeenCalled();
  });
  it('renders only the entry that changed, however many frames arrive',async()=>{
    render_();await advance(0);
    const many=Array.from({length:40},(_,index)=>[text(`p${index}`,'user',`Question ${index}`),text(`a${index}`,'assistant',`Answer ${index}`)]).flat();
    await send(hello);await send(snapshot(1,1,many.map(message=>entry(message))));
    markdownRenders.clear();
    for(let part=1;part<=5;part++)await send(delta(1,1+part,[entry(text('a39','assistant',`Answer 39, part ${part}`),1+part)]));
    // Five frames re-rendered five bodies: the one that grew. The other 79 stayed as they were.
    expect([...markdownRenders.keys()]).toEqual([1,2,3,4,5].map(part=>`Answer 39, part ${part}`));
    expect([...markdownRenders.values()].every(count=>count===1)).toBe(true);
  });
  it('follows the tail when the reader is at the latest message',async()=>{
    render_();await advance(0);await goLive();
    const list=sizedList();
    await send(delta(1,2,[entry(text('p2','user','Next question'))]));
    expect(list.scrollTop).toBe(2000);expect(screen.queryByRole('button',{name:'Jump to latest'})).toBeNull();
  });
  it('keeps order, ignores duplicates and old revisions, drops from the head and rebuilds on a new generation',async()=>{
    render_();await advance(0);await send(hello);
    await send(snapshot(1,1,[entry(text('p1','user','Question')),entry(text('a1','assistant','Answer'),2)]));
    await send(delta(1,2,[entry(text('a2','assistant','Second'))]));
    // A frame seen before changes nothing, and neither does an older revision of an entry.
    await send(delta(1,2,[entry(text('a2','assistant','Replayed'))]));
    await send(delta(1,3,[entry(text('a1','assistant','Old answer'),1)]));
    expect(screen.queryByText('Replayed')).toBeNull();expect(screen.queryByText('Old answer')).toBeNull();
    await openFolds();
    expect(screen.getByText('Answer')).toBeTruthy();
    const order=()=>screen.getAllByRole('article').map(node=>node.textContent);
    expect(order()).toEqual(['Question','Answer','Second']);
    await send(snapshot(2,4,[entry(text('p9','user','After a rewrite'))]));
    expect(order()).toEqual(['After a rewrite']);
    await send(snapshot(2,5,[entry(text('p9','user','Replaced twice'))]));
    expect(order()).toEqual(['Replaced twice']);
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe('live');
  });
  it('updates the earlier-page boundary from live Codex watch frames',async()=>{
    poll={...polled(...first),agent:'codex',truncated:false};
    render(<ChatPanel sessionId="host" shown bound={{agent:'codex',path:'/host/session.jsonl'}} timeline/>);
    await advance(0);
    expect((starts[0] as {target:{allowLargeHistory?:boolean}}).target.allowLargeHistory).toBe(true);
    await send({type:'hello',protocol:1,agent:'codex'});
    await send(snapshot(1,1,first.map(message=>entry(message))));
    expect(screen.getByText('Start of the session')).toBeTruthy();
    await send(delta(1,2,[],{truncated:true}));
    expect(screen.getByRole('button',{name:'Load earlier messages'})).toBeTruthy();
    await send({...snapshot(2,3,first.map(message=>entry(message))),truncated:false});
    expect(screen.queryByRole('button',{name:'Load earlier messages'})).toBeNull();
  });
  it('offers the messages the window pushed out of its head, and no longer claims the session starts at the top',async()=>{
    render_();await advance(0);await send(hello);
    const line=(index:number)=>entry(text(`m${index}`,index%2?'assistant':'user',`Line ${index}`));
    // A frame carries at most 100 entries: 399 messages arrive as a snapshot and three deltas.
    await send(snapshot(1,1,Array.from({length:100},(_,index)=>line(index))));
    for(const [seq,from,to] of [[2,100,200],[3,200,300],[4,300,399]])await send(delta(1,seq,Array.from({length:to-from},(_,index)=>line(from+index))));
    expect(screen.getByText('Start of the session')).toBeTruthy();
    // Three live messages take the window past its 400-message bound: the oldest two leave it.
    await send(delta(1,5,[399,400,401].map(line)));
    expect(screen.queryByText('Line 0')).toBeNull();expect(screen.getByText('Line 401')).toBeTruthy();
    expect(screen.queryByText('Start of the session')).toBeNull();
    expect(screen.getByRole('button',{name:'Load earlier messages'})).toBeTruthy();
  });
  it('updates live turn status without marking an older tool call as running',async()=>{
    const oldPrompt=text('earlier','user','Earlier tool prompt');
    const oldTool={id:'tool',role:'assistant',blocks:[{type:'tool_use',id:'old-run',name:'Bash',text:'{"command":"printf historical"}'}]};
    serveFirstPage({...polled(oldPrompt,oldTool),hasNewer:true});
    const onTurnWorking=vi.fn();
    poll={...polled(...first),truncated:true};
    render(<ChatPanel sessionId="host" timeline bound={{agent:'claude',path:'/host/session.jsonl'}} onTurnWorking={onTurnWorking}/>);
    await advance(0);
    await send(hello);
    await send({...snapshot(1,1,first.map(message=>entry(message))),truncated:true});
    const list=await jumpToStart();
    await openFolds();
    const oldArticle=screen.getByText('Earlier tool prompt').closest('article');
    const tool=oldArticle?.parentElement?.querySelector('.agent-tool');
    expect(tool?.getAttribute('data-status')).toBe('unknown');
    const liveRow=()=>document.querySelector('.agent-working-row');
    list.scrollTop=80;

    await send(delta(1,2,[entry(text('newer','user','Newest turn'))],{activity:'working'}));
    expect(liveRow()?.getAttribute('data-state')).toBe('working');
    expect(onTurnWorking).toHaveBeenLastCalledWith(true);
    expect(tool?.getAttribute('data-status')).toBe('unknown');
    await send(delta(1,3,[],{activity:'waiting'}));
    expect(liveRow()?.getAttribute('data-state')).toBe('waiting');
    expect(onTurnWorking).toHaveBeenLastCalledWith(false);
    await send(delta(1,4,[],{activity:null}));
    expect(liveRow()).toBeNull();
    expect(screen.getByText('Earlier tool prompt').closest('article')).toBe(oldArticle);
    expect(screen.queryByText('Newest turn')).toBeNull();
    expect(list.scrollTop).toBe(80);
  });

  it('shows the recorded turn state as a working row that follows the stream',async()=>{
    render_();await advance(0);await send(hello);
    await send(snapshot(1,1,first.map(message=>entry(message)),'working'));
    const row=()=>document.querySelector('.agent-working-row')?.textContent;
    expect(row()).toMatch(/^Working · /);
    await send(delta(1,2,[],{activity:'waiting'}));expect(row()).toMatch(/^Waiting for you · /);
    await send(delta(1,3,[],{activity:null}));expect(row()).toBeUndefined();
  });
  it('renders the working row in the status slot it is given, outside the panel, and in place without one',async()=>{
    const slot=document.body.appendChild(document.createElement('div'));
    render(<ChatPanel sessionId="host" bound={{agent:'claude' as const,path:'/host/session.jsonl'}} timeline statusSlot={slot}/>);await advance(0);await send(hello);
    await send(snapshot(1,1,first.map(message=>entry(message)),'working'));
    expect(slot.querySelector('.agent-working-row')).not.toBeNull();
    expect(document.querySelector('.chat-panel .agent-working-row')).toBeNull();
    slot.remove();
  });
  it('counts the working clock from when the new turn began, not from the previous finished turn the transcript still ends on',async()=>{
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const old=(id:string,role:string,value:string)=>({...text(id,role,value),timestamp:'2026-11-13T10:00:00Z'});
    render_();await advance(0);await send(hello);
    await send(snapshot(1,1,[entry(old('p1','user','Question')),entry(old('a1','assistant','Answer'))],'working'));
    expect(document.querySelector('.agent-working-row')?.textContent).toMatch(/^Working · 0:0\d/);
    await advance(5000);
    expect(document.querySelector('.agent-working-row')?.textContent).toMatch(/^Working · 0:0[5-9]/);
  });
  it('passes the session facts of the stream to the header and keeps them when a delta carries none',async()=>{
    const sessions:unknown[]=[];
    render(<ChatPanel sessionId="host" shown bound={{agent:'claude',path:'/host/session.jsonl'}} timeline onSession={session=>sessions.push(session)}/>);
    await advance(0);await send(hello);
    await send({...snapshot(1,1,first.map(message=>entry(message))),session:{model:'claude-opus-5-5',mode:'plan',usage:{usedTokens:5}}});
    expect(sessions.at(-1)).toEqual({model:'claude-opus-5-5',mode:'plan',usage:{usedTokens:5}});
    await send(delta(1,2,[],{session:{model:'claude-opus-5-5',mode:'auto'}}));
    expect(sessions.at(-1)).toEqual({model:'claude-opus-5-5',mode:'auto'});
    await send(delta(1,3,[entry(text('a2','assistant','More'))]));
    expect(sessions.at(-1)).toEqual({model:'claude-opus-5-5',mode:'auto'});
    await send(delta(1,4,[],{session:null}));
    expect(sessions.at(-1)).toBeUndefined();
  });
  it('streams a recorded OpenCode session from its database and session, with its footer facts, and no longer polls',async()=>{
    const sessions:unknown[]=[];
    poll=opencodeToolPage;
    render(<ChatPanel sessionId="host" shown bound={{agent:'opencode',path:opencodeDatabase,transcriptSessionId:opencodeToolSession}} timeline onSession={session=>sessions.push(session)}/>);
    await advance(0);
    expect(starts).toEqual([{sessionId:'host',target:{kind:'path',agent:'opencode',path:opencodeDatabase,transcriptSessionId:opencodeToolSession},events:expect.anything()}]);
    const entries=opencodeToolPage.messages.map(message=>({id:message.id,rev:1,message}));
    await send({...hello,agent:'opencode'});await send({...snapshot(1,1,entries),session:opencodeToolPage.session});
    await openFolds();
    expect(screen.getByText('shell')).toBeTruthy();
    expect(sessions.at(-1)).toEqual(opencodeToolPage.session);
    // The reply that was still running when the window opened grows over the stream.
    const reply=entries.at(-1)!;
    await send(delta(1,2,[{...reply,rev:2,message:{...reply.message,blocks:[{type:'text',text:'hello, done'}]}}]));
    expect(screen.getByText('hello, done')).toBeTruthy();
    await advance(20_000);expect(calls('agent_transcript')).toHaveLength(1);
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe('live');
  });
  it('does not stream an OpenCode session of a Herdr pane, which has no database session to name',async()=>{
    poll=opencodePage;
    render(<ChatPanel sessionId="host" shown bound={{agent:'opencode',path:opencodeSession,transcriptSessionId:opencodeSession,herdr:{herdrSession:'s',paneId:'p',terminalId:'t'}}} timeline/>);
    await advance(0);
    expect(starts).toEqual([]);
  });
  it('restarts only its own live watch after host-tools recovery',async()=>{
    const view=render_();await advance(0);await goLive();const old=channel;
    act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'other'})));expect(starts).toHaveLength(1);
    act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'host'})));await advance(0);
    expect(starts).toHaveLength(2);expect(stops).toEqual([{sessionId:'host',watchId:'watch-1'}]);
    await act(async()=>old.onmessage({type:'closed'}));expect(starts).toHaveLength(2);
    view.rerender({shown:false});act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'host'})));await advance(0);expect(starts).toHaveLength(2);
  });
  it('closes the channel when the view is hidden and opens a new one when it is shown again',async()=>{
    const view=render_();await advance(0);await goLive();
    view.rerender({shown:false});await advance(0);
    expect(stops).toEqual([{sessionId:'host',watchId:'watch-1'}]);
    view.rerender({shown:true});await advance(0);
    expect(starts).toHaveLength(2);
  });
});

describe('when the stream cannot be had',()=>{
  it('polls every 2 s with a delayed hint when the channel cannot open, and goes live when it can',async()=>{
    watchFails=true;render_();await advance(0);
    expect(screen.getByText(/Live updates are unavailable, so this view refreshes every 2 seconds/)).toBeTruthy();
    poll=polled(...first,text('a2','assistant','Polled'));await advance(2000);
    expect(screen.getByText('Polled')).toBeTruthy();expect(calls('agent_transcript').length).toBeGreaterThanOrEqual(2);
    watchFails=false;await advance(1000);await send(hello);await send(snapshot(1,1,first.map(message=>entry(message))));
    expect(screen.queryByText(/Live updates are unavailable/)).toBeNull();
    const reads=calls('agent_transcript').length;await advance(10_000);expect(calls('agent_transcript')).toHaveLength(reads);
  });
  it('marks the thread stale after a lost stream, keeps the last update and recovers on the next snapshot',async()=>{
    render_();await advance(0);await goLive();
    pollFails=true;await act(async()=>{channel.onmessage({type:'closed',reason:'disconnected'});});
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe('stale');
    expect(screen.getByText('Answer')).toBeTruthy();
    await advance(7000);expect(screen.getByText(/Connection lost\. Showing the last update from .*; reconnecting\./)).toBeTruthy();
    expect(stops).toHaveLength(1);expect(starts.length).toBeGreaterThanOrEqual(2);
    await send(hello);await send(snapshot(1,1,[...first,text('a2','assistant','After reconnect')].map(message=>entry(message))));
    expect(screen.queryByText(/Connection lost/)).toBeNull();expect(screen.getByText('After reconnect')).toBeTruthy();
  });
  it.each([
    ['a frame out of order','stale',[snapshot(1,1,first.map(message=>entry(message))),delta(1,3,[entry(text('a3','assistant','Skipped'))])]],
    ['a frame that is not a valid page','delayed',[snapshot(1,1,[{id:'x',rev:1,message:{id:'x',role:'bogus',blocks:[]}}])]],
    ['an end frame','stale',[snapshot(1,1,first.map(message=>entry(message))),{type:'end',reason:'IoError'}]],
  ])('falls back to polling after %s and never shows what it could not place',async(_name,state,frames)=>{
    render_();await advance(0);await send(hello);
    for(const frame of frames)await send(frame);
    expect(screen.queryByText('Skipped')).toBeNull();expect(screen.queryByText('x')).toBeNull();
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe(state);
    expect(screen.getByText(/Live updates are unavailable/)).toBeTruthy();
    const reads=calls('agent_transcript').length;await advance(2000);expect(calls('agent_transcript').length).toBeGreaterThan(reads);
  });
  it('ignores frame types it does not know and heartbeats without re-rendering the thread',async()=>{
    render_();await advance(0);await goLive();
    const article=screen.getByText('Answer').closest('article')!;
    await send({type:'heartbeat'});await send({type:'progress',percent:50});
    expect(screen.getByText('Answer').closest('article')).toBe(article);
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe('live');
  });
  it('says what to update when the host companion has no transcript watch, and does not ask again at once',async()=>{
    const open=vi.fn();render_('host',true,open);await advance(0);
    await act(async()=>{channel.onmessage({type:'unavailable',reason:'companion_required'});});
    expect(screen.getByText(/Live updates need a newer host companion/)).toBeTruthy();
    expect(document.querySelector('section.chat-panel')!.getAttribute('data-watch')).toBe('unsupported');
    fireEvent.click(screen.getByRole('button',{name:'Host companion installation'}));expect(open).toHaveBeenCalledOnce();
    // The conversation still updates by polling, and the host is not asked again for a minute.
    poll=polled(...first,text('a2','assistant','Polled'));await advance(2000);expect(screen.getByText('Polled')).toBeTruthy();
    await advance(30_000);expect(starts).toHaveLength(1);
  });
  it('asks a host that could not stream again at once when its companion has just been updated, and only that host',async()=>{
    render_('host');await advance(0);
    await act(async()=>{channel.onmessage({type:'unavailable',reason:'companion_required'});});
    expect(starts).toHaveLength(1);
    const updated=(sessionId:string)=>act(async()=>{window.dispatchEvent(new CustomEvent('lazysh-companion-updated',{detail:{sessionId}}));});
    await updated('another-host');await advance(0);expect(starts).toHaveLength(1);
    await updated('host');await advance(0);expect(starts).toHaveLength(2);
    // Streaming now: a later update of the same host does not reopen it.
    await goLive();await updated('host');await advance(0);expect(starts).toHaveLength(2);
  });
  it.each(['live','lost'] as const)('does not let an older reported poll restore a running turn after the %s watch takes over during report validation',async(state)=>{
    const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310',reportedId='owned-session';
    const report={sessionId:reportedId,agent:'Claude Code',paneId:'%3'};
    const second=text('p2','user','Next question'),draft=text('a2','assistant','Next answer, part one');
    poll={...polled(...first,second),activity:'working'};
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    let checks=0,release:(()=>void)|undefined;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
      if(command==='tmux_chat')return tmuxChatSnapshot;
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{...report,project:'/work',state:'done',summary:'Done',eventCount:1,updatedAt:new Date().toISOString()}]};
      if(command==='agent_reported_history_reference'){
        // First read's final guard, then the poll's guards before and after its page read.
        if(++checks===3)await new Promise<void>(resolve=>{release=resolve;});
        return {schemaVersion:1,sessionId:reportedId,status:'available',reference,paneId:'%3',reportedAt:new Date().toISOString()};
      }
      return fallback(command,args,options);
    });
    render(<ChatPanel sessionId="host" bound={{agent:'claude',path:reference,reference:true,report}} timeline liveState={{state:'idle'}}/>);
    await advance(0);expect(checks).toBe(1);
    await advance(2000);expect(checks).toBe(3);expect(release).toBeTypeOf('function');
    // The old working page already arrived, but its report validation is still waiting.
    await send(hello);await send(snapshot(1,1,[...first,second,draft].map(message=>entry(message))));
    expect(screen.getByText('Next answer, part one')).toBeTruthy();
    expect(document.querySelectorAll('.agent-turn[data-running=true]')).toHaveLength(0);
    if(state==='lost')await act(async()=>{channel.onmessage({type:'closed',reason:'disconnected'});});
    await act(async()=>{release!();});
    // No activity field: the watch's last state was already clear.
    if(state==='live')await send(delta(1,2,[entry(text('a2','assistant','Next answer, done'),2)]));
    expect(screen.getAllByRole('region',{name:'Turn'})).toHaveLength(2);
    expect(screen.getByText('Answer')).toBeTruthy();
    expect(screen.getByText(state==='live'?'Next answer, done':'Next answer, part one')).toBeTruthy();
    expect(document.querySelectorAll('.agent-turn[data-running=true]')).toHaveLength(0);
  });

  it('keeps the background-work panel current from the stream: a snapshot carries the work, a delta that changes it replaces it and one that does not leaves it',async()=>{
    render_();await advance(0);await send(hello);
    const task=(state:string)=>({id:'b1',kind:'shell',title:'Wait for CI',state,events:[],startedAt:new Date().toISOString()});
    await send({...snapshot(1,1,first.map(message=>entry(message))),work:[task('running')]});
    expect(screen.getByRole('button',{name:'1 running'})).toBeTruthy();
    await send(delta(1,2,[entry(text('a2','assistant','More'))]));
    expect(screen.getByRole('button',{name:'1 running'})).toBeTruthy();
    await send(delta(1,3,[],{work:[task('done')]}));
    expect(screen.queryByRole('button',{name:/running/})).toBeNull();
    await send(delta(1,4,[],{work:[task('running')]}));
    expect(screen.getByRole('button',{name:'1 running'})).toBeTruthy();
    await send(delta(1,5,[],{work:null}));
    expect(screen.queryByRole('button',{name:/running/})).toBeNull();
  });
});

describe('a conversation the companion reports as too large',()=>{
  it('says so once and stops reading it instead of polling a file that will never open',async()=>{
    watchFails=true;
    vi.mocked(invoke).mockImplementation(async(command)=>{
      if(command==='agent_watch_start')throw new Error('no channel');
      if(command==='agent_transcript')throw new Error('lazysh-agent: TooLarge: operation failed');
      throw new Error(`Unexpected ${command}`);
    });
    render_();await advance(0);
    expect(screen.getByRole('alert').textContent).toBe('This conversation exceeds the supported reading limit. Your draft stays in Agent view.');
    const reads=calls('agent_transcript').length;
    await advance(60_000);
    expect(calls('agent_transcript')).toHaveLength(reads);
  });
});

describe('tool calls in the timeline',()=>{
  it('shows a tool call as one card that its result updates in place, without a second block or a scroll jump',async()=>{
    render_();await advance(0);await goLive();
    const call={id:'t1',role:'assistant',blocks:[{type:'tool_use',id:'tool-1',name:'Bash',text:JSON.stringify({command:'cargo test'})}]};
    await send(snapshot(1,2,[...first.map(message=>entry(message)),entry(call as never)],'working'));
    await openFolds();
    const card=()=>[...new Set(screen.getAllByText('cargo test').map(node=>node.closest('details.agent-tool')))];
    expect(card()).toHaveLength(1);
    expect(card()[0]!.getAttribute('data-status')).toBe('running');
    const before=card()[0];
    const result={id:'r1',role:'tool',blocks:[{type:'tool_result',id:'tool-1',text:'Exit code 1\nfailed: 2 tests',isError:true}]};
    await send(delta(1,3,[entry(result as never)]));
    expect(card()).toHaveLength(1);
    expect(card()[0]).toBe(before);
    expect(card()[0]!.getAttribute('data-status')).toBe('error');
    expect(screen.getByLabelText('Output').textContent).toBe('failed: 2 tests');
    expect(screen.queryByText('Recorded tool error')).toBeNull();
  });
  it('shows a running mark only on a call of the turn in progress',async()=>{
    render_();await advance(0);await goLive();
    const call=(id:string,command:string)=>({id:`m-${id}`,role:'assistant',blocks:[{type:'tool_use',id,name:'Bash',text:JSON.stringify({command})}]});
    await send(snapshot(1,2,[...first.map(message=>entry(message)),entry(call('old','sleep 1') as never),entry(text('p2','user','Next') as never),entry(call('new','sleep 2') as never)],'working'));
    await openFolds();
    const status=(command:string)=>screen.getAllByText(command)[0].closest('details.agent-tool')!.getAttribute('data-status');
    expect(status('sleep 2')).toBe('running');
    expect(status('sleep 1')).toBe('unknown');
  });
});

describe('plan calls in the timeline',()=>{
  it('draws no row for the result of a plan call, which the plan chip already shows',async()=>{
    const plan={id:'m-plan',role:'assistant',blocks:[{type:'tool_use',id:'todo-1',name:'TodoWrite',text:'{}',card:{kind:'plan',entries:[{text:'Run the suite',status:'in_progress'}]}}]};
    const result={id:'m-res',role:'tool',blocks:[{type:'tool_result',id:'todo-1',text:'Todos have been modified successfully'}]};
    poll=polled(...first,plan,result);
    render_();await advance(0);
    expect(screen.queryByText('Todos have been modified successfully')).toBeNull();
    expect(screen.getByRole('button',{name:/0 of 1/})).toBeTruthy();
  });
});

describe('message time',()=>{
  const stamped=(id:string,role:string,value:string,timestamp?:string)=>({...text(id,role,value),...(timestamp?{timestamp}:{})});
  it('keeps the time of a message under it for a screen reader and shows it after a tap, without rendering the list again',async()=>{
    poll=polled(stamped('p1','user','Question','2026-11-13T10:30:00Z'),stamped('a1','assistant','Answer'));
    render_();await advance(0);
    const message=screen.getByText('Question').closest('article')!;
    const time=message.querySelector('time')!;
    expect(time.getAttribute('datetime')).toBe('2026-11-13T10:30:00Z');
    expect(time.textContent).toMatch(/^Sent .*2026/);
    expect(message.hasAttribute('data-stamped')).toBe(false);
    const renders=markdownRenders.get('Question');
    fireEvent.click(message);
    expect(message.hasAttribute('data-stamped')).toBe(true);
    fireEvent.click(message);
    expect(message.hasAttribute('data-stamped')).toBe(false);
    expect(markdownRenders.get('Question')).toBe(renders);
    // A message the agent wrote without a time has nothing to show.
    expect(screen.getByText('Answer').closest('article')!.querySelector('time')).toBeNull();
  });
  it('shows Copy message after a tap even for a message the agent wrote without a time',async()=>{
    poll=polled(stamped('a1','assistant','Answer'));
    render_();await advance(0);
    const message=screen.getByText('Answer').closest('article')!;
    expect(message.querySelector('time')).toBeNull();
    fireEvent.click(message);
    expect(message.hasAttribute('data-stamped')).toBe(true);
    expect(message.querySelector('button.agent-copy')).not.toBeNull();
  });
  it('does not toggle the time when the tap ends a text selection',async()=>{
    poll=polled(stamped('a2','assistant','Done','2026-11-13T10:31:00Z'));
    render_();await advance(0);
    const message=screen.getByText('Done').closest('article')!;
    const selection=vi.spyOn(window,'getSelection').mockReturnValue({isCollapsed:false} as Selection);
    fireEvent.click(message);
    expect(message.hasAttribute('data-stamped')).toBe(false);
    selection.mockRestore();
  });
});
