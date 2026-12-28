// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import AgentComposer from './AgentComposer';
import {bindProtectedInvoke,captureAccess} from './access';
import {chatFollowAccess} from './test/chatFollowAccess';
import {t} from './i18n/core';
import {tmuxChatMode,tmuxChatReply} from './test/tmuxChat';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

const conversation={agent:'claude' as const,path:'/home/owner/.claude/projects/work/a.jsonl',report:{sessionId:'s1',agent:'Claude Code',paneId:'%3'}};
const tmuxLabels={backend:'tmux' as const,hostLabel:'host',terminalLabel:'work'};
const multiplexer={kind:'tmux' as const,name:'work'};
// A tmux result opens its output view instead of selecting a tab, so tab selection is exercised on Herdr.
const herdrTarget={quickTerminal:{multiplexer:{kind:'herdr' as const,name:'main'},workspace:'w1'}};
const shown=vi.fn();
let release:(value:unknown)=>void;
let reply:(command:string)=>Promise<unknown>|undefined;
const calls=(name:string)=>vi.mocked(invoke).mock.calls.filter(([command])=>command===name).map(([,args])=>args);
function mount(props:Partial<Parameters<typeof AgentComposer>[0]>={}) {
  const access=captureAccess();
  return render(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={bindProtectedInvoke(access)} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage
    cwd="/srv/app" quickTerminal={{multiplexer}} onOpenTerminal={shown} {...props}/>);
}
const toggle=()=>screen.getByRole('button',{name:t('agentTerminalOpen')});
const open=()=>{fireEvent.click(toggle());return screen.getByRole('textbox',{name:t('agentTerminalCommand')}) as HTMLInputElement;};
const run=()=>screen.getByRole('button',{name:t('agentTerminalRun')}) as HTMLButtonElement;
beforeEach(()=>{
  tmuxChatMode.landed='plan';chatFollowAccess();shown.mockReset();reply=()=>undefined;
  vi.mocked(invoke).mockReset().mockImplementation(async (command,args)=>reply(command) ?? tmuxChatReply(command,args));
  window.matchMedia=vi.fn(()=>({matches:false})) as never;
});
afterEach(()=>{cleanup();vi.restoreAllMocks();});

it('runs one command with progress, and keeps a tmux result without a receipt in Agent view',async()=>{
  reply=command=>command==='terminal_tab_run'?new Promise(resolve=>{release=resolve;}):undefined;
  mount();
  const draft=screen.getByRole('textbox',{name:t('chatDraftLabel')}) as HTMLTextAreaElement;
  fireEvent.change(draft,{target:{value:'half a message'}});
  const field=open();
  expect(document.activeElement).toBe(field);
  expect(run().disabled).toBe(true);
  fireEvent.change(field,{target:{value:'npm test -- --watch'}});
  fireEvent.click(run());fireEvent.click(run());fireEvent.submit(field.form!);
  await waitFor(()=>expect(screen.getByRole('status').textContent).toBe(t('agentTerminalRunning',{name:'npm'})));
  expect(run().disabled).toBe(true);
  expect(calls('terminal_tab_run')).toEqual([{sessionId:'ssh',multiplexer,request:{name:'npm',directory:'/srv/app',command:'npm test -- --watch'}}]);
  release({tab:'@4'});
  await screen.findByText(t('agentTerminalStarted',{name:'npm'}));
  expect(screen.queryByRole('textbox',{name:t('agentTerminalCommand')})).toBeNull();
  expect(draft.value).toBe('half a message');
  expect(screen.getByText('Command output is unavailable.')).toBeTruthy();
  expect(screen.queryByRole('button',{name:t('agentTerminalShow')})).toBeNull();
  expect(calls('terminal_tab_focus')).toEqual([]);
  expect(shown).not.toHaveBeenCalled();
});

it('keeps the draft in Agent view when focus fails and retries only the selection',async()=>{
  let refused=true;
  reply=command=>command==='terminal_tab_run'?Promise.resolve({tab:'@4'}):command==='terminal_tab_focus'
    ? (refused?Promise.reject('tab closed'):Promise.resolve(null)):undefined;
  mount(herdrTarget);
  const draft=screen.getByRole('textbox',{name:t('chatDraftLabel')}) as HTMLTextAreaElement;
  fireEvent.change(draft,{target:{value:'keep my draft'}});
  fireEvent.change(open(),{target:{value:'make'}});
  fireEvent.click(run());
  const show=await screen.findByRole('button',{name:t('agentTerminalShow')});
  await act(async()=>{fireEvent.click(show);});
  expect(shown).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('tab closed');
  expect(draft.value).toBe('keep my draft');

  refused=false;
  fireEvent.click(show);
  await waitFor(()=>expect(shown).toHaveBeenCalledTimes(1));
  expect(calls('terminal_tab_focus')).toHaveLength(2);
  expect(calls('terminal_tab_run')).toHaveLength(1);
});

