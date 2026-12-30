// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MuxPanel } from './MultiplexerPanel';
import { invoke } from '@tauri-apps/api/core';
import {applyAccessStatus,captureAccess} from './access';
import type {DesktopMux} from './useDesktopLaunch';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
const server = '0123456789abcdef0123456789abcdef';
const tree = { tmuxAvailable: true, herdrAvailable: false, zellijAvailable: false, serverToken: server, sessions: [{ id: '$3', name: 'work', windows: [{ id: '@7', name: 'agent', index: 0, active: true, panes: [{ id: '%9', index: 0, active: true, command: 'claude', path: '/project', width: 80, height: 24, title: 'build' }] }] }] };
let generation=0;
function access(locked=false) {
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked,reason:'',generation:String(++generation),...(locked?{}:{nonce:'a'.repeat(64)})});
}
beforeEach(()=>{generation+=10;access();});
function request(mux:DesktopMux) {return Object.freeze({sessionId:'ssh1',lease:captureAccess(),mux});}
afterEach(() => { cleanup(); localStorage.clear(); vi.resetAllMocks(); });
it('remembers the selected workspace tree layout across mounts', async () => {
  vi.mocked(invoke).mockResolvedValue(tree);
  const first = render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Workspace layout'), { target: { value: 'grid' } });
  first.unmount();
  render(<MuxPanel sessionId="ssh2" onAttach={vi.fn()} />);
  expect(screen.getByLabelText('Workspace layout')).toHaveProperty('value', 'grid');
  await screen.findByRole('button', { name: 'Attach work' });
});
it('offers actual recent host projects in the workspace launcher', async () => {
  vi.mocked(invoke).mockImplementation(async command => command === 'agent_snapshot' ? { schemaVersion: 1, sessions: [{ sessionId: 'agent1', agent: 'Claude Code', project: '/recent/project', state: 'done', updatedAt: '2026-10-24T10:00:00Z', summary: 'Stopped', paneId: null, eventCount: 1 }] } : tree);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'New session' }));
  fireEvent.click(screen.getByRole('button', { name: 'Load recent projects' }));
  fireEvent.change(await screen.findByLabelText('Recent project directory'), { target: { value: '/recent/project' } });
  expect(screen.getByLabelText('Project directory')).toHaveProperty('value', '/recent/project');
  expect(screen.queryByRole('region', { name: /prefix shortcuts/ })).toBeNull();
});
it('attaches the selected named Herdr server through the generic terminal contract', async () => {
  vi.mocked(invoke).mockImplementation(async command => command === 'multiplexer_tree' ? { ...tree, herdrAvailable: true, tools:[{kind:'herdr',version:'0.9.5',support:'full',missing:[]}] } : [{ name: 'builds' }]);
  const attach = vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" onAttach={attach} />);
  fireEvent.click(await screen.findByRole('button', { name: 'List herdr sessions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Attach herdr builds' }));
  await waitFor(() => expect(attach).toHaveBeenCalledWith('builds', 'herdr', undefined, true));
});
it.each(['herdr', 'zellij'] as const)('requires an existing listed %s session, while named Open can create', async kind => {
  vi.mocked(invoke).mockImplementation(async command => command === 'multiplexer_tree'
    ? {...tree, herdrAvailable:true, zellijAvailable:true, tools:[{kind:'herdr',version:'0.9.5',support:'full',missing:[]}]}
    : [{name:'existing'}]);
  const attach=vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" onAttach={attach} />);
  fireEvent.click(await screen.findByRole('button',{name:`List ${kind} sessions`}));
  fireEvent.click(await screen.findByRole('button',{name:`Attach ${kind} existing`}));
  await waitFor(()=>expect(attach).toHaveBeenCalledWith('existing',kind,undefined,true));
  fireEvent.change(screen.getByLabelText('Persistent session name'),{target:{value:'new'}});
  fireEvent.click(screen.getByRole('button',{name:`Open/create ${kind} session`}));
  await waitFor(()=>expect(attach).toHaveBeenCalledWith('new',kind));
});
it('lists Rex terminals on request and attaches the exact block, without multiplexer shortcuts', async () => {
  const block='block:00000000-0000-7000-8000-000000000002';
  vi.mocked(invoke).mockImplementation(async command => command === 'multiplexer_sessions' ? [{ name: block, label: 'work · shell' }] : tree);
  const attach = vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" onAttach={attach} attached={{kind:'rex',name:block}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'List Rex sessions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Attach Rex work · shell' }));
  await waitFor(() => expect(attach).toHaveBeenCalledWith(block, 'rex', undefined, true));
  expect(screen.queryByRole('region', { name: /prefix shortcuts/ })).toBeNull();
  expect(vi.mocked(invoke).mock.calls.some(([command]) => command === 'multiplexer_history')).toBe(false);
});
it('targets the stable pane ID and leaves attachment on its own terminal', async () => {
  vi.mocked(invoke).mockResolvedValue(tree);
  const attach = vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" onAttach={attach} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Select %9' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('tmux_action', { sessionId: 'ssh1', action: { type: 'selectPane', target: '%9' } }, { headers: { "X-Lazysh-Access": expect.any(String) } }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Attach work' }).hasAttribute('disabled')).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Attach work' }));
  await waitFor(() => expect(attach).toHaveBeenCalledWith('work'));
});
const tmuxActions = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === 'tmux_action').map(([, args]) => (args as { action: unknown }).action);
it('closes a pane or session only after a confirmation that names it, and cancelling sends nothing', async () => {
  vi.mocked(invoke).mockResolvedValue(tree);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Close %9' }));
  expect((await screen.findByRole('alertdialog')).textContent).toContain('Close pane %9 (claude in /project)?');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(tmuxActions()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Close %9' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close it' }));
  await waitFor(() => expect(tmuxActions()).toEqual([{ type: 'closePane', target: '%9', server }]));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Close session' }));
  expect(screen.getByRole('alertdialog').textContent).toContain('Close session work?');
  fireEvent.click(screen.getByRole('button', { name: 'Close it' }));
  await waitFor(() => expect(tmuxActions()).toEqual([{ type: 'closePane', target: '%9', server }, { type: 'closeSession', target: '$3', server }]));
});
it('sends the identity of the tmux server the confirmation was read from, not a newer one', async () => {
  const replaced = { ...tree, serverToken: 'fedcba9876543210fedcba9876543210' };
  vi.mocked(invoke).mockResolvedValueOnce(tree).mockResolvedValue(replaced);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Close %9' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close it' }));
  await waitFor(() => expect(tmuxActions()).toEqual([{ type: 'closePane', target: '%9', server }]));
});
it('offers no close, rename or resize that could run without a server identity', async () => {
  const { serverToken: _, ...anonymous } = tree;
  vi.mocked(invoke).mockResolvedValue(anonymous);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Close %9' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close it' }));
  expect((await screen.findByRole('alert')).textContent).toContain('did not report an identity');
  fireEvent.click(screen.getByRole('button', { name: 'Move %9 divider left' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('did not report an identity'));
  expect(tmuxActions()).toEqual([]);
});
it('renames a pane title and moves its divider by exact id', async () => {
  vi.mocked(invoke).mockResolvedValue(tree);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  expect((await screen.findByText(/80×24 · build/)).textContent).toContain('/project');
  fireEvent.click(screen.getByRole('button', { name: 'Rename %9' }));
  expect(screen.getByLabelText('Name')).toHaveProperty('value', 'build');
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: "ci '$(touch NO)';" } });
  fireEvent.click(screen.getByRole('button', { name: 'Save workspace' }));
  await waitFor(() => expect(tmuxActions()).toEqual([{ type: 'renamePane', target: '%9', title: "ci '$(touch NO)';", server }]));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Move %9 divider left' })).toHaveProperty('disabled', false));
  for (const direction of ['left', 'right', 'up', 'down']) {
    fireEvent.click(screen.getByRole('button', { name: `Move %9 divider ${direction}` }));
    await waitFor(() => expect(tmuxActions().at(-1)).toEqual({ type: 'resizePane', target: '%9', direction, amount: 5, server }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move %9 divider left' })).toHaveProperty('disabled', false));
  }
  expect(tmuxActions()).toHaveLength(5);
});
it('creates a named workspace in the explicit project directory', async () => {
  vi.mocked(invoke).mockResolvedValue(tree);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'New session' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'project' } });
  fireEvent.change(screen.getByLabelText('Project directory'), { target: { value: '/work/project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save workspace' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('tmux_action', { sessionId: 'ssh1', action: { type: 'createSession', name: 'project', directory: '/work/project' } }, { headers: { "X-Lazysh-Access": expect.any(String) } }));
});
it('discloses unsupported controls and host command failures', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ ...tree, herdrAvailable: true }).mockRejectedValue({ message: 'Pane no longer exists' });
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  expect(await screen.findByText(/Browse a Herdr session/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Select %9' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Pane no longer exists');
});
it('carries a literal selected server through discovery, pane actions and attachment',async()=>{
  vi.mocked(invoke).mockResolvedValue(tree);const attach=vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" onAttach={attach}/>);
  await screen.findByRole('button',{name:'Attach work'});
  const server="世界 '$(touch NO);";
  fireEvent.change(screen.getByLabelText('tmux server'),{target:{value:server}});
  fireEvent.click(screen.getByRole('button',{name:'Browse server'}));
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('multiplexer_tree',{sessionId:'ssh1',tmuxServer:server},expect.anything()));
  fireEvent.click(await screen.findByRole('button',{name:'Select %9'}));
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('tmux_action',{sessionId:'ssh1',tmuxServer:server,action:{type:'selectPane',target:'%9'}},expect.anything()));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Attach work'})).toHaveProperty('disabled',false));
  fireEvent.click(screen.getByRole('button',{name:'Attach work'}));
  await waitFor(()=>expect(attach).toHaveBeenCalledWith('work','tmux',server));
});
it('keeps an attached terminal on its immutable server and rejects socket paths in the picker',async()=>{
  vi.mocked(invoke).mockResolvedValue(tree);
  const view=render(<MuxPanel sessionId="ssh1" attached={{kind:'tmux',name:'work',tmuxServer:'agents'}} onAttach={vi.fn()}/>);
  expect(screen.getByLabelText('tmux server')).toHaveProperty('disabled',true);
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('multiplexer_tree',{sessionId:'ssh1',tmuxServer:'agents'},expect.anything()));
  view.unmount();render(<MuxPanel sessionId="ssh2" onAttach={vi.fn()}/>);
  await screen.findByRole('button',{name:'Attach work'});
  fireEvent.change(screen.getByLabelText('tmux server'),{target:{value:'/tmp/socket'}});
  expect(screen.getByRole('button',{name:'Browse server'})).toHaveProperty('disabled',true);
});

