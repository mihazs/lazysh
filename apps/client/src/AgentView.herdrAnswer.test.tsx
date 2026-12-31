// @vitest-environment jsdom
import AgentView from './AgentView';
import {afterEach,beforeAll,describe,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {herdrNavigationTree} from './test/herdrNavigation';
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {advance,ask,calls,color,typeOwnAnswer,useAgentViewHarness} from './test/agentViewHarness';
import {createHash} from 'node:crypto';
import {herdrBound,herdrChatReply,herdrPrepared,herdrTarget} from './test/herdrChat';
import {dialogScreen,modelScreen,onTmux,withoutSeen} from './test/agentDialogScreens';
import {screenOf,styledScreen} from './test/openCodeScreens';
import {clearDraft,draftKey,flushDrafts,freshName,herdrRuntimeId,paneDraftKey,readDraft,saveDraft} from './agentDrafts';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

const SESSION='00000001-0000-4000-8000-000000000000';
useAgentViewHarness();

const request=(id:string,sessionId=SESSION,paneId:string|null=null)=>({id,expectedHash:'a'.repeat(64),agent:'claude',sessionId,project:'/work',paneId,toolName:'Bash',toolInput:{command:`run ${id}`},options:[],createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300_000).toISOString()});
type Host={freshCodexSignin?:boolean;freshCodexUpdateSkip?:boolean;freshTheme?:boolean;claudeSettingsTabs?:boolean;claudeRewind?:boolean;pane:string;requests:unknown[];messages:unknown[];waiting:boolean;guard:boolean;session:string|undefined;decided:unknown[];focused:boolean;agent:'claude'|'codex';status:string;screen:string[]|{rows:string[];ink:string[]};summary?:string;reportSession?:string;duplicateReport?:boolean;press?:(input:{kind:string;rows?:number;enter?:boolean})=>void;/** The running guard streams a first prompt; `busy` is its one owner answering `herdr_chat_busy`; `gate` holds the last staged chunk. */stream?:boolean;busy?:boolean;terminal?:string;gate?:Promise<void>;staged?:string;/** The running guard's process proof, and whether it recorded that process's first prompt as taken. */runtime?:string;spent?:boolean};
/** The focused Herdr pane runs Claude Code `SESSION`; `pane` is where Herdr says that session runs now, `waiting` what the companion's report of it says. */
function herdr(host:Partial<Host>={}) {
  const state:Host={terminal:'term-one',pane:'w2E:pF',requests:[],messages:[{id:'p',role:'user',blocks:[{type:'text',text:'Hello'}]}],waiting:true,guard:false,session:SESSION,decided:[],focused:true,agent:'claude',status:'idle',screen:[],...host};
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='multiplexer_sessions')return [{name:'owned'}];
    if(command==='herdr_tree'){
      const agent={...herdrNavigationTree.agents[0],pane_id:state.pane,terminal_id:state.terminal,agent:state.agent,agent_status:state.status,...state.session&&{agent_session:{source:`herdr:${state.agent}`,agent:state.agent,kind:'id',value:state.session}}};
      return {...herdrNavigationTree,panes:herdrNavigationTree.panes.map(pane=>({...pane,terminal_id:state.terminal,focused:state.focused})),agents:[agent]};
    }
    if(command==='agent_herdr_conversation')return {schemaVersion:1,agent:state.agent,view:'active_branch',messages:state.messages,nextOffset:0,hasMore:false,activity:'waiting'};
    if(command==='agent_snapshot'){if(!state.session)return {schemaVersion:1,sessions:[]};const report={sessionId:state.reportSession??SESSION,agent:state.agent==='claude'?'Claude Code':'Codex',project:'/work',state:state.waiting?'needs_attention':'working',updatedAt:new Date().toISOString(),summary:state.summary??'Answer requested',paneId:null,eventCount:3};return {schemaVersion:1,sessions:state.duplicateReport?[report,report]:[report]};}
    if(command==='agent_approvals')return {schemaVersion:1,requests:state.requests};
    if(command==='resolve_agent_approval'){state.decided.push(args);return {schemaVersion:1,accepted:true};}
    if(command==='record_dialog_approval')return {schemaVersion:1,recorded:true};
    // The guard is the same one the composer binds to; a stock host has none.
    if(command==='herdr_chat'){
      const {kind}=(args as {action:{kind:string}}).action;
      if(kind==='fresh_codex_update_skip_capability'&&state.guard){
        if(!state.freshCodexUpdateSkip)throw new Error('Unknown guard capability');
        return {kind,supported:true};
      }
      if(kind==='fresh_codex_signin_capability'&&state.guard){
        if(!state.freshCodexSignin)throw {kind:'herdr_chat_unavailable',message:'older guard'};
        return {kind,supported:true};
      }
      if(kind==='claude_settings_tabs_capability'&&state.guard){
        if(!state.claudeSettingsTabs)throw {kind:'herdr_chat_unavailable',message:'older guard'};
        return {kind,supported:true};
      }
      if(kind==='claude_rewind_capability'&&state.guard){
        if(!state.claudeRewind)throw {kind:'herdr_chat_unavailable',message:'older guard'};
        return {kind,supported:true};
      }
      if(kind==='fresh_theme_capability'&&state.guard){
        if(!state.freshTheme)throw {kind:'herdr_chat_unavailable',message:'older guard'};
        return {kind,supported:true};
      }
      const target={...herdrTarget,workspace:'w2E',tab:'w2E:tC',pane:state.pane,terminal:state.terminal,...state.stream&&{promptRuntime:state.runtime??'c'.repeat(64)}};
      if(state.guard&&kind==='observe'){if(state.busy)throw {kind:'herdr_chat_busy',message:'busy'};return {kind:'observed',server:'owned',destination:target};}
      if(state.guard&&kind==='prompt_stream_capability')return {kind,supported:state.stream===true};
      const input=(args as {action:{operation?:number;input?:{kind:string;text?:string;last?:boolean}}}).action;
      if(state.guard&&input.input?.kind==='stage_prompt'){
        if(state.spent)throw {kind:'herdr_chat_first_prompt_spent',message:'This agent process already took its first prompt'};
        state.staged=(state.staged??'')+input.input.text;
        if(!input.input.last)return {kind:'delivered',nextOperation:input.operation!+1};
        await state.gate;
        return {kind:'delivered',nextOperation:input.operation!+1,stagedSha256:createHash('sha256').update(state.staged).digest('hex')};
      }
      if(state.guard&&input.input?.kind==='commit_prompt')return {kind:'delivered',nextOperation:input.operation!+1,promptSha256:createHash('sha256').update(state.staged!).digest('hex')};
      const reply=await herdrChatReply(command,args) as {kind:string};
      if(state.guard && reply.kind==='delivered')state.press?.((args as {action:{input:{kind:string}}}).action.input);
      return !state.guard?(reply.kind==='status'?{kind:'status',available:false}:Promise.reject({kind:'herdr_chat_unavailable',message:'no guard'})):reply.kind==='prepared'?{...herdrPrepared,destination:target}:reply.kind==='bound'?{...herdrBound,destination:target}:reply;}
    if(command==='herdr_agent_screen'||command==='herdr_fresh_agent_screen')return state.screen;
    if(command==='herdr_agent_input'){state.press?.((args as {input:{kind:string}}).input);return undefined;}
    throw new Error(`Unexpected ${command}`);
  });
  return state;
}
const mount=async()=>{render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);await advance(0);};
const keys=()=>calls('herdr_agent_input').map(args=>withoutSeen((args as {input:object}).input));

