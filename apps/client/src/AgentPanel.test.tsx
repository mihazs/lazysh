// @vitest-environment jsdom
import {StrictMode,useEffect,useRef,useState,type ComponentProps} from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentPanel, parseReportedHistory, parseSnapshot,type ReportedHistorySource } from './AgentPanel';
import {applyAccessStatus,captureAccess} from './access';
import {refreshAgents} from './agentsRefresh';
import HerdrAgentsPanel,{parseHerdrAgents} from './HerdrAgentsPanel';
import HerdrNavigation from './HerdrNavigation';
import {herdrNavigationTree as tree} from './test/herdrNavigation';
import {t,uiI18n} from './i18n/core';
import {updateInbox,getInbox,type InboxRow} from './notificationStore';

vi.mock('@tauri-apps/api/core', async original => ({...await original<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),Channel:class {onmessage?:unknown;}}));
vi.mock('./ApprovalPanel', () => ({default: () => null}));
const session = { sessionId: 'a', agent: 'Claude Code', project: '/work', state: 'needs_attention', updatedAt: '2026-10-24T19:30:00Z', summary: 'Permission requested', paneId: '%1', eventCount: 2 };
let generation=0;
function access(locked=false) {
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked,generation:String(++generation),...(locked?{}:{nonce:'a'.repeat(64)})});
}
function deferredRead() {
  let resolve!:(value:unknown)=>void,reject!:(reason:Error)=>void;
  const promise=new Promise<unknown>((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
it('reports a companion only for a successful snapshot owned by the current session', async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  const old=deferredRead(),current=deferredRead(),ready=vi.fn();
  vi.mocked(invoke).mockImplementation((command,args)=>command==='agent_snapshot'
    ? (args && 'sessionId' in args && args.sessionId==='old' ? old.promise : current.promise)
    : Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true}));
  const view=render(<AgentPanel sessionId="old" onCompanionReady={ready}/>);
  view.rerender(<AgentPanel sessionId="current" onCompanionReady={ready}/>);
  await act(async()=>old.resolve({schemaVersion:1,sessions:[]}));
  expect(ready).not.toHaveBeenCalled();
  await act(async()=>current.resolve({schemaVersion:1,sessions:[]}));
  expect(ready).toHaveBeenCalledExactlyOnceWith('current');
});
it('does not report companion readiness after access is revoked',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  const pending=deferredRead(),ready=vi.fn();
  vi.mocked(invoke).mockImplementation(command=>command==='agent_snapshot' ? pending.promise : Promise.resolve({}));
  render(<AgentPanel sessionId="owned" onCompanionReady={ready}/>);
  await act(async()=>{access(true);access();pending.resolve({schemaVersion:1,sessions:[]});});
  expect(ready).not.toHaveBeenCalled();
});
it('lists unread notifications in Activity, opens the originating session on tap and marks it read',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(command=>command==='agent_snapshot'?Promise.resolve({schemaVersion:1,sessions:[]}):Promise.resolve({}));
  const row=(id:string,agent:string,sessionId:string,read:boolean):InboxRow=>({id:id.repeat(64),eventId:id.repeat(64),sessionId,hostId:sessionId,hostName:sessionId,agent,project:'/work',agentSessionId:'s',state:'done',updatedAt:'2026-10-24T22:00:00.000Z',paneId:'%1',...(read?{readEventId:id.repeat(64)}:{})});
  updateInbox({rows:[row('a','Fresh','ssh1',false),row('b','Seen','ssh1',true),row('c','Stranded','gone',false)]});
  const opened=vi.fn();window.addEventListener('lazysh-inbox-open',opened);
  render(<AgentPanel sessionId="ssh1" inboxSessions={[{id:'ssh1',hostId:'ssh1',name:'Dev',connected:true}]}/>);
  expect(screen.getByRole('article',{name:'Fresh'})).toBeTruthy();
  expect(screen.queryByRole('article',{name:'Seen'})).toBeNull();
  expect((within(screen.getByRole('article',{name:'Stranded'})).getByRole('button',{name:'Open connected session'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(screen.getByRole('article',{name:'Fresh'})).getByRole('button',{name:'Open connected session'}));
  expect(opened).toHaveBeenCalledOnce();
  expect((opened.mock.calls[0][0] as CustomEvent).detail).toMatchObject({sessionId:'ssh1',paneId:'%1'});
  expect(getInbox().rows.find(item=>item.agent==='Fresh')?.readEventId).toBe('a'.repeat(64));
  expect(screen.queryByRole('article',{name:'Fresh'})).toBeNull();
  fireEvent.click(screen.getByRole('checkbox',{name:'Show read'}));
  expect(screen.getByRole('article',{name:'Seen'})).toBeTruthy();
  window.removeEventListener('lazysh-inbox-open',opened);updateInbox({rows:[]});
});
it('leaves the inbox out of Activity when no notifications exist',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(command=>command==='agent_snapshot'?Promise.resolve({schemaVersion:1,sessions:[]}):Promise.resolve({}));
  updateInbox({rows:[]});
  render(<AgentPanel sessionId="ssh1" inboxSessions={[]}/>);
  expect(screen.queryByRole('checkbox',{name:'Show read'})).toBeNull();
});
/** These tests count tree reads: a host without an event stream is the case they cover, so the stream cannot open. */
const noStream=<T,>(answer:(command:string)=>T)=>(command:string)=>command==='agent_watch_start'?Promise.reject(new Error('no stream')):answer(command);
async function pollingClock(run:(invoke:typeof import('@tauri-apps/api/core').invoke)=>Promise<void>) {
  vi.useFakeTimers();
  try {await run((await import('@tauri-apps/api/core')).invoke);}
  finally {cleanup();vi.useRealTimers();}
}
beforeEach(()=>{generation+=10;access();});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function SetupBoard(props:ComponentProps<typeof AgentPanel>) {
  const [opened,setOpened]=useState(false),[expanded,setExpanded]=useState(false),[target,setTarget]=useState<HTMLDivElement|null>(null);
  const initial=useRef(props.sessionId);
  useEffect(()=>{if(initial.current!==props.sessionId){initial.current=props.sessionId;setOpened(false);setExpanded(false);}},[props.sessionId]);
  const open=()=>{setOpened(true);setExpanded(value=>!value);};
  return <><button onClick={open}>{t('agentsSetupAction')}</button><AgentPanel {...props} settingsTarget={opened ? target : null} settingsActive={expanded} onOpenSetup={open}/>
    <div ref={setTarget} hidden={!expanded}/></>;
}
describe('agent activity', () => {
  it('does not show a setup button on the Agents page', () => {
    render(<AgentPanel sessionId="ssh-one" />);
    expect(screen.queryByRole('button', {name: t('agentsSetupAction')})).toBeNull();
  });
  it('accepts versioned snapshots and rejects malformed host data', () => {
    expect(parseSnapshot({ schemaVersion: 1, sessions: [session] })).toEqual([session]);
    for (const value of [null, { schemaVersion: 2, sessions: [] }, { schemaVersion: 1, sessions: [{ ...session, state: 'approved' }] }, { schemaVersion: 1, sessions: [{ ...session, eventCount: -1 }] }]) expect(() => parseSnapshot(value)).toThrow();
  });
  it('shows no list of host processes even when the companion reports discovered ones', async () => {
    const {invoke}=await import('@tauri-apps/api/core');
    const running={status:'available',processes:[{agent:'Codex',pid:123,startTime:456}]};
    vi.mocked(invoke).mockImplementation(noStream(command=>Promise.resolve(command==='agent_snapshot'
      ? {schemaVersion:1,sessions:[session],liveAgents:running} : {})));
    render(<AgentPanel sessionId="ssh-one" />);
    expect(await screen.findByText(session.summary)).toBeTruthy();
    expect(screen.queryByRole('region',{name:/running agent processes/i})).toBeNull();
    expect(screen.queryByText(/Process 123/)).toBeNull();
  });
  it('shows actual host events without an unimplemented approval action', async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockResolvedValue({ schemaVersion: 1, sessions: [session] });
    render(<SetupBoard sessionId="ssh-one" />);
    expect(await screen.findByText('Permission requested')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('agent_snapshot', { sessionId: 'ssh-one' }, { headers: { "X-Lazysh-Access": expect.any(String) } });
    expect(screen.queryByRole('button', { name: /allow|approve/i })).toBeNull();
  });
  it('explains setup when the host companion is unavailable', async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockRejectedValue({ message: 'lazysh-agent: command not found' });
    render(<SetupBoard sessionId="ssh-one" />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Connect your agents.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
    expect(screen.getByRole('button',{name:'Install companion'})).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith('get_companion_settings',expect.anything(), { headers: { "X-Lazysh-Access": expect.any(String) } });
    expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull();
  });
  it('verifies the new host companion before loading settings after a session change',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation((command,args)=>{
      if(command==='agent_snapshot')return args && 'sessionId' in args && args.sessionId==='new-host'?new Promise(()=>{}):Promise.resolve({schemaVersion:1,sessions:[]});
      return Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
    });
    const {rerender}=render(<SetupBoard sessionId="old-host"/>);
    fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
    await waitFor(()=>expect(invoke).toHaveBeenCalledWith('get_companion_settings',{sessionId:'old-host'}, { headers: { "X-Lazysh-Access": expect.any(String) } }));
    rerender(<SetupBoard sessionId="new-host"/>);
    expect(invoke).not.toHaveBeenCalledWith('get_companion_settings',{sessionId:'new-host'}, { headers: { "X-Lazysh-Access": expect.any(String) } });
    expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull();
  });
});

