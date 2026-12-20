// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {captureAccess} from './access';
import {AgentLaunch,AgentResume,resumeRequest,type AgentLaunchRequest,type OpenTerminal} from './HerdrWorkspaceCreateDialog';
import type {HerdrTree} from './useHerdrNavigation';
import {chatFollowAccess as access} from './test/chatFollowAccess';
import {clearDraft,herdrRuntimeId,paneDraftKey,pendingInitialDrafts,readDraft} from './agentDrafts';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

const kinds=[
  {kind:'codex',label:'Codex',executable:'codex',prompt:true,installed:true},
  {kind:'claude',label:'Claude Code',executable:'claude',prompt:true,installed:false},
  {kind:'opencode',label:'OpenCode',executable:'opencode',prompt:false,installed:true},
  {kind:'gemini',label:'Gemini CLI',executable:'gemini',prompt:false,installed:true},
  {kind:'qwen',label:'Qwen Code',executable:'qwen',prompt:false,installed:true},
  {kind:'kimi',label:'Kimi CLI',executable:'kimi',prompt:false,installed:true},
  {kind:'cursor',label:'Cursor Agent',executable:'cursor-agent',prompt:false,installed:true},
];
const repository={root:'/srv/app',main:'/srv/app',head:'main',detached:false,worktrees:['/srv/app','/srv/app-worktrees/old']};
const plan={steps:[{stage:'agentCheck',argv:['command'],command:"'command' '-v' '--' 'codex'"},{stage:'window',argv:['tmux'],command:"'tmux' 'new-window'"}]};
const terminalPlan={steps:[plan.steps[0],{stage:'terminal',argv:['sh'],command:"'sh' '-c' 'cd \"$1\" && shift && exec \"$@\"' 'sh' '/srv/api' 'codex'"}]};
let outcome:Record<string,unknown>;
const calls=(name:string)=>vi.mocked(invoke).mock.calls.filter(([command])=>command===name).map(([,args])=>args);
const typing=(element:HTMLElement,value:string)=>fireEvent.change(element,{target:{value}});
const created=vi.fn();
const terminal=vi.fn<OpenTerminal>();
type Multiplexer=NonNullable<Extract<Parameters<typeof AgentLaunch>[0],{multiplexer:object}>['multiplexer']>;
/** A session with a multiplexer, or none: then the launch opens a new terminal session. */
async function open(multiplexer:Multiplexer|'terminal'={kind:'tmux',name:'work'},tree?:HerdrTree,draftOwner?:string) {
  render(<AgentLaunch sessionId="ssh" lease={captureAccess()} {...(multiplexer==='terminal'?{openTerminal:terminal}:{multiplexer})} draftOwner={draftOwner} tree={tree} disabled={false} label="New agent" onCreated={created}/>);
  fireEvent.click(screen.getByRole('button',{name:'New agent'}));
  const dialog=await screen.findByRole('dialog',{name:'New agent'});
  await within(dialog).findByRole('combobox',{name:'Agent'});
  return dialog;
}
const choose=(dialog:HTMLElement,kind='codex')=>fireEvent.change(within(dialog).getByRole('combobox',{name:'Agent'}),{target:{value:kind}});
const where=(dialog:HTMLElement,name:string)=>fireEvent.click(within(dialog).getByRole('radio',{name}));
const folder=(dialog:HTMLElement,value:string,field='Host folder')=>typing(within(dialog).getByRole('textbox',{name:field}),value);
const inRepository=(dialog:HTMLElement,value:string)=>folder(dialog,value,'A folder inside the Git repository');
const review=async(dialog:HTMLElement)=>{fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));await within(dialog).findByText(/Only these exact commands/);};
const name=expect.stringMatching(/^[a-z]+-[0-9a-f]{8}$/);
/** Nothing has run while the commands were reviewed; confirming runs exactly the reviewed request in the tmux session. */
const confirmed=async(dialog:HTMLElement,request:unknown)=>{
  expect(calls('multiplexer_launch')).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
  await waitFor(()=>expect(created).toHaveBeenCalledWith('%7',{agent:'Codex',folder:expect.any(String)}));
  expect(calls('multiplexer_launch')).toEqual([{sessionId:'ssh',multiplexer:{kind:'tmux',name:'work'},request}]);
};

beforeEach(()=>{
  localStorage.clear();created.mockReset();vi.mocked(invoke).mockReset();access();
  outcome={paneId:'%7'};terminal.mockReset().mockResolvedValue();
  vi.mocked(invoke).mockImplementation(async(command)=>{
    switch(command) {
      case 'herdr_agent_kinds':return kinds;
      case 'herdr_repository':return repository;
      case 'multiplexer_launch_plan':case 'herdr_workspace_plan':return plan;
      case 'terminal_launch_plan':return terminalPlan;
      case 'multiplexer_launch':case 'herdr_workspace_create':case 'terminal_launch_prepare':return outcome;
      default:throw new Error(`Unexpected ${command}`);
    }
  });
});
afterEach(cleanup);
/** Confirms the Herdr commands under review: exactly the reviewed request creates the workspace, which is then reported. */
async function confirmHerdr(dialog:HTMLElement,button:string,request:unknown) {
  outcome={workspaceId:'w9',paneId:'w9:p1'};
  fireEvent.click(within(dialog).getByRole('button',{name:button}));
  await waitFor(()=>expect(created).toHaveBeenCalledWith('w9',{agent:expect.any(String),folder:expect.any(String)}));
  expect(calls('herdr_workspace_create')).toEqual([{sessionId:'ssh',name:'default',request}]);
}

