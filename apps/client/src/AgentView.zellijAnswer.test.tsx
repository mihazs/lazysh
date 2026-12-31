// @vitest-environment jsdom
import AgentView from './AgentView';
import type {ComponentProps} from 'react';
import {describe,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {act,fireEvent,render,screen,within} from '@testing-library/react';
import {advance,ask,calls,color,typeOwnAnswer,useAgentViewHarness} from './test/agentViewHarness';
import {dialogScreen,modelScreen,onTmux,withoutSeen} from './test/agentDialogScreens';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

useAgentViewHarness();

type Host={agent:'Claude Code'|'Codex'|'Gemini CLI';state:string;paneId:string;messages:unknown[];screen:string[];press?:(input:{kind:string;rows?:number;enter?:boolean})=>void;listed:number;requests:unknown[];decided:unknown[];reports:unknown[]};
/** The agent in Zellij pane 7 of the session `work` reports `needs_attention`; `screen` is what the host reads from that pane's viewport. */
function zellij(host:Partial<Host>={}) {
  const state:Host={agent:'Claude Code',state:'needs_attention',paneId:'zellij:work:7',messages:[{id:'p',role:'user',blocks:[{type:'text',text:'Hello'}]}],screen:[],listed:0,requests:[],decided:[],reports:[],...host};
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:'the-session',agent:state.agent,project:'/work',state:state.state,updatedAt:new Date().toISOString(),summary:'Waiting',paneId:state.paneId,eventCount:3},...state.reports]};
    if(command==='agent_approvals')return {schemaVersion:1,requests:state.requests};
    if(command==='resolve_agent_approval'){state.decided.push(args);return {schemaVersion:1,accepted:true};}
    if(command==='agent_reported_history_reference')return {schemaVersion:1,sessionId:'the-session',status:'available',reference:'4e0da3cb-f6d1-468c-89fb-52d2602bd310',reportedAt:'2026-11-09T10:00:00Z',paneId:state.paneId};
    if(command==='agent_reported_conversation')return {schemaVersion:1,agent:{'Claude Code':'claude',Codex:'codex','Gemini CLI':'gemini'}[state.agent],view:'active_branch',messages:state.messages,nextOffset:0,hasMore:false,activity:'waiting'};
    if(command==='zellij_agent_screen')return state.screen;
    if(command==='zellij_agent_input'){state.press?.((args as {input:{kind:string}}).input);return null;}
    throw new Error(`Unexpected ${command}`);
  });
  return state;
}
const mount=async(terminal?:ComponentProps<typeof AgentView>['terminal'])=>{render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={{backend:'zellij',hostLabel:'host',terminalLabel:'work'}} terminal={terminal} onShowTerminal={()=>{}}/>);await advance(0);await advance(0);};
const keys=()=>calls('zellij_agent_input').map(args=>withoutSeen((args as {input:object}).input));
const target=(agent:'claude'|'codex'|'gemini')=>({zellijSession:'work',pane:7,agent});

