// @vitest-environment jsdom
import {expect,it,vi} from 'vitest';
import {act,cleanup,render,screen} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import {protectedInvoke} from './access';
import {installFakeTimerAccess} from './test/fakeTimerAccess';
import {useTerminalDraftOwner,useTerminalPaneIdentity} from './useTerminalPaneIdentity';
import {draftKey} from './agentDrafts';
import {tmuxChatSnapshot} from './test/tmuxChat';
import {herdrTarget} from './test/herdrChat';

vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn(),Channel:class{onmessage:((event:unknown)=>void)|undefined;}}));
installFakeTimerAccess();

const at=(paneId:string,generation=tmuxChatSnapshot.destination.generation)=>({...tmuxChatSnapshot,destination:{...tmuxChatSnapshot.destination,paneId,generation}});
const otherGeneration='11111111-2222-4333-8444-555555555555';
function Probe({kind='tmux',sessionId='ssh1',enabled=true,name}:{kind?:string;sessionId?:string;enabled?:boolean;name?:string}) {
  const identity=useTerminalPaneIdentity(sessionId,{kind,name},enabled);
  return <output>{identity===undefined?'unknown':identity===null?'none':`${identity.sessionId} ${identity.paneId} ${identity.generation}`}</output>;
}
const text=()=>screen.getByRole('status').textContent;
const settle=()=>act(async()=>{await vi.advanceTimersByTimeAsync(0);});
const focus=(detail='ssh1')=>act(()=>window.dispatchEvent(new CustomEvent('lazysh-pane-focus-changed',{detail})));

it('follows the tmux pane without the Agent view, clears while a change is re-read and ignores another session',async()=>{
  let snapshot=at('%3');
  vi.mocked(invoke).mockImplementation(async command=>command==='tmux_chat'?snapshot:undefined);
  render(<Probe/>);
  expect(text()).toBe('unknown');
  await settle();expect(text()).toBe(`ssh1 %3 ${tmuxChatSnapshot.destination.generation}`);
  expect(vi.mocked(invoke).mock.calls.map(call=>call[0])).toEqual(['tmux_chat']);
  focus('other');await settle();expect(text()).toContain('%3');
  snapshot=at('%9');
  focus();expect(text()).toBe('unknown');
  await settle();expect(text()).toContain('%9');
});
it('keeps a pane number that tmux reuses apart by its generation and drops a reply overtaken by a later change',async()=>{
  const pending:Array<(value:ReturnType<typeof at>)=>void>=[];
  vi.mocked(invoke).mockImplementation(async()=>new Promise<ReturnType<typeof at>>(resolve=>pending.push(resolve)));
  render(<Probe/>);await settle();
  await act(async()=>pending.shift()!(at('%3')));
  const first=text();
  focus();await settle();focus();
  await act(async()=>pending.shift()!(at('%3')));
  expect(text()).toBe('unknown');
  await act(async()=>pending.shift()!(at('%3',otherGeneration)));
  expect(text()).toContain(otherGeneration);expect(text()).not.toBe(first);
});
it('clears when the host tools are restored and while the pane cannot be read',async()=>{
  let snapshot:unknown=at('%3');
  vi.mocked(invoke).mockImplementation(async command=>{if(command!=='tmux_chat')return;if(snapshot instanceof Error)throw snapshot;return snapshot;});
  render(<Probe/>);await settle();expect(text()).toContain('%3');
  snapshot=new Error('down');
  act(()=>window.dispatchEvent(new CustomEvent('lazysh-host-tools-restored',{detail:'ssh1'})));expect(text()).toBe('unknown');
  await settle();expect(text()).toBe('none');
});
it('is none outside a multiplexer and reads nothing while disabled',async()=>{
  render(<Probe kind="screen"/>);await settle();expect(text()).toBe('none');
  cleanup();render(<Probe enabled={false}/>);await vi.advanceTimersByTimeAsync(5000);
  expect(invoke).not.toHaveBeenCalled();
});