describe('startup dialogs before a Herdr transcript exists',()=>{
  const actions=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string;source?:object;input?:object}}).action);
  const inputs=()=>actions().filter(action=>action.kind==='input');
  const dock=()=>screen.getByRole('region',{name:'Dialog in the terminal'});
  it.each([true,false])('only a capable fresh Codex guard can skip its update dialog (%s)',async(freshCodexUpdateSkip)=>{
    const rows=dialogScreen('codex-0.174.0-update-narrow');
    const host=herdr({guard:true,agent:'codex',session:undefined,screen:rows,freshCodexUpdateSkip});
    host.press=input=>{if(input.kind==='dismiss'){host.screen=[];host.session=SESSION;}};
    await mount();await advance(3400);await advance(400);
    expect(calls('agent_herdr_conversation')).toEqual([]);
    const card=within(dock());
    const skip=card.getByRole('button',{name:'Skip'});
    expect(actions().map(action=>action.kind)).toContain('fresh_codex_update_skip_capability');
    expect(skip).toHaveProperty('disabled',!freshCodexUpdateSkip);
    expect(card.getByRole('button',{name:/^Update now/})).toHaveProperty('disabled',true);
    expect(card.getByRole('button',{name:'Skip until next version'})).toHaveProperty('disabled',true);
    expect(card.queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(inputs()).toEqual([]);
    await act(async()=>{fireEvent.click(skip);await vi.advanceTimersByTimeAsync(3400);});
    expect(inputs().map(action=>withoutSeen(action.input!))).toEqual(freshCodexUpdateSkip?[{kind:'dismiss'}]:[]);
    expect(keys()).toEqual([]);
    if(freshCodexUpdateSkip)expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });

  it.each([true,false])('picks a Codex sign-in method only through a capable managed guard (supported: %s)',async supported=>{
    const host=herdr({guard:true,freshCodexSignin:supported,agent:'codex',session:undefined,messages:[],screen:dialogScreen('codex-0.174.0-signin')});
    host.press=()=>{host.screen=dialogScreen('codex-0.174.0-signin-other');};
    await mount();await advance(3400);await advance(400);
    const option=within(dock()).getByRole('button',{name:/^Sign in another way/});
    expect(option).toHaveProperty('disabled',!supported);
    await act(async()=>{fireEvent.click(option);await vi.advanceTimersByTimeAsync(3400);});
    expect(inputs().map(action=>withoutSeen(action.input!))).toEqual(supported?[{kind:'pick',rows:2,enter:false}]:[]);
    expect(keys()).toEqual([]);
  });

  it.each([true,false])('types the Codex API key in a masked field only through a capable managed guard (supported: %s)',async supported=>{
    const host=herdr({guard:true,freshCodexSignin:supported,agent:'codex',session:undefined,messages:[],screen:dialogScreen('codex-0.174.0-signin-apikey')});
    host.press=input=>{if(input.kind==='type_secret')host.screen=[];};
    await mount();await advance(3400);await advance(400);
    const field=screen.getByRole('region',{name:/^Welcome to Codex/}).querySelector('input[type="password"]');
    expect(!!field).toBe(supported);
    if(field){
      fireEvent.change(field,{target:{value:'sk-test-dummy'}});
      await act(async()=>{fireEvent.submit(field.closest('form')!);await vi.advanceTimersByTimeAsync(3400);});
    }
    expect(inputs().map(action=>withoutSeen(action.input!))).toEqual(supported?[{kind:'type_secret',text:'sk-test-dummy'}]:[]);
    expect(keys()).toEqual([]);
    expect(JSON.stringify(localStorage)).not.toContain('sk-test-dummy');
  });

  it.each([true,false])('qualifies a fresh theme against the live managed guard (supported: %s)',async supported=>{
    const rows=dialogScreen('claude-2.1.326-firstrun-theme');
    const host=herdr({guard:true,freshTheme:supported,session:undefined,messages:[],screen:rows});
    host.press=input=>{
      if(input.enter)host.screen=[];
      else if(input.rows===1)host.screen=rows.map(row=>row.replace(' ❯ ✔ Auto','   ✔ Auto').replace(/^     Dark mode$/,' ❯   Dark mode'));
    };
    await mount();await advance(3400);await advance(400);
    expect(actions().some(action=>action.kind==='fresh_theme_capability')).toBe(true);
    const choice=within(dock()).getByRole<HTMLButtonElement>('button',{name:'Dark mode'});
    expect(choice.disabled).toBe(!supported);
    expect(calls('agent_herdr_conversation')).toEqual([]);
    expect(within(dock()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    await act(async()=>{fireEvent.click(choice);await vi.advanceTimersByTimeAsync(3400);});
    expect(inputs().map(action=>withoutSeen(action.input!))).toEqual(supported?[{kind:'pick',rows:1,enter:false},{kind:'pick',rows:0,enter:true}]:[]);
    expect(calls('herdr_agent_input')).toEqual([]);
  });
  it('shows the Claude trust card, confirms the hook risk and transitions to the real conversation',async()=>{
    const rows=dialogScreen('claude-2.1.326-firstrun-trust-hooks');
    const host=herdr({guard:true,session:undefined,messages:[],screen:rows});
    host.press=input=>{
      if(input.kind==='pick'&&input.rows===1)host.screen=rows.map(row=>row.replace('❯ No, exit','  No, exit').replace('  Yes, I trust','❯ Yes, I trust'));
      if(input.kind==='pick'&&input.enter){host.screen=[];host.session=SESSION;host.waiting=false;}
    };
    await mount();await advance(3400);
    expect(calls('agent_herdr_conversation')).toEqual([]);
    expect((calls('herdr_fresh_agent_screen')[0] as {target:unknown}).target).toEqual({herdrSession:'owned',workspace:'w2E',tab:'w2E:tC',pane:'w2E:pF',terminal:'term-one',agent:'claude'});
    expect(actions().filter(action=>action.kind==='prepare').map(action=>action.source)).toContainEqual({agent:'claude',path:'',view:'dialog',inlineImages:false});
    expect(within(dock()).getByRole('heading',{name:'Accessing workspace:'})).toBeTruthy();
    expect(within(dock()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    await advance(400);
    expect(within(dock()).getByRole<HTMLButtonElement>('button',{name:'Yes, I trust this folder'}).disabled).toBe(false);
    fireEvent.click(within(dock()).getByRole('button',{name:'Yes, I trust this folder'}));
    expect(inputs()).toEqual([]);
    const confirm=within(dock()).getByRole('region',{name:'Confirm a choice with consequences'});
    const apply=within(confirm).getByRole('button',{name:'Yes, choose it'});
    await act(async()=>{fireEvent.click(apply);await vi.advanceTimersByTimeAsync(3400);});
    expect(inputs().map(action=>withoutSeen(action.input!))).toEqual([{kind:'pick',rows:1,enter:false},{kind:'pick',rows:0,enter:true}]);
    expect(calls('herdr_agent_input')).toEqual([]);
    await advance(3000);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(calls('agent_herdr_conversation').length).toBeGreaterThan(0);
    const field=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    field.focus();fireEvent.change(field,{target:{value:'New draft'}});
    await advance(6000);
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(field);
    expect(field.value).toBe('New draft');expect(document.activeElement).toBe(field);
  });
  it('confirms the already-highlighted Codex trust choice without automatically submitting',async()=>{
    const host=herdr({guard:true,agent:'codex',session:undefined,screen:dialogScreen('codex-0.174.0-trust')});
    host.press=input=>{if(input.enter){host.screen=[];host.session=SESSION;}};
    await mount();await advance(3400);await advance(400);
    fireEvent.click(within(dock()).getByRole('button',{name:'Trust and continue'}));
    expect(inputs()).toEqual([]);
    const confirm=within(dock()).getByRole('region',{name:'Confirm a choice with consequences'});
    await act(async()=>{fireEvent.click(within(confirm).getByRole('button',{name:'Yes, choose it'}));await vi.advanceTimersByTimeAsync(3400);});
    expect(inputs().map(action=>withoutSeen(action.input!))).toEqual([{kind:'pick',rows:0,enter:true}]);
    await advance(3000);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });
  it('renders Codex trust controls on a stock host without offering Terminal or sending keys',async()=>{
    herdr({guard:false,agent:'codex',session:undefined,screen:dialogScreen('codex-0.174.0-trust')});
    await mount();await advance(3400);await advance(400);
    expect(within(dock()).getByRole('heading',{name:'Folder access'})).toBeTruthy();
    expect(within(dock()).getByRole<HTMLButtonElement>('button',{name:'Trust and continue'}).disabled).toBe(true);
    expect(within(dock()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(calls('herdr_agent_input')).toEqual([]);expect(inputs()).toEqual([]);
  });
  it('does not send a trust key if the attached display has focused elsewhere',async()=>{
    const host=herdr({guard:true,session:undefined,screen:dialogScreen('codex-0.174.0-trust'),agent:'codex'});
    await mount();await advance(3400);await advance(400);
    const decline=within(dock()).getByRole<HTMLButtonElement>('button',{name:'Back to Agent Command Center'});
    expect(decline.disabled).toBe(false);
    host.pane='w2E:pG'; // The fresh observe reply changes before the next navigation poll.
    await act(async()=>{fireEvent.click(decline);await vi.advanceTimersByTimeAsync(0);});
    expect(inputs()).toEqual([]);
  });
});

describe('the first prompt a managed Herdr launch kept for the runtime it made',()=>{
  const owner='["ssh","herdr:owned"]',long='A long first prompt 😀\nsecond line\n'.repeat(3000);
  const runtime=herdrRuntimeId('w2E:pF','term-one');
  const keep=(id=runtime,agent='claude')=>{saveDraft(paneDraftKey(owner,agent,id),{text:long});flushDrafts();};
  const field=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
  const sent=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string;input?:{kind:string}}}).action)
    .filter(action=>action.kind==='input'&&action.input?.kind!=='pick'&&action.input?.kind!=='dismiss'||['stage_prompt','commit_prompt'].includes(action.kind));
  const reports=async(host:ReturnType<typeof herdr>)=>{host.session=SESSION;host.waiting=false;await advance(3400);await advance(3400);};
  afterEach(()=>{for(const id of [runtime,herdrRuntimeId('w2E:pF','term-two'),herdrRuntimeId('w2E:pZ','term-one')])for(const agent of ['claude','codex'])clearDraft(paneDraftKey(owner,agent,id));clearDraft(draftKey('ssh','claude',SESSION));clearDraft(draftKey('ssh','claude',freshName({paneId:'w2E:pF',terminalId:'term-one'})));});

  it('appears unsent in the native editor of that runtime, then goes once into its conversation',async()=>{
    const host=herdr({guard:true,session:undefined,messages:[],screen:[]});
    keep();
    await mount();await advance(3400);
    expect(field().value).toBe(long);
    expect(readDraft(paneDraftKey(owner,'claude',runtime))).toBeUndefined();
    expect(sent()).toEqual([]);
    await reports(host);
    expect(field().value).toBe(long);
    expect(readDraft(paneDraftKey(owner,'claude',runtime))).toBeUndefined();
    await advance(6000);
    expect(field().value).toBe(long);
    expect(sent()).toEqual([]);
    expect(calls('herdr_agent_input')).toEqual([]);
  });

  it.each([['another terminal',herdrRuntimeId('w2E:pF','term-two'),'claude'],['another pane',herdrRuntimeId('w2E:pZ','term-one'),'claude'],['another agent',runtime,'codex']])('is not given to %s',async(_name,id,agent)=>{
    const host=herdr({guard:true,session:undefined,messages:[],screen:[]});
    keep(id,agent);
    await mount();await advance(3400);
    expect(field().value).toBe('');
    await reports(host);
    expect(field().value).toBe('');
    expect(readDraft(paneDraftKey(owner,agent,id))?.text).toBe(long);
  });

  it('never replaces what the conversation already has',async()=>{
    const host=herdr({guard:true,session:undefined,messages:[],screen:[]});
    saveDraft(draftKey('ssh','claude',SESSION),{text:'typed here first'});flushDrafts();
    keep();
    await mount();await advance(3400);
    await reports(host);
    expect(field().value).toBe('typed here first');
    expect(readDraft(draftKey('ssh','claude',freshName({paneId:'w2E:pF',terminalId:'term-one'})))?.text).toBe(long);
  });

  it('is not claimed on a host without the managed input',async()=>{
    const host=herdr({guard:false,session:undefined,messages:[],screen:[]});
    keep();
    render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onShowTerminal={()=>{}}/>);await advance(0);await advance(3400);
    await reports(host);
    expect(readDraft(paneDraftKey(owner,'claude',runtime))?.text).toBe(long);
  });
});

