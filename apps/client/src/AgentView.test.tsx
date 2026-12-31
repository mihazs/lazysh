// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import AgentView from './AgentView';
import {storedImages} from './agentImagePreferences';
import {chatFollowAccess as access} from './test/chatFollowAccess';
import {tmuxChatMode,tmuxChatReply,tmuxChatSnapshot} from './test/tmuxChat';
import {herdrNavigationTree} from './test/herdrNavigation';
import {herdrBound,herdrChatReply,herdrPrepared,herdrTarget} from './test/herdrChat';
import {dialogScreen,fakeTerminal,modelScreen,onTmux} from './test/agentDialogScreens';
import {opencodeDatabase,opencodeDiscovery,opencodePage,opencodeSession,opencodeToolPage,opencodeToolSession} from './test/opencodeRecorded';
import {copilotRecords,droidRecords,kimiRecords,qwenRecords} from './test/recordsOnlyRecorded';
import clinePage from './test/cline-3.0.77-conversation.json';
import copilotGoals from '../../agent/tests/fixtures/copilot-goal-projection.json';
import kimiCodeTools from '../../agent/tests/fixtures/kimi-code-tools.projected.json';
import recordedGoals from '../../agent/tests/fixtures/goals/projection.json';
import {openFolds} from './test/openFolds';
import {saveName} from './agentSessionNames';
import {clearDraft,draftKey,flushDrafts,paneDraftKey,readDraft,saveDraft} from './agentDrafts';
import {attachmentFile} from './test/attachmentData';
import {recordedCodexQuestionsPage} from '../e2e/fixtures/interactionPages';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

// The companion's opaque references: the host path of a conversation never reaches the app.
const reference='4e0da3cb-f6d1-468c-89fb-52d2602bd310',nextReference='d11c8bad-7765-4f9d-a719-0f4a47b0b112';
const row=(agent:string,paneId:string|null,state='working')=>({sessionId:`${agent}-session`,agent,project:'/work',state,updatedAt:new Date().toISOString(),summary:'Working',paneId,eventCount:3});
// Each turn starts 72 s before its answer and does one command, one edit and one failed tool call.
const turn=(prompt:string,answer:string,start=Date.now()-72_000)=>[
  {id:`${prompt}-prompt`,role:'user',timestamp:new Date(start).toISOString(),blocks:[{type:'text',text:prompt}]},
  {id:`${prompt}-tool`,role:'assistant',blocks:[{type:'tool_use',id:'a',name:'Bash',text:'ls'},{type:'tool_use',id:'b',name:'Edit',text:'README.md'},{type:'tool_use',id:'c',name:'WebFetch',text:'https://example.invalid'}]},
  {id:`${prompt}-result`,role:'tool',blocks:[{type:'tool_result',id:'a',text:'README.md'},{type:'tool_result',id:'c',isError:true,text:'offline'}]},
  {id:`${prompt}-answer`,role:'assistant',timestamp:new Date(start+72_000).toISOString(),blocks:[{type:'text',text:answer}]},
];
const page=(agent:string,messages:unknown[])=>({schemaVersion:1,agent,view:'active_branch',messages,nextOffset:0,hasMore:false});
/** What the companion answers to the model picker's commands; by default one too old to know them, so the `/model` fallback applies. */
let modelHost:(command:'agent_models_list'|'agent_models_set',args:unknown)=>unknown=()=>{throw new Error("error: unrecognized subcommand 'models'");};
function host(agent:string,rows:unknown[],history:'available'|'missing'|('available'|'missing')[],pages:unknown[][]) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='tmux_chat')return tmuxChatReply(command,args);
    if(command==='agent_models_list' || command==='agent_models_set')return modelHost(command,args);
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:rows};
    if(command==='agent_reported_history_reference'){const id=(args as {agentSessionId:string}).agentSessionId;return (Array.isArray(history)?history.length>1?history.shift():history[0]:history)==='available'?{schemaVersion:1,sessionId:id,status:'available',reference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'}:{schemaVersion:1,sessionId:id,status:'missing'};}
    if(command==='agent_reported_conversation')return page(agent,pages.length>1?pages.shift()!:pages[0]);
    throw new Error(`Unexpected ${command}`);
  });
}
/** A pane whose agent's records the host finds by session id (OpenCode's database, a records-only adapter's files) and reads as the pages given, the last one repeated. */
function discoveryHost(rows:unknown[],discovered:unknown,pages:unknown[]) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='tmux_chat')return tmuxChatReply(command,args);
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:rows};
    if(command==='agent_transcripts')return discovered;
    if(command==='agent_transcript')return pages.length>1?pages.shift():pages[0];
    if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
    throw new Error(`Unexpected ${command}`);
  });
}
const options=()=>{const button=screen.getByRole('button',{name:'Agent view options'});if(button.getAttribute('aria-expanded')!=='true')fireEvent.click(button);return screen.getByRole('group',{name:'Agent view options'});};
const calls=(name:string)=>vi.mocked(invoke).mock.calls.filter(([command])=>command===name).map(([,args])=>args);
/** Every read of a conversation, by reference or by path. */
/** The one agent the view looked up the history of: every other report is left unread. */
const expectOnlyClaudeRead=()=>expect(new Set(calls('agent_reported_history_reference').map(args=>JSON.stringify(args)))).toEqual(new Set([JSON.stringify({sessionId:'ssh',agentSessionId:'Claude Code-session'})]));
const transcriptReads=()=>[...calls('agent_reported_conversation'),...calls('agent_transcript')];
/** The guarded Herdr terminal's chat replies, with its destination read as `guard()`. */
const guardedHerdrChat=async(args:unknown,guard:()=>unknown)=>{
  const reply=await herdrChatReply('herdr_chat',args) as {kind:string};
  return reply.kind==='prepared'?{...herdrPrepared,destination:guard()}:reply.kind==='bound'?{...herdrBound,destination:guard()}:reply;
};
const advance=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});};
/** The tmux pane the hook reports tie to a conversation, mounted and settled. */
const mountTmux=async(tmuxSession?:string,onOpenTerminal?:Parameters<typeof AgentView>[0]['onOpenTerminal'])=>{render(<AgentView sessionId="ssh" shown tmux tmuxSession={tmuxSession} terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}} onOpenTerminal={onOpenTerminal}/>);await advance(0);};
beforeEach(()=>{localStorage.clear();vi.useFakeTimers();vi.mocked(invoke).mockReset();modelHost=()=>{throw new Error("error: unrecognized subcommand 'models'");};access();Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});});
afterEach(()=>{cleanup();vi.useRealTimers();});

describe.each([['Claude Code','claude'],['Codex','codex']] as const)('%s pane',(label,agent)=>{
  it('binds from the hook report of this pane and follows new turns typed in the terminal',async()=>{
    host(agent,[row('Other',null),row(label,'%3')],'available',[turn('First prompt','First answer'),[...turn('First prompt','First answer'),...turn('Typed in the terminal','Second answer')]]);
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    const header=screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
    // One compact row: agent, folder, state. A report is not a live reading, so that stays in the state's tooltip.
    expect(within(header).getByText(`${label} · work`)).toBeTruthy();expect(within(header).getByText('Working').getAttribute('title')).toBe('Last reported: Working');
    const sessions=within(options()).getByRole('button',{name:'Last-reported agent sessions'});
    expect(sessions.getAttribute('aria-expanded')).toBe('false');fireEvent.click(sessions);
    expect(screen.getByRole('region',{name:'Last-reported agent sessions'})).toBeTruthy();fireEvent.click(options().querySelector('button')!);
    // Claude Code previews of attached images are on by default; Codex waits for the switch.
    expect(calls('agent_reported_conversation')).toEqual([{sessionId:'ssh',agent,reference,...(agent==='claude'?{inlineImages:true}:{allowLargeHistory:true})}]);
    const turns=screen.getAllByRole('region',{name:'Turn'});
    expect(turns).toHaveLength(1);
    // Prompt and answer are bubbles named by role, without the recorded reader's role headings or follow controls.
    expect(within(within(turns[0]).getByRole('article',{name:'user'})).getByText('First prompt')).toBeTruthy();
    expect(within(within(turns[0]).getAllByRole('article',{name:'assistant'}).at(-1)!).getByText('First answer')).toBeTruthy();
    expect(screen.queryByRole('heading',{name:'user'})).toBeNull();expect(screen.queryByRole('checkbox')).toBeNull();
    // Tool work folds into one activity row that says what the agent did and how long the turn took.
    const activity=turns[0].querySelector('details.agent-turn-activity')!;
    expect(activity.hasAttribute('open')).toBe(false);expect(activity.querySelector('summary')!.textContent).toBe('Ran 1 command · Made 1 edit · Used 1 other tool · 1 failed · 1:12');
    expect(screen.queryByLabelText('Transcript path')).toBeNull();
    // A persisted report does not establish a currently running turn.
    expect(within(header).queryByTitle('Time since this turn started')).toBeNull();
    // The composer is always there, one line, and bound to this pane without a confirmation step.
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'}).getAttribute('rows')).toBe('1');
    expect(screen.queryByRole('button',{name:'Choose terminal destination'})).toBeNull();expect(screen.queryByRole('button',{name:'Confirm this destination'})).toBeNull();
    expect(calls('tmux_chat').map(args=>(args as {action:{kind:string}}).action.kind)).toContain('bind');
    await advance(2000);
    expect(screen.getAllByRole('region',{name:'Turn'})).toHaveLength(2);
    expect(screen.getByText('Typed in the terminal')).toBeTruthy();expect(screen.getByText('Second answer')).toBeTruthy();
    // Binding is not sending: no input reaches the terminal until the person sends.
    expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
  });
});

it('preserves the live Agent view composer beside recorded Codex questions of unknown live status',async()=>{
  host('codex',[row('Codex','%3')],'available',[[{id:'prompt',role:'user',blocks:[{type:'text',text:'Initial prompt'}]},...recordedCodexQuestionsPage.messages]]);
  const showTerminal=vi.fn();
  render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={showTerminal}/>);
  await advance(0);
  const card=screen.getByRole('region',{name:'Recorded follow-up questions'});
  expect(within(card).getAllByRole('group',{name:'Which color?'})).toHaveLength(2);
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
  expect(within(card).queryByRole('button')).toBeNull();
  expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
  expect(showTerminal).not.toHaveBeenCalled();
});

describe.each<'claude'|'codex'>(['claude','codex'])('%s conversation reference',agent=>{
  const label=agent==='claude'?'Claude Code':'Codex';
  it('is the only handle on the conversation: no host path is received or sent, and the live watch names it too',async()=>{
    host(agent,[row(label,'%3')],'available',[turn('First prompt','First answer')]);
    await mountTmux();
    expect(screen.getByText('First answer')).toBeTruthy();
    const names=new Set(vi.mocked(invoke).mock.calls.map(([command])=>command));
    // The path-bearing commands are the manual picker's: the Agent view never calls them for a bound conversation.
    expect(names.has('agent_reported_history')).toBe(false);expect(names.has('agent_transcript')).toBe(false);
    expect(calls('agent_reported_history_reference')[0]).toEqual({sessionId:'ssh',agentSessionId:`${label}-session`});
    expect(calls('agent_reported_conversation').every(args=>(args as {reference:string}).reference===reference && !('path' in (args as object)))).toBe(true);
    // Nothing the view sent anywhere names a transcript file.
    expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toMatch(/\.jsonl|transcript/i);
  });

  it.each([
    ['a path instead of a reference',{path:'/private/conversation.jsonl'}],
    ['a path next to the reference',{reference,path:'/private/conversation.jsonl'}],
    ['a reference that is a path',{reference:'/private/conversation.jsonl'}],
    ['an altered reference',{reference:reference.toUpperCase()}],
  ])('refuses a lookup reply with %s and reads nothing',async(_description,fields)=>{
    host(agent,[row(label,'%3')],'missing',[turn('First prompt','First answer')]);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_history_reference'
      ? Promise.resolve({schemaVersion:1,sessionId:`${label}-session`,status:'available',reportedAt:'2026-11-09T10:00:00Z',paneId:'%3',...fields}) : fallback(command,args,options));
    await mountTmux();
    expect(transcriptReads()).toEqual([]);
    expect(screen.getByText(new RegExp(`^The last ${label} report names this pane, but its conversation is unavailable`))).toBeTruthy();
  });
});

describe('bound rmux native ordinary prompts',()=>{
  const labels={backend:'rmux' as const,hostLabel:'host',terminalLabel:'work'};
  const mount=async(agent:'claude'|'codex',rows:unknown[],program:string=agent,drawn?:string[])=>{
    host(agent,rows,'available',[turn('First prompt','First answer')]);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command,args,options)=>command==='tmux_chat' && (args as {action:{kind:string}}).action.kind==='snapshot'
      ? Promise.resolve({...tmuxChatSnapshot,paneCommand:program}) : fallback(command,args,options));
    render(<AgentView sessionId="ssh" shown tmux={false} paneServer="rmux:lab" terminalInput={labels} terminal={drawn && fakeTerminal(onTmux(drawn)).terminal} onShowTerminal={()=>{}}/>);
    await advance(0);
  };
  const input=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;input?:object}}).action).filter(action=>action.kind==='input').map(action=>action.input);
  it.each([['Claude Code','claude','owned Unicode 界'],['Codex','codex','owned 界\n'.repeat(700)]] as const)('sends a %s prompt using the exact labelled receipt, without advertising other controls',async(label,agent,prompt)=>{
    await mount(agent,[{...row(label,'%3','done'),paneServer:'rmux:lab'},{...row('Other','%3'),paneServer:'rmux:other'},{...row('Other','%3'),sessionId:'unscoped'}]);
    expect(screen.getByText('First answer')).toBeTruthy();
    expect(calls('agent_reported_history_reference')).toEqual(expect.arrayContaining([{sessionId:'ssh',agentSessionId:`${label}-session`} ]));
    fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:prompt}});await advance(0);
    fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await advance(0);
    expect(input()).toEqual([{kind:agent==='codex'?'send_long':'send',text:prompt}]);
    expect(screen.queryByRole('button',{name:'Stage in terminal'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Stop the agent'})).toBeNull();
  });
  it.each([undefined,'rmux:other','tmux:lab'])('does not bind a report with server %s',async(paneServer)=>{
    await mount('claude',[{...row('Claude Code','%3'),paneServer}]);
    expect(calls('agent_reported_history_reference')).toEqual([]);
    expect(input()).toEqual([]);
    expect(screen.queryByRole('button',{name:'Send to the agent'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
  it('does not bind a reported conversation when its current program is different',async()=>{
    await mount('claude',[{...row('Claude Code','%3'),paneServer:'rmux:lab'}],'codex');
    expect(calls('tmux_chat').map(args=>(args as {action:{kind:string}}).action.kind)).not.toContain('bind');
    expect(input()).toEqual([]);
    expect(screen.queryByRole('button',{name:'Stage in terminal'})).toBeNull();
  });
  it.each([
    ['codex-0.175.0-async-queued','Answer questions','open_async_question'],
    ['codex-0.175.0-async-choice','Skip question','skip_async_question'],
  ])('answers a Codex follow-up question on the bound display (%s)',async(screenName,action,kind)=>{
    await mount('codex',[{...row('Codex','%3'),paneServer:'rmux:lab'}],'codex',dialogScreen(screenName));
    await advance(500);
    fireEvent.click(screen.getByRole('button',{name:action}));await advance(0);
    expect(input()).toEqual([expect.objectContaining({kind,seen:expect.arrayContaining(['• Queued follow-up inputs'])})]);
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
  it.each(['codex-0.175.0-blocking-choices','codex-0.175.0-blocking-empty'])('sends no key for another Codex dialog on rmux (%s)',async screenName=>{
    await mount('codex',[{...row('Codex','%3'),paneServer:'rmux:lab'}],'codex',dialogScreen(screenName));
    await advance(500);
    for(const button of screen.queryAllByRole('button')) if(!/reconnect/i.test(button.textContent??'')) fireEvent.click(button);
    await advance(0);
    expect(input()).toEqual([]);
  });
  it('holds ordinary Send during an unsupported question even when the report is otherwise bound',async()=>{
    await mount('codex',[{...row('Codex','%3','needs_attention'),paneServer:'rmux:lab',waiting:'question'}]);
    expect(screen.getByText(/This rmux connection cannot safely answer this request yet/)).toBeTruthy();
    const draft=screen.getByRole('textbox',{name:'Draft for this terminal'});
    fireEvent.change(draft,{target:{value:'keep my draft'}});await advance(0);
    expect((screen.getByRole('button',{name:'Send to the agent'}) as HTMLButtonElement).disabled).toBe(true);
    expect(input()).toEqual([]);
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
});

// The host reports each agent's pane (`zellij:<session>:<pane>`, `lazysh:<id>`) and its history for that same pane.
function reportsHost(rows:ReturnType<typeof row>[]) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:rows};
    if(command==='agent_reported_history_reference'){const id=(args as {agentSessionId:string}).agentSessionId;return {schemaVersion:1,sessionId:id,status:'available',reference,reportedAt:'2026-11-09T10:00:00Z',paneId:rows.find(item=>item.sessionId===id)?.paneId};}
    if(command==='agent_reported_conversation')return page('claude',turn('Explain the build','The build uses Vite.'));
    if(command==='zellij_agent_input')return null;
    if(command==='agent_models_list' || command==='agent_models_set')return modelHost(command,args);
    throw new Error(`Unexpected ${command}`);
  });
}
it.each([false,true])('keeps the initial prompt through ambiguous binding and existing draft = %s',async(existing)=>{
  const id='d5b82ad4bd5dc0c20a1f021cc25288b1';
  const own=row('Claude Code',`lazysh:${id}`);
  const rows=[row('Codex','lazysh:other'),own,{...own,sessionId:'duplicate'}];
  reportsHost(rows);
  const launchDraft={text:'Keep my initial prompt'};
  if(existing)saveDraft(draftKey('ssh','claude',own.sessionId),{text:'Existing conversation draft'});
  render(<AgentView sessionId="ssh" shown tmux={false} launchedTerminal={id} launchDraft={launchDraft} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByRole('textbox',{name:'Unsent initial prompt'})).toHaveProperty('value',launchDraft.text);
  expect(calls('agent_reported_history_reference')).toEqual([]);
  rows.pop();
  await advance(5000);
  const composer=screen.getByRole('textbox',{name:'Draft for this terminal'});
  expect(composer).toHaveProperty('value',existing?'Existing conversation draft':'Keep my initial prompt');
  if(existing){
    fireEvent.change(composer,{target:{value:''}});
    await advance(5000);
    expect(screen.getByRole('textbox',{name:'Unsent initial prompt'})).toHaveProperty('value','Keep my initial prompt');
    expect(composer).toHaveProperty('value','');
  }else expect(screen.queryByRole('textbox',{name:'Unsent initial prompt'})).toBeNull();
  expect(screen.getByRole('button',{name:'Send to the agent'})).toHaveProperty('disabled',true);
  expectOnlyClaudeRead();
  expect(calls('write_stdin')).toEqual([]);
  expect(calls('local_write')).toEqual([]);
});

describe('a Zellij session',()=>{
  const labels={backend:'zellij' as const,hostLabel:'host',terminalLabel:'work'};
  const send=async(text:string)=>{
    fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:text}});await advance(0);
    fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await advance(0);
  };

  it('binds the one agent that reports a pane of this session and sends to that pane, never to tmux',async()=>{
    reportsHost([row('Claude Code','zellij:work:7'),{...row('Codex','zellij:other:2'),sessionId:'elsewhere'},{...row('Other',null),sessionId:'ended'}]);
    render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={labels} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(screen.getByText('The build uses Vite.')).toBeTruthy();
    // Only the agent that reports this session's pane is read; the other session's agent and the ended one are not.
    expectOnlyClaudeRead();
    await send('Run the tests');
    expect(calls('zellij_agent_input')).toEqual([{sessionId:'ssh',target:{zellijSession:'work',pane:7,agent:'claude'},input:{kind:'send',text:'Run the tests'}}]);
    expect(calls('tmux_chat')).toEqual([]);
  });

  it('lists the models of the bound Zellij pane and switches one through the companion, not by typing into the pane',async()=>{
    reportsHost([row('Claude Code','zellij:work:7','done')]);
    sessionPage({model:'claude-opus-4-7',effort:'high'});
    modelHost=command=>command==='agent_models_list'
      ?{schemaVersion:1,agent:'claude',models:[{id:'claude-sonnet-4-6',name:'Sonnet 4.6',section:'main',efforts:[{id:'high'}]}],capability:{version:1,canModel:true,canEffort:true,midTurn:'refuse',mechanism:'tmuxModelDialog'}}
      :{schemaVersion:1,result:'applied',observed:{model:'claude-sonnet-4-6',effort:'high'}};
    render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={labels} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'claude',paneId:'zellij:work:7',agentSessionId:'Claude Code-session'}]);
    fireEvent.click(screen.getByRole('button',{name:'Model Opus 4.7, effort high. Change'}));await advance(0);
    fireEvent.click(within(screen.getByRole('dialog',{name:'Model and effort'})).getByRole('option',{name:/Sonnet 4.6/}));await advance(0);
    expect(calls('agent_models_set')).toEqual([{sessionId:'ssh',agent:'claude',paneId:'zellij:work:7',agentSessionId:'Claude Code-session',model:'claude-sonnet-4-6',effort:undefined}]);
    expect(calls('zellij_agent_input')).toEqual([]);
  });

  it('lists the agents of the session when several run in it, and sends to the pane of the one picked',async()=>{
    reportsHost([row('Claude Code','zellij:work:7'),{...row('Claude Code','zellij:work:9'),sessionId:'second'}]);
    render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={labels} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(transcriptReads()).toEqual([]);
    fireEvent.click(within(screen.getByRole('region',{name:'Last-reported agent sessions'})).getAllByRole('button')[1]);await advance(0);
    expect(screen.getByText('The build uses Vite.')).toBeTruthy();
    await send('Which one?');
    expect(calls('zellij_agent_input')).toEqual([{sessionId:'ssh',target:{zellijSession:'work',pane:9,agent:'claude'},input:{kind:'send',text:'Which one?'}}]);
  });

  it('gives no input to a conversation whose pane another report claims, nor to one of another Zellij session',async()=>{
    reportsHost([row('Claude Code','zellij:work:7'),{...row('Claude Code','zellij:work:7'),sessionId:'restarted'},{...row('Codex','zellij:other:2'),sessionId:'elsewhere'}]);
    render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={labels} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(transcriptReads()).toEqual([]);
    fireEvent.click(within(screen.getByRole('region',{name:'Last-reported agent sessions'})).getAllByRole('button').find(button=>/Codex/.test(button.textContent!))!);await advance(0);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(calls('zellij_agent_input')).toEqual([]);
  });
});

/** A tmux pane whose Claude conversation is `messages`; returns the conversation flow. */
async function openConversation(messages:unknown[]) {
  host('claude',[row('Claude Code','%3')],'available',[messages]);
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  return screen.getByRole('region',{name:'Conversation messages'});
}

it('keeps Markdown image previews and unavailable image descriptions inside Agent view',async()=>{
  const pixel='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const conversation=await openConversation([
    {id:'image-prompt',role:'user',blocks:[{type:'text',text:'Show the diagrams'}]},
    {id:'image-answer',role:'assistant',blocks:[
      {type:'thinking',text:'![Reasoning diagram](/owned/reasoning.png)'},
      {type:'text',text:`![Inline dot](${pixel}) ![Remote diagram](https://example.invalid/diagram.png) ![Local diagram](/owned/local.png)`},
      {type:'tool_use',name:'ExitPlanMode',id:'plan-image',text:'Plan',card:{kind:'proposed_plan',text:'![Plan diagram](https://example.invalid/plan.png)'}},
      {type:'text',text:'![Error diagram](/owned/error.png)',card:{kind:'error',cause:'unknown'}},
    ]},
  ]);
  const thinking=conversation.querySelector<HTMLDetailsElement>('.agent-thinking')!;
  thinking.open=true;
  await openFolds(conversation);
  expect(conversation.textContent).not.toMatch(/image — view in terminal/i);
  const scope=within(conversation);
  expect(scope.getAllByRole('img').map(image=>image.getAttribute('src'))).toEqual([pixel]);
  for(const description of ['Remote diagram','Local diagram','Plan diagram','Error diagram','Reasoning diagram']){
    expect(scope.getByText(description)).toBeTruthy();
  }
  const buttons=scope.getAllByRole('button',{name:'Open image in browser'});
  expect(buttons).toHaveLength(2);
  expect(calls('open_web_url')).toEqual([]);
  const remote=scope.getByText('Remote diagram').closest<HTMLElement>('.chat-remote-image')!;
  fireEvent.click(within(remote).getByRole('button',{name:'Open image in browser'}));
  expect(scope.getByRole('region',{name:'Open this address?'}).textContent).toContain('https://example.invalid/diagram.png');
  expect(calls('open_web_url')).toEqual([]);
});

/** The conversation page of the mocked host with the session metadata (model and effort) the agent itself reports. */
const sessionPage=(session:unknown)=>{const base=vi.mocked(invoke).getMockImplementation()!;vi.mocked(invoke).mockImplementation(async(command,args)=>{const reply=await base(command,args);return command==='agent_reported_conversation'?{...(reply as object),session}:reply;});};

describe('Model picker on the chip',()=>{
  const catalog={schemaVersion:1,agent:'claude',models:[
    {id:'claude-opus-4-7',name:'Opus 4.7',description:'Opus',section:'main',defaultEffort:'high',efforts:[{id:'low'},{id:'high'},{id:'max'}]},
    {id:'claude-sonnet-4-6',name:'Sonnet 4.6',description:'Sonnet',section:'main',defaultEffort:'high',efforts:[{id:'low'},{id:'medium'},{id:'high'},{id:'max'}]}],
    capability:{version:1,canModel:true,canEffort:true,midTurn:'refuse',mechanism:'tmuxModelDialog'},actions:{listModels:true,setModel:true,setEffort:true}};
  const mount=()=>render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);

  it('does not take what the host types into the pane during a switch for the draft',async()=>{
    host('claude',[row('Claude Code','%3','done')],'available',[turn('First prompt','First answer')]);
    sessionPage({model:'claude-opus-4-7',effort:'high'});
    let answer!:(outcome:unknown)=>void;
    modelHost=command=>command==='agent_models_list'?catalog:new Promise(resolve=>{answer=resolve;});
    const box=(text:string)=>['─'.repeat(100),`❯ ${text}`,'─'.repeat(100),'  ⏵⏵ auto mode on (shift+tab to cycle)'];
    const pane=await mountOnTerminal(fakeTerminal(box('')));
    const draft=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'}).value;
    fireEvent.click(screen.getByRole('button',{name:'Model Opus 4.7, effort high. Change'}));await advance(0);
    fireEvent.click(within(screen.getByRole('dialog',{name:'Model and effort'})).getByRole('option',{name:/Sonnet 4.6/}));await advance(0);
    pane.set(box('/model'));await advance(200);
    expect(draft()).toBe('');
    pane.set(box(''));await advance(200);
    answer({schemaVersion:1,result:'applied',observed:{model:'claude-sonnet-4-6',effort:'high'}});await advance(200);
    expect(draft()).toBe('');
    // Once the switch has ended, what is typed in the terminal is mirrored again.
    pane.set(box('typed there'));await advance(200);
    expect(draft()).toBe('typed there');
  });

  it('lists the models for the bound pane, drops the /model menu entry and sets the chosen model by id without typing into the pane',async()=>{
    host('claude',[row('Claude Code','%3','done')],'available',[turn('First prompt','First answer')]);
    sessionPage({model:'claude-opus-4-7',effort:'high'});
    modelHost=command=>command==='agent_models_list'?catalog:{schemaVersion:1,result:'applied',observed:{model:'claude-sonnet-4-6',effort:'high'}};
    mount();await advance(0);
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'claude',paneId:'%3',server:'tmux:work',agentSessionId:'Claude Code-session'}]);
    expect(within(options()).queryByRole('button',{name:'Switch model (/model)'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Model Opus 4.7, effort high. Change'}));await advance(0);
    fireEvent.click(within(screen.getByRole('dialog',{name:'Model and effort'})).getByRole('option',{name:/Sonnet 4.6/}));await advance(0);
    expect(calls('agent_models_set')).toEqual([{sessionId:'ssh',agent:'claude',paneId:'%3',server:'tmux:work',agentSessionId:'Claude Code-session',model:'claude-sonnet-4-6',effort:undefined}]);
    expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
    expect(screen.getByRole('button',{name:'Model Sonnet 4.6, effort high. Change'})).toBeTruthy();
  });

  it('tells a Codex pane the model cannot be changed from here instead of the old dead end',async()=>{
    host('codex',[row('Codex','%3','done')],'available',[turn('First prompt','First answer')]);
    sessionPage({model:'gpt-6.2-sol',effort:'high'});
    modelHost=()=>({...catalog,agent:'codex',models:[],capability:{version:1,canModel:false,canEffort:false,midTurn:'refuse',mechanism:'modelCache',readOnly:'agent_cannot_switch'},actions:{listModels:false,setModel:false,setEffort:false}});
    mount();await advance(0);
    fireEvent.click(screen.getByRole('button',{name:"Model gpt-6.2-sol, effort high. Codex can't change model from here."}));
    expect(screen.getByText("Codex can't change model from here.")).toBeTruthy();
    expect(calls('agent_models_set')).toEqual([]);
  });

  it('shows the model a /model pick put in the Gemini CLI footer before the next reply records it',async()=>{
    host('gemini',[row('Gemini CLI','%3','done')],'available',[turn('First prompt','First answer')]);
    sessionPage({model:'gemini-3.8-flash'});
    modelHost=()=>({...catalog,agent:'gemini',models:[{id:'auto',name:'Auto',efforts:[]},{id:'gemini-3-flash-preview',name:'gemini-3-flash-preview',efforts:[]}],capability:{version:1,canModel:true,canEffort:false,midTurn:'refuse',mechanism:'geminiModelDialog'}});
    // Real 0.74.1 screens, all after a reply from another model: Auto, a model picked under `/model`, Auto picked again, then a footer cut short.
    const pane=fakeTerminal(dialogScreen('gemini-0.74.1-footer-picked'));
    await mountOnTerminal(pane);
    const header=screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
    expect(screen.getByRole('button',{name:'Model gemini-3-flash-preview. Change'})).toBeTruthy();
    expect(header.querySelector('.agent-pill-model')!.textContent).toBe('gemini-3-flash-preview');
    expect(calls('agent_models_list')).toEqual([]);
    pane.set(dialogScreen('gemini-0.74.1-footer-auto-again'));await advance(200);
    expect(screen.getByRole('button',{name:'Model Auto. Change'})).toBeTruthy();
    // A footer that no longer names a model (cut short in a narrow pane) keeps what it last named.
    pane.set(dialogScreen('gemini-0.74.1-footer-narrow'));await advance(200);
    expect(screen.getByRole('button',{name:'Model Auto. Change'})).toBeTruthy();
    // Opened, the list marks the model the footer names.
    fireEvent.click(screen.getByRole('button',{name:'Model Auto. Change'}));await advance(0);
    expect(within(screen.getByRole('dialog',{name:'Model and effort'})).getByRole('option',{name:/Auto/}).getAttribute('aria-selected')).toBe('true');
  });
});

describe('Grok Build model badge',()=>{
  it('shows the badge with an unknown model and says why it cannot be changed, without asking the host to switch or typing into the pane',async()=>{
    host('grok-acp',[row('Grok Build','%3','done')],'available',[[{id:'p',role:'user',blocks:[{type:'text',text:'First prompt'}]},{id:'a',role:'assistant',blocks:[{type:'text',text:'First answer'}]}]]);
    modelHost=()=>({schemaVersion:1,agent:'grok',models:[],capability:{version:1,canModel:false,canEffort:false,midTurn:'refuse',mechanism:'none',readOnly:'agent_cannot_switch'},actions:{listModels:false,setModel:false,setEffort:false}});
    render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'grok',paneId:'%3',server:'tmux:work',agentSessionId:'Grok Build-session'}]);
    fireEvent.click(screen.getByRole('button',{name:"Model Unknown model. Grok Build can't change model from here."}));
    expect(screen.getByText("Grok Build can't change model from here.")).toBeTruthy();
    expect(calls('agent_models_set')).toEqual([]);
    expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
  });
});