const observed=(pane:string,runtimeGeneration=herdrTarget.runtimeGeneration,server='main')=>({kind:'observed',server,destination:{...herdrTarget,pane,runtimeGeneration}});
it('follows the Herdr pane without the Agent view, keeps a reused pane id apart by its runtime generation and is none for another server',async()=>{
  let reply:unknown=observed('w1:p1');
  vi.mocked(invoke).mockImplementation(async(command,args)=>command==='herdr_chat'&&(args as {action:{kind:string}}).action.kind==='observe'?reply:undefined);
  render(<Probe kind="herdr" name="main"/>);
  expect(text()).toBe('unknown');
  await settle();expect(text()).toBe(`ssh1 w1:p1 ${herdrTarget.runtimeGeneration}`);
  reply=observed('w1:p1','7');focus();expect(text()).toBe('unknown');
  await settle();expect(text()).toBe('ssh1 w1:p1 7');
  reply=observed('w1:p1','7','other');focus();await settle();expect(text()).toBe('none');
  reply=new Error('busy');focus();await settle();expect(text()).toBe('none');
  reply=observed('w1:p2');await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe(`ssh1 w1:p2 ${herdrTarget.runtimeGeneration}`);
});

it('re-reads the Herdr pane at once after a Herdr action lazysh ran, also a failed one, without waiting for the next periodic read',async()=>{
  let reply=observed('w1:p1'),fail=false;
  vi.mocked(invoke).mockImplementation(async command=>{if(command==='herdr_chat')return reply;if(fail)throw new Error('refused');});
  render(<Probe kind="herdr" name="main"/>);await settle();
  for(const pane of ['w1:p2','w1:p3']) {
    reply=observed(pane);
    await act(()=>protectedInvoke('herdr_action',{sessionId:'ssh1',name:'main',action:{type:'focusPane',target:pane}}).catch(()=>undefined));
    await settle();expect(text()).toContain(pane);
    fail=true;
  }
});

const zellijAt=(pane:number)=>({generation:'41',pane});
it.each([
  {kind:'herdr',name:'main',read:'herdr_chat',before:observed('w1:p1'),after:observed('w1:p2'),panes:['w1:p1','w1:p2'],target:{kind:'herdrEvents',herdrSession:'main'}},
  {kind:'zellij',name:'work',read:'zellij_display_pane',before:zellijAt(3),after:zellijAt(4),panes:['ssh1 3 ','ssh1 4 '],target:{kind:'zellijEvents',zellijSession:'work'}},
])('re-reads the $kind pane at once when its event stream reports a change made inside it, and closes the stream with the terminal',async({kind,name,read,before,after,panes,target})=>{
  let reply:unknown=before,channel:{onmessage:(event:unknown)=>void}|undefined,watched:unknown;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_watch_start'){({events:channel,target:watched}=args as {events:NonNullable<typeof channel>;target:unknown});return 'watch';}
    return command===read?reply:undefined;
  });
  const emit=(frame:unknown)=>act(async()=>{channel!.onmessage({type:'frame',frame});});
  render(<Probe kind={kind} name={name}/>);await settle();expect(text()).toContain(panes[0]);
  expect(watched).toEqual(target);
  reply=after;
  await emit({type:'heartbeat'});await settle();expect(text()).toContain(panes[0]);
  await emit({type:'changed'});await settle();expect(text()).toContain(panes[1]);
  cleanup();await settle();
  expect(vi.mocked(invoke).mock.calls.map(call=>call[0])).toContain('agent_watch_stop');
});