describe('permission requests of the agent followed in a Herdr pane',()=>{
  const dock=()=>screen.getByRole('region',{name:'Pending approvals'});
  it('shows only this agent\'s requests, though its hook has no tmux pane, and sends the hook decision once without a key',async()=>{
    herdr({requests:[request('11111111-1111-4111-8111-111111111111'),request('22222222-2222-4222-8222-222222222222','another-session')]});
    await mount();
    expect(within(dock()).getAllByRole('article')).toHaveLength(1);expect(dock().textContent).toContain('run 11111111');expect(dock().textContent).not.toContain('run 22222222');
    const deny=within(dock()).getByRole('button',{name:'Deny request'});
    fireEvent.click(deny);expect(calls('resolve_agent_approval')).toEqual([]);
    await advance(400);
    await act(async()=>{fireEvent.click(deny);await vi.advanceTimersByTimeAsync(0);});
    expect(calls('resolve_agent_approval')).toEqual([{sessionId:'ssh',id:'11111111-1111-4111-8111-111111111111',expectedHash:'a'.repeat(64),agentSessionId:SESSION,paneId:null,decision:'deny'}]);
    expect(keys()).toEqual([]);
  });
  it('sends nothing once Herdr no longer shows that session in this pane',async()=>{
    const host=herdr({requests:[request('11111111-1111-4111-8111-111111111111')]});
    await mount();await advance(400);
    host.session='another-session';
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Allow this request'}));await vi.advanceTimersByTimeAsync(0);});
    expect(calls('resolve_agent_approval')).toEqual([]);expect(within(dock()).getByRole('alert')).toBeTruthy();
  });
  it('shows the requests that name this exact Herdr pane or no pane, and no other pane or server',async()=>{
    herdr({requests:[request('11111111-1111-4111-8111-111111111111',SESSION,'herdr:owned:w2E:pF'),request('22222222-2222-4222-8222-222222222222',SESSION,'herdr:owned:w2E:pG'),request('33333333-3333-4333-8333-333333333333',SESSION,'herdr:other:w2E:pF'),request('44444444-4444-4444-8444-444444444444'),request('55555555-5555-4555-8555-555555555555',SESSION,'%7')]});
    await mount();
    const text=dock().textContent;
    expect(within(dock()).getAllByRole('article')).toHaveLength(2);expect(text).toContain('run 11111111');expect(text).toContain('run 44444444');
  });
  it('sends nothing once Herdr focuses another pane than the one that asked',async()=>{
    const host=herdr({requests:[request('11111111-1111-4111-8111-111111111111',SESSION,'herdr:owned:w2E:pF')]});
    await mount();await advance(400);
    host.focused=false;
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Allow this request'}));await vi.advanceTimersByTimeAsync(0);});
    expect(calls('resolve_agent_approval')).toEqual([]);expect(within(dock()).getByRole('alert')).toBeTruthy();
  });
  it('is not offered for an agent the person picked from the list, which has no input authority',async()=>{
    herdr({requests:[request('11111111-1111-4111-8111-111111111111')]});
    await mount();
    fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));fireEvent.click(screen.getByRole('button',{name:'Choose another agent'}));await advance(0);
    fireEvent.click(within(screen.getByRole('region',{name:'Live Herdr agents'})).getAllByRole('button',{name:/Open conversation/})[0]);await advance(0);await advance(400);
    expect(screen.queryByRole('region',{name:'Pending approvals'})).toBeNull();
  });
});