describe('Switch model in the options, for a companion that cannot switch models itself',()=>{
  const inputs=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;input?:unknown}}).action).filter(action=>action.kind==='input').map(action=>action.input);
  const mount=()=>render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);

  /** The conversation pages carry `session()` as their header facts. */
  const reportSession=(session:()=>unknown)=>{
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      const reply=await base(command,args);
      return command==='agent_reported_conversation'?{...(reply as object),session:session()}:reply;
    });
  };

  it('asks a Claude Code pane for its model list with one guarded /model and closes the options',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    mount();await advance(0);
    fireEvent.click(within(options()).getByRole('button',{name:'Switch model (/model)'}));await advance(0);
    expect(inputs()).toEqual([{kind:'send',text:'/model'}]);
    expect(screen.queryByRole('group',{name:'Agent view options'})).toBeNull();
    expect(screen.getByText(/Asked the agent for its models/).textContent).not.toMatch(/terminal/i);
  });

  it('opens the reported model from the chip once and keeps the draft and attachment',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='upload_reserve')return {uploadId:'4d1c9ace-94cf-4588-8775-3888061a05bd'};
      if(command==='upload_file')return {path:'/tmp/lazysh/notes.txt'};
      const reply=await base(command,args);
      return command==='agent_reported_conversation'?{...(reply as object),session:{model:'claude-opus-4-7',effort:'high'}}:reply;
    });
    mount();await advance(0);
    const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    fireEvent.change(draft,{target:{value:'Keep the draft'}});
    fireEvent.paste(draft,{clipboardData:{files:[attachmentFile(undefined,'notes.txt','text/plain')]}});
    await advance(0);
    const before=draft.value;
    expect(before).toContain('[File #1]');
    const chip=screen.getByRole('button',{name:'Model Opus 4.7, effort high. Change'});
    fireEvent.click(chip);fireEvent.click(chip);await advance(0);
    expect(inputs()).toEqual([{kind:'send',text:'/model'}]);
    expect(draft).toHaveProperty('value',before);
    expect(screen.getByText('[File #1] notes.txt')).toBeTruthy();
  });

  it('shows the mode the mode button read back until the transcript records one',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    let session={mode:'default'};
    reportSession(()=>session);
    mount();await advance(0);
    const chip=()=>screen.queryByTitle('Mode')?.textContent;
    const tap=async()=>{fireEvent.click(screen.getByRole('button',{name:'Switch permission mode (Shift+Tab)'}));await advance(0);};
    expect(chip()).toBe('Default');
    tmuxChatMode.landed='acceptEdits';await tap();
    expect(chip()).toBe('Accept edits');
    // A status line that was not recognised leaves no mode to show rather than the old one.
    tmuxChatMode.landed='unconfirmed';await tap();
    expect(chip()).toBeUndefined();
    session={mode:'plan'};await advance(5000);
    expect(chip()).toBe('Plan mode');
    tmuxChatMode.landed='plan';
  });

  it('updates the model chip as the bound conversation reports new session metadata',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    let session: unknown={model:'claude-opus-4-7',effort:'high'};
    reportSession(()=>session);
    mount();await advance(0);
    const chip=(name:string)=>screen.queryByRole('button',{name});
    expect(chip('Model Opus 4.7, effort high. Change')).toBeTruthy();

    session={model:'claude-sonnet-4-6',effort:'medium'};
    await advance(3000);
    expect(chip('Model Sonnet 4.6, effort medium. Change')).toBeTruthy();
    expect(chip('Model Opus 4.7, effort high. Change')).toBeNull();

    session={model:'claude-sonnet-4-6'};
    await advance(3000);
    expect(chip('Model Sonnet 4.6. Change')).toBeTruthy();

    session={mode:'default'};
    await advance(3000);
    const unknown=chip('Model Unknown model. Change');
    expect(unknown?.textContent).toBe('Model · —');
    expect(document.getElementById(unknown!.getAttribute('aria-describedby')!)?.textContent).toBe('Model not reported yet. Pick one to set it.');

    session=undefined;
    await advance(3000);
    expect(chip('Model Unknown model. Change')).toBeNull();
    expect(inputs()).toEqual([]);
  });

  it('offers it for no other agent',async()=>{
    host('codex',[row('Codex','%3')],'available',[turn('First prompt','First answer')]);
    mount();await advance(0);
    expect(within(options()).queryByRole('button',{name:'Switch model (/model)'})).toBeNull();
    expect(inputs()).toEqual([]);
  });
});

describe('a Codex sub-agent row in a tmux pane',()=>{
  const thread='01a257b1-515f-7553-8e64-ac646012eb91',childPath='/owned/codex-child.jsonl';
  const mountWithWork=async(agent:string,recorded=false,childQuestion=false,item?:object)=>{
    host(agent,[row(agent==='codex'?'Codex':'Claude Code','%3',childQuestion?'needs_attention':'working')],'available',[turn('First prompt','First answer')]);
    const base=vi.mocked(invoke).getMockImplementation()!;
    const work=[item??{id:agent==='codex'?thread:'toolu_01',kind:'agent',title:'alpha_check',state:'running',startedAt:new Date().toISOString(),events:[],...recorded&&{childPath}}];
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='agent_transcript'&&(args as {path?:string}).path===childPath)return childQuestion?{...page('codex',[{id:'child-question',role:'assistant',blocks:[{type:'tool_use',id:'q',name:'request_user_input',text:'{}',card:{kind:'question',questions:[{question:'Owned child question',multiple:false,options:[{label:'Red'},{label:'Blue'}]}]}}]}]),activity:'waiting'}:page('codex',turn('Owned child prompt','Owned child answer'));
      if(command==='agent_reported_conversation')return {...(await base(command,args) as object),work};
      if(command==='agent_codex_thread_open')throw new Error('Native reader must not switch the TUI');
      return base(command,args);
    });
    const shown=vi.fn();
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={shown}/>);
    await advance(0);await advance(3000);
    fireEvent.click(screen.getByRole('button',{name:item?/^1 workflow/:'1 running'}));
    return shown;
  };
  it('opens only the actual recorded native child and keeps the parent draft inactive until Back',async()=>{
    const shown=await mountWithWork('codex',true);
    const field=screen.getByRole('textbox',{name:'Draft for this terminal'}) as HTMLTextAreaElement;
    fireEvent.change(field,{target:{value:'owned parent draft'}});
    fireEvent.click(screen.getByRole('button',{name:'Open conversation'}));
    await advance(0);
    expect(screen.getByText('Owned child answer')).toBeTruthy();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(field.value).toBe('owned parent draft');
    expect(screen.queryByRole('button',{name:'Open in terminal'})).toBeNull();
    expect(calls('agent_codex_thread_open')).toEqual([]);
    expect(shown).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Back to the conversation'}));
    await advance(0);
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(field);
    expect(field.value).toBe('owned parent draft');
    expect(screen.getByRole('button',{name:'1 running'}).getAttribute('aria-expanded')).toBe('true');
    expect(calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input')).toEqual([]);
  });
  it('stops a running workflow from its explorer through the parent input, which stays bound but out of sight',async()=>{
    await mountWithWork('claude',false,false,{id:'toolu_flow',kind:'workflow',title:'review-flow',state:'running',taskId:'wflow1',startedAt:new Date().toISOString(),events:[],
      workflow:{name:'review-flow',phases:[{title:'Plan',state:'running'}],agents:[{agentId:'wa1',label:'Planner',phase:'Plan',state:'running'}],totals:{agents:1,tokens:0,toolCalls:0}}});
    fireEvent.click(screen.getByRole('button',{name:/review-flow/}));
    await advance(0);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Stop review-flow'}));
    fireEvent.click(screen.getByRole('button',{name:'Ask the agent to stop it'}));
    await advance(0);
    expect(calls('tmux_chat').map(args=>(args as {action:{kind:string;input?:{kind:string;text?:string}}}).action).filter(action=>action.kind==='input').map(action=>action.input))
      .toEqual([expect.objectContaining({kind:'send',text:'Stop background task wflow1 with the TaskStop tool, then reply only "stopped".'})]);
  });
  it('never gives a recorded child question the parent pane’s live answer authority',async()=>{
    await mountWithWork('codex',true,true);
    fireEvent.click(screen.getByRole('button',{name:'Open conversation'}));
    await advance(0);
    const child=within(document.querySelector<HTMLElement>('.agent-child')!);
    expect(child.getByText('Owned child question')).toBeTruthy();
    expect(child.getByText('Native answering is not available for this question yet.')).toBeTruthy();
    expect(child.queryByRole('button',{name:'Red'})).toBeNull();
    expect(child.queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(document.querySelector('.agent-dialog-dock')?.textContent).toBe('');
    expect(calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input')).toEqual([]);
  });
  it('keeps an unrecorded Codex thread in place and never opens the terminal',async()=>{
    const shown=await mountWithWork('codex');
    expect(screen.getByText('Conversation not available yet.')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Open conversation'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Open in terminal'})).toBeNull();
    expect(calls('agent_codex_thread_open')).toEqual([]);
    expect(shown).not.toHaveBeenCalled();
  });
  it('does not invent a Codex thread state for another agent',async()=>{
    await mountWithWork('claude');
    expect(screen.queryByText('Conversation not available yet.')).toBeNull();
    expect(screen.queryByRole('button',{name:'Open in terminal'})).toBeNull();
    expect(calls('agent_codex_thread_open')).toEqual([]);
  });
});

it('shows what the harness wrote as compact events and keeps token counters out of the message flow',async()=>{
  const flow=await openConversation([
    {id:'p',role:'user',blocks:[{type:'text',text:'Explain the build'}]},
    {id:'a',role:'assistant',blocks:[{type:'text',text:'The build uses Vite.'}],usage:{inputTokens:2,outputTokens:51,cacheReadTokens:157518,cacheWriteTokens:1790}},
    {id:'n',role:'user',blocks:[{type:'text',text:'<task-notification>\n<task-id>bl44ejerw</task-id>\n<summary>Monitor event: "Version PRs"</summary>\n<event>version PR #624 checks green</event>\n</task-notification>'}]},
    {id:'r',role:'user',blocks:[{type:'text',text:'<system-reminder>Context for the model.</system-reminder>'}]},
    {id:'t',role:'assistant',blocks:[{type:'thinking',text:''},{type:'tool_use',id:'c',name:'Bash',text:'gh pr list'}]},
    {id:'a2',role:'assistant',blocks:[{type:'text',text:'The version PR is green.'}],usage:{inputTokens:2,outputTokens:114,cacheReadTokens:153532,cacheWriteTokens:472}},
    {id:'o',role:'user',blocks:[{type:'text',text:'<local-command-stdout>Set model to Sonnet</local-command-stdout>'}]},
  ]);
  expect(flow.textContent).not.toMatch(/<\/?(task-notification|system-reminder|local-command-stdout)|Context for the model|Tokens:|inputTokens|cacheReadTokens/);
  // Only what the person typed is a bubble; the harness records are one muted line each.
  expect(within(flow).getAllByRole('article',{name:'user'}).map(article=>article.textContent)).toEqual(['Explain the build']);
  expect(within(flow).getByText(/^Task notification/).textContent).toBe('Task notification · version PR #624 checks green');
  expect(within(flow).getByText(/^Command output/).textContent).toBe('Command output · Set model to Sonnet');
  expect(within(flow).getAllByRole('region',{name:'Turn'})).toHaveLength(3);
  expect(within(flow).getByText('The version PR is green.')).toBeTruthy();
  // The latest response's counters stay available behind the options button.
  expect(within(options()).getByText('Last response: 2 input, 114 output, 153,532 cache read, 472 cache write tokens')).toBeTruthy();
});

it('renders HTML in agent output and in pasted text through the allow-list while harness wrappers stay events',async()=>{
  const flow=await openConversation([
    {id:'p',role:'user',blocks:[{type:'text',text:'Fix this:\n\n<div><b>pasted</b> <img src="https://tracker.example/x.png" alt="shot" onerror="x()"> <script>x()</script></div>'}]},
    {id:'n',role:'user',blocks:[{type:'text',text:'<task-notification><event>checks green</event></task-notification>'}]},
    {id:'a',role:'assistant',blocks:[{type:'text',text:'<table><tr><th>File</th></tr><tr><td>a.ts</td></tr></table>\n\n<details><summary>Why</summary>Because <a href="javascript:x()">it</a> <a href="https://example.com/why">helps</a>.</details>'}]},
  ]);
  expect(within(flow).getByRole('columnheader',{name:'File'})).toBeTruthy();
  expect(within(flow).getByText('Why').closest('details')).not.toBeNull();
  expect(within(flow).getByRole('link',{name:'helps'}).getAttribute('href')).toBe('https://example.com/why');
  expect(within(flow).queryByRole('link',{name:'it'})).toBeNull();
  const prompt=within(flow).getByRole('article',{name:'user'});
  expect(prompt.querySelector('b')?.textContent).toBe('pasted');
  expect(prompt.querySelector('img,script')).toBeNull();
  expect(prompt.textContent).toContain('<script>x()</script>');
  expect(within(prompt).getByText('shot')).toBeTruthy();
  expect(within(flow).getByText(/^Task notification/).textContent).toBe('Task notification · checks green');
  expect(flow.textContent).not.toContain('<task-notification>');
});

it('shows the fallback without a transcript picker when no hook report names this pane',async()=>{
  host('codex',[row('Codex','%9')],'available',[[]]);
  const showTerminal=vi.fn();
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={showTerminal}/>);
  await advance(0);
  expect(screen.getByText('No agent conversation for this terminal.')).toBeTruthy();
  expect(calls('agent_reported_history_reference')).toEqual([]);expect(transcriptReads()).toEqual([]);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();expect(showTerminal).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Choose transcript'})).toBeNull();
  // No native launcher in this fixture: the folder review is native and cannot stage or run a command.
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged);
  expect(screen.queryByRole('button',{name:'Start Claude Code'})).toBeNull();expect(screen.getByRole('button',{name:'Start in a folder'})).toBeTruthy();
  expect(staged).not.toHaveBeenCalled();
  window.removeEventListener('lazysh-prompt-draft',staged);
  expect(calls('tmux_chat').every(args=>(args as {action:{kind:string}}).action.kind==='snapshot')).toBe(true);
});

it('ignores a report of another tmux server for the same pane id and binds the one of the attached server',async()=>{
  host('codex',[{...row('Codex','%3','needs_attention'),paneServer:'tmux:default'}],'missing',[[]]);
  const {unmount}=render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText('No agent conversation for this terminal.')).toBeTruthy();
  unmount();
  host('codex',[{...row('Codex','%3','needs_attention'),paneServer:'tmux:default'},{...row('Claude Code','%3','needs_attention'),paneServer:'tmux:work'}],'missing',[[]]);
  render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(/^The last Claude Code report names this pane/)).toBeTruthy();
});

it('keeps a fresh composer focused across report checks when another tmux server reuses its pane number',async()=>{
  const own={...row('Codex','%3'),paneServer:'tmux:work'};
  const other={...row('Claude Code','%3'),paneServer:'tmux:default'};
  const reports=[own,other];
  host('codex',reports,'available',[[],turn('First prompt','First answer')]);
  render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  const editor=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
  expect(screen.getByText('No messages yet')).toBeTruthy();
  editor.focus();fireEvent.change(editor,{target:{value:'Keep my draft'}});
  editor.setSelectionRange(5,5);
  await advance(16_000);
  expect(screen.getByText('First prompt')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(editor);
  expect(document.activeElement).toBe(editor);expect(editor.value).toBe('Keep my draft');expect(editor.selectionStart).toBe(5);
  expect(calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='bind')).toHaveLength(1);
  // A second report on the attached server, unlike the other server, is ambiguous.
  reports.push({...other,sessionId:'duplicate-session',paneServer:'tmux:work'});
  await advance(10_000);
  expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
});

it('still refuses a duplicate conversation ID reported by another tmux server',async()=>{
  const own={...row('Codex','%3'),paneServer:'tmux:work'};
  host('codex',[own,{...own,paneServer:'tmux:default'}],'available',[[]]);
  render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
});

it('labels a detected agent without a reported conversation as partial and never reads a transcript',async()=>{
  host('codex',[{...row('Codex','%3','needs_attention'),summary:'Turn failed'}],'missing',[[]]);
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(/^The last Codex report names this pane, but its conversation is unavailable/)).toBeTruthy();
  expect(screen.getByText('Attention').getAttribute('title')).toBe('Last reported: Attention');
  expect(transcriptReads()).toEqual([]);
});

it('shows the model an Antigravity hook reported on a read-only badge with the host\'s reason, and no badge without one',async()=>{
  modelHost=command=>command==='agent_models_list'?{schemaVersion:1,agent:'antigravity',models:[],capability:{version:1,canModel:false,canEffort:false,midTurn:'refuse',mechanism:'none',readOnly:'unsupported_version'},actions:{listModels:false,setModel:false,setEffort:false}}:undefined;
  host('codex',[{...row('Antigravity','%3','working'),model:'gemini-3.6-flash-medium'}],'missing',[[]]);
  const {unmount}=render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  const chip=screen.getByRole('button',{name:/gemini-3\.6-flash-medium/});
  expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'antigravity',paneId:'%3',server:undefined,agentSessionId:'Antigravity-session'}]);
  fireEvent.click(chip);
  expect(screen.getByText('This version of Antigravity has not been checked for model changes.')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  unmount();
  host('codex',[row('Antigravity','%3','working')],'missing',[[]]);
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.queryByRole('button',{name:/Model/})).toBeNull();
});

it('shows the model and effort a /model pick put in the agy footer before the next hook report',async()=>{
  modelHost=()=>({schemaVersion:1,agent:'antigravity',capability:{version:1,canModel:true,canEffort:true,midTurn:'refuse',mechanism:'agyModelCommand'},models:[
    {id:'gemini-3.8-flash',name:'Gemini 3.8 Flash',efforts:[{id:'low'},{id:'medium'},{id:'high'}]},
    {id:'claude-sonnet-5-5',name:'claude-sonnet-5-5',efforts:[{id:'low'},{id:'max'}]},
    {id:'claude-sonnet-4-6',name:'claude-sonnet-4-6',efforts:[]}]});
  // The hook still names the model of the last prompt. Real `agy` 1.6.4 screens after each pick.
  host('codex',[{...row('Antigravity','%3','done'),model:'gemini-3.8-flash-medium'}],'missing',[[]]);
  const pane=fakeTerminal(dialogScreen('agy-1.6.4-footer-picked'));
  await mountOnTerminal(pane);
  expect(screen.getByRole('button',{name:'Model Gemini 3.8 Flash, effort low. Change'})).toBeTruthy();
  pane.set(dialogScreen('agy-1.6.4-footer-suffixed'));await advance(200);
  expect(screen.getByRole('button',{name:'Model claude-sonnet-5-5, effort max. Change'})).toBeTruthy();
  pane.set(dialogScreen('agy-1.6.4-footer-plain'));await advance(200);
  expect(screen.getByRole('button',{name:'Model claude-sonnet-4-6. Change'})).toBeTruthy();
  // A narrow pane drops the model from the footer: the hook report is all that is left.
  pane.set(dialogScreen('agy-1.6.4-footer-narrow'));await advance(200);
  expect(screen.getByRole('button',{name:'Model Gemini 3.8 Flash, effort medium. Change'})).toBeTruthy();
});

it.each([
  ['Zellij','zellijSession','zellij:owned:7'],
  ['Herdr','herdrSession',`herdr:owned:${herdrNavigationTree.panes[0].pane_id}`],
] as const)('keeps the Antigravity and read-only model badges in a %s terminal, naming its pane to the host',async(_,terminal,paneId)=>{
  modelHost=()=>({schemaVersion:1,agent:'antigravity',models:[],capability:{version:1,canModel:false,canEffort:false,midTurn:'refuse',mechanism:'none',readOnly:'unsupported_version'},actions:{listModels:false,setModel:false,setEffort:false}});
  const mount=async(label:string,model?:string)=>{
    const rows=[{...row(label,paneId),model}];
    const tree={...herdrNavigationTree,agents:[{...herdrNavigationTree.panes[0],agent:label.toLowerCase(),agent_status:'idle'}]};
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='agent_models_list')return modelHost(command,args);
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:rows};
      if(command==='multiplexer_sessions')return [{name:'owned'}];
      if(command==='herdr_tree')return tree;
      throw new Error('unavailable');
    });
    const view=render(<AgentView sessionId="ssh" shown tmux={false} {...{[terminal]:'owned'}} onEnterHerdr={vi.fn()} onShowTerminal={()=>{}}/>);
    await advance(0);await advance(5000);
    return view;
  };
  const {unmount}=await mount('Antigravity','gemini-3.6-flash-medium');
  expect(screen.getByRole('button',{name:/gemini-3\.6-flash-medium/})).toBeTruthy();
  expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'antigravity',paneId,server:undefined,agentSessionId:'Antigravity-session'}]);
  unmount();vi.mocked(invoke).mockClear();
  await mount('Droid');
  expect(screen.getAllByRole('button',{name:/Model/})).toHaveLength(1);
  expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'droid'}]);
});

// An agent the view has no reader for: turning on reported history cannot help, so the label says it shows state only.
// Pi has no hooks, Cursor CLI and Amp keep records the report cannot be tied to (no session id in the path): none is claimed.
it.each(['Pi','Cursor CLI','Amp'])('labels %s, a records-only adapter whose records are not tied to the report, as native state only with no composer',async agent=>{
  host('codex',[row(agent,'%3','needs_attention')],'missing',[[]]);
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(`This view shows only the last reported state of ${agent}. Its native conversation is not available yet.`)).toBeTruthy();
  expect(screen.queryByText(/Turn on reported history/)).toBeNull();
  expect(screen.getByTitle('Last reported: Waiting for you')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  expect(calls('agent_transcript')).toEqual([]);expect(calls('agent_reported_history')).toEqual([]);expect(calls('agent_transcripts')).toEqual([]);
});

describe('Cline pane (state only)',()=>{
  const configured={schemaVersion:1,agent:'cline',source:'clineProviderSettings',current:{model:'anthropic/claude-sonnet-4.5',effort:'high'},models:[],
    capability:{version:1,canModel:false,canEffort:false,midTurn:'refuse',mechanism:'providerSettings',readOnly:'agent_cannot_switch'},actions:{listModels:false,setModel:false,setEffort:false}};
  const mount=()=>{host('codex',[row('Cline CLI','%3','done')],'missing',[[]]);render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);};

  it('shows the configured model and effort on the badge as configured, with the specific reason it cannot be changed',async()=>{
    modelHost=()=>configured;mount();await advance(0);
    // The host's Cline session ids hold a colon that the model commands refuse, so no pane or session is named.
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'cline'}]);
    const chip=screen.getByRole('button',{name:"Model anthropic/claude-sonnet-4.5, effort high. Cline can't change model from here."});
    expect(chip.getAttribute('title')).toBe("Set in Cline's settings; the running session may use another.");
    fireEvent.click(chip);
    expect(screen.getByText(/Cline can't change model from here\./,{selector:'.agent-model-chip-note'})).toBeTruthy();
    expect(screen.queryByText('Model changes are unavailable in this view.')).toBeNull();
    expect(calls('agent_models_set')).toEqual([]);
  });

  it('lists the approval Cline has open on its pane, with no row to press and nothing sent',async()=>{
    host('codex',[row('Cline CLI','%3','needs_attention')],'missing',[[]]);
    render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminal={fakeTerminal(dialogScreen('cline-3.0.77-approval')).terminal} onShowTerminal={()=>{}}/>);
    await advance(1000);
    expect(screen.getByText('Approve tool call?')).toBeTruthy();
    expect(screen.getByText('$ touch approved.txt')).toBeTruthy();
    expect(screen.getByText('Native answering is not available for this request yet.')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Approve'})).toBeNull();
    expect(calls('tmux_chat').filter(call=>(call as {action?:{kind?:string}}).action?.kind==='input')).toEqual([]);
  });

  it('says the model is not reported, not a made-up one, when Cline names none',async()=>{
    modelHost=()=>({...configured,current:undefined,reason:'ProviderSettingsMissing'});mount();await advance(0);
    expect(screen.getByRole('button',{name:/Cline can't change model from here\./}).textContent).toContain('—');
  });
});

it.each([['GitHub Copilot CLI','copilot','GitHub Copilot'],['Kimi CLI','kimi','Kimi'],['Kimi Code','kimi','Kimi Code'],['Droid','droid','Droid'],['Cursor CLI','cursor','Cursor'],['Amp','amp','Amp'],['Pi','pi','Pi']])(
  'shows %s a read-only model badge with the reason it cannot be changed',async(agent,kind,name)=>{
  modelHost=()=>({schemaVersion:1,agent:kind,models:[],capability:{version:1,canModel:false,canEffort:false,midTurn:'refuse',mechanism:'none',readOnly:'agent_cannot_switch'},actions:{listModels:false,setModel:false,setEffort:false}});
  host('codex',[row(agent,'%3','done')],'missing',[[]]);
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  fireEvent.click(screen.getByRole('button',{name:new RegExp(`${name} can't change model from here\\.`)}));
  expect(screen.getByText(`${name} can't change model from here.`,{selector:'.agent-model-chip-note'})).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:kind}]);
});

// Antigravity's records come by the reference of the file its hook reported, never by discovery. The page is what the companion prints for the `agy` 1.6.4 log in `apps/agent/tests/fixtures/antigravity-hooks`, cut to two records.
it('shows a reported Antigravity session its records by reference, reads on from the checkpoint and keeps the model badge',async()=>{
  const record=(id:string,type:string,text:string)=>({id,role:'record',record:{source:type==='USER_INPUT'?'USER_EXPLICIT':'MODEL',type,status:'DONE',truncatedFields:[]},blocks:[{type:'text',text}]});
  const page=(nextOffset:number,messages:unknown[])=>({schemaVersion:1,agent:'antigravity-jsonl',view:'record_stream',hasMore:false,truncated:false,nextOffset,checkpoint:`v1:${nextOffset}:${'a'.repeat(64)}`,messages});
  host('antigravity-jsonl',[{...row('Antigravity','%3','done'),model:'stand-in-a'}],'available',[
    [page(880,[record('antigravity-record-0','USER_INPUT','delegate now')])],
  ]);
  const base=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args)=>command==='agent_reported_conversation'
    ? (args as {offset?:number}).offset===undefined?page(880,[record('antigravity-record-0','USER_INPUT','delegate now')]):page(1000,[record('antigravity-record-880','PLANNER_RESPONSE','Recorded reply.')])
    : base(command,args));
  await mountTmux();
  await openFolds();
  expect(screen.getByText('delegate now')).toBeTruthy();
  expect(screen.getByRole('button',{name:/Antigravity can't change model|stand-in-a/})).toBeTruthy();
  expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  await advance(5000);
  await openFolds();
  expect(screen.getByText('Recorded reply.')).toBeTruthy();
  expect(calls('agent_transcripts')).toEqual([]);
  expect(calls('agent_reported_conversation').slice(0,2)).toEqual([
    {sessionId:'ssh',agent:'antigravity-jsonl',reference},
    {sessionId:'ssh',agent:'antigravity-jsonl',reference,offset:880,checkpoint:`v1:880:${'a'.repeat(64)}`},
  ]);
});

const kimiCodeRecords={...kimiRecords,agent:'Kimi Code',adapter:'kimi-code',discovery:{...kimiRecords.discovery,agent:'kimi-code'},page:{...kimiRecords.page,agent:'kimi-code'}};
describe.each([copilotRecords,kimiRecords,kimiCodeRecords,droidRecords,qwenRecords])('$agent pane (records-only)',records=>{
  const reported=(id=records.session)=>({...row(records.agent,'%3','needs_attention'),sessionId:id});
  const mount=async(rows:unknown[],discovered:unknown=records.discovery,pages:unknown[]=[records.page])=>{discoveryHost(rows,discovered,pages);await mountTmux();};
  const texts=(page:{messages:{blocks:{type:string;text?:string}[]}[]})=>page.messages.flatMap(message=>message.blocks).filter(block=>block.type==='text').map(block=>block.text!);

  it('shows the records of the reported session read-only under the partial label, with no terminal handoff or composer',async()=>{
    await mount([reported()]);
    expect(screen.getByText(`Partial: these are the records ${records.agent} wrote for this pane, read-only, so they can lag behind the terminal and leave out what it does not record. Native actions require a verified live conversation.`)).toBeTruthy();
    // The turn the adapter's records hold, and the state the hook reported, which the records do not carry.
    await openFolds();
    const turn=screen.getByRole('region',{name:'Turn'});
    for(const text of texts(records.page as never))expect(within(turn).getByText(text)).toBeTruthy();
    expect(screen.getByTitle('Last reported: Waiting for you')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Send to the agent'})).toBeNull();
    // Records are found by the session id the discovery names, never through reported history, and are read as records of this adapter, not as a conversation.
    expect(calls('agent_transcripts')[0]).toEqual({sessionId:'ssh',agent:records.adapter});
    expect(calls('agent_reported_history')).toEqual([]);
    expect(calls('agent_transcript')[0]).toEqual({sessionId:'ssh',agent:records.adapter,path:records.path,offset:0});
    expect(calls('tmux_chat').every(args=>(args as {action:{kind:string}}).action.kind==='snapshot')).toBe(true);
  });

  it('reads on from the cursor while the records grow, and writes nothing to the terminal',async()=>{
    const page=records.page as {nextOffset:number;messages:unknown[]};
    const added={id:'later',role:'assistant',blocks:[{type:'text',text:'A line written after the first read'}]};
    await mount([reported()],records.discovery,[page,{...page,nextOffset:page.nextOffset+10,messages:[added]}]);
    expect(screen.queryByText('A line written after the first read')).toBeNull();
    await advance(5000);
    expect(screen.getByText('A line written after the first read')).toBeTruthy();
    expect(calls('agent_transcript').map(args=>(args as {offset:number}).offset)).toEqual([0,page.nextOffset]);
    expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
  });

  it('keeps the state-only label when the records do not name the reported session',async()=>{
    await mount([reported('another-session')]);
    expect(screen.getByText(`This view shows only the last reported state of ${records.agent}. Its native conversation is not available yet.`)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(calls('agent_transcript')).toEqual([]);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  });

  it('shows none of two records that claim the same session',async()=>{
    const discovery=records.discovery as {sessions:{path:string}[]};
    await mount([reported()],{...discovery,sessions:[...discovery.sessions,{...discovery.sessions[0],path:`${discovery.sessions[0].path}.copy`}]});
    expect(screen.getByText(`This view shows only the last reported state of ${records.agent}. Its native conversation is not available yet.`)).toBeTruthy();
    expect(calls('agent_transcript')).toEqual([]);
  });

  it.runIf(records.adapter==='kimi-code')('draws the thinking, tool call and result of a recorded session',async()=>{
    await mount([reported()],records.discovery,[{...records.page,messages:kimiCodeTools}]);
    await openFolds();
    const turn=screen.getByRole('region',{name:'Turn'});
    expect(within(turn).getByText('The notes are in notes.txt, so read it.')).toBeTruthy();
    expect(within(turn).getByText('Two lines came back.')).toBeTruthy();
    const card=turn.querySelector('details.agent-tool')!;
    expect(card.textContent).toContain('/tmp/proj/notes.txt');
    expect(card.textContent).toContain('beta');
    expect(within(turn).queryByText('think')).toBeNull();
  });

  it.runIf(records.adapter==='kimi-code')('drops the turns an undo in the terminal removed, reading the records again from the start',async()=>{
    const say=(id:string,text:string)=>({id,role:'user',blocks:[{type:'text',text}]});
    const page=records.page as {nextOffset:number};
    const before={...page,messages:[say('kept','Keep this prompt'),say('gone','Undo this prompt')]};
    const added={...page,nextOffset:page.nextOffset+10,messages:[],branchId:'kimi-undo-9'};
    const after={...added,messages:[say('kept','Keep this prompt')]};
    await mount([reported()],records.discovery,[before,added,after]);
    expect(screen.getByText('Undo this prompt')).toBeTruthy();
    await advance(5000);
    await advance(0);
    expect(screen.queryByText('Undo this prompt')).toBeNull();
    expect(screen.getByText('Keep this prompt')).toBeTruthy();
    expect(calls('agent_transcript').map(args=>(args as {offset:number}).offset)).toEqual([0,page.nextOffset,0]);
  });

  it.runIf(records.adapter==='kimi-code')('shows the permission mode the journal records in the header and follows a change',async()=>{
    const page=records.page as {nextOffset:number;messages:unknown[]};
    await mount([reported()],records.discovery,[{...page,session:{mode:'auto',model:'testkit'}},{...page,nextOffset:page.nextOffset+10,messages:[],session:{mode:'yolo'}},{...page,nextOffset:page.nextOffset+20,messages:[]}]);
    expect(screen.getByTitle('Mode').textContent).toBe('Auto');
    expect(screen.getByTitle('Model').textContent).toBe('testkit');
    expect(screen.getByRole('button',{name:/^Model testkit\./})).toBeTruthy();
    await advance(5000);
    expect(screen.getByTitle('Mode').textContent).toBe('yolo');
    // A page that changed no mode keeps the last one.
    await advance(5000);
    expect(screen.getByTitle('Mode').textContent).toBe('yolo');
    expect(screen.getByTitle('Model').textContent).toBe('testkit');
  });

  it('keeps the reported state when an older companion rejects the adapter',async()=>{
    discoveryHost([reported()],records.discovery,[records.page]);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_transcripts'?Promise.reject(new Error('unsupported adapter')):fallback(command,args,options));
    await mountTmux();
    expect(screen.getByText(`This view shows only the last reported state of ${records.agent}. Its native conversation is not available yet.`)).toBeTruthy();
    expect(calls('agent_transcript')).toEqual([]);
  });

  it('falls back to the state-only label when the records can no longer be read',async()=>{
    await mount([reported()]);
    expect(screen.getByText(texts(records.page as never)[0])).toBeTruthy();
    discoveryHost([reported()],{...(records.discovery as object),sessions:[]},[records.page]);
    await advance(5000);
    expect(screen.getByText(`This view shows only the last reported state of ${records.agent}. Its native conversation is not available yet.`)).toBeTruthy();
    expect(screen.queryByText(texts(records.page as never)[0])).toBeNull();
  });
});

it('shows the recorded Kimi Code goal from the end of its records, follows changes, and removes it when the records clear it',async()=>{
  const page=kimiCodeRecords.page as {nextOffset:number};
  const next=(session:unknown,step:number)=>({...page,nextOffset:page.nextOffset+step,messages:[],session});
  discoveryHost([{...row('Kimi Code','%3','needs_attention'),sessionId:kimiCodeRecords.session}],kimiCodeRecords.discovery,[
    {...page,session:{goal:{objective:'Ship the fix',status:'active',tokensUsed:12,tokenBudget:100,timeUsedSeconds:120}}},
    next({goal:{objective:'Release',status:'paused'}},10),
    next(undefined,20)]);
  await mountTmux();
  expect(screen.getByText('Goal · Active · Ship the fix')).toBeTruthy();
  fireEvent.click(screen.getByText('Goal · Active · Ship the fix'));
  expect(screen.getByText('12 / 100 tokens')).toBeTruthy();
  await advance(5000);
  expect(screen.getByText('Goal · Paused · Release')).toBeTruthy();
  await advance(5000);
  expect(screen.queryByText(/Goal ·/)).toBeNull();
});

it('shows the Copilot objective through set, update, pause, achieve and clear',async()=>{
  const page=copilotRecords.page as {nextOffset:number};
  const {set,updated,paused,achieved}=copilotGoals;
  discoveryHost([{...row('GitHub Copilot CLI','%3','needs_attention'),sessionId:copilotRecords.session}],copilotRecords.discovery,
    [set,updated,paused,achieved,null].map((goal,step)=>({...page,nextOffset:page.nextOffset+step,...(step?{messages:[]}:{}),session:goal?{goal}:undefined})));
  await mountTmux();
  expect(screen.getByText('Goal · Active · Make the parser tests pass')).toBeTruthy();
  for (const summary of ['Goal · Active · Make the lexer tests pass','Goal · Paused · Make the parser tests pass','Goal · Complete · Make the docs build pass']) {
    await advance(5000);
    expect(screen.getByText(summary)).toBeTruthy();
  }
  await advance(5000);
  expect(screen.queryByText(/Goal ·/)).toBeNull();
});

it('keeps a detected tmux agent visible when its history lookup fails',async()=>{
  host('codex',[row('Codex','%3')],'missing',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_history_reference'?Promise.reject(new Error('unavailable')):fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(/^The last Codex report names this pane, but its conversation is unavailable/)).toBeTruthy();
});

it('does not bind history reported for another tmux pane',async()=>{
  host('codex',[row('Codex','%3')],'missing',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_history_reference'?Promise.resolve({schemaVersion:1,sessionId:'Codex-session',status:'available',reference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%4'}):fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(/^The last Codex report names this pane, but its conversation is unavailable/)).toBeTruthy();
  expect(transcriptReads()).toEqual([]);
});

it('enters the exact selected Herdr pane without reading a conversation',async()=>{
  const first={...herdrNavigationTree.agents[0],agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value:'shared'}};
  const other={...first,agent:'claude',name:'other',pane_id:'w2E:pA',terminal_id:'term-two'};
  const duplicate={...first,name:'duplicate',pane_id:'w2E:pB',terminal_id:'term-three'};
  const tree={...herdrNavigationTree,agents:[first,other,duplicate],panes:[...herdrNavigationTree.panes,{...herdrNavigationTree.panes[0],pane_id:other.pane_id,terminal_id:other.terminal_id},{...herdrNavigationTree.panes[0],pane_id:duplicate.pane_id,terminal_id:duplicate.terminal_id}]};
  vi.mocked(invoke).mockImplementation(async command=>{
    if(command==='multiplexer_sessions')return [{name:'owned'}];
    if(command==='herdr_tree')return tree;
    throw new Error('Companion unavailable');
  });
  const enter=vi.fn(async()=>{});
  const view=render(<AgentView sessionId="ssh" shown={false} tmux={false} herdrSession="owned" onEnterHerdr={enter} onShowTerminal={()=>{}}/>);
  await advance(5000);expect(invoke).not.toHaveBeenCalled();
  view.rerender(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={enter} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getAllByText('builder').length).toBeGreaterThan(0);expect(screen.getAllByText('other').length).toBeGreaterThan(0);
  expect(screen.getByLabelText('Herdr server')).toHaveProperty('disabled',true);
  expect(screen.queryByText('No agent conversation for this terminal.')).toBeNull();
  expect(calls('agent_reported_history_reference')).toEqual([]);expect(transcriptReads()).toEqual([]);
  expect(screen.queryByRole('button',{name:'Open conversation'})).toBeNull();
  fireEvent.click(within(within(screen.getByRole('region',{name:'Live Herdr agents'})).getByText('builder').closest('article')!).getByRole('button',{name:'Enter session'}));
  expect(enter).toHaveBeenCalledExactlyOnceWith('owned',{kind:'pane',workspace:'w2E',tab:'w2E:tC',pane:'w2E:pF',terminal:'term-one'},expect.anything(),expect.any(Function));
  expect(transcriptReads()).toEqual([]);
});

it('opens the conversation of the focused Herdr pane by itself through the revalidated host resolver and binds the composer to that pane only',async()=>{
  const first={...herdrNavigationTree.agents[0],agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value:'session-one'}};
  let available=true,guardPane='w2E:pF';
  // The guarded Herdr terminal is the focused pane here; a second case below attaches it to another pane.
  const guard=()=>({...herdrTarget,pane:guardPane,terminal:'term-one'});
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='multiplexer_sessions')return [{name:'owned'}];
    if(command==='herdr_tree')return {...herdrNavigationTree,agents:[first]};
    if(command==='herdr_chat')return guardedHerdrChat(args,guard);
    if(command==='agent_herdr_conversation'){if(!available)throw new Error('Session unavailable');return page('codex',turn('Prompt','Verified answer'));}
    throw new Error('unavailable');
  });
  const view=render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  // No click: the agent of the focused pane is the conversation, and no list is in the way.
  expect(screen.queryByRole('button',{name:/Open conversation/})).toBeNull();expect(screen.queryByRole('region',{name:'Live Herdr agents'})).toBeNull();
  // The standing notices are not in the message flow; the caveat stays one tap away and the conversation grants no input.
  expect(screen.queryByText(/not verified as belonging|association with this pane is unverified/)).toBeNull();
  expect(within(options()).getByText(/^Herdr links this conversation to the focused pane of this terminal: Work · Code\./)).toBeTruthy();
  expect(screen.getByText('Verified answer')).toBeTruthy();
  expect(calls('agent_herdr_conversation')).toEqual([{sessionId:'ssh',target:{agent:'codex',agentSessionId:'session-one',herdrSession:'owned',paneId:'w2E:pF',terminalId:'term-one',allowLargeHistory:true}}]);
  expect(transcriptReads()).toEqual([]);
  // The model picker names the linked Herdr pane the way the companion's reports do, so the companion can switch the model there.
  expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'codex',paneId:'herdr:owned:w2E:pF',agentSessionId:'session-one'}]);
  // The guarded terminal is the pane Herdr links the conversation to, so no destination step is shown and nothing is sent until Send.
  const guarded=()=>calls('herdr_chat').map(args=>(args as {action:{kind:string}}).action.kind);
  expect(guarded()).toEqual(['observe','status','prompt_stream_capability','prepare','confirm','capabilities','blocking_question_capability','blocking_question_pages_capability','async_other_capability']);
  expect(screen.queryByRole('button',{name:'Choose terminal destination'})).toBeNull();
  fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Run the tests'}});
  fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await advance(0);
  expect(calls('herdr_chat').at(-1)).toMatchObject({action:{kind:'input',input:{kind:'send',text:'Run the tests'},source:{agent:'codex',path:'session-one',view:'conversation',inlineImages:false}}});
  // The same conversation with the guarded terminal on another pane sends nothing and says why; Native reconnect keeps the draft in place.
  view.unmount();guardPane='other-pane';vi.mocked(invoke).mockClear();
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(/does not run in this terminal pane/)).toBeTruthy();
  expect(guarded()).toEqual(['observe','status','prompt_stream_capability','prepare']);
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged);
  fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Run the tests'}});expect(within(screen.getByRole('alert')).queryByRole('button',{name:'Stage in terminal'})).toBeNull();
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button',{name:'Reconnect input'}));await advance(0);
  expect(staged).not.toHaveBeenCalled();expect((screen.getByRole('textbox',{name:'Draft for this terminal'}) as HTMLTextAreaElement).value).toBe('Run the tests');window.removeEventListener('lazysh-prompt-draft',staged);
  available=false;await advance(2000);expect(calls('agent_herdr_conversation')).toHaveLength(2);
  expect(screen.getAllByRole('alert').map(alert=>alert.textContent).join(' ')).toContain('Session unavailable');
  expect(transcriptReads()).toEqual([]);
});