const report=(agent:string,paneId:string|null,sessionId=`${agent}-${paneId}`,paneServer?:string)=>({sessionId,agent,project:'/work',state:'done',updatedAt:'2026-11-11T10:00:00.000000Z',summary:'Turn finished',paneId,eventCount:2,...paneServer&&{paneServer}});
function Owner({kind='tmux',enabled=true,name}:{kind?:string;enabled?:boolean;name?:string}) {
  const owner=useTerminalDraftOwner('ssh1','host-a',{kind,name},enabled);
  return <output>{owner===undefined?'unknown':owner===null?'none':owner}</output>;
}
it('names the Agent composer draft of the one conversation the verified tmux pane runs, and no draft for anything else',async()=>{
  let sessions:unknown[]=[report('Claude Code','%3','s1')];
  let snapshot=at('%3');
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions}:command==='tmux_chat'?snapshot:undefined);
  render(<Owner/>);expect(text()).toBe('unknown');
  await settle();expect(text()).toBe(draftKey('host-a','claude','s1'));
  // Another pane runs another conversation; a pane with no report, or with two, shares nothing.
  sessions=[report('Claude Code','%3','s1'),report('Codex','%9','s2')];snapshot=at('%9');focus();expect(text()).toBe('unknown');
  await settle();expect(text()).toBe(draftKey('host-a','codex','s2'));
  snapshot=at('%4');focus();await settle();expect(text()).toBe('none');
  sessions=[report('Codex','%4','s3'),report('Claude Code','%4','s4')];focus();await settle();expect(text()).toBe('none');
  sessions=[report('Codex','%4','s3','tmux:other')];focus();await settle();expect(text()).toBe('none');
});
it('shares no draft of a session that ended or whose process is gone, so a shell in a reused pane does not get it back',async()=>{
  let sessions:unknown[]=[];
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions}:command==='tmux_chat'?at('%3'):undefined);
  render(<Owner/>);
  for(const gone of [{summary:'Session ended'},{processGone:true}]) {
    sessions=[report('Claude Code','%3','s1')];focus();await settle();expect(text()).toBe(draftKey('host-a','claude','s1'));
    sessions=[{...report('Claude Code','%3','s1'),...gone}];focus();await settle();expect(text()).toBe('none');
  }
});
it('shares no draft outside tmux, with an agent the Agent view cannot bind, or when the reports cannot be read',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions:[report('Kiro','%3','s1')]}:command==='tmux_chat'?at('%3'):undefined);
  render(<Owner/>);await settle();expect(text()).toBe('none');
  cleanup();render(<Owner kind="zellij"/>);await settle();expect(text()).toBe('none');
  cleanup();vi.mocked(invoke).mockImplementation(async command=>{if(command==='agent_snapshot')throw new Error('old companion');return command==='tmux_chat'?at('%3'):undefined;});
  render(<Owner/>);await settle();expect(text()).toBe('none');
});

const agentRow=(pane:string,agent:'claude'|'codex'|'opencode',value:string,terminal=herdrTarget.terminal)=>({terminal_id:terminal,pane_id:pane,workspace_id:'w1',tab_id:'w1:t1',agent_status:'idle',agent,agent_session:{source:`herdr:${agent}`,agent,kind:'id',value}});
const herdrTree=(...agents:ReturnType<typeof agentRow>[])=>({workspaces:[],tabs:[],panes:agents.map(row=>({workspace_id:row.workspace_id,tab_id:row.tab_id,pane_id:row.pane_id,terminal_id:row.terminal_id,focused:true,agent_status:'idle'})),agents});
it('names the Agent composer draft of the one conversation Herdr reports for the verified pane, and no draft for anything else',async()=>{
  let reply:unknown=observed('w1:p1');
  let tree:unknown=herdrTree(agentRow('w1:p1','claude','s1'),agentRow('w1:p2','codex','s2',herdrTarget.terminal));
  vi.mocked(invoke).mockImplementation(async(command,args)=>command==='herdr_tree'?tree:command==='herdr_chat'&&(args as {action:{kind:string}}).action.kind==='observe'?reply:undefined);
  render(<Owner kind="herdr" name="main"/>);expect(text()).toBe('unknown');
  await settle();expect(text()).toBe(draftKey('host-a','claude','s1'));
  expect(vi.mocked(invoke).mock.calls.map(call=>call[0])).not.toContain('agent_snapshot');
  // Another pane runs another conversation; a pane without a session, with OpenCode or with a session two panes name shares nothing.
  reply=observed('w1:p2');await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe(draftKey('host-a','codex','s2'));
  tree=herdrTree(agentRow('w1:p1','claude','s1'),agentRow('w1:p2','opencode','s2'));await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe('none');
  tree=herdrTree(agentRow('w1:p1','claude','s1'),agentRow('w1:p2','codex','s1'));reply=observed('w1:p1');await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe(draftKey('host-a','claude','s1'));
  tree=herdrTree(agentRow('w1:p1','claude','s1'),agentRow('w1:p3','claude','s1'));await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe('none');
  tree=herdrTree();await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe('none');
  tree=new Error('old Herdr');await vi.advanceTimersByTimeAsync(5000);await settle();expect(text()).toBe('none');
});