const reported={schemaVersion:1,status:'available',sessionId:'a',path:'/work/Claude 世界.jsonl ',reportedAt:'2026-10-24T19:30:00Z',paneId:'%1'};
async function historyFixture(result:unknown, rows:object[]=[session]) {
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:rows};
    if(command==='agent_reported_history')return typeof result==='function'?result(args):result;
    return {schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true};
  });
  return vi.mocked(invoke);
}
it('offers exact reported Claude history only after the selected row action and preserves raw metadata',async()=>{
  const invoke=await historyFixture(reported,[session,{...session,agent:'Codex',sessionId:'other',summary:'Other agent'}]);
  const route=vi.fn((_source:ReportedHistorySource)=>{});render(<AgentPanel sessionId="ssh-exact" onUseReportedHistory={route}/>);
  const row=await screen.findByText('Permission requested');
  expect(screen.getAllByRole('button',{name:'Use reported history'})).toHaveLength(1);
  expect(invoke.mock.calls.filter(([command])=>command==='agent_reported_history')).toHaveLength(0);
  fireEvent.click(within(row.closest('article')!).getByRole('button',{name:'Use reported history'}));
  await waitFor(()=>expect(route).toHaveBeenCalledTimes(1));
  expect(invoke).toHaveBeenCalledWith('agent_reported_history',{sessionId:'ssh-exact',agentSessionId:'a'},{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
  const source=route.mock.calls[0][0];expect(source).toMatchObject({sessionId:'ssh-exact',agentSessionId:'a',path:reported.path,reportedAt:reported.reportedAt,paneId:'%1'});
  expect(Object.isFrozen(source)).toBe(true);expect(source.lease.current()).toBe(true);
  expect(invoke.mock.calls.filter(([command])=>['agent_transcript','agent_transcripts'].includes(command))).toHaveLength(0);
});
it.each(['missing','ambiguous'] as const)('keeps the board/settings and manual fallback usable for %s metadata',async status=>{
  const invoke=await historyFixture({schemaVersion:1,status,sessionId:'a'});const route=vi.fn();
  render(<SetupBoard sessionId="ssh-one" onUseReportedHistory={route}/>);fireEvent.click(await screen.findByRole('button',{name:'Use reported history'}));
  await screen.findByText(t(status==='missing'?'agentsHistoryMissing':'agentsHistoryAmbiguous'));
  expect(screen.getByText(t('agentsHistoryManual'))).toBeTruthy();expect(screen.getByText('Permission requested')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));expect(screen.getByRole('region',{name:'Host companion settings'})).toBeTruthy();expect(route).not.toHaveBeenCalled();
  act(()=>refreshAgents());await waitFor(()=>expect(invoke.mock.calls.filter(([command])=>command==='agent_snapshot')).toHaveLength(2));
});
it.each(['old companion: unrecognized arguments: reported-history','agentsHistoryInvalid'])('keeps old companion/raw failures verbatim with a static manual hint: %s',async raw=>{
  await historyFixture(()=>Promise.reject(raw));render(<SetupBoard sessionId="ssh-one" onUseReportedHistory={vi.fn()}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Use reported history'}));expect(await screen.findByRole('alert')).toHaveProperty('textContent',raw);
  expect(screen.getByText(t('agentsHistoryManual'))).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));expect(screen.getByRole('region',{name:'Host companion settings'})).toBeTruthy();
});
it.each(['/path/with spaces/世界.jsonl ',String.raw`C:\Users\owner\Claude.jsonl`,String.raw`\\host\share\Claude.jsonl`,String.raw`\\?\C:\owner\Claude.jsonl`])('admits exact absolute metadata spelling without UI filesystem resolution: %s',path=>{
  expect(parseReportedHistory({...reported,path},'a')).toEqual({...reported,path});
});
it('rejects malformed or mismatched lookup metadata and paths instead of guessing a source',()=>{
  for(const value of [null,{...reported,schemaVersion:2},{...reported,sessionId:'other'},
    {...reported,path:'relative.jsonl'},{...reported,path:'~/history.jsonl'},{...reported,path:'C:relative'},
    {...reported,path:String.raw`\\server`},{...reported,path:'/bad\u0000file'},{...reported,path:'/bad\ud800'},
    {...reported,path:'/'+ '😀'.repeat(1024)},{...reported,reportedAt:'yesterday'},{...reported,paneId:undefined},
    {...reported,status:'missing'},{...reported,status:'ambiguous'},{...reported,status:'unknown'}])expect(()=>parseReportedHistory(value,'a')).toThrow();
});
it('admits a canonical opaque reference in place of a path, and the other way round never',()=>{
  const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310';
  const {path:_path,...named}={...reported,reference};
  expect(parseReportedHistory(named,'a','reference')).toEqual(named);
  expect(parseReportedHistory({schemaVersion:1,sessionId:'a',status:'missing'},'a','reference')).toEqual({schemaVersion:1,sessionId:'a',status:'missing'});
  for(const value of [{...named,reference:'/host/history.jsonl'},{...named,reference:reference.toUpperCase()},{...named,reference:`${reference} `},{...named,reference:undefined},
    {...named,path:'/host/history.jsonl'},{...reported,reference:undefined},{schemaVersion:1,sessionId:'a',status:'missing',reference}])expect(()=>parseReportedHistory(value,'a','reference')).toThrow();
  // The path-taking lookup of the Agents shortcut refuses a reply that names a reference.
  expect(()=>parseReportedHistory({...reported,reference},'a')).toThrow();
});
it.each((['source','access','unmount','activity'] as const).flatMap(transition=>(['success','failure'] as const).map(outcome=>({transition,outcome}))))('drops same-mounted late lookup $outcome after $transition ownership ends',async({transition,outcome})=>{
    let finish!:(value:unknown)=>void,fail!:(error:unknown)=>void;
    const invoke=await historyFixture(()=>new Promise((yes,no)=>{finish=yes;fail=no;}));const route=vi.fn();
    const view=render(<AgentPanel sessionId="ssh-old" onUseReportedHistory={route}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Use reported history'}));
    await waitFor(()=>expect(invoke.mock.calls.filter(([command])=>command==='agent_reported_history')).toHaveLength(1));
    if(transition==='access')await act(async()=>{access(true);access();});
    else if(transition==='source')view.rerender(<AgentPanel sessionId="ssh-new" onUseReportedHistory={route}/>);
    else if(transition==='activity'){view.rerender(<AgentPanel sessionId="ssh-old" activityVisible={false} onUseReportedHistory={route}/>);view.rerender(<AgentPanel sessionId="ssh-old" activityVisible onUseReportedHistory={route}/>);}
    else view.unmount();
    await act(async()=>{if(outcome==='success')finish(reported);else fail('obsolete lookup error');});
    expect(route).not.toHaveBeenCalled();expect(screen.queryByRole('alert')).toBeNull();
    expect(invoke.mock.calls.filter(([command])=>command==='agent_reported_history')).toHaveLength(1);
    view.unmount();
});
it.each(['source','activity'] as const)('does not let an old lookup settle a newer explicit lookup after $transition',async transition=>{
  const pending:((value:unknown)=>void)[]=[];
  const invoke=await historyFixture(()=>new Promise(yes=>pending.push(yes)));const route=vi.fn();
  const view=render(<AgentPanel sessionId="ssh-old" onUseReportedHistory={route}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Use reported history'}));await waitFor(()=>expect(pending).toHaveLength(1));
  if(transition==='source')view.rerender(<AgentPanel sessionId="ssh-new" onUseReportedHistory={route}/>);
  else{view.rerender(<AgentPanel sessionId="ssh-old" activityVisible={false} onUseReportedHistory={route}/>);view.rerender(<AgentPanel sessionId="ssh-old" activityVisible onUseReportedHistory={route}/>);}
  fireEvent.click(await screen.findByRole('button',{name:'Use reported history'}));await waitFor(()=>expect(pending).toHaveLength(2));
  await act(async()=>{pending[0](reported);});expect(route).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:'Use reported history'})).toHaveProperty('disabled',true);
  await act(async()=>{pending[1](reported);});await waitFor(()=>expect(route).toHaveBeenCalledTimes(1));
  expect(route.mock.calls[0][0]).toMatchObject({sessionId:transition==='source'?'ssh-new':'ssh-old',agentSessionId:'a'});
  expect(invoke.mock.calls.filter(([command])=>command==='agent_reported_history')).toHaveLength(2);
});
it.each(['en','pt-BR','es'])('keeps reported-history action and fallback localized in %s',async locale=>{
  await historyFixture({schemaVersion:1,status:'missing',sessionId:'a'});
  try {
    await uiI18n.changeLanguage(locale);render(<SetupBoard sessionId="ssh-one" onUseReportedHistory={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button',{name:t('agentsHistoryUse')}));
    await screen.findByText(t('agentsHistoryMissing'));expect(screen.getByText(t('agentsHistoryManual'))).toBeTruthy();
  } finally {await uiI18n.changeLanguage('en');}
});

const discoveryRows=()=>[session,{...session,sessionId:'b',agent:'Codex',project:'/api',state:'working',summary:'Implement parser'},{...session,sessionId:'c',agent:'Gemini',project:'/docs',state:'done',summary:'Published guide'}];
it('searches agent, project and summary locally with matching status counts and explicit clear filters',async()=>{
  const invoke=await historyFixture(reported,discoveryRows());render(<AgentPanel sessionId="discovery"/>);
  await screen.findByText('Implement parser');await act(async()=>{});
  const before=invoke.mock.calls.length;
  const search=screen.getByRole('searchbox',{name:'Search reported agents'});
  const filters=screen.getByRole('group',{name:'Reported status'});
  expect(within(filters).getByRole('button',{name:'All 3'})).toHaveProperty('ariaPressed','true');
  for(const [query,summary] of [['PARSER','Implement parser'],['/docs','Published guide'],['claude','Permission requested']]) {
    fireEvent.change(search,{target:{value:query}});
    expect(screen.getByText(summary)).toBeTruthy();expect(document.querySelectorAll('.agent-card')).toHaveLength(1);
    expect(within(filters).getByRole('button',{name:'All 1'})).toBeTruthy();
  }
  fireEvent.click(within(filters).getByRole('button',{name:'Working 0'}));
  expect(screen.getByText('No matching reported agents')).toBeTruthy();expect(document.querySelectorAll('.agent-card')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:'Clear filters'}));
  expect(search).toHaveProperty('value','');expect(document.querySelectorAll('.agent-card')).toHaveLength(3);
  expect(invoke.mock.calls.length).toBe(before);
});
it.each([
  ['en','Attention','Needs you'],['pt-BR','Atenção','Precisa de você'],['es','Atención','Te necesita'],
])('labels recorded attention neutrally in %s without changing inbox wording',async(locale,attention,inbox)=>{
  await act(async()=>{await uiI18n.changeLanguage(locale);});
  try {
    await historyFixture(reported);render(<AgentPanel sessionId="neutral-attention"/>);
    expect(await screen.findByRole('region',{name:attention})).toBeTruthy();
    expect(t('inboxNeedsYou')).toBe(inbox);
    expect(screen.queryByRole('button',{name:/approve|allow|permitir/i})).toBeNull();
  } finally {await act(async()=>{await uiI18n.changeLanguage('en');});}
});
it('refreshes the selected native status without a Terminal handoff',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  const updated=deferredRead();
  let snapshots=0;
  vi.mocked(invoke).mockImplementation(command=>command==='agent_snapshot'
    ? ++snapshots===1?Promise.resolve({schemaVersion:1,sessions:[session]}):updated.promise
    : Promise.resolve({}));
  render(<AgentPanel sessionId="reported-status" showHerdr={false}/>);
  fireEvent.click(await screen.findByRole('button',{name:'View Claude Code report for /work'}));
  const detail=screen.getByRole('region',{name:'Selected report'}),shown=within(detail);
  const refresh=shown.getByRole('button',{name:'Refresh'});
  expect(shown.getByText('Last reported state from this host.')).toBeTruthy();
  expect(shown.queryByText(/check the terminal/i)).toBeNull();
  const before=vi.mocked(invoke).mock.calls.length;
  fireEvent.click(refresh);
  expect(refresh).toHaveProperty('disabled',true);
  fireEvent.click(refresh);
  await act(async()=>updated.resolve({schemaVersion:1,sessions:[{...session,state:'done',summary:'Newest host report',updatedAt:'2026-10-24T19:31:00Z'}]}));
  expect(screen.getByRole('region',{name:'Selected report'})).toBe(detail);
  expect(shown.getByText('Newest host report')).toBeTruthy();
  expect(shown.getByText('Done')).toBeTruthy();
  expect(refresh).toHaveProperty('disabled',false);
  expect(vi.mocked(invoke).mock.calls.slice(before).map(([command,args])=>[command,args])).toEqual([['agent_snapshot',{sessionId:'reported-status'}]]);
});
it('keeps selected reported context, search focus and draft through locale updates, then retires a filtered row',async()=>{
  await historyFixture(reported,discoveryRows());render(<AgentPanel sessionId="selection"/>);
  const trigger=await screen.findByRole('button',{name:'View Claude Code report for /work'});
  fireEvent.click(trigger);
  let selected=screen.getByRole('region',{name:'Selected report'});
  expect(document.activeElement).toBe(selected);
  fireEvent.click(within(selected).getByText('Report details'));
  expect(within(selected).getByText('%1')).toBeTruthy();expect(within(selected).getByText('a')).toBeTruthy();
  expect(within(selected).queryByRole('button',{name:/jump|attach|approve/i})).toBeNull();
  fireEvent.click(within(selected).getByRole('button',{name:'Clear selection'}));
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);selected=screen.getByRole('region',{name:'Selected report'});
  expect(document.activeElement).toBe(selected);
  const search=screen.getByRole('searchbox');fireEvent.change(search,{target:{value:'Permission'}});search.focus();
  try {
    await act(async()=>{await uiI18n.changeLanguage('pt-BR');});
    expect(screen.getByRole('searchbox')).toBe(search);expect(document.activeElement).toBe(search);expect(search).toHaveProperty('value','Permission');
    expect(screen.getByRole('region',{name:'Relato selecionado'})).toBe(selected);
    fireEvent.change(search,{target:{value:'Codex'}});expect(screen.queryByRole('region',{name:'Relato selecionado'})).toBeNull();
    fireEvent.change(search,{target:{value:''}});expect(screen.queryByRole('region',{name:'Relato selecionado'})).toBeNull();
  } finally {await act(async()=>{await uiI18n.changeLanguage('en');});}
});
it.each([
  ['en','Reported multiplexer server'],['pt-BR','Servidor do multiplexador reportado'],['es','Servidor del multiplexor reportado'],
])('names the tmux server of a reported pane in %s and omits it for a companion that does not record it',async(locale,label)=>{
  await historyFixture(reported,[{...session,paneServer:'tmux:work'},{...session,sessionId:'older',project:'/old'}]);render(<AgentPanel sessionId="pane-server"/>);
  const open=async(name:string)=>{fireEvent.click(await screen.findByRole('button',{name}));const region=screen.getByRole('region',{name:/Selected report|Relato selecionado|Informe seleccionado/});fireEvent.click(within(region).getByText(/Report details|Detalhes do relato|Detalles del informe/));return region;};
  try {
    await act(async()=>{await uiI18n.changeLanguage(locale);});
    const named=await open(t('agentsSelectReport',{agent:'Claude Code',project:'/work'}));
    expect(within(named).getByText(label)).toBeTruthy();expect(within(named).getByText('tmux:work')).toBeTruthy();
    fireEvent.click(within(named).getByRole('button',{name:t('agentsClearSelection')}));
    const older=await open(t('agentsSelectReport',{agent:'Claude Code',project:'/old'}));
    expect(within(older).queryByText(label)).toBeNull();expect(within(older).getByText('%1')).toBeTruthy();
  } finally {await act(async()=>{await uiI18n.changeLanguage('en');});}
});
it('accepts a snapshot that names a pane server and rejects one that is not text',()=>{
  expect(parseSnapshot({schemaVersion:1,sessions:[{...session,paneServer:'rmux:work'}]})[0].paneServer).toBe('rmux:work');
  for(const paneServer of [7,null,'x'.repeat(257)]) expect(()=>parseSnapshot({schemaVersion:1,sessions:[{...session,paneServer}]})).toThrow();
});
it('retires selection across host changes while preserving the search draft',async()=>{
  await historyFixture(reported);const view=render(<AgentPanel sessionId="source-a"/>);
  fireEvent.click(await screen.findByRole('button',{name:'View Claude Code report for /work'}));
  const search=screen.getByRole('searchbox');fireEvent.change(search,{target:{value:'Permission'}});search.focus();
  view.rerender(<AgentPanel sessionId="source-b"/>);
  await screen.findByText('Permission requested');
  expect(screen.queryByRole('region',{name:'Selected report'})).toBeNull();
  expect(screen.getByRole('searchbox')).toBe(search);expect(document.activeElement).toBe(search);expect(search).toHaveProperty('value','Permission');
});
it.each(['success','failure'])('retires vanished reports and drops their held history %s without resurrecting selection',async outcome=>{
  let finish!:(value:unknown)=>void,fail!:(error:unknown)=>void;
  const rows=[session];const route=vi.fn();
  const invoke=await historyFixture(()=>new Promise((yes,no)=>{finish=yes;fail=no;}),rows);
  render(<AgentPanel sessionId="row-owner" onUseReportedHistory={route}/>);
  fireEvent.click(await screen.findByRole('button',{name:'View Claude Code report for /work'}));
  fireEvent.click(screen.getByRole('button',{name:'Use reported history'}));
  rows.splice(0);act(()=>refreshAgents());
  await waitFor(()=>expect(document.querySelectorAll('.agent-card')).toHaveLength(0));
  expect(screen.queryByRole('region',{name:'Selected report'})).toBeNull();
  await act(async()=>{if(outcome==='success')finish(reported);else fail('retired row error');});
  expect(route).not.toHaveBeenCalled();expect(screen.queryByText('retired row error')).toBeNull();
  rows.push(session);act(()=>refreshAgents());await screen.findByText('Permission requested');
  expect(screen.queryByRole('region',{name:'Selected report'})).toBeNull();
  expect(invoke.mock.calls.filter(([command])=>command==='agent_reported_history')).toHaveLength(1);
});
it('hides old reports after refresh failure and preserves the query for explicit retry',async()=>{
  const invoke=await historyFixture(reported);render(<AgentPanel sessionId="failed-refresh"/>);
  fireEvent.click(await screen.findByRole('button',{name:'View Claude Code report for /work'}));
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'Permission'}});
  invoke.mockRejectedValueOnce('snapshot unavailable');act(()=>refreshAgents());
  await screen.findByText('snapshot unavailable');expect(document.querySelectorAll('.agent-card')).toHaveLength(0);
  expect(screen.queryByRole('region',{name:'Selected report'})).toBeNull();expect(screen.getByRole('searchbox')).toHaveProperty('value','Permission');
  act(()=>refreshAgents());await screen.findByText('Permission requested');
  expect(screen.queryByRole('region',{name:'Selected report'})).toBeNull();
});
it('refuses ambiguous board selection when reports duplicate the same identity',async()=>{
  await historyFixture(reported,[session,{...session,summary:'duplicate'}]);render(<AgentPanel sessionId="duplicate-board"/>);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','Invalid agent session.');
  expect(document.querySelectorAll('.agent-card')).toHaveLength(0);
});
it('keeps distinct literal report keys separate',async()=>{
  await historyFixture(reported,[{...session,agent:'a:b',sessionId:'c'},{...session,agent:'a',sessionId:'b:c'}]);render(<AgentPanel sessionId="literal-board"/>);
  fireEvent.click(await screen.findByRole('button',{name:'View a:b report for /work'}));
  expect(within(screen.getByRole('region',{name:'Selected report'})).getByText('c')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'View a report for /work'}));
  expect(within(screen.getByRole('region',{name:'Selected report'})).getByText('b:c')).toBeTruthy();
});
it('keeps the selected identity and focused search draft when explicit refresh updates its report',async()=>{
  const rows=[{...session,state:'working'}];await historyFixture(reported,rows);render(<AgentPanel sessionId="updated-report"/>);
  fireEvent.click(await screen.findByRole('button',{name:'View Claude Code report for /work'}));
  const details=screen.getByRole('region',{name:'Selected report'}),search=screen.getByRole('searchbox');
  const originalRow=screen.getByRole('button',{name:'View Claude Code report for /work'});
  fireEvent.change(search,{target:{value:'/work'}});search.focus();
  rows[0]={...session,state:'done',eventCount:9,summary:'Completed permission review'};
  act(()=>refreshAgents());
  await within(details).findByText('Completed permission review');
  expect(screen.getByRole('region',{name:'Selected report'})).toBe(details);
  expect(within(details).getByText('Done')).toBeTruthy();expect(within(details).getByText('9')).toBeTruthy();
  expect(search).toHaveProperty('value','/work');expect(document.activeElement).toBe(search);
  const currentRow=screen.getByRole('button',{name:'View Claude Code report for /work'});
  expect(originalRow.isConnected).toBe(false);expect(currentRow).not.toBe(originalRow);
  fireEvent.click(within(details).getByRole('button',{name:'Clear selection'}));
  expect(document.activeElement).toBe(currentRow);
});
it.each(['hidden','locked'] as const)('does not move focus for queued report selection in a %s panel',async condition=>{
  await historyFixture(reported);const view=render(<AgentPanel sessionId="guarded-focus"/>);
  const row=await screen.findByRole('button',{name:'View Claude Code report for /work'});
  const draft=document.createElement('input');document.body.append(draft);
  try {
    if(condition==='hidden')view.rerender(<AgentPanel sessionId="guarded-focus" visible={false}/>);
    else act(()=>access(true));
    draft.focus();fireEvent.click(row);
    expect(document.activeElement).toBe(draft);
  } finally {draft.remove();}
});
it('suspends the same board while preserving its query and settings draft, then explicitly resumes its source',async()=>{
  const invoke=await historyFixture(reported);const view=render(<SetupBoard sessionId="visible-board"/>);
  await screen.findByText('Permission requested');
  const query=screen.getByRole('searchbox');fireEvent.change(query,{target:{value:'/work'}});
  fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
  const usage=await screen.findByRole('checkbox',{name:'Recorded usage inspection'});fireEvent.click(usage);
  const before=invoke.mock.calls.length;
  view.rerender(<SetupBoard sessionId="visible-board" visible={false}/>);
  expect(screen.queryByRole('searchbox')).toBeNull();expect(query).toHaveProperty('value','/work');
  expect(invoke.mock.calls.length).toBe(before);
  view.rerender(<SetupBoard sessionId="visible-board"/>);await screen.findByText('Permission requested');
  expect(screen.getByRole('searchbox')).toBe(query);expect(usage).toHaveProperty('checked',false);
  expect(invoke.mock.calls.filter(([command])=>command==='get_companion_settings')).toHaveLength(1);
  expect(invoke.mock.calls.filter(([command])=>command==='agent_snapshot')).toHaveLength(2);
});
it.each(['success','failure'])('retires held history %s when its board becomes hidden',async outcome=>{
  let finish!:(value:unknown)=>void,fail!:(reason:unknown)=>void;const route=vi.fn();
  await historyFixture(()=>new Promise((yes,no)=>{finish=yes;fail=no;}));
  const view=render(<AgentPanel sessionId="hidden-history" onUseReportedHistory={route}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Use reported history'}));
  view.rerender(<AgentPanel sessionId="hidden-history" onUseReportedHistory={route} visible={false}/>);
  await act(async()=>{if(outcome==='success')finish(reported);else fail('hidden history failure');});
  view.rerender(<AgentPanel sessionId="hidden-history" onUseReportedHistory={route}/>);await screen.findByText('Permission requested');
  expect(route).not.toHaveBeenCalled();expect(screen.queryByText('hidden history failure')).toBeNull();
});

it('refreshes reported activity only on the foreground visible board without reloading settings',async()=>{
  vi.useFakeTimers();
  const foreground=vi.spyOn(document,'hidden','get').mockReturnValue(false);
  try {
    const rows=[session];const invoke=await historyFixture(reported,rows);
    const snapshots=()=>invoke.mock.calls.filter(([command])=>command==='agent_snapshot').length;
    const view=render(<AgentPanel sessionId="live-board"/>);
    await act(async()=>{});expect(snapshots()).toBe(1);
    rows[0]={...session,state:'working',summary:'New host activity',eventCount:3};
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(screen.getByText('New host activity')).toBeTruthy();expect(snapshots()).toBe(2);
    foreground.mockReturnValue(true);
    await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});expect(snapshots()).toBe(2);
    foreground.mockReturnValue(false);
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(snapshots()).toBe(3);
    view.rerender(<AgentPanel sessionId="live-board" visible={false}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});expect(snapshots()).toBe(3);
    view.rerender(<AgentPanel sessionId="live-board"/>);await act(async()=>{});expect(snapshots()).toBe(4);
    expect(invoke.mock.calls.filter(([command])=>command==='get_companion_settings')).toHaveLength(0);
    expect(invoke.mock.calls.filter(([command])=>command==='agent_reported_history')).toHaveLength(0);
    view.unmount();
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});expect(snapshots()).toBe(4);
    foreground.mockReturnValue(true);
    render(<AgentPanel sessionId="background-board"/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});expect(snapshots()).toBe(4);
  } finally {cleanup();foreground.mockRestore();vi.useRealTimers();}
});