describe('the New agent launcher',()=>{
  it('lists every supported agent and offers only the installed ones',async()=>{
    const dialog=await open();
    const options=within(dialog).getAllByRole('option').map(option=>[option.textContent,(option as HTMLOptionElement).disabled]);
    expect(options).toEqual([['Choose an agent',false],['Codex (codex)',false],['Claude Code (claude) · not installed',true],['OpenCode (opencode)',false],['Gemini CLI (gemini)',false],['Qwen Code (qwen)',false],['Kimi CLI (kimi)',false],['Cursor Agent (cursor-agent)',false]]);
  });

  it('starts an agent in an existing folder of the tmux session only after the reviewed commands are confirmed',async()=>{
    const dialog=await open();
    choose(dialog);
    folder(dialog,'/srv/api');
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),"review 'this'\nthen $(id);");
    await review(dialog);
    const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name,prompt:"review 'this'\nthen $(id);"}};
    expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'tmux',name:'work'},request}]);
    expect(within(dialog).getAllByRole('code').map(code=>code.textContent)).toEqual(plan.steps.map(step=>step.command));
    expect(within(dialog).getByText(/becomes the current one/)).toBeTruthy();
    await confirmed(dialog,request);
    expect(calls('herdr_workspace_plan')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for a new folder to be created and takes its label from the typed one',async()=>{
    const dialog=await open();
    choose(dialog);where(dialog,'A new folder');
    folder(dialog,'/srv/new project');
    typing(within(dialog).getByRole('textbox',{name:'Label (optional)'}),'scratch');
    await review(dialog);
    expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'tmux',name:'work'},request:{target:{type:'directory',label:'scratch',directory:'/srv/new project',create:true},agent:{kind:'codex',name}}}]);
  });

  it('reads the repository of a folder, suggests a branch and a path and asks for a new worktree',async()=>{
    const dialog=await open({kind:'zellij',name:'main'});
    choose(dialog);where(dialog,'A new Git worktree');
    expect((within(dialog).getByRole('button',{name:'Review commands'}) as HTMLButtonElement).disabled).toBe(true);
    inRepository(dialog,'/srv/app/src');
    fireEvent.click(within(dialog).getByRole('button',{name:'Read the repository'}));
    const branch=await within(dialog).findByRole('textbox',{name:'New branch'});
    expect(calls('herdr_repository')).toEqual([{sessionId:'ssh',directory:'/srv/app/src'}]);
    expect((branch as HTMLInputElement).value).toBe('src');
    expect((within(dialog).getByRole('textbox',{name:'Base revision'}) as HTMLInputElement).value).toBe('main');
    typing(branch,'feat/launcher');
    expect((within(dialog).getByRole('textbox',{name:'Worktree path'}) as HTMLInputElement).value).toBe('/srv/app-worktrees/feat-launcher');
    await review(dialog);
    expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'zellij',name:'main'},request:{target:{type:'worktree',repository:'/srv/app',branch:'feat/launcher',base:'main',path:'/srv/app-worktrees/feat-launcher'},agent:{kind:'codex',name}}}]);
    expect(within(dialog).getByText(/new Zellij pane/)).toBeTruthy();
    outcome={paneId:'terminal_4',worktree:'/srv/app-worktrees/feat-launcher'};
    fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
    await waitFor(()=>expect(created).toHaveBeenCalledWith('terminal_4',{agent:'Codex',folder:'/srv/app-worktrees/feat-launcher'}));
  });

  it('shows a spinner and a busy button while the commands run, and reports what started once they finish',async()=>{
    const dialog=await open();
    choose(dialog);folder(dialog,'/srv/api');
    await review(dialog);
    let finish:(value:unknown)=>void=()=>undefined;
    vi.mocked(invoke).mockImplementation(async(command)=>command==='multiplexer_launch'?await new Promise(resolve=>{finish=resolve;}):command==='herdr_agent_kinds'?kinds:plan);
    fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
    const status=await within(dialog).findByText('Running the commands…');
    expect(status.closest('[role="status"]')?.querySelector('.spinner')).toBeTruthy();
    const busy=within(dialog).getByRole('button',{name:'Starting…'}) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(created).not.toHaveBeenCalled();
    finish({paneId:'%7'});
    await waitFor(()=>expect(created).toHaveBeenCalledWith('%7',{agent:'Codex',folder:'/srv/api'}));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('forgets a repository read for another folder',async()=>{
    const dialog=await open();
    choose(dialog);where(dialog,'A new Git worktree');
    inRepository(dialog,'/srv/app');
    fireEvent.click(within(dialog).getByRole('button',{name:'Read the repository'}));
    await within(dialog).findByRole('textbox',{name:'New branch'});
    inRepository(dialog,'/srv/other');
    expect(within(dialog).queryByRole('textbox',{name:'New branch'})).toBeNull();
    expect((within(dialog).getByRole('button',{name:'Review commands'}) as HTMLButtonElement).disabled).toBe(true);
  });

  it('refuses what the host would refuse before any plan is asked for',async()=>{
    const dialog=await open();
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
    expect(within(dialog).getByRole('alert').textContent).toBe('Choose which agent to start.');
    choose(dialog);
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/absolute path/);
    folder(dialog,'/srv/api');
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),'-p');
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/does not start with -/);
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),'back\\slash');
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/backslashes/);
    expect(calls('multiplexer_launch_plan')).toEqual([]);
    // An agent without an initial prompt offers no prompt field.
    choose(dialog,'opencode');
    expect(within(dialog).queryByRole('textbox',{name:'Initial prompt (optional)'})).toBeNull();
  });

  it('keeps a created folder and the failure when the window does not open',async()=>{
    const dialog=await open();
    choose(dialog);where(dialog,'A new folder');folder(dialog,'/srv/fresh');
    await review(dialog);
    outcome={folder:'/srv/fresh',failure:{stage:'window',message:"can't find session: work"}};
    fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
    const alert=await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('The folder /srv/fresh exists on the host.');
    expect(alert.textContent).toContain("Open a tmux window running the agent");
    expect(alert.textContent).toContain("can't find session: work");
    expect(created).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('button',{name:'Open workspace'})).toBeNull();
  });

  it('uses the Herdr commands for a Herdr server and a single-line prompt',async()=>{
    const dialog=await open({kind:'herdr',name:'default'});
    choose(dialog);folder(dialog,'/srv/api');
    expect(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}).tagName).toBe('INPUT');
    await review(dialog);
    const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name}};
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request}]);
    expect(calls('multiplexer_launch_plan')).toEqual([]);
    expect(within(dialog).getByText(/becomes the first pane of the new workspace/)).toBeTruthy();
    await confirmHerdr(dialog,'Create and start agent',request);
  });
});