it('ignores a pending selection when the command status is replaced',async()=>{
  reply=command=>command==='terminal_tab_run'?Promise.resolve({tab:'@4'}):command==='terminal_tab_focus'
    ? new Promise(resolve=>{release=resolve;}):undefined;
  mount(herdrTarget);
  fireEvent.change(open(),{target:{value:'make'}});
  fireEvent.click(run());
  const show=await screen.findByRole('button',{name:t('agentTerminalShow')});
  fireEvent.click(show);
  fireEvent.click(show);
  open();
  await act(async()=>release(null));
  expect(shown).not.toHaveBeenCalled();
  expect(calls('terminal_tab_focus')).toHaveLength(1);
});

it('opens the tab selected by Zellij when creation returns no tab ID',async()=>{
  reply=command=>command==='terminal_tab_run'?Promise.resolve({tab:null}):undefined;
  mount({quickTerminal:{multiplexer:{kind:'zellij',name:'work'}}});
  fireEvent.change(open(),{target:{value:'ls'}});
  fireEvent.click(run());
  fireEvent.click(await screen.findByRole('button',{name:t('agentTerminalShow')}));
  expect(shown).toHaveBeenCalledTimes(1);
  expect(calls('terminal_tab_focus')).toHaveLength(0);
});

it('sends the Herdr workspace and keeps the panel open with an alert when the command did not start',async()=>{
  reply=command=>command==='terminal_tab_run'?Promise.resolve({tab:'w1:t2',failure:{stage:'run',message:'pane gone'}}):undefined;
  mount({quickTerminal:{multiplexer:{kind:'herdr',name:'main'},workspace:'w1'}});
  fireEvent.change(open(),{target:{value:'make'}});
  fireEvent.click(run());
  expect((await screen.findByRole('alert')).textContent).toBe(t('agentTerminalFailedRun',{message:'pane gone'}));
  expect(calls('terminal_tab_run')).toEqual([{sessionId:'ssh',multiplexer:{kind:'herdr',name:'main'},request:{name:'make',directory:'/srv/app',command:'make',workspace:'w1'}}]);
  expect(run().disabled).toBe(false);
  expect(screen.queryByText(t('agentTerminalStarted',{name:'make'}))).toBeNull();
});

it('says nothing was created when the host refuses before the tab exists',async()=>{
  reply=command=>command==='terminal_tab_run'?Promise.reject('can\'t find session: work'):undefined;
  mount();
  fireEvent.change(open(),{target:{value:'make'}});
  fireEvent.click(run());
  expect((await screen.findByRole('alert')).textContent).toContain(t('agentTerminalFailedTab',{message:''}).trim());
});

it('refuses a control-character, over-long or dash command and a relative folder without calling the host',()=>{
  mount();
  const field=open();
  for(const bad of ['a\u0001b','-rf x','x'.repeat(5000)]){
    fireEvent.change(field,{target:{value:bad}});
    expect(run().disabled).toBe(true);
  }
  fireEvent.change(field,{target:{value:'ls'}});
  expect(run().disabled).toBe(false);
  fireEvent.change(screen.getByRole('textbox',{name:t('agentTerminalFolder')}),{target:{value:'src'}});
  expect(run().disabled).toBe(true);
  expect(screen.getByText(t('agentTerminalInvalidFolder'))).toBeTruthy();
  expect(calls('terminal_tab_run')).toEqual([]);
});