it('coalesces pending snapshots and keeps late old-source completion from unlocking the new source',async()=>{
  vi.useFakeTimers();
  try {
    const {invoke}=await import('@tauri-apps/api/core');
    const pending:((value:unknown)=>void)[]=[];
    vi.mocked(invoke).mockImplementation(command=>command==='agent_snapshot'?new Promise(resolve=>pending.push(resolve)):Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true}));
    const view=render(<AgentPanel sessionId="old-pending"/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});expect(pending).toHaveLength(1);
    view.rerender(<AgentPanel sessionId="new-pending"/>);expect(pending).toHaveLength(2);
    await act(async()=>{pending[0]({schemaVersion:1,sessions:[session]});});
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});expect(pending).toHaveLength(2);
    expect(screen.queryByText('Permission requested')).toBeNull();
    await act(async()=>{pending[1]({schemaVersion:1,sessions:[{...session,summary:'Current source report'}]});});
    expect(screen.getByText('Current source report')).toBeTruthy();
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(pending).toHaveLength(3);
  } finally {cleanup();vi.useRealTimers();}
});

it('refreshes a newly installed companion before a held pre-install read can publish its obsolete error',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');let reads=0;
  let finishInstall!:(value:unknown)=>void,rejectOld!:(reason:unknown)=>void;
  vi.mocked(invoke).mockImplementation(command=>{
    if(command==='agent_snapshot'){
      reads++;
      if(reads===1)return Promise.reject({message:'Missing companion'});
      if(reads===2)return new Promise((_resolve,reject)=>{rejectOld=reject;});
      return Promise.resolve({schemaVersion:1,sessions:[session]});
    }
    if(command==='install_companion')return new Promise(resolve=>{finishInstall=resolve;});
    return Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
  });
  render(<SetupBoard sessionId="install-race"/>);
  await screen.findByText('Missing companion');fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
  fireEvent.click(await screen.findByRole('button',{name:'Install companion'}));
  await screen.findByText('Missing companion');
  act(()=>refreshAgents());expect(reads).toBe(2);
  await act(async()=>{finishInstall({schemaVersion:1,status:'installed',version:'1.0.0',path:'/owned/agent',cleanup:'complete'});});
  expect(await screen.findByText('Permission requested')).toBeTruthy();expect(reads).toBe(3);
  await act(async()=>{rejectOld({message:'Obsolete companion failure'});});
  expect(screen.queryByText('Obsolete companion failure')).toBeNull();
});