describe('the open question of the agent followed in a Herdr pane',()=>{
  const fruitsScreen=(review:boolean)=>[`←  ${review?'☒':'☐'} Fruits  ✔ Submit  →`,...review?['Review your answers',' ● Pick fruits','   → Pear','Ready to submit your answers?','❯ 1. Submit answers','  2. Cancel']:['Pick fruits','❯ 1. [ ] Apple','  2. [ ] Pear']];
  const card=()=>screen.getByRole('region',{name:'Question'});
  const click=async(name:string)=>{await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name}));await vi.advanceTimersByTimeAsync(0);});};
  const guardInputs=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string;input?:object}}).action).filter(action=>action.kind==='input');
  it('sends the digit of the chosen option once through Herdr\'s own agent input on a stock host',async()=>{
    herdr({guard:false,messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    await click('Blue');await click('Blue');
    expect(keys()).toEqual([{kind:'select',option:2,of:2}]);
    expect(calls('herdr_agent_input')[0]).toMatchObject({target:{herdrSession:'owned',pane:'w2E:pF',terminal:'term-one',agent:'claude',agentSessionId:SESSION}});
    expect(guardInputs()).toEqual([]);
    expect(within(card()).getByRole('status').textContent).toContain('Sent to the terminal');
  });
  it('sends the digit of the chosen option once through the guard on a guarded host, and no key through Herdr\'s agent input',async()=>{
    herdr({guard:true,messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    await click('Blue');await click('Blue');
    expect(guardInputs().map(action=>action.input)).toEqual([{kind:'select',option:2,of:2}]);
    expect(calls('herdr_agent_input')).toEqual([]);
    expect(within(card()).getByRole('status').textContent).toContain('Sent to the terminal');
  });
  it.each([['a stock host',false,true],['a guarded host, whose guard has no key for it',true,false]] as const)('offers the Codex status Copy all on %s: %s',async(_name,guard,offered)=>{
    herdr({agent:'codex',guard,screen:dialogScreen('codex-0.180.0-status-api-key')});
    await mount();await advance(3000);await advance(400);
    const status=screen.getByRole('region',{name:'Session status'});
    expect(!!within(status).queryByRole('button',{name:'Copy all'})).toBe(offered);
  });
  it('picks the free-text row and types the line as one literal write, which Herdr\'s prompt would refuse for a waiting agent',async()=>{
    herdr({messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    await typeOwnAnswer(card(),'Green',click);
    expect(keys()).toEqual([{kind:'select',option:3,of:3},{kind:'type',text:'Green'}]);
    expect(keys().some(key=>(key as {kind:string}).kind==='send')).toBe(false);
  });
  it('confirms a multi-select list with the Submit row and then the review page',async()=>{
    const host=herdr({messages:ask([{question:'Pick fruits',multiple:true,options:[{label:'Apple'},{label:'Pear'}]}]),screen:fruitsScreen(false)});
    // The terminal moves to Claude Code's review page when the Submit row is pressed.
    host.press=input=>{if(input.kind==='submit')host.screen=fruitsScreen(true);};
    await mount();await advance(400);
    fireEvent.click(within(card()).getByLabelText('Pear'));
    await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name:'Send answer'}));await vi.advanceTimersByTimeAsync(800);});
    expect(keys()).toEqual([{kind:'select',option:2,of:2},{kind:'submit',of:2},{kind:'select',option:1,of:2}]);
  });
  it.each([['the report says the agent no longer waits',(host:Host)=>{host.waiting=false;}],['Herdr shows another session in the pane',(host:Host)=>{host.session='another-session';}]])('sends nothing when %s',async(_,change)=>{
    const host=herdr({messages:ask([color]),screen:dialogScreen('claude-2.1.354-question-single')});
    await mount();await advance(400);
    change(host);await click('Red');
    expect(keys()).toEqual([]);expect(within(card()).getByRole('alert').textContent).toContain('not sent');
  });
});

