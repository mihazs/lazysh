// @vitest-environment jsdom
import {act,fireEvent,render,screen,within} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import {describe,expect,it,vi} from 'vitest';
import AgentView from './AgentView';
import {advance,calls,useAgentViewHarness} from './test/agentViewHarness';
import {herdrNavigationTree} from './test/herdrNavigation';
import {tmuxChatReply,tmuxChatSnapshot} from './test/tmuxChat';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

useAgentViewHarness();

const catalog={schemaVersion:1,agent:'pi',models:[{id:'mock/a',name:'Alpha',efforts:[{id:'low'},{id:'high'}]},{id:'mock/b',name:'Beta',efforts:[]}],
  capability:{version:1,canModel:true,canEffort:true,midTurn:'refuse',mechanism:'paneModelDialog'},current:{model:'mock/a',effort:'low'}};
/** A host where no hook reported anything: `program` is what the multiplexer says the pane runs. */
function idleHost(program:string,zellijPanes:{id:number;command:string}[]=[],reports:object[]=[]) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:reports};
    if(command==='tmux_chat')return {...await tmuxChatReply(command,args) as object,paneCommand:program};
    if(command==='zellij_panes')return zellijPanes;
    if(command==='multiplexer_sessions')return [{name:'owned'}];
    if(command==='herdr_tree')return {...herdrNavigationTree,panes:herdrNavigationTree.panes.map(pane=>({...pane,focused:true})),agents:[{...herdrNavigationTree.agents[0],agent:program,agent_status:'idle',agent_session:undefined}]};
    if(command==='agent_models_list')return catalog;
    if(command==='agent_models_set')return {schemaVersion:1,result:'applied',observed:{model:'mock/b'}};
    throw new Error(`Unexpected ${command}`);
  });
}
const terminal={hostLabel:'host',terminalLabel:'work'};
const chip=()=>screen.queryByRole('button',{name:/^Model .*Change/});
const openPicker=async()=>{await act(async()=>{fireEvent.click(chip()!);});await advance(0);return screen.getByRole('dialog');};

describe('a Kimi Code or Pi pane no hook reports',()=>{
  it('takes the picker in tmux, asks only when it is opened and switches that pane',async()=>{
    idleHost('pi');
    render(<AgentView sessionId="ssh" shown tmux paneServer="tmux:work" terminalInput={{backend:'tmux',...terminal}} onShowTerminal={()=>{}}/>);await advance(0);
    expect(calls('agent_models_list')).toEqual([]);
    const picker=await openPicker(),target={sessionId:'ssh',agent:'pi',paneId:tmuxChatSnapshot.destination.paneId,server:'tmux:work',agentSessionId:undefined};
    expect(calls('agent_models_list')).toEqual([target]);
    expect(within(picker).getByRole('option',{name:'Alpha'}).getAttribute('aria-selected')).toBe('true');
    await act(async()=>{fireEvent.click(within(picker).getByRole('option',{name:'Beta'}));});await advance(0);
    expect(calls('agent_models_set')).toEqual([{...target,model:'mock/b',effort:undefined}]);
    expect(chip()!.textContent).toBe('Beta');
  });

  it('takes the one Zellij pane that runs one, and none when two do',async()=>{
    idleHost('',[{id:3,command:'bash'},{id:4,command:'kimi-code'}]);
    render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={{backend:'zellij',...terminal}} onShowTerminal={()=>{}}/>);await advance(0);
    await openPicker();
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'kimi',paneId:'zellij:work:4',server:undefined,agentSessionId:undefined}]);
    idleHost('',[{id:4,command:'kimi-code'},{id:5,command:'pi'}]);await advance(5000);
    expect(chip()).toBeNull();
  });

  it('takes the focused Herdr pane in which Herdr detects one',async()=>{
    idleHost('kimi');
    render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',...terminal}} onShowTerminal={()=>{}}/>);await advance(0);await advance(0);
    await openPicker();
    expect(calls('agent_models_list')).toEqual([expect.objectContaining({agent:'kimi',paneId:expect.stringMatching(/^herdr:owned:w/)})]);
  });

  it('leaves a Herdr pane with a hook report its one report badge',async()=>{
    idleHost('kimi',[],[{sessionId:'s',agent:'Kimi Code',project:'/p',state:'done',updatedAt:new Date().toISOString(),summary:'Done',eventCount:1,paneId:`herdr:owned:${herdrNavigationTree.panes[0].pane_id}`,model:'k2'}]);
    render(<AgentView sessionId="ssh" shown tmux={false} herdrSession="owned" terminalInput={{backend:'herdr',...terminal}} onShowTerminal={()=>{}}/>);await advance(0);await advance(5000);
    expect(screen.getAllByRole('button',{name:/^Model /}).map(item=>item.textContent)).toEqual(['k2']);
    expect(calls('agent_models_list')).toEqual([{sessionId:'ssh',agent:'kimi'}]);
  });

  it('offers nothing for a pane that runs something else',async()=>{
    idleHost('bash');
    render(<AgentView sessionId="ssh" shown tmux terminalInput={{backend:'tmux',...terminal}} onShowTerminal={()=>{}}/>);await advance(0);
    expect(chip()).toBeNull();
  });
});