it('is offered only with a multiplexer, sits right after the paperclip, and closes the attachment menu when it opens',()=>{
  const view=mount({quickTerminal:undefined});
  expect(screen.queryByRole('button',{name:t('agentTerminalOpen')})).toBeNull();
  view.unmount();
  mount();
  const attach=screen.getByRole('button',{name:t('chatAddAttachment')});
  expect(attach.nextElementSibling).toBe(toggle());
  fireEvent.click(attach);
  expect(screen.getByRole('menu',{name:t('chatAddAttachment')})).toBeTruthy();
  open();
  expect(screen.queryByRole('menu',{name:t('chatAddAttachment')})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  expect(screen.queryByRole('textbox',{name:t('agentTerminalCommand')})).toBeNull();
});

it('closes on Escape and gives the focus back to its button',()=>{
  mount();
  fireEvent.keyDown(open(),{key:'Escape'});
  expect(screen.queryByRole('textbox',{name:t('agentTerminalCommand')})).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button',{name:t('agentTerminalOpen')}));
});

async function showOutput(read:()=>Promise<unknown>) {
  reply=command=>command==='terminal_tab_run'?Promise.resolve({tab:'@4',outputReceipt:'owned-run'})
    :command==='terminal_tab_output'?read():undefined;
  mount();
  fireEvent.change(open(),{target:{value:'make'}});
  fireEvent.click(run());
  fireEvent.click(await screen.findByRole('button',{name:'View output'}));
}

it('reads a qualified tmux command output in Agent view without focusing the command pane',async()=>{
  await showOutput(async()=>({text:'<b>test output</b>',truncated:true}));
  expect(await screen.findByText('<b>test output</b>')).toBeTruthy();
  expect(screen.getByText('Only recent output is shown.')).toBeTruthy();
  expect(calls('terminal_tab_output')).toEqual([{sessionId:'ssh',receipt:'owned-run'}]);
  expect(calls('terminal_tab_focus')).toEqual([]);
  expect(shown).not.toHaveBeenCalled();
});

it('ignores a closed output response while a fresh read of the same receipt is visible',async()=>{
  let reads=0,complete!: (value:unknown)=>void;
  await showOutput(()=>++reads===1?new Promise(resolve=>{complete=resolve;}):Promise.resolve({text:'New output',truncated:false}));
  fireEvent.click(screen.getByRole('button',{name:'Close output'}));
  const view=screen.getByRole('button',{name:'View output'});
  expect(document.activeElement).toBe(view);
  fireEvent.click(view);
  expect(await screen.findByText('New output')).toBeTruthy();
  await act(async()=>complete({text:'Late old output',truncated:false}));
  expect(screen.queryByText('Late old output')).toBeNull();
  expect(calls('terminal_tab_run')).toHaveLength(1);
});

it.each(['lost ownership','oversized output','invalid controls'] as const)('clears previous output and keeps failure native after %s',async failure=>{
  let reads=0;
  const next=()=>failure==='lost ownership'?Promise.reject('stale receipt')
    :Promise.resolve({text:failure==='invalid controls'?'\x1b[31mraw':'😀'.repeat(4097),truncated:false});
  await showOutput(()=>++reads===1?Promise.resolve({text:'Previous output',truncated:false}):next());
  expect(await screen.findByText('Previous output')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:t('agentsRefresh')}));
  expect(await screen.findByText('Command output is unavailable.')).toBeTruthy();
  expect(screen.queryByText('Previous output')).toBeNull();
  expect(calls('terminal_tab_output')).toHaveLength(2);
  expect(calls('terminal_tab_focus')).toEqual([]);
  expect(shown).not.toHaveBeenCalled();
});

it('does not reveal a delayed command output when app access is revoked',async()=>{
  await showOutput(()=>new Promise(resolve=>{release=resolve;}));
  expect(screen.getByText('Reading command output…')).toBeTruthy();
  await act(async()=>{chatFollowAccess(true);release({text:'Private output',truncated:false});});
  expect(screen.queryByRole('region',{name:'Command output'})).toBeNull();
  expect(screen.queryByText('Private output')).toBeNull();
});

it('offers View output on a Herdr launch with a receipt, beside Show terminal',async()=>{
  reply=command=>command==='terminal_tab_run'?Promise.resolve({tab:'w1:t2',outputReceipt:'owned-herdr-run'})
    :command==='terminal_tab_output'?Promise.resolve({text:'built',truncated:false}):undefined;
  mount(herdrTarget);
  fireEvent.change(open(),{target:{value:'make'}});
  fireEvent.click(run());
  fireEvent.click(await screen.findByRole('button',{name:'View output'}));
  expect(await screen.findByText('built')).toBeTruthy();
  expect(screen.getByRole('button',{name:t('agentTerminalShow')})).toBeTruthy();
  expect(screen.getAllByText(t('agentTerminalStarted',{name:'make'}),{exact:false})).toHaveLength(1);
  expect(calls('terminal_tab_output')).toEqual([{sessionId:'ssh',receipt:'owned-herdr-run'}]);
  expect(calls('terminal_tab_focus')).toEqual([]);
  expect(shown).not.toHaveBeenCalled();
});