it('follows the guarded Herdr display when its pane differs from shared focus',async()=>{
  const [sharedPane]=herdrNavigationTree.panes;
  const displayPane={...sharedPane,pane_id:'w2E:pA',terminal_id:'term-two',focused:false};
  const shared={...herdrNavigationTree.agents[0],agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value:'shared-session'}};
  const display={...shared,pane_id:displayPane.pane_id,terminal_id:displayPane.terminal_id,agent_session:{...shared.agent_session,value:'display-session'}};
  const destination={...herdrTarget,workspace:displayPane.workspace_id,tab:displayPane.tab_id,pane:displayPane.pane_id,terminal:displayPane.terminal_id};
  let observationUnavailable=false;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='multiplexer_sessions')return [{name:'owned'}];
    if(command==='herdr_tree')return {...herdrNavigationTree,panes:[sharedPane,displayPane],agents:[shared,display]};
    if(command==='herdr_chat'){
      if((args as {action:{kind:string}}).action.kind==='observe'){
        if(observationUnavailable)throw {kind:'herdr_chat_unavailable'};
        return {kind:'observed',server:'owned',destination};
      }
      return guardedHerdrChat(args,()=>destination);
    }
    if(command==='agent_herdr_conversation'){
      const {agentSessionId}=(args as {target:{agentSessionId:string}}).target;
      return page('codex',turn('Prompt',agentSessionId==='display-session'?'Displayed answer':'Shared answer'));
    }
    throw new Error('unavailable');
  });
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(calls('agent_herdr_conversation')).toEqual([expect.objectContaining({target:expect.objectContaining({
    agentSessionId:'display-session',paneId:displayPane.pane_id,terminalId:displayPane.terminal_id,
  })})]);
  expect(screen.getByText('Displayed answer')).toBeTruthy();
  expect(screen.queryByText('Shared answer')).toBeNull();
  const inputs=()=>calls('herdr_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input');
  expect(inputs()).toEqual([]);

  observationUnavailable=true;await advance(6000);
  expect(calls('agent_herdr_conversation')).not.toContainEqual(expect.objectContaining({
    target:expect.objectContaining({agentSessionId:'shared-session'}),
  }));
  expect(screen.queryByText('Shared answer')).toBeNull();
  expect(inputs()).toEqual([]);

  observationUnavailable=false;await advance(3000);
  expect(screen.getByText('Displayed answer')).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Run the tests'}});
  fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await advance(0);
  expect(inputs()).toEqual([expect.objectContaining({action:expect.objectContaining({
    input:{kind:'send',text:'Run the tests'},source:expect.objectContaining({path:'display-session'}),
  })})]);
});

it.each([{supported:true,blocked:false},{supported:false,blocked:false},{supported:false,blocked:true}])('shows the native blocking notes controls for a live managed Herdr Codex ($supported/$blocked)',async({supported,blocked})=>{
  const pane=herdrNavigationTree.agents[0],sessionId='session-one';
  const tree={...herdrNavigationTree,panes:herdrNavigationTree.panes.map(value=>({...value,agent_status:blocked?'blocked':'working'})),agents:[{...pane,agent_status:blocked?'blocked':'working',agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value:sessionId}}]};
  let rows=dialogScreen('codex-0.175.0-blocking-choices');
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    switch(command){
      case 'multiplexer_sessions':return [{name:'owned'}];
      case 'herdr_tree':return tree;
      case 'agent_snapshot':return {schemaVersion:1,sessions:[{...row('Codex','herdr:owned:'+pane.pane_id,'working'),sessionId}]};
      case 'agent_herdr_conversation':return page('codex',turn('Prompt','Verified answer'));
      case 'herdr_agent_screen':return rows;
      case 'herdr_chat':{
        const action=(args as {action:{kind:string;input?:{kind:string}}}).action;
        if(action.kind==='blocking_question_capability')return {kind:action.kind,supported};
        if(action.input?.kind==='toggle_blocking_notes')rows=dialogScreen('codex-0.175.0-blocking-empty').map(line=>line.replace('  › 2.','    2.').replace('    1.','  › 1.'));
        if(action.input?.kind==='pick')rows=['› Ask Codex to do anything'];
        return guardedHerdrChat(args,()=>({...herdrTarget,pane:pane.pane_id,terminal:pane.terminal_id}));
      }
      default:throw new Error('unavailable');
    }
  });
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);await advance(1000);await advance(500);
  expect(calls('herdr_agent_screen').length).toBeGreaterThan(0);
  const card=screen.getByRole('region',{name:blocked?'Dialog in the terminal':'Question'});
  const add=within(card).getByRole('button',{name:'Add notes or custom answer'});
  expect(add).toHaveProperty('disabled',!supported);
  expect(within(card).queryByRole('button',{name:'Show terminal'})).toBeNull();
  fireEvent.click(add);await advance(500);
  if(supported||blocked){fireEvent.click(within(card).getByRole('button',{name:'Red'}));await advance(1000);if(supported)expect(within(card).getByRole('textbox',{name:'Your notes'})).toBeTruthy();}
  const expected=supported?{kind:'toggle_blocking_notes',seen:expect.any(Array)}:blocked?{kind:'pick',rows:0,enter:true,seen:expect.any(Array)}:undefined;
  expect(calls('herdr_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input')).toEqual(expected?[expect.objectContaining({action:expect.objectContaining({kind:'input',operation:1,input:expected})})]:[]);
});

it('hides Herdr metadata and prevents selection when access is revoked',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_sessions'?[{name:'owned'}]:herdrNavigationTree);
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={vi.fn()} onShowTerminal={()=>{}}/>);
  await advance(0);fireEvent.click(within(options()).getByRole('button',{name:'Choose another agent'}));expect(screen.getByText('builder')).toBeTruthy();
  act(()=>access(true));
  expect(screen.queryByText('builder')).toBeNull();
  await advance(5000);
  expect(transcriptReads()).toEqual([]);
});

const sessionsOnlyInOptions=()=>{
  expect(screen.queryByRole('region',{name:'Last-reported agent sessions'})).toBeNull();
  fireEvent.click(within(options()).getByRole('button',{name:'Last-reported agent sessions'}));
  expect(screen.getByRole('region',{name:'Last-reported agent sessions'})).toBeTruthy();
};
it('shows an empty chat with its composer for a fresh session of this pane, then the first message when it is written',async()=>{
  host('claude',[row('Claude Code','%3'),row('Other',null)],'available',[[],turn('First prompt','First answer')]);
  await mountTmux();
  expect(screen.getByText('No messages yet')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
  // The list of sessions is not the view's content for a pane that runs an agent; it stays in the options.
  sessionsOnlyInOptions();
  await advance(2000);
  expect(screen.getByText('First prompt')).toBeTruthy();expect(screen.queryByText('No messages yet')).toBeNull();
});

it('keeps the list of sessions behind the options for a pane whose agent is known but not readable yet',async()=>{
  host('claude',[row('Claude Code','%3'),row('Other',null)],'missing',[[]]);
  await mountTmux();
  sessionsOnlyInOptions();
});

it('lists reported sessions without pane identity and reads nothing while hidden',async()=>{
  host('codex',[row('Codex','%3')],'available',[[]]);
  const view=render(<AgentView sessionId="ssh" shown={false} tmux onShowTerminal={()=>{}}/>);
  await advance(10_000);expect(invoke).not.toHaveBeenCalled();
  view.rerender(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText('No agent conversation for this terminal.')).toBeTruthy();
  expect(calls('agent_snapshot')).toHaveLength(1);
  expect(transcriptReads()).toEqual([]);
});

it('opens only the explicitly selected uniquely reported session and gives it no input authority',async()=>{
  host('codex',[row('Codex',null)],'available',[turn('First prompt','First answer')]);
  render(<AgentView sessionId="ssh" shown tmux={false} terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(transcriptReads()).toEqual([]);
  fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));await advance(0);
  expect(screen.getByText('First answer')).toBeTruthy();
  expect(screen.queryByLabelText('Transcript path')).toBeNull();
  expect(screen.queryByRole('region',{name:'Terminal input'})).toBeNull();
  expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();expect(screen.queryByRole('button',{name:'Stage in terminal'})).toBeNull();
});

it('keeps a turn-completed reported session selectable and readable',async()=>{
  const rows=[row('Codex',null,'done')];host('codex',rows,'available',[turn('Idle prompt','Idle answer')]);
  render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);expect(screen.getByText(/Last reported: Done/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));await advance(0);
  expect(screen.getByText('Idle answer')).toBeTruthy();
});

it('continues following a selected session after its turn reports done',async()=>{
  const rows=[row('Codex',null)];host('codex',rows,'available',[turn('First prompt','First answer'),turn('Next prompt','Next answer')]);
  render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));await advance(0);
  rows[0].state='done';rows[0].summary='Turn finished';await advance(2000);
  expect(screen.getByText('Next answer')).toBeTruthy();
});

it.each(['gone','changed'] as const)('suspends a selected report when it is %s',async change=>{
  const rows=[row('Codex',null)];
  host('codex',rows,'available',[turn('First prompt','First answer'),turn('Stale prompt','Stale answer')]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let changed=false;
  vi.mocked(invoke).mockImplementation((command,args,options)=>changed && change==='changed' && command==='agent_reported_history_reference'
    ? Promise.resolve({schemaVersion:1,sessionId:'Codex-session',status:'available',reference:nextReference,reportedAt:'2026-11-09T10:00:00Z',paneId:null}) : fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));await advance(0);
  changed=true;if(change==='gone')rows.splice(0);
  await advance(2000);
  expect(calls('agent_reported_conversation')).toHaveLength(1);expect(screen.queryByText('Stale answer')).toBeNull();
  expect(screen.queryByRole('region',{name:'Terminal input'})).toBeNull();
});

it('discards a selected transcript response if its report disappears during the read',async()=>{
  const rows=[row('Codex',null)];host('codex',rows,'available',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;let finish!:(value:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_conversation'
    ? new Promise(resolve=>{finish=resolve;}) : fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));await advance(0);
  rows.splice(0);await act(async()=>finish(page('codex',turn('Late prompt','Late answer'))));
  expect(screen.queryByText('Late answer')).toBeNull();expect(screen.queryByRole('region',{name:'Terminal input'})).toBeNull();
});

it('does not open a session with ambiguous IDs or missing history',async()=>{
  host('codex',[row('Codex',null),{...row('Claude Code',null),sessionId:'Codex-session'}],'available',[[]]);
  const view=render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);expect(screen.queryByRole('region',{name:'Last-reported agent sessions'})).toBeNull();
  host('codex',[row('Codex',null)],'missing',[[]]);
  view.rerender(<AgentView key="other" sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);
  await advance(0);fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));await advance(0);
  expect(within(screen.getByRole('region',{name:'Last-reported agent sessions'})).getByRole('alert').textContent).toMatch(/This session's conversation is unavailable/);
  expect(transcriptReads()).toEqual([]);expect(screen.queryByLabelText('Transcript path')).toBeNull();
});

it('drops a pending session choice when the view is hidden',async()=>{
  host('codex',[row('Codex',null)],'available',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let resolve!:(value:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_history_reference'?new Promise(done=>{resolve=done;}):fallback(command,args,options));
  const props={sessionId:'ssh',tmux:false,onShowTerminal:()=>{}};
  const view=render(<AgentView {...props} shown/>);await advance(0);
  fireEvent.click(screen.getByRole('button',{name:/Codex · \/work/}));
  view.rerender(<AgentView {...props} shown={false}/>);
  await act(async()=>resolve({schemaVersion:1,sessionId:'Codex-session',status:'available',reference,reportedAt:'2026-11-09T10:00:00Z',paneId:null}));
  expect(transcriptReads()).toEqual([]);
  view.rerender(<AgentView {...props} shown/>);await advance(0);
  expect(screen.getByRole('button',{name:/Codex · \/work/})).toHaveProperty('disabled',false);
});

const claude={...herdrNavigationTree.agents[0],agent:'claude',name:null,agent_session:{source:'herdr:claude',agent:'claude',kind:'id',value:'session-one'}};
/** The agent's pane is not the focused one: a shell pane next to it is, so the agent is a list row to pick. */
const shell={...herdrNavigationTree.panes[0],pane_id:'w2E:pS',terminal_id:'term-shell',cwd:'/work/shell',focused:true,agent_status:'idle'};
const away={...herdrNavigationTree,panes:[{...herdrNavigationTree.panes[0],focused:false},shell]};
const stock=(...agents:unknown[])=>vi.mocked(invoke).mockImplementation(async command=>{
  if(command==='multiplexer_sessions')return [{name:'owned'}];
  if(command==='herdr_tree')return {...away,agents};
  if(command==='agent_snapshot')return {schemaVersion:1,sessions:[row('Claude Code',null),row('Codex',null,'done')]};
  throw new Error('unavailable');
});

it('lists only the live Herdr agents, never the last-reported sessions of the host',async()=>{
  stock(claude);
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={vi.fn()} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByRole('region',{name:'Live Herdr agents'})).toBeTruthy();
  expect(screen.queryByRole('region',{name:'Last-reported agent sessions'})).toBeNull();
  expect(screen.queryByText(/Claude Code-session|Codex-session/)).toBeNull();
  expect(calls('agent_reported_history_reference')).toEqual([]);
  // The row says what it is: agent kind, folder, status, workspace and tab by name.
  const card=screen.getByText('/work/codex').closest('article')!;
  expect(within(card).getByText('claude')).toBeTruthy();expect(within(card).getByText('Working')).toBeTruthy();
  expect(within(card).getByText('owned · Work · Code')).toBeTruthy();
});

it('opens the agent chat when its row is clicked anywhere and still offers the exact pane',async()=>{
  stock(claude);
  vi.mocked(invoke).mockImplementation(async(command)=>command==='agent_herdr_conversation'?page('claude',turn('Prompt','Native answer')):command==='multiplexer_sessions'?[{name:'owned'}]:{...away,agents:[claude]});
  const enter=vi.fn(async()=>{});
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={enter} onShowTerminal={()=>{}}/>);
  await advance(0);
  fireEvent.click(screen.getByText('/work/codex'));await advance(0);
  const header=screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
  expect(within(header).getByText('Claude Code · codex')).toBeTruthy();expect(within(header).getByText('Working')).toBeTruthy();
  // A hand-picked agent of another pane says so, and says it again in the caveat.
  expect(within(header).getByText('Not this pane')).toBeTruthy();
  expect(screen.getByText('Native answer')).toBeTruthy();
  expect(within(screen.getByRole('region',{name:'Turn'})).getByRole('article',{name:'user'})).toBeTruthy();
  // Back and Enter wait behind the options button instead of taking a row of their own.
  expect(screen.queryByRole('button',{name:'Enter session'})).toBeNull();expect(screen.queryByRole('button',{name:'Back to sessions'})).toBeNull();
  fireEvent.click(within(options()).getByRole('button',{name:'Enter session'}));
  expect(enter).toHaveBeenCalledExactlyOnceWith('owned',{kind:'pane',workspace:'w2E',tab:'w2E:tC',pane:'w2E:pF',terminal:'term-one'},expect.anything(),expect.any(Function));
});

/** A host companion that predates `herdr-conversation`: reading any conversation fails with the update requirement. */
function oldCompanion() {
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
    if(command==='agent_herdr_conversation')throw {kind:'herdr_conversation_companion_required',message:'Update the companion'};
    return fallback(command,args,options);
  });
}
it('tells the user to update an old companion and still lets them enter the pane',async()=>{
  stock(claude);
  oldCompanion();
  const enter=vi.fn(async()=>{throw new Error('Pane is gone');});const setup=vi.fn();
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={enter} onOpenCompanion={setup} onShowTerminal={()=>{}}/>);
  await advance(0);
  fireEvent.click(screen.getByRole('button',{name:/Open conversation/}));await advance(0);
  expect(screen.getByRole('alert').textContent).toMatch(/companion on this host is too old to read agent conversations/);
  fireEvent.click(screen.getByRole('button',{name:'Host companion installation'}));expect(setup).toHaveBeenCalledTimes(1);
  fireEvent.click(within(options()).getByRole('button',{name:'Enter session'}));await advance(0);
  expect(enter).toHaveBeenCalledTimes(1);expect(screen.getAllByRole('alert').map(alert=>alert.textContent)).toContain('Pane is gone');
  // Going back returns to the live list instead of leaving a dead view.
  fireEvent.click(within(options()).getByRole('button',{name:'Back to sessions'}));await advance(0);
  expect(screen.queryByRole('group',{name:'Agent view options'})).toBeNull();
  expect(screen.getByText('/work/codex')).toBeTruthy();
});

it('explains a row without one reported conversation instead of hiding its action',async()=>{
  const shared={...claude,agent_session:{...claude.agent_session}};
  stock(shared,{...shared,pane_id:'w2E:pG',terminal_id:'term-two'},{...herdrNavigationTree.agents[0],agent:'codex',name:null,pane_id:'w2E:pH',terminal_id:'term-three'});
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='herdr_tree'?{...herdrNavigationTree,agents:[shared,{...shared,pane_id:'w2E:pG',terminal_id:'term-two'},{...herdrNavigationTree.agents[0],agent:'codex',name:null,pane_id:'w2E:pH',terminal_id:'term-three'}],panes:[...herdrNavigationTree.panes,{...herdrNavigationTree.panes[0],pane_id:'w2E:pG',terminal_id:'term-two'},{...herdrNavigationTree.panes[0],pane_id:'w2E:pH',terminal_id:'term-three'}]}:fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={vi.fn()} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getAllByText(/^No single conversation is reported for this agent/)).toHaveLength(3);
  expect(screen.queryByRole('button',{name:/Open conversation/})).toBeNull();
  expect(screen.getAllByRole('button',{name:'Enter session'})).toHaveLength(3);
});

/** A Herdr server with a Claude Code pane `w2E:p1` in `/work/one`, a Codex pane `w2E:p2` in `/work/two` and a shell pane `w2E:p3`; `focus` is the focused pane. */
function server(state:{focus:string;agents?:string[]}) {
  const place=(id:string,cwd:string)=>({...herdrNavigationTree.panes[0],pane_id:id,terminal_id:`term-${id}`,cwd,focused:state.focus===id});
  const live=(id:string,agent:'claude'|'codex',session:string)=>({...herdrNavigationTree.agents[0],agent,name:null,pane_id:id,terminal_id:`term-${id}`,agent_session:{source:`herdr:${agent}`,agent,kind:'id',value:session}});
  const agents=[live('w2E:p1','claude','session-one'),live('w2E:p2','codex','session-two')].filter(agent=>(state.agents??['w2E:p1','w2E:p2']).includes(agent.pane_id));
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='multiplexer_sessions')return [{name:'owned'}];
    if(command==='herdr_tree')return {...herdrNavigationTree,panes:[place('w2E:p1','/work/one'),place('w2E:p2','/work/two'),place('w2E:p3','/work/shell')].filter(pane=>pane.pane_id!=='w2E:p3' || true),agents};
    if(command==='agent_herdr_conversation'){const target=(args as {target:{agent:'claude'|'codex';agentSessionId:string}}).target;return page(target.agent,turn('Prompt',`Answer of ${target.agentSessionId}`));}
    if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
    throw new Error(`Unexpected ${command}`);
  });
}
const view=(extra:Partial<Parameters<typeof AgentView>[0]>={})=><AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" onEnterHerdr={vi.fn()} onShowTerminal={()=>{}} {...extra}/>;

it('shows the agent of the focused Herdr pane without a pick, and follows focus, tab and agent changes',async()=>{
  const state={focus:'w2E:p1'};server(state);
  render(view());await advance(0);
  const header=()=>screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
  expect(within(header()).getByText('Claude Code · one')).toBeTruthy();expect(screen.getByText('Answer of session-one')).toBeTruthy();
  expect(screen.queryByRole('region',{name:'Live Herdr agents'})).toBeNull();
  expect(calls('agent_herdr_conversation')).toEqual([{sessionId:'ssh',target:{agent:'claude',agentSessionId:'session-one',herdrSession:'owned',paneId:'w2E:p1',terminalId:'term-w2E:p1'}}]);
  // Focus another pane: the other agent's conversation replaces it within one poll and the old one is gone.
  state.focus='w2E:p2';await advance(3000);await advance(0);
  expect(within(header()).getByText('Codex · two')).toBeTruthy();expect(screen.getByText('Answer of session-two')).toBeTruthy();expect(screen.queryByText('Answer of session-one')).toBeNull();
  expect(calls('agent_herdr_conversation').at(-1)).toMatchObject({target:{agent:'codex',agentSessionId:'session-two',paneId:'w2E:p2'}});
  // A pane without an agent while others run: the live list, never the previous pane's chat.
  state.focus='w2E:p3';await advance(3000);await advance(0);
  expect(screen.queryByText('Answer of session-two')).toBeNull();expect(screen.getByRole('region',{name:'Live Herdr agents'})).toBeTruthy();
  expect(screen.getByText('No agent runs in the focused pane. Choose a live agent.')).toBeTruthy();
  expect(screen.getAllByRole('button',{name:/Open conversation/})).toHaveLength(2);
});

it('lets the user look at another agent and come back to the pane\'s own, keeping its draft',async()=>{
  const state={focus:'w2E:p1'};server(state);
  render(view());await advance(0);
  fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Keep this draft'}});
  fireEvent.click(within(options()).getByRole('button',{name:'Choose another agent'}));await advance(0);
  expect(screen.getByRole('region',{name:'Live Herdr agents'})).toBeTruthy();
  fireEvent.click(within(options()).getByRole('button',{name:"This pane's agent"}));await advance(0);
  expect(screen.queryByRole('region',{name:'Live Herdr agents'})).toBeNull();
  expect(screen.getByText('Answer of session-one')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toHaveProperty('value','Keep this draft');
});

/** A Herdr server whose focus moves to the pane a focus action names, as the real server does. */
function focusFollowsActions(state:{focus:string}) {
  const base=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
    if(command==='herdr_action'){state.focus=(args as {action:{target:string}}).action.target;return {};}
    return base(command,args,options);
  });
}
it('focuses the pane of an agent chosen in the Agent view so its composer shows',async()=>{
  const state={focus:'w2E:p3'};server(state);
  focusFollowsActions(state);
  render(view());await advance(0);
  expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  fireEvent.click(within(screen.getByText('/work/two').closest('article')!).getByRole('button',{name:/Open conversation/}));await advance(0);await advance(0);
  expect(calls('herdr_action')).toEqual([{sessionId:'ssh',name:'owned',action:{type:'focusPane',target:'w2E:p2'}}]);
  expect(screen.getByText('Answer of session-two')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
  expect(screen.queryByText('Not this pane')).toBeNull();
});

it('switches agent from the header switcher: marks the current one, focuses the pane and shows its composer',async()=>{
  const state={focus:'w2E:p1'};server(state);
  focusFollowsActions(state);
  render(view());await advance(0);
  const trigger=screen.getByRole('button',{name:/^Switch agent/});
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(trigger);
  const list=screen.getByRole('group',{name:'Switch agent'});
  const rows=within(list).getAllByRole('button');
  expect(rows).toHaveLength(2);
  expect(rows[0].getAttribute('aria-current')).toBe('true');expect(rows[1].getAttribute('aria-current')).toBeNull();
  expect(rows[1].textContent).toContain('Working');
  fireEvent.click(rows[1]);await advance(0);await advance(0);
  expect(screen.queryByRole('group',{name:'Switch agent'})).toBeNull();
  expect(calls('herdr_action')).toEqual([{sessionId:'ssh',name:'owned',action:{type:'focusPane',target:'w2E:p2'}}]);
  expect(screen.getByText('Answer of session-two')).toBeTruthy();
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/^Switch agent/}));
  expect(within(screen.getByRole('group',{name:'Switch agent'})).getAllByRole('button')[1].getAttribute('aria-current')).toBe('true');
  fireEvent.keyDown(screen.getByRole('group',{name:'Switch agent'}),{key:'Escape'});
  expect(screen.queryByRole('group',{name:'Switch agent'})).toBeNull();
});