describe('a dialog open in the pane of the agent followed in Zellij',()=>{
  const dialog=()=>screen.getByRole('region',{name:'Dialog in the terminal'});
  /** The picker draws its highlight where the arrows put it and closes on Enter, as the TUI does. */
  const picker=(host:Host,at:number)=>{let ahead=0;host.screen=modelScreen(at);host.press=input=>{if(input.enter)host.screen=dialogScreen('model-closed');else{ahead+=input.rows!;host.screen=modelScreen(at+ahead);}};};
  const settle=async()=>{await mount();await advance(3000);await advance(400);};
  it('answers the /model picker with the arrows and Enter a person presses, once, to the pane the report names and never through tmux',async()=>{
    const host=zellij({state:'done'});picker(host,5);
    await settle();
    expect(within(dialog()).getByRole('heading',{name:'Select model'})).toBeTruthy();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Fable/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(keys()).toEqual([{kind:'pick',rows:-2,enter:false},{kind:'pick',rows:0,enter:true}]);
    expect(calls('zellij_agent_input')[0]).toMatchObject({sessionId:'ssh',target:target('claude')});
    expect(calls('zellij_agent_screen')[0]).toEqual({sessionId:'ssh',target:target('claude')});
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(calls('tmux_chat')).toEqual([]);
  });
  it('answers a Codex approval prompt through the same card, to the Codex pane', async()=>{
    const host=zellij({agent:'Codex',state:'done'});
    host.screen=onTmux(dialogScreen('codex-approval'));
    host.press=input=>{if(input.enter)host.screen=onTmux([]);};
    await settle();
    expect(within(dialog()).getByRole('heading',{name:'Would you like to run the following command?'})).toBeTruthy();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Yes, proceed/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(keys()).toEqual([{kind:'pick',rows:0,enter:true}]);
    expect(calls('zellij_agent_input')[0]).toMatchObject({target:target('codex')});
  });
  it('sends one Copy all for the Codex status panel and hears the copy on the attached terminal, not on the pane read from the host',async()=>{
    const host=zellij({agent:'Codex',state:'done',screen:dialogScreen('codex-0.180.0-status-api-key')});
    let copied:()=>void=()=>{};
    const attached={readRows:()=>[],readFaintRows:()=>[],viewport:()=>({top:0,rows:0,length:0,following:true}),
      subscribe:(listener:(event:{type:'clipboard';text:string})=>void,types?:readonly string[])=>{if(types?.includes('clipboard'))copied=()=>listener({type:'clipboard',text:'status'});return {dispose:()=>{}};}};
    host.press=()=>copied();
    await mount(attached);await advance(3000);await advance(400);
    const card=screen.getByRole('region',{name:'Session status'});
    await act(async()=>{fireEvent.click(within(card).getByRole('button',{name:'Copy all'}));await vi.advanceTimersByTimeAsync(3000);});
    expect(keys()).toEqual([{kind:'copy_status'}]);
    expect(card.textContent).not.toContain('Nothing reached this device');
  });
  it('does not read the pane while the agent is working, and reads it when it stops',async()=>{
    const host=zellij({state:'working',screen:modelScreen(5)});
    await settle();
    expect(calls('zellij_agent_screen')).toEqual([]);expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    host.state='done';await advance(5000);await advance(3000);
    expect(within(dialog()).getByRole('heading',{name:'Select model'})).toBeTruthy();
  });
  it('shows a Claude Code question drawn behind a working report that stopped moving, with nothing to send', async()=>{
    const host=zellij({state:'working',screen:dialogScreen('claude-2.1.354-question-single')});
    const reportedAt=new Date().toISOString(),answer=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>command!=='agent_snapshot'?answer(command,args)
      :{schemaVersion:1,sessions:[{sessionId:'the-session',agent:host.agent,project:'/work',state:host.state,updatedAt:reportedAt,summary:'Working',paneId:host.paneId,eventCount:3}]});
    await settle();
    expect(calls('zellij_agent_screen')).toEqual([]);
    await advance(10000);await advance(3000);
    expect(dialog().textContent).toContain('Which color do you pick?');
    expect(within(dialog()).queryByRole('button',{name:/Red|Blue/})).toBeNull();
    // Anything else on a quiet working pane stays unshown: it may be output, not a question.
    host.screen=modelScreen(5);await advance(3000);await advance(400);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(keys()).toEqual([]);
  });
  it('keeps an unrecognized dialog native without a terminal handoff and sends no key',async()=>{
    zellij({state:'done',screen:dialogScreen('permissions-tabs')});
    await settle();
    expect(within(dialog()).getByRole('status').textContent).toBe('This dialog is not recognized yet. Waiting for a live update.');
    expect(within(dialog()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(keys()).toEqual([]);
  });
  it('sends nothing when the report no longer names this pane, though the screen still shows the dialog',async()=>{
    const host=zellij({state:'done',screen:modelScreen(5)});
    await settle();
    host.paneId='zellij:work:9';
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Fable/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(keys()).toEqual([]);
  });
});

it('opens Gemini CLI’s rewind list from the options of its Zellij pane: a paste, then Enter as its own key',async()=>{
  const host=zellij({agent:'Gemini CLI',state:'done',screen:dialogScreen('gemini-0.72.0-input-placeholder')});
  host.press=input=>{host.screen=dialogScreen(input.kind==='insert'?'gemini-0.72.0-rewind-command':'gemini-0.72.0-rewind');};
  await mount();await advance(3000);
  fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Rewind to an earlier message'}));await vi.advanceTimersByTimeAsync(5000);});
  expect(keys()).toEqual([{kind:'insert',text:'/rewind'},{kind:'pick',rows:0,enter:true}]);
  expect(calls('zellij_agent_input')[0]).toMatchObject({target:target('gemini')});
  expect(screen.getByRole('region',{name:'Dialog in the terminal'})).toBeTruthy();
});

describe('the open question of the agent followed in Zellij',()=>{
  const card=()=>screen.getByRole('region',{name:'Question'});
  const click=async(name:string)=>{await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name}));await vi.advanceTimersByTimeAsync(0);});};
  it('follows the recorded Claude question page while Zellij still reports Working without sending keys', async () => {
    const size = {question:'Pick a size', multiple:false, options:[{label:'Small'},{label:'Large'}]};
    const host = zellij({state:'working', messages:ask([color,size]), screen:dialogScreen('claude-2.1.326-question-2-page1')});
    await mount();
    await advance(400);
    expect(within(card()).getByRole('button',{name:'Blue'})).toBeTruthy();
    host.screen = dialogScreen('claude-2.1.326-question-2-page2');
    await advance(3200);
    expect(within(card()).getByRole('button',{name:'Small'})).toBeTruthy();
    expect(within(card()).queryByRole('button',{name:'Blue'})).toBeNull();
    expect(calls('zellij_agent_screen')).toContainEqual({sessionId:'ssh',target:target('claude')});
    expect(within(card()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    await advance(400);
    await click('Small');
    expect(within(card()).getByRole('alert').textContent).toContain('not sent');
    expect(keys()).toEqual([]);
  });
  it('sends the digit of the chosen option once through Zellij\'s own pane input',async()=>{
    zellij({messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    await click('Blue');await click('Blue');
    expect(keys()).toEqual([{kind:'select',option:2,of:2}]);
    expect(calls('zellij_agent_input')[0]).toMatchObject({target:target('claude')});
    expect(calls('tmux_chat')).toEqual([]);
    expect(within(card()).getByRole('status').textContent).toContain('Sent to the terminal');
  });
  it('types a free-text answer as one line and its Enter after picking the free-text row',async()=>{
    zellij({messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    await typeOwnAnswer(card(),'Green',click);
    expect(keys()).toEqual([{kind:'select',option:3,of:3},{kind:'type',text:'Green'}]);
  });
  it('sends nothing when the report says the agent no longer waits',async()=>{
    const host=zellij({messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    host.state='working';await click('Red');
    expect(keys()).toEqual([]);expect(within(card()).getByRole('alert').textContent).toContain('not sent');
  });
});

const request=(id:string,paneId:string|null,sessionId='the-session')=>({id,expectedHash:'a'.repeat(64),agent:'claude',sessionId,project:'/work',paneId,toolName:'Bash',toolInput:{command:`run ${id}`},options:[],createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300_000).toISOString()});
const ONE='11111111-1111-4111-8111-111111111111';
describe('permission requests of the agent followed in a Zellij pane',()=>{
  const dock=()=>screen.getByRole('region',{name:'Pending approvals'});
  const allow=()=>act(async()=>{fireEvent.click(within(dock()).getByRole('button',{name:'Allow this request'}));await vi.advanceTimersByTimeAsync(0);});
  it('shows only the requests that name exactly this pane and sends the hook decision once, without a key or tmux',async()=>{
    const host=zellij({requests:[request(ONE,'zellij:work:7'),request('22222222-2222-4222-8222-222222222222','zellij:work:9'),request('33333333-3333-4333-8333-333333333333','zellij:other:7'),request('44444444-4444-4444-8444-444444444444',null),request('55555555-5555-4555-8555-555555555555','zellij:work:7','another-session')]});
    await mount();await advance(400);
    expect(within(dock()).getAllByRole('article')).toHaveLength(1);expect(dock().textContent).toContain(`run ${ONE}`);
    await allow();
    expect(host.decided).toEqual([{sessionId:'ssh',id:ONE,expectedHash:'a'.repeat(64),agentSessionId:'the-session',paneId:'zellij:work:7',decision:'allow'}]);
    expect(keys()).toEqual([]);expect(calls('tmux_chat')).toEqual([]);
  });
  it('sends nothing once another report also names a pane of the session',async()=>{
    const host=zellij({requests:[request(ONE,'zellij:work:7')]});
    await mount();await advance(400);
    host.reports=[{sessionId:'second',agent:'Claude Code',project:'/work',state:'working',updatedAt:new Date().toISOString(),summary:'Busy',paneId:'zellij:work:9',eventCount:1}];
    await allow();
    expect(host.decided).toEqual([]);expect(within(dock()).getByRole('alert')).toBeTruthy();
  });
});

describe('the asynchronous follow-ups of a Codex followed in Zellij',()=>{
  const fixture=(name:string)=>dialogScreen(`codex-0.175.0-async-${name}`);
  const press=async(name:string)=>{await act(async()=>{fireEvent.click(screen.getByRole('button',{name}));await vi.advanceTimersByTimeAsync(3000);});};
  it('opens the queue while the agent works, and clears an edited Other only after the host proves its caret',async()=>{
    const host=zellij({agent:'Codex',state:'working',screen:fixture('queued')});
    const answered=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>command==='zellij_agent_other'?{value:'Mosaic',atEnd:true}:answered(command,args));
    host.press=input=>{
      if(input.kind==='open_async_question')host.screen=fixture('other-typed');
      else if((input as {key?:string}).key==='clear')host.screen=fixture('other');
    };
    await mount();await advance(3000);await advance(400);
    await press('Answer questions');await advance(400);
    await press('Clear answer');
    expect(keys()).toEqual([{kind:'open_async_question'},{kind:'edit_async_other',key:'end'},{kind:'edit_async_other',key:'clear'}]);
    expect(calls('zellij_agent_input')[0]).toMatchObject({sessionId:'ssh',target:target('codex'),input:{seen:fixture('queued').slice(0,3)}});
    expect(calls('zellij_agent_other')[0]).toMatchObject({sessionId:'ssh',target:target('codex')});
    expect(calls('tmux_chat')).toEqual([]);
  });
});
