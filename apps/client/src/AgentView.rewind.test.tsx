// @vitest-environment jsdom
import AgentView from './AgentView';
import {describe,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {act,fireEvent,render,screen} from '@testing-library/react';
import {advance,calls,useAgentViewHarness} from './test/agentViewHarness';
import {dialogScreen} from './test/agentDialogScreens';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

useAgentViewHarness();

const words=['alpha','bravo','charlie'], prompt=(word:string)=>`Reply with only the word ${word}`;
const turns=words.flatMap(word=>[{id:`u-${word}`,role:'user',blocks:[{type:'text',text:prompt(word)}]},{id:`a-${word}`,role:'assistant',blocks:[{type:'text',text:word}]}]);
const rewound=(word:string)=>dialogScreen('codex-0.174.0-rewind-reverted').map(row=>row.replace('alpha',word));
type Pane='idle'|'hint'|'transcript'|'reverted';
/** Codex 0.174.0 in Zellij pane 7, drawn from the recorded screens: Esc shows the hint, Esc again the transcript, Left moves one prompt back, Enter puts the prompt in its box. */
function codex(agent:'Codex'|'Claude Code'='Codex',state='done') {
  const host={agent,state,pane:'idle' as Pane,selected:words.length-1,draft:false,keys:[] as string[]};
  const rows=()=>host.pane==='idle'?dialogScreen(host.draft?'codex-input-typed':'codex-input-empty'):host.pane==='hint'?dialogScreen('codex-0.174.0-rewind-hint'):host.pane==='transcript'?dialogScreen('codex-0.174.0-rewind-transcript'):rewound(words[host.selected]);
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:'the-session',agent:host.agent,project:'/work',state:host.state,updatedAt:new Date().toISOString(),summary:'Done',paneId:'zellij:work:7',eventCount:3}]};
    if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
    if(command==='agent_reported_history_reference')return {schemaVersion:1,sessionId:'the-session',status:'available',reference:'4e0da3cb-f6d1-468c-89fb-52d2602bd310',reportedAt:'2026-11-09T10:00:00Z',paneId:'zellij:work:7'};
    if(command==='agent_reported_conversation')return {schemaVersion:1,agent:host.agent==='Codex'?'codex':'claude',view:'active_branch',messages:turns,nextOffset:0,hasMore:false,activity:'idle'};
    if(command==='zellij_agent_screen')return rows();
    if(command==='zellij_agent_input') {
      const input=(args as {input:{kind:string;key:'open'|'back'|'confirm';seen:string[]}}).input;
      // The host presses a key for the screen it was read from, once, and for nothing else.
      if(input.kind!=='rewind'||!rows().some((_,start)=>input.seen.every((row,offset)=>rows()[start+offset]?.trimEnd()===row.trimEnd())))throw new Error('refused');
      host.keys.push(input.key);
      if(input.key==='open')host.pane=host.pane==='idle'?'hint':'transcript';
      else if(input.key==='back')host.selected--;
      else host.pane='reverted';
      return null;
    }
    throw new Error(`Unexpected ${command}`);
  });
  return host;
}
const mount=async(onShowTerminal=()=>{})=>{render(<AgentView sessionId="ssh" shown tmux={false} zellijSession="work" terminalInput={{backend:'zellij',hostLabel:'host',terminalLabel:'work'}} onShowTerminal={onShowTerminal}/>);await advance(0);await advance(0);await advance(3000);await advance(400);};
const edit=(word:string)=>document.querySelector<HTMLButtonElement>(`[data-message-id="u-${word}"] button[aria-label="Edit and resend from here"]`);
const click=(button:HTMLElement|null)=>act(async()=>{fireEvent.click(button!);await vi.advanceTimersByTimeAsync(5000);});

describe('rewinding a Codex conversation from the Agent view in a Zellij pane',()=>{
  it('puts the chosen earlier message in the composer after Esc, Esc, one Left per later message and Enter',async()=>{
    const host=codex();
    await mount();
    await click(edit('alpha'));
    expect(host.keys).toEqual(['open','open','back','back','confirm']);
    expect(calls('zellij_agent_input')[0]).toMatchObject({sessionId:'ssh',target:{zellijSession:'work',pane:7,agent:'codex'}});
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(prompt('alpha'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('presses no Left for the last message and one for the one before it',async()=>{
    const host=codex();
    await mount();
    await click(edit('charlie'));
    expect(host.keys).toEqual(['open','open','confirm']);
    host.keys.length=0;host.pane='idle';host.selected=2;
    await click(edit('bravo'));
    expect(host.keys).toEqual(['open','open','back','confirm']);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(prompt('bravo'));
  });
  it('opens Codex\'s own rewind from Rewind in the options and leaves the choice to the person in the terminal',async()=>{
    const host=codex(),shown=vi.fn();
    await mount(shown);
    fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
    await click(screen.getByRole('button',{name:'Rewind to an earlier message'}));
    expect(host.keys).toEqual(['open','open']);
    expect(shown).toHaveBeenCalledOnce();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });
  it('says what is wrong and presses nothing when the agent input box holds a draft',async()=>{
    const host=codex();host.draft=true;
    await mount();
    await click(edit('alpha'));
    expect(host.keys).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Clear the agent\'s input box first. Nothing was pressed.');
  });
  it('does not offer a rewind of another agent or while the agent works',async()=>{
    codex('Claude Code');
    await mount();
    expect(edit('alpha')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
    expect(screen.queryByRole('button',{name:'Rewind to an earlier message'})).toBeNull();
  });
  it('does not offer it while the agent works, and presses nothing',async()=>{
    const host=codex('Codex','working');
    await mount();
    expect(edit('alpha')).toBeNull();
    expect(host.keys).toEqual([]);
  });
});