it('keeps the companion empty state stable during polling and retains an error until a replacement read completes',()=>pollingClock(async invoke=>{
    let pending!:ReturnType<typeof deferredRead>;
    let reads=0;
    vi.mocked(invoke).mockImplementation(command=>{
      if(command==='agent_snapshot')return ++reads===1?Promise.resolve({schemaVersion:1,sessions:[]}):(pending=deferredRead()).promise;
      if(command==='multiplexer_sessions')return Promise.resolve([]);
      return Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
    });
    render(<SetupBoard sessionId="stable-reports"/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
    const region=screen.getByRole('region',{name:t('agentsTitle')}),panel=within(region);
    const empty=panel.getByRole('heading',{name:t('agentsEmpty')}),count=panel.getByText(t('agentsResultCount',{shown:'0',total:'0'}));
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(panel.getByRole('heading',{name:t('agentsEmpty')})).toBe(empty);
    expect(panel.getByText(t('agentsResultCount',{shown:'0',total:'0'}))).toBe(count);
    expect(panel.queryByText(t('agentsReading'))).toBeNull();
    const refresh=screen.getByRole('button',{name:t('agentsRefresh')});
    expect(refresh).toHaveProperty('disabled',true);expect(refresh.getAttribute('aria-busy')).toBe('true');
    await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});expect(reads).toBe(2);
    await act(async()=>pending.reject(new Error('Owned report read unavailable')));
    const failure=panel.getByText('Owned report read unavailable');
    expect(panel.queryByRole('heading',{name:t('agentsEmpty')})).toBeNull();
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(panel.getByText('Owned report read unavailable')).toBe(failure);
    expect(panel.queryByRole('heading',{name:t('agentsEmpty')})).toBeNull();expect(panel.queryByText(t('agentsReading'))).toBeNull();
    await act(async()=>pending.resolve({schemaVersion:1,sessions:[session]}));
    expect(panel.queryByText('Owned report read unavailable')).toBeNull();expect(panel.getByText('Permission requested')).toBeTruthy();
    expect(refresh.getAttribute('aria-busy')).toBe('false');
}));