it('names the draft of the one report naming the focused Zellij pane, only while this terminal is the one client attached',async()=>{
  let jump={clients:1,pane:3},sessions=[report('Claude Code','zellij:work:3','s1'),report('Codex','zellij:work:4','s2'),report('Codex','zellij:other:5','s3')];
  vi.mocked(invoke).mockImplementation(async command=>command==='zellij_jump_tabs'?{tabs:[],...jump}:command==='agent_snapshot'?{schemaVersion:1,sessions}:undefined);
  render(<Owner kind="zellij" name="work"/>);expect(text()).toBe('unknown');
  await settle();expect(text()).toBe(draftKey('host-a','claude','s1'));
  // A tab or pane action lazysh runs is followed at once.
  jump={clients:1,pane:4};await act(()=>protectedInvoke('zellij_action',{sessionId:'ssh1',name:'work',action:{type:'nextPane'}}));
  await settle();expect(text()).toBe(draftKey('host-a','codex','s2'));
  jump={clients:2,pane:4};focus();await settle();expect(text()).toBe('none');
  jump={clients:1,pane:5};focus();await settle();expect(text()).toBe('none');
  sessions=[report('Codex','zellij:work:5','s3'),report('Claude Code','zellij:work:5','s4')];focus();await settle();expect(text()).toBe('none');
});
it('names the draft of the conversation in an RMUX pane and in a terminal New agent launched',async()=>{
  let sessions=[report('Codex','%3','s1','rmux:default')];
  vi.mocked(invoke).mockImplementation(async command=>command==='agent_snapshot'?{schemaVersion:1,sessions}:command==='tmux_chat'?at('%3'):undefined);
  render(<Owner kind="rmux"/>);await settle();expect(text()).toBe(draftKey('host-a','codex','s1'));
  cleanup();const terminal='0123456789abcdef0123456789abcdef';
  sessions=[report('Claude Code',`lazysh:${terminal}`,'s2'),report('Codex','lazysh:ffffffffffffffffffffffffffffffff','s3')];
  render(<Owner kind="lazysh" name={terminal}/>);await settle();expect(text()).toBe(draftKey('host-a','claude','s2'));
});
it('follows the Zellij pane, keeps a reused pane id apart by the server processes and re-reads at once after a Zellij action lazysh ran',async()=>{
  let reply:unknown={generation:'41 Thu Dec 24 02:00:54 2026',pane:0};
  vi.mocked(invoke).mockImplementation(async command=>command==='zellij_display_pane'?reply:undefined);
  render(<Probe kind="zellij" name="work"/>);expect(text()).toBe('unknown');
  await settle();expect(text()).toBe('ssh1 0 41 Thu Dec 24 02:00:54 2026');
  expect(invoke).toHaveBeenLastCalledWith('zellij_display_pane',{sessionId:'ssh1',name:'work'},expect.anything());
  reply={generation:'41 Thu Dec 24 02:00:54 2026',pane:1};
  await act(()=>protectedInvoke('zellij_action',{sessionId:'ssh1',name:'work',action:{type:'nextPane'}}));
  await settle();expect(text()).toBe('ssh1 1 41 Thu Dec 24 02:00:54 2026');
  // The session was killed and recreated under the same name: pane 0 again, another server process.
  reply={generation:'97 Thu Dec 24 02:05:00 2026',pane:0};focus();expect(text()).toBe('unknown');
  await settle();expect(text()).toBe('ssh1 0 97 Thu Dec 24 02:05:00 2026');
  reply=null;focus();await settle();expect(text()).toBe('none');
});
it('reads an RMUX pane through the tmux snapshot of the RMUX server',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='tmux_chat'?at('%3'):undefined);
  render(<Probe kind="rmux"/>);await settle();expect(text()).toContain('%3');
});