it.each(['default',"世界 '$(touch NO);"])('keeps requested tmux server %s literal and immutable until explicit attachment',async server=>{
  vi.mocked(invoke).mockResolvedValue({...tree,herdrAvailable:true,zellijAvailable:true});
  const attach=vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" requested={request({kind:'tmux',tmuxServer:server})} onAttach={attach}/>);
  const row=await screen.findByRole('button',{name:'Attach work'});
  expect(invoke).toHaveBeenCalledExactlyOnceWith('multiplexer_tree',{sessionId:'ssh1',...(server==='default'?{}:{tmuxServer:server})},{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
  expect(screen.getByLabelText('tmux server')).toHaveProperty('value',server);expect(screen.getByLabelText('tmux server')).toHaveProperty('disabled',true);
  for(const name of ['Browse server','New session','List herdr sessions','List zellij sessions','Select %9'])expect(screen.queryByRole('button',{name})).toBeNull();
  expect(attach).not.toHaveBeenCalled();fireEvent.click(row);
  await waitFor(()=>expect(attach).toHaveBeenCalledWith(...(server==='default'?['work']:['work','tmux',server])));
});
it('auto-reads only requested Herdr sessions and keeps attachment explicit',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_tree'?{...tree,herdrAvailable:true,zellijAvailable:true,tools:[{kind:'herdr',version:'0.9.5',support:'full',missing:[]}]}:[{name:'literal 世界'}]);
  const attach=vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" requested={request({kind:'herdr'})} onAttach={attach}/>);
  const row=await screen.findByRole('button',{name:'Attach herdr literal 世界'});
  expect(invoke).toHaveBeenLastCalledWith('multiplexer_sessions',{sessionId:'ssh1',kind:'herdr'},{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
  expect(screen.queryByLabelText('tmux server')).toBeNull();expect(screen.queryByLabelText('Persistent session name')).toBeNull();
  expect(screen.queryByRole('button',{name:'Attach work'})).toBeNull();expect(screen.queryByRole('button',{name:/zellij/})).toBeNull();
  expect(attach).not.toHaveBeenCalled();fireEvent.click(row);await waitFor(()=>expect(attach).toHaveBeenCalledExactlyOnceWith('literal 世界','herdr',undefined,true));
});
it.each(['tmux','herdr'] as const)('discloses a missing requested %s tool without creating a session',async kind=>{
  vi.mocked(invoke).mockResolvedValue({...tree,tmuxAvailable:false,sessions:[]});const attach=vi.fn();
  render(<MuxPanel sessionId="ssh1" requested={request(kind==='tmux'?{kind,tmuxServer:'default'}:{kind})} onAttach={attach}/>);
  await screen.findByText(`${kind} is not installed on this host. The SSH terminal remains available.`);
  expect(attach).not.toHaveBeenCalled();expect(vi.mocked(invoke).mock.calls.map(([command])=>command)).toEqual(['multiplexer_tree']);
});
it('reports an empty requested Herdr list and preserves raw host discovery failures',async()=>{
  vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_tree'?{...tree,herdrAvailable:true}:[]);
  render(<MuxPanel sessionId="ssh1" requested={request({kind:'herdr'})} onAttach={vi.fn()}/>);
  await screen.findByText('No running herdr sessions.');
  vi.mocked(invoke).mockRejectedValueOnce('HOST_LAUNCH_INVALID');fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','HOST_LAUNCH_INVALID');
});
it.each(['success','failure'] as const)('drops requested-picker late %s on its same old mount and cannot renew the request on remount',async outcome=>{
  let finish!:(value:unknown)=>void,fail!:(error:unknown)=>void;
  vi.mocked(invoke).mockImplementationOnce(()=>new Promise((yes,no)=>{finish=yes;fail=no;}));
  const requested=request({kind:'tmux',tmuxServer:'agents'}),attach=vi.fn();
  const view=render(<MuxPanel sessionId="ssh1" requested={requested} onAttach={attach}/>);
  await waitFor(()=>expect(invoke).toHaveBeenCalledTimes(1));
  await act(async()=>{access(true);access();if(outcome==='success')finish(tree);else fail('obsolete raw host error');});
  expect(screen.queryByRole('button',{name:'Attach work'})).toBeNull();expect(screen.queryByRole('alert')).toBeNull();
  view.unmount();render(<MuxPanel sessionId="ssh1" requested={requested} onAttach={attach}/>);
  await act(async()=>{});fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
  expect(invoke).toHaveBeenCalledTimes(1);expect(attach).not.toHaveBeenCalled();
});
it('refuses a requested picker routed to a different source ID',async()=>{
  render(<MuxPanel sessionId="wrong-old-active" requested={request({kind:'herdr'})} onAttach={vi.fn()}/>);
  await act(async()=>{});fireEvent.click(screen.getByRole('button',{name:'Refresh'}));expect(invoke).not.toHaveBeenCalled();
});
it('lists discovered versions, explains each limited multiplexer and reports the record once read',async()=>{
  const tools=[
    {kind:'tmux',version:'3.2a',support:'degraded',missing:['jump','confirmedInput']},
    {kind:'herdr',version:'0.8.2',schemaVersion:1,support:'degraded',missing:['create']},
    {kind:'zellij',version:null,support:'degraded',missing:['tree']},
  ];
  vi.mocked(invoke).mockResolvedValue({...tree,herdrAvailable:true,zellijAvailable:true,tools});const onTools=vi.fn();
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} onTools={onTools}/>);
  expect(await screen.findByText('tmux 3.2a (Limited) · rmux not installed · Herdr 0.8.2 (Limited) · Zellij (Limited)')).toBeTruthy();
  expect(screen.getAllByRole('note').map(note=>note.textContent)).toEqual([
    'Jump To and Chat input need tmux 3.4 or newer.',
    'Only navigation is available. Full support needs Herdr 0.9.3 to 0.9.5.',
    'Zellij 0.45.1 has full support. Jump To and Agent view input also work on 0.46.1 and 0.46.2.',
  ]);
  expect(onTools).toHaveBeenCalledExactlyOnceWith(tools);
});

it('hides Herdr shortcuts that mutate layout when discovery marks it limited', async () => {
  vi.mocked(invoke).mockResolvedValue({...tree,herdrAvailable:true,tools:[{kind:'herdr',version:'0.8.2',support:'degraded',missing:['create','rename']}]});
  render(<MuxPanel sessionId="ssh1" attached={{kind:'herdr',name:'work'}} onAttach={vi.fn()} />);
  await screen.findByText('Herdr 0.8.2 (Limited)', {exact:false});
  expect(screen.queryByRole('region',{name:'herdr prefix shortcuts'})).toBeNull();
});

it('hides Herdr session creation for limited versions but keeps listed sessions', async () => {
  const tools = [{kind:'herdr',version:'0.8.2',support:'degraded',missing:['create','launch','rename','confirmedInput','restore']}];
  vi.mocked(invoke).mockImplementation(async command => command === 'multiplexer_tree' ? {...tree,herdrAvailable:true,tools} : [{name:'work'}]);
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button',{name:'List herdr sessions'}));
  expect(await screen.findByRole('button',{name:'Browse Herdr work'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Attach herdr work'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Open/create herdr session'})).toBeNull();
});

it('explains why a requested limited Herdr session cannot be attached', async () => {
  vi.mocked(invoke).mockImplementation(async command=>command==='multiplexer_tree'?{...tree,herdrAvailable:true,tools:[{kind:'herdr',version:'0.8.2',support:'degraded',missing:['create']}]}:[{name:'work'}]);
  render(<MuxPanel sessionId="ssh1" requested={request({kind:'herdr'})} onAttach={vi.fn()}/>);
  expect(await screen.findByText('Only navigation is available. Full support needs Herdr 0.9.3 to 0.9.5.')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Attach herdr work'})).toBeNull();
});
it('follows a renamed or closed Zellij session in the session list and hides Rename for the attached one', async () => {
  vi.mocked(invoke).mockImplementation(async command => command === 'multiplexer_tree' ? { ...tree, zellijAvailable: true, tools: [{ kind: 'zellij', version: '0.45.1', support: 'full', missing: [] }] } : command === 'multiplexer_sessions' ? [{ name: 'builds' }, { name: 'other' }] : undefined);
  const view = render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} attached={{ kind: 'zellij', name: 'other' }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'List zellij sessions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Control Zellij other' }));
  expect(screen.getByRole('button', { name: 'Close Zellij session' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Rename Zellij session' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Control Zellij builds' }));
  fireEvent.click(screen.getByRole('button', { name: 'Rename Zellij session' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'deploys' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('button', { name: 'Control Zellij deploys' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Control Zellij builds' })).toBeNull();
  expect(screen.getByRole('region', { name: 'Zellij deploys controls' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close Zellij session' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm close' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Zellij deploys controls' })).toBeNull());
  expect(screen.queryByRole('button', { name: 'Control Zellij deploys' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Control Zellij other' })).toBeTruthy();
  view.unmount();
});

it('offers History for the attached multiplexer only while discovery does not mark it missing', async () => {
  const attached = { kind: 'herdr', name: 'work' } as const;
  const tools = (missing: string[]) => ({ ...tree, herdrAvailable: true, tools: [{ kind: 'herdr', version: '0.9.5', support: 'full', missing }] });
  vi.mocked(invoke).mockResolvedValue(tools([]));
  const full = render(<MuxPanel sessionId="ssh1" attached={attached} onAttach={vi.fn()} />);
  expect(await screen.findByRole('button', { name: 'Read history' })).toBeTruthy();
  full.unmount();
  vi.mocked(invoke).mockResolvedValue(tools(['history']));
  const limited = render(<MuxPanel sessionId="ssh1" attached={attached} onAttach={vi.fn()} />);
  await screen.findByText('Herdr 0.9.5 (Supported)', { exact: false });
  expect(screen.queryByRole('button', { name: 'Read history' })).toBeNull();
  limited.unmount();
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()} />);
  await screen.findByRole('button', { name: 'Attach work' });
  expect(screen.queryByRole('button', { name: 'Read history' })).toBeNull();
});

const rmuxTool = {kind:'rmux',version:'0.10.0',support:'degraded',missing:['jump','confirmedInput']};
const rmuxTree = {...tree,tmuxAvailable:false,rmuxAvailable:true,sessions:[{...tree.sessions[0],name:'rmux work'}]};
it('browses, labels and attaches rmux sessions on their own server and lists no Jump To',async()=>{
  vi.mocked(invoke).mockImplementation(async (command,args)=>command==='multiplexer_tree'
    ? (args as {kind?:string}).kind==='rmux' ? {...rmuxTree,tools:[rmuxTool]} : {...tree,rmuxAvailable:true,tools:[{kind:'tmux',version:'3.4',support:'full',missing:[]},rmuxTool]} : undefined);
  const attach=vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" onAttach={attach}/>);
  expect(await screen.findByText('tmux 3.4 (Supported) · rmux 0.10.0 (Limited) · Herdr not installed · Zellij not installed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Browse rmux sessions'}));
  fireEvent.click(await screen.findByRole('button',{name:'Attach rmux work'}));
  await waitFor(()=>expect(attach).toHaveBeenCalledWith('rmux work','rmux',undefined));
  expect(screen.getByText('rmux: rmux work', {exact:false})).toBeTruthy();
  expect(screen.getByText('rmux server')).toBeTruthy();
  expect(screen.getByRole('note').textContent).toContain('Jump To and native Agent messages need an rmux 0.11.0 session attached over SSH, over Mosh or on this Linux device.');
  expect(invoke).toHaveBeenCalledWith('multiplexer_tree',{sessionId:'ssh1',kind:'rmux'},expect.anything());
  fireEvent.click(screen.getByRole('button',{name:'Select %9'}));
  await waitFor(()=>expect(invoke).toHaveBeenCalledWith('tmux_action',{sessionId:'ssh1',action:{type:'selectPane',target:'%9'},kind:'rmux'},expect.anything()));
});
it('keeps an attached rmux terminal on its labelled server and offers the tmux-family prefix shortcuts',async()=>{
  vi.mocked(invoke).mockResolvedValue({...rmuxTree,tools:[rmuxTool]});
  const attach=vi.fn().mockResolvedValue(undefined);
  render(<MuxPanel sessionId="ssh1" attached={{kind:'rmux',name:'rmux work',tmuxServer:'lab'}} onAttach={attach}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Attach rmux work'}));
  await waitFor(()=>expect(attach).toHaveBeenCalledWith('rmux work','rmux','lab'));
  expect(invoke).toHaveBeenCalledWith('multiplexer_tree',{sessionId:'ssh1',tmuxServer:'lab',kind:'rmux'},expect.anything());
  expect(screen.queryByRole('button',{name:'Browse tmux sessions'})).toBeNull();
  expect(screen.getByRole('region',{name:'rmux prefix shortcuts'})).toBeTruthy();
});
it('says to restart the rmux daemon when it refuses this client and offers no rmux sessions',async()=>{
  vi.mocked(invoke).mockResolvedValue({...tree,rmuxAvailable:true,tools:[{kind:'rmux',version:'0.10.0',support:'unsupported',missing:[],reason:'daemonWire'}]});
  render(<MuxPanel sessionId="ssh1" onAttach={vi.fn()}/>);
  expect(await screen.findByText('Restart the rmux daemon after upgrading.')).toBeTruthy();
  expect(screen.getByText(/rmux 0.10.0 \(Unsupported\)/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Browse rmux sessions'})).toBeNull();
});
it('opens the requested rmux label from a desktop launch and reports it missing when the host has none',async()=>{
  vi.mocked(invoke).mockResolvedValue({...tree,rmuxAvailable:false});
  render(<MuxPanel sessionId="ssh1" requested={request({kind:'rmux',tmuxServer:'agents'})} onAttach={vi.fn()}/>);
  expect(await screen.findByText('rmux is not installed on this host. The SSH terminal remains available.')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('multiplexer_tree',{sessionId:'ssh1',tmuxServer:'agents',kind:'rmux'},expect.anything());
});