describe('live Herdr discovery',()=>{

  it('reports only DOM-committed current Herdr reads and preserves receipt identity across visibility',()=>pollingClock(async invoke=>{
    const pending=deferredRead();let held=false;
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:held?pending.promise:tree);
    const settled=vi.fn(receipt=>{
      expect(screen.getByRole('region',{name:t('herdrNavigationTitle')})).toBeTruthy();
      if(!receipt.failed)expect(screen.getByRole('button',{name:/^builder/})).toBeTruthy();
    });
    const props={sessionId:'receipt-owner',hostLabel:'Owned host',visible:true,mode:'agents' as const,onNavigate:vi.fn(),onAttach:vi.fn(),onClose:vi.fn(),onContentSettled:settled};
    const view=render(<HerdrNavigation {...props}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    const first=settled.mock.lastCall![0];expect(first).toMatchObject({host:'receipt-owner',server:'default',mode:'agents',failed:false});
    held=true;view.rerender(<HerdrNavigation {...props} visible={false}/>);
    expect(settled.mock.lastCall![0]).toBe(first);
    view.rerender(<HerdrNavigation {...props}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    // A fast resume may expose the old committed receipt; it cannot represent the held fresh read.
    expect(settled.mock.calls.every(([receipt])=>receipt.identity===first.identity)).toBe(true);
    await act(async()=>pending.resolve({...tree}));
    expect(settled.mock.lastCall![0].identity).not.toBe(first.identity);
    expect(settled.mock.lastCall![0]).toMatchObject({host:'receipt-owner',server:'default',failed:false});
  }));
  it.each(['agents','spaces'] as const)('qualifies an unsupported agent list as a failed receipt only in %s mode',mode=>pollingClock(async invoke=>{
    const unsupported={...tree,agents:undefined};
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:unsupported);
    const settled=vi.fn();
    render(<HerdrNavigation sessionId="unsupported-receipt" hostLabel="Owned host" visible mode={mode} onNavigate={vi.fn()} onAttach={vi.fn()} onClose={vi.fn()} onContentSettled={settled}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    expect(settled.mock.lastCall![0]).toMatchObject({host:'unsupported-receipt',server:'default',mode,identity:unsupported,failed:mode==='agents'});
  }));
  it('reports a current failed read without publishing hidden or retired-host results',()=>pollingClock(async invoke=>{
    const pending=deferredRead();
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:pending.promise);
    const settled=vi.fn(),props={sessionId:'failed-receipt',hostLabel:'Owned host',visible:true,mode:'agents' as const,onNavigate:vi.fn(),onAttach:vi.fn(),onClose:vi.fn(),onContentSettled:settled};
    const view=render(<HerdrNavigation {...props}/>);await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    expect(settled).not.toHaveBeenCalled();await act(async()=>pending.reject(new Error('Owned read failed')));
    expect(settled.mock.lastCall![0]).toMatchObject({host:'failed-receipt',server:'default',mode:'agents',failed:true});
    const count=settled.mock.calls.length;view.rerender(<HerdrNavigation {...props} visible={false}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});expect(settled).toHaveBeenCalledTimes(count);
  }));


  it.each([1,2])('shares the selected reader and collapses healthy setup with %s servers',count=>pollingClock(async invoke=>{
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'},...(count===2?[{name:'review'}]:[])]:tree);
    const navigate=vi.fn(async()=>{}),attach=vi.fn(async()=>{}),close=vi.fn();
    const props={sessionId:'navigation-host',hostLabel:'Owned host',herdrSession:'default',visible:true,onNavigate:navigate,onAttach:attach,onClose:close};
    const view=render(<HerdrNavigation {...props} mode="spaces"/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    const browser=within(screen.getByRole('region',{name:t('herdrNavigationTitle')}));
    expect(browser.getByRole('heading',{name:t('herdrNavigationSpaces')})).toBeTruthy();
    expect(browser.getByRole('button',{name:/^Work/})).toBeTruthy();
    expect(browser.getByRole('button',{name:t('herdrCreateWorkspace')})).toBeTruthy();
    view.rerender(<HerdrNavigation {...props} mode="spaces" navigationOnly/>);
    expect(browser.queryByRole('button',{name:t('herdrCreateWorkspace')})).toBeNull();
    expect(browser.queryByRole('button',{name:t('herdrSpaceActions',{name:'Work'})})).toBeNull();
    view.rerender(<HerdrNavigation {...props} mode="spaces"/>);
    const spacesSetup=browser.getByRole('combobox',{name:t('herdrAgentsServer'),hidden:true}).closest('section')!;
    expect(spacesSetup.hidden).toBe(true);
    const focusConsequence=browser.getByLabelText(t('herdrSharedFocusShort'));
    expect(focusConsequence.closest('summary')).not.toBeNull();
    expect(focusConsequence.closest('details')).toHaveProperty('open',false);
    fireEvent.click(focusConsequence);
    expect(browser.getByText(t('herdrNavigationShared')).closest('details')).toHaveProperty('open',true);
    fireEvent.click(browser.getByRole('button',{name:t('herdrAgentsServer')}));
    expect(browser.getByRole('combobox',{name:t('herdrAgentsServer')})).toHaveProperty('value','default');
    expect(browser.getAllByText(t('herdrNavigationShared'))).toHaveLength(1);
    fireEvent.click(browser.getByRole('button',{name:t('navigationBack')}));
    const search=browser.getByRole('searchbox');fireEvent.change(search,{target:{value:'codex'}});
    expect(browser.getByText('builder')).toBeTruthy();
    view.rerender(<HerdrNavigation {...props} mode="agents"/>);
    const chooser=browser.getByRole('combobox',{name:t('herdrAgentsServer'),hidden:true}).closest('section')!;
    expect(chooser.hidden).toBe(true);
    fireEvent.click(browser.getByRole('button',{name:t('herdrAgentsServer')}));
    expect(chooser.hidden).toBe(false);
    expect(browser.getByRole('combobox',{name:t('herdrAgentsServer')})).toHaveProperty('value','default');
    expect(browser.getByRole('heading',{name:t('herdrAgentsServer')})).toBeTruthy();
    fireEvent.click(browser.getByRole('button',{name:t('navigationBack')}));
    expect(browser.getByRole('searchbox')).toBe(search);expect(search).toHaveProperty('value','codex');
    expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='herdr_tree')).toHaveLength(1);
    fireEvent.click(browser.getByRole('button',{name:/^builder/}));
    await act(async()=>{});
    expect(navigate).toHaveBeenCalledExactlyOnceWith('default',{kind:'pane',workspace:'w2E',tab:'w2E:tC',pane:'w2E:pF',terminal:'term-one'},expect.objectContaining({current:expect.any(Function)}),expect.any(Function));
    expect(attach).not.toHaveBeenCalled();expect(close).toHaveBeenCalledOnce();
    view.rerender(<HerdrNavigation {...props} mode="agents" visible={false}/>);
    const reads=vi.mocked(invoke).mock.calls.length;
    await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});
    expect(vi.mocked(invoke).mock.calls).toHaveLength(reads);
  }));
  it('keeps loaded navigation rows enabled during passive reads and blocks only the explicit action',()=>pollingClock(async invoke=>{
    let reads=0;const poll=deferredRead(),action=deferredRead();
    // `reads` counts snapshot reads only; stock Herdr has no guard to ask where the client is.
    vi.mocked(invoke).mockImplementation(noStream(command=>command==='herdr_chat'?Promise.reject({kind:'herdr_chat_unavailable'}):command==='multiplexer_sessions'?Promise.resolve([{name:'default'}]):++reads===1?Promise.resolve(tree):poll.promise));
    const navigate=vi.fn(()=>action.promise.then(()=>{})),close=vi.fn();
    render(<HerdrNavigation sessionId="steady-navigation" hostLabel="Owned host" mode="agents" visible onNavigate={navigate} onAttach={vi.fn(async()=>{})} onClose={close}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    const browser=within(screen.getByRole('region',{name:t('herdrNavigationTitle')}));
    const row=browser.getByRole('button',{name:/^builder/}),select=browser.getByRole('combobox',{hidden:true}),attach=browser.getByRole('button',{name:'Attach Herdr default',hidden:true});
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
    expect(reads).toBe(2);expect(browser.getByRole('button',{name:/^builder/})).toBe(row);
    expect(row).toHaveProperty('disabled',false);expect(select).toHaveProperty('disabled',false);expect(attach).toHaveProperty('disabled',false);
    expect(browser.queryByText(t('herdrReading'))).toBeNull();
    expect(browser.getByRole('button',{name:t('herdrRefresh')})).toHaveProperty('disabled',true);
    fireEvent.click(row);expect(navigate).toHaveBeenCalledOnce();
    expect(row).toHaveProperty('disabled',true);expect(select).toHaveProperty('disabled',true);expect(attach).toHaveProperty('disabled',true);
    await act(async()=>poll.resolve(tree));expect(row).toHaveProperty('disabled',true);
    await act(async()=>action.resolve(undefined));expect(close).toHaveBeenCalledOnce();
  }));
  it('folds a live status group behind its unchanged heading and restores the same row without a read or navigation',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(noStream(command=>Promise.resolve(command==='multiplexer_sessions'?[{name:'default'}]:tree)));
    const navigate=vi.fn(async()=>{});
    render(<HerdrNavigation sessionId="fold-navigation" hostLabel="Owned host" mode="agents" visible onNavigate={navigate} onAttach={vi.fn(async()=>{})} onClose={vi.fn()}/>);
    const browser=within(screen.getByRole('region',{name:t('herdrNavigationTitle')}));
    const row=await browser.findByRole('button',{name:/^builder/});
    const group=browser.getByRole('region',{name:t('herdrAgentWorking')});
    const heading=within(group).getByRole('heading',{name:`${t('herdrAgentWorking')} · 1`});
    const toggle=within(heading).getByRole('button');
    // The event stream opens in an effect after the first render, so on a loaded runner it can land after the row; count it as part of the initial reads.
    await vi.waitFor(()=>expect(vi.mocked(invoke).mock.calls.map(call=>call[0])).toContain('agent_watch_start'));
    const reads=vi.mocked(invoke).mock.calls.length;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(browser.queryByRole('button',{name:/^builder/})).toBeNull();
    expect(within(group).getByRole('heading',{name:`${t('herdrAgentWorking')} · 1`})).toBe(heading);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(browser.getByRole('button',{name:/^builder/}).textContent).toBe(row.textContent);
    expect(vi.mocked(invoke).mock.calls).toHaveLength(reads);expect(navigate).not.toHaveBeenCalled();
  });
  it('starts Done collapsed, preserves its choice on refresh, and reveals matches while searching',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    const snapshot={...tree,panes:[...tree.panes,{...tree.panes[0],terminal_id:'term-done',pane_id:'w2E:pD',focused:false,agent_status:'done'}],agents:[...tree.agents,{...tree.agents[0],terminal_id:'term-done',pane_id:'w2E:pD',name:'finished',agent_status:'done'}]};
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:snapshot);
    render(<HerdrNavigation sessionId="done-navigation" hostLabel="Owned host" mode="agents" visible onNavigate={vi.fn()} onAttach={vi.fn()} onClose={vi.fn()}/>);
    const browser=within(screen.getByRole('region',{name:t('herdrNavigationTitle')}));
    const done=within(await browser.findByRole('region',{name:t('herdrAgentDone')})).getByRole('button');
    expect(done.getAttribute('aria-expanded')).toBe('false');
    expect(browser.getByRole('button',{name:/^builder/})).toBeTruthy();
    const search=browser.getByRole('searchbox');
    fireEvent.change(search,{target:{value:'finished'}});
    expect(browser.getByRole('button',{name:/^finished/})).toBeTruthy();
    expect(done).toHaveProperty('disabled',true);
    fireEvent.click(done);
    fireEvent.change(search,{target:{value:''}});
    expect(browser.queryByRole('button',{name:/^finished/})).toBeNull();
    fireEvent.click(done);
    const reads=vi.mocked(invoke).mock.calls.length;
    fireEvent.click(browser.getByRole('button',{name:t('herdrRefresh')}));
    await waitFor(()=>expect(vi.mocked(invoke).mock.calls.length).toBeGreaterThan(reads));
    await waitFor(()=>expect(browser.getByRole('button',{name:/^finished/})).toBeTruthy());
    expect(done.getAttribute('aria-expanded')).toBe('true');
  });
  it('retains status choices across session remounts without sharing them between sessions or servers',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'},{name:'other'}]:tree);
    function Harness() {
      const groups=useState<Set<string>>(()=>new Set());
      const [target,setTarget]=useState(['one','default','host-one']);
      return <><button onClick={()=>setTarget(['one','default','host-one'])}>one default</button><button onClick={()=>setTarget(['two','default','host-two'])}>two default</button><button onClick={()=>setTarget(['one','other','host-one'])}>one other</button><HerdrNavigation key={target.join('/')} sessionId={target[0]} herdrSession={target[1]} hostLabel="Owned host" mode="agents" visible statusHostId={target[2]} statusGroups={groups} onNavigate={vi.fn()} onAttach={vi.fn()} onClose={vi.fn()}/></>;
    }
    render(<Harness/>);
    const working=async()=>within(await screen.findByRole('region',{name:t('herdrAgentWorking')})).getByRole('button',{name:`${t('herdrAgentWorking')} · 1`});
    fireEvent.click(await working());
    expect(screen.queryByRole('button',{name:/^builder/})).toBeNull();
    for(const target of ['two default','one other']) {
      fireEvent.click(screen.getByRole('button',{name:target}));
      expect((await working()).getAttribute('aria-expanded')).toBe('true');
    }
    fireEvent.click(screen.getByRole('button',{name:'one default'}));
    expect((await working()).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button',{name:/^builder/})).toBeNull();
  });
  it.each(['hide','mode','unmount'] as const)('revokes a pending navigation action after %s without stealing focus or closing its replacement',async change=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:tree);
    const pending=deferredRead();let current!:()=>boolean;
    const navigate=vi.fn((_server,_target,_lease,owns:()=>boolean)=>{current=owns;return pending.promise.then(()=>{});});
    const close=vi.fn(),props={sessionId:'navigation-host',hostLabel:'Owned host',visible:true,onNavigate:navigate,onAttach:vi.fn(async()=>{}),onClose:close};
    const view=render(<HerdrNavigation {...props} mode="spaces"/>);
    fireEvent.click(await screen.findByRole('button',{name:/^builder/}));
    expect(current()).toBe(true);
    if(change==='unmount')view.unmount();else view.rerender(<HerdrNavigation {...props} mode={change==='mode'?'agents':'spaces'} visible={change!=='hide'}/>);
    expect(current()).toBe(false);
    await act(async()=>pending.resolve(undefined));
    expect(close).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='herdr_tree')).toHaveLength(1);
  });
  it.each([{name:'no servers',servers:[]},{name:'server choice',servers:[{name:'first'},{name:'second'}]}])('keeps $name steady while its server list refreshes',({servers})=>pollingClock(async invoke=>{
      let pending!:ReturnType<typeof deferredRead>,calls=0;
      vi.mocked(invoke).mockImplementation(()=>++calls===1?Promise.resolve(servers):(pending=deferredRead()).promise);
      render(<HerdrAgentsPanel sessionId="stable-servers" visible/>);
      await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
      const live=within(screen.getByRole('region',{name:'Live Herdr agents'}));
      const content=()=>servers.length?live.getByRole('combobox',{name:t('herdrAgentsServer')}):live.getByText(t('herdrAgentsNoServers'));
      const settled=content();
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
      expect(content()).toBe(settled);expect(live.queryByText(t('herdrReading'))).toBeNull();
      await act(async()=>{await vi.advanceTimersByTimeAsync(10000);});expect(calls).toBe(2);
      await act(async()=>pending.resolve(servers));expect(content()).toBe(settled);
      expect(vi.mocked(invoke).mock.calls.every(([command])=>command==='multiplexer_sessions')).toBe(true);
  }));
  it('keeps live rows, counts and search stable while polling and retains a failed read until its replacement settles',()=>pollingClock(async invoke=>{
      let pending!:ReturnType<typeof deferredRead>;
      let reads=0;
      vi.mocked(invoke).mockImplementation(noStream(command=>command==='multiplexer_sessions'?Promise.resolve([{name:'default'}]):
        ++reads===1?Promise.resolve(tree):(pending=deferredRead()).promise));
      render(<HerdrAgentsPanel sessionId="stable-live" visible/>);
      await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
      const region=screen.getByRole('region',{name:'Live Herdr agents'}),live=within(region);
      const card=live.getByText('builder'),count=live.getByText(t('herdrAgentsCount',{shown:'1',total:'1'}));
      const search=live.getByRole('searchbox');fireEvent.change(search,{target:{value:'codex'}});
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
      expect(live.getByText('builder')).toBe(card);
      expect(live.getByText(t('herdrAgentsCount',{shown:'1',total:'1'}))).toBe(count);
      expect(region.getAttribute('aria-busy')).toBe('true');
      expect(live.queryByText(t('herdrReading'))).toBeNull();expect(search).toHaveProperty('value','codex');
      expect(live.getByRole('button',{name:t('herdrAgentsRefresh')})).toHaveProperty('disabled',true);
      await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});expect(reads).toBe(2);
      await act(async()=>pending.reject(new Error('Owned live read unavailable')));
      const failure=live.getByText(/Owned live read unavailable/);
      expect(live.queryByText('builder')).toBeNull();expect(live.queryByText(/Showing .*detected agents/)).toBeNull();
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
      expect(live.getByText(/Owned live read unavailable/)).toBe(failure);
      expect(live.queryByText(t('herdrReading'))).toBeNull();expect(live.queryByText(/Showing .*detected agents/)).toBeNull();
      await act(async()=>pending.resolve({...tree,agents:[]}));
      expect(live.queryByText(/Owned live read unavailable/)).toBeNull();
      expect(live.getByText(t('herdrAgentsCount',{shown:'0',total:'0'}))).toBeTruthy();
      expect(live.getByRole('searchbox')).toBe(search);expect(search).toHaveProperty('value','codex');
      expect(region.getAttribute('aria-busy')).toBe('false');
  }));
  it.each(['missing','empty'])('shows Herdr Codex when companion reports are %s',async companion=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>{
      if(command==='multiplexer_sessions')return [{name:'default'}];
      if(command==='herdr_tree')return tree;
      if(command==='agent_snapshot'){if(companion==='missing')throw new Error('companion missing');return {schemaVersion:1,sessions:[]};}
      return {schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true};
    });
    render(<AgentPanel sessionId="codex-host"/>);
    expect(await screen.findByText('builder')).toBeTruthy();
    const live=screen.getByRole('region',{name:'Live Herdr agents'});
    expect(within(live).getByText('codex')).toBeTruthy();expect(within(live).getByText('/work/codex')).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith('herdr_tree',{sessionId:'codex-host',name:'default'},{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
    expect(within(live).queryByRole('button',{name:/approve|send|history/i})).toBeNull();
  });
  it('projects only live agent metadata and rejects malformed, duplicate or unmatched rows',()=>{
    const secret={...tree.agents[0],tokens:{secret:'must-not-leak'},agent_session:{transcript:'private'}};
    expect(parseHerdrAgents({...tree,agents:[secret]})[0]).toEqual({...tree.agents[0],cwd:'/work/codex'});
    expect(()=>parseHerdrAgents({...tree,agents:undefined})).toThrow(t('herdrAgentsUnsupported'));
    expect(parseHerdrAgents({...tree,agents:[]})).toEqual([]);
    expect(parseHerdrAgents({...tree,panes:[{...tree.panes[0],cwd:null}]})[0].cwd).toBeNull();
    for(const value of [null,{...tree,agents:{}},{...tree,agents:[tree.agents[0],tree.agents[0]]},
      {...tree,agents:[{...tree.agents[0],agent_status:'approved'}]},
      {...tree,agents:[{...tree.agents[0],pane_id:'w2:p1'}]},
      {...tree,agents:[{...tree.agents[0],terminal_id:''}]},
      {...tree,panes:[{...tree.panes[0],cwd:'/bad\u0000path'}]},
      {...tree,agents:Array(4097).fill(tree.agents[0])}])expect(()=>parseHerdrAgents(value)).toThrow();
  });
  it('refreshes the visible owning Herdr view after host-tools recovery',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:tree);
    const view=render(<HerdrAgentsPanel sessionId="owned" visible/>);await screen.findByText('builder');
    const reads=()=>vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree').length;
    const initial=reads();
    act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'other'})));expect(reads()).toBe(initial);
    act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'owned'})));await waitFor(()=>expect(reads()).toBe(initial+1));
    view.rerender(<HerdrAgentsPanel sessionId="owned" visible={false}/>);
    act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'owned'})));expect(reads()).toBe(initial+1);
  });
  it('does not run a queued agent refresh after the document becomes hidden',async()=>{
    const {invoke}=await import('@tauri-apps/api/core'),pending=deferredRead();
    vi.mocked(invoke).mockImplementation(async command=>command==='agent_snapshot'?pending.promise:undefined);
    render(<AgentPanel sessionId="owned" showHerdr={false}/>);await waitFor(()=>expect(vi.mocked(invoke).mock.calls.some(([name])=>name==='agent_snapshot')).toBe(true));
    act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'owned'})));
    const descriptor=Object.getOwnPropertyDescriptor(document,'hidden');
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    try {
      await act(async()=>pending.resolve({schemaVersion:1,sessions:[]}));
      expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='agent_snapshot')).toHaveLength(1);
    } finally {if(descriptor)Object.defineProperty(document,'hidden',descriptor);else Reflect.deleteProperty(document,'hidden');}
  });
  it('queues one recovery refresh behind an in-flight Herdr read',async()=>{
    const {invoke}=await import('@tauri-apps/api/core'),pending=deferredRead();let reads=0;
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:command!=='herdr_tree'?undefined:++reads===1?pending.promise:tree);
    render(<HerdrAgentsPanel sessionId="owned" visible/>);await waitFor(()=>expect(reads).toBe(1));
    act(()=>{for(let n=0;n<2;n++)window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'owned'}));});
    await act(async()=>pending.resolve(tree));await waitFor(()=>expect(reads).toBe(2));
    expect(await screen.findByText('builder')).toBeTruthy();
  });
  it('requires a server choice for multiple servers and never mixes same-pane agents across them',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='multiplexer_sessions')return [{name:'first'},{name:'second'}];
      if(command==='herdr_tree')return {...tree,agents:[{...tree.agents[0],name:`builder-${(args as {name:string}).name}`,agent_status:'idle'}]};
      throw new Error('Unexpected live Herdr request');
    });
    render(<HerdrAgentsPanel sessionId="multi-host" visible/>);
    const select=await screen.findByRole('combobox',{name:'Herdr server'});
    expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree')).toHaveLength(0);
    fireEvent.change(select,{target:{value:'second'}});
    await screen.findByText('builder-second');expect(screen.getByText('Idle')).toBeTruthy();
    await waitFor(()=>expect((select as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(select,{target:{value:'first'}});
    await screen.findByText('builder-first');expect(screen.queryByText('builder-second')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree').map(([,args])=>(args as {name:string}).name)).toEqual(['second','first']);
  });
  it('starts with the attached Herdr session and preserves an explicit alternate choice',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='multiplexer_sessions')return [{name:'first'},{name:'attached'}];
      if(command==='herdr_tree')return {...tree,agents:[{...tree.agents[0],name:`builder-${(args as {name:string}).name}`}]};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[]};
      return {schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true};
    });
    const view=render(<AgentPanel sessionId="attached-host" herdrSession="attached"/>);
    await screen.findByText('builder-attached');
    const live=within(screen.getByRole('region',{name:t('herdrAgentsTitle')}));
    const chooser=live.getByText(`${t('herdrAgentsServer')} · attached`).closest('details')!;
    expect(chooser.open).toBe(false);
    fireEvent.click(chooser.querySelector('summary')!);
    const select=live.getByRole('combobox',{name:t('herdrAgentsServer')});
    expect(select).toHaveProperty('value','attached');
    fireEvent.change(select,{target:{value:'first'}});
    await screen.findByText('builder-first');
    view.rerender(<AgentPanel sessionId="attached-host" herdrSession="attached" visible={false}/>);
    view.rerender(<AgentPanel sessionId="attached-host" herdrSession="attached"/>);
    await waitFor(()=>expect(select).toHaveProperty('disabled',false));
    expect(select).toHaveProperty('value','first');
    expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree').map(([,args])=>(args as {name:string}).name)).toEqual(['attached','first','first']);
  });
  it('does not substitute another server when the attached Herdr session is absent',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockResolvedValue([{name:'other'}]);
    render(<HerdrAgentsPanel sessionId="missing-attached-host" herdrSession="absent" visible/>);
    const select=await screen.findByRole('combobox',{name:t('herdrAgentsServer')});
    await waitFor(()=>expect(select).toHaveProperty('disabled',false));
    expect(select).toHaveProperty('value','');
    expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree')).toHaveLength(0);
  });
  it('distinguishes missing live metadata from a genuinely empty server',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(command=>Promise.resolve(command==='multiplexer_sessions'?[{name:'default'}]:{...tree,agents:undefined}));
    render(<HerdrAgentsPanel sessionId="legacy-host" visible/>);
    await screen.findByText(`${t('herdrAgentsUnavailable')} ${t('herdrAgentsUnsupported')}`);
    expect(screen.queryByText(/Showing .*detected agents/)).toBeNull();
    expect(screen.queryByText('builder')).toBeNull();
    expect(screen.queryByRole('button',{name:t('hostToolsRestore')})).toBeNull();
  });
  it.each([
    {error:{kind:'ssh_host_tools_closed',message:'ignored'},message:t('hostToolsClosed')},
    {error:{kind:'ssh_host_tools_unavailable',message:'ignored'},message:t('hostToolsUnavailable')},
    {error:{kind:'ssh_host_tools_credentials',message:'ignored'},message:t('hostToolsCredentials')},
    {error:{kind:'ssh_host_tools_host_changed',message:'ignored'},message:t('hostToolsHostChanged')},
    {error:{kind:'ssh_host_tools_unsupported',message:'ignored'},message:t('hostToolsUnsupported')},
    {error:{kind:'ssh_host_tools_host_missing',message:'ignored'},message:t('hostToolsHostMissing')},
  ])('shows the local recovery reason without an authentication button',async({error,message})=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>{if(command==='multiplexer_sessions')return [{name:'default'}];throw error;});
    render(<HerdrAgentsPanel sessionId="control-owner" visible/>);
    await screen.findByText(`${t('herdrAgentsUnavailable')} ${message}`);
    expect(screen.queryByRole('button',{name:t('hostToolsRestore')})).toBeNull();
  });
  it('suspends discovery when hidden and drops an old source before issuing its snapshot',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    let complete!:(value:unknown)=>void;
    vi.mocked(invoke).mockImplementation(command=>command==='multiplexer_sessions'?new Promise(resolve=>{complete=resolve;}):Promise.resolve(tree));
    const view=render(<HerdrAgentsPanel sessionId="old-host" visible={false}/>);
    expect(invoke).not.toHaveBeenCalled();
    view.rerender(<HerdrAgentsPanel sessionId="old-host" visible/>);
    await waitFor(()=>expect(complete).toBeTypeOf('function'));
    view.rerender(<HerdrAgentsPanel sessionId="new-host" visible={false}/>);
    await act(async()=>complete([{name:'default'}]));
    expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree')).toHaveLength(0);
    expect(screen.queryByText('builder')).toBeNull();
  });
  it('does not overlap periodic discovery while a server snapshot remains pending',async()=>{
    vi.useFakeTimers();
    try {
      const {invoke}=await import('@tauri-apps/api/core');
      let complete!:(value:unknown)=>void;
      vi.mocked(invoke).mockImplementation(noStream(command=>command==='multiplexer_sessions'?Promise.resolve([{name:'default'}]):new Promise(resolve=>{complete=resolve;})));
      render(<HerdrAgentsPanel sessionId="bounded-host" visible/>);
      await act(async()=>{await vi.advanceTimersByTimeAsync(15000);});
      expect(vi.mocked(invoke).mock.calls.map(([name])=>name).filter(name=>name!=='agent_watch_start')).toEqual(['multiplexer_sessions','herdr_tree']);
      await act(async()=>complete(tree));expect(screen.getByText('builder')).toBeTruthy();
      await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
      expect(vi.mocked(invoke).mock.calls.map(([name])=>name).filter(name=>!name.startsWith('agent_watch'))).toEqual(['multiplexer_sessions','herdr_tree','multiplexer_sessions','herdr_tree']);
    } finally {cleanup();vi.useRealTimers();}
  });

  it('starts the current discovery immediately after StrictMode replaces its first pending owner',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:tree);
    render(<StrictMode><HerdrAgentsPanel sessionId="strict-host" visible/></StrictMode>);
    expect(await screen.findByText('builder')).toBeTruthy();
    expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree')).toHaveLength(1);
  });

  it.each(['en','pt-BR','es'])('localizes live discovery and preserves unknown status in %s',async locale=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:{...tree,agents:[{...tree.agents[0],agent_status:'unknown'}]});
    try {
      await uiI18n.changeLanguage(locale);render(<HerdrAgentsPanel sessionId="localized-host" visible/>);
      await screen.findByText('builder');
      expect(screen.getByRole('region',{name:t('herdrAgentsTitle')})).toBeTruthy();
      expect(screen.getByText(t('herdrAgentUnknown'))).toBeTruthy();
      expect(screen.getByRole('combobox',{name:t('herdrAgentsServer')})).toBeTruthy();
    } finally {await uiI18n.changeLanguage('en');}
  });

  it('keeps server selection usable after a failed server read and removes its old live rows',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='multiplexer_sessions')return [{name:'offline'},{name:'online'}];
      if((args as {name:string}).name==='offline')throw new Error('Owned server unavailable');
      return tree;
    });
    render(<HerdrAgentsPanel sessionId="recover-host" visible/>);
    const picker=await screen.findByRole('combobox',{name:'Herdr server'});
    fireEvent.change(picker,{target:{value:'online'}});await screen.findByText('builder');
    await waitFor(()=>expect((picker as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(picker,{target:{value:'offline'}});await screen.findByText(/Owned server unavailable/);
    expect(screen.queryByText('builder')).toBeNull();
    fireEvent.change(picker,{target:{value:'online'}});await screen.findByText('builder');
  });

  it('does not publish live metadata or issue the next RPC after app access changes',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    let complete!:(value:unknown)=>void;
    vi.mocked(invoke).mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
    render(<HerdrAgentsPanel sessionId="locked-host" visible/>);
    await waitFor(()=>expect(complete).toBeTypeOf('function'));
    await act(async()=>{access(true);complete([{name:'default'}]);});
    expect(screen.queryByText('builder')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.map(([name])=>name)).toEqual(['multiplexer_sessions']);
  });

});