it('names the header and every switcher row by the session: a rename first, then the reported title, and no name keeps the plain row',async()=>{
  const state={focus:'w2E:p1'};server(state);
  const base=vi.mocked(invoke).getMockImplementation()!;
  const titled=(sessionId:string,agent:string,title?:string)=>({...row(agent,null),sessionId,project:'/work/one',...(title?{title}:{})});
  let reports=[titled('session-one','Claude Code','Migrate the billing tables'),titled('session-two','Codex','Write the release notes')];
  vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='agent_snapshot'?{schemaVersion:1,sessions:reports}:base(command,args,options));
  render(view({hostKey:'host-1'}));await advance(0);
  const header=()=>screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
  expect(within(header()).getByText('Migrate the billing tables')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/^Switch agent/}));
  const rows=()=>within(screen.getByRole('group',{name:'Switch agent'})).getAllByRole('button');
  expect(rows().map(item=>item.querySelector('strong')!.textContent)).toEqual(['Migrate the billing tables','Write the release notes']);
  expect(rows()[1].querySelector('small')!.textContent).toBe('Working · two');
  fireEvent.keyDown(screen.getByRole('group',{name:'Switch agent'}),{key:'Escape'});
  // A rename shows at once and wins over the reported title.
  act(()=>saveName('host-1',{agent:'Claude Code',sessionId:'session-one'},'My billing job'));
  expect(within(header()).getByText('My billing job')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:/^Switch agent/}));
  expect(rows()[0].querySelector('strong')!.textContent).toBe('My billing job');
  fireEvent.keyDown(screen.getByRole('group',{name:'Switch agent'}),{key:'Escape'});
  // A session named by two reports, or by none (an old companion), keeps today's text.
  reports=[titled('session-one','Claude Code','Migrate the billing tables'),titled('session-one','Claude Code','Another'),titled('session-two','Codex')];
  await advance(5000);
  saveName('host-1',{agent:'Claude Code',sessionId:'session-one'},'');
  await advance(0);
  fireEvent.click(screen.getByRole('button',{name:/^Switch agent/}));
  expect(rows().map(item=>item.querySelector('strong')!.textContent)).toEqual(['claude','codex']);
  expect(within(header()).getByText('Claude Code · one')).toBeTruthy();
});

it('opens the switcher with its shortcut only when there is another agent to switch to',async()=>{
  const state={focus:'w2E:p1',agents:['w2E:p1']};server(state);
  render(view());await advance(0);
  fireEvent.keyDown(window,{key:'L',ctrlKey:true,shiftKey:true});
  expect(screen.queryByRole('group',{name:'Switch agent'})).toBeNull();
});

it('drops a hand-picked conversation when focus moves to another pane',async()=>{
  const state={focus:'w2E:p3'};server(state);
  render(view());await advance(0);
  fireEvent.click(within(screen.getByText('/work/two').closest('article')!).getByRole('button',{name:/Open conversation/}));await advance(0);
  expect(screen.getByText('Answer of session-two')).toBeTruthy();
  state.focus='w2E:p1';await advance(3000);await advance(0);
  expect(screen.queryByText('Answer of session-two')).toBeNull();expect(screen.getByText('Answer of session-one')).toBeTruthy();
  expect(screen.queryByText('Not this pane')).toBeNull();
});

it('offers native launch review when no agent runs, without staging a command',async()=>{
  const state={focus:'w2E:p3',agents:[] as string[]};server(state);
  const shown=vi.fn(),staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged);
  render(view({herdrLaunch:true,onShowTerminal:shown}));await advance(0);
  expect(screen.getByText('No agent is running in this session.')).toBeTruthy();expect(screen.queryByRole('region',{name:'Live Herdr agents'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Start Codex'})).toBeNull();expect(staged).not.toHaveBeenCalled();
  window.removeEventListener('lazysh-prompt-draft',staged);
  expect(calls('herdr_action')).toEqual([]);expect(calls('agent_herdr_conversation')).toEqual([]);
  // The launcher flow of the Herdr workspace dialog opens with "start an agent" already chosen.
  fireEvent.click(screen.getByRole('button',{name:'Start an agent'}));
  const dialog=screen.getByRole('dialog',{name:'New Herdr workspace'});
  expect((within(dialog).getByRole('radio',{name:'Yes, start an agent'}) as HTMLInputElement).checked).toBe(true);
  expect(within(screen.getByRole('region',{name:'Agent view'})).queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('keeps the linked reader and its draft while the view is hidden, without showing it until the pane is read again',async()=>{
  const state={focus:'w2E:p1'};server(state);
  const rendered=render(view());await advance(0);
  fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Keep this draft'}});
  rendered.rerender(view({shown:false}));await advance(5000);
  rendered.rerender(view());
  // Until Herdr answers again nothing is known about the focused pane, so nothing of the old chat is shown.
  expect(document.querySelector('section.chat-panel')!.hasAttribute('hidden')).toBe(true);
  await advance(0);
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toHaveProperty('value','Keep this draft');
  expect(screen.getByText('Answer of session-one')).toBeTruthy();
  // The pane moved on while hidden: the draft goes with the old conversation and the new one shows.
  rendered.rerender(view({shown:false}));state.focus='w2E:p2';rendered.rerender(view());await advance(0);
  expect(screen.getByText('Answer of session-two')).toBeTruthy();expect(screen.queryByText('Answer of session-one')).toBeNull();
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toHaveProperty('value','');
});

it('keeps asking Herdr only while shown, every 3 seconds',async()=>{
  const state={focus:'w2E:p1'};server(state);
  const rerender=render(view({shown:false}));await advance(10_000);expect(invoke).not.toHaveBeenCalled();
  rerender.rerender(view());await advance(0);const first=calls('herdr_tree').length;expect(first).toBe(1);
  await advance(3000);expect(calls('herdr_tree')).toHaveLength(first+1);
  rerender.rerender(view({shown:false}));const idle=calls('herdr_tree').length;await advance(10_000);expect(calls('herdr_tree')).toHaveLength(idle);
});

it('keeps the update-your-companion message and button for the linked agent of an old companion',async()=>{
  const state={focus:'w2E:p1'};server(state);
  oldCompanion();
  const setup=vi.fn();
  render(view({onOpenCompanion:setup}));await advance(0);
  expect(screen.getByRole('alert').textContent).toMatch(/companion on this host is too old to read agent conversations/);
  fireEvent.click(screen.getByRole('button',{name:'Host companion installation'}));expect(setup).toHaveBeenCalledTimes(1);
});

/** The Herdr server of `server`, with the agent of the focused pane not yet reporting a session while `unreported.on`. */
function unreportedPane(unreported:{on:boolean}){
  const state={focus:'w2E:p1'};server(state);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
    const tree=await fallback(command,args,options) as {agents?:{pane_id:string;agent_session?:unknown}[]};
    return command==='herdr_tree'&&unreported.on?{...tree,agents:tree.agents!.map(agent=>agent.pane_id==='w2E:p1'?{...agent,agent_session:undefined}:agent)}:tree;
  });
}

it('shows an empty chat, not the agents, while the agent of the focused pane has not reported a session, and opens the conversation once it does',async()=>{
  const unreported={on:true};unreportedPane(unreported);
  render(view());await advance(0);
  expect(screen.getByText('No messages yet')).toBeTruthy();expect(screen.getByText(/^Waiting for Claude Code to start its live session/)).toBeTruthy();
  expect(calls('agent_herdr_conversation')).toEqual([]);expect(screen.queryByRole('region',{name:'Live Herdr agents'})).toBeNull();
  unreported.on=false;await advance(3000);
  expect(calls('agent_herdr_conversation').length).toBeGreaterThan(0);expect(screen.queryByText(/^Waiting for Claude Code/)).toBeNull();
});

it('lists the live agents from the options while the focused pane waits for its agent session',async()=>{
  unreportedPane({on:true});
  render(view());await advance(0);
  fireEvent.click(within(options()).getByRole('button',{name:'Choose another agent'}));
  expect(screen.getByRole('region',{name:'Live Herdr agents'})).toBeTruthy();expect(screen.queryByText('No messages yet')).toBeNull();
});

it('binds on the next poll once a conversation missing at first is reported',async()=>{
  host('codex',[row('Codex','%3')],['missing','available'],[turn('First prompt','First answer')]);
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText(/^The last Codex report names this pane, but its conversation is unavailable/)).toBeTruthy();
  await advance(5000);await advance(0);
  expect(screen.queryByText(/^The last Codex report names this pane/)).toBeNull();
  expect(within(screen.getByRole('region',{name:'Turn'})).getByText('First answer')).toBeTruthy();
  const before=calls('agent_reported_history_reference').length;
  // An available report is checked again because it can expire.
  await advance(5000);
  expect(calls('agent_reported_history_reference').length).toBeGreaterThan(before);
});

it('moves to the conversation a rewind in the TUI started, and drops the answers it left',async()=>{
  // Codex ends the rollout it rewinds and resumes the same session id in a new one: the companion issues a new reference for it.
  host('codex',[row('Codex','%3')],'available',[]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let rewound=false;
  vi.mocked(invoke).mockImplementation((command,args,options)=>{
    if(command==='agent_reported_history_reference')return Promise.resolve({schemaVersion:1,sessionId:'Codex-session',status:'available',reference:rewound?nextReference:reference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'});
    if(command==='agent_reported_conversation')return Promise.resolve(page('codex',(args as {reference:string}).reference===reference?[...turn('First prompt','First answer'),...turn('Second prompt','Abandoned answer')]:[...turn('First prompt','First answer'),...turn('Second prompt edited','Edited answer')]));
    return fallback(command,args,options);
  });
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText('Abandoned answer')).toBeTruthy();
  rewound=true;await advance(5000);await advance(0);
  expect(screen.getByText('Edited answer')).toBeTruthy();
  expect(screen.queryByText('Abandoned answer')).toBeNull();
  expect(screen.getByText('First answer')).toBeTruthy();
  expect(calls('agent_reported_conversation').at(-1)).toMatchObject({agent:'codex',reference:nextReference});
});

it('suspends a stale tmux binding and restores its draft when history returns',async()=>{
  const next=nextReference;
  host('codex',[row('Codex','%3')],'available',[turn('First prompt','First answer')]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let phase:'initial'|'missing'|'returned'='initial',reads=0;
  let finishOld!:(value:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args,options)=>{
    if(command==='agent_reported_conversation' && ++reads===2)return new Promise(resolve=>{finishOld=resolve;});
    if(command!=='agent_reported_history_reference')return fallback(command,args,options);
    return Promise.resolve(phase==='missing'?{schemaVersion:1,sessionId:'Codex-session',status:'missing'}:
      {schemaVersion:1,sessionId:'Codex-session',status:'available',reference:phase==='initial'?reference:next,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'});
  });
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Keep this draft'}});
  await advance(2000);phase='missing';await advance(3000);
  expect(screen.getByText(/^The last Codex report names this pane, but its conversation is unavailable/)).toBeTruthy();
  expect(screen.queryByRole('region',{name:'Terminal input'})).toBeNull();
  await act(async()=>finishOld(page('codex',turn('Stale prompt','Stale answer'))));
  const count=calls('agent_reported_conversation').length;await advance(2000);expect(calls('agent_reported_conversation')).toHaveLength(count);
  phase='returned';await advance(3000);await advance(0);
  expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toHaveProperty('value','Keep this draft');
  expect(screen.queryByText('Stale answer')).toBeNull();
  expect(calls('agent_reported_conversation').at(-1)).toMatchObject({sessionId:'ssh',agent:'codex',reference:next});
  expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
});

it('suspends tmux input if the pane snapshot fails after binding',async()=>{
  host('codex',[row('Codex','%3')],'available',[turn('First prompt','First answer')]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let offline=false;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='tmux_chat' && offline?Promise.reject(new Error('offline')):fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);expect(screen.getByRole('region',{name:'Terminal input'})).toBeTruthy();
  offline=true;await advance(5000);expect(screen.queryByRole('region',{name:'Terminal input'})).toBeNull();
  const count=calls('agent_reported_conversation').length;await advance(2000);expect(calls('agent_reported_conversation')).toHaveLength(count);
});


it.each(['pane','report','history'] as const)('discards a tmux transcript if its %s changes before the reply',async change=>{
  const rows=[row('Codex','%3')];host('codex',rows,'available',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;let finish!:(value:unknown)=>void,pane='%3',changed=false;
  vi.mocked(invoke).mockImplementation((command,args,options)=>{
    if(command==='agent_reported_conversation')return new Promise(resolve=>{finish=resolve;});
    if(command==='tmux_chat' && (args as {action:{kind:string}}).action.kind==='snapshot')return Promise.resolve({...tmuxChatSnapshot,destination:{...tmuxChatSnapshot.destination,paneId:pane}});
    if(command==='agent_reported_history_reference' && changed && change==='history')return Promise.resolve({schemaVersion:1,sessionId:'Codex-session',status:'available',reference:nextReference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'});
    return fallback(command,args,options);
  });
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);changed=true;if(change==='pane')pane='%4';if(change==='report')rows.splice(0);
  await act(async()=>finish(page('codex',turn('Stale prompt','Stale answer'))));
  expect(screen.queryByText('Stale answer')).toBeNull();expect(screen.queryByRole('region',{name:'Terminal input'})).toBeNull();
});

describe('reading tools',()=>{
  const markdown='Use this:\n\n```sh\nbun run build\n```\n';
  const messages=[
    {id:'p',role:'user',blocks:[{type:'text',text:'How do I build?'}]},
    {id:'t',role:'assistant',blocks:[{type:'tool_use',id:'c',name:'Bash',text:'ls dist'}]},
    {id:'r',role:'tool',blocks:[{type:'tool_result',id:'c',text:'needle-in-output'}]},
    {id:'a',role:'assistant',blocks:[{type:'text',text:markdown}]},
  ];
  const mount=async()=>{
    host('claude',[row('Claude Code','%3')],'available',[messages]);
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);
  };
  beforeEach(()=>{localStorage.clear();});

  it('copies the original Markdown of a message and the exact text of a code block',async()=>{
    const writeText=vi.fn(async()=>{});Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    await mount();
    const answer=screen.getAllByRole('article',{name:'assistant'}).at(-1)!;
    await act(async()=>{fireEvent.click(within(answer).getByRole('button',{name:'Copy message'}));});
    expect(writeText).toHaveBeenLastCalledWith(markdown);
    expect(within(answer).getByRole('button',{name:'Copied'})).toBeTruthy();
    await act(async()=>{fireEvent.click(within(answer).getByRole('button',{name:'Copy code'}));});
    expect(writeText).toHaveBeenLastCalledWith('bun run build');
  });

  it('says so when the clipboard is unavailable',async()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:vi.fn(async()=>{throw new Error('denied');})}});
    await mount();
    const answer=screen.getAllByRole('article',{name:'assistant'}).at(-1)!;
    await act(async()=>{fireEvent.click(within(answer).getByRole('button',{name:'Copy message'}));});
    expect(within(answer).getByRole('button',{name:'Clipboard unavailable'})).toBeTruthy();
  });

  it('finds a match inside a folded tool row, opens it, and steps between matches',async()=>{
    Element.prototype.scrollIntoView=vi.fn();
    await mount();
    const activity=document.querySelector('details.agent-turn-activity')!;
    expect(activity.hasAttribute('open')).toBe(false);
    fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
    fireEvent.click(within(screen.getByRole('group',{name:'Agent view options'})).getByRole('button',{name:'Search conversation'}));
    const search=screen.getByRole('search',{name:'Search conversation'});
    fireEvent.change(within(search).getByRole('searchbox'),{target:{value:'NEEDLE'}});
    expect(within(search).getByRole('status').textContent).toBe('1 of 1');
    expect(activity.hasAttribute('open')).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    fireEvent.change(within(search).getByRole('searchbox'),{target:{value:'build'}});
    expect(within(search).getByRole('status').textContent).toBe('2 of 2');
    fireEvent.click(within(search).getByRole('button',{name:'Previous match'}));
    expect(within(search).getByRole('status').textContent).toBe('1 of 2');
    fireEvent.change(within(search).getByRole('searchbox'),{target:{value:'absent'}});
    expect(within(search).getByRole('status').textContent).toBe('No matches');
    fireEvent.click(within(search).getByRole('button',{name:'Close search'}));
    expect(screen.queryByRole('search')).toBeNull();
  });

  it('hides tool work in Conversation only and remembers the choice for this terminal',async()=>{
    await mount();
    expect(document.querySelector('details.agent-turn-activity')).toBeTruthy();
    const toggle=within(options()).getByRole('button',{name:'Conversation only'});
    expect(toggle.getAttribute('aria-pressed')).toBe('false');fireEvent.click(toggle);
    expect(screen.getByRole('region',{name:'Agent view'}).getAttribute('data-history')).toBe('conversation');
    cleanup();
    await mount();
    expect(screen.getByRole('region',{name:'Agent view'}).getAttribute('data-history')).toBe('conversation');
  });
});

describe('waiting for the user',()=>{
  const reported=(summary:string,state:string,minutes:number,pane:string|null=null)=>({...row('Claude Code',pane,state),sessionId:`s-${summary}`,summary,updatedAt:new Date(Date.now()-minutes*60_000).toISOString()});
  const header=()=>screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
  it.each([
    ['Bash','Waiting for your approval'],['AskUserQuestion','Waiting for your answer'],['ExitPlanMode','Waiting for your plan decision'],['Agent needs attention','Waiting for you'],
  ])('names a %s report in the header with how long it waits',async(summary,label)=>{
    host('claude',[reported(summary,'needs_attention',5,'%3')],'available',[turn('Prompt','Answer')]);
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(header().textContent).toContain(`${label} · 5 min. ago`);
  });
  it('keeps the plain state for a failed turn',async()=>{
    host('claude',[reported('Turn failed','needs_attention',5,'%3')],'available',[turn('Prompt','Answer')]);
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(within(header()).getByText('Attention')).toBeTruthy();expect(header().textContent).not.toContain('Waiting');
  });
  it('counts the waiting sessions and lists the longest waiting first',async()=>{
    host('claude',[reported('Working','working',1),reported('Bash','needs_attention',3),reported('AskUserQuestion','needs_attention',9)],'available',[turn('Prompt','Answer')]);
    render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
    await advance(0);
    const list=screen.getByRole('region',{name:'Last-reported agent sessions'});
    expect(within(list).getByRole('status').textContent).toBe('2 waiting for you');
    const buttons=within(list).getAllByRole('button').map(button=>button.textContent);
    expect(buttons[0]).toContain('Waiting for your answer · 9 min. ago');expect(buttons[1]).toContain('Waiting for your approval · 3 min. ago');expect(buttons[2]).toContain('Last reported: Working');
  });
});

it('shows how long the agent has waited from the recorded start of the wait, not its last report',async()=>{
  const minutes=(count:number)=>new Date(Date.now()-count*60_000).toISOString();
  host('claude',[{...row('Claude Code','%3','needs_attention'),summary:'Agent needs attention',waiting:'question',waitingSince:minutes(12),updatedAt:minutes(1)}],'available',[turn('Prompt','Answer')]);
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByRole('region',{name:'Agent view'}).querySelector('header')!.textContent).toContain('Waiting for your answer · 12 min. ago');
});
/** A Codex conversation whose recorded goal is whatever the returned setter last gave it. */
const goalConversation=async(first: unknown)=>{
  host('codex',[row('Codex','%3')],'available',[turn('First','Done')]);
  const base=vi.mocked(invoke).getMockImplementation()!;
  let goal=first;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    const reply=await base(command,args);
    return command==='agent_reported_conversation'?{...(reply as object),session:goal?{goal}:undefined}:reply;
  });
  await mountTmux();
  return async(next: unknown)=>{goal=next;await advance(3000);};
};
it('shows the current Codex goal, follows changes, and removes it when cleared',async()=>{
  const follow=await goalConversation({objective:'Ship the fix',status:'active',tokensUsed:12,tokenBudget:100,timeUsedSeconds:120});
  expect(screen.getByText('Goal · Active · Ship the fix')).toBeTruthy();
  fireEvent.click(screen.getByText('Goal · Active · Ship the fix'));
  expect(screen.getByText('12 / 100 tokens')).toBeTruthy();
  expect(screen.getByText('2 min elapsed')).toBeTruthy();
  await follow({objective:'Release',status:'paused'});
  expect(screen.getByText('Goal · Paused · Release')).toBeTruthy();
  await follow(undefined);
  expect(screen.queryByText(/Goal ·/)).toBeNull();
});
// The goals the companion reads from what each CLI itself recorded (`apps/agent/tests/recorded_goals.rs`); the row is
// the same for every agent.
it.each(Object.entries(recordedGoals))('shows the recorded %s goal after every step of its session',async(_agent,steps)=>{
  const follow=await goalConversation(steps[0].goal);
  const labels: Record<string,string>={active:'Active',paused:'Paused',complete:'Complete'};
  for (const [index,{goal}] of steps.entries()) {
    if (index) await follow(goal);
    if (goal) expect(screen.getByText(`Goal · ${labels[goal.status]} · ${goal.objective}`)).toBeTruthy();
    else expect(screen.queryByText(/Goal ·/)).toBeNull();
  }
});

describe('session info sheet',()=>{
  const withInfo=async(info:unknown,onShowTerminal=()=>{})=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('Plan the work','Here is the plan.')]);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{if(command==='agent_approvals')return {schemaVersion:1,requests:[]};const reply=await base(command,args);return command==='agent_reported_conversation'?{...(reply as object),session:{model:'claude-opus-5-5',info}}:reply;});
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={onShowTerminal}/>);await advance(0);
  };

  it('lists MCP servers with their state, skills, agents and instruction files in its native read-only sheet',async()=>{
    const showTerminal=vi.fn();
    await withInfo({mcp:[{name:'ai-memory',state:'connected',toolCount:20},{name:'codegraph',state:'failed'}],skills:['handoff','retrieval'],agents:['Explore'],
      instructionFiles:[{name:'.claude/CLAUDE.md',kind:'User'},{name:'app/CLAUDE.md',kind:'Project'}]},showTerminal);
    expect(screen.queryByRole('dialog',{name:'Session info'})).toBeNull();
    fireEvent.click(within(options()).getByRole('button',{name:'Session info'}));
    const sheet=within(screen.getByRole('dialog',{name:'Session info'}));
    expect(sheet.getByText('ai-memory').closest('li')!.textContent).toBe('ai-memoryConnected · 20 tools');
    expect(sheet.getByText('codegraph').closest('li')!.textContent).toBe('codegraphFailed to connect');
    expect(sheet.getByText('MCP servers').textContent).toBe('MCP servers · 2');
    expect(sheet.getAllByRole('code').map(node=>node.textContent)).toEqual(['handoff','retrieval','Explore']);
    expect(sheet.getByText('.claude/CLAUDE.md').closest('li')!.textContent).toBe('.claude/CLAUDE.mdUser');
    expect(sheet.getByText(/Read-only/)).toBeTruthy();
    expect(sheet.queryByRole('button',{name:'Terminal'})).toBeNull();
    expect(sheet.getByText(/Read-only/).textContent).not.toMatch(/terminal/i);
    fireEvent.click(sheet.getByRole('button',{name:'Close session info'}));
    expect(showTerminal).not.toHaveBeenCalled();expect(screen.queryByRole('dialog',{name:'Session info'})).toBeNull();
  });

  it('closes with Escape and offers nothing when the companion recorded no roster or sent a malformed one',async()=>{
    await withInfo({mcp:[{name:'ai-memory',state:'connected'}]});
    fireEvent.click(within(options()).getByRole('button',{name:'Session info'}));
    fireEvent.keyDown(screen.getByRole('dialog',{name:'Session info'}),{key:'Escape'});
    expect(screen.queryByRole('dialog',{name:'Session info'})).toBeNull();
    cleanup();
    await withInfo({mcp:[{name:'x',state:'exploded'},{state:'connected'}],skills:[42,'bad\u001bname'],instructionFiles:'nope'});
    expect(within(options()).queryByRole('button',{name:'Session info'})).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();expect(screen.getByText('Here is the plan.')).toBeTruthy();
  });
});
describe('Cline pane',()=>{
  // The companion's output for a session recorded from Cline CLI 3.0.77; the hook report names its first message.
  const session=clinePage.messages[0].id,path='/home/user/.cline/data/sessions/recorded/recorded.messages.json';
  const found={schemaVersion:1,agent:'cline',sessions:[{path,name:'recorded',sessionId:session}],truncated:false};

  it('renders the recorded conversation found by the reported id and takes the box text into the composer, typing nothing into the terminal',async()=>{
    discoveryHost([{...row('Cline CLI','%3'),sessionId:session}],found,[clinePage]);
    const pane=fakeTerminal(onTmux(dialogScreen('cline-3.0.77-input-typed')));
    render(<AgentView sessionId="ssh" shown tmux terminal={pane.terminal} terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);await advance(0);
    expect(screen.getByText('please list the files')).toBeTruthy();
    expect(screen.getByText('ask me')).toBeTruthy();
    expect(calls('agent_transcripts')[0]).toEqual({sessionId:'ssh',agent:'cline'});
    expect(calls('agent_transcript')[0]).toMatchObject({agent:'cline',path,view:'conversation'});
    const field=within(screen.getByRole('region',{name:'Message composer'})).getByRole('textbox') as HTMLTextAreaElement;
    expect(field.value).toBe('hello world');
    // The keys that edit Cline's box are unchecked: an edit in the composer stays there, and it cannot be sent.
    fireEvent.change(field,{target:{value:'hello world again'}});await advance(2000);
    expect(field.value).toBe('hello world again');
    expect((screen.getByRole('button',{name:'Send to the agent'}) as HTMLButtonElement).disabled).toBe(true);
    expect(calls('tmux_chat').every(args=>(args as {action:{kind:string}}).action.kind==='snapshot')).toBe(true);
  });
});

describe('OpenCode pane',()=>{
  // The companion's own output for a real OpenCode session; the hook report names the same session id.
  const opencodeRow=(session=opencodeSession)=>({...row('OpenCode','%3'),sessionId:session});
  const mount=async(rows:unknown[],discovered:unknown=opencodeDiscovery,page:unknown=opencodePage)=>{discoveryHost(rows,discovered,[page]);await mountTmux();};
  /** The OpenCode service behind the model badge: the models it lists, and what it answers a switch with. */
  const modelService=(models:unknown[],outcome?:unknown)=>{
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>command==='agent_models_list'
      ?{schemaVersion:1,agent:'opencode',models,capability:{version:1,canModel:true,canEffort:true,midTurn:'queue',mechanism:'openCodeService'},actions:{listModels:true,setModel:true,setEffort:true}}
      :command==='agent_models_set'?outcome:base(command,args));
  };
  const standModel=(id:string,name:string)=>({id:`stand/${id}`,name,group:'stand',reportedAs:id,efforts:[{id:'low'},{id:'high'}]});
  const standModels=[standModel('alpha','Alpha Model'),standModel('beta','Beta Model')];


  it('switches the session by its id through the model badge in Zellij, naming the pane whose screen the host reads back',async()=>{
    discoveryHost([{...opencodeRow(),paneId:'zellij:work:7'}],opencodeDiscovery,[{...opencodePage,session:{model:'gpt-5',effort:'low'}}]);
    modelService([{id:'openai/gpt-5',name:'GPT-5',group:'openai',reportedAs:'gpt-5',efforts:[{id:'low'},{id:'high'}]}],{schemaVersion:1,result:'applied',observed:{model:'openai/gpt-5',effort:'high'}});
    render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={{backend:'zellij',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'opencode',paneId:'zellij:work:7',server:undefined,agentSessionId:opencodeSession}]);
    fireEvent.click(screen.getByRole('button',{name:'Model GPT-5, effort low. Change'}));await advance(0);
    fireEvent.click(within(screen.getByRole('dialog',{name:'Model and effort'})).getByRole('radio',{name:'high'}));await advance(0);
    expect(calls('agent_models_set')).toEqual([{sessionId:'ssh',agent:'opencode',paneId:'zellij:work:7',server:undefined,agentSessionId:opencodeSession,model:'openai/gpt-5',effort:'high'}]);
    expect(screen.getByRole('button',{name:'Model GPT-5, effort high. Change'})).toBeTruthy();
  });
  it('shows the model a /models pick put under the OpenCode box before the session records it, over the badge the next message will replace',async()=>{
    // Its own session: the recorded box holds typed text, which the composer keeps as that conversation's draft.
    discoveryHost([opencodeRow(opencodeToolSession)],{...opencodeDiscovery,sessions:[{...opencodeDiscovery.sessions[0],sessionId:opencodeToolSession}]},[{...opencodeToolPage,session:{model:'beta',effort:'high'}}]);
    modelService(standModels);
    // Real 2.6.7 screens: the session row still held Beta, high after Alpha was picked in the TUI.
    const pane=fakeTerminal(dialogScreen('opencode-2.6.7-model-row-picked'));
    await mountOnTerminal(pane);
    const header=screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
    expect(screen.getByRole('button',{name:'Model Alpha Model. Change'})).toBeTruthy();
    expect(header.querySelector('.agent-pill-model')!.textContent).toBe('alpha');
    // The row names the agent too: a switch back to build shows before the next reply records it.
    expect(within(header).getByTitle('Mode').textContent).toBe('build');
    for(const [name,label] of [['variant','Model Beta Model, effort low. Change'],['narrow','Model Beta Model, effort low. Change']]){
      pane.set(dialogScreen(`opencode-2.6.7-model-row-${name}`));await advance(200);
      expect(screen.getByRole('button',{name:label})).toBeTruthy();
      expect(header.querySelector('.agent-pill-model')!.textContent).toBe('beta');
    }
    // A screen with no model row (a prompt over the box) keeps what it last named.
    pane.set(['  Permission required']);await advance(200);
    expect(screen.getByRole('button',{name:'Model Beta Model, effort low. Change'})).toBeTruthy();
  });

  // The companion has no screen for these terminals (#5489): the app's own read of the row is the only check.
  const launched='0123456789abcdef0123456789abcdef';
  it.each([
    ['over rmux','applied','%3',{paneServer:'rmux:lab',terminalInput:{backend:'rmux' as const,hostLabel:'host',terminalLabel:'work'}}],
    ['with no multiplexer','queued',`lazysh:${launched}`,{launchedTerminal:launched}],
  ])('does not show a switch %s as %s while the row under the box still names the /models pick',async(_terminal,result,paneId,props)=>{
    discoveryHost([{...opencodeRow(opencodeToolSession),paneId,paneServer:'paneServer' in props?props.paneServer:undefined}],{...opencodeDiscovery,sessions:[{...opencodeDiscovery.sessions[0],sessionId:opencodeToolSession}]},[{...opencodeToolPage,session:{model:'beta',effort:'high'}}]);
    modelService(standModels,{schemaVersion:1,result,observed:{model:'stand/beta'}});
    const pane=fakeTerminal(dialogScreen('opencode-2.6.7-model-row-picked'));
    render(<AgentView sessionId="ssh" shown tmux={false} {...props} terminal={pane.terminal} onShowTerminal={()=>{}}/>);
    await advance(0);await advance(0);await advance(400);
    fireEvent.click(screen.getByRole('button',{name:'Model Alpha Model. Change'}));await advance(0);
    const picker=screen.getByRole('dialog',{name:'Model and effort'});
    fireEvent.click(within(picker).getByRole('option',{name:'Beta Model'}));await advance(0);
    expect(calls('agent_models_set')).toHaveLength(1);
    expect(within(picker).getByRole('status').textContent).toContain('the agent did not confirm');
    // The TUI draws the asked model: the answer stands.
    pane.set(dialogScreen('opencode-2.6.7-model-row-variant').map(line=>line.replace(' · low','')));await advance(200);
    expect(screen.queryByRole('dialog',{name:'Model and effort'})).toBeNull();
    expect(screen.queryByText(/the agent did not confirm/)).toBeNull();
    expect(screen.getByRole('button',{name:'Model Beta Model. Change'})).toBeTruthy();
  });

  it('binds from the hook report of this pane through its database and reads the session',async()=>{
    await mount([opencodeRow()]);
    expect(screen.getByText('reply with the single word ok')).toBeTruthy();
    expect(screen.getByText('ok')).toBeTruthy();
    expect(calls('agent_transcripts')[0]).toEqual({sessionId:'ssh',agent:'opencode'});
    expect(calls('agent_transcript')[0]).toMatchObject({agent:'opencode',path:opencodeDatabase,transcriptSessionId:opencodeSession,view:'conversation'});
    expect(calls('agent_reported_history_reference')).toEqual([]);
  });

  it('draws the shell command OpenCode ran as a tool card with its output, from a recorded session',async()=>{
    const found={...opencodeDiscovery,sessions:[{...opencodeDiscovery.sessions[0],sessionId:opencodeToolSession}]};
    await mount([opencodeRow(opencodeToolSession)],found,opencodeToolPage);
    await openFolds();
    const card=screen.getByText('shell').closest('details')!;
    expect(card.getAttribute('data-status')).toBe('ok');
    expect(card.textContent).toContain('cat notes.txt');
    expect(card.querySelector('[aria-label="Output"]')!.textContent).toBe('hello');
    expect(screen.getAllByText('hello').length).toBeGreaterThan(1);
    // The footer facts the companion read from the same database: the model and the context in use, and the `build` agent as the mode chip.
    const header=screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
    expect(header.textContent).toContain('big-pickle');
    expect(header.textContent).toContain('15K tokens used');
    expect(header.querySelector('[data-mode]')!.textContent).toBe('build');
  });

  it('sends the prompt through the guarded input with its database session, and Stop is two Escapes a moment apart',async()=>{
    await mount([opencodeRow()]);
    fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'Run the tests'}});await advance(0);
    fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await advance(0);
    const inputs=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;input?:{kind:string;text?:string};source?:unknown}}).action).filter(action=>action.kind==='input');
    expect(inputs().map(action=>action.input)).toEqual([{kind:'send',text:'Run the tests'}]);
    expect(inputs()[0]).toMatchObject({source:{agent:'opencode',path:opencodeDatabase,transcriptSessionId:opencodeSession,view:'conversation'}});
    fireEvent.click(screen.getByRole('button',{name:'Request stop'}));
    fireEvent.click(screen.getByRole('button',{name:'Tap again to stop the agent'}));await advance(0);
    expect(inputs().map(action=>action.input?.kind)).toEqual(['send','request_stop']);
    await advance(400);
    expect(inputs().map(action=>action.input?.kind)).toEqual(['send','request_stop','request_stop']);
  });

  it('keeps the pane in its native partial state when its session is not in the database',async()=>{
    await mount([opencodeRow()],{...opencodeDiscovery,sessions:[]});
    expect(screen.getByText(/conversation/i)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(transcriptReads()).toEqual([]);
  });

  it('retires the view when the pane is taken over by another session',async()=>{
    await mount([opencodeRow()]);
    expect(screen.getByText('reply with the single word ok')).toBeTruthy();
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='tmux_chat')return tmuxChatReply(command,args);
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[opencodeRow('ses_other')]};
      if(command==='agent_transcripts')return opencodeDiscovery;
      throw new Error(`Unexpected ${command}`);
    });
    await advance(5000);
    // Another session in the same database is not this conversation: nothing of it is offered, and the pane says so.
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });

  it('answers its permission request through the OpenCode service, with nothing typed into the terminal',async()=>{
    const request={kind:'permission',id:'per_one',expectedHash:'a'.repeat(64),expiresAt:new Date(Date.now()+120_000).toISOString(),supported:true,action:'bash',resources:['rm -rf build'],save:[]};
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='tmux_chat')return tmuxChatReply(command,args);
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:[opencodeRow()]};
      if(command==='agent_transcripts')return opencodeDiscovery;
      if(command==='agent_transcript')return opencodePage;
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      if(command==='opencode_service_list')return {schemaVersion:1,service:{available:true,shape:'v2'},running:false,requests:[request]};
      if(command==='opencode_service_reply')return {schemaVersion:1,accepted:true};
      throw new Error(`Unexpected ${command}`);
    });
    await mountTmux();await advance(500);
    const dock=screen.getByRole('region',{name:'OpenCode requests'});
    await act(async()=>{fireEvent.click(within(dock).getByRole('button',{name:'Allow once'}));await vi.advanceTimersByTimeAsync(50);});
    expect(calls('opencode_service_reply')).toEqual([{sessionId:'ssh',agentSessionId:opencodeSession,paneId:'%3',id:'per_one',expectedHash:'a'.repeat(64),expiresAt:request.expiresAt,decision:'once'}]);
    expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
  });
});