describe('the native Windows launcher',()=>{
  const home=String.raw`C:\Users\owner`, workspace=`${home}\\work`;
  const windowsRepository={root:'C:/Users/owner/work',main:'C:/Users/owner/work',head:'main',detached:false,worktrees:[]};
  function windowsHost(shim:boolean) {
    const fallback=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command,args,options)=>{
      switch(command) {
        case 'herdr_agent_kinds':return Promise.resolve([{...kinds[0],nativeWindows:true,...(shim?{executable:'codex.cmd',prompt:false,shim:true}:{executable:'codex.exe'})}]);
        case 'host_home':return Promise.resolve(home);
        case 'list_directory':return Promise.resolve((args as {path:string}).path===home?[{name:'work',isDir:true}]:[]);
        case 'herdr_repository':return Promise.resolve(windowsRepository);
        default:return fallback(command,args,options);
      }
    });
  }

  it('browses the native home and reviews a shim launch while retaining its long prompt as an Agent view draft',async()=>{
    windowsHost(true);
    const dialog=await open('terminal');
    choose(dialog);
    expect(calls('herdr_agent_kinds')).toEqual([{sessionId:'ssh',terminalLaunch:true}]);
    expect(within(dialog).queryByRole('textbox',{name:'Arguments (optional)'})).toBeNull();
    const prompt='Keep this long prompt for the conversation.\n'.repeat(125);
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),prompt);
    fireEvent.click(within(dialog).getByRole('button',{name:'Browse host folders'}));
    fireEvent.click(await within(dialog).findByRole('button',{name:'work'}));
    expect(calls('host_home')).toEqual([{sessionId:'ssh'}]);
    expect(calls('list_directory')).toEqual([{sessionId:'ssh',path:home},{sessionId:'ssh',path:workspace}]);
    expect(within(dialog).getByRole('textbox',{name:'Host folder'})).toHaveProperty('value',workspace);
    fireEvent.click(within(dialog).getByRole('button',{name:'Parent folder'}));
    expect(within(dialog).getByRole('textbox',{name:'Host folder'})).toHaveProperty('value',home);
    fireEvent.click(await within(dialog).findByRole('button',{name:'work'}));
    await review(dialog);
    const request={target:{type:'directory',label:'work',directory:workspace},agent:{kind:'codex',name},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)};
    expect(calls('terminal_launch_plan')).toEqual([{sessionId:'ssh',request}]);
    expect(calls('terminal_launch_prepare')).toEqual([]);
    expect(terminal).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
    await waitFor(()=>expect(terminal).toHaveBeenCalledWith(request,prompt));
    expect(calls('terminal_launch_prepare')).toEqual([{sessionId:'ssh',request}]);
  });

  it('rejects relative Windows folders and reviews a native Git worktree with the executable prompt',async()=>{
    windowsHost(false);
    const dialog=await open('terminal');
    choose(dialog);where(dialog,'A new Git worktree');
    const read=within(dialog).getByRole('button',{name:'Read the repository'});
    inRepository(dialog,String.raw`C:work\src`);
    fireEvent.click(read);
    expect(within(dialog).getByRole('alert').textContent).toMatch(/absolute drive path/);
    expect(calls('herdr_repository')).toEqual([]);
    inRepository(dialog,'C:/Users/owner/work/src');
    fireEvent.click(read);
    typing(await within(dialog).findByRole('textbox',{name:'New branch'}),'feat/launcher');
    const path=String.raw`C:\Users\owner\work-worktrees\feat-launcher`;
    expect(within(dialog).getByRole('textbox',{name:'Worktree path'})).toHaveProperty('value',path);
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),'Explain this checkout');
    await review(dialog);
    expect(calls('terminal_launch_plan')).toEqual([{sessionId:'ssh',request:{
      target:{type:'worktree',repository:windowsRepository.root,branch:'feat/launcher',base:'main',path},
      agent:{kind:'codex',name,prompt:'Explain this checkout'},terminalId:expect.any(String),
    }}]);
  });
});