describe('a dialog open on the pane of the agent followed in Herdr',()=>{
  const dialog=()=>screen.getByRole('region',{name:'Dialog in the terminal'});
  const pressed=()=>calls('herdr_agent_input').map(args=>withoutSeen((args as {input:object}).input));
  /** The picker draws its highlight where the arrows put it and closes on Enter, as the TUI does. */
  const picker=(host:Host,at:number)=>{let ahead=0;host.screen=modelScreen(at);host.press=input=>{if(input.enter)host.screen=dialogScreen('model-closed');else{ahead+=input.rows!;host.screen=modelScreen(at+ahead);}};};
  const settle=async()=>{await mount();await advance(3000);await advance(400);};
  it('answers the /model picker with the arrows and Enter a person presses, through Herdr\'s own agent input, once',async()=>{
    const host=herdr();picker(host,5);
    await settle();
    expect(within(dialog()).getByRole('heading',{name:'Select model'})).toBeTruthy();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Fable/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(pressed()).toEqual([{kind:'pick',rows:-2,enter:false},{kind:'pick',rows:0,enter:true}]);
    expect(calls('herdr_agent_input')[0]).toMatchObject({target:{herdrSession:'owned',pane:'w2E:pF',terminal:'term-one',agent:'claude',agentSessionId:SESSION}});
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    // No tmux pane was involved, and Herdr's tree was read again before the keys.
    expect(calls('tmux_chat')).toEqual([]);expect(calls('herdr_tree').length).toBeGreaterThan(2);
  });
  it('answers the /model picker through the guard on a guarded host, with the dialog block it read, and no key through Herdr\'s agent input',async()=>{
    const host=herdr({guard:true});picker(host,5);
    await settle();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Fable/}));await vi.advanceTimersByTimeAsync(3000);});
    const sent=calls('herdr_chat').map(args=>(args as {action:{kind:string;input?:{kind:string;rows:number;enter:boolean;seen:string[]}}}).action).filter(action=>action.kind==='input').map(action=>action.input!);
    expect(sent.map(({kind,rows,enter})=>({kind,rows,enter}))).toEqual([{kind:'pick',rows:-2,enter:false},{kind:'pick',rows:0,enter:true}]);
    expect(sent.every(input=>input.seen.length>=3)).toBe(true);
    expect(calls('herdr_agent_input')).toEqual([]);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });
  it('answers a Codex approval prompt through the same card',async()=>{
    herdr({agent:'codex',status:'blocked',screen:onTmux(dialogScreen('codex-approval'))});
    await settle();
    expect(within(dialog()).getByRole('heading',{name:'Would you like to run the following command?'})).toBeTruthy();
    expect(within(dialog()).getByRole('button',{name:/^No, and tell Codex/})).toBeTruthy();
    expect(pressed()).toEqual([]);
  });
  it('tells the host what an approval dialog of the followed pane was answered, under its agent session and pane',async()=>{
    const host=herdr({agent:'codex',status:'blocked',screen:onTmux(dialogScreen('codex-approval'))});
    host.press=input=>{if(input.enter)host.screen=onTmux([]);};
    await settle();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Yes, proceed/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(calls('record_dialog_approval')).toEqual([{sessionId:'ssh',agent:'codex',agentSessionId:SESSION,paneId:`herdr:owned:${host.pane}`,decision:'allow',prompt:expect.stringContaining('touch note.txt')}]);
  });
  it('answers a question Codex asks through the same card, with the arrows and Enter and no Cancel that would interrupt the turn',async()=>{
    const host=herdr({agent:'codex',status:'blocked',screen:onTmux(dialogScreen('codex-question'))});
    host.press=input=>{if(input.enter)host.screen=onTmux([]);};
    await settle();
    expect(within(dialog()).getByRole('heading',{name:'Which color?'})).toBeTruthy();
    expect(within(dialog()).queryByRole('button',{name:'Cancel the dialog'})).toBeNull();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Red/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(pressed()).toEqual([{kind:'pick',rows:0,enter:true}]);
    expect(calls('herdr_agent_input')[0]).toMatchObject({target:{agent:'codex',agentSessionId:SESSION}});
  });
  it('does not read the screen while the agent is working, and reads it again when it stops',async()=>{
    const host=herdr({status:'working',waiting:false,screen:modelScreen(5)});
    await settle();
    expect(calls('herdr_agent_screen')).toEqual([]);expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    host.status='idle';await advance(3000);await advance(3000);
    expect(within(dialog()).getByRole('heading',{name:'Select model'})).toBeTruthy();
  });
  it('shows the exact session question despite stale working status without sending keys',async()=>{
    herdr({agent:'codex',status:'working',screen:onTmux(dialogScreen('codex-question-notes'))});
    await settle();
    const notes=screen.getByRole('region',{name:'Question'});
    expect(within(notes).getByRole('heading',{name:'Which color?'})).toBeTruthy();
    expect((within(notes).getByRole('textbox',{name:'Your notes'}) as HTMLInputElement).disabled).toBe(true);
    expect(within(notes).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(pressed()).toEqual([]);
  });
  it('reads the async queue only from the exact working Codex session',async()=>{
    const host=herdr({agent:'codex',status:'working',waiting:false,screen:onTmux(dialogScreen('codex-0.175.0-async-queued'))});
    await settle();
    expect(screen.getByText('Pending questions: 2')).toBeTruthy();
    expect(pressed()).toEqual([]);
    host.screen=onTmux(dialogScreen('codex-question-notes'));
    await advance(3000);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });
  it('opens and answers a queued follow-up while the guarded Codex report still says working',async()=>{
    const queue=dialogScreen('codex-0.175.0-async-queued'),choice=dialogScreen('codex-0.175.0-async-choice');
    const host=herdr({agent:'codex',guard:true,status:'working',waiting:false,screen:onTmux(queue)});
    host.press=input=>{if(input.kind==='open_async_question')host.screen=onTmux(choice);else if(input.enter)host.screen=onTmux([]);};
    await settle();
    const open=screen.getByRole('button',{name:'Answer questions'}) as HTMLButtonElement;
    expect(open.disabled).toBe(false);
    await act(async()=>{fireEvent.click(open);await vi.advanceTimersByTimeAsync(3400);});
    await advance(400);
    const question=screen.getByRole('region',{name:'Codex follow-up questions'});
    const answer=within(question).getByRole('button',{name:'Red'}) as HTMLButtonElement;
    expect(answer.disabled).toBe(false);
    expect(within(question).queryByRole('button',{name:'Show terminal'})).toBeNull();
    await act(async()=>{fireEvent.click(answer);await vi.advanceTimersByTimeAsync(3400);});
    const sent=calls('herdr_chat').map(args=>(args as {action:{kind:string;input?:object}}).action).filter(action=>action.kind==='input').map(action=>action.input);
    expect(sent).toEqual([{kind:'open_async_question',seen:queue.slice(0,3)},{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}]);
    expect(calls('herdr_agent_input')).toEqual([]);
  });
  it.each([{reportSession:'another-session'}, {duplicateReport:true}])('does not read a working pane for a mismatched or ambiguous question report',async report=>{
    herdr({agent:'codex',status:'working',screen:onTmux(dialogScreen('codex-question-notes')),...report});
    await settle();
    expect(calls('herdr_agent_screen')).toEqual([]);
    expect(pressed()).toEqual([]);
  });
  it('keeps an unrecognized dialog native without a terminal handoff and sends no key',async()=>{
    herdr({waiting:false,screen:dialogScreen('permissions-tabs')});
    await settle();
    expect(within(dialog()).getByRole('status').textContent).toBe('This dialog is not recognized yet. Waiting for a live update.');
    expect(within(dialog()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(pressed()).toEqual([]);
  });
  it('leaves a permission prompt to the approval card, which the companion\'s report names',async()=>{
    herdr({status:'blocked',summary:'Permission requested',requests:[request('11111111-1111-4111-8111-111111111111')],screen:dialogScreen('permission')});
    await settle();
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();expect(screen.getByRole('region',{name:'Pending approvals'})).toBeTruthy();
  });
  it('sends nothing when the pane no longer shows the dialog that was tapped',async()=>{
    const host=herdr({screen:modelScreen(5)});
    await settle();
    host.screen=dialogScreen('model-closed');
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Fable/}));await vi.advanceTimersByTimeAsync(3000);});
    expect(pressed()).toEqual([]);
  });
});