describe.each([['claude','Claude Code'],['codex','Codex']])('permission requests of the %s agent in this pane',(agent,label)=>{
  // A Codex request lists no suggestions, so it carries an empty `options` and offers a denial message.
  const approval=(id:string,paneId:string,sessionId=`${label}-session`,as=agent)=>({id,expectedHash:'a'.repeat(64),agent:as,sessionId,project:'/work',paneId,toolName:'Bash',toolInput:{command:`run ${id}`},...(as==='codex'?{options:[]}:{}),createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300_000).toISOString()});
  function approvals(requests:unknown[],pane=()=>'%3') {
    host(agent,[row(label,'%3','needs_attention')],'available',[turn('Prompt','Answer')]);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
      if(command==='agent_approvals')return {schemaVersion:1,requests};
      if(command==='resolve_agent_approval')return {schemaVersion:1,accepted:true};
      if(command==='tmux_chat')return {...tmuxChatSnapshot,destination:{...tmuxChatSnapshot.destination,paneId:pane()}};
      return fallback(command,args,options);
    });
  }
  const mount=()=>render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  it('shows only this pane and session, ignores taps for 400 ms, then sends the hook decision once',async()=>{
    approvals([approval('11111111-1111-4111-8111-111111111111','%3'),approval('22222222-2222-4222-8222-222222222222','%9'),approval('33333333-3333-4333-8333-333333333333','%3','another-session')]);
    mount();await advance(0);
    const dock=screen.getByRole('region',{name:'Pending approvals'});
    expect(within(dock).getAllByRole('article')).toHaveLength(1);expect(dock.textContent).toContain('run 11111111-1111-4111-8111-111111111111');expect(dock.textContent).not.toContain('run 22222222');
    expect(!!within(dock).queryByRole('button',{name:'Deny with a message'})).toBe(agent==='codex');
    const deny=within(dock).getByRole('button',{name:'Deny request'});
    expect(deny.hasAttribute('disabled')).toBe(true);fireEvent.click(deny);expect(calls('resolve_agent_approval')).toEqual([]);
    await advance(400);expect(deny.hasAttribute('disabled')).toBe(false);
    await act(async()=>{fireEvent.click(deny);await vi.advanceTimersByTimeAsync(0);});
    expect(calls('resolve_agent_approval')).toEqual([{sessionId:'ssh',id:'11111111-1111-4111-8111-111111111111',expectedHash:'a'.repeat(64),agentSessionId:`${label}-session`,paneId:'%3',decision:'deny'}]);
    // Nothing was typed into the terminal: the decision is the hook's, not a key. The composer binds the pane but sends no input.
    expect(calls('tmux_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);
    expect(screen.queryByRole('region',{name:'Pending approvals'})).toBeNull();
  });
  it('sends nothing when the pane no longer runs that agent session',async()=>{
    let pane='%3';
    approvals([approval('11111111-1111-4111-8111-111111111111','%3')],()=>pane);
    mount();await advance(0);await advance(400);
    pane='%4';
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Allow this request'}));await vi.advanceTimersByTimeAsync(0);});
    expect(calls('resolve_agent_approval')).toEqual([]);expect(within(screen.getByRole('region',{name:'Pending approvals'})).getByRole('alert')).toBeTruthy();
  });
  it('never offers a request of the other agent, even for the same session id and pane',async()=>{
    approvals([approval('11111111-1111-4111-8111-111111111111','%3',`${label}-session`,agent==='codex'?'claude':'codex')]);
    mount();await advance(0);await advance(400);
    expect(screen.queryByRole('region',{name:'Pending approvals'})).toBeNull();
  });
});

describe('earlier sessions',()=>{
  const sessions=(agent:string)=>({schemaVersion:1,agent,sessions:agent==='claude'
    ?[{agent,sessionId:'11111111-1111-4111-8111-111111111111',path:'/home/owner/.claude/projects/-work/11111111.jsonl',title:'Add dark mode',modifiedAt:new Date(Date.now()-3_600_000).toISOString(),bytes:900},
      {agent:'codex',sessionId:'wrong-agent',path:'/x.jsonl',modifiedAt:new Date().toISOString(),bytes:1},{agent,sessionId:'bad',path:'/y.jsonl',modifiedAt:'not a date',bytes:1}]
    :[{agent,sessionId:'019aaaaa-0000-7000-8000-000000000000',path:'/home/owner/.codex/sessions/2026/11/rollout-a.jsonl',modifiedAt:new Date(Date.now()-60_000).toISOString(),bytes:500}]});
  const mount=async(history:(agent:string)=>unknown|Promise<unknown>=sessions,tmuxSession?:string,onOpenTerminal?:Parameters<typeof AgentView>[0]['onOpenTerminal'])=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('Plan the work','Here is the plan.')]);
    const answers:Record<string,(args:{agent:string;path:string})=>unknown>={
      agent_approvals:()=>({schemaVersion:1,requests:[]}),
      agent_history:args=>history(args.agent),
    };
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      const given=args as {agent:string;path:string};
      if(command==='agent_transcript'&&given.path.endsWith('rollout-a.jsonl'))return page('codex',turn('Earlier prompt','Earlier answer'));
      return answers[command]?answers[command](given):base(command,args);
    });
    await mountTmux(tmuxSession,onOpenTerminal);
  };

  it('lists both agents newest first for the folder, opens one read-only without a composer, and goes back to the list',async()=>{
    await mount();
    fireEvent.click(within(options()).getByRole('button',{name:'Earlier sessions'}));await advance(0);
    expect(calls('agent_history')).toEqual([{sessionId:'ssh',agent:'claude',folder:'/work'},{sessionId:'ssh',agent:'codex',folder:'/work'}]);
    const list=within(screen.getByRole('region',{name:'Earlier sessions in this folder'}));
    expect(list.getAllByRole('button').map(button=>button.textContent)).toEqual(['Codex · 019aaaaa · 1 min. ago','Claude Code · Add dark mode · 1 hr. ago','Close']);
    fireEvent.click(list.getByText(/Codex · 019aaaaa/));await advance(0);
    expect(screen.getByText('Earlier answer')).toBeTruthy();
    expect(screen.queryByRole('region',{name:'Earlier sessions in this folder'})).toBeNull();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(calls('agent_transcript').at(-1)).toMatchObject({agent:'codex',path:'/home/owner/.codex/sessions/2026/11/rollout-a.jsonl',view:'conversation'});
    expect(within(options()).getByText(/read-only/)).toBeTruthy();
    fireEvent.click(within(options()).getByRole('button',{name:'Back to earlier sessions'}));await advance(0);
    expect(screen.getByRole('region',{name:'Earlier sessions in this folder'})).toBeTruthy();
    expect(screen.queryByText('Earlier answer')).toBeNull();
  });

  it('never offers Resume over a pane that already runs an agent, and says why',async()=>{
    const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged);
    await mount();
    fireEvent.click(within(options()).getByRole('button',{name:'Earlier sessions'}));await advance(0);
    fireEvent.click(screen.getByText(/Codex · 019aaaaa/));await advance(0);
    const menu=within(options());
    expect(menu.queryByRole('button',{name:'Resume in the terminal'})).toBeNull();
    expect(menu.getByText(/An agent is running in this pane, so Resume is not offered here/)).toBeTruthy();
    expect(staged).not.toHaveBeenCalled();window.removeEventListener('lazysh-prompt-draft',staged);
  });

  it('resumes the exact earlier session in a reviewed native child without typing into the occupied pane',async()=>{
    const openTerminal=vi.fn().mockResolvedValue(undefined),staged=vi.fn();
    window.addEventListener('lazysh-prompt-draft',staged);
    try{
      await mount(sessions,undefined,openTerminal);
      answering({terminal_launch_plan:()=>({steps:[{stage:'terminal',argv:['codex','resume'],command:"'codex' 'resume' '019aaaaa-0000-7000-8000-000000000000'"}]}),terminal_launch_prepare:()=>({})});
      fireEvent.click(within(options()).getByRole('button',{name:'Earlier sessions'}));await advance(0);
      fireEvent.click(screen.getByText(/Codex · 019aaaaa/));await advance(0);
      fireEvent.click(within(options()).getByRole('button',{name:'Resume in a new session'}));await advance(0);
      const dialog=within(screen.getByRole('dialog',{name:'Resume in a new session'}));
      const request=(calls('terminal_launch_plan')[0] as {request:unknown}).request;
      expect(request).toMatchObject({target:{type:'directory',directory:'/work'},agent:{kind:'codex',resume:'019aaaaa-0000-7000-8000-000000000000'},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)});
      expect(openTerminal).not.toHaveBeenCalled();expect(calls('terminal_launch_prepare')).toEqual([]);
      fireEvent.click(dialog.getByRole('button',{name:'Resume in a new session'}));await advance(0);
      expect(calls('terminal_launch_prepare')).toEqual([{sessionId:'ssh',request}]);expect(openTerminal).toHaveBeenCalledExactlyOnceWith(request);
      expect(staged).not.toHaveBeenCalled();expect(calls('tmux_chat').filter(a=>(a as {action:{kind:string}}).action.kind==='input')).toEqual([]);
    }finally{window.removeEventListener('lazysh-prompt-draft',staged);}
  });

  describe('with a launcher',()=>{
    const codexSession='019aaaaa-0000-7000-8000-000000000000';
    const open=async()=>{
      await mount(sessions,'work');
      answering({
        multiplexer_launch_plan:()=>({steps:[{stage:'agentCheck',argv:['command'],command:"'command' '-v' '--' 'codex'"},{stage:'window',argv:['tmux'],command:`'tmux' 'new-window' '--' 'codex' 'resume' '${codexSession}'`}]}),
        multiplexer_launch:()=>({paneId:'%9'}),
      });
      fireEvent.click(within(options()).getByRole('button',{name:'Earlier sessions'}));await advance(0);
      fireEvent.click(screen.getByText(/Codex · 019aaaaa/));await advance(0);
    };
    const request={target:{type:'directory',label:'work',directory:'/work'},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/),resume:codexSession}};

    it('resumes in a new pane after the commands are reviewed, even over a running agent, and returns to the live agent',async()=>{
      const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged);
      await open();
      const menu=within(options());
      expect(menu.queryByRole('button',{name:'Resume in the terminal'})).toBeNull();
      expect(menu.queryByText(/Resume is not offered here/)).toBeNull();
      expect(menu.getByText(/Resume starts the agent's own resume command in a new pane/)).toBeTruthy();
      fireEvent.click(menu.getByRole('button',{name:'Resume in a new pane'}));await advance(0);
      const dialog=within(screen.getByRole('dialog',{name:'Resume in a new pane'}));
      expect(dialog.getByText(new RegExp(`'codex' 'resume' '${codexSession}'`))).toBeTruthy();
      expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'tmux',name:'work'},request}]);
      expect(calls('multiplexer_launch')).toEqual([]);
      fireEvent.click(dialog.getByRole('button',{name:'Resume in a new pane'}));await advance(0);
      expect(calls('multiplexer_launch')).toEqual([{sessionId:'ssh',multiplexer:{kind:'tmux',name:'work'},request}]);
      // The view leaves the read-only session for the live agent; nothing is typed into any pane.
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(within(options()).queryByText(/read-only/)).toBeNull();
      // Until the new agent reports, the view says it is starting.
      expect(screen.getByText('Starting Codex…')).toBeTruthy();
      expect(staged).not.toHaveBeenCalled();window.removeEventListener('lazysh-prompt-draft',staged);
      // Only reads and the composer's bind and release reach tmux: no key is sent to any pane.
      expect(calls('tmux_chat').map(args=>(args as {action:{kind:string}}).action.kind).filter(kind=>!['snapshot','bind','release'].includes(kind))).toEqual([]);
    });

    it('runs nothing when the review is cancelled, and says why when no plan can be made',async()=>{
      await open();
      fireEvent.click(within(options()).getByRole('button',{name:'Resume in a new pane'}));await advance(0);
      fireEvent.click(within(screen.getByRole('dialog',{name:'Resume in a new pane'})).getByRole('button',{name:'Cancel'}));await advance(0);
      expect(screen.queryByRole('dialog')).toBeNull();expect(calls('multiplexer_launch')).toEqual([]);
      answering({multiplexer_launch_plan:()=>{throw {kind:'invalid_target',message:'This agent cannot resume an earlier session'};}});
      fireEvent.click(within(options()).getByRole('button',{name:'Resume in a new pane'}));await advance(0);
      const dialog=within(screen.getByRole('dialog',{name:'Resume in a new pane'}));
      expect(dialog.getByRole('alert').textContent).toMatch(/cannot resume an earlier session/);
      expect(dialog.queryByRole('button',{name:'Resume in a new pane'})).toBeNull();
      expect(calls('multiplexer_launch')).toEqual([]);
    });

    it('keeps the dialog open with what was kept when the new pane fails to start',async()=>{
      await open();
      answering({multiplexer_launch:()=>({failure:{stage:'window',message:'no server running'}})});
      fireEvent.click(within(options()).getByRole('button',{name:'Resume in a new pane'}));await advance(0);
      const dialog=within(screen.getByRole('dialog',{name:'Resume in a new pane'}));
      fireEvent.click(dialog.getByRole('button',{name:'Resume in a new pane'}));await advance(0);
      expect(dialog.getByRole('alert').textContent).toMatch(/no server running/);
      expect(within(options()).getByText(/read-only/)).toBeTruthy();
    });
  });

  it('says so when the companion cannot list sessions, and when the folder has none',async()=>{
    await mount(()=>{throw new Error('unknown subcommand');});
    fireEvent.click(within(options()).getByRole('button',{name:'Earlier sessions'}));await advance(0);
    expect(screen.getByRole('alert').textContent).toMatch(/Update the host companion/);
    cleanup();
    await mount(agent=>({schemaVersion:1,agent,sessions:[]}));
    fireEvent.click(within(options()).getByRole('button',{name:'Earlier sessions'}));await advance(0);
    expect(screen.getByText(/No earlier Claude Code or Codex sessions/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Close'}));
    expect(screen.queryByRole('region',{name:'Earlier sessions in this folder'})).toBeNull();
  });
});

describe('answering the open question of the agent',()=>{
  const question=(questions:object[],id='q1')=>[
    {id:'p',role:'user',blocks:[{type:'text',text:'Ask me'}]},
    {id:'a',role:'assistant',blocks:[{type:'tool_use',id,name:'AskUserQuestion',text:'{}',card:{kind:'question',questions}}]},
  ];
  const single={question:'Pick a color',header:'Color',multiple:false,options:[{label:'Red'},{label:'Blue'}]};
  const multi={question:'Pick fruits',multiple:true,options:[{label:'Apple'},{label:'Pear'},{label:'Plum'}]};
  async function open(messages:object[],state='needs_attention',agent='claude',label='Claude Code') {
    host(agent,[row(label,'%3',state)],'available',[[]]);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='agent_reported_conversation'?{...page(agent,messages),activity:'waiting'}:fallback(command,args,options));
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
  }
  // The composer binds the pane the hook report names by itself; the dialog is answered through that same receipt.
  const bind=async()=>{await advance(0);await advance(0);};
  const sent=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;input?:object}}).action).filter(action=>action.kind==='input').map(action=>action.input);
  const card=()=>screen.getByRole('region',{name:'Question'});
  const click=async(name:string|RegExp)=>{await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name}));await vi.advanceTimersByTimeAsync(0);});};
  it('sends the digit of the chosen option exactly once, after 400 ms, with the pane re-checked first',async()=>{
    await open(question([single]));await bind();
    const blue=within(card()).getByRole('button',{name:'Blue'});
    expect(blue.hasAttribute('disabled')).toBe(true);await advance(400);
    await click('Blue');await click('Blue');
    expect(sent()).toEqual([{kind:'select',option:2,of:2}]);
    expect(within(card()).getByRole('status').textContent).toContain('Sent to the terminal');
    expect(calls('agent_snapshot').length).toBeGreaterThan(1);
  });
  it('toggles each fruit, confirms the list, then the review page',async()=>{
    await open(question([multi]));await bind();await advance(400);
    fireEvent.click(within(card()).getByLabelText('Plum'));fireEvent.click(within(card()).getByLabelText('Apple'));
    await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name:'Send answer'}));await vi.advanceTimersByTimeAsync(800);});
    expect(sent()).toEqual([{kind:'select',option:1,of:3},{kind:'select',option:3,of:3},{kind:'submit',of:3},{kind:'select',option:1,of:2}]);
  });
  it('goes through several questions in order and ends on the review page',async()=>{
    await open(question([single,{...single,question:'Pick a size',options:[{label:'Small'},{label:'Large'}]}]));await bind();await advance(400);
    expect(within(card()).getByText('1 of 3')).toBeTruthy();await click('Red');
    await advance(400);expect(within(card()).getByText('2 of 3')).toBeTruthy();
    // The page sent stays as one line; only the current page's choices are drawn, each once.
    expect(within(card()).getByText('Color: Pick a color Red')).toBeTruthy();expect(within(card()).queryByRole('button',{name:'Red'})).toBeNull();expect(within(card()).getAllByText('Large')).toHaveLength(1);
    await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name:'Large'}));await vi.advanceTimersByTimeAsync(800);});
    expect(sent()).toEqual([{kind:'select',option:1,of:2},{kind:'select',option:2,of:2},{kind:'select',option:1,of:2}]);
  });
  it('picks the free-text row and types the answer',async()=>{
    await open(question([single]));await bind();await advance(400);
    fireEvent.change(within(card()).getByLabelText('Or type your own answer'),{target:{value:'Green'}});
    await click('Send typed answer');
    expect(sent()).toEqual([{kind:'select',option:3,of:3},{kind:'send',text:'Green'}]);
  });
  it('sends nothing when the agent no longer waits, and says so',async()=>{
    await open(question([single]));await bind();await advance(400);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='agent_snapshot'?{schemaVersion:1,sessions:[row('Claude Code','%3','working')]}:fallback(command,args,options));
    await click('Red');
    expect(sent()).toEqual([]);expect(within(card()).getByRole('alert').textContent).toContain('not sent');
  });
  it('keeps native question controls disabled while the pane is not bound',async()=>{
    await open(question([single]));
    const bound=vi.mocked(invoke).getMockImplementation()!;
    cleanup();vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='tmux_chat' && (args as {action:{kind:string}}).action.kind==='bind'?Promise.reject(new Error('refused')):bound(command,args,options));
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);await advance(0);
    expect((within(card()).getByRole('button',{name:'Red'}) as HTMLButtonElement).disabled).toBe(true);expect(within(card()).getAllByText('Red')).toHaveLength(1);
    expect(within(card()).queryByText(/Answer in the terminal/)).toBeNull();expect(within(card()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(within(card()).getByRole('button',{name:'Reconnect dialog controls'})).toBeTruthy();
  });
  describe('for Codex',()=>{
    const codex=(questions:object[])=>open(question(questions).map(message=>({...message,blocks:message.blocks.map(block=>block.type==='tool_use'?{...block,name:'request_user_input'}:block)})),'needs_attention','codex','Codex');
    it('sends the digit of the chosen option once, which Codex takes as select and submit',async()=>{
      await codex([single]);await bind();await advance(400);
      await click('Blue');await click('Blue');
      expect(sent()).toEqual([{kind:'select',option:2,of:2}]);
      expect(within(card()).queryByLabelText('Or type your own answer')).toBeNull();
    });
    it('answers each question of a batch by its digit, with no review page',async()=>{
      await codex([single,{...single,question:'Pick a size',options:[{label:'Small'},{label:'Large'}]}]);await bind();await advance(400);
      await click('Red');await advance(400);expect(within(card()).getByText('2 of 2')).toBeTruthy();
      await click('Large');
      expect(sent()).toEqual([{kind:'select',option:1,of:2},{kind:'select',option:2,of:2}]);
    });
    it('leaves the question to the Codex daemon card when the daemon holds it, so it is asked once',async()=>{
      await codex([single]);
      const fallback=vi.mocked(invoke).getMockImplementation()!;
      const field={key:'color',type:'string',title:'Color',required:true,options:[{value:'Blue',label:'Blue'}]};
      vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='codex_service_list'?{schemaVersion:1,service:{available:true},turnId:'t1',requests:[{kind:'question',id:0,hash:'a'.repeat(64),fields:[field]}]}:fallback(command,args,options));
      await bind();await advance(4000);await advance(500);
      expect(within(screen.getByRole('region',{name:'Codex requests'})).getByRole('radio',{name:'Blue'})).toBeTruthy();
      expect(within(card()).queryByRole('button',{name:'Blue'})).toBeNull();
    });
    it('keeps an unsupported Codex multi-select read-only without terminal handoff',async()=>{
      await codex([multi]);await bind();await advance(400);
      expect(within(card()).queryByRole('button',{name:'Send answer'})).toBeNull();expect(within(card()).getAllByRole('button').map(button=>button.textContent)).toEqual(['Request stop']);
    });
  });
  // Regression: the dock under the conversation sent a person to the terminal for a question the conversation already shows as a card with its options.
  it('answers the question from its card without the dock sending the person to the terminal',async()=>{
    host('claude',[{...row('Claude Code','%3','needs_attention'),summary:'AskUserQuestion'}],'available',[[]]);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='agent_reported_conversation'?{...page('claude',question([single])),activity:'waiting'}:fallback(command,args,options));
    const asked=fakeTerminal(onTmux(dialogScreen('ask-single')));
    render(<AgentView sessionId="ssh" shown tmux terminal={asked.terminal} terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await bind();await advance(400);
    expect(within(card()).getByRole('button',{name:'Blue'})).toBeTruthy();
    expect(screen.queryByText('This dialog is not recognized yet. Waiting for a live update.')).toBeNull();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
  it('shows no answer controls for a question the agent already got an answer to',async()=>{
    await open([...question([single]),{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:'answered'}]}]);await bind();await advance(400);
    await openFolds();
    expect(within(card()).queryByRole('button',{name:'Red'})).toBeNull();
  });
  it.each([
    ['a chosen option','User has answered your questions: "Pick a color"="Blue".',false],
    ['a typed answer','User has answered your questions: "Pick a color"="Green".',true],
  ])('shows the answer the agent recorded for %s once, marking a typed one',async(_name,result,typed)=>{
    await open([...question([single]),{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:result}]}]);await bind();await advance(400);
    expect(within(card()).getByText(typed?'Green':'Blue')).toBeTruthy();
    expect(within(card()).queryByText(/your answer/)!==null).toBe(typed);
    expect(within(card()).queryAllByRole('button')).toEqual([]);
    expect(within(card()).queryByText(/Answer in the terminal/)).toBeNull();
  });
  it('shows the result text as it is when it does not match the questions',async()=>{
    await open([...question([single]),{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:'User declined to answer questions',isError:true}]}]);await bind();await advance(400);
    expect(within(card()).getByText('User declined to answer questions')).toBeTruthy();
  });
  const rejected="The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";
  it.each([
    ['declined',`${rejected} STOP what you are doing and wait for the user to tell you how to proceed.`,'You declined this question.'],
    ['declined with a reply',`${rejected} To tell you how to proceed, the user said:\nUse the theme color\n\nNote: The user's next message may contain a correction.`,'You declined this question. Use the theme color'],
    // Captured from Claude Code 2.1.326 after "Chat about this" on the second page of two.
    ['set aside to chat about',`${rejected} To tell you how to proceed, the user said:\nThe user wants to clarify these questions.\n    This means they may have additional information, context or questions for you.\n    Take their response into account and then reformulate the questions if appropriate.\n    Start by asking them what they would like to clarify.\n\n    Questions asked:\n- "Pick a color"\n  (No answer provided)`,'You chose to chat about this instead of answering.'],
    ['not answered in time',"No response after 60s — the user may be away from keyboard. Proceed using your best judgment.",'No answer in time. The agent continued without one.'],
  ])('says a question was %s instead of showing the note written for the agent',async(_name,result,shown)=>{
    await open([...question([single]),{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:result,isError:true}]}]);await bind();await advance(400);
    expect(within(card()).getByText(shown)).toBeTruthy();
  });
  it.each([['claude','Claude Code'],['codex','Codex']] as const)('shows successive and batched %s questions in order without guessing the active request',async(agent,label)=>{
    const first={question:'Explain your preference',multiple:false,options:[]};
    const second={...single,question:'Pick a color'};
    const next={...single,question:'Pick a size',options:[{label:'Small'},{label:'Large'}]};
    const messages=[...question([first,second],'q1'),
      {id:'b',role:'assistant',blocks:[{type:'tool_use',id:'q2',name:agent==='claude'?'AskUserQuestion':'request_user_input',text:'{}',card:{kind:'question',questions:[next]}}]}];
    await open(messages,'needs_attention',agent,label);await bind();await advance(400);
    const cards=screen.getAllByRole('region',{name:'Question'});
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getAllByRole('group').map(group=>group.querySelector('legend')?.textContent)).toEqual(['Explain your preference','Color: Pick a color']);
    expect(within(cards[1]).getByRole('heading',{name:'Color: Pick a size'})).toBeTruthy();
    expect(within(cards[1]).queryByRole('button',{name:'Small'})).toBeNull();
    expect(sent()).toEqual([]);
  });
  // The keys of one answer must not outlive the card that sends them: with a second unanswered call, even an identical one, neither call owns the dialog.
  it('stops the keys of an answer when an identical second call arrives, and leaves both cards read-only',async()=>{
    let messages:object[]=question([multi]);
    await open(messages);
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
      if(command==='agent_reported_conversation')return {...page('claude',messages),activity:'waiting'};
      if(command==='tmux_chat'&&(args as {action:{kind:string}}).action.kind==='input')await held;
      return fallback(command,args,options);
    });
    await bind();await advance(400);
    fireEvent.click(within(card()).getByLabelText('Apple'));
    await click('Send answer');
    expect(sent()).toEqual([{kind:'select',option:1,of:3}]);
    messages=[...messages,{id:'b',role:'assistant',blocks:[{type:'tool_use',id:'q2',name:'AskUserQuestion',text:'{}',card:{kind:'question',questions:[multi]}}]}];
    await advance(5000);
    expect(screen.getAllByRole('region',{name:'Question'})).toHaveLength(2);
    await act(async()=>{release();await vi.advanceTimersByTimeAsync(2000);});
    expect(sent()).toEqual([{kind:'select',option:1,of:3}]);
    expect(screen.queryByRole('button',{name:'Send answer'})).toBeNull();
  });
  it('offers the next Claude question once the earlier call has a recorded result',async()=>{
    const messages=[...question([single],'q1'),{id:'r',role:'tool',blocks:[{type:'tool_result',id:'q1',text:'answered'}]},
      {id:'b',role:'assistant',blocks:[{type:'tool_use',id:'q2',name:'AskUserQuestion',text:'{}',card:{kind:'question',questions:[{...single,question:'Pick a size',options:[{label:'Small'},{label:'Large'}]}]}}]}];
    await open(messages);await bind();await advance(400);
    const cards=screen.getAllByRole('region',{name:'Question'});
    expect(within(cards[0]).queryByRole('button',{name:'Red'})).toBeNull();
    expect((within(cards[1]).getByRole('button',{name:'Small'}) as HTMLButtonElement).disabled).toBe(false);
    expect(sent()).toEqual([]);
  });
});

describe('image previews in the user bubble',()=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const withImage=(preview?:unknown)=>[
    {id:'p',role:'user',blocks:[{type:'text',text:'See this'},{type:'image',text:'Attachment: view in the host agent terminal',...(preview?{imagePreview:preview}:{})}]},
    {id:'a',role:'assistant',blocks:[{type:'text',text:'Seen'}]},
  ];
  it('asks for previews of a Claude conversation, shows an admitted image as a control in the bubble and a refused one with the reason',async()=>{
    const good={mimeType:'image/png',data:png,width:1,height:1};
    host('claude',[row('Claude Code','%3')],'available',[withImage(good)]);
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(calls('agent_reported_conversation')[0]).toMatchObject({agent:'claude',reference,inlineImages:true});
    const bubble=screen.getByRole('article',{name:'user'});
    expect(within(bubble).getByText('See this')).toBeTruthy();
    expect(within(bubble).getByRole('button',{name:'Image 1 × 1 · View'})).toBeTruthy();
  });
  it('keeps the placeholder with the reason when the image is not admitted, and honours the switch for Codex',async()=>{
    host('codex',[row('Codex','%3')],'available',[withImage()]);
    const {rerender}=render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(calls('agent_reported_conversation')[0]).not.toHaveProperty('inlineImages');
    expect(within(screen.getByRole('article',{name:'user'})).getByText(/content is not available in the recorded conversation/).textContent).not.toMatch(/terminal/i);
    rerender(<AgentView images={{...storedImages(),codex:true}} sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(calls('agent_reported_conversation').at(-1)).toMatchObject({agent:'codex',reference,inlineImages:true});
    expect(screen.getByText(/This image cannot be previewed here/).textContent).not.toMatch(/terminal/i);
    expect(screen.queryByRole('button',{name:/· View$/})).toBeNull();
  });
});

/** The Agent view of a tmux pane whose screen a test draws, mounted and settled (the card reads the screen about 150 ms after output, and answers after 400 ms). */
async function mountOnTerminal(screenOf:ReturnType<typeof fakeTerminal>) {
  render(<AgentView sessionId="ssh" shown tmux terminal={screenOf.terminal} terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);await advance(0);await advance(400);
  return screenOf;
}
it('shows the mode on Claude Code\'s status line as soon as Shift+Tab changes it, before the transcript records it',async()=>{
  host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
  const base=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    const reply=await base(command,args);
    return command==='agent_reported_conversation'?{...(reply as object),session:{mode:'auto'}}:reply;
  });
  // The recorded 2.1.326 box, its status line as each mode draws it.
  const recorded=dialogScreen('claude-input-typed'),shows=(status:string)=>recorded.map(line=>line.replace('⏵⏵ auto mode on',status));
  const pane=await mountOnTerminal(fakeTerminal(recorded));
  const chip=()=>screen.queryByTitle('Mode')?.textContent;
  expect(chip()).toBe('Auto');
  for(const [status,name] of [['⏵⏵ accept edits on','Accept edits'],['⏸ plan mode on','Plan mode']]){
    pane.set(shows(status));await advance(200);
    expect(chip()).toBe(name);
  }
  // A dialog over the box hides the status line: the last mode read stays, not the older recorded one.
  pane.set(['  Permission required']);await advance(200);
  expect(chip()).toBe('Plan mode');
});