describe('Herdr reported-session details',()=>{
  const report={...session,state:'needs_attention' as const};
  const reference={source:'herdr:codex',agent:'codex',kind:'id',value:'session_ABC-1'};
  const referenced={...tree,agents:[{...tree.agents[0],agent_session:reference}]};
  it('projects only closed provider IDs and omits private, path, malformed and conflicting references',()=>{
    expect(parseHerdrAgents(referenced)[0].agent_session).toEqual(reference);
    for(const change of [{kind:'path',value:'/private/profile'},{value:'/private/profile'},{value:'a'.repeat(257)},{value:'é'},{value:'ID\n'},{value:''},{source:'other'},{agent:'claude',source:'herdr:claude'}]){
      const row=parseHerdrAgents({...referenced,agents:[{...referenced.agents[0],agent_session:{...reference,...change,private:'never retain'}}]})[0];
      expect(row.agent_session).toBeUndefined();
      expect(JSON.stringify(row)).not.toContain('never retain');
    }
  });
  it.each(['codex','claude','opencode'])('matches exact %s IDs without granting actions',async agent=>{
    const {invoke}=await import('@tauri-apps/api/core');
    const labels={codex:'Codex',claude:'Claude Code',opencode:'OpenCode'};
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:{...tree,agents:[{...tree.agents[0],agent,agent_session:{...reference,agent,source:`herdr:${agent}`}}]});
    render(<HerdrAgentsPanel sessionId="host" visible reports={{lease:captureAccess(),host:'host',available:true,rows:[{...report,sessionId:reference.value,agent:labels[agent as keyof typeof labels]}]}}/>);
    expect(await screen.findByText('Unverified reference; may be stale.')).toBeTruthy();
    expect(screen.getByText('Project:')).toBeTruthy();
    expect(screen.queryByText(/Referenced by/)).toBeNull();
    expect(screen.getByText('Attention')).toBeTruthy();
    expect(screen.queryByRole('button',{name:/send|approve|history/i})).toBeNull();
  });
  it('distinguishes missing reports from unavailable, expired and other-host reports',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:referenced);
    const props={sessionId:'host',visible:true};
    const {rerender}=render(<HerdrAgentsPanel {...props} reports={{lease:captureAccess(),host:'host',available:true,rows:[]}}/>);
    expect(await screen.findByText('No matching report')).toBeTruthy();
    for(const reports of [{host:'host',available:false,rows:[]},{host:'old-host',available:true,rows:[{...report,sessionId:reference.value,agent:'Codex'}]},{host:'host',available:true,rows:[]}]){
      rerender(<HerdrAgentsPanel {...props} reports={{...reports,lease:captureAccess()}}/>);
      if(reports.available && reports.host==='host')expect(screen.getByText('No matching report')).toBeTruthy();
      else expect(screen.getByText('Reports unavailable')).toBeTruthy();
    }
    rerender(<HerdrAgentsPanel {...props} reports={{lease:captureAccess(),host:'host',available:true,rows:[]}}/>);
    act(()=>access(true));
    expect(screen.getByText('Reports unavailable')).toBeTruthy();
  });
  it('keeps expanded details stable during passive reads and removes a failed companion association',()=>pollingClock(async invoke=>{
    const pending=deferredRead();let reads=0;
    vi.mocked(invoke).mockImplementation(command=>{
      if(command==='multiplexer_sessions')return Promise.resolve([{name:'default'}]);
      if(command==='herdr_tree')return Promise.resolve(referenced);
      if(command==='agent_snapshot')return ++reads===1?Promise.resolve({schemaVersion:1,sessions:[{...report,agent:'Codex',sessionId:reference.value}]}):pending.promise;
      return Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
    });
    await act(async()=>{render(<AgentPanel sessionId="host"/>);});
    const details=screen.getByText('Reported session').closest('details')!;
    details.open=true;
    expect(within(details).getByText('Project:')).toBeTruthy();
    await act(async()=>vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByText('Reported session').closest('details')).toBe(details);
    expect(details.open).toBe(true);
    expect(within(details).queryByText('Reports unavailable')).toBeNull();
    await act(async()=>pending.reject(new Error('read failed')));
    expect(screen.getByText('Reported session').closest('details')).toBe(details);
    expect(within(details).getByText('Reports unavailable')).toBeTruthy();
    expect(within(details).queryByText('Project:')).toBeNull();
  }));
  it('does not associate an old host reply with a new host and clears details after report failure',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    const old=deferredRead(),fresh=deferredRead();
    vi.mocked(invoke).mockImplementation((command,args)=>{
      if(command==='multiplexer_sessions')return Promise.resolve([{name:'default'}]);
      if(command==='herdr_tree')return Promise.resolve(referenced);
      if(command==='agent_snapshot')return (args && 'sessionId' in args && args.sessionId==='old'?old:fresh).promise;
      return Promise.resolve({schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
    });
    const {rerender}=render(<AgentPanel sessionId="old"/>);
    await screen.findByText('Reports unavailable');
    rerender(<AgentPanel sessionId="new"/>);
    await act(async()=>old.resolve({schemaVersion:1,sessions:[{...report,sessionId:reference.value,agent:'Codex',project:'/old-private'}]}));
    expect(screen.queryByText('/old-private')).toBeNull();
    await screen.findByText('Reports unavailable');
    await act(async()=>fresh.reject(new Error('report unavailable')));
    expect(screen.getByText('Reports unavailable')).toBeTruthy();
    expect(screen.queryByText('No matching report')).toBeNull();
  });
  it('counts shared references before search filtering and refuses ambiguous reports',async()=>{
    const {invoke}=await import('@tauri-apps/api/core');
    const second={...referenced.agents[0],terminal_id:'term-other',pane_id:'w1:p4',name:'other'};
    vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'default'}]:{...referenced,agents:[referenced.agents[0],second],panes:[...tree.panes,{...tree.panes[0],pane_id:second.pane_id,terminal_id:second.terminal_id}]});
    const matching={...report,agent:'Codex',sessionId:reference.value};
    render(<HerdrAgentsPanel sessionId="host" visible reports={{lease:captureAccess(),host:'host',available:true,rows:[matching,matching]}}/>);
    expect((await screen.findAllByText('Referenced by 2 panes here.')).length).toBe(2);
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'other'}});
    expect(screen.getAllByText('Referenced by 2 panes here.').length).toBe(1);
    expect(screen.getByText('Reports unavailable')).toBeTruthy();
  });

});