describe('where Herdr puts the new agent',()=>{
  const status='idle' as const;
  const tree:HerdrTree={
    workspaces:[{workspace_id:'w1',label:'docs',focused:false,agent_status:status},{workspace_id:'w2',label:'api',focused:true,agent_status:status}],
    tabs:[{workspace_id:'w1',tab_id:'w1:t1',label:'main',number:1,focused:true,agent_status:status},{workspace_id:'w2',tab_id:'w2:t1',label:'main',number:1,focused:true,agent_status:status}],
    panes:[{workspace_id:'w1',tab_id:'w1:t1',pane_id:'w1:p1',cwd:'/srv/docs',focused:true,agent_status:status},{workspace_id:'w2',tab_id:'w2:t1',pane_id:'w2:p1',cwd:'/srv/api',focused:true,agent_status:status}],
  };
  const agent={kind:'codex',name};
  it('offers the choice only for Herdr and keeps a new workspace as the default request',async()=>{
    for(const multiplexer of [{kind:'tmux' as const,name:'work'},{kind:'zellij' as const,name:'work'}]) {
      const dialog=await open(multiplexer,tree);
      expect(within(dialog).queryByRole('group',{name:'Herdr placement'})).toBeNull();
      cleanup();
    }
    const dialog=await open({kind:'herdr',name:'default'},tree);
    expect(within(dialog).getByRole('radio',{name:'New workspace'})).toHaveProperty('checked',true);
    expect(within(dialog).queryByRole('combobox',{name:'Workspace'})).toBeNull();
    choose(dialog);folder(dialog,'/srv/api');
    await review(dialog);
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request:{target:{type:'directory',label:'api',directory:'/srv/api'},agent}}]);
  });

  it('starts the agent in a new tab of the chosen workspace, in that workspace folder by default',async()=>{
    const dialog=await open({kind:'herdr',name:'default'},tree);
    choose(dialog);
    where(dialog,'New tab in an existing workspace');
    const select=within(dialog).getByRole('combobox',{name:'Workspace'}) as HTMLSelectElement;
    // The focused workspace comes first and its folder fills the folder field.
    expect([...select.options].map(option=>option.textContent)).toEqual(['api · /srv/api','docs · /srv/docs']);
    expect(select.value).toBe('w2');
    expect((within(dialog).getByRole('textbox',{name:'Host folder'}) as HTMLInputElement).value).toBe('/srv/api');
    fireEvent.change(select,{target:{value:'w1'}});
    expect((within(dialog).getByRole('textbox',{name:'Host folder'}) as HTMLInputElement).value).toBe('/srv/docs');
    typing(within(dialog).getByRole('textbox',{name:'Tab label (optional)'}),'notes');
    await review(dialog);
    const request={target:{type:'directory',label:'notes',directory:'/srv/docs'},placement:{type:'tab',workspace:'w1'},agent};
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request}]);
    expect(within(dialog).getByText(/becomes the first pane of the new tab/)).toBeTruthy();
    await confirmHerdr(dialog,'Create and start agent',request);
  });

  it('cannot ask for a tab when the session reports no workspace',async()=>{
    const dialog=await open({kind:'herdr',name:'default'},{workspaces:[],tabs:[],panes:[]});
    expect(within(dialog).getByRole('radio',{name:'New tab in an existing workspace'})).toHaveProperty('disabled',true);
  });
});