describe('a freshly started agent with a dialog open',()=>{
  /** A pane no agent has reported from yet: the host knows no session, and the pane runs `program.command` (a test may change it, as `exec` of another program would). */
  async function fresh(rows:string[],command:string|undefined,onInput?:(input:{kind:string;enter?:boolean})=>void) {
    const program={command};
    vi.mocked(invoke).mockImplementation(async(name,args)=>{
      if(name==='agent_snapshot')return {schemaVersion:1,sessions:[]};
      if(name==='tmux_chat'){
        const input=(args as {action:{input?:{kind:string;enter?:boolean}}}).action.input;
        if(input)onInput?.(input);
        const reply=await tmuxChatReply(name,args) as object;return program.command===undefined || (args as {action:{kind:string}}).action.kind!=='snapshot'?reply:{...reply,paneCommand:program.command};
      }
      throw new Error(`Unexpected ${name}`);
    });
    const screenOf=fakeTerminal(rows);
    await mountOnTerminal(screenOf);
    return {...screenOf,program};
  }
  const card=()=>screen.getByRole('region',{name:'Dialog in the terminal'});
  const actions=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;source?:object;input?:object}}).action);
  const sent=()=>actions().filter(action=>action.kind==='input');
  it.each([
    ['Claude Code theme page','claude','claude-2.1.326-firstrun-theme','Choose the text style that looks best with your terminal','Dark mode'],
    ['Claude Code bypass approval','claude','claude-2.1.326-firstrun-bypass','WARNING: Claude Code running in Bypass Permissions mode','Yes, I accept'],
    ['Codex sign-in','codex','codex-0.174.0-signin','Choose how you want to use Codex.','Sign in with Device Code'],
    ['Codex update prompt','codex','codex-0.174.0-update','Update available · 0.174.0 → 0.175.0','Skip until next version'],
    ['Codex syntax theme list','codex','codex-0.174.0-theme','Select Syntax Theme','catppuccin-latte'],
  ])('shows the %s as a card of options instead of the no-conversation text, and sends no key until one is tapped',async(_name,command,file,title,option)=>{
    await fresh(onTmux(dialogScreen(file).slice(-38)),command);
    expect(within(card()).getByRole('heading',{name:title})).toBeTruthy();
    expect(within(card()).getAllByRole('button',{name:new RegExp(option)}).length).toBeGreaterThan(0);
    expect(within(card()).queryByRole('note')).toBeNull();
    expect(within(card()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(screen.queryByText('No agent conversation for this terminal.')).toBeNull();
    expect(sent()).toEqual([]);
  });
  it('keeps a plain text form visible but refuses typing through a pick-only startup binding',async()=>{
    await fresh(onTmux(dialogScreen('claude-2.1.326-add-dir')),'claude');
    const form=screen.getByRole('region',{name:'Add directory to workspace'});
    const field=within(form).getByRole('textbox') as HTMLInputElement;
    expect(field.disabled).toBe(true);
    expect(within(form).getByRole('status').textContent).toBe('This connection cannot safely answer this dialog yet.');
    expect(within(form).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(sent()).toEqual([]);
  });
  it('answers the card through a dialog-only binding, with the rows it was read from, and offers nothing but a pick',async()=>{
    const closed=onTmux(dialogScreen('idle'));
    const screenOf=await fresh(onTmux(dialogScreen('claude-2.1.326-firstrun-theme')),'claude',input=>{if(input.enter)screenOf.set(closed);});
    await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name:/^Auto/}));await vi.advanceTimersByTimeAsync(2000);});
    expect(actions().find(action=>action.kind==='bind')).toMatchObject({source:{agent:'claude',path:'',view:'dialog',inlineImages:false}});
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({source:{view:'dialog'},input:{kind:'pick',rows:0,enter:true}});
    expect((sent()[0].input as {seen:string[]}).seen.join('\n')).toContain('Choose the text style that looks best');
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });
  it('takes the Claude Code sign-in code in a masked field, with the whole address to open above it',async()=>{
    const idle=onTmux(dialogScreen('idle'));
    const screenOf=await fresh(onTmux(dialogScreen('claude-2.1.354-firstrun-login-code-narrow')),'claude',input=>{if(input.kind==='type_secret')screenOf.set(idle);});
    const form=screen.getByRole('region',{name:/^Browser didn't open\?/});
    expect(within(form).getByText(/^https:\/\/claude\.ai\/oauth\/authorize\?z-x+$/)).toBeTruthy();
    const field=within(form).getByLabelText('Paste code here if prompted') as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(sent()).toEqual([]);
    fireEvent.change(field,{target:{value:'fake-code#state'}});
    await act(async()=>{fireEvent.submit(field.closest('form')!);await vi.advanceTimersByTimeAsync(2000);});
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({source:{view:'dialog'},input:{kind:'type_secret',text:'fake-code#state'}});
    expect((sent()[0].input as {seen:string[]}).seen).toContain(' Paste code here if prompted');
    expect(screen.queryByRole('region',{name:/^Browser didn't open\?/})).toBeNull();
  });
  it.each([
    ['claude','claude-2.1.326-firstrun-trust-permissions','Accessing workspace:','Bash(echo owned)','Yes, I trust this folder'],
    ['codex','codex-0.175.0-trust-repository-narrow','Folder access','the repository root:','Trust and continue'],
  ])('shows every first-run %s trust warning, preserves it in the guarded pick, and requires confirmation',async(command,file,title,warning,choice)=>{
    const rows=onTmux(dialogScreen(file));
    const screenOf=await fresh(rows,command,input=>{
      if(input.enter)screenOf.set(onTmux(dialogScreen(command==='claude'?'idle':'codex-idle')));
      else if(input.kind==='pick')screenOf.set(rows.map(row=>row.replace('❯ No, exit','  No, exit').replace('   Yes, I trust this folder',' ❯ Yes, I trust this folder')));
    });
    expect(within(card()).getByRole('heading',{name:title})).toBeTruthy();
    expect(within(card()).getByText(warning,{exact:false})).toBeTruthy();
    expect(within(card()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name:new RegExp(choice)}));await vi.advanceTimersByTimeAsync(800);});
    const confirmation=within(card()).getByRole('region',{name:'Confirm a choice with consequences'});
    expect(confirmation.textContent).toContain(choice);
    expect(confirmation.textContent).toContain(command==='claude'?'pre-approved permissions':'repository root shown above');
    expect(sent()).toEqual([]);
    await act(async()=>{fireEvent.click(within(confirmation).getByRole('button',{name:'Yes, choose it'}));await vi.advanceTimersByTimeAsync(2000);});
    expect(actions().find(action=>action.kind==='bind')).toMatchObject({source:{agent:command,path:'',view:'dialog',inlineImages:false}});
    expect(sent().at(-1)).toMatchObject({source:{view:'dialog'},input:{kind:'pick',rows:0,enter:true}});
    expect((sent()[0].input as {seen:string[]}).seen.join('\n')).toContain(warning);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });
  it('keeps a clipped first-run trust warning read-only inside Agent view',async()=>{
    await fresh(onTmux(dialogScreen('claude-2.1.326-firstrun-trust-permissions-clipped')),'claude');
    expect(within(card()).getByRole('status').textContent).toBe('This folder-trust warning is incomplete. Approval stays unavailable until the whole warning is visible.');
    expect(within(card()).queryByRole('button',{name:/I trust/})).toBeNull();
    expect(within(card()).queryByRole('button',{name:'Show terminal'})).toBeNull();
    expect(sent()).toEqual([]);
  });
  it('sends no key once the pane runs another program than the agent the card was read for',async()=>{
    const screenOf=await fresh(onTmux(dialogScreen('claude-2.1.326-firstrun-theme')),'claude');
    screenOf.program.command='zsh';
    await act(async()=>{fireEvent.click(within(card()).getByRole('button',{name:/^Auto/}));await vi.advanceTimersByTimeAsync(2000);});
    expect(sent()).toEqual([]);
  });
  it('keeps a native read-only state for a first-run page it cannot read exactly, such as a login link',async()=>{
    await fresh(onTmux(dialogScreen('codex-0.174.0-signin-url')),'codex');
    expect(within(card()).getByRole('status').textContent).toBe('This dialog is not recognized yet. Waiting for a live update.');
    expect(within(card()).queryByRole('button',{name:/Sign in/})).toBeNull();
    expect(sent()).toEqual([]);
  });
  it('keeps the no-conversation text when the agent shows no dialog, when the pane runs another program, and when the host names none',async()=>{
    const idle=onTmux(dialogScreen('idle'));
    await fresh(idle,'claude');
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(screen.getByText('No agent conversation for this terminal.')).toBeTruthy();
    cleanup();
    await fresh(onTmux(dialogScreen('codex-0.174.0-signin')),'zsh');
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    cleanup();
    await fresh(onTmux(dialogScreen('codex-0.174.0-signin')),undefined);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(screen.getByText('No agent conversation for this terminal.')).toBeTruthy();
  });
  it('returns to the no-conversation text when the dialog closes in the terminal',async()=>{
    const screenOf=await fresh(onTmux(dialogScreen('claude-2.1.326-firstrun-theme')),'claude');
    expect(card()).toBeTruthy();
    screenOf.set(onTmux(dialogScreen('idle')));await advance(400);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(screen.getByText('No agent conversation for this terminal.')).toBeTruthy();
  });
});

describe('a list dialog open on the terminal',()=>{
  async function open(rows:string[],state='working',agent='claude',label='Claude Code') {
    host(agent,[row(label,'%3',state)],'available',[turn('Switch model','Done')]);
    const screenOf=fakeTerminal(rows);
    // The terminal answers the keys the composer's bound input delivers: arrows move the highlight, Enter closes the dialog.
    const base=vi.mocked(invoke).getMockImplementation()!;let ahead=0;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
      const input=command==='tmux_chat'?(args as {action:{kind:string;input?:{kind:string;rows?:number;enter?:boolean}}}).action.input:undefined;
      if(input?.kind==='pick'){if(input.enter)screenOf.set(dialogScreen('model-closed'));else{ahead+=input.rows!;screenOf.set(modelScreen(5+ahead));}}
      return base(command,args,options);
    });
    return mountOnTerminal(screenOf);
  }
  // Without the rows a pick names (`seen`), which the Dock tests check.
  const keys=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;input?:object}}).action).filter(action=>action.kind==='input').map(({input})=>{const {seen,...key}=input as {seen?:unknown};return key;});
  const dialog=()=>screen.getByRole('region',{name:'Dialog in the terminal'});
  it('answers the /model picker with the keys a person would press, through the pane the report names, once',async()=>{
    await open(modelScreen(5));
    expect(within(dialog()).getByRole('heading',{name:'Select model'})).toBeTruthy();
    await act(async()=>{fireEvent.click(within(dialog()).getByRole('button',{name:/^Fable/}));await vi.advanceTimersByTimeAsync(2000);});
    expect(keys()).toEqual([{kind:'pick',rows:-2,enter:false},{kind:'pick',rows:0,enter:true}]);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    // Every key was preceded by a fresh look at which pane the agent runs in.
    expect(calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='snapshot').length).toBeGreaterThan(2);
  });
  it('offers only the dialogs of the agent in the pane: a Claude Code screen under another agent is not read, and no key is sent',async()=>{
    await open(modelScreen(5),'working','codex','Codex');
    await advance(250);
    // Not read as Codex's: the native card reports an unknown dialog and offers no option.
    expect(within(dialog()).getByRole('status').textContent).toBe('This dialog is not recognized yet. Waiting for a live update.');
    expect(within(dialog()).queryByRole('button',{name:/^Sonnet/})).toBeNull();
    expect(keys()).toEqual([]);
  });
  it('answers a Codex approval prompt through the same card as Claude Code\'s dialogs',async()=>{
    await open(onTmux(dialogScreen('codex-approval')),'needs_attention','codex','Codex');
    expect(within(dialog()).getByRole('heading',{name:'Would you like to run the following command?'})).toBeTruthy();
    expect(within(dialog()).getByRole('button',{name:/^No, and tell Codex/})).toBeTruthy();
    expect(keys()).toEqual([]);
  });
  it('shows the agent is waiting in the terminal for a dialog it cannot read, and sends nothing',async()=>{
    await open(dialogScreen('permissions-tabs'));
    expect(within(screen.getByRole('region',{name:'Dialog in the terminal'})).getByRole('status').textContent).toBe('This dialog is not recognized yet. Waiting for a live update.');
    expect(keys()).toEqual([]);
  });
  it('holds the message box while the dialog is open, so Enter cannot choose a row of it, and releases the kept draft when it closes',async()=>{
    const screenOf=await open(modelScreen(5));
    const draft=()=>screen.getByRole('textbox',{name:'Draft for this terminal',hidden:true}) as HTMLTextAreaElement;
    const send=()=>screen.getByRole('button',{name:'Send to the agent',hidden:true}) as HTMLButtonElement;
    fireEvent.change(draft(),{target:{value:'Run the tests'}});await advance(0);
    // The dialog takes the box's place: the box is hidden, with its draft, until the dialog closes.
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();expect(screen.queryByRole('button',{name:'Send to the agent'})).toBeNull();
    expect(send().disabled).toBe(true);
    fireEvent.keyDown(draft(),{key:'Enter'});await advance(0);
    expect(keys()).toEqual([]);expect(draft().value).toBe('Run the tests');
    screenOf.set(dialogScreen('model-closed'));await advance(400);
    expect(screen.queryByText(/The agent is waiting for your answer/)).toBeNull();
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(draft());
    expect(send().disabled).toBe(false);
    fireEvent.click(send());await advance(0);
    expect(keys()).toEqual([{kind:'send',text:'Run the tests'}]);
  });
  it('takes the message box\'s place while the dialog is open and gives it back with its draft and focus',async()=>{
    const screenOf=await open(dialogScreen('model-closed'));
    const draft=()=>screen.getByRole('textbox',{name:'Draft for this terminal'}) as HTMLTextAreaElement;
    fireEvent.change(draft(),{target:{value:'Run the tests'}});draft().focus();await advance(0);
    expect(document.activeElement).toBe(draft());
    screenOf.set(modelScreen(5));await advance(400);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Add attachment'})).toBeNull();
    expect(within(screen.getByRole('region',{name:'Dialog in the terminal'})).getByRole('button',{name:'Request stop'})).toBeTruthy();
    expect(document.activeElement?.closest('.agent-dialog')).toBeTruthy();
    screenOf.set(dialogScreen('model-closed'));await advance(400);
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
    expect(draft().value).toBe('Run the tests');expect(document.activeElement).toBe(draft());
  });
  it('leaves a permission prompt to the approval card, which the hook report names',async()=>{
    await open(dialogScreen('permission'),'needs_attention');
    expect(screen.queryByRole('region',{name:'Dialog in the terminal'})).toBeNull();
  });
});

it('shows a message typed while the agent works as a queued card until the agent takes it, then once as the person\'s message',async()=>{
  const queued=[{text:'then run the tests',timestamp:new Date(Date.now()-90_000).toISOString()},{text:'and update the docs'}];
  const first={...page('claude',turn('First prompt','First answer')),queued};
  const taken={...page('claude',[...turn('First prompt','First answer'),...turn('then run the tests','Tests pass')]),queued:[queued[1]]};
  host('claude',[row('Claude Code','%3')],'available',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let reply:unknown=first;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_conversation'?Promise.resolve(reply):fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);
  const cards=screen.getByRole('region',{name:'Queued messages'});
  expect(within(cards).getAllByRole('article').map(card=>card.textContent)).toEqual(['Queued · 1 min. agothen run the tests','Queuedand update the docs']);
  // Queued text is not a turn: the conversation still has the one prompt it had.
  expect(screen.getAllByRole('region',{name:'Turn'})).toHaveLength(1);
  reply=taken;await advance(2500);
  expect(within(screen.getByRole('region',{name:'Queued messages'})).getAllByRole('article').map(card=>card.textContent)).toEqual(['Queuedand update the docs']);
  expect(screen.getAllByText('then run the tests')).toHaveLength(1);
  expect(screen.getAllByRole('region',{name:'Turn'})).toHaveLength(2);
  reply={...taken,queued:undefined};await advance(2500);
  expect(screen.queryByRole('region',{name:'Queued messages'})).toBeNull();
});

it('refreshes the fallback transcript after Send and acknowledges a new queued message',async()=>{
  const messages=turn('First prompt','First answer');
  const text='Run the tests after this';
  host('claude',[row('Claude Code','%3')],'available',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  let reply={...page('claude',messages),queued:[] as {text:string}[]};
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_conversation'?Promise.resolve(reply):fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
  await advance(0);await advance(0);
  fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:text}});
  const send=screen.getByRole('button',{name:'Send to the agent'}) as HTMLButtonElement;
  expect(send.disabled).toBe(false);
  reply={...reply,queued:[{text}]};
  fireEvent.click(send);
  await advance(0);await advance(25);
  expect(screen.getByText("Sent, waiting in the agent's queue")).toBeTruthy();
  expect(calls('agent_reported_conversation').length).toBeGreaterThan(1);
});

describe('a dialog open in the agent',()=>{
  const sendFromComposer=async(text:string)=>{
    fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:text}});await advance(0);
    const send=screen.getByRole('button',{name:'Send to the agent'}) as HTMLButtonElement;
    const held=send.disabled;
    if(!held)fireEvent.click(send);await advance(0);
    return held;
  };
  const inputs=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string}}).action).filter(action=>action.kind==='input');
  const mount=()=>render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);

  it.each([['an approval','Bash'],['a question','AskUserQuestion'],['a plan decision','ExitPlanMode']])('holds the message while the agent waits for %s, so Enter cannot answer it',async(_name,summary)=>{
    host('claude',[{...row('Claude Code','%3','needs_attention'),summary}],'available',[turn('First prompt','First answer')]);
    mount();await advance(0);
    expect(await sendFromComposer('no, use the trash instead')).toBe(true);
    expect(screen.getByText(/The agent is waiting for your answer/)).toBeTruthy();
    expect(inputs()).toEqual([]);
  });

  it('sends as usual while the agent only waits at its prompt or works',async()=>{
    host('claude',[{...row('Claude Code','%3','needs_attention'),summary:'Agent needs attention'}],'available',[turn('First prompt','First answer')]);
    mount();await advance(0);
    expect(await sendFromComposer('Run the tests')).toBe(false);
    expect(inputs()).toHaveLength(1);
    expect(screen.queryByText(/The agent is waiting for your answer/)).toBeNull();
  });
});

it('ignores a malformed queue from the companion and shows no card',async()=>{
  const reply={...page('claude',turn('First prompt','First answer')),queued:[null,{text:''},{text:5},{text:'x'.repeat(5000)},'text']};
  host('claude',[row('Claude Code','%3')],'available',[[]]);
  const fallback=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_conversation'?Promise.resolve(reply):fallback(command,args,options));
  render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(screen.getByText('First answer')).toBeTruthy();expect(screen.queryByRole('region',{name:'Queued messages'})).toBeNull();
});

describe('session header',()=>{
  const withSession=(agent:string,session:unknown)=>{
    host(agent,[row(agent==='claude'?'Claude Code':'Codex','%3')],'available',[turn('Plan the work','Here is the plan.')]);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{if(command==='agent_approvals')return {schemaVersion:1,requests:[]};const reply=await base(command,args);return command==='agent_reported_conversation'?{...(reply as object),session}:reply;});
  };
  const mount=async()=>{render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);return screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;};

  it('shows model, a non-default mode and the share of context left, and the rest behind the options button',async()=>{
    withSession('codex',{model:'gpt-6.1-terra',mode:'plan',effort:'medium',approval:'never',sandbox:'danger-full-access',usage:{usedTokens:380000,limitTokens:475000},rateLimits:[{kind:'primary',usedPercent:43,windowMinutes:10080}]});
    const header=await mount();
    expect(within(header).getByText('gpt-6.1-terra')).toBeTruthy();
    expect(within(header).getByText('Plan mode')).toBeTruthy();
    const context=within(header).getByText('20% left');expect(context.getAttribute('data-low')).toBeNull();
    const details=within(options());
    expect(details.getByText('gpt-6.1-terra · medium')).toBeTruthy();expect(details.getByText('never · danger-full-access')).toBeTruthy();
    expect(details.getByText('380,000 of 475,000 tokens (20% left)')).toBeTruthy();expect(details.getByText('43% used')).toBeTruthy();
  });

  it('keeps the live permission chip current: Default, then Plan mode with approval and sandbox after the agent changes mode',async()=>{
    let session:unknown={mode:'default',approval:'on-request',sandbox:'workspace-write'};
    withSession('codex',session);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>{const reply=await base(command,args,options);return command==='agent_reported_conversation'?{...(reply as object),session}:reply;});
    const header=await mount();
    expect(within(header).getByText('Default')).toBeTruthy();expect(within(header).getByTitle('Approval and sandbox').textContent).toBe('on-request · workspace-write');
    session={mode:'plan',approval:'never',sandbox:'read-only'};
    await advance(5000);
    expect(within(header).getByText('Plan mode')).toBeTruthy();expect(within(header).queryByText('Default')).toBeNull();
    expect(within(header).getByTitle('Approval and sandbox').textContent).toBe('never · read-only');
  });

  it('shows the git branch and worktree in the header and the folder too in the options, and drops names that are not printable text',async()=>{
    withSession('claude',{model:'claude-opus-5-5',folder:'fix-login',branch:'fix/login',worktree:'fix-login'});
    const header=await mount();
    expect(within(header).getByTitle('Git branch').textContent).toBe(' fix/login');
    expect(within(header).getByTitle('Worktree').textContent).toBe(' fix-login');
    const details=within(options());
    expect(details.getByText('Folder').nextSibling!.textContent).toBe('fix-login');
    expect(details.getByText('Git branch').nextSibling!.textContent).toBe('fix/login');
    cleanup();
    withSession('claude',{folder:'proj',branch:'x\u001b[31m',worktree:'w'.repeat(129)});
    const bare=await mount();
    expect(within(bare).queryByTitle('Git branch')).toBeNull();expect(within(bare).queryByTitle('Worktree')).toBeNull();
    expect(within(options()).getByText('Folder').nextSibling!.textContent).toBe('proj');
  });

  it('flags low context, and says used tokens only when the window is not recorded',async()=>{
    withSession('claude',{model:'claude-opus-5-5',mode:'default',usage:{usedTokens:183000,limitTokens:190000},cost:{usd:3.19}});
    let header=await mount();
    expect(within(header).getByText('4% left').getAttribute('data-low')).toBe('danger');
    expect(within(header).getByText('Default').getAttribute('data-mode')).toBe('default');
    expect(within(options()).getByText('$3.19')).toBeTruthy();
    cleanup();
    withSession('claude',{usage:{usedTokens:183000}});
    header=await mount();
    expect(within(header).getByText('183K tokens used')).toBeTruthy();expect(within(header).queryByText(/left/)).toBeNull();
  });

  it('draws nothing and raises no error when the companion sends no session or a malformed one',async()=>{
    for(const session of [undefined,{model:'x'.repeat(65),usage:{usedTokens:-1},cost:{usd:'free'},rateLimits:[{kind:'primary',usedPercent:120}]}]) {
      withSession('claude',session);
      const header=await mount();
      expect(header.querySelector('.agent-pills')?.childElementCount ?? 0).toBe(0);
      expect(screen.queryByRole('alert')).toBeNull();expect(screen.getByText('Here is the plan.')).toBeTruthy();
      cleanup();
    }
  });
});

describe('working row',()=>{
  const mount=async(state:string,activity:string|undefined,messages:unknown[],updatedAt=new Date().toISOString(),summary='Working',extra:object={},[agent,name]=['claude','Claude Code'])=>{
    host(agent,[{...row(name,'%3',state),updatedAt,summary,...extra}],'available',[messages]);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{const reply=await base(command,args);return command==='agent_reported_conversation'?{...(reply as object),activity}:reply;});
    await mountTmux();
  };
  const working=()=>[...document.querySelectorAll('.agent-working-row')].map(node=>node.textContent);

  it('shows Working with a running clock when the hook says working but the transcript has not moved, without re-rendering the messages',async()=>{
    await mount('working','idle',turn('Earlier prompt','Earlier answer'));
    expect(working()).toEqual(['Working · 0:00']);
    const list=screen.getByRole('region',{name:'Conversation messages'});
    const mutations:MutationRecord[]=[];const observer=new MutationObserver(records=>mutations.push(...records));
    observer.observe(list,{subtree:true,childList:true,characterData:true,attributes:true});
    await advance(3000);
    expect(working()).toEqual(['Working · 0:03']);
    expect(observer.takeRecords().length+mutations.length).toBe(0);observer.disconnect();
  });

  it('times a recorded running turn from its prompt and shows its tokens and the tool still running',async()=>{
    const start=Date.now()-72_000;
    await mount('done','working',[
      {id:'p',role:'user',timestamp:new Date(start).toISOString(),blocks:[{type:'text',text:'Run it'}]},
      {id:'a',role:'assistant',blocks:[{type:'tool_use',id:'t1',name:'Bash',text:'sleep 100'}],usage:{inputTokens:2,outputTokens:1200}},
    ],new Date(Date.now()-3_600_000).toISOString());
    // The hour-old hook report is ignored; the recorded turn state decides.
    expect(working()).toEqual(['Working · 1:12 · 1.2K tokens · Bash']);
    // The running turn is marked; its prompt is not pinned, so it never covers the reply scrolling beneath it.
    expect(screen.getAllByRole('region',{name:'Turn'}).map(turn=>turn.hasAttribute('data-running'))).toEqual([true]);
  });

  it('times a Gemini CLI turn from its recorded prompt, and draws no row once it finished',async()=>{
    const prompt={id:'p',role:'user',timestamp:new Date(Date.now()-42_000).toISOString(),blocks:[{type:'text',text:'Count'}]};
    const gemini:[string,string]=['gemini','Gemini CLI'];
    await mount('working','working',[prompt],new Date().toISOString(),'Working on your prompt',{},gemini);
    expect(working()).toEqual(['Working · 0:42']);
    cleanup();
    await mount('done','idle',[prompt,{id:'a',role:'assistant',blocks:[{type:'text',text:'Done'}]}],new Date().toISOString(),'Turn finished',{},gemini);
    expect(working()).toEqual([]);
  });

  it('says what still runs after the turn ended, in the row and the header, and goes back when it is gone',async()=>{
    await mount('working','idle',turn('Earlier prompt','Earlier answer'),undefined,'Working in the background',{background:{agents:2,shells:1}});
    expect(working()).toEqual(['Working in the background · 2 sub-agents · 1 shell or monitor · 0:00']);
    expect(document.querySelector('.agent-view-state')?.textContent).toBe('Working in the background');
    cleanup();
    await mount('done','idle',turn('Earlier prompt','Earlier answer'));
    expect(working()).toEqual([]);
    expect(document.querySelector('.agent-view-state')?.textContent).toBe('Done');
  });

  it('names a wait for the person, and draws nothing for a finished turn',async()=>{
    const prompt=[{id:'p',role:'user',blocks:[{type:'text',text:'Plan it'}]}];
    await mount('needs_attention','waiting',prompt,undefined,'AskUserQuestion');
    expect(working()).toEqual(['Waiting for your answer · 0:00']);
    cleanup();
    await mount('needs_attention','waiting',prompt,undefined,'Agent needs attention');
    expect(working()).toEqual(['Waiting for you · 0:00']);
    cleanup();
    await mount('done','idle',turn('Old prompt','Old answer'));
    expect(working()).toEqual([]);
  });
});

describe('round trips before the first message',()=>{
  /** Holds every host read until the test lets it answer, so what starts together shows as calls made before any answer. */
  function held() {
    const base=vi.mocked(invoke).getMockImplementation()!;
    const waiting:(()=>void)[]=[];
    vi.mocked(invoke).mockImplementation((command,args,options)=>new Promise((resolve,reject)=>{
      waiting.push(()=>base(command,args,options).then(resolve,reject));
    }));
    const release=async()=>{await act(async()=>{await vi.advanceTimersByTimeAsync(0);});const batch=waiting.splice(0);batch.forEach(answer=>answer());await act(async()=>{await vi.advanceTimersByTimeAsync(0);});};
    return release;
  }
  const names=()=>vi.mocked(invoke).mock.calls.map(([command])=>command);

  it('asks the host for its reports and this terminal for its pane together',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    const release=held();
    render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
    // Neither read has answered yet, and both are already out.
    expect(names()).toEqual(expect.arrayContaining(['agent_snapshot','tmux_chat']));
    expect(names()).not.toContain('agent_reported_history_reference');
    await release();
    expect(names()).toContain('agent_reported_history_reference');
  });

  it('reads the conversation as soon as the pane is bound, without checking the same report a second time first',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
    await advance(0);
    expect(screen.getByText('First answer')).toBeTruthy();
    const first=names().indexOf('agent_reported_conversation');
    // Only the bind itself looked at the reports before the first read; the check that follows a read comes after it.
    expect(names().slice(0,first).filter(command=>command==='agent_snapshot')).toHaveLength(1);
    expect(names().slice(0,first).filter(command=>command==='agent_reported_history_reference')).toHaveLength(1);
  });

  it('checks the report, the pane and the history together once a conversation has been read',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
    await advance(0);
    const release=held();
    vi.mocked(invoke).mockClear();
    // The next poll of a conversation that is already open checks the binding first: the three reads start together.
    await act(async()=>{await vi.advanceTimersByTimeAsync(2000);});
    expect(names().filter(command=>command!=='agent_watch_start'&&command!=='agent_approvals').sort()).toEqual(['agent_reported_history_reference','agent_snapshot','tmux_chat']);
    await release();
    expect(names()).toContain('agent_reported_conversation');
  });
});

