// @vitest-environment jsdom
import AgentView from './AgentView';
import {describe,expect,it,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {act,fireEvent,render,screen,within} from '@testing-library/react';
import {advance,calls,useAgentViewHarness} from './test/agentViewHarness';
import {dialogScreen} from './test/agentDialogScreens';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

useAgentViewHarness();

const words=['alpha','bravo','charlie'], prompt=(word:string)=>`Reply with only the word ${word}`;
const turns=words.flatMap(word=>[{id:`u-${word}`,role:'user',blocks:[{type:'text',text:prompt(word)}]},{id:`a-${word}`,role:'assistant',blocks:[{type:'text',text:word}]}]);
const rewound=(word:string)=>dialogScreen('codex-0.174.0-rewind-reverted').map(row=>row.replace('alpha',word));
type Pane='idle'|'hint'|'transcript'|'reverted';
/** Codex 0.174.0 in Zellij pane 7, drawn from the recorded screens: Esc shows the hint, Esc again the transcript, Left moves one prompt back, Enter puts the prompt in its box. */
const claudeWords = ['first owned marker','second owned marker','(current)'];
function codex(agent:'Codex'|'Claude Code'='Codex',state='done') {
  const host={agent,state,pane:'idle' as Pane,selected:words.length-1,draft:false,failBack:false,keys:[] as string[]};
  const claude=agent==='Claude Code';
  const rows=()=>claude ? host.pane==='transcript' ? dialogScreen('claude-2.1.326-rewind-narrow').map(row=>{
    const index=claudeWords.indexOf(row.replace('❯','').trim()); return index<0?row:`   ${index===host.selected?'❯':' '} ${claudeWords[index]}`;
  }) : dialogScreen('claude-input-empty').map(row=>host.pane==='reverted'&&row.trim()==='❯'?`❯ ${claudeWords[host.selected]}`:row)
    : host.pane==='idle'?dialogScreen(host.draft?'codex-input-typed':'codex-input-empty'):host.pane==='hint'?dialogScreen('codex-0.174.0-rewind-hint'):host.pane==='transcript'?dialogScreen('codex-0.174.0-rewind-transcript'):rewound(words[host.selected]);
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='agent_snapshot')return {schemaVersion:1,sessions:[{sessionId:'the-session',agent:host.agent,project:'/work',state:host.state,updatedAt:new Date().toISOString(),summary:'Done',paneId:'zellij:work:7',eventCount:3}]};
    if(command==='agent_approvals')return {schemaVersion:1,requests:[]};
    if(command==='agent_reported_history_reference')return {schemaVersion:1,sessionId:'the-session',status:'available',reference:'4e0da3cb-f6d1-468c-89fb-52d2602bd310',reportedAt:'2026-11-09T10:00:00Z',paneId:'zellij:work:7'};
    if(command==='agent_reported_conversation')return {schemaVersion:1,agent:host.agent==='Codex'?'codex':'claude',view:'active_branch',messages:claude?turns.slice(0,4).map((row,index)=>row.role==='user'?{...row,blocks:[{type:'text',text:claudeWords[index/2]}]}:row):turns,nextOffset:0,hasMore:false,activity:'idle'};
    if(command==='zellij_agent_screen')return rows();
    if(command==='zellij_agent_input') {
      const input=(args as {input:{kind:string;key:'open'|'back'|'confirm'|'claude_open'|'claude_back';seen:string[]}}).input;
      // The host presses a key for the screen it was read from, once, and for nothing else.
      if(input.kind!=='rewind'||!rows().some((_,start)=>input.seen.every((row,offset)=>rows()[start+offset]?.trimEnd()===row.trimEnd())))throw new Error('refused');
      if(host.failBack && input.key==='back')throw new Error('refused');
      host.keys.push(input.key);
      if(input.key==='open'||input.key==='claude_open')host.pane=host.pane==='idle'?'hint':'transcript';
      else if(input.key==='back'||input.key==='claude_back')host.selected--;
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
const openChooser=async()=>{
  fireEvent.click(screen.getByRole('button',{name:'Agent view options'}));
  await click(screen.getByRole('button',{name:'Rewind to an earlier message'}));
  return screen.getByRole('region',{name:'Rewind to an earlier message'});
};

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
  it('chooses a recorded earlier prompt in Agent view without switching to Terminal',async()=>{
    const host=codex(),shown=vi.fn();
    await mount(shown);
    const chooser=await openChooser();
    expect(host.keys).toEqual([]);
    expect(chooser.textContent).not.toContain('Rewind is held');
    await click(within(chooser).getByRole('button',{name:prompt('bravo')}));
    expect(host.keys).toEqual([]);
    await click(within(chooser).getByRole('button',{name:'Edit and resend from here'}));
    expect(host.keys).toEqual(['open','open','back','confirm']);
    expect(shown).not.toHaveBeenCalled();
    expect(screen.queryByRole('region',{name:'Rewind to an earlier message'})).toBeNull();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(prompt('bravo'));
  });
  it('cancels the native chooser without pressing anything',async()=>{
    const host=codex(),shown=vi.fn();await mount(shown);
    await openChooser();
    await click(screen.getByRole('button',{name:'Cancel'}));
    expect(host.keys).toEqual([]);expect(shown).not.toHaveBeenCalled();
    expect(screen.queryByRole('region',{name:'Rewind to an earlier message'})).toBeNull();
  });
  it('retains a local unfinished draft instead of issuing rewind keys',async()=>{
    const host=codex(),shown=vi.fn();await mount(shown);
    const box=screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box,{target:{value:'keep my unsent note'}});
    const chooser=await openChooser();
    await click(within(chooser).getByRole('button',{name:prompt('bravo')}));
    await click(within(chooser).getByRole('button',{name:'Edit and resend from here'}));
    expect(within(chooser).getByRole('alert').textContent).toBe("Clear the agent's input box first. Nothing was pressed.");
    expect(host.keys).toEqual([]);expect(shown).not.toHaveBeenCalled();
    await click(within(chooser).getByRole('button',{name:'Cancel'}));
    expect(box.value).toBe('keep my unsent note');
  });
  it('withdraws the chooser when the followed agent starts working before confirmation',async()=>{
    const host=codex();await mount();
    const chooser=await openChooser();
    await click(within(chooser).getByRole('button',{name:prompt('bravo')}));
    host.state='working';await advance(6000);
    expect(screen.queryByRole('region',{name:'Rewind to an earlier message'})).toBeNull();
    expect(host.keys).toEqual([]);
  });
  it('keeps partial rewind recovery native when this backend cannot prove dismissal',async()=>{
    const host=codex(),shown=vi.fn();host.failBack=true;await mount(shown);
    const chooser=await openChooser();
    await click(within(chooser).getByRole('button',{name:prompt('bravo')}));
    await click(within(chooser).getByRole('button',{name:'Edit and resend from here'}));
    expect(host.keys).toEqual(['open','open']);
    await click(within(chooser).getByRole('button',{name:'Cancel'}));
    expect(chooser.isConnected).toBe(true);
    expect(host.keys).toEqual(['open','open']);expect(shown).not.toHaveBeenCalled();
    expect(within(chooser).queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
  it('says what is wrong and presses nothing when the agent input box holds a draft',async()=>{
    const host=codex();host.draft=true;
    await mount();
    await click(edit('alpha'));
    expect(host.keys).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('Clear the agent\'s input box first. Nothing was pressed.');
  });
  it('keeps Claude rewind native read-only on Zellij until its exact restore guard exists',async()=>{
    const host=codex('Claude Code'),shown=vi.fn();
    await mount(shown);
    expect(edit('alpha')).toBeNull();
    host.pane='transcript';await advance(4000);
    const choice=screen.getByRole('button',{name:claudeWords[0]});
    expect(choice).toHaveProperty('disabled',true);
    expect(host.keys).toEqual([]);
    expect(shown).not.toHaveBeenCalled();
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  });
  it('does not offer a Claude rewind while the agent works',async()=>{
    codex('Claude Code','working');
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