describe('what a blocked agent followed in Herdr waits for',()=>{
  const header=()=>screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
  it('is named in the header from the companion report, with how long it has waited, where Herdr says only Needs attention',async()=>{
    herdr({status:'blocked',summary:'Permission requested'});
    await mount();
    expect(header().textContent).toContain('Waiting for your approval · ');expect(header().textContent).not.toContain('Needs attention');
  });
  it('keeps Herdr\'s own word when no report names the wait, and for an agent that is not blocked',async()=>{
    herdr({status:'blocked',waiting:false});
    await mount();
    expect(header().textContent).toContain('Needs attention');
    cleanup();herdr({status:'idle',summary:'Permission requested'});
    await mount();
    expect(header().textContent).not.toContain('Waiting for your approval');
  });
});

describe('Claude Settings tabs of the agent followed in a Herdr pane',()=>{
  // Rendered once, before the harness fakes the timers the terminal emulator writes with.
  const tabs:Record<string,string[]>={};
  beforeAll(async()=>{for(const tab of ['status','config'])tabs[tab]=screenOf(await styledScreen(`claude-settings/claude-2.1.326-settings-${tab}.ansi`)).rows;});
  const sent=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string;input?:{kind:string;rows?:number;across?:boolean;seen?:string[]}}}).action).filter(action=>action.kind==='input').map(action=>action.input!);
  const settings=()=>screen.getByRole('region',{name:'Claude Settings'});
  it('moves one verified tab per key through a guard that advertises it, and never through Herdr\'s agent input',async()=>{
    const {status,config}=tabs;
    const host=herdr({guard:true,claudeSettingsTabs:true,screen:status});
    host.press=input=>{if(input.kind==='pick')host.screen=config;};
    await mount();await advance(3400);await advance(400);
    expect(calls('herdr_chat').some(args=>(args as {action:{kind:string}}).action.kind==='claude_settings_tabs_capability')).toBe(true);
    await act(async()=>{fireEvent.click(within(settings()).getByRole('button',{name:'Config'}));await vi.advanceTimersByTimeAsync(3400);});
    expect(sent()).toEqual([{kind:'pick',rows:1,enter:false,across:true,seen:status.map(row=>row.trimEnd())}]);
    expect(calls('herdr_agent_input')).toEqual([]);
  });
  it.each([['an older guard',{guard:true}],['a stock host',{guard:false}]])('offers no tab key on %s',async(_name,host)=>{
    herdr({...host,screen:tabs.status});
    await mount();await advance(3400);await advance(400);
    expect(within(settings()).getByRole<HTMLButtonElement>('button',{name:'Config'}).disabled).toBe(true);
    expect(sent()).toEqual([]);expect(calls('herdr_agent_input')).toEqual([]);
  });
});

describe('Claude rewind of the agent followed in a Herdr pane',()=>{
  const restore=dialogScreen('claude-2.1.354-rewind-restore-conversation');
  const sent=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string;input?:{kind:string;key?:string;seen?:string[]}}}).action).filter(action=>action.kind==='input').map(action=>action.input!);
  const card=()=>within(screen.getByRole('region',{name:'Choose how to restore'}));
  const press=async(name:string)=>act(async()=>{fireEvent.click(card().getByRole('button',{name}));await vi.advanceTimersByTimeAsync(3400);});
  it('confirms a restore through a guard that proves the screen, never through Herdr\'s agent input',async()=>{
    const host=herdr({guard:true,claudeRewind:true,screen:restore});
    host.press=input=>{if(input.kind==='claude_rewind')host.screen=dialogScreen('claude-input-empty').map(row=>row.trim()==='❯'?'❯ owned write marker':row);};
    await mount();await advance(3400);await advance(400);
    await press('Restore conversation');
    expect(sent()).toEqual([]);
    await press('Confirm restore conversation');
    expect(sent()).toEqual([{kind:'claude_rewind',key:'restore_conversation',seen:restore.map(row=>row.trimEnd()).slice(1)}]);
    expect(calls('herdr_agent_input')).toEqual([]);
  });
  it.each([['an older guard',{guard:true}],['a stock host',{guard:false}]])('keeps the chooser read-only on %s',async(_name,host)=>{
    herdr({...host,screen:restore});
    await mount();await advance(3400);await advance(400);
    expect(card().getByRole<HTMLButtonElement>('button',{name:'Restore conversation'}).disabled).toBe(true);
    expect(sent()).toEqual([]);expect(calls('herdr_agent_input')).toEqual([]);
  });
});