/** Adds the host commands the launcher dialogs read to whatever the test already mocked. */
const answering=(extra:Record<string,(args:unknown)=>unknown>)=>{
  const base=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command,args,options)=>command in extra?extra[command](args):base(command,args,options));
};
describe('starting an agent from the empty state',()=>{
  const typing=(element:HTMLElement,value:string)=>fireEvent.change(element,{target:{value}});

  it('offers a new worktree of the focused workspace with the agent already chosen, reviews the commands, then focuses what it created',async()=>{
    const state={focus:'w2E:p3',agents:[] as string[]};server(state);
    const worktree='/work/one-worktrees/work';
    answering({
      herdr_repository:()=>({root:'/work/one',main:'/work/one',head:'main',detached:false,worktrees:['/work/one']}),
      herdr_agent_kinds:()=>[{kind:'codex',label:'Codex',executable:'codex',prompt:true,installed:true}],
      herdr_workspace_plan:()=>({steps:[{stage:'worktree',argv:['git'],command:`git -C '/work/one' worktree add -b 'work' '${worktree}' 'main'`}]}),
      herdr_workspace_create:()=>({workspaceId:'wNEW',worktree}),
      herdr_action:()=>({}),
    });
    render(view({herdrLaunch:true}));await advance(0);
    fireEvent.click(screen.getByRole('button',{name:'Start in a new worktree'}));await advance(0);
    const dialog=screen.getByRole('dialog',{name:'New worktree from Work'});
    expect(calls('herdr_repository')).toEqual([{sessionId:'ssh',directory:'/work/one'}]);
    expect((within(dialog).getByRole('radio',{name:'Yes, start an agent'}) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Agent'),{target:{value:'codex'}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));await advance(0);
    expect(calls('herdr_workspace_plan')).toEqual([{name:'owned',request:{target:{type:'worktree',repository:'/work/one',branch:'work',base:'main',path:worktree},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/)}}}]);
    expect(calls('herdr_workspace_create')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));await advance(0);
    expect(calls('herdr_workspace_create')).toHaveLength(1);
    expect(calls('herdr_action')).toEqual([{sessionId:'ssh',name:'owned',action:{type:'focusWorkspace',target:'wNEW'}}]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers no worktree when the session has no launcher or no workspace reported a directory',async()=>{
    const state={focus:'w2E:p3',agents:[] as string[]};server(state);
    const rendered=render(view());await advance(0);
    expect(screen.getByRole('button',{name:'Start in a folder'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Start in a new worktree'})).toBeNull();
    answering({herdr_tree:()=>({...herdrNavigationTree,agents:[],panes:herdrNavigationTree.panes.map(pane=>({...pane,cwd:null,focused:true}))})});
    rendered.rerender(view({herdrLaunch:true}));await advance(3000);
    expect(screen.getByRole('button',{name:'Start an agent'})).toBeTruthy();expect(screen.queryByRole('button',{name:'Start in a new worktree'})).toBeNull();
  });

  describe('in a terminal without a launcher',()=>{
    const staged=vi.fn(),shown=vi.fn();
    beforeEach(()=>{staged.mockReset();shown.mockReset();window.addEventListener('lazysh-prompt-draft',staged);});
    afterEach(()=>window.removeEventListener('lazysh-prompt-draft',staged));
    const mountEmpty=async(extra:Record<string,(args:unknown)=>unknown>={})=>{
      host('codex',[],'missing',[[]]);answering(extra);
      render(<AgentView sessionId="ssh" shown tmux onShowTerminal={shown}/>);await advance(0);
      fireEvent.click(screen.getByRole('button',{name:'Start in a folder'}));
      return screen.getByRole('dialog',{name:'Start in a folder'});
    };
    const folder=(dialog:HTMLElement)=>within(dialog).getByLabelText('Herdr project directory');

    it('shows the exact command for the chosen agent and folder, without any current-pane stage or execute action',async()=>{
      const dialog=await mountEmpty();
      fireEvent.click(within(dialog).getByRole('radio',{name:'Codex'}));
      typing(folder(dialog),"/work/it's $(here)");
      fireEvent.click(within(dialog).getByRole('button',{name:'Review command'}));
      expect(within(dialog).getByText("cd '/work/it'\\''s $(here)' && codex")).toBeTruthy();
      expect(staged).not.toHaveBeenCalled();
      expect(within(dialog).getByRole('button',{name:'Native launch unavailable'})).toHaveProperty('disabled',true);
      expect(staged).not.toHaveBeenCalled();expect(shown).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog',{name:'Start in a folder'})).toBeTruthy();
      expect(calls('tmux_chat').every(args=>(args as {action:{kind:string}}).action.kind==='snapshot')).toBe(true);
    });

    it('refuses a folder that is not an absolute path before showing anything to stage',async()=>{
      const dialog=await mountEmpty();
      typing(folder(dialog),'../elsewhere');
      fireEvent.click(within(dialog).getByRole('button',{name:'Review command'}));
      expect(within(dialog).getByRole('alert').textContent).toMatch(/absolute path/);
      expect(within(dialog).queryByRole('button',{name:'Stage in the terminal'})).toBeNull();expect(staged).not.toHaveBeenCalled();
    });

    it('browses the host for the folder',async()=>{
      const dialog=await mountEmpty({list_directory:args=>(args as {path:string}).path==='/'?[{name:'work',isDir:true},{name:'.cache',isDir:true},{name:'notes.txt',isDir:false}]:[]});
      fireEvent.click(within(dialog).getByRole('button',{name:'Browse host folders'}));await advance(0);
      expect(calls('list_directory')).toEqual([{sessionId:'ssh',path:'/'}]);
      const folders=within(within(dialog).getByRole('region',{name:'Browse host folders'})).getAllByRole('button').map(button=>button.textContent);
      expect(folders).toContain('work');expect(folders).not.toContain('.cache');expect(folders).not.toContain('notes.txt');
      fireEvent.click(within(dialog).getByRole('button',{name:'work'}));await advance(0);
      expect(folder(dialog)).toHaveProperty('value','/work');
    });
  });
});

describe('draw cost of a long conversation',()=>{
  it('draws only prompts and answers, and the tool cards of a turn once its activity is opened',async()=>{
    const turns=Array.from({length:24},(_,index)=>turn(`Prompt ${index}`,`Answer ${index}`)).flat();
    host('claude',[row('Claude Code','%3')],'available',[turns]);
    render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
    await advance(0);await advance(64); // the turns older than the newest mount two frames after a first open
    const timeline=screen.getByRole('region',{name:'Agent view'});
    expect(screen.getByText('Answer 23')).toBeTruthy();
    // Twenty-four finished turns: forty-eight bubbles, and none of the seventy-two tool calls or their results are drawn yet.
    expect(timeline.querySelectorAll('article').length).toBe(48);
    expect(timeline.querySelectorAll('.agent-tool').length).toBe(0);
    const folds=timeline.querySelectorAll('details.agent-turn-activity');
    expect(folds.length).toBe(24);
    fireEvent.click(folds[3].querySelector('summary')!);
    await advance(0);
    expect(folds[3].querySelectorAll('.agent-tool').length).toBe(3);
    expect(timeline.querySelectorAll('.agent-tool').length).toBe(3);
    // Closing it again keeps the rows, so reopening costs nothing.
    fireEvent.click(folds[3].querySelector('summary')!);
    await advance(0);
    expect(folds[3].querySelectorAll('.agent-tool').length).toBe(3);
  });
});

describe('the options menu',()=>{
  const open=async(update:{version:string|null;available:string|null}|undefined,onOpenCompanionUpdate?:()=>void)=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('Fix it','Done')]);
    answering(update?{companion_update_notice:()=>update}:{});
    const onShowTerminal=vi.fn();
    render(<AgentView sessionId="ssh" shown tmux tmuxSession="work" onShowTerminal={onShowTerminal} onOpenCompanionUpdate={onOpenCompanionUpdate}/>);await advance(0);
    return onShowTerminal;
  };
  const header=()=>screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;

  it('leaves only the options button in the header and holds Search, New agent and Terminal as rows with an icon beside each label',async()=>{
    const onShowTerminal=await open(undefined);
    expect(within(header()).getAllByRole('button').map(button=>button.getAttribute('aria-label'))).toEqual(['Agent view options']);
    const menu=options();
    for(const name of ['Search conversation','New agent','Terminal'])expect(within(menu).getByRole('button',{name}).querySelector(':scope > svg[aria-hidden="true"]')).toBeTruthy();
    // Every button of the menu has its icon.
    for(const button of within(menu).getAllByRole('button'))expect(button.querySelector(':scope > svg[aria-hidden="true"]'),button.textContent??'').toBeTruthy();
    fireEvent.click(within(menu).getByRole('button',{name:'Terminal'}));
    expect(onShowTerminal).toHaveBeenCalledOnce();
    expect(screen.queryByRole('group',{name:'Agent view options'})).toBeNull();
  });

  it('shows the companion version as a status row and its update as a row that opens the installation',async()=>{
    const onOpenCompanionUpdate=vi.fn();
    await open({version:'1.2.3',available:'1.3.0'},onOpenCompanionUpdate);
    expect(within(header()).queryByText('Companion 1.2.3')).toBeNull();
    const menu=options();
    expect(within(menu).getByText('Companion 1.2.3').closest('p')!.querySelector('svg')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('button',{name:'Update available: 1.3.0'}));
    expect(onOpenCompanionUpdate).toHaveBeenCalledOnce();
    expect(screen.queryByRole('group',{name:'Agent view options'})).toBeNull();
  });

  it('shows the version without an update row when no update is available, and returns focus to the options button on Escape',async()=>{
    await open({version:'1.2.3',available:null},vi.fn());
    const menu=options();
    expect(within(menu).getByText('Companion 1.2.3')).toBeTruthy();
    expect(within(menu).queryByRole('button',{name:/Update available/})).toBeNull();
    within(menu).getByRole('button',{name:'Terminal'}).focus();
    fireEvent.keyDown(document,{key:'Escape'});
    expect(screen.queryByRole('group',{name:'Agent view options'})).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button',{name:'Agent view options'}));
  });
});

describe('the New agent entry',()=>{
  const launching={
    herdr_agent_kinds:()=>[{kind:'codex',label:'Codex',executable:'codex',prompt:true,installed:true}],
    multiplexer_launch_plan:()=>({steps:[{stage:'window',argv:['tmux'],command:"'tmux' 'new-window'"}]}),
    multiplexer_launch:()=>({paneId:'%9'}),
  };
  /** The buttons outside the options menu: the empty state's. */
  const entries=()=>screen.queryAllByRole('button',{name:'New agent'});
  /** The options menu's row, opening the menu when it is closed. */
  const menuEntry=()=>{
    if(!screen.queryByRole('group',{name:'Agent view options'}))fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
    return within(screen.getByRole('group',{name:'Agent view options'})).queryByRole('button',{name:'New agent'});
  };
  /** Opens the dialog from the options menu's row, picks Codex and the folder, and stops at the review. */
  const reviewLaunch=async(folder:string)=>{
    fireEvent.click(menuEntry()!);await advance(0);
    const dialog=screen.getByRole('dialog',{name:'New agent'});
    fireEvent.change(within(dialog).getByRole('combobox',{name:'Agent'}),{target:{value:'codex'}});
    fireEvent.change(within(dialog).getByRole('textbox',{name:'Host folder'}),{target:{value:folder}});
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));await advance(0);
    return dialog;
  };
  const confirmLaunch=async(dialog:HTMLElement)=>{fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));await advance(0);};
  const quiet=(extra:Parameters<typeof view>[0]={})=>view({herdrSession:undefined,...extra});

  it('is offered in the tmux session the terminal is attached to, in place of the staged folder command',async()=>{
    host('codex',[],'missing',[[]]);answering(launching);
    render(<AgentView sessionId="ssh" shown tmux tmuxSession="work" onShowTerminal={()=>{}}/>);await advance(0);
    // The options menu's row and the empty state's button.
    expect(entries()).toHaveLength(1);expect(menuEntry()).toBeTruthy();expect(screen.queryByRole('button',{name:'Start in a folder'})).toBeNull();
    const dialog=await reviewLaunch('/work/app');
    expect(calls('multiplexer_launch')).toEqual([]);
    await confirmLaunch(dialog);
    expect(calls('multiplexer_launch')).toEqual([{sessionId:'ssh',multiplexer:{kind:'tmux',name:'work'},request:{target:{type:'directory',label:'app',directory:'/work/app'},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/)}}}]);
    expect(screen.queryByRole('dialog')).toBeNull();
    // Starting the agent never types into a pane: tmux itself makes the new window current.
    expect(calls('tmux_chat').every(args=>(args as {action:{kind:string}}).action.kind==='snapshot')).toBe(true);
  });

  it('is offered in a Zellij session and not in a terminal without a multiplexer',async()=>{
    host('codex',[],'missing',[[]]);answering(launching);
    const rendered=render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="main" onShowTerminal={()=>{}}/>);await advance(0);
    expect(entries()).toHaveLength(1);
    fireEvent.click(menuEntry()!);await advance(0);
    expect(screen.getByRole('dialog',{name:'New agent'})).toBeTruthy();
    cleanup();
    rendered.unmount();
    render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}}/>);await advance(0);
    expect(entries()).toHaveLength(0);expect(menuEntry()).toBeNull();expect(screen.getByRole('button',{name:'Start in a folder'})).toBeTruthy();
  });

  it('opens a new terminal session in place of the staged folder command when the app can open one and there is no multiplexer',async()=>{
    host('codex',[],'missing',[[]]);
    answering({...launching,
      terminal_launch_plan:()=>({steps:[{stage:'terminal',argv:['sh'],command:"'sh' '-c'"}]}),
      terminal_launch_prepare:()=>({}),
    });
    const openTerminal=vi.fn().mockResolvedValue(undefined);
    render(<AgentView sessionId="ssh" shown tmux={false} onShowTerminal={()=>{}} onOpenTerminal={openTerminal}/>);await advance(0);
    expect(entries()).toHaveLength(1);expect(menuEntry()).toBeTruthy();expect(screen.queryByRole('button',{name:'Start in a folder'})).toBeNull();
    const dialog=await reviewLaunch('/work/app');
    expect(openTerminal).not.toHaveBeenCalled();
    await confirmLaunch(dialog);
    const request={target:{type:'directory',label:'app',directory:'/work/app'},agent:{kind:'codex',name:expect.stringMatching(/^codex-[0-9a-f]{8}$/)},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)};
    expect(calls('terminal_launch_plan')[0]).toEqual({request});
    expect(calls('terminal_launch_prepare')).toEqual([{sessionId:'ssh',request}]);
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith(request);
    // The one identifier is what the review showed, what the app prepared and what the new terminal exports.
    expect(new Set([calls('terminal_launch_plan')[0],calls('terminal_launch_prepare')[0]].map(call=>JSON.stringify((call as {request:{terminalId:string}}).request.terminalId))).size).toBe(1);
    expect(calls('multiplexer_launch')).toEqual([]);expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the staged folder command in a Herdr that predates the launcher even when the app can open a terminal',async()=>{
    server({focus:'w2E:p1'});
    render(view({onOpenTerminal:vi.fn()}));await advance(0);
    expect(entries()).toHaveLength(0);
  });

  it('is offered under Herdr only when its launcher is available, and focuses the new workspace',async()=>{
    server({focus:'w2E:p1'});
    const rendered=render(quiet());await advance(0);
    expect(entries()).toHaveLength(0);expect(menuEntry()).toBeNull();
    rendered.unmount();
    answering({...launching,herdr_workspace_plan:()=>({steps:[{stage:'workspace',argv:['herdr'],command:"'herdr' 'workspace' 'create'"}]}),herdr_workspace_create:()=>({workspaceId:'wNEW',paneId:'wNEW:p1'}),herdr_action:()=>({})});
    render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" herdrLaunch onEnterHerdr={vi.fn()} onShowTerminal={()=>{}}/>);await advance(0);
    await confirmLaunch(await reviewLaunch('/work/one'));
    expect(calls('herdr_workspace_create')).toHaveLength(1);expect(calls('multiplexer_launch')).toEqual([]);
    expect(calls('herdr_action')).toEqual([{sessionId:'ssh',name:'owned',action:{type:'focusWorkspace',target:'wNEW'}}]);
  });
});

it('names the header after the reported title, then after the user\'s own name, with the agent and folder beside it',async()=>{
  host('claude',[{...row('Claude Code','%3'),title:'Migrate the billing tables'}],'available',[turn('First prompt','First answer')]);
  render(<AgentView sessionId="ssh" hostKey="host-1" shown tmux terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);
  const header=()=>screen.getByRole('region',{name:'Agent view'}).querySelector('header')!;
  expect(within(header()).getByText('Migrate the billing tables')).toBeTruthy();
  expect(within(header()).getByText('Claude Code · work')).toBeTruthy();
  act(()=>saveName('host-1',{agent:'Claude Code',sessionId:'Claude Code-session'},'My own name'));
  expect(within(header()).getByText('My own name')).toBeTruthy();
  expect(within(header()).queryByText('Migrate the billing tables')).toBeNull();
});

describe('coming back to a terminal whose pane was bound',()=>{
  it('shows and reads the last known conversation before the binding is checked, and offers no input until it is',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    await mountTmux();
    expect(screen.getByText('First answer')).toBeTruthy();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
    cleanup();
    const base=vi.mocked(invoke).getMockImplementation()!;
    const waiting:(()=>void)[]=[];
    vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_snapshot'||command==='tmux_chat'||command==='agent_reported_history_reference'?new Promise((resolve,reject)=>{waiting.push(()=>base(command,args,options).then(resolve,reject));}):base(command,args,options));
    vi.mocked(invoke).mockClear();
    await mountTmux();
    // The binding has not been answered: the conversation is already read and shown as last known, with no composer and no "finding" note.
    expect(screen.getByText('First answer')).toBeTruthy();
    expect(document.querySelector('.chat-panel[data-stale]')).toBeTruthy();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(screen.queryByText('Looking for the agent in this terminal…')).toBeNull();
    expect(transcriptReads().length).toBeGreaterThan(0);
    // The snapshot and the pane answer, then the history reference does.
    for(let step=0;step<2;step++)await act(async()=>{waiting.splice(0).forEach(answer=>answer());await vi.advanceTimersByTimeAsync(0);});
    await advance(0);
    expect(document.querySelector('.chat-panel[data-stale]')).toBeNull();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
  });

  it.each(['available','missing'] as const)('keeps the latest binding when a closed view returns source status %s',async status=>{
    const retired={...row('Claude Code','%3'),sessionId:'retired-session'};
    host('claude',[retired],'available',[turn('Retired prompt','Retired answer')]);
    const oldHost=vi.mocked(invoke).getMockImplementation()!;
    let finishRetired:((value:unknown)=>void)|undefined;
    vi.mocked(invoke).mockImplementation((command,args,options)=>command==='agent_reported_history_reference'
      ?new Promise(resolve=>{finishRetired=resolve;}):oldHost(command,args,options));
    await mountTmux();
    expect(finishRetired).toBeTypeOf('function');
    cleanup();

    host('claude',[row('Claude Code','%3')],'available',[turn('Current prompt','Current answer')]);
    await mountTmux();
    expect(screen.getByText('Current answer')).toBeTruthy();

    finishRetired!({schemaVersion:1,sessionId:retired.sessionId,status,...(status==='available'?{reference:nextReference,reportedAt:'2026-11-09T10:00:00Z',paneId:'%3'}:{})});
    await advance(0);
    cleanup();

    const currentHost=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command,args,options)=>{
      if(command==='agent_snapshot')return new Promise(()=>{});
      if(command==='agent_reported_conversation' && (args as {reference:string}).reference===nextReference)
        return Promise.resolve(page('claude',turn('Retired prompt','Retired answer')));
      return currentHost(command,args,options);
    });
    await mountTmux();
    expect(screen.queryByText('Retired answer')).toBeNull();
    expect(screen.getByText('Current answer')).toBeTruthy();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  });

  it('shows nothing of the old conversation once the pane no longer holds an agent',async()=>{
    host('claude',[row('Claude Code','%3')],'available',[turn('First prompt','First answer')]);
    await mountTmux();
    cleanup();
    host('claude',[],'available',[turn('First prompt','First answer')]);
    await mountTmux();
    await advance(0);
    expect(document.querySelector('.chat-panel')?.hasAttribute('hidden')).toBe(true);
  });
});

describe('coming back to a Herdr terminal whose focused pane was linked to a conversation',()=>{
  const first={...herdrNavigationTree.agents[0],agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value:'session-one'}};
  const guard=()=>({...herdrTarget,pane:'w2E:pF',terminal:'term-one'});
  let tree:unknown,held=false,unavailable=false;const waiting:(()=>void)[]=[];
  const mountHerdr=async()=>{render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);await advance(0);};
  beforeEach(()=>{
    held=false;unavailable=false;waiting.length=0;tree={...herdrNavigationTree,agents:[first]};
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='multiplexer_sessions')return [{name:'owned'}];
      if(command==='herdr_tree'){
        if(unavailable)throw new Error('Owned Herdr tree unavailable');
        return held?new Promise(resolve=>waiting.push(()=>resolve(tree))):tree;
      }
      if(command==='herdr_chat')return guardedHerdrChat(args,guard);
      if(command==='agent_herdr_conversation')return page('codex',turn('Prompt','Verified answer'));
      throw new Error('unavailable');
    });
  });
  const answer=async()=>{await act(async()=>{waiting.splice(0).forEach(release=>release());await vi.advanceTimersByTimeAsync(0);});await advance(0);};

  it('shows and reads the last known conversation before the focused pane is read, and offers no input until it is read',async()=>{
    await mountHerdr();
    expect(screen.getByText('Verified answer')).toBeTruthy();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
    cleanup();held=true;vi.mocked(invoke).mockClear();
    await mountHerdr();
    // The tree has not been answered: the conversation is already read and shown as last known, with no composer, no list and no "finding" note.
    expect(screen.getByText('Verified answer')).toBeTruthy();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(screen.queryByRole('region',{name:'Live Herdr agents'})).toBeNull();
    expect(screen.queryByText('Looking for the agent in this terminal…')).toBeNull();
    expect(calls('agent_herdr_conversation').length).toBeGreaterThan(0);
    await answer();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeTruthy();
  });

  it('keeps the same live composer while its Herdr binding is rechecked',async()=>{
    await mountHerdr();
    const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    const send=()=>screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'});
    draft.focus();
    fireEvent.change(draft,{target:{value:'keep my draft'}});
    draft.setSelectionRange(4,4);
    expect(send().disabled).toBe(false);

    unavailable=true;await advance(3000);
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(draft);
    expect(document.activeElement).toBe(draft);
    expect(draft.selectionStart).toBe(4);
    expect(send().disabled).toBe(true);
    fireEvent.change(draft,{target:{value:'keep editing the draft'}});
    fireEvent.submit(draft.form!);
    expect(calls('herdr_chat').some(args=>(args as {action:{kind:string}}).action.kind==='input')).toBe(false);

    unavailable=false;await advance(3000);
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(draft);
    expect(document.activeElement).toBe(draft);
    expect(draft.value).toBe('keep editing the draft');
    expect(send().disabled).toBe(false);

    unavailable=true;await advance(3000);
    tree={...herdrNavigationTree,agents:[{...first,agent_session:{...first.agent_session,value:'session-two'}}]};
    unavailable=false;await advance(3000);
    const next=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    expect(next).not.toBe(draft);
    expect(next.value).toBe('');
    tree={...herdrNavigationTree,agents:[first]};await advance(3000);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'}).value).toBe('keep editing the draft');
  });

  it('shows nothing of the old conversation once the focused pane holds no agent',async()=>{
    await mountHerdr();
    cleanup();held=true;tree={...herdrNavigationTree,agents:[]};
    await mountHerdr();
    expect(screen.getByText('Verified answer')).toBeTruthy();
    await answer();
    expect(screen.queryByText('Verified answer')).toBeNull();
    expect(document.querySelector('.chat-panel')?.hasAttribute('hidden') ?? true).toBe(true);
  });
});

describe('an agent typed into a plain shell',()=>{
  const paneTty={device:'pts/7',pgrp:4211,start:99},elsewhere={device:'pts/8',pgrp:5000,start:12};
  const typed=(sessionId:string,tty:typeof paneTty,agent='Claude Code')=>({...row(agent,null,'done'),sessionId,paneTty:tty});
  // The host proves one record: the agent in the foreground of this session's own terminal.
  async function shell(rows:ReturnType<typeof typed>[],foreground?:typeof paneTty) {
    reportsHost(rows);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>{
      if(command==='pty_foreground_proof')return {bound:(args as {agent:typeof paneTty}).agent.device===foreground?.device,reason:null};
      if(command==='pty_agent_input')return {delivered:true,partial:false,reason:null};
      return base(command,args,options);
    });
    render(<AgentView sessionId="ssh" shown tmux={false} terminalInput={{backend:'pty',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
  }

  it('binds the newest report of the process the host proves, and sends to its terminal',async()=>{
    await shell([typed('other',elsewhere),typed('current',paneTty),typed('before-clear',paneTty),{...typed('gone',{...paneTty,pgrp:2}),processGone:true} as ReturnType<typeof typed>],paneTty);
    expect(calls('pty_foreground_proof')).toEqual([{sessionId:'ssh',agent:elsewhere},{sessionId:'ssh',agent:paneTty}]);
    expect(calls('agent_reported_history_reference')[0]).toEqual({sessionId:'ssh',agentSessionId:'current'});
    fireEvent.change(screen.getByRole('textbox',{name:'Draft for this terminal'}),{target:{value:'run the tests'}});await advance(0);
    fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));await advance(0);
    expect(calls('pty_agent_input')).toEqual([{sessionId:'ssh',agent:paneTty,text:'run the tests',submit:true}]);
  });

  it('binds nothing while the host proves no report',async()=>{
    await shell([typed('other',elsewhere)]);
    expect(transcriptReads()).toEqual([]);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(calls('pty_foreground_proof')).toHaveLength(1);
  });
});

describe('a terminal that New agent started without a multiplexer',()=>{
  const identifier='0123456789abcdef0123456789abcdef';
  const view=()=><AgentView sessionId="ssh" shown tmux={false} launchedTerminal={identifier} onShowTerminal={()=>{}}/>;

  it('binds the one report that names its identifier and ignores another terminal\'s',async()=>{
    reportsHost([row('Claude Code',`lazysh:${identifier}`),{...row('Codex','lazysh:fedcba9876543210fedcba9876543210'),sessionId:'elsewhere'},{...row('Claude Code',null),sessionId:'ended'}]);
    render(view());await advance(0);
    expect(screen.getByText('The build uses Vite.')).toBeTruthy();
    expectOnlyClaudeRead();
  });

  const paneTty={device:'pts/7',pgrp:4211,start:99};
  // The host answers each send in turn: the writer proves the agent owns the terminal, so the view only shows what it says.
  async function ptyHost(state:string,...answers:Array<()=>unknown>) {
    reportsHost([{...row('Claude Code',`lazysh:${identifier}`,state),paneTty} as ReturnType<typeof row>]);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args,options)=>command==='pty_agent_input'?answers.shift()!():base(command,args,options));
    render(<AgentView sessionId="ssh" shown tmux={false} launchedTerminal={identifier} terminalInput={{backend:'pty',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
    const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    fireEvent.change(draft,{target:{value:'first line\nsecond'}});await advance(0);
    return {draft,send:screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'})};
  }

  it('sends the draft to the agent\'s own terminal with the record the host proves, and clears it once delivered',async()=>{
    const {draft,send}=await ptyHost('done',()=>({delivered:true,partial:false,reason:null}));
    fireEvent.click(send);await advance(0);
    expect(calls('pty_agent_input')).toEqual([{sessionId:'ssh',agent:paneTty,text:'first line\nsecond',submit:true}]);
    expect(draft.value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button',{name:'Stop'})).toBeNull();
  });

  it.each([
    [{delivered:false,partial:false,reason:'not_foreground'},'The agent is not in the foreground of this terminal'],
    [{delivered:false,partial:false,reason:'other_terminal'},'could not be proven to belong to the agent'],
    [{delivered:false,partial:true,reason:'gone'},'may have reached the agent'],
  ])('keeps the draft and says why when the host answers %o',async(answer,message)=>{
    const {draft,send}=await ptyHost('done',()=>answer);
    fireEvent.click(send);await advance(0);
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(draft.value).toBe('first line\nsecond');
    expect(calls('write_stdin')).toEqual([]);
  });

  it('never resends an unconfirmed send, and reports a connection that cannot take one as not sent',async()=>{
    const {draft,send}=await ptyHost('done',()=>{throw {kind:'pty_input_uncertain'};},()=>{throw {kind:'pty_input_unsupported'};});
    fireEvent.click(send);await advance(0);
    expect(screen.getByRole('alert').textContent).toContain('may have reached the agent');
    expect(calls('pty_agent_input')).toHaveLength(1);
    fireEvent.change(draft,{target:{value:'another'}});await advance(0);
    fireEvent.click(send);await advance(0);
    expect(screen.getByRole('alert').textContent).toContain('could not be proven');
    expect(draft.value).toBe('another');
  });

  it('holds Send while the report says the agent waits for an answer',async()=>{
    const {send}=await ptyHost('needs_attention');
    expect(send.disabled).toBe(true);
  });

  it('binds nothing when two reports share the identifier, or when none names it',async()=>{
    reportsHost([row('Claude Code',`lazysh:${identifier}`),{...row('Claude Code',`lazysh:${identifier}`),sessionId:'restarted'}]);
    const shared=render(view());await advance(0);
    expect(transcriptReads()).toEqual([]);
    expect(screen.queryByText('The build uses Vite.')).toBeNull();
    shared.unmount();
    reportsHost([row('Claude Code','lazysh:fedcba9876543210fedcba9876543210')]);
    render(view());await advance(0);
    expect(transcriptReads()).toEqual([]);
    expect(screen.queryByText('The build uses Vite.')).toBeNull();
  });
});

function antigravityHost(open:()=>unknown,project:()=>string=()=>'/work',frames?:Array<(frame:unknown)=>void>,retainFor:number|null=300) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{...row('Antigravity','%3'),project:project()}]};
    if(command==='tmux_chat')return tmuxChatReply(command,args);
    if(command==='acp_open')return open();
    if(command==='acp_next')return new Promise(resolve=>{frames?.push(resolve);});
    if(command==='acp_close')return args && 'remember' in args && args.remember?retainFor:null;
    if(command==='acp_prompt'||command==='acp_cancel'||command==='acp_resume'||command==='acp_decide'||command==='acp_answer_form')return undefined;
    throw new Error(`Unexpected ${command}`);
  });
}
async function startAntigravity() {
  fireEvent.click(screen.getByRole('button',{name:'Start Antigravity conversation'}));
  await advance(0);
}

it('starts a separate Antigravity conversation for the selected host and closes it when hidden',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];
  let reopened=false;
  antigravityHost(()=>reopened
    ? {id:'restored-handle',sessionId:'provider-session',entries:[{role:'agent',text:'restored from the closed session'}]}
    : {id:'owned-handle',sessionId:'provider-session'},undefined,frames);
  const view=render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(calls('acp_open')).toEqual([]);
  expect(screen.getByText('Start a separate conversation in /work.')).toBeTruthy();
  expect(screen.getByText('Antigravity questions open as a form that expires after 60 seconds. An older CLI or host companion asks in chat instead.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Start Antigravity conversation'}));
  await advance(0);
  expect(calls('acp_open')).toEqual([{hostSession:'ssh',cwd:'/work',permissions:true}]);
  fireEvent.change(screen.getByRole('textbox',{name:'Message'}),{target:{value:'hello'}});
  fireEvent.click(screen.getByRole('button',{name:'Send'}));
  await advance(0);
  expect(calls('acp_prompt')).toEqual([{hostSession:'ssh',id:'owned-handle',text:'hello'}]);
  await act(async()=>frames.shift()!({type:'update',sessionId:'provider-session',event:{params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'answer'}}}}}));
  expect(screen.getByText('answer')).toBeTruthy();
  await act(async()=>frames.shift()!({type:'update',sessionId:'provider-session',event:{params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:' again'}}}}}));
  expect(screen.getByText('answer again')).toBeTruthy();
  await act(async()=>frames.shift()!({type:'update',sessionId:'provider-session',event:{params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:' Choose in chat?'}}}}}));
  expect(screen.getByText('answer again Choose in chat?')).toBeTruthy();
  await act(async()=>frames.shift()!({type:'update',sessionId:'provider-session',event:{params:{update:{sessionUpdate:'tool_call',title:'Read file'}}}}));
  expect(screen.getByText('Tool: Read file')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Cancel turn'}));
  await advance(0);
  expect(calls('acp_cancel')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
  await act(async()=>frames.shift()!({type:'finished',sessionId:'provider-session',result:{stopReason:'cancelled'}}));
  expect(screen.getByText('Turn cancelled.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Reconnect conversation'}));await advance(0);
  expect(calls('acp_resume')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
  await act(async()=>frames.shift()!({type:'resumed',sessionId:'provider-session'}));
  expect(screen.getByText('Conversation reconnected. Earlier messages remain here.')).toBeTruthy();
  expect(screen.getByText('answer again Choose in chat?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Reload conversation history'}));await advance(0);
  expect(calls('acp_resume').at(-1)).toEqual({hostSession:'ssh',id:'owned-handle',history:true});
  expect(screen.getByText('answer again Choose in chat?')).toBeTruthy();
  await act(async()=>frames.shift()!({type:'replayed',sessionId:'provider-session',entries:[{role:'user',text:'previous question'},{role:'agent',text:'previous answer'}]}));
  expect(screen.getByText('Conversation history reloaded.')).toBeTruthy();
  expect(screen.queryByText('answer again Choose in chat?')).toBeNull();
  const replayed=screen.getByText('previous question').parentElement!;
  expect(replayed.textContent).toContain('previous answer');
  view.rerender(<AgentView sessionId="ssh" shown={false} tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  expect(calls('acp_close')).toEqual([{hostSession:'ssh',id:'owned-handle',remember:true}]);
  reopened=true;
  view.rerender(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  fireEvent.click(screen.getByRole('button',{name:'Restore previous Antigravity conversation'}));
  await advance(0);
  expect(calls('acp_open').at(-1)).toEqual({hostSession:'ssh',cwd:'/work',permissions:true,previous:'owned-handle'});
  expect(screen.getByText('restored from the closed session')).toBeTruthy();

});

it.each([null,1])('hides Antigravity restore when the native receipt is absent or expires (%s)',async(retainFor)=>{
  antigravityHost(()=>({id:'owned-handle',sessionId:'provider-session'}),undefined,undefined,retainFor);
  const page=(shown:boolean)=><AgentView sessionId="ssh" shown={shown} tmux onShowTerminal={()=>{}}/>;
  const view=render(page(true));
  await advance(0);await startAntigravity();
  view.rerender(page(false));await advance(0);
  view.rerender(page(true));await advance(0);
  const restore=()=>screen.queryByRole('button',{name:'Restore previous Antigravity conversation'});
  if(retainFor) {
    expect(restore()).toBeTruthy();
    await advance(1_001);
  }
  expect(restore()).toBeNull();
});

async function beginPermissionTest(frames:Array<(frame:unknown)=>void>) {
  antigravityHost(()=>({id:'owned-handle',sessionId:'provider-session'}),undefined,frames);
  const view=render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);await startAntigravity();
  fireEvent.change(screen.getByRole('textbox',{name:'Message'}),{target:{value:'read'}});
  fireEvent.click(screen.getByRole('button',{name:'Send'}));await advance(0);
  return view;
}

it('shows the bounded request and sends only the chosen permission for the live turn',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];
  await beginPermissionTest(frames);
  const request={token:'one',title:'Read file',toolCallId:'tool-1',input:{path:'/work/file'},options:[{id:'allow',name:'Allow once',kind:'allow_once'},{id:'deny',name:'Reject once',kind:'reject_once'}],expiresInSeconds:60};
  await act(async()=>frames.shift()!({type:'permission',sessionId:'provider-session',request}));
  const group=screen.getByRole('group',{name:'Permission request'});
  expect(within(group).getByText('Read file')).toBeTruthy();expect(within(group).getByText(/\/work\/file/)).toBeTruthy();expect(within(group).getByText('Tool call: tool-1')).toBeTruthy();
  fireEvent.click(within(group).getByRole('button',{name:'Reject once: Reject once'}));await advance(0);
  expect(calls('acp_decide')).toEqual([{hostSession:'ssh',id:'owned-handle',token:'one',option:'deny'}]);
  expect(screen.queryByRole('group',{name:'Permission request'})).toBeNull();
  await act(async()=>frames.shift()!({type:'permissionClosed',sessionId:'provider-session',request:{token:'one',reason:'selected'}}));
  await act(async()=>frames.shift()!({type:'finished',sessionId:'provider-session',result:{stopReason:'end_turn'}}));
});