describe('resuming an earlier session',()=>{
  const session='019a1b2c-3d4e-4f60-8a9b-0c1d2e3f4a5b';
  const agent={kind:'claude',name,resume:session};
  it('asks for a launch only with a valid session ID and an absolute folder',()=>{
    expect(resumeRequest('claude',session,'/srv/app')).toEqual({target:{type:'directory',label:'app',directory:'/srv/app'},agent});
    // An ID that could read as an option, a short one and a relative folder never reach the host.
    for(const [id,folder] of [['-abcdefgh','/srv/app'],['--resume','/srv/app'],['abc','/srv/app'],['a'.repeat(65),'/srv/app'],['abcd efgh','/srv/app'],[session,'srv/app'],[session,'/srv/../app']])expect(resumeRequest('codex',id,folder),`${id} ${folder}`).toBeUndefined();
  });

  it('shows the Herdr commands first and runs exactly that request once confirmed',async()=>{
    const request=resumeRequest('claude',session,'/srv/app')!;
    render(<AgentResume sessionId="ssh" lease={captureAccess()} multiplexer={{kind:'herdr',name:'default'}} request={request} close={vi.fn()} onCreated={created}/>);
    const dialog=await screen.findByRole('dialog',{name:'Resume in a new pane'});
    await within(dialog).findByText(/Only these exact commands/);
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request}]);
    expect(calls('herdr_workspace_create')).toEqual([]);
    await confirmHerdr(dialog,'Resume in a new pane',request);
  });

  describe('with the agent own arguments and its YOLO flag',()=>{
    const argumentsField=(dialog:HTMLElement)=>within(dialog).getByRole('textbox',{name:'Arguments (optional)'});
    const yoloBox=(dialog:HTMLElement,flag:string)=>within(dialog).getByRole('checkbox',{name:new RegExp(`YOLO: skip approval prompts \\(${flag}\\)`)}) as HTMLInputElement;

    it('sends the YOLO flag and the typed words as separate argv entries before the prompt, only after the reviewed commands are confirmed',async()=>{
      const dialog=await open();
      choose(dialog);folder(dialog,'/srv/api');
      const flag='--dangerously-bypass-approvals-and-sandbox';
      expect(yoloBox(dialog,flag).checked).toBe(false);
      typing(argumentsField(dialog),`--model "two words" '$(id);' *`);
      fireEvent.click(yoloBox(dialog,flag));
      expect(within(dialog).getByRole('note').textContent).toMatch(/YOLO turns off Codex's approval prompts/);
      typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),'go');
      await review(dialog);
      const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name,prompt:'go',args:[flag,'--model','two words','$(id);','*']}};
      expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'tmux',name:'work'},request}]);
      expect(within(dialog).getByRole('note').textContent).toMatch(/runs commands and changes files without asking/);
      await confirmed(dialog,request);
    });

    it('offers YOLO per agent with its own flag, off for each, and sends only the arguments when it is not ticked',async()=>{
      const dialog=await open();
      choose(dialog);folder(dialog,'/srv/api');
      fireEvent.click(yoloBox(dialog,'--dangerously-bypass-approvals-and-sandbox'));
      choose(dialog,'opencode');
      expect(yoloBox(dialog,'--auto').checked).toBe(false);
      choose(dialog);
      expect(yoloBox(dialog,'--dangerously-bypass-approvals-and-sandbox').checked).toBe(false);
      choose(dialog,'opencode');
      typing(argumentsField(dialog),'--continue');
      await review(dialog);
      expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'tmux',name:'work'},request:{target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'opencode',name,args:['--continue']}}}]);
      expect(within(dialog).queryByRole('note')).toBeNull();
    });

    it('remembers YOLO only for the agent it was asked for, starts the next dialog ticked and sends the flag', async()=>{
      let dialog=await open();
      choose(dialog);folder(dialog,'/srv/api');
      const codex='--dangerously-bypass-approvals-and-sandbox';
      fireEvent.click(yoloBox(dialog,codex));
      fireEvent.click(within(dialog).getByRole('checkbox',{name:'Remember for Codex: start with YOLO ticked next time'}));
      cleanup();
      dialog=await open();
      choose(dialog,'opencode');
      expect(yoloBox(dialog,'--auto').checked).toBe(false);
      choose(dialog);folder(dialog,'/srv/api');
      expect(yoloBox(dialog,codex).checked).toBe(true);
      await review(dialog);
      expect(calls('multiplexer_launch_plan')[0]).toMatchObject({request:{agent:{kind:'codex',args:[codex]}}});
    });

    it('offers the Gemini preset off by default and remembers it only when requested',async()=>{
      let dialog=await open();
      choose(dialog,'gemini');folder(dialog,'/srv/api');
      expect(yoloBox(dialog,'--yolo').checked).toBe(false);
      fireEvent.click(yoloBox(dialog,'--yolo'));
      fireEvent.click(within(dialog).getByRole('checkbox',{name:'Remember for Gemini CLI: start with YOLO ticked next time'}));
      cleanup();
      dialog=await open();
      choose(dialog);expect(yoloBox(dialog,'--dangerously-bypass-approvals-and-sandbox').checked).toBe(false);
      choose(dialog,'qwen');expect(yoloBox(dialog,'--yolo').checked).toBe(false);
      choose(dialog,'gemini');folder(dialog,'/srv/api');
      expect(yoloBox(dialog,'--yolo').checked).toBe(true);
      await review(dialog);
      expect(calls('multiplexer_launch_plan')[0]).toMatchObject({request:{agent:{kind:'gemini',args:['--yolo']}}});
    });

    it('includes Qwen YOLO only when chosen and shows it in the reviewed request',async()=>{
      const dialog=await open();
      choose(dialog,'qwen');folder(dialog,'/srv/api');
      expect(yoloBox(dialog,'--yolo').checked).toBe(false);
      fireEvent.click(yoloBox(dialog,'--yolo'));
      await review(dialog);
      expect(calls('multiplexer_launch_plan')[0]).toMatchObject({request:{agent:{kind:'qwen',args:['--yolo']}}});
    });

    it('warns Kimi YOLO can approve all actions and reviews the chosen flag',async()=>{
      const dialog=await open();
      choose(dialog,'kimi');folder(dialog,'/srv/api');
      const toggle=within(dialog).getByRole('checkbox',{name:'YOLO: enable automatic approvals (--yolo)'}) as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      fireEvent.click(toggle);
      expect(within(dialog).getByRole('note').textContent).toContain('some versions approve all actions without asking');
      await review(dialog);
      expect(within(dialog).getByRole('note').textContent).toContain('some versions approve all actions without asking');
      expect(calls('multiplexer_launch_plan')[0]).toMatchObject({request:{agent:{kind:'kimi',args:['--yolo']}}});
    });

    it('explains Cursor YOLO may retain explicit denies and reviews the chosen flag',async()=>{
      const dialog=await open();
      choose(dialog,'cursor');folder(dialog,'/srv/api');
      const toggle=within(dialog).getByRole('checkbox',{name:'YOLO: allow commands automatically (--yolo)'}) as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      fireEvent.click(toggle);
      expect(within(dialog).getByRole('note').textContent).toContain('explicit deny rules may still apply');
      await review(dialog);
      expect(within(dialog).getByRole('note').textContent).toContain('explicit deny rules may still apply');
      expect(calls('multiplexer_launch_plan')[0]).toMatchObject({request:{agent:{kind:'cursor',args:['--yolo']}}});
    });

    it('refuses arguments the host would not run as one word before any plan is asked for',async()=>{
      const dialog=await open();
      choose(dialog);folder(dialog,'/srv/api');
      const refuse=async(text:string,message:RegExp)=>{
        typing(argumentsField(dialog),text);
        fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
        await waitFor(()=>expect(within(dialog).getByText(message)).toBeTruthy());
        expect(calls('multiplexer_launch_plan')).toEqual([]);
      };
      await refuse('--append "open',/Close every quote/);
      await refuse(String.raw`'back\slash'`,/cannot be empty or hold a backslash/);
      await refuse("''",/cannot be empty or hold a backslash/);
      await refuse(Array(33).fill('x').join(' '),/at most 32 arguments of 512 bytes/);
      // The YOLO flag is one of the 32 words.
      fireEvent.click(yoloBox(dialog,'--dangerously-bypass-approvals-and-sandbox'));
      await refuse(Array(32).fill('x').join(' '),/at most 32 arguments of 512 bytes/);
    });
  });

  describe('in a session with no multiplexer',()=>{
    const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name,prompt:'two\nlines'},terminalId:expect.stringMatching(/^[0-9a-f]{32}$/)};
    const start=async()=>{
      const dialog=await open('terminal');
      choose(dialog);folder(dialog,'/srv/api');
      // The prompt is one argument of the agent, so it may span lines.
      expect(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}).tagName).toBe('TEXTAREA');
      typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),'two\nlines');
      await review(dialog);
      return dialog;
    };

    it('reviews the plan, prepares the folder, then opens the new terminal session with the same request',async()=>{
      const dialog=await start();
      expect(calls('terminal_launch_plan')).toEqual([{request}]);
      expect(calls('multiplexer_launch_plan')).toEqual([]);
      expect(within(dialog).getAllByRole('code').map(code=>code.textContent)).toEqual(terminalPlan.steps.map(step=>step.command));
      expect(within(dialog).getByText(/opens as its own tab/)).toBeTruthy();
      expect(calls('terminal_launch_prepare')).toEqual([]);expect(terminal).not.toHaveBeenCalled();
      terminal.mockImplementation(async()=>{expect(calls('terminal_launch_prepare')).toHaveLength(1);});
      fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
      await waitFor(()=>expect(terminal).toHaveBeenCalledExactlyOnceWith(request));
      expect(calls('terminal_launch_prepare')).toEqual([{sessionId:'ssh',request}]);
      expect(calls('multiplexer_launch')).toEqual([]);expect(created).not.toHaveBeenCalled();
      await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('opens no terminal and keeps what exists when the folder or worktree step failed',async()=>{
      const dialog=await start();
      outcome={worktree:'/srv/app-worktrees/x',failure:{stage:'worktree',message:'fatal: invalid reference'}};
      fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
      const alert=await within(dialog).findByRole('alert');
      expect(alert.textContent).toContain('/srv/app-worktrees/x');expect(alert.textContent).toContain('fatal: invalid reference');
      expect(terminal).not.toHaveBeenCalled();
    });

    it('reports the terminal stage and the folder it created when the session cannot be opened',async()=>{
      const dialog=await open('terminal');
      choose(dialog);where(dialog,'A new folder');folder(dialog,'/srv/fresh');
      await review(dialog);
      outcome={folder:'/srv/fresh'};
      terminal.mockRejectedValue({kind:'timeout',message:'Opening terminal timed out'});
      fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
      const alert=await within(dialog).findByRole('alert');
      expect(alert.textContent).toContain('The folder /srv/fresh exists on the host.');
      expect(alert.textContent).toContain('Open a terminal session in the folder running the agent');
      expect(alert.textContent).toContain('Opening terminal timed out');
      expect(created).not.toHaveBeenCalled();
    });
  });
});