describe('the first prompt of a managed Herdr runtime that has not reported',()=>{
  const rule='─'.repeat(100),draft='Explain this repository',digest=createHash('sha256').update(draft).digest('hex');
  const editor={rows:['',rule,'❯ Try something',rule,'  ⏵⏵ auto mode on (shift+tab to cycle)'],ink:['','','  fffffffffffffff','','']};
  const fresh=(host:Partial<Host>={})=>herdr({guard:true,stream:true,session:undefined,messages:[],screen:editor,...host});
  const field=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
  const send=()=>screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'});
  const actions=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string;source?:object;input?:{kind:string}}}).action);
  const inputs=()=>actions().filter(action=>action.kind==='input');
  const kinds=()=>inputs().map(action=>action.input?.kind);
  const stored=(terminal='term-one',agent:'claude'|'codex'='claude')=>draftKey('ssh',agent,freshName({paneId:'w2E:pF',terminalId:terminal}));
  const codexEditor={rows:['','› Ask Codex to do anything','','  gpt-5.4 default · /owned'],ink:['','  fffffffffffffffffffffffff','','']};
  const expectFreshSource=(agent:'claude'|'codex')=>expect(inputs().every(action=>JSON.stringify(action.source)===JSON.stringify({agent,path:'',view:'fresh',inlineImages:false}))).toBe(true);
  const fill=async(text=draft)=>{fireEvent.change(field(),{target:{value:text}});await advance(0);};
  afterEach(()=>{for(const agent of ['claude','codex'] as const){for(const terminal of ['term-one','term-two'])clearDraft(stored(terminal,agent));clearDraft(draftKey('ssh',agent,SESSION));}});

  it('still offers the agent chooser from the options while the native editor waits for the first report',async()=>{
    fresh();
    await mount();await advance(3400);
    expect(field()).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));fireEvent.click(screen.getByRole('button',{name:'Choose another agent'}));await advance(0);
    expect(screen.getByRole('region',{name:'Live Herdr agents'})).toBeTruthy();
  });

  it('offers the native editor for the exact runtime and keeps its field, focus, caret and draft when the agent reports',async()=>{
    const host=fresh();
    await mount();await advance(3400);
    expect(actions().find(action=>action.kind==='prepare')?.source).toEqual({agent:'claude',path:'',view:'fresh',inlineImages:false});
    expect(screen.queryByText(/Waiting for Claude Code to start its live session/)).toBeNull();
    const box=field();
    fireEvent.change(box,{target:{value:'Keep this draft'}});box.focus();box.setSelectionRange(2,5);
    host.session=SESSION;host.messages=[{id:'a',role:'assistant',blocks:[{type:'text',text:'First answer'}]}];
    await advance(3400);await advance(3400);
    expect(screen.getByText('First answer')).toBeTruthy();
    expect(field()).toBe(box);expect(document.activeElement).toBe(box);
    expect(box.value).toBe('Keep this draft');expect([box.selectionStart,box.selectionEnd]).toEqual([2,5]);
    expect(kinds().filter(kind=>kind==='stage_prompt'||kind==='commit_prompt'||kind==='send')).toEqual([]);
  });

  it.each([['claude',editor],['codex',codexEditor]] as const)('sends the one first %s prompt once, keeps it through a reload, settles it from the reported conversation and takes the next one',async(agent,pane)=>{
    const host=fresh({agent,screen:pane});
    await mount();await advance(3400);
    await fill();
    fireEvent.click(send());await advance(500);
    expect(kinds()).toEqual(['stage_prompt','commit_prompt']);
    expectFreshSource(agent);
    expect(readDraft(stored('term-one',agent))?.streamReceipt).toMatchObject({phase:'accepted',sha256:digest});
    expect(field().value).toBe(draft);
    // A second attempt is refused, also after the view is rebuilt before any report exists.
    cleanup();flushDrafts();
    await mount();await advance(3400);
    expect(field().value).toBe(draft);expect(send().disabled).toBe(true);
    fireEvent.click(send());await advance(500);
    expect(kinds()).toEqual(['stage_prompt','commit_prompt']);
    // The same runtime reports the transcript holding exactly that prompt: the receipt follows its draft there and settles.
    host.waiting=false;host.session=SESSION;host.messages=[{id:'p',role:'user',promptSha256:digest,blocks:[{type:'text',text:draft}]}];
    await advance(3400);await advance(3400);await advance(3400);
        expect(readDraft(stored('term-one',agent))).toBeUndefined();
    expect(field().value).toBe('');
    expect(readDraft(draftKey('ssh',agent,SESSION))?.streamReceipt).toBeUndefined();
    expect(kinds()).toEqual(['stage_prompt','commit_prompt']);
    await fill('And a second one');
    expect(send().disabled).toBe(false);
    fireEvent.click(send());await advance(500);
    expect(inputs().at(-1)).toMatchObject({source:{view:'conversation'}});
    expect(kinds().length).toBeGreaterThan(2);
  });

  it('takes the draft typed before a report that came while the view was closed into that conversation, unsent (#5591)',async()=>{
    const host=fresh();
    await mount();await advance(3400);
    await fill();
    cleanup();flushDrafts();
    host.waiting=false;host.session=SESSION;host.messages=[{id:'a',role:'assistant',blocks:[{type:'text',text:'First answer'}]}];
    await mount();await advance(3400);await advance(3400);
    expect(field().value).toBe(draft);
    expect(readDraft(stored())).toBeUndefined();
    expect(readDraft(draftKey('ssh','claude',SESSION))?.text).toBe(draft);
    expect(kinds()).toEqual([]);
  });

  it.each([['closed','in its conversation',true,false],['closed','away from a replaced process',false,false],['open','in its conversation',true,true],['open','away from a replaced process',false,true]] as const)('holds a first prompt whose report arrived while the app was %s %s',async(_,__,same,open)=>{
    const host=fresh();
    await mount();await advance(3400);
    await fill();
    fireEvent.click(send());await advance(500);
    if(!open){cleanup();flushDrafts();}
    host.session=SESSION;host.waiting=false;if(!same)host.runtime='d'.repeat(64);
    if(!open)await mount();
    await advance(3400);await advance(3400);
    const reported=draftKey('ssh','claude',SESSION);
    expect(readDraft(same?reported:stored())?.streamReceipt).toMatchObject({phase:'accepted',sha256:digest});
    expect(readDraft(same?stored():reported)).toBeUndefined();
    expect(field().value).toBe(same?draft:'');
    if(!same)return;
    expect(send().disabled).toBe(true);
    host.messages=[{id:'p',role:'user',promptSha256:digest,blocks:[{type:'text',text:draft}]}];
    await advance(3400);await advance(3400);
    expect(field().value).toBe('');expect(readDraft(reported)).toBeUndefined();
    expect(kinds()).toEqual(['stage_prompt','commit_prompt']);
  });

  it('says the process already took its first prompt and keeps the draft, when another display sent it',async()=>{
    fresh({spent:true});
    await mount();await advance(3400);
    await fill('A second first prompt');
    fireEvent.click(send());await advance(500);
    expect(screen.getByText(/already took a first prompt/)).toBeTruthy();
    expect(field().value).toBe('A second first prompt');expect(send().disabled).toBe(true);
    expect(kinds()).toEqual(['stage_prompt']);
  });

  it('keeps the proof while the one-owner guard answers busy to a background read during a staged send',async()=>{
    const host=fresh();
    await mount();await advance(3400);
    await fill();
    let release=()=>{};
    host.gate=new Promise<void>(resolve=>{release=resolve;});
    const before=field();
    fireEvent.click(send());await advance(0);
    host.busy=true;
    await advance(6500);
    expect(calls('herdr_chat').some(args=>(args as {action:{kind:string}}).action.kind==='observe')).toBe(true);
    expect(field()).toBe(before);expect(field().value).toBe(draft);
    expect(kinds()).toEqual(['stage_prompt']);
    host.busy=false;release();await advance(500);
    expect(kinds()).toEqual(['stage_prompt','commit_prompt']);
    expect(actions().filter(action=>action.kind==='prepare')).toHaveLength(1);
  });

  it('keeps the editor, focus, caret and draft while the tree read fails, holding Send until the runtime is read again',async()=>{
    fresh();
    await mount();await advance(3400);
    const box=field();
    fireEvent.change(box,{target:{value:'Keep this draft'}});box.focus();box.setSelectionRange(2,5);await advance(0);
    const host=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{if(command==='herdr_tree')throw new Error('Tree read unavailable');return host(command,args);});
    await advance(3400);
    expect(field()).toBe(box);expect(document.activeElement).toBe(box);
    expect(box.value).toBe('Keep this draft');expect([box.selectionStart,box.selectionEnd]).toEqual([2,5]);
    expect(send().disabled).toBe(true);
    vi.mocked(invoke).mockImplementation(host);
    await advance(3400);
    expect(field()).toBe(box);expect(document.activeElement).toBe(box);
    expect(send().disabled).toBe(false);
    expect(inputs()).toEqual([]);
  });

  it('keeps the editor that was carried into the reported conversation while the tree read fails',async()=>{
    const reported=fresh();
    await mount();await advance(3400);
    const box=field();
    fireEvent.change(box,{target:{value:'Keep this draft'}});box.focus();
    reported.session=SESSION;reported.waiting=false;
    await advance(3400);await advance(3400);
    expect(field()).toBe(box);
    const host=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{if(command==='herdr_tree')throw new Error('Tree read unavailable');return host(command,args);});
    await advance(3400);
    expect(field()).toBe(box);
    vi.mocked(invoke).mockImplementation(host);
    await advance(3400);
    expect(field()).toBe(box);expect(document.activeElement).toBe(box);
  });

  it('gives a replaced runtime its own empty editor and never sends the earlier draft to it',async()=>{
    const host=fresh();
    await mount();await advance(3400);
    await fill('For the first runtime');
    host.terminal='term-two';
    await advance(6500);
    expect(field().value).toBe('');
    expect(readDraft(stored())?.text).toBe('For the first runtime');
    expect(kinds()).toEqual([]);
  });

  it.each([['claude','claude-2.1.326-firstrun-trust-hooks',editor],['codex','codex-0.174.0-trust',codexEditor]] as const)('takes the first %s prompt natively once its startup trust dialog closes, still before any report',async(agent,dialog,pane)=>{
    const host=fresh({agent,screen:dialogScreen(dialog)});
    await mount();await advance(3400);await advance(400);
    expect(screen.getByRole('region',{name:'Dialog in the terminal'})).toBeTruthy();
    expect(kinds()).toEqual([]);
    host.screen=pane;
    await advance(3400);await advance(3400);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    await fill();
    fireEvent.click(send());await advance(500);
    expect(kinds()).toEqual(['stage_prompt','commit_prompt']);
    expectFreshSource(agent);
    expect(calls('agent_herdr_conversation')).toEqual([]);expect(calls('herdr_agent_input')).toEqual([]);
  });

  it('keeps the full draft read-only with a reason when the running guard cannot stream a prompt',async()=>{
    fresh({stream:false});
    await mount();await advance(3400);
    await fill();
    expect(screen.getByText(/guard cannot take a first prompt yet/)).toBeTruthy();
    expect(send().disabled).toBe(true);fireEvent.click(send());await advance(500);
    expect(kinds()).toEqual([]);expect(field().value).toBe(draft);
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
});