it('keeps healthy setup collapsed while preserving mounted settings and hook drafts across explicit toggles',async()=>{
  const invoke=await historyFixture(reported);const view=render(<SetupBoard sessionId="healthy-setup" showHerdr={false}/>);
  await screen.findByText('Permission requested');
  const setup=screen.getByRole('button',{name:t('agentsSetupAction')});
  expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull();
  expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull();
  fireEvent.click(setup);
  const settings=await screen.findByRole('region',{name:'Host companion settings'});
  fireEvent.click(screen.getByText(t('hooksTitle')));
  fireEvent.change(screen.getByLabelText(t('hooksProvider')),{target:{value:'codex'}});
  const hookProfile=screen.getByPlaceholderText('/home/user/.codex');fireEvent.change(hookProfile,{target:{value:'/owned/private/.codex'}});
  const usage=within(settings).getByRole('checkbox',{name:'Recorded usage inspection'});fireEvent.click(usage);
  fireEvent.click(setup);expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull();
  expect(screen.getByText('Permission requested')).toBeTruthy();
  fireEvent.click(setup);expect(screen.getByRole('region',{name:'Host companion settings'})).toBe(settings);
  expect(hookProfile).toHaveProperty('value','/owned/private/.codex');expect(usage).toHaveProperty('checked',false);
  expect(invoke.mock.calls.filter(([name])=>name==='get_companion_settings')).toHaveLength(1);
  view.rerender(<SetupBoard sessionId="other-setup" showHerdr={false}/>);
  await waitFor(()=>expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull());
  expect(screen.queryByRole('region',{name:'Host companion settings'})).toBeNull();
});
it.each(['standalone','navigation'])('collapses the healthy single-server %s chooser and retains its selected reader when expanded',async surface=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(command=>Promise.resolve(command==='multiplexer_sessions'?[{name:'owned'}]:tree));
  render(surface==='standalone'?<HerdrAgentsPanel sessionId="compact-server" visible/>:<HerdrNavigation sessionId="compact-server" hostLabel="Owned host" visible mode="agents" onNavigate={vi.fn()} onAttach={vi.fn()} onClose={vi.fn()}/>);
  const live=screen.getByRole('region',{name:t(surface==='standalone'?'herdrAgentsTitle':'herdrNavigationTitle')});
  await within(live).findByText('builder',{exact:true});
  if(surface==='standalone'){
    const summary=within(live).getByText(`${t('herdrAgentsServer')} · owned`);
    expect(summary.closest('details')!.open).toBe(false);fireEvent.click(summary);
  }else{
    expect(within(live).queryByRole('combobox',{name:t('herdrAgentsServer')})).toBeNull();
    fireEvent.click(within(live).getByRole('button',{name:t('herdrAgentsServer')}));
  }
  expect(within(live).getByRole('combobox',{name:t('herdrAgentsServer')})).toHaveProperty('value','owned');
  expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree')).toHaveLength(1);
});