/** The first prompts `owner` holds at the moment `command` starts the agent, collected into the returned array. */
function heldWhenStarting(command:string,owner:string) {
  const held:string[]=[];
  const base=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async(command_,args)=>{
    if(command_===command)held.splice(0,held.length,...pendingInitialDrafts(owner).map(saved=>saved.text));
    return base(command_,args);
  });
  return held;
}
/** Reviewed text that the device refuses to keep: confirming starts nothing and says why. */
async function startsNothingWhenStorageFails(dialog:HTMLElement,command:string) {
  await review(dialog);
  const refuse=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
  fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
  expect((await within(dialog).findByRole('alert')).textContent).toMatch(/could not be saved on this device/);
  expect(calls(command)).toEqual([]);
  refuse.mockRestore();
}

describe('a first prompt too long for the launch argument',()=>{
  const owner='["ssh","tmux:default"]';
  const text='line 😀 ünï\n'.repeat(400);
  const start=async(prompt=text)=>{
    const dialog=await open({kind:'tmux',name:'work'},undefined,owner);
    choose(dialog);folder(dialog,'/srv/api');
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),prompt);
    return dialog;
  };
  afterEach(()=>{vi.restoreAllMocks();for(const saved of pendingInitialDrafts(owner))clearDraft(saved.key);});

  it('starts the agent without it, commits the whole text first, and leaves it with the new pane',async()=>{
    const dialog=await start();
    await review(dialog);
    const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name}};
    expect(calls('multiplexer_launch_plan')).toEqual([{multiplexer:{kind:'tmux',name:'work'},request}]);
    expect(within(dialog).getByText(/Nothing is sent until you press Send/)).toBeTruthy();
    const heldAtLaunch=heldWhenStarting('multiplexer_launch',owner);
    await confirmed(dialog,request);
    expect(heldAtLaunch).toEqual([text]);
    expect(readDraft(paneDraftKey(owner,'codex','%7'))?.text).toBe(text);
    expect(pendingInitialDrafts(owner).map(saved=>saved.key)).toEqual([paneDraftKey(owner,'codex','%7')]);
  });

  it('keeps a short prompt as the launch argument',async()=>{
    const dialog=await start('short prompt');
    await review(dialog);
    expect(calls('multiplexer_launch_plan').map(call=>(call as {request:{agent:{prompt:string}}}).request.agent.prompt)).toEqual(['short prompt']);
    expect(pendingInitialDrafts(owner)).toEqual([]);
  });

  it('refuses text no native editor can take, and without a claiming view keeps the argument refusal',async()=>{
    const dialog=await start('x'.repeat(2100)+'\u0007');
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/control characters other than line breaks and tabs/);
    expect(calls('multiplexer_launch_plan')).toEqual([]);
    cleanup();
    const plain=await open();
    choose(plain);folder(plain,'/srv/api');
    typing(within(plain).getByRole('textbox',{name:'Initial prompt (optional)'}),text);
    fireEvent.click(within(plain).getByRole('button',{name:'Review commands'}));
    expect((await within(plain).findByRole('alert')).textContent).toMatch(/up to 2,000 UTF-8 bytes/);
    expect(calls('multiplexer_launch_plan')).toEqual([]);
  });

  it('starts nothing when the device refuses to keep the text',async()=>{
    await startsNothingWhenStorageFails(await start(),'multiplexer_launch');
  });

  it('never starts a second agent after a lost reply and offers the saved text again',async()=>{
    const dialog=await start();
    await review(dialog);
    const base=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async(command,args)=>{
      if(command==='multiplexer_launch')throw new Error('connection lost');
      return base(command,args);
    });
    const confirm=within(dialog).getByRole('button',{name:'Create and start agent'});
    fireEvent.click(confirm);
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/may already have started/);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    expect(calls('multiplexer_launch')).toHaveLength(1);
    expect(pendingInitialDrafts(owner)).toMatchObject([{agent:'codex',text}]);
    cleanup();
    vi.mocked(invoke).mockImplementation(base);
    const again=await open({kind:'tmux',name:'work'},undefined,owner);
    choose(again);
    fireEvent.click(within(again).getByRole('button',{name:/Codex: line/}));
    expect(within(again).getByRole('textbox',{name:'Initial prompt (optional)'})).toHaveProperty('value',text);
    folder(again,'/srv/api');
    await review(again);
    fireEvent.click(within(again).getByRole('button',{name:'Create and start agent'}));
    await waitFor(()=>expect(created).toHaveBeenCalledWith('%7',expect.anything()));
    // The recovered text is held by the new pane alone, not twice.
    expect(pendingInitialDrafts(owner).map(item=>item.key)).toEqual([paneDraftKey(owner,'codex','%7')]);
  });
});