it('dismisses a permission by cancelling the turn',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  await act(async()=>frames.shift()!({type:'permission',sessionId:'provider-session',request:{token:'one',title:'Read',toolCallId:'t',input:{path:'/work'},options:[{id:'allow',name:'Allow once',kind:'allow_once'}],expiresInSeconds:60}}));
  fireEvent.click(screen.getByRole('button',{name:'Dismiss and cancel turn'}));await advance(0);
  expect(calls('acp_decide')).toEqual([]);expect(calls('acp_cancel')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
  expect(screen.queryByRole('group',{name:'Permission request'})).toBeNull();
});

it('cancels an expired permission and never chooses an option',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  await act(async()=>frames.shift()!({type:'permission',sessionId:'provider-session',request:{token:'expiring',title:'Read',toolCallId:'t',input:{path:'/work'},options:[{id:'allow',name:'Allow once',kind:'allow_once'}],expiresInSeconds:1}}));
  await advance(1001);
  expect(screen.queryByRole('group',{name:'Permission request'})).toBeNull();
  expect(calls('acp_decide')).toEqual([]);expect(calls('acp_cancel')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
});

it('retires permission controls when the selected view closes',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];const view=await beginPermissionTest(frames);
  await act(async()=>frames.shift()!({type:'permission',sessionId:'provider-session',request:{token:'one',title:'Read',toolCallId:'t',input:{path:'/work'},options:[{id:'allow',name:'Allow once',kind:'allow_once'}],expiresInSeconds:60}}));
  const choice=screen.getByRole('button',{name:'Allow once: Allow once'});
  view.rerender(<AgentView sessionId="ssh" shown={false} tmux onShowTerminal={()=>{}}/>);await advance(0);
  fireEvent.click(choice);expect(calls('acp_decide')).toEqual([]);expect(calls('acp_close')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
});

it('reviews structured answers before sending one bound form response',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  const request={token:'form-one',message:'Choose the plan',toolCallId:'tool-1',expiresInSeconds:60,schema:{properties:{name:{type:'string',title:'Name',minLength:2,pattern:'^[A-Za-z]+$'},mode:{type:'string',title:'Mode',oneOf:[{const:'s',title:'Safe',description:'Conservative changes'},{const:'f',title:'Fast'}]},count:{type:'integer',title:'Count',minimum:1,maximum:3},enabled:{type:'boolean',title:'Enabled'},tags:{type:'array',title:'Tags',items:{anyOf:[{const:'a',title:'Alpha'},{const:'b',title:'Beta'}]},minItems:1}},required:['name','mode','count','enabled','tags']}};
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request}));
  expect(screen.getByText('Choose the plan')).toBeTruthy();expect(screen.getByText('Pattern: ^[A-Za-z]+$')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Review answers'}));expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox',{name:'Name *'}),{target:{value:'Ada'}});
  expect(screen.getByRole('option',{name:'Safe — Conservative changes'})).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox',{name:'Mode *'}),{target:{value:'1'}});
  fireEvent.change(screen.getByRole('spinbutton',{name:'Count *'}),{target:{value:'2'}});
  fireEvent.change(screen.getByRole('combobox',{name:'Enabled *'}),{target:{value:'1'}});
  fireEvent.click(screen.getByRole('checkbox',{name:'Alpha'}));
  fireEvent.click(screen.getByRole('button',{name:'Review answers'}));
  expect(calls('acp_answer_form')).toEqual([]);expect(screen.getByText(/"name": "Ada"/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Edit answers'}));
  fireEvent.change(screen.getByRole('textbox',{name:'Name *'}),{target:{value:'Adele'}});
  fireEvent.click(screen.getByRole('button',{name:'Review answers'}));const send=screen.getByRole('button',{name:'Send answers'});fireEvent.click(send);fireEvent.click(send);await advance(0);
  expect(calls('acp_answer_form')).toEqual([{hostSession:'ssh',id:'owned-handle',token:'form-one',action:'accept',content:{name:'Adele',mode:'s',count:2,enabled:true,tags:['a']}}]);
  expect(screen.queryByRole('group',{name:'Antigravity requests information'})).toBeNull();
});

it.each(['decline','cancel'] as const)('explicitly %ss a structured question',async(action)=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request:{token:'form-two',message:'Choose',toolCallId:null,expiresInSeconds:60,schema:{properties:{}}}}));
  fireEvent.click(screen.getByRole('button',{name:action==='decline'?'Decline question':'Cancel question'}));await advance(0);
  expect(calls('acp_answer_form')).toEqual([{hostSession:'ssh',id:'owned-handle',token:'form-two',action}]);
});

it('keeps the form draft on a native validation rejection and allows retry',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request:{token:'retry',message:'Choose',toolCallId:null,expiresInSeconds:60,schema:{properties:{name:{type:'string',title:'Name'}},required:['name']}}}));
  fireEvent.change(screen.getByRole('textbox',{name:'Name *'}),{target:{value:'Ada'}});fireEvent.click(screen.getByRole('button',{name:'Review answers'}));
  vi.mocked(invoke).mockImplementationOnce(async()=>{throw {kind:'invalid_form_answer'};});
  fireEvent.click(screen.getByRole('button',{name:'Send answers'}));await advance(0);
  expect(screen.getByRole('alert').textContent).toContain('not accepted');expect(screen.getByText(/"name": "Ada"/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Edit answers'}));expect((screen.getByRole('textbox',{name:'Name *'}) as HTMLInputElement).value).toBe('Ada');
  fireEvent.click(screen.getByRole('button',{name:'Review answers'}));fireEvent.click(screen.getByRole('button',{name:'Send answers'}));await advance(0);
  expect(calls('acp_answer_form')).toHaveLength(2);expect(calls('acp_close')).toEqual([]);
});

it('keeps inherited field names and empty option values distinct from placeholders',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  const schema={properties:{constructor:{type:'string',title:'Constructor'},choice:{type:'string',title:'Choice',enum:['','x']}},required:['constructor','choice']};
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request:{token:'special',message:'Choose',toolCallId:null,expiresInSeconds:60,schema}}));
  expect((screen.getByRole('textbox',{name:'Constructor *'}) as HTMLInputElement).value).toBe('');
  fireEvent.change(screen.getByRole('textbox',{name:'Constructor *'}),{target:{value:'safe'}});
  fireEvent.change(screen.getByRole('combobox',{name:'Choice *'}),{target:{value:'1'}});
  fireEvent.click(screen.getByRole('button',{name:'Review answers'}));expect(screen.getByText(/"choice": ""/)).toBeTruthy();
});

it('retires a structured question after expiry or view closure',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];const view=await beginPermissionTest(frames);
  const request={token:'form-old',message:'Choose',toolCallId:null,expiresInSeconds:1,schema:{properties:{}}};
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request}));
  const decline=screen.getByRole('button',{name:'Decline question'});await advance(1001);fireEvent.click(decline);
  expect(calls('acp_answer_form')).toEqual([]);
  await act(async()=>frames.shift()!({type:'formClosed',sessionId:'provider-session',request:{token:'form-old',reason:'expired'}}));
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request:{...request,token:'form-new',expiresInSeconds:60}}));
  await act(async()=>frames.shift()!({type:'formClosed',sessionId:'provider-session',request:{token:'form-old',reason:'expired'}}));
  expect(screen.getByRole('group',{name:'Antigravity requests information'})).toBeTruthy();
  const stale=screen.getByRole('button',{name:'Decline question'});view.rerender(<AgentView sessionId="ssh" shown={false} tmux onShowTerminal={()=>{}}/>);await advance(0);fireEvent.click(stale);
  expect(calls('acp_answer_form')).toEqual([]);expect(calls('acp_close')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
});

it('rejects a stale structured answer after access is revoked',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];await beginPermissionTest(frames);
  await act(async()=>frames.shift()!({type:'form',sessionId:'provider-session',request:{token:'revoked',message:'Choose',toolCallId:null,expiresInSeconds:60,schema:{properties:{}}}}));
  const decline=screen.getByRole('button',{name:'Decline question'});await act(async()=>access(true));fireEvent.click(decline);
  expect(calls('acp_answer_form')).toEqual([]);
});

it('keeps simultaneous Antigravity forms tied to their host and handle',async()=>{
  const frames=new Map<string,(frame:unknown)=>void>();
  const hosts=['first','second'];
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:[row('Antigravity','%3')]};
    if(command==='tmux_chat')return tmuxChatReply(command,args);
    const {hostSession}=args as {hostSession:string};
    if(command==='acp_open')return {id:`handle-${hostSession}`,sessionId:'same-provider-session'};
    if(command==='acp_next')return new Promise(resolve=>{frames.set(hostSession,resolve);});
    if(command==='acp_prompt'||command==='acp_answer_form'||command==='acp_close')return undefined;
    throw new Error(`Unexpected ${command}`);
  });
  render(<>{hosts.map(id=><section key={id} aria-label={id}><AgentView sessionId={id} shown tmux onShowTerminal={()=>{}}/></section>)}</>);
  await advance(0);
  const host=(id:string)=>within(screen.getByRole('region',{name:id}));
  for(const id of hosts) {
    fireEvent.click(host(id).getByRole('button',{name:'Start Antigravity conversation'}));
    await advance(0);
    fireEvent.change(host(id).getByRole('textbox',{name:'Message'}),{target:{value:`Prompt for ${id}`}});
    fireEvent.click(host(id).getByRole('button',{name:'Send'}));
    await advance(0);
    await act(async()=>frames.get(id)!({type:'form',sessionId:'same-provider-session',request:{
      token:'same-token',message:`Question for ${id}`,schema:{type:'object',properties:{}},expiresInSeconds:30,
    }}));
  }
  fireEvent.click(host('first').getByRole('button',{name:'Decline question'}));await advance(0);
  expect(host('second').getByText('Question for second')).toBeTruthy();
  fireEvent.click(host('second').getByRole('button',{name:'Cancel question'}));await advance(0);
  expect(calls('acp_answer_form')).toEqual([
    {hostSession:'first',id:'handle-first',token:'same-token',action:'decline'},
    {hostSession:'second',id:'handle-second',token:'same-token',action:'cancel'},
  ]);
});

it('closes a late Antigravity start after the selected host is hidden',async()=>{
  let finish!:(value:unknown)=>void;
  antigravityHost(()=>new Promise(resolve=>{finish=resolve;}));
  const view=render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);
  await advance(0);
  fireEvent.click(screen.getByRole('button',{name:'Start Antigravity conversation'}));
  view.rerender(<AgentView sessionId="ssh" shown={false} tmux onShowTerminal={()=>{}}/>);
  await act(async()=>finish({id:'late-handle',sessionId:'provider-session'}));
  expect(calls('acp_close')).toEqual([{hostSession:'ssh',id:'late-handle'}]);
  expect(calls('acp_next')).toEqual([]);
});

it('retries a failed Antigravity start on the same selected host',async()=>{
  let attempt=0;
  antigravityHost(()=>{if(++attempt===1)throw new Error('unavailable');return {id:'retry-handle',sessionId:'provider-session'};});
  await mountTmux();
  await startAntigravity();
  expect(screen.getByRole('alert').textContent).toContain('unavailable');
  expect(screen.getByText('Check that the Antigravity CLI is installed and signed in on the selected host.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Try again'}));await advance(0);
  expect(screen.getByRole('textbox',{name:'Message'})).toBeTruthy();
  expect(calls('acp_open')).toEqual([{hostSession:'ssh',cwd:'/work',permissions:true},{hostSession:'ssh',cwd:'/work',permissions:true}]);
});

it('retires Antigravity controls on host and access changes',async()=>{
  antigravityHost(()=>({id:'bound-handle',sessionId:'provider-session'}));
  const view=render(<AgentView sessionId="ssh" shown tmux onShowTerminal={()=>{}}/>);await advance(0);
  await startAntigravity();
  view.rerender(<AgentView sessionId="new-host" shown tmux onShowTerminal={()=>{}}/>);await advance(0);
  expect(calls('acp_close')).toContainEqual({hostSession:'ssh',id:'bound-handle',remember:true});
  expect(screen.queryByRole('button',{name:'Restore previous Antigravity conversation'})).toBeNull();
  await startAntigravity();
  await act(async()=>access(true));
  expect(screen.queryByRole('textbox',{name:'Message'})).toBeNull();
});

it('closes Antigravity when the selected project changes',async()=>{
  let project='/work';
  antigravityHost(()=>({id:'project-handle',sessionId:'provider-session'}),()=>project);
  await mountTmux();
  await startAntigravity();
  project='/other';await advance(5000);
  expect(calls('acp_close')).toEqual([{hostSession:'ssh',id:'project-handle',remember:true}]);
  expect(screen.queryByRole('button',{name:'Restore previous Antigravity conversation'})).toBeNull();
  expect(screen.getByText('Start a separate conversation in /other.')).toBeTruthy();
});

it('keeps the current Antigravity conversation usable when reconnect is unsupported',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];
  antigravityHost(()=>({id:'owned-handle',sessionId:'provider-session'}),undefined,frames);
  await mountTmux();await startAntigravity();
  fireEvent.click(screen.getByRole('button',{name:'Reconnect conversation'}));await advance(0);
  await act(async()=>frames.shift()!({type:'resumeUnavailable',sessionId:'provider-session'}));
  expect(screen.getByText('Reconnect unavailable. The current conversation is still open.')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox',{name:'Message'}),{target:{value:'still here'}});
  fireEvent.click(screen.getByRole('button',{name:'Send'}));await advance(0);
  expect(calls('acp_prompt')).toEqual([{hostSession:'ssh',id:'owned-handle',text:'still here'}]);
});

it('names the history reload, not reconnect, when Antigravity cannot replay it',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];
  antigravityHost(()=>({id:'owned-handle',sessionId:'provider-session'}),undefined,frames);
  await mountTmux();await startAntigravity();
  fireEvent.click(screen.getByRole('button',{name:'Reload conversation history'}));await advance(0);
  await act(async()=>frames.shift()!({type:'resumeUnavailable',sessionId:'provider-session'}));
  expect(screen.getByText('Conversation history could not be reloaded. The current conversation is still open.')).toBeTruthy();
  expect(screen.queryByText(/Reconnect unavailable/)).toBeNull();
});

it('rejects an unsolicited Antigravity resume receipt',async()=>{
  const frames:Array<(frame:unknown)=>void>=[];
  antigravityHost(()=>({id:'owned-handle',sessionId:'provider-session'}),undefined,frames);
  await mountTmux();await startAntigravity();
  await act(async()=>frames.shift()!({type:'resumed',sessionId:'provider-session'}));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(calls('acp_close')).toEqual([{hostSession:'ssh',id:'owned-handle'}]);
});

/** Types a draft with a selected caret, then lets the agent report its conversation: the same field must carry both over. */
async function typeThenReport(draft:HTMLTextAreaElement,report:()=>void) {
  fireEvent.change(draft,{target:{value:'Keep this draft'}});
  draft.focus();draft.setSelectionRange(2,5);
  report();
  await advance(5000);
  await advance(2000);
}

describe('a pane-scoped Claude startup',()=>{
  const sessionId='55a7bd46-3b79-4e5c-88aa-12c856f17436';
  function startupHost(){
    const state={lifecycle:false,ordinaryReference:reference,reportOffline:false,paneCommand:'claude',freshPid:undefined as number|undefined,destination:{...tmuxChatSnapshot.destination},witnessPane:tmuxChatSnapshot.destination.paneId,replaceDuringRead:false,refuseInput:false,noWitness:false};
    const reportedAt='2026-11-09T10:00:00Z';
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='tmux_chat'){
        const {action}=args as {action:{kind:string}};
        if(action.kind==='snapshot')return {...tmuxChatSnapshot,paneCommand:state.paneCommand,destination:state.destination,...(state.freshPid?{freshPid:state.freshPid}:{})};
        if(action.kind==='input'&&state.refuseInput)throw new Error('Unconfirmed write');
        return tmuxChatReply(command,args);
      }
      if(command==='agent_snapshot'){
        if(state.reportOffline)throw new Error('Report read unavailable');
        return {schemaVersion:1,sessions:state.lifecycle?[{...row('Claude Code',state.destination.paneId,'done'),sessionId}]:[]};
      }
      if(command==='agent_reported_startup')return state.noWitness ? {schemaVersion:1,status:'missing'} : {schemaVersion:1,status:'available',sessionId,reference,paneId:state.witnessPane,reportedAt,
        destination:{...state.destination,paneId:state.witnessPane}};
      if(command==='agent_reported_history_reference')return {schemaVersion:1,status:'available',sessionId,reference:state.ordinaryReference,paneId:state.destination.paneId,reportedAt:'2026-11-09T10:05:00Z'};
      if(command==='agent_reported_conversation'){
        if(state.replaceDuringRead){state.destination={...state.destination,paneId:'%4'};return page('claude',turn('Old request','Old answer'));}
        return page('claude',state.lifecycle?turn('First request','First answer'):[]);
      }
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      throw new Error(`Unexpected ${command}`);
    });
    return state;
  }

  it.each(['claude','bash'])('opens and promotes the scoped Claude conversation when tmux names %s',async paneCommand=>{
    const state=startupHost();
    state.paneCommand=paneCommand;
    await mountTmux();
    expect(screen.getByText('No messages yet')).toBeTruthy();
    expect(screen.queryByText('No agent conversation for this terminal.')).toBeNull();
    expect(screen.queryByRole('region',{name:'Sessions'})).toBeNull();
    expect(calls('agent_reported_startup').length).toBeGreaterThanOrEqual(3);
    expect(calls('agent_reported_conversation')).toEqual([{sessionId:'ssh',agent:'claude',reference,startup:true,inlineImages:true}]);
    const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    await typeThenReport(draft,()=>{state.lifecycle=true;});
    expect(screen.getByText('First answer')).toBeTruthy();
    expect(calls('agent_reported_conversation').at(-1)).toEqual({sessionId:'ssh',agent:'claude',reference,inlineImages:true});
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(draft);
    expect(document.activeElement).toBe(draft);
    expect(draft).toMatchObject({value:'Keep this draft',selectionStart:2,selectionEnd:5});
    expect(calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input')).toEqual([]);
  });

  it('takes the first prompt a launch kept for this pane when the startup report is already there, without sending it',async()=>{
    const state=startupHost(),kept=paneDraftKey('["ssh","tmux:default"]','claude',state.destination.paneId),long='A long first prompt\n'.repeat(200);
    state.freshPid=77;
    saveDraft(kept,{text:long});flushDrafts();
    await mountTmux();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'}).value).toBe(long);
    expect(readDraft(kept)).toBeUndefined();
    expect(calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input')).toEqual([]);
    clearDraft(draftKey('ssh','claude',sessionId));
  });

  it.each(['snapshot outage','wrong pane','no host proof'] as const)('does not read a startup conversation from %s',async failure=>{
    const state=startupHost();
    if(failure==='snapshot outage')state.reportOffline=true;
    else if(failure==='wrong pane')state.witnessPane='%4';
    else {state.paneCommand='bash';state.noWitness=true;}
    await mountTmux();
    expect(transcriptReads()).toEqual([]);
    expect(calls('agent_reported_startup')).toHaveLength(failure==='snapshot outage'?0:1);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  });

  it('discards an owned read when the pane changed before the verified page returns',async()=>{
    const state=startupHost();
    state.replaceDuringRead=true;
    await mountTmux();
    expect(calls('agent_reported_conversation')).toHaveLength(1);
    expect(screen.queryByText('Old answer')).toBeNull();
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
  });

  it.each(['different reference','retired startup proof'] as const)('holds the draft when promotion has %s',async problem=>{
    const state=startupHost();
    await mountTmux();
    const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    fireEvent.change(draft,{target:{value:'Owned startup draft'}});
    if(problem==='different reference')state.ordinaryReference=nextReference;
    else state.noWitness=true;
    state.lifecycle=true;
    await advance(5000);
    await advance(3000);
    expect(screen.getByText('Rechecking the conversation. You can keep editing your draft.')).toBeTruthy();
    expect(screen.getByRole('textbox',{name:'Draft for this terminal'})).toBe(draft);
    expect(draft.value).toBe('Owned startup draft');
    expect(calls('agent_reported_conversation')).not.toContainEqual(expect.objectContaining({reference:nextReference}));
    expect(screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'}).disabled).toBe(true);
  });

  it.each(['delivered','uncertain'] as const)('permits one explicit startup prompt, with no mirror or retry when %s',async outcome=>{
    const state=startupHost();
    state.refuseInput=outcome==='uncertain';
    await mountTmux();
    const draft=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});
    const send=screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'});
    const inputs=()=>calls('tmux_chat').filter(args=>(args as {action:{kind:string}}).action.kind==='input');
    fireEvent.change(draft,{target:{value:'Native first prompt'}});
    await advance(0);
    expect(inputs()).toEqual([]);
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await advance(0);
    expect(inputs()).toEqual([{sessionId:'ssh',action:expect.objectContaining({
      input:{kind:'send',text:'Native first prompt'},source:{agent:'claude',path:reference,view:'conversation',inlineImages:false,startup:true},
    })}]);
    if(state.refuseInput)expect(draft.value).toBe('Native first prompt');
    fireEvent.change(draft,{target:{value:'Keep the next draft'}});
    await advance(0);
    expect(send.disabled).toBe(true);
    expect(screen.queryByRole('button',{name:'Retry'})).toBeNull();
    expect(inputs()).toHaveLength(1);
  });
});

describe('a fresh pane started as the agent itself, before any report',()=>{
  const sessionId='55a7bd46-3b79-4e5c-88aa-12c856f17436',rule='─'.repeat(100);
  // Each case is another pane process, as drafts of one process are kept apart from every other.
  let pid=4000;
  beforeEach(()=>{pid+=10;});
  const empty=['',rule,'❯ ',rule,'  ⏵⏵ auto mode on (shift+tab to cycle)'];
  // The host's tmux names the pane's own process in `freshPid` only for a pane it started as `claude` or `codex` with nothing between them.
  function freshHost(){
    const state={freshPid:pid as number|undefined,paneCommand:'claude',lifecycle:false,rows:empty,offline:undefined as 'report'|'pane'|undefined};
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='tmux_chat'){
        const {action}=args as {action:{kind:string;input?:{kind:string;last?:boolean}}};
        if(action.kind==='snapshot'&&state.offline==='pane')throw new Error('Pane read unavailable');
        if(action.kind==='snapshot')return {...tmuxChatSnapshot,paneCommand:state.paneCommand,...(state.freshPid?{freshPid:state.freshPid}:{})};
        if(action.input?.kind==='commit_prompt')return {kind:'delivered',nextOperation:(action as unknown as {operation:number}).operation+1,promptSha256:'a'.repeat(64)};
        if(action.input?.kind==='stage_prompt'&&action.input.last)return {kind:'delivered',nextOperation:(action as unknown as {operation:number}).operation+1,stagedSha256:'a'.repeat(64)};
        return tmuxChatReply(command,args);
      }
      if(command==='agent_snapshot'&&state.offline==='report')throw new Error('Report read unavailable');
      if(command==='agent_snapshot')return {schemaVersion:1,sessions:state.lifecycle?[{...row('Claude Code','%3','done'),sessionId}]:[]};
      if(command==='agent_reported_startup')return {schemaVersion:1,status:'missing'};
      if(command==='agent_reported_history_reference')return {schemaVersion:1,status:'available',sessionId,reference,paneId:'%3',reportedAt:'2026-11-09T10:05:00Z'};
      if(command==='agent_reported_conversation')return page('claude',state.lifecycle?turn('First request','First answer'):[]);
      if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
      throw new Error(`Unexpected ${command}`);
    });
    const listeners=new Set<()=>void>();
    const terminal={cursor:()=>({x:2,y:2}),size:()=>({rows:state.rows.length,columns:100}),readRows:(first:number,count:number)=>Array.from({length:count},(_,index)=>state.rows[first+index]??''),
      viewport:()=>({top:0,rows:state.rows.length,length:state.rows.length,following:true}),
      subscribe:(listener:(event:{type:'output'})=>void)=>{const notify=()=>listener({type:'output'});listeners.add(notify);return {dispose:()=>void listeners.delete(notify)};}} as unknown as NonNullable<Parameters<typeof AgentView>[0]['terminal']>;
    return {state,terminal};
  }
  const mount=async(terminal:NonNullable<Parameters<typeof AgentView>[0]['terminal']>)=>{
    render(<AgentView sessionId="ssh" shown tmux terminal={terminal} terminalInput={{backend:'tmux',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={()=>{}}/>);
    await advance(0);
  };
  const inputs=()=>calls('tmux_chat').map(args=>(args as {action:{kind:string;source?:unknown;input?:{kind:string}}}).action).filter(action=>action.kind==='input');
  const draftBox=()=>screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Draft for this terminal'});

  const expectKept=(draft:HTMLTextAreaElement)=>{
    expect(draftBox()).toBe(draft);
    expect(document.activeElement).toBe(draft);
    expect(draft.value).toBe('Keep this draft');expect([draft.selectionStart,draft.selectionEnd]).toEqual([2,5]);
  };

  it('offers the native editor for the pane process and binds only that process',async()=>{
    const {terminal}=freshHost();
    await mount(terminal);
    expect(draftBox()).toBeTruthy();
    expect(screen.queryByText('No agent conversation for this terminal.')).toBeNull();
    expect(calls('tmux_chat')).toContainEqual({sessionId:'ssh',action:expect.objectContaining({kind:'bind',source:{agent:'claude',path:'',view:'fresh',inlineImages:false,panePid:pid}})});
    expect(transcriptReads()).toEqual([]);
  });

  it.each([['a pane the host did not start as the agent itself',undefined],['an unknown program','bash']] as const)('offers no editor for %s',async(_name,paneCommand)=>{
    const {state,terminal}=freshHost();
    state.freshPid=undefined;
    if(paneCommand)state.paneCommand=paneCommand;
    await mount(terminal);
    expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
    expect(calls('tmux_chat')).not.toContainEqual({sessionId:'ssh',action:expect.objectContaining({source:expect.objectContaining({view:'fresh'})})});
  });

  it('sends one first prompt from the empty editor as a staged commit, never as typed keys',async()=>{
    const {terminal}=freshHost();
    await mount(terminal);
    fireEvent.change(draftBox(),{target:{value:'First prompt'}});
    await advance(0);
    fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));
    await advance(50);
    expect(inputs().map(action=>action.input?.kind)).toEqual(['stage_prompt','commit_prompt']);
    expect(inputs().every(action=>JSON.stringify(action.source)===JSON.stringify({agent:'claude',path:'',view:'fresh',inlineImages:false,panePid:pid}))).toBe(true);
    fireEvent.change(draftBox(),{target:{value:'Second prompt'}});
    await advance(0);
    expect(screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'}).disabled).toBe(true);
    expect(inputs()).toHaveLength(2);
  });

  it('keeps the same editor, focus, caret and draft when the process reports its conversation',async()=>{
    const {state,terminal}=freshHost();
    await mount(terminal);
    const draft=draftBox();
    await typeThenReport(draft,()=>{state.lifecycle=true;});
    expect(screen.getByText('First answer')).toBeTruthy();
    expectKept(draft);
    // The ordinary conversation editor mirrors its draft into the agent's box; nothing is submitted.
    expect(inputs().filter(action=>['send','send_long','stage_prompt','commit_prompt'].includes(action.input?.kind??''))).toEqual([]);
  });

  it.each(['report','pane'] as const)('keeps the editor, focus, caret and draft while the %s read fails, holding Send until the pane is read again',async offline=>{
    const {state,terminal}=freshHost();
    await mount(terminal);
    const draft=draftBox(),send=()=>screen.getByRole<HTMLButtonElement>('button',{name:'Send to the agent'});
    fireEvent.change(draft,{target:{value:'Keep this draft'}});
    draft.focus();draft.setSelectionRange(2,5);
    await advance(0);
    state.offline=offline;
    await advance(5000);
    expectKept(draft);
    expect(send().disabled).toBe(true);
    state.offline=undefined;
    await advance(5000);
    expect(draftBox()).toBe(draft);
    expect(document.activeElement).toBe(draft);
    expect(send().disabled).toBe(false);
    expect(inputs()).toEqual([]);
  });

  /** A draft typed before the first report, in the editor that report then carried into its conversation. */
  async function carried() {
    const {state,terminal}=freshHost();
    await mount(terminal);
    const draft=draftBox();
    await typeThenReport(draft,()=>{state.lifecycle=true;});
    return {state,draft};
  }

  it('keeps the editor that was carried into the reported conversation while the report read fails',async()=>{
    const {state,draft}=await carried();
    state.offline='report';
    await advance(5000);
    expect(draftBox()).toBe(draft);
    state.offline=undefined;
    await advance(5000);
    expect(draftBox()).toBe(draft);
    expect(document.activeElement).toBe(draft);
  });

  it('keeps the carried editor while the reported process is briefly not the foreground program of its pane',async()=>{
    const {state,draft}=await carried();
    state.freshPid=undefined;state.paneCommand='vim';
    await advance(5000);
    expectKept(draft);
    state.freshPid=pid;state.paneCommand='claude';
    await advance(5000);
    expectKept(draft);
  });

  describe('the first prompt a launch kept for its new pane',()=>{
    const owner='["ssh","tmux:default"]',long='A long first prompt 😀\nsecond line\n'.repeat(3000);
    const keep=(pane:string,agent='claude')=>{saveDraft(paneDraftKey(owner,agent,pane),{text:long});flushDrafts();};
    const sent=()=>inputs().filter(action=>['send','send_long','stage_prompt','commit_prompt'].includes(action.input?.kind??''));

    it('is moved once into the empty editor of the pane the launch named, and is not sent',async()=>{
      const {terminal}=freshHost();
      keep('%3');
      await mount(terminal);
      expect(draftBox().value).toBe(long);
      expect(readDraft(paneDraftKey(owner,'claude','%3'))).toBeUndefined();
      await advance(5000);
      expect(draftBox().value).toBe(long);
      expect(sent()).toEqual([]);
    });

    it('appears in an editor that was already open when the launch finished saving it',async()=>{
      const {terminal}=freshHost();
      await mount(terminal);
      expect(draftBox().value).toBe('');
      keep('%3');
      await advance(5000);
      expect(draftBox().value).toBe(long);
      expect(sent()).toEqual([]);
    });

    it.each([['another pane','%9','claude'],['another agent','%3','codex']])('is not given to %s',async(_name,pane,agent)=>{
      const {terminal}=freshHost();
      keep(pane,agent);
      await mount(terminal);
      expect(draftBox().value).toBe('');
      expect(readDraft(paneDraftKey(owner,agent,pane))?.text).toBe(long);
    });

    it('never replaces what the pane already has',async()=>{
      const {terminal}=freshHost();
      saveDraft(draftKey('ssh','claude',`fresh:%3:${pid}`),{text:'typed here first'});flushDrafts();
      keep('%3');
      await mount(terminal);
      expect(draftBox().value).toBe('typed here first');
      expect(readDraft(paneDraftKey(owner,'claude','%3'))?.text).toBe(long);
    });

    it.each([['its own process','claude',true],['a shell-run or replaced process','claude',false],['another agent','codex',true]])('is taken by a conversation reported before the view looked only for %s',async(_name,agent,direct)=>{
      const {state,terminal}=freshHost();
      state.lifecycle=true;
      if(!direct)state.freshPid=undefined;
      keep('%3',agent);
      await mount(terminal);
      await advance(2000);
      const taken=agent==='claude'&&direct;
      expect(draftBox().value).toBe(taken?long:'');
      expect(readDraft(paneDraftKey(owner,agent,'%3'))?.text).toBe(taken?undefined:long);
      expect(sent()).toEqual([]);
      clearDraft(paneDraftKey(owner,agent,'%3'));clearDraft(draftKey('ssh','claude',sessionId));
    });

    it('goes with the conversation when the agent reports, still unsent',async()=>{
      const {state,terminal}=freshHost();
      keep('%3');
      await mount(terminal);
      state.lifecycle=true;
      await advance(5000);
      await advance(2000);
      expect(screen.getByText('First answer')).toBeTruthy();
      expect(draftBox().value).toBe(long);
      expect(sent()).toEqual([]);
    });
  });

  it.each([['',undefined],[', also while the report read fails','report']] as const)('gives a different process of the same pane an empty editor and never its predecessor draft%s',async(_when,offline)=>{
    const {state,terminal}=freshHost();
    await mount(terminal);
    const draft=draftBox();
    fireEvent.change(draft,{target:{value:'For the first process'}});
    await advance(0);
    state.offline=offline;state.freshPid=pid+1;
    await advance(5000);
    if(offline){
      expect(screen.queryByRole('textbox',{name:'Draft for this terminal'})).toBeNull();
      state.offline=undefined;
      await advance(5000);
    }
    expect(draftBox()).not.toBe(draft);
    expect(draftBox().value).toBe('');
    // A report that arrives for the new process cannot adopt the old process's draft either.
    state.lifecycle=true;
    await advance(5000);
    await advance(2000);
    expect(screen.getByText('First answer')).toBeTruthy();
    expect(draftBox().value).toBe('');
  });
});