describe('a Gemini CLI conversation in a Herdr pane',()=>{
  const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310';
  const report={sessionId:SESSION,agent:'Gemini CLI',project:'/work',state:'done',updatedAt:'2026-12-28T10:00:00Z',summary:'Turn finished',paneId:'herdr:owned:w2E:pF',eventCount:3};
  /** Herdr reports no session for the Gemini CLI of the focused pane, and lists no agent there when `listed` is false (Node 24 or newer); the companion's own report names that pane. */
  function gemini(last:Record<string,unknown>={},listed=true) {
    const state={reports:[{...report,...last}] as unknown[]};
    vi.mocked(invoke).mockImplementation(async(command)=>{
      if(command==='multiplexer_sessions')return [{name:'owned'}];
      if(command==='herdr_tree')return {...herdrNavigationTree,agents:listed?[{...herdrNavigationTree.agents[0],agent:'gemini',agent_status:'idle'}]:[]};
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:state.reports};
      if(command==='agent_reported_history_reference')return {schemaVersion:1,sessionId:SESSION,status:'available',reference,reportedAt:report.updatedAt,paneId:report.paneId};
      if(command==='agent_reported_conversation')return {schemaVersion:1,agent:'gemini',view:'active_branch',messages:[{id:'a',role:'assistant',blocks:[{type:'text',text:'From Gemini'}]}],nextOffset:0,hasMore:false};
      if(command==='herdr_agent_screen')return [];
      if(command==='herdr_agent_input')return undefined;
      throw new Error(`Unexpected ${command}`);
    });
    return state;
  }

  it.each([true,false])('is followed by its pane report and sends through the pane-checked commands, never the guard (Herdr lists it: %s)',async listed=>{
    gemini({},listed);
    await mount();await advance(400);
    expect(screen.getByText('From Gemini')).toBeTruthy();
    expect(calls('agent_herdr_conversation')).toEqual([]);
    fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Run the tests'}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await vi.advanceTimersByTimeAsync(0);});
    expect(calls('herdr_agent_input')).toEqual([{sessionId:'ssh',target:{herdrSession:'owned',pane:'w2E:pF',terminal:'term-one',agent:'gemini',agentSessionId:SESSION},input:{kind:'send',text:'Run the tests'}}]);
    expect(calls('herdr_chat').map(args=>(args as {action:{kind:string}}).action.kind).filter(kind=>kind!=='observe')).toEqual([]);
  });

  it.each([{summary:'Session ended'},{processGone:true},{paneId:'herdr:owned:w2E:pG'}])('is not followed once its report no longer stands in the pane (%o)',async last=>{
    gemini(last);
    await mount();await advance(6000);
    expect(screen.queryByText('From Gemini')).toBeNull();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(calls('agent_reported_history_reference')).toEqual([]);
  });

  it('opens its rewind list from the options: a paste, then Enter as its own key',async()=>{
    gemini();
    const answer=vi.mocked(invoke).getMockImplementation()!;
    let shows='gemini-0.72.0-input-placeholder';
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='herdr_agent_screen')return dialogScreen(shows);
      if(command==='herdr_agent_input')shows=(args as {input:{kind:string}}).input.kind==='insert'?'gemini-0.72.0-rewind-command':'gemini-0.72.0-rewind';
      return answer(command,args);
    });
    await mount();await advance(3000);
    fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Rewind to an earlier message'}));await vi.advanceTimersByTimeAsync(5000);});
    expect(calls('herdr_agent_input').map(args=>withoutSeen((args as {input:object}).input))).toEqual([{kind:'insert',text:'/rewind'},{kind:'pick',rows:0,enter:true}]);
    expect(screen.getByRole('region',{name:'Dialog in the terminal'})).toBeTruthy();
  });

  it('is dropped when a newer report takes over the pane',async()=>{
    const state=gemini();
    await mount();await advance(400);
    expect(screen.getByText('From Gemini')).toBeTruthy();
    state.reports=[{...report,sessionId:'00000002-0000-4000-8000-000000000000',agent:'Claude Code',updatedAt:'2026-12-28T11:00:00Z'},report];
    await advance(6000);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  });
});