describe('a first prompt of a managed Herdr launch',()=>{
  const owner='["ssh","herdr:default"]';
  const text='line 😀 ünï\n'.repeat(400);
  const start=async(prompt=text,draftOwner:string|null=owner)=>{
    const dialog=await open({kind:'herdr',name:'default'},undefined,draftOwner??undefined);
    choose(dialog);folder(dialog,'/srv/api');
    typing(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}),prompt);
    return dialog;
  };
  const request={target:{type:'directory',label:'api',directory:'/srv/api'},agent:{kind:'codex',name}};
  const create=async(dialog:HTMLElement)=>{
    fireEvent.click(within(dialog).getByRole('button',{name:'Create and start agent'}));
    await waitFor(()=>expect(created).toHaveBeenCalledWith('w9',expect.anything()));
  };
  afterEach(()=>{for(const saved of pendingInitialDrafts(owner))clearDraft(saved.key);});

  it('starts the agent blank, commits the text first and leaves it for the exact runtime the launch reported',async()=>{
    const dialog=await start();
    expect(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}).tagName).toBe('TEXTAREA');
    await review(dialog);
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request}]);
    expect(within(dialog).getByText(/Nothing is sent until you press Send/)).toBeTruthy();
    const heldAtLaunch=heldWhenStarting('herdr_workspace_create',owner);
    outcome={workspaceId:'w9',paneId:'w9:p1',terminalId:'w9:t4',agent:'codex-1'};
    await create(dialog);
    expect(calls('herdr_workspace_create')).toEqual([{sessionId:'ssh',name:'default',request}]);
    expect(heldAtLaunch).toEqual([text]);
    expect(readDraft(paneDraftKey(owner,'codex',herdrRuntimeId('w9:p1','w9:t4')))?.text).toBe(text);
    expect(pendingInitialDrafts(owner).map(saved=>saved.key)).toEqual([paneDraftKey(owner,'codex',herdrRuntimeId('w9:p1','w9:t4'))]);
  });

  it('keeps the text unclaimed in New agent when the launch reports no terminal of the runtime',async()=>{
    const dialog=await start();
    await review(dialog);
    outcome={workspaceId:'w9',paneId:'w9:p1',agent:'codex-1'};
    await create(dialog);
    expect(pendingInitialDrafts(owner)).toMatchObject([{agent:'codex',text}]);
    expect(JSON.parse(pendingInitialDrafts(owner)[0].key)[0]).toBe('initial-launch');
  });

  it('holds a several-line prompt too, which a Herdr argument cannot take',async()=>{
    const dialog=await start('first\nsecond');
    await review(dialog);
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request}]);
    outcome={workspaceId:'w9',paneId:'w9:p1',terminalId:'w9:t4',agent:'codex-1'};
    await create(dialog);
    expect(readDraft(paneDraftKey(owner,'codex',herdrRuntimeId('w9:p1','w9:t4')))?.text).toBe('first\nsecond');
  });

  it('keeps a short one-line prompt as the launch argument',async()=>{
    const dialog=await start('short prompt');
    await review(dialog);
    expect(calls('herdr_workspace_plan')).toEqual([{name:'default',request:{...request,agent:{...request.agent,prompt:'short prompt'}}}]);
    expect(pendingInitialDrafts(owner)).toEqual([]);
  });

  it('keeps the argument refusal and the single-line field without a view that can claim the text',async()=>{
    const dialog=await start('x'.repeat(2100),null);
    expect(within(dialog).getByRole('textbox',{name:'Initial prompt (optional)'}).tagName).toBe('INPUT');
    fireEvent.click(within(dialog).getByRole('button',{name:'Review commands'}));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/up to 2,000 UTF-8 bytes/);
    expect(calls('herdr_workspace_plan')).toEqual([]);
  });

  it('starts nothing when the device refuses to keep the text',async()=>{
    await startsNothingWhenStorageFails(await start(),'herdr_workspace_create');
  });
});