it('keeps the Herdr setup clicked on the first settled server render',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(command=>Promise.resolve(command==='multiplexer_sessions'?[{name:'owned'}]:tree));
  const opened=vi.fn();
  render(<HerdrNavigation sessionId="first-settle-chooser" hostLabel="Owned host" visible mode="agents" onNavigate={vi.fn()} onAttach={vi.fn()} onClose={vi.fn()} onContentSettled={receipt=>{
    if(receipt.server!=='owned'||opened.mock.calls.length)return;
    const button=screen.getByRole('button',{name:t('herdrAgentsServer')});
    opened();button.click();
  }}/>);
  await waitFor(()=>expect(opened).toHaveBeenCalledOnce());
  expect(screen.getByRole('combobox',{name:t('herdrAgentsServer')})).toHaveProperty('value','owned');
  expect(vi.mocked(invoke).mock.calls.filter(([name])=>name==='herdr_tree')).toHaveLength(1);
});

it('offers empty Activity a direct hook-setup action without automatic inspection or installation',async()=>{
  const invoke=await historyFixture(reported,[]);
  render(<SetupBoard sessionId="empty-activity" showHerdr={false}/>);
  await screen.findByText(t('agentsEmpty'));
  expect(screen.queryByRole('region',{name:t('agentsSetupAction')})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:t('hooksTitle')}));
  const setup=screen.getByRole('region',{name:t('agentsSetupAction')});
  const provider=within(setup).getByLabelText(t('hooksProvider'));
  expect(provider.closest('details')).toHaveProperty('open',true);expect(document.activeElement).toBe(provider.closest('details')?.querySelector('summary'));
  expect(within(setup).getByLabelText(t('hooksProfile'))).toHaveProperty('value','');
  expect(within(setup).queryByRole('button',{name:t('hooksInstall')})).toBeNull();
  expect(invoke.mock.calls.filter(([command])=>command==='companion_hooks')).toHaveLength(0);
});

it('never mistakes filtered reports for an empty Activity setup failure',async()=>{
  await historyFixture(reported);render(<AgentPanel sessionId="filter-empty" showHerdr={false}/>);
  await screen.findByText('Permission requested');
  fireEvent.change(screen.getByRole('searchbox',{name:t('agentsSearch')}),{target:{value:'no matching report'}});
  expect(screen.getByText(t('agentsNoMatches'))).toBeTruthy();
  expect(screen.queryByRole('button',{name:t('hooksTitle')})).toBeNull();
});

describe('project groups and archive', () => {
  const report=(sessionId:string,project:string,summary:string,updatedAt:string)=>({...session,sessionId,project,state:'working',summary,updatedAt});
  beforeEach(()=>localStorage.clear());
  async function board(rows:{current:unknown[]}) {
    const {invoke}=await import('@tauri-apps/api/core');
    vi.mocked(invoke).mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions:rows.current}:{schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
  }
  const groupNames=(state:string)=>within(screen.getByRole('region',{name:state})).getAllByRole('region').map(region=>region.getAttribute('aria-label'));
  const refresh=async()=>{act(()=>refreshAgents());await act(async()=>{});};

  it('groups each state by project on the connected host, newest project first', async () => {
    await board({current:[report('a1','/work/api','API one','2026-10-24T19:35:00Z'),report('b1','/work/docs','Docs one','2026-10-24T19:34:00Z'),report('a2','/work/api','API two','2026-10-24T19:33:00Z'),{...report('c1','/work/api','API done','2026-10-24T19:32:00Z'),state:'done'}]});
    render(<SetupBoard sessionId="ssh-one" hostKey="host-1" hostLabel="Build box" showHerdr={false}/>);
    await screen.findByText('API one');
    expect(groupNames('Working')).toEqual(['api on Build box','docs on Build box']);
    expect(groupNames('Done')).toEqual(['api on Build box']);
    const api=within(screen.getByRole('region',{name:'Working'})).getByRole('region',{name:'api on Build box'});
    expect(Array.from(api.querySelectorAll('.agent-row-summary')).map(node=>node.textContent)).toEqual(['API one','API two']);
  });

  it('archives a report on this device until a newer event, and forgets it after age-out', async () => {
    const rows={current:[report('a1','/work/api','API one','2026-10-24T19:35:00Z'),report('b1','/work/docs','Docs one','2026-10-24T19:34:00Z')]};
    await board(rows);
    const view=render(<SetupBoard sessionId="ssh-one" hostKey="host-1" hostLabel="Build box" showHerdr={false}/>);
    await screen.findByText('API one');
    fireEvent.click(screen.getByRole('button',{name:'Archive Claude Code report for api'}));
    expect(screen.queryByText('API one')).toBeNull();
    const toggle=screen.getByRole('button',{name:'Archived 1'});
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByText('Showing 1 of 1 reported sessions')).toBeTruthy();
    fireEvent.click(toggle);
    expect(within(screen.getByRole('region',{name:'Archived reports'})).getByText('API one')).toBeTruthy();

    view.unmount();
    render(<AgentPanel sessionId="ssh-two" hostKey="host-1" hostLabel="Build box" showHerdr={false}/>);
    await screen.findByText('Docs one');
    expect(screen.queryByText('API one')).toBeNull();
    expect(screen.getByRole('button',{name:'Archived 1'})).toBeTruthy();

    rows.current=[report('a1','/work/api','API again','2026-10-24T19:40:00Z'),rows.current[1]];
    await refresh();
    expect(screen.getByText('API again')).toBeTruthy();
    expect(screen.queryByRole('button',{name:/^Archived/})).toBeNull();
    expect(JSON.parse(localStorage.getItem('lazysh.agentArchive.v1')??'{}')).toEqual({});

    fireEvent.click(screen.getByRole('button',{name:'Archive Claude Code report for api'}));
    fireEvent.click(screen.getByRole('button',{name:'Archived 1'}));
    fireEvent.click(screen.getByRole('button',{name:'Restore Claude Code report for api'}));
    expect(screen.getByText('API again')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Archive Claude Code report for api'}));
    rows.current=[rows.current[1]];
    await refresh();
    expect(screen.queryByRole('button',{name:/^Archived/})).toBeNull();
    expect(JSON.parse(localStorage.getItem('lazysh.agentArchive.v1')??'{}')).toEqual({});
  });

  it('keeps archives separate per host', async () => {
    await board({current:[report('a1','/work/api','API one','2026-10-24T19:35:00Z')]});
    const view=render(<SetupBoard sessionId="ssh-one" hostKey="host-1" showHerdr={false}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Archive Claude Code report for api'}));
    view.unmount();
    render(<AgentPanel sessionId="ssh-two" hostKey="host-2" showHerdr={false}/>);
    expect(await screen.findByText('API one')).toBeTruthy();
    expect(within(screen.getByRole('region',{name:'Working'})).getByRole('region',{name:'api'})).toBeTruthy();
  });
});
it('tells a local session to place lazysh-agent on this device instead of offering an SSH install',async()=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(async command=>{
    if(command==='agent_snapshot')throw new Error('lazysh-agent is not available on this device');
    if(command==='get_companion_settings')throw new Error('lazysh-agent is not available on this device');
    return undefined;
  });
  render(<SetupBoard sessionId="local:one" hostKey="local:default" hostLabel="This device" local />);
  expect(await screen.findByText(t('agentsSetupLocal'))).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
  expect(screen.getByText(t('companionLocalNote'))).toBeTruthy();
  expect(screen.queryByText(t('companionInstallTitle'))).toBeNull();
  expect(screen.queryByText(t('agentsSetup'))).toBeNull();
});
it.each([['bundled','Bundled'],['managed','Managed copy'],['path','On PATH']] as const)('names the %s companion a local session runs',async(source,label)=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockResolvedValue({schemaVersion:1,sessions:[]});
  render(<SetupBoard sessionId="local:one" hostKey="local:default" hostLabel="This device" local companionSource={source}/>);
  fireEvent.click(screen.getByRole('button',{name:t('agentsSetupAction')}));
  expect(await screen.findByText(`The companion runs on this device, with no SSH install. Source: ${label}.`)).toBeTruthy();
  expect(screen.queryByText(t('companionInstallTitle'))).toBeNull();
});

it('places activity configuration in Preferences while keeping the board usable',async()=>{
  const invoke=await historyFixture(reported);
  const preferences=document.createElement('div');
  document.body.append(preferences);
  const open=vi.fn();
  try {
    const view=render(<AgentPanel sessionId="settings-host" showHerdr={false} settingsTarget={null} onOpenSetup={open}/>);
    await screen.findByText('Permission requested');
    expect(screen.queryByRole('button',{name:t('agentsSetupAction')})).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByRole('button',{name:t('agentsRefresh')})).toBeNull();
    expect(within(view.container).queryByRole('region',{name:'Host companion settings'})).toBeNull();
    view.rerender(<AgentPanel sessionId="settings-host" showHerdr={false} settingsTarget={preferences} settingsActive onOpenSetup={open}/>);
    expect(await within(preferences).findByRole('region',{name:'Host companion settings'})).toBeTruthy();
    const reads=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='agent_snapshot').length;
    const before=reads();
    fireEvent.click(within(preferences).getByRole('button',{name:t('agentsRefresh')}));
    await waitFor(()=>expect(reads()).toBe(before+1));
    expect(within(preferences).getByText(t('hooksTitle'))).toBeTruthy();
    expect(within(preferences).getByText(t('companionInstallTitle'))).toBeTruthy();
    expect(within(preferences).getByText(t('keepAwakeLabel'))).toBeTruthy();
    expect(within(view.container).queryByRole('region',{name:'Host companion settings'})).toBeNull();
    view.rerender(<AgentPanel sessionId="settings-host" showHerdr={false} settingsTarget={null} onOpenSetup={open}/>);
    expect(preferences.childNodes).toHaveLength(0);
    expect(screen.getByText('Permission requested')).toBeTruthy();
  } finally {preferences.remove();}
});
it('keeps hidden Preferences setup idle and reveals a requested hook after the page becomes active',async()=>{
  const invoke=await historyFixture(reported,[]);
  const target=document.createElement('div');document.body.append(target);
  const open=vi.fn();
  try {
    const view=render(<AgentPanel sessionId="setup-idle" showHerdr={false} visible={false} settingsTarget={target} onOpenSetup={open}/>);
    expect(invoke.mock.calls.filter(([command])=>command==='agent_snapshot')).toHaveLength(0);
    expect(invoke.mock.calls.filter(([command])=>command==='get_companion_settings')).toHaveLength(0);
    view.rerender(<AgentPanel sessionId="setup-idle" showHerdr={false} visible settingsTarget={target} onOpenSetup={open}/>);
    await screen.findByText(t('agentsEmpty'));
    fireEvent.click(screen.getByRole('button',{name:t('hooksTitle')}));
    expect(open).toHaveBeenCalledOnce();
    view.rerender(<AgentPanel sessionId="setup-idle" showHerdr={false} visible settingsTarget={target} settingsActive onOpenSetup={open}/>);
    const hooks=within(target).getByText(t('hooksTitle')).closest('details');
    await waitFor(()=>expect(hooks).toHaveProperty('open',true));
  } finally {target.remove();}
});
it.each([
  ['unsupported','agentsDiscoveryUnsupported'],
  ['unavailable','agentsDiscoveryUnavailable'],
  ['available',undefined],
  [undefined,undefined],
] as const)('discloses %s process discovery on the Agents page',async(status,key)=>{
  const {invoke}=await import('@tauri-apps/api/core');
  vi.mocked(invoke).mockImplementation(noStream(()=>Promise.resolve({schemaVersion:1,sessions:[session],...status&&{liveAgents:{status,processes:[]}}})));
  render(<AgentPanel sessionId="discovery"/>);
  await screen.findByText('Permission requested');
  for(const name of ['agentsDiscoveryUnsupported','agentsDiscoveryUnavailable'] as const) expect(screen.queryByText(t(name))!==null).toBe(name===key);
});
