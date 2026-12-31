// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,configure,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import AgentComposer from './AgentComposer';
import AgentPickerDock from './AgentPickerDock';
import {publishDialogOpen} from './agentDialogAnswer';
import {bindProtectedInvoke,captureAccess} from './access';
import {chatFollowAccess} from './test/chatFollowAccess';
import {t} from './i18n/core';
import {activeTextInteractions} from './textInteraction';
import {tmuxChatBound,tmuxChatMode,tmuxChatReceipt,tmuxChatReply,tmuxChatSnapshot,tmuxChatTarget} from './test/tmuxChat';
import {herdrChatReply,herdrTarget,herdrPrepared,herdrBound} from './test/herdrChat';
import {attachmentFile,attachmentPngHeader} from './test/attachmentData';
import {dialogScreen} from './test/agentDialogScreens';
import {writeDelayMs} from './useInputMirror';
import type {ScreenSource} from './AgentPickerDock';
import {draftKey,flushDrafts,readDraft,saveDraft} from './agentDrafts';
import * as drafts from './agentDrafts';
vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));

// The guarded input settles over several awaited native calls; a loaded CI machine needs more than the default second.
configure({asyncUtilTimeout:5000});
// Several cases chain whole send cycles through awaited native calls; a loaded CI machine needs more than five seconds for them.
vi.setConfig({testTimeout:20000});
const conversation={agent:'claude' as const,path:'/home/owner/.claude/projects/work/a.jsonl',report:{sessionId:'s1',agent:'Claude Code',paneId:'%3'}};
const tmuxLabels={backend:'tmux' as const,hostLabel:'host',terminalLabel:'work'};
const actions=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='tmux_chat'||command==='herdr_chat').map(([,args])=>(args as {action:{kind:string;input?:unknown;operation?:number}}).action);
const inputs=()=>actions().filter(action=>action.kind==='input');
function mount(props:Partial<Parameters<typeof AgentComposer>[0]>={}) {
  const access=captureAccess(),invoke=bindProtectedInvoke(access);
  const view=render(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={invoke} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage running {...props}/>);
  return {view,access,invoke};
}
const box=()=>screen.getByRole('textbox',{name:t('chatDraftLabel')}) as HTMLTextAreaElement;
const type=(value:string)=>fireEvent.change(box(),{target:{value}});
const sendButton=()=>screen.getByRole('button',{name:t('agentComposerSend')}) as HTMLButtonElement;
beforeEach(()=>{flushDrafts();localStorage.clear();tmuxChatMode.landed='plan';chatFollowAccess();vi.mocked(invoke).mockReset().mockImplementation(tmuxChatReply);window.matchMedia=vi.fn(()=>({matches:false})) as never;});
afterEach(()=>{cleanup();vi.restoreAllMocks();});

it('binds to the proven pane without a confirmation step and delivers a message once, then clears the draft',async()=>{
  mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toEqual(['snapshot','bind']));
  expect(screen.queryByRole('button',{name:t('chatTerminalChoose')})).toBeNull();expect(screen.queryByRole('button',{name:t('chatTerminalConfirm')})).toBeNull();
  type('Add a test\nfor the parser');
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(box().value).toBe(''));
  expect(inputs()).toEqual([{kind:'input',receipt:tmuxChatReceipt,source:{agent:'claude',path:conversation.path,view:'conversation',inlineImages:false},operation:1,input:{kind:'send',text:'Add a test\nfor the parser'}}]);
  // Terminal acknowledgment arrives before the transcript echoes the message.
  expect(screen.getByText(t('agentReceiptSubmitted'))).toBeTruthy();
});

const grok={agent:'grok-acp' as const,path:'/home/owner/.grok/sessions/work/s1/updates.jsonl',report:{sessionId:'g1',agent:'Grok Build',paneId:'%3'}};
it('stops a Grok Build turn on tmux, and says so when the host refuses to',async()=>{
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='input'?Promise.reject({kind:'tmux_chat_screen',message:'Native detail'}):tmuxChatReply(command,args));
  mount({conversation:grok});
  fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalStop')}));
  fireEvent.click(await screen.findByRole('button',{name:t('agentComposerStopConfirm')}));
  expect((await screen.findByRole('alert')).textContent).toContain(t('agentNoticeStopRefused'));
  expect(inputs().map(action=>action.input)).toEqual([{kind:'request_stop'}]);
});

it('sends a Grok Build prompt through the same guarded input and suggests nothing for it',async()=>{
  mount({conversation:grok,cwd:'/home/owner/work',running:false});
  await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));await waitFor(()=>expect(screen.queryByText(t('chatTerminalPending'))).toBeNull());
  // An @ or / is typed as text for Grok Build: nothing is suggested.
  type('@src and /clear');
  expect(screen.queryByRole('listbox')).toBeNull();
  type('Fix the parser');
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(box().value).toBe(''));
  expect(inputs()).toEqual([expect.objectContaining({source:{agent:'grok-acp',path:'/home/owner/.grok/sessions/work/s1/updates.jsonl',view:'conversation',inlineImages:false},input:{kind:'send',text:'Fix the parser'}})]);
});

it('sends with Enter on a hardware keyboard, keeps Shift+Enter as a new line and ignores Enter while composing text',async()=>{
  mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));await waitFor(()=>expect(screen.queryByText(t('chatTerminalPending'))).toBeNull());
  type('第一');fireEvent.compositionStart(box());fireEvent.keyDown(box(),{key:'Enter'});
  fireEvent.keyDown(box(),{key:'Enter',shiftKey:true});
  expect(inputs()).toHaveLength(0);
  fireEvent.compositionEnd(box());
  fireEvent.keyDown(box(),{key:'Enter',shiftKey:true});expect(inputs()).toHaveLength(0);
  fireEvent.keyDown(box(),{key:'Enter'});
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {text:string}).text).toBe('第一');
});

// A touch keyboard (LatinIME, Gboard) can keep the last word as an open composition with no compositionend while the field keeps focus (#1840).
for(const [name,endsOnBlur] of [['when the browser ends the composition on blur',true],['when the browser leaves the composition open on blur',false]] as const)
  it(`sends the draft once from an open composition ${name}`,async()=>{
    mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));await waitFor(()=>expect(screen.queryByText(t('chatTerminalPending'))).toBeNull());
    box().focus();if(endsOnBlur)box().addEventListener('blur',()=>fireEvent.compositionEnd(box()));
    fireEvent.compositionStart(box());type('pasted prompt');
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await waitFor(()=>expect(inputs()).toHaveLength(1));
    expect(inputs()[0].input).toEqual({kind:'send',text:'pasted prompt'});
    expect(document.activeElement).not.toBe(box());
    await waitFor(()=>expect(box().value).toBe(''));
    expect(inputs()).toHaveLength(1);
  });

it('requests a stop from an open composition on the second press, once',async()=>{
  mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  box().focus();fireEvent.compositionStart(box());type('half typed');
  const stop=screen.getByRole('button',{name:t('chatTerminalStop')}) as HTMLButtonElement;
  expect(stop.disabled).toBe(false);
  fireEvent.click(stop);expect(inputs()).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button',{name:t('agentComposerStopConfirm')}));
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(inputs()[0]).toMatchObject({input:{kind:'request_stop'}});
});

it('keeps an open composition native when the session takes no confirmed input',async()=>{
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged as EventListener);
  mount({labels:undefined,proof:undefined});
  box().focus();fireEvent.compositionStart(box());type('stage me');
  expect(sendButton().disabled).toBe(true);fireEvent.click(sendButton());
  expect(staged).not.toHaveBeenCalled();expect(box().value).toBe('stage me');
  window.removeEventListener('lazysh-prompt-draft',staged as EventListener);
});

it('keeps Enter as a new line on a touch keyboard and sends with the button',async()=>{
  window.matchMedia=vi.fn(()=>({matches:true})) as never;
  mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  type('line one');fireEvent.keyDown(box(),{key:'Enter'});expect(inputs()).toHaveLength(0);
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
});

it('requests a stop only on the second press, once',async()=>{
  mount();const stop=await screen.findByRole('button',{name:t('chatTerminalStop')});
  expect(stop.closest('.agent-composer-field')).not.toBeNull();
  fireEvent.click(stop);
  expect(inputs()).toHaveLength(0);
  fireEvent.click(await screen.findByRole('button',{name:t('agentComposerStopConfirm')}));
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(inputs()[0]).toMatchObject({operation:1,input:{kind:'request_stop'}});
  expect(screen.queryByRole('button',{name:t('agentComposerStopConfirm')})).toBeNull();
});

const stopButton=()=>screen.queryByRole('button',{name:t('chatTerminalStop')});

it('withdraws Stop authority during the visibility grace and requires fresh confirmation for the next turn',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true});
  try {
    const {view,access,invoke}=mount({running:false});
    await screen.findByRole('button',{name:t('agentComposerSend')});
    // Idle, waiting, blocked and unknown states reach the composer as running=false: no Stop, and Send is still there.
    expect(stopButton()).toBeNull();
    const rerender=(props:Partial<Parameters<typeof AgentComposer>[0]>)=>view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={invoke} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage {...props}/>);
    rerender({running:true});
    const stop=await waitFor(()=>{const button=screen.getByRole<HTMLButtonElement>('button',{name:t('chatTerminalStop')});expect(button.disabled).toBe(false);return button;});
    fireEvent.click(stop);
    await screen.findByRole('button',{name:t('agentComposerStopConfirm')});
    rerender({running:false});
    const confirmation=()=>screen.queryByRole('button',{name:t('agentComposerStopConfirm')});
    const lingering=confirmation() ?? stopButton()!;
    fireEvent.click(lingering);
    await act(async()=>{await vi.advanceTimersByTimeAsync(10);});
    expect(inputs()).toHaveLength(0);
    expect(lingering.getAttribute('aria-disabled')).toBe('true');

    rerender({running:true});
    expect(confirmation()).toBeNull();
    fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalStop')}));
    expect(inputs()).toHaveLength(0);
    fireEvent.click(await screen.findByRole('button',{name:t('agentComposerStopConfirm')}));
    await waitFor(()=>expect(inputs()).toHaveLength(1));
    expect(inputs()[0]).toMatchObject({input:{kind:'request_stop'}});
    rerender({running:false});
    await act(async()=>{await vi.advanceTimersByTimeAsync(700);});
    expect(stopButton()).toBeNull();
    expect(screen.getByRole('button',{name:t('agentComposerSend')})).toBeTruthy();
  } finally {vi.useRealTimers();}
});

it('hides Stop while a dialog holds the composer even if the agent reports work',async()=>{
  mount({running:true,holdSend:true});
  await screen.findByRole('button',{name:t('agentComposerSend')});
  await waitFor(()=>expect(box()).toBeTruthy());
  expect(stopButton()).toBeNull();
});

it('moves the focus to the message box when the focused Stop goes away',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true});
  try {
    const {view,access,invoke}=mount({running:true});
    const stop=await screen.findByRole('button',{name:t('chatTerminalStop')});
    stop.focus();expect(document.activeElement).toBe(stop);
    view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={invoke} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage running={false}/>);
    await act(async()=>{await vi.advanceTimersByTimeAsync(700);});
    expect(stopButton()).toBeNull();
    expect(document.activeElement).toBe(box());
  } finally {vi.useRealTimers();}
});

it('refuses to send when the pane the agent runs in is not the terminal, and offers native reconnect with the reason',async()=>{
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged as EventListener);
  mount({proof:{kind:'tmux',paneId:'%9'}});
  expect(await screen.findByText(t('agentComposerWrongPane'))).toBeTruthy();
  expect(actions().map(action=>action.kind)).toEqual(['snapshot']);
  type('hello');fireEvent.click(within(await screen.findByRole('alert')).getByRole('button',{name:t('agentReceiptInputReconnect')}));
  await waitFor(()=>expect(actions().filter(a=>a.kind==='snapshot')).toHaveLength(2));
  expect(inputs()).toHaveLength(0);expect(staged).not.toHaveBeenCalled();expect(box().value).toBe('hello');
  window.removeEventListener('lazysh-prompt-draft',staged as EventListener);
});

it('keeps the explicit destination confirmation for a conversation no evidence ties to this terminal',async()=>{
  mount({proof:undefined,stage:false});
  expect(actions()).toEqual([]);
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));
  fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalConfirm')}));
  await screen.findByRole('button',{name:t('chatTerminalSend')});
  expect(actions().map(action=>action.kind)).toEqual(['snapshot','bind']);
  type('typed by hand');fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));
  await waitFor(()=>expect(inputs()).toHaveLength(1));
});

it('retains a native draft when the session takes no confirmed input',async()=>{
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged as EventListener);
  mount({labels:undefined,proof:undefined});
  expect(screen.getByText(t('agentViewStageOnly'))).toBeTruthy();
  type('stage me');fireEvent.keyDown(box(),{key:'Enter'});
  expect(staged).not.toHaveBeenCalled();expect(box().value).toBe('stage me');
  expect(sendButton().disabled).toBe(true);expect(invoke).not.toHaveBeenCalled();
  window.removeEventListener('lazysh-prompt-draft',staged as EventListener);
});

it('renders nothing for a conversation that can neither take input nor be staged',()=>{
  const {view}=mount({labels:undefined,proof:undefined,stage:false});expect(view.container.textContent).toBe('');
});

it('keeps an unsent draft for its conversation across the view being closed and opened again',async()=>{
  const first=mount();type('keep me');first.view.unmount();
  mount();expect(box().value).toBe('keep me');
  cleanup();mount({conversation:{...conversation,path:'/other.jsonl',report:{sessionId:'s2',agent:'Claude Code',paneId:'%3'}}});expect(box().value).toBe('');
});

it('shows the draft and attachments the terminal composer stored while the view was hidden, and an emptied one',async()=>{
  const stored=draftKey('host-a',conversation.agent,conversation.report.sessionId);
  const {view,access}=mount();type('typed here');
  const rerender=(shown:boolean)=>view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={bindProtectedInvoke(access)} shown={shown} labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage running/>);
  rerender(false);
  saveDraft(stored,{text:'typed in the terminal [File #1]',attachments:[{kind:'file',number:1,name:'a.txt',path:'/tmp/a.txt'}]});
  rerender(true);
  expect(box().value).toBe('typed in the terminal [File #1]');
  expect(screen.getByRole('list',{name:t('terminalComposerAttachments')}).textContent).toContain('a.txt');
  rerender(false);drafts.clearDraft(stored);rerender(true);
  expect(box().value).toBe('');
});

it('retains the draft and offers a reconnect, without resending, when delivery fails',async()=>{
  mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='input'?Promise.reject({kind:'tmux_chat_stale',message:'stale'}):tmuxChatReply(command,args));
  type('important');await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await screen.findByRole('alert');expect(box().value).toBe('important');
  expect(inputs()).toHaveLength(1);
  vi.mocked(invoke).mockImplementation(tmuxChatReply);
  // Retry binds again and sends the draft once, without another click on Send.
  await clickNoticeRetry();
  await waitFor(()=>expect(box().value).toBe(''));expect(inputs()).toHaveLength(2);expect(screen.queryByRole('alert')).toBeNull();
});

it('binds a guarded Herdr terminal only when it is the pane of the proven agent',async()=>{
  vi.mocked(invoke).mockImplementation(herdrChatReply);
  const herdr={kind:'herdr' as const,pane:herdrTarget.pane,terminal:herdrTarget.terminal};
  const {view,access}=mount({labels:{backend:'herdr',hostLabel:'host',terminalLabel:'work'},proof:herdr});
  await waitFor(()=>expect(actions().map(action=>action.kind)).toEqual(['status','prompt_stream_capability','prepare','confirm','capabilities','claude_settings_tabs_capability','claude_rewind_capability']));
  type('to herdr');await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  view.unmount();vi.mocked(invoke).mockClear();
  render(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={bindProtectedInvoke(access)} shown labels={{backend:'herdr',hostLabel:'host',terminalLabel:'work'}} proof={{...herdr,pane:'other'}} stage/>);
  expect(await screen.findByText(t('agentComposerWrongPane'))).toBeTruthy();
  expect(actions().map(action=>action.kind)).toEqual(['status','prompt_stream_capability','prepare']);
});

// Stock Herdr (0.9.3 to 0.9.5) has no `lazysh.guard` RPC: the guard status says unavailable and only Herdr's own agent commands exist.
const stockLabels={backend:'herdr' as const,hostLabel:'host',terminalLabel:'work'};
const stockHost={herdrSession:'owned',paneId:'w2E:pF',terminalId:'term-one'};
const stockConversation={agent:'claude' as const,path:'12345678-1234-4234-8234-123456789abc',herdr:stockHost};
const stockProof={kind:'herdr' as const,pane:stockHost.paneId,terminal:stockHost.terminalId};
const stockTarget={herdrSession:'owned',pane:'w2E:pF',terminal:'term-one',agent:'claude',agentSessionId:stockConversation.path};
function stockHerdr(input:(args:unknown)=>unknown=()=>null) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    if(command==='herdr_chat'){if((args as {action:{kind:string}}).action.kind==='status')return {kind:'status',available:false};throw {kind:'herdr_chat_unavailable',message:'no guard'};}
    if(command==='herdr_agent_input')return input(args);
    throw new Error(`unexpected ${command}`);
  });
}
const agentInputs=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='herdr_agent_input').map(([,args])=>args);
const mountStock=(props:Partial<Parameters<typeof AgentComposer>[0]>={})=>mount({conversation:stockConversation,labels:stockLabels,proof:stockProof,...props});
async function sendTyped(text:string) {
  type(text);await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
}
/** The notice shows Retry a render before the control behind it reports idle; a click on it while disabled is lost, so wait for it to be enabled. */
async function clickNoticeRetry() {
  const retry=()=>within(screen.getByRole('alert')).getByRole('button',{name:t('agentReceiptRetry')}) as HTMLButtonElement;
  await screen.findByRole('alert');
  await waitFor(()=>expect(retry().disabled).toBe(false));
  fireEvent.click(retry());
}

async function confirmStop() {
  const stop=await waitFor(()=>{
    const button=screen.getByRole<HTMLButtonElement>('button',{name:t('chatTerminalStop')});
    expect(button.disabled).toBe(false);
    return button;
  });
  fireEvent.click(stop);
  fireEvent.click(await screen.findByRole('button',{name:t('agentComposerStopConfirm')}));
}

it('sends on a stock Herdr host through its own agent input, with no guard and no error shown',async()=>{
  stockHerdr();mountStock();
  await sendTyped('Run the tests\nthen commit');
  await waitFor(()=>expect(box().value).toBe(''));
  expect(agentInputs()).toEqual([{sessionId:'ssh',target:stockTarget,input:{kind:'send',text:'Run the tests\nthen commit'}}]);
  expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='herdr_chat').map(([,args])=>(args as {action:{kind:string}}).action.kind)).toEqual(['status']);
  expect(screen.queryByRole('alert')).toBeNull();expect(screen.queryByText(t('chatHerdrUnavailable'))).toBeNull();expect(screen.queryByText(t('chatTerminalFallback'))).toBeNull();
  await confirmStop();
  await waitFor(()=>expect(agentInputs()).toHaveLength(2));
  expect(agentInputs()[1]).toMatchObject({input:{kind:'request_stop'}});
});

it('never targets the stock pane when the conversation does not belong to the proven pane',async()=>{
  stockHerdr();mountStock({proof:{...stockProof,terminal:'another-terminal'}});
  expect(within(await screen.findByRole('alert')).getByText(t('agentNoticeGuard'))).toBeTruthy();
  type('hello');expect(agentInputs()).toEqual([]);
});

// Keys of strings without parameters, so each reads the same through `t`.
type Plain=Parameters<typeof t>[0] & ('agentNoticeNotSentTitle'|'agentNoticeOfflineTitle'|'agentNoticeUnconfirmedTitle'|'agentNoticeBlocked'|'agentNoticeChanged'|'agentNoticeOffline'|'agentNoticeRejected'|'agentNoticeUnconfirmed'|'chatOpenTerminal'|'chatStage'|'agentReceiptRetry'|'agentReceiptInputReconnect');
type NoticeCase=readonly [name:string,rejection:{kind:string;message:string},title:Plain,reason:Plain,offered:readonly Plain[],absent:readonly Plain[]];
/** One failed send says one thing in one notice, keeps the draft, and offers exactly the actions that cannot send twice. */
async function expectOneNotice([,,title,reason,offered,absent]:NoticeCase,sends:()=>unknown[]) {
  await sendTyped('keep this');
  const alert=await screen.findByRole('alert');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(within(alert).getByText(t(title))).toBeTruthy();expect(within(alert).getByText(t(reason))).toBeTruthy();
  expect(within(alert).getAllByRole('button').map(button=>button.textContent || button.getAttribute('aria-label'))).toEqual([...offered.map(key=>t(key)),t('appDismiss')]);
  for(const key of absent)expect(within(alert).queryByRole('button',{name:t(key)})).toBeNull();
  expect(box().value).toBe('keep this');expect(sends()).toHaveLength(1);
  return alert;
}
it.each([
  ['the agent waits for an answer',{kind:'herdr_chat_blocked',message:'blocked'},'agentNoticeNotSentTitle','agentNoticeBlocked',['agentReceiptInputReconnect'],['agentReceiptRetry','chatOpenTerminal','chatStage']],
  ['the pane changed',{kind:'herdr_chat_stale',message:'changed'},'agentNoticeNotSentTitle','agentNoticeChanged',['agentReceiptRetry','agentReceiptInputReconnect'],['chatOpenTerminal','chatStage']],
  ['the host is not reachable',{kind:'disconnected',message:'Session closed'},'agentNoticeOfflineTitle','agentNoticeOffline',['agentReceiptRetry'],['chatOpenTerminal','chatStage']],
  ['Herdr refuses the message',{kind:'herdr_chat_rejected',message:'agent_prompt_failed: pty closed'},'agentNoticeNotSentTitle','agentNoticeRejected',['agentReceiptRetry'],['chatOpenTerminal','chatStage']],
  ['delivery cannot be confirmed',{kind:'herdr_chat_uncertain',message:'unknown'},'agentNoticeUnconfirmedTitle','agentNoticeUnconfirmed',['agentReceiptInputReconnect'],['agentReceiptRetry','chatOpenTerminal','chatStage']],
] as const satisfies readonly NoticeCase[])('says one thing in one notice when %s, keeps the draft and never offers a blind resend',async(...row)=>{
  const [,rejection]=row;
  stockHerdr(()=>{throw rejection;});const open=vi.fn();mountStock({onOpenTerminal:open});
  const alert=await expectOneNotice(row,agentInputs);
  // The two long paragraphs of the old error area are gone.
  expect(screen.queryByText(t('chatTerminalFallback'))).toBeNull();
  if(rejection.kind==='herdr_chat_uncertain'){expect(alert.querySelector('details')?.textContent).toContain(t('agentNoticeUnconfirmedDetail'));fireEvent.click(within(alert).getByRole('button',{name:t('agentReceiptInputReconnect')}));await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());expect(open).not.toHaveBeenCalled();expect(agentInputs()).toHaveLength(1);expect(box().value).toBe('keep this');expect(sendButton().disabled).toBe(true);}
  if(rejection.kind==='herdr_chat_rejected'){
    expect(within(alert).getByText(t('agentNoticeDetails'))).toBeTruthy();expect(within(alert).getByText(rejection.message)).toBeTruthy();
  }
});

it('preserves a prompt edited before retrying a definite refusal',async()=>{
  let refused=true;
  stockHerdr(()=>{if(refused)throw {kind:'disconnected',message:'Session closed'};return null;});
  mountStock();
  await sendTyped('original draft');
  const notice=await screen.findByRole('alert');
  expect(within(notice).getByRole('button',{name:t('agentReceiptRetry')})).toBeTruthy();

  type('revised before Retry');
  expect(within(notice).queryByRole('button',{name:t('agentReceiptRetry')})).toBeNull();
  expect(box().value).toBe('revised before Retry');
  expect(agentInputs()).toHaveLength(1);

  refused=false;
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(agentInputs()).toHaveLength(2));
  expect(agentInputs()[1]).toMatchObject({input:{kind:'send',text:'revised before Retry'}});
});

it('retries a refused stock send once on request, then clears the notice and the draft',async()=>{
  let fail=true;stockHerdr(()=>{if(fail)throw {kind:'disconnected',message:'Session closed'};return null;});
  mountStock();await sendTyped('second chance');
  await screen.findByRole('alert');fail=false;
  await clickNoticeRetry();
  await waitFor(()=>expect(agentInputs()).toHaveLength(2));
  await waitFor(()=>expect(box().value).toBe(''));expect(screen.queryByRole('alert')).toBeNull();
  expect((agentInputs()[1] as {input:{text:string}}).input.text).toBe('second chance');
});

it('keeps an edited draft unsent when a pending Retry finishes reconnecting',async()=>{
  let refused=true;
  stockHerdr(()=>{if(refused)throw {kind:'disconnected',message:'Session closed'};return null;});
  mountStock();await sendTyped('original draft');
  await screen.findByRole('alert');
  refused=false;
  let release:()=>void=()=>{};
  const recheck=new Promise(resolve=>{release=()=>resolve({kind:'status',available:false});});
  const reply=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>
    command==='herdr_chat' && (args as {action:{kind:string}}).action.kind==='status' ? recheck : reply(command,args,options));

  await clickNoticeRetry();
  await waitFor(()=>expect(actions().filter(action=>action.kind==='status')).toHaveLength(2));
  type('edited during reconnect');
  await act(async()=>release());
  expect(agentInputs()).toHaveLength(1);
  expect(box().value).toBe('edited during reconnect');
  expect(screen.getByText(t('agentReceiptNotSent'))).toBeTruthy();

  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(agentInputs()).toHaveLength(2));
  expect(agentInputs()[1]).toMatchObject({input:{kind:'send',text:'edited during reconnect'}});
});

it('dismisses the notice without losing the draft, and the receipt line takes over',async()=>{
  stockHerdr(()=>{throw {kind:'herdr_chat_blocked',message:'blocked'};});mountStock();
  await sendTyped('still here');
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button',{name:t('appDismiss')}));
  expect(screen.queryByRole('alert')).toBeNull();expect(box().value).toBe('still here');
  expect(screen.getByText(t('agentReceiptNotSent'))).toBeTruthy();
});

it('explains a terminal that takes no guarded input in one notice with native reconnect',async()=>{
  vi.mocked(invoke).mockImplementation(async(command,args)=>{if((args as {action:{kind:string}}).action.kind==='status')return {kind:'status',available:false};throw new Error(command);});
  const open=vi.fn();mountStock({conversation:{agent:'claude',path:stockConversation.path},onOpenTerminal:open});
  const alert=await screen.findByRole('alert');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(within(alert).getByText(t('agentNoticeGuard'))).toBeTruthy();
  expect(within(alert).getByRole('button',{name:t('agentReceiptInputReconnect')})).toBeTruthy();expect(within(alert).queryByRole('button',{name:t('chatOpenTerminal')})).toBeNull();
  expect(screen.queryByText(t('chatHerdrUnavailable'))).toBeNull();expect(screen.queryByText(t('chatTerminalFallback'))).toBeNull();
  expect(screen.queryByRole('button',{name:'Reconnect to the terminal'})).toBeNull();
});

// Zellij has no guard and no destination to confirm: the host writes to the pane the agent's report names.
const zellijLabels={backend:'zellij' as const,hostLabel:'host',terminalLabel:'work'};
const zellijProof={kind:'zellij' as const,session:'work',pane:7};
const zellijTarget={zellijSession:'work',pane:7,agent:'claude'};
const zellijInputs=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='zellij_agent_input').map(([,args])=>args);
function zellij(input:(args:unknown)=>unknown=()=>null) {
  vi.mocked(invoke).mockImplementation(async(command,args)=>{if(command==='zellij_agent_input')return input(args);throw new Error(`unexpected ${command}`);});
}
const mountZellij=(props:Partial<Parameters<typeof AgentComposer>[0]>={})=>mount({labels:zellijLabels,proof:zellijProof,...props});

it.each(['zellij','herdr'] as const)('empties Gemini CLI’s box before sending an edited prompt to a %s pane',async backend=>{
  const pane=paneScreen(dialogScreen('gemini-0.72.0-input-typed')),sent:unknown[]=[];
  const press=(args:unknown)=>{
    sent.push(args);
    if((args as {input:{kind:string}}).input.kind==='clear_input')pane.show(dialogScreen('gemini-0.72.0-input-placeholder'));
    return null;
  };
  const gemini={...mirrorOf(`/mirror/gemini-${backend}.jsonl`),agent:'gemini' as const};
  if(backend==='zellij'){zellij(press);mountZellij({screen:pane.source,conversation:gemini});}
  else{stockHerdr(press);mountStock({screen:pane.source,conversation:{...gemini,report:{...gemini.report,sessionId:stockConversation.path},herdr:stockHost}});}
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  await sendTyped('hello world');
  const target=backend==='zellij'?{...zellijTarget,agent:'gemini'}:{...stockTarget,agent:'gemini'};
  await waitFor(()=>expect(sent).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'send',text:'hello world'}].map(input=>({sessionId:'ssh',target,input}))));
});

it('sends to a Zellij pane through its own agent input with nothing to confirm, and stops it the same way',async()=>{
  zellij();mountZellij();
  expect(screen.queryByRole('button',{name:t('chatTerminalChoose')})).toBeNull();
  await sendTyped('Run the tests\nthen commit');
  await waitFor(()=>expect(box().value).toBe(''));
  expect(zellijInputs()).toEqual([{sessionId:'ssh',target:zellijTarget,input:{kind:'send',text:'Run the tests\nthen commit'}}]);
  expect(vi.mocked(invoke).mock.calls.map(([command])=>command)).toEqual(['zellij_agent_input']);
  expect(screen.queryByRole('alert')).toBeNull();
  await confirmStop();
  await waitFor(()=>expect(zellijInputs()).toHaveLength(2));
  expect(zellijInputs()[1]).toMatchObject({target:zellijTarget,input:{kind:'request_stop'}});
});

// Neither host has a staged write, so a longer draft is never split, sent or handed to the terminal (#4603).
it.each([
  ['Zellij',()=>{zellij();mountZellij({onOpenTerminal:vi.fn()});return zellijInputs;}],
  ['stock Herdr',()=>{stockHerdr();mountStock({onOpenTerminal:vi.fn()});return agentInputs;}],
])('keeps a %s draft over the 4 KiB its host can type, whole and unsent, and says so',async(_host,start)=>{
  const sends=start();
  await waitFor(()=>expect(box().disabled).toBe(false));
  for(const draft of ['x'.repeat(4097),'héllo wörld\n'.repeat(80_000)]){
    type(draft);
    expect(await screen.findByText(t('agentComposerTooLong',{limit:'4,096'}))).toBeTruthy();
    expect(sendButton().disabled).toBe(true);expect(box().value).toBe(draft);expect(sends()).toEqual([]);
    expect(screen.queryByRole('button',{name:t('chatOpenTerminal')})).toBeNull();
  }
});

it.each([
  ['the pane no longer runs the agent',{kind:'zellij_chat_stale',message:'The Zellij pane no longer runs this agent'},'agentNoticeNotSentTitle','agentNoticeChanged',['agentReceiptRetry','agentReceiptInputReconnect'],['chatOpenTerminal','chatStage']],
  ['Zellij refuses the first write',{kind:'zellij_chat_rejected',message:'zellij: no such pane'},'agentNoticeNotSentTitle','agentNoticeRejected',['agentReceiptRetry'],['chatOpenTerminal','chatStage']],
  ['the host is not reachable',{kind:'disconnected',message:'Session closed'},'agentNoticeOfflineTitle','agentNoticeOffline',['agentReceiptRetry'],['chatOpenTerminal','chatStage']],
  ['Enter is not confirmed after the text was typed',{kind:'zellij_chat_uncertain',message:'unknown'},'agentNoticeUnconfirmedTitle','agentNoticeUnconfirmed',['agentReceiptInputReconnect'],['agentReceiptRetry','chatOpenTerminal','chatStage']],
] as const satisfies readonly NoticeCase[])('says one thing, keeps the draft and never resends blindly when %s on Zellij',async(...row)=>{
  zellij(()=>{throw row[1];});mountZellij({onOpenTerminal:vi.fn()});
  await expectOneNotice(row,zellijInputs);
});

it('offers no Zellij send without a proof of the pane, retains the draft',async()=>{
  zellij();mountZellij({proof:undefined});
  type('hello');expect(sendButton().disabled).toBe(true);expect(box().value).toBe('hello');
  expect(zellijInputs()).toEqual([]);
});

it('does not hold a binding while the view is hidden',async()=>{
  const {view,access}=mount({shown:false});
  expect(invoke).not.toHaveBeenCalled();
  view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={bindProtectedInvoke(access)} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:tmuxChatTarget.paneId}} stage/>);
  await waitFor(()=>expect(actions().map(action=>action.kind)).toEqual(['snapshot','bind']));
  expect(tmuxChatSnapshot.destination.paneId).toBe('%3');expect(tmuxChatBound.nextOperation).toBe(1);
  await act(async()=>{view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={bindProtectedInvoke(access)} shown={false} labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage/>);});
  expect(actions().at(-1)).toEqual({kind:'release',receipt:tmuxChatReceipt});
});

async function bound(props:Partial<Parameters<typeof AgentComposer>[0]>={}) {
  const view=mount(props);await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  await waitFor(()=>expect(screen.queryByText(t('chatTerminalPending'))).toBeNull());
  return view;
}
const props=()=>({sessionId:'ssh',hostId:'host-a',conversation,access:captureAccess(),invoke:bindProtectedInvoke(captureAccess()),shown:true,labels:tmuxLabels,proof:{kind:'tmux' as const,paneId:'%3'},stage:true});

it('settles the receipt from the conversation: Submitted, then nothing once the message appears, and an older identical prompt does not count',async()=>{
  const {view,access}=await bound({prompts:['Run it']});
  type('Run it');await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(screen.getByText(t('agentReceiptSubmitted'))).toBeTruthy();
  const rerender=(prompts:string[])=>view.rerender(<AgentComposer {...props()} access={access} invoke={bindProtectedInvoke(access)} prompts={prompts}/>);
  rerender(['Run it']);expect(screen.getByText(t('agentReceiptSubmitted'))).toBeTruthy();
  rerender(['Run it','Run it']);expect(screen.queryByText(t('agentReceiptSubmitted'))).toBeNull();expect(document.querySelector('.agent-composer-receipt')).toBeNull();
});

it.each(['/status','Explain the status'])('after %s, a shown and closed status card leaves a receipt only for a prompt',async sent=>{
  const codex={...conversation,agent:'codex' as const},card=paneScreen(['›']);
  const view=<><AgentComposer {...props()} conversation={codex}/><AgentPickerDock sessionId="ssh" shown terminal={card.source} agent="Codex" answerable guard={async()=>true}/></>;
  render(view);await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  await sendTyped(sent);await screen.findByText(t('agentReceiptSubmitted'));
  act(()=>card.show(dialogScreen('codex-0.175.0-status-overview')));
  await screen.findByText(t('agentCodexStatus'));
  act(()=>card.show(['›']));
  await waitFor(()=>expect(screen.queryByText(t('agentCodexStatus'))).toBeNull());
  expect(!!document.querySelector('.agent-composer-receipt')).toBe(sent!=='/status');
});

it('types nothing into an open dialog: Send, Enter and Retry hold while the agent waits for an answer, and the draft is kept',async()=>{
  const {view,access}=await bound({holdSend:true});
  type('no, use the trash instead');
  expect(screen.getByText(t('agentComposerAnswerFirst'))).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  fireEvent.keyDown(box(),{key:'Enter'});fireEvent.click(sendButton());
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});
  expect(inputs()).toEqual([]);expect(box().value).toBe('no, use the trash instead');
  // Answered: the same draft goes out once.
  view.rerender(<AgentComposer {...props()} access={access} invoke={bindProtectedInvoke(access)} holdSend={false}/>);
  expect(screen.queryByText(t('agentComposerAnswerFirst'))).toBeNull();
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {text:string}).text).toBe('no, use the trash instead');
});

it('stops claiming progress when the message never shows up',async()=>{
  await bound();type('Lost?');
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());await waitFor(()=>expect(inputs()).toHaveLength(1));
  const start=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>start+9000);
  expect(await screen.findByText(t('agentReceiptUnconfirmed'),{},{timeout:3000})).toBeTruthy();
  expect(screen.queryByRole('button',{name:t('agentReceiptRetry')})).toBeNull();
});

it('shows Not sent with Retry when nothing was written, and Retry sends once; an uncertain delivery has no Retry',async()=>{
  await bound();
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='input'?Promise.reject({kind:'tmux_chat_stale',message:'stale'}):tmuxChatReply(command,args));
  type('Important');await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  expect(within(await screen.findByRole('alert')).getByText(t('agentNoticeNotSentTitle'))).toBeTruthy();
  // One notice speaks for the failed send; the receipt line stays out of its way until the notice is dismissed.
  expect(screen.queryByText(t('agentReceiptNotSent'))).toBeNull();
  vi.mocked(invoke).mockImplementation(tmuxChatReply);
  await clickNoticeRetry();
  await waitFor(()=>expect(inputs()).toHaveLength(2));
  expect((inputs()[1].input as {text:string}).text).toBe('Important');
  await waitFor(()=>expect(box().value).toBe(''));
  cleanup();
  await bound();
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='input'?Promise.reject({message:'connection lost'}):tmuxChatReply(command,args));
  type('Maybe');await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  expect(within(await screen.findByRole('alert')).getByText(t('agentNoticeUnconfirmedTitle'))).toBeTruthy();
  expect(screen.queryByRole('button',{name:t('agentReceiptRetry')})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:t('appDismiss')}));
  expect(screen.getByText(t('agentReceiptUncertain'))).toBeTruthy();expect(box().value).toBe('Maybe');
// Two full send cycles in one case: a loaded CI machine needs more than the default five seconds.
},20000);

it('reconnects a refused guarded input without sending the edited draft',async()=>{
  await bound();
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='input'?Promise.reject({kind:'tmux_chat_stale',message:'stale'}):tmuxChatReply(command,args));
  await sendTyped('original prompt');
  const notice=await screen.findByRole('alert');
  type('edited guarded draft');
  expect(within(notice).queryByRole('button',{name:t('agentReceiptRetry')})).toBeNull();

  vi.mocked(invoke).mockImplementation(tmuxChatReply);
  fireEvent.click(within(notice).getByRole('button',{name:t('agentReceiptInputReconnect')}));
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  expect(inputs()).toHaveLength(1);
  expect(box().value).toBe('edited guarded draft');

  fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(2));
  expect(inputs()[1].input).toMatchObject({kind:'send',text:'edited guarded draft'});
});

it('recalls earlier prompts with Up and Down only from an empty or untouched recalled draft',async()=>{
  await bound();
  for(const text of ['first prompt','second prompt']) {
    type(text);await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
    await waitFor(()=>expect(box().value).toBe(''));
  }
  fireEvent.keyDown(box(),{key:'ArrowUp'});expect(box().value).toBe('second prompt');
  fireEvent.keyDown(box(),{key:'ArrowUp'});expect(box().value).toBe('first prompt');
  fireEvent.keyDown(box(),{key:'ArrowDown'});expect(box().value).toBe('second prompt');
  type('second prompt edited');fireEvent.keyDown(box(),{key:'ArrowUp'});expect(box().value).toBe('second prompt edited');
});

it('browses earlier prompts from the touch strip: transcript prompts, newest first, a pick fills the field without sending, and Older and Newer give the draft back',async()=>{
  await bound({sessionId:'history-strip',prompts:['from the terminal','older one','newest one']});
  const chip=(name:string)=>screen.getByRole('button',{name:new RegExp(name)});
  fireEvent.click(chip(t('agentComposerChipHistory')));
  const list=screen.getByRole('listbox',{name:t('agentComposerHistoryList')});
  expect(within(list).getAllByRole('option').map(option=>option.textContent)).toEqual(['newest one','older one','from the terminal']);
  fireEvent.click(within(list).getByRole('button',{name:'older one'}));
  expect(box().value).toBe('older one');expect(screen.queryByRole('listbox')).toBeNull();expect(inputs()).toHaveLength(0);
  type('my draft');
  fireEvent.click(chip(t('agentComposerHistoryOlder')));expect(box().value).toBe('newest one');
  fireEvent.click(chip(t('agentComposerHistoryOlder')));expect(box().value).toBe('older one');
  fireEvent.click(chip(t('agentComposerHistoryNewer')));expect(box().value).toBe('newest one');
  fireEvent.click(chip(t('agentComposerHistoryNewer')));expect(box().value).toBe('my draft');
  expect((chip(t('agentComposerHistoryNewer')) as HTMLButtonElement).disabled).toBe(true);
  expect(inputs()).toHaveLength(0);
});

it('offers no history chips while there is nothing to recall',async()=>{
  await bound({sessionId:'history-none'});
  expect(screen.queryByRole('button',{name:new RegExp(t('agentComposerChipHistory'))})).toBeNull();
});

it('filters slash commands as you type, inserts the picked one without sending, and says when it opens a terminal dialog',async()=>{
  await bound();
  type('/mod');
  const list=screen.getByRole('listbox',{name:t('agentComposerCommands')});
  expect(within(list).getAllByRole('option').map(option=>option.textContent)).toEqual(['/model'+t('agentComposerOpensPicker')]);
  fireEvent.keyDown(box(),{key:'Enter'});
  expect(box().value).toBe('/model ');
  expect(inputs()).toHaveLength(0);
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByText(t('agentComposerPickerNote',{command:'/model'}))).toBeTruthy();
  fireEvent.keyDown(box(),{key:'Enter'});
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {text:string}).text).toBe('/model ');
});

it('adds the session\'s skills and the .claude folder commands to the slash menu with their kind, and picking one sends nothing',async()=>{
  await bound({cwd:'/work/app',roster:{skills:['ponytail:review','bad name']}});
  const reply=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='host_home'?Promise.resolve('/home/owner'):command==='list_directory'
    ?((args as {path:string}).path==='/work/app/.claude/commands'?Promise.resolve([{name:'ship.md',isDir:false,size:1}]):Promise.reject(new Error('gone'))):reply(command,args,options));
  type('/rev');
  const list=screen.getByRole('listbox',{name:t('agentComposerCommands')});
  expect(within(list).getAllByRole('option').map(option=>option.textContent)).toEqual(['/review','/ponytail:review'+t('agentComposerKindSkill')]);
  type('/shi');
  expect(await within(await screen.findByRole('listbox')).findByRole('button',{name:/\/ship/})).toBeTruthy();
  expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option=>option.textContent)).toEqual(['/ship'+t('agentComposerKindCommand')]);
  fireEvent.keyDown(box(),{key:'Enter'});
  expect(box().value).toBe('/ship ');
  expect(inputs()).toHaveLength(0);
  type('/bad');expect(screen.queryByRole('listbox')).toBeNull();
});

it('offers no skills for another agent',async()=>{
  await bound({conversation:{agent:'codex',path:'/home/owner/.codex/s.jsonl',report:{sessionId:'c1',agent:'Codex',paneId:'%3'}},roster:{skills:['ponytail:review']}});
  type('/ponytail');expect(screen.queryByRole('listbox')).toBeNull();
});

it('walks the palette with the arrows, closes it with Escape and picks with a tap',async()=>{
  await bound();
  type('/co');
  fireEvent.keyDown(box(),{key:'ArrowDown'});
  expect(screen.getAllByRole('option').filter(option=>option.getAttribute('aria-selected')==='true').map(option=>option.textContent)).toEqual(['/context']);
  fireEvent.keyDown(box(),{key:'Escape'});expect(screen.queryByRole('listbox')).toBeNull();
  type('/com');fireEvent.click(within(screen.getByRole('listbox')).getByRole('button',{name:/\/compact/}));
  expect(box().value).toBe('/compact ');
});

it('names the prompt mode a leading ! or # selects and sends the text byte-exact',async()=>{
  await bound();
  type('!ls -la');expect(screen.getByText(t('agentModeBash'))).toBeTruthy();
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {text:string}).text).toBe('!ls -la');
  type('#remember me');expect(screen.getByText(t('agentModeMemory'))).toBeTruthy();
  type('plain');expect(screen.queryByText(t('agentModeMemory'))).toBeNull();
});

const listing=(entries:{name:string;isDir:boolean;size:number}[])=>{
  const reply=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='list_directory'?Promise.resolve(entries):reply(command,args,options));
};
const listed=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='list_directory').map(([,args])=>(args as {path:string}).path);
const entries=[{name:'src',isDir:true,size:0},{name:'README.md',isDir:false,size:10},{name:'.env',isDir:false,size:1}];

it('completes @ mentions from the agent folder: lists it, filters as you type, inserts a file and goes one level into a folder',async()=>{
  await bound({cwd:'/work/app'});listing(entries);
  fireEvent.change(box(),{target:{value:'see @',selectionStart:5}});
  const list=await screen.findByRole('listbox',{name:t('agentComposerFiles')});
  expect(listed()).toEqual(['/work/app']);
  expect(within(list).getAllByRole('option').map(option=>option.textContent)).toEqual(['src/','README.md']);
  fireEvent.change(box(),{target:{value:'see @re',selectionStart:7}});
  expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option=>option.textContent)).toEqual(['README.md']);
  fireEvent.keyDown(box(),{key:'Enter'});
  expect(box().value).toBe('see @README.md ');
  expect(inputs()).toHaveLength(0);
  fireEvent.change(box(),{target:{value:'@s',selectionStart:2}});
  fireEvent.click(within(await screen.findByRole('listbox')).getByRole('button',{name:'src/'}));
  expect(box().value).toBe('@src/');
  await waitFor(()=>expect(listed()).toEqual(['/work/app','/work/app/src']));
});

it('never lists outside the agent folder and offers nothing without one or after a failed listing',async()=>{
  await bound({cwd:'/work/app'});listing(entries);
  for(const value of ['@../','@src/../','@/etc/'])fireEvent.change(box(),{target:{value,selectionStart:value.length}});
  await new Promise(resolve=>setTimeout(resolve,250));
  expect(listed()).toEqual([]);expect(screen.queryByRole('listbox')).toBeNull();
  cleanup();vi.mocked(invoke).mockClear();
  await bound();listing(entries);
  fireEvent.change(box(),{target:{value:'@',selectionStart:1}});
  await new Promise(resolve=>setTimeout(resolve,250));
  expect(listed()).toEqual([]);expect(screen.queryByRole('listbox')).toBeNull();
});

it('offers nothing after a failed listing',async()=>{
  await bound({cwd:'/work/app'});
  const reply=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='list_directory'?Promise.reject(new Error('denied')):reply(command,args,options));
  fireEvent.change(box(),{target:{value:'with @',selectionStart:6}});
  await waitFor(()=>expect(listed()).toHaveLength(1));
  expect(screen.queryByRole('listbox')).toBeNull();
});

const uploaded=(name:string)=>`/tmp/lazysh-9f2c/${name}`;
/** Pasted and dropped files upload through the host's attachment path; this host stores each one under /tmp by its name. */
function uploads(hold?:{release?:()=>void}) {
  const reply=vi.mocked(invoke).getMockImplementation()!,sent:string[]=[];
  vi.mocked(invoke).mockImplementation((command,args,options)=>{
    const call=args as {path?:string};
    if(command==='upload_reserve')return Promise.resolve({uploadId:'4d1c9ace-94cf-4588-8775-3888061a05bd'});
    if(command==='upload_cancel')return Promise.resolve({outcome:'unknown_or_settled'});
    if(command==='upload_file'){sent.push(call.path!);return hold?new Promise(resolve=>{hold.release=()=>resolve({path:uploaded(call.path!)});}):Promise.resolve({path:uploaded(call.path!)});}
    return reply(command,args,options);
  });
  return sent;
}
const png=(name='shot.png')=>attachmentFile(attachmentPngHeader(),name,'image/png');
/** Drafts outlive a remount by design, so each case follows its own conversation. */
let followed=0;
const own=()=>({conversation:{...conversation,path:`/home/owner/.claude/projects/work/own-${++followed}.jsonl`,report:{...conversation.report,sessionId:`own-${followed}`}}});
const chips=()=>screen.queryAllByRole('listitem').map(item=>item.textContent);

it('pastes an image into the draft as a numbered token and delivers the uploaded path once on send',async()=>{
  await bound(own());const sent=uploads();
  type('compare');
  fireEvent.paste(box(),{clipboardData:{files:[png('before.png')]}});
  await waitFor(()=>expect(box().value).toBe('compare [Image #1] '));
  fireEvent.paste(box(),{clipboardData:{files:[attachmentFile(undefined,'notes.txt','text/plain')]}});
  await waitFor(()=>expect(box().value).toBe('compare [Image #1] [File #2] '));
  expect(sent).toEqual(['before.png','notes.txt']);
  expect(chips().map(text=>text?.replace(/\s+/g,' '))).toEqual(['[Image #1] before.png','[File #2] notes.txt']);
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {text:string}).text).toBe(`compare '${uploaded('before.png')}' '${uploaded('notes.txt')}' `);
  await waitFor(()=>expect(box().value).toBe(''));expect(chips()).toEqual([]);
  // The next draft numbers its files from one again.
  fireEvent.paste(box(),{clipboardData:{files:[png('again.png')]}});
  await waitFor(()=>expect(box().value).toBe('[Image #1] '));
});

it('retries a refused attachment prompt without replacing the visible token',async()=>{
  let refused=true;
  let accept:()=>void=()=>{};
  const acknowledgment=new Promise<void>(resolve=>{accept=resolve;});
  stockHerdr(()=>{
    if(refused)throw {kind:'disconnected',message:'Session closed'};
    return acknowledgment;
  });
  mountStock();const sent=uploads();
  fireEvent.paste(box(),{clipboardData:{files:[png()]}});
  const token='[Image #1]';
  await waitFor(()=>expect(box().value.trim()).toBe(token));
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await screen.findByRole('alert');
  refused=false;
  await clickNoticeRetry();
  expect(box().value.trim()).toBe(token);
  expect(chips()).toHaveLength(1);
  await waitFor(()=>expect(agentInputs()).toHaveLength(2));
  expect(agentInputs()[1]).toEqual(agentInputs()[0]);
  expect(sent).toEqual(['shot.png']);
  await act(async()=>accept());
  await waitFor(()=>expect(box().value).toBe(''));
});

it('adds selected files directly to the prompt and opens no panel above the field',async()=>{
  await bound(own());const sent=uploads();
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  const picker=screen.getByLabelText(t('attachmentChooseLabel'));
  expect(screen.queryByText(t('attachmentUpload'))).toBeNull();
  fireEvent.change(picker,{target:{files:[png('one.png'),attachmentFile(undefined,'notes.txt','text/plain')]}});
  await waitFor(()=>expect(box().value).toBe('[Image #1] [File #2] '));
  expect(sent).toEqual(['one.png','notes.txt']);
});

it('opens the paperclip as a keyboard-reachable menu that closes on Escape, Tab, a press outside or a choice and hands focus back',async()=>{
  await bound(own());
  const clip=screen.getByRole('button',{name:t('chatAddAttachment')});
  expect(clip.getAttribute('aria-haspopup')).toBe('menu');expect(clip.getAttribute('aria-expanded')).toBe('false');
  const open=()=>{fireEvent.click(clip);return screen.getByRole('menu',{name:t('chatAddAttachment')});};
  let menu=open();
  expect(clip.getAttribute('aria-expanded')).toBe('true');
  const rows=()=>within(menu).getAllByRole('menuitem') as HTMLButtonElement[];
  expect(rows().map(row=>row.textContent)).toEqual([t('attachmentChoose'),t('attachmentPhoto'),t('attachmentPaste'),t('attachmentOptions')]);
  await waitFor(()=>expect(document.activeElement).toBe(rows()[0]));
  fireEvent.keyDown(rows()[0],{key:'ArrowDown'});expect(document.activeElement).toBe(rows()[1]);
  fireEvent.keyDown(rows()[1],{key:'End'});expect(document.activeElement).toBe(rows()[3]);
  fireEvent.keyDown(rows()[3],{key:'ArrowDown'});expect(document.activeElement).toBe(rows()[0]);
  fireEvent.keyDown(rows()[0],{key:'ArrowUp'});expect(document.activeElement).toBe(rows()[3]);
  fireEvent.keyDown(rows()[3],{key:'Home'});expect(document.activeElement).toBe(rows()[0]);
  for(const close of [()=>fireEvent.keyDown(document.activeElement!,{key:'Escape'}),()=>fireEvent.keyDown(document.activeElement!,{key:'Tab'})]){
    close();expect(screen.queryByRole('menu')).toBeNull();expect(document.activeElement).toBe(clip);expect(clip.getAttribute('aria-expanded')).toBe('false');menu=open();
  }
  fireEvent.pointerDown(box());expect(screen.queryByRole('menu')).toBeNull();
  menu=open();fireEvent.wheel(box());expect(screen.queryByRole('menu')).toBeNull();
  menu=open();fireEvent.click(clip);expect(screen.queryByRole('menu')).toBeNull();
});

it('runs the chosen paperclip row once and closes the menu: a file or photo picker, or the upload options',async()=>{
  await bound(own());const picked:string[]=[];
  vi.spyOn(HTMLInputElement.prototype,'click').mockImplementation(function(this:HTMLInputElement){picked.push(this.getAttribute('aria-label')!);});
  const clip=screen.getByRole('button',{name:t('chatAddAttachment')});
  fireEvent.click(clip);fireEvent.click(screen.getByRole('menuitem',{name:t('attachmentChoose')}));
  expect(screen.queryByRole('menu')).toBeNull();expect(document.activeElement).toBe(clip);
  fireEvent.click(clip);fireEvent.click(screen.getByRole('menuitem',{name:t('attachmentPhoto')}));
  expect(picked).toEqual([t('attachmentChooseLabel'),t('attachmentPhotoLabel')]);
  fireEvent.click(clip);fireEvent.click(screen.getByRole('menuitem',{name:t('attachmentOptions')}));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('group',{name:t('attachmentOptions')})).toBeTruthy();
  expect(clip.getAttribute('aria-label')).toBe(t('chatCloseAttachment'));
  fireEvent.click(clip);expect(screen.queryByRole('group',{name:t('attachmentOptions')})).toBeNull();
});

it('adds the edited upload prompt to the native draft without staging terminal input',async()=>{
  await bound(own());const sent=uploads();
  type('Keep the existing draft');
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  fireEvent.click(screen.getByRole('menuitem',{name:t('attachmentOptions')}));
  const options=within(screen.getByRole('group',{name:t('attachmentOptions')}));
  fireEvent.change(options.getByLabelText(t('attachmentChooseLabel')),{target:{files:[attachmentFile(undefined,'notes.txt','text/plain')]}});
  fireEvent.click(await options.findByRole('button',{name:t('attachmentUpload')}));
  await options.findByLabelText(t('attachmentHostPath'));
  fireEvent.click(options.getByText(t('attachmentOtherActions')));
  expect(options.queryByRole('button',{name:t('attachmentStage')})).toBeNull();
  const prompt=`Review ${uploaded('notes.txt')} carefully.
Then summarize.`;
  fireEvent.change(options.getByLabelText(t('attachmentPrompt')),{target:{value:prompt}});
  const dispatch=vi.spyOn(window,'dispatchEvent');
  fireEvent.click(options.getByRole('button',{name:'Add prompt to draft'}));
  expect(box().value).toBe(`Keep the existing draft
${prompt}`);
  expect(document.activeElement).toBe(box());
  expect(sent).toEqual(['notes.txt']);
  expect(inputs()).toEqual([]);
  expect(dispatch.mock.calls.some(([event])=>event.type==='lazysh-prompt-draft')).toBe(false);
});

it('waits for IME composition to commit before inserting an uploaded file',async()=>{
  await bound(own());const hold:{release?:()=>void}={};uploads(hold);
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  fireEvent.change(screen.getByLabelText(t('attachmentChooseLabel')),{target:{files:[png()]}});
  await waitFor(()=>expect(hold.release).toBeDefined());
  fireEvent.compositionStart(box());type('入力');
  act(()=>hold.release!());
  await waitFor(()=>expect(screen.queryByText(t('attachmentUploading'))).toBeNull());
  expect(box().value).toBe('入力');expect(chips()).toEqual([]);
  fireEvent.compositionEnd(box());
  await waitFor(()=>expect(box().value).toBe('入力 [Image #1] '));
  expect(chips()).toHaveLength(1);
});

it('shows upload failures and leaves the draft unchanged',async()=>{
  await bound(own());const previous=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>command==='upload_reserve' ? Promise.reject(new Error('Upload failed')) : previous(command,args,options));
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  fireEvent.change(screen.getByLabelText(t('attachmentChooseLabel')),{target:{files:[png()]}});
  expect((await screen.findByRole('alert')).textContent).toContain('Upload failed');
  expect(box().value).toBe('');expect(chips()).toEqual([]);
});

async function releaseWithoutAttachment(hold:{release?:()=>void}) {
  act(()=>hold.release!());
  await waitFor(()=>expect(screen.queryByText(t('attachmentUploading'))).toBeNull());
  expect(box().value).toBe('');expect(chips()).toEqual([]);
}

it('does not attach a delayed file to a different conversation',async()=>{
  const first=own(),second=own();const {view,access}=mount(first);await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  const hold:{release?:()=>void}={};uploads(hold);
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  fireEvent.change(screen.getByLabelText(t('attachmentChooseLabel')),{target:{files:[png()]}});
  await waitFor(()=>expect(hold.release).toBeDefined());
  view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={second.conversation} access={access} invoke={bindProtectedInvoke(access)} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage/>);
  await releaseWithoutAttachment(hold);
});

it('cancels a pending selected-file upload without adding it to the draft',async()=>{
  await bound(own());const hold:{release?:()=>void}={};uploads(hold);
  fireEvent.click(screen.getByRole('button',{name:t('chatAddAttachment')}));
  fireEvent.change(screen.getByLabelText(t('attachmentChooseLabel')),{target:{files:[png()]}});
  expect(await screen.findByText(t('attachmentUploading'))).toBeTruthy();
  await waitFor(()=>expect(hold.release).toBeDefined());
  fireEvent.click(screen.getByRole('button',{name:t('attachmentCancel')}));
  await releaseWithoutAttachment(hold);
});

it('does not send while a file uploads, and a text paste stays an ordinary paste',async()=>{
  await bound(own());const hold:{release?:()=>void}={};uploads(hold);
  type('look');
  expect(fireEvent.paste(box(),{clipboardData:{files:[]}})).toBe(true);
  fireEvent.drop(screen.getByRole('region',{name:t('agentComposerTitle')}),{dataTransfer:{types:['Files'],files:[png('wait.png')]}});
  expect(await screen.findByText(t('attachmentUploading'))).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  act(()=>hold.release!());
  await waitFor(()=>expect(box().value).toBe('look [Image #1] '));
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  expect(screen.queryByText(t('attachmentUploading'))).toBeNull();
});

it('keeps a token whole under any edit and releases its file with the token',async()=>{
  await bound(own());uploads();
  fireEvent.paste(box(),{clipboardData:{files:[png('a.png')]}});await waitFor(()=>expect(box().value).toBe('[Image #1] '));
  type('[Image #1 ');await waitFor(()=>expect(box().value).toBe(' '));
  expect(chips()).toEqual([]);
  fireEvent.paste(box(),{clipboardData:{files:[png('b.png')]}});await waitFor(()=>expect(chips()).toHaveLength(1));
  fireEvent.click(screen.getByRole('button',{name:t('terminalComposerRemoveAttachment',{label:t('terminalComposerImage',{number:2})})}));
  expect(box().value.trim()).toBe('');expect(chips()).toEqual([]);
});

it('refuses a file over the limit with its reason and uploads nothing',async()=>{
  await bound(own());const sent=uploads();
  const big=attachmentFile(new Uint8Array(4),'huge.bin');Object.defineProperty(big,'size',{value:11*1024*1024});
  fireEvent.paste(box(),{clipboardData:{files:[big]}});
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(sent).toEqual([]);expect(box().value).toBe('');
});

it('keeps an uploaded attachment token after a large draft, beyond the former character ceiling',async()=>{
  await bound(own());const sent=uploads();
  const text='😀 line\n'.repeat(10000);
  type(text);box().setSelectionRange(text.length,text.length);fireEvent.select(box());
  fireEvent.paste(box(),{clipboardData:{files:[png('large.png')]}});
  await waitFor(()=>expect(chips()).toHaveLength(1));
  expect(box().value===text+'[Image #1] ').toBe(true);
  expect(sent).toEqual(['large.png']);
  flushDrafts();expect(Object.values(stored()).some(row=>row.text===box().value && row.attachments[0]?.path===uploaded('large.png'))).toBe(true);
  expect(sendButton().disabled).toBe(false);expect(inputs()).toEqual([]);
});

it('sends a prompt whose paths push it past 4 KiB as one long send with the paths in place',async()=>{
  await bound(own());uploads();
  const name=`${'n'.repeat(200)}.png`;
  fireEvent.paste(box(),{clipboardData:{files:[png(name)]}});
  await waitFor(()=>expect(chips()).toHaveLength(1));
  type(`${'x'.repeat(3950)} [Image #1] `);
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  expect(screen.queryByText(t('agentComposerTooLong',{limit:'65,536'}))).toBeNull();
  fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(inputs()[0].input).toEqual({kind:'send_long',text:`${'x'.repeat(3950)} '${uploaded(name)}' `});
});

it('sends a prompt over 4 KiB to tmux as one long send, intact, and still sends a 4 KiB one as an ordinary send',async()=>{
  await bound();
  const exactly=`${'a'.repeat(4095)}\n`,long=`${'世界 line\n'.repeat(2000)}end`;
  type(exactly);await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(inputs()[0].input).toEqual({kind:'send',text:exactly});
  await waitFor(()=>expect(box().value).toBe(''));
  type(long);await waitFor(()=>expect(sendButton().disabled).toBe(false));
  expect(screen.queryByText(t('agentComposerTooLong',{limit:'65,536'}))).toBeNull();
  fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(2));
  expect(inputs()[1]).toMatchObject({operation:2,input:{kind:'send_long',text:long}});
  await waitFor(()=>expect(box().value).toBe(''));
});

it('retains a large tmux draft without starting a transfer until the empty editor can be verified',async()=>{
  await bound();
  const draft='é'.repeat(32769);
  type(draft);
  expect(sendButton().disabled).toBe(false);
  fireEvent.keyDown(box(),{key:'Enter'});
  expect(await screen.findByText(t('agentMirrorSubmitUnverified'))).toBeTruthy();
  expect(inputs()).toHaveLength(0);
  expect(box().value).toBe(draft);
});

it('explains unsupported draft characters without claiming it is too long or discarding them',async()=>{
  await bound();const text='one\u0001two';
  type(text);
  expect(await screen.findByText(t('agentComposerInvalidDraft'))).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  expect(box().value).toBe(text);expect(inputs()).toEqual([]);
});

it('keeps a Herdr pane at the 4 KiB it can take and says so',async()=>{
  vi.mocked(invoke).mockImplementation(herdrChatReply);
  mount({labels:{backend:'herdr',hostLabel:'host',terminalLabel:'work'},proof:{kind:'herdr',pane:herdrTarget.pane,terminal:herdrTarget.terminal}});
  await waitFor(()=>expect(actions().map(action=>action.kind)).toEqual(['status','prompt_stream_capability','prepare','confirm','capabilities','claude_settings_tabs_capability','claude_rewind_capability']));
  type('y'.repeat(5000));
  expect(await screen.findByText(t('agentComposerTooLong',{limit:'4,096'}))).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  type('y'.repeat(4096));await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {kind:string}).kind).toBe('send');
});

it('holds the edge gestures off while the message box has focus, so a swipe never fires under the keyboard',async()=>{
  mount();await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  expect(activeTextInteractions()).not.toContain('field');
  act(()=>box().focus());
  expect(activeTextInteractions()).toContain('field');
  act(()=>box().blur());
  expect(activeTextInteractions()).not.toContain('field');
});

const modeButton=()=>screen.findByRole('button',{name:t('agentModeSwitch')});

it('cycles the permission mode with one guarded Shift+Tab per tap and shows the mode the terminal read back',async()=>{
  mount();
  fireEvent.click(await modeButton());
  expect(await screen.findByText(t('agentModeNow',{mode:t('agentModePlan')}))).toBeTruthy();
  tmuxChatMode.landed='auto';
  fireEvent.click(await modeButton());
  expect(await screen.findByText(t('agentModeNow',{mode:t('agentModeAuto')}))).toBeTruthy();
  expect(inputs().map(({operation,input})=>({operation,input}))).toEqual([{operation:1,input:{kind:'cycle_mode'}},{operation:2,input:{kind:'cycle_mode'}}]);
});

it('claims no mode when the status line was not recognised',async()=>{
  tmuxChatMode.landed='unconfirmed';
  mount();
  fireEvent.click(await modeButton());
  expect((await screen.findByText(t('agentModeUnconfirmed'))).textContent).not.toMatch(/terminal/i);
  expect(screen.queryByText(/Permission mode:/)).toBeNull();
});

it('offers the mode button only for Claude Code on tmux',async()=>{
  const {view}=mount({conversation:{...conversation,agent:'codex' as const,path:'/home/owner/.codex/sessions/a.jsonl'}});
  await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  expect(screen.queryByRole('button',{name:t('agentModeSwitch')})).toBeNull();
  view.unmount();
  vi.mocked(invoke).mockImplementation(herdrChatReply);
  mount({labels:{backend:'herdr',hostLabel:'host',terminalLabel:'work'},proof:{kind:'herdr',pane:herdrTarget.pane,terminal:herdrTarget.terminal}});
  await screen.findByRole('textbox',{name:t('chatDraftLabel')});
  expect(screen.queryByRole('button',{name:t('agentModeSwitch')})).toBeNull();
});

it('offers the slash and the file chips for a touch keyboard that hides / and @, and they open the palettes a typed character opens',async()=>{
  listing([{name:'src',isDir:true,size:0},{name:'README.md',isDir:false,size:12}]);
  await bound({cwd:'/work'});
  const chips=within(await screen.findByRole('group',{name:t('agentComposerInsert')}));
  fireEvent.click(chips.getByRole('button',{name:/Commands/}));
  expect(box().value).toBe('/');
  expect(screen.getByRole('listbox',{name:t('agentComposerCommands')})).toBeTruthy();
  // Commands are only for an empty box: a draft in progress offers files only.
  type('Look at');
  expect(within(screen.getByRole('group',{name:t('agentComposerInsert')})).queryByRole('button',{name:/Commands/})).toBeNull();
  box().setSelectionRange(7,7);fireEvent.select(box());
  fireEvent.click(within(screen.getByRole('group',{name:t('agentComposerInsert')})).getByRole('button',{name:/Files/}));
  expect(box().value).toBe('Look at @');
  await waitFor(()=>expect(screen.getByRole('listbox',{name:t('agentComposerFiles')})).toBeTruthy());
  type('');
});

it('offers no file chip without a folder to read',async()=>{
  await bound();
  const group=await screen.findByRole('group',{name:t('agentComposerInsert')});
  expect(within(group).getByRole('button',{name:/Commands/})).toBeTruthy();
  expect(within(group).queryByRole('button',{name:/Files/})).toBeNull();
});

it.each(['session','hidden','proof'] as const)('does not hand off a composing draft after %s changes',async(change)=>{
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged as EventListener);
  const {view,access}=mount({labels:undefined,proof:undefined});
  box().focus();fireEvent.compositionStart(box());type('private draft');
  act(()=>{
    fireEvent.click(sendButton());
    view.rerender(<AgentComposer hostId="host-a" sessionId={change==='session'?'other':'ssh'} conversation={conversation} access={access} invoke={bindProtectedInvoke(access)} shown={change!=='hidden'} proof={change==='proof'?{kind:'tmux',paneId:'%4'}:undefined} stage/>);
  });
  expect(staged).not.toHaveBeenCalled();
  window.removeEventListener('lazysh-prompt-draft',staged as EventListener);
});

it('does not send a composing draft when its confirmed pane changes',async()=>{
  const access=captureAccess(), stableInvoke=bindProtectedInvoke(access);
  const view=render(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={stableInvoke} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%3'}} stage/>);
  await waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind'));
  await waitFor(()=>expect(screen.queryByText(t('chatTerminalPending'))).toBeNull());
  box().focus();fireEvent.compositionStart(box());type('private draft');
  act(()=>{
    sendButton().click();
    view.rerender(<AgentComposer sessionId="ssh" hostId="host-a" conversation={conversation} access={access} invoke={stableInvoke} shown labels={tmuxLabels} proof={{kind:'tmux',paneId:'%4'}} stage/>);
  });
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});
  expect(inputs()).toEqual([]);
});

// The agent's own input box, read from the pane screen, is mirrored into the draft (TUI to Agent).
const claudeBox=(text:string)=>['','─'.repeat(100),`❯ ${text}`,'─'.repeat(100),'  ⏵⏵ auto mode on (shift+tab to cycle)'];
function paneScreen(initial:readonly string[],initialFaint?:readonly number[],cursor?:{x:number;y:number},columns?:number) {
  let rows=initial,faint=initialFaint;const listeners=new Set<()=>void>();
  const source={cursor:cursor && (()=>cursor),size:columns&&(()=>({rows:rows.length,columns})),...faint&&{readFaintRows:(first:number,count:number)=>Array.from({length:count},(_,index)=>!!faint?.includes(first+index))},readRows:(first:number,count:number)=>Array.from({length:count},(_,index)=>rows[first+index]??''),viewport:()=>({top:0,rows:rows.length,length:rows.length,following:true}),
    subscribe:(listener:(event:{type:'output'})=>void)=>{const notify=()=>listener({type:'output'});listeners.add(notify);return {dispose:()=>void listeners.delete(notify)};}};
  return {source:source as unknown as NonNullable<Parameters<typeof AgentComposer>[0]['screen']>,show:(next:readonly string[],nextFaint?:readonly number[])=>{rows=next;faint=nextFaint;listeners.forEach(notify=>notify());}};
}
const settled=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,250));});
const mirrorOf=(path:string)=>({...conversation,path,report:{...conversation.report,sessionId:path}});

it('takes the Gemini CLI box into the composer and never writes the composer text back into it',async()=>{
  const pane=paneScreen(dialogScreen('gemini-0.72.0-input-typed'));
  await bound({screen:pane.source,conversation:{...mirrorOf('/mirror/gemini.jsonl'),agent:'gemini' as const}});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('hello world');await new Promise(resolve=>setTimeout(resolve,writeDelayMs+200));
  expect(inputs()).toHaveLength(0);
  expect(box().value).toBe('hello world');
});

it('writes the Grok Build draft into its box through tmux without sending',async()=>{
  const rows=dialogScreen('grok-1.0.116-input-typed');
  const pane=paneScreen(rows);
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const input=(args as {action:{input?:{kind:string;text?:string}}}).action.input;
    if(input?.kind==='clear_input')pane.show(dialogScreen('grok-1.0.116-input-placeholder'));
    if(input?.kind==='insert')pane.show(rows.map(row=>row.replace('hello world',input.text!)));
    return tmuxChatReply(command,args);
  });
  await bound({screen:pane.source,conversation:{...mirrorOf('/mirror/grok.jsonl'),agent:'grok-acp' as const}});
  await waitFor(()=>expect(box().value).toBe('hello world'));
  type('hello world again');
  await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'insert',text:'hello world again'}]));
  await afterSettle();expect(box().value).toBe('hello world again');expect(inputs()).toHaveLength(2);
});

it('takes the text of a Grok Build box while its scrollback has the focus, and writes nothing over it',async()=>{
  const pane=paneScreen(dialogScreen('grok-1.0.116-input-unfocused-text'));
  await bound({screen:pane.source,conversation:{...mirrorOf('/mirror/grok-scrollback.jsonl'),agent:'grok-acp' as const}});
  await waitFor(()=>expect(box().value).toBe('typed, then scrolled'));
  type('typed here instead');await afterSettle();
  expect(inputs()).toHaveLength(0);
  expect(box().value).toBe('typed here instead');
});

// A draft over several lines asks no bracketed-paste proof of the clear: Gemini CLI's box is never written back.
it.each(['taken','taken, then edited over lines','typed since'] as const)('empties Gemini CLI’s box before sending an edited prompt, only while it holds the text %s',async held=>{
  const draft=held==='taken, then edited over lines' ? 'hello\nworld' : 'hello world';
  const rows=dialogScreen('gemini-0.72.0-input-typed'),pane=paneScreen(rows);
  vi.mocked(invoke).mockImplementation((command,args)=>{
    if((args as {action:{input?:{kind:string}}}).action.input?.kind==='clear_input')pane.show(dialogScreen('gemini-0.72.0-input-placeholder'));
    return tmuxChatReply(command,args);
  });
  await bound({screen:pane.source,conversation:{...mirrorOf(`/mirror/gemini-send-${held}.jsonl`),agent:'gemini' as const}});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type(draft);
  if(held==='typed since'){act(()=>pane.show(rows.map(row=>row.replace('hello wor','typed in the terminal'))));await settled();}
  fireEvent.click(sendButton());
  if(held==='typed since'){
    expect(await screen.findByText(t('agentMirrorSubmitUnverified'))).toBeTruthy();
    expect(inputs()).toEqual([]);
  }else await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'send',text:draft}]));
});

it.each(['Send','Retry'] as const)('holds %s while Claude shows a collapsed paste and keeps the Agent draft',async(action)=>{
  const target=mirrorOf(`/mirror/opaque-${action}.jsonl`);
  const draft='Review the parser';
  const opaque=claudeBox('[Pasted text #1 +24 lines]');
  const pane=paneScreen(action==='Send'?opaque:[]);
  const sent={kind:'send',text:draft};
  await bound({screen:pane.source,conversation:target});
  if(action==='Retry'){
    vi.mocked(invoke).mockImplementation((command,args)=>
      (args as {action:{kind:string}}).action.kind==='input'
        ?Promise.reject({kind:'tmux_chat_stale',message:'stale'})
        :tmuxChatReply(command,args));
    await sendTyped(draft);
    expect(within(await screen.findByRole('alert')).getByText(t('agentNoticeNotSentTitle'))).toBeTruthy();
    vi.mocked(invoke).mockImplementation((command,args)=>{
      if((args as {action:{kind:string}}).action.kind==='bind')pane.show(opaque);
      return tmuxChatReply(command,args);
    });
    await clickNoticeRetry();
  }else await sendTyped(draft);
  await settled();
  expect(inputs().map(action=>action.input)).toEqual(action==='Retry'?[sent]:[]);
  expect(box().value).toBe(draft);
  expect(within(screen.getByRole('alert')).getByText(t('agentNoticeClaudeCollapsedPaste'))).toBeTruthy();

  vi.mocked(invoke).mockImplementation(tmuxChatReply);
  act(()=>pane.show(claudeBox('')));
  await clickNoticeRetry();
  await waitFor(()=>expect(box().value).toBe(''));
  expect(inputs().map(action=>action.input)).toEqual(action==='Retry'?[sent,sent]:[sent]);
});

it('keeps a multiline native draft through explicitly confirmed Claude editor discard, and only sends on a new press',async()=>{
  const target=mirrorOf('/mirror/discard-visible.jsonl'),key=draftKey('host-a','claude',target.report.sessionId);
  const draft='owned first \nsecond line',rule='─'.repeat(100),editor=(...body:string[])=>['',rule,...body,rule,'  ⏵⏵ auto mode on (shift+tab to cycle)'];
  const pane=paneScreen(editor('❯ owned first','  second line'),undefined,{x:13,y:3},100);
  saveDraft(key,{text:draft});flushDrafts();streamReply('a'.repeat(64));
  const prior=vi.mocked(invoke).getMockImplementation()!;let steps=0;
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const action=(args as {action:{kind:string;input?:{kind:string}}}).action;
    if(action.input?.kind==='discard_claude_input_step'){
      steps++;pane.show(steps===1?editor('❯ owned first',''):steps===2?editor('❯ owned first'):claudeBox(''));
    }
    return prior(command,args);
  });
  mount({screen:pane.source,conversation:target,promptDigests:{latest:true,prompts:[],messageIds:[],queued:[]}});
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  const discard=await screen.findByRole('button',{name:t('agentDiscardCurrentInput')});
  expect(inputs()).toEqual([]);fireEvent.click(discard);
  fireEvent.click(screen.getByRole('button',{name:t('agentDiscardCurrentInputConfirm')}));
  await waitFor(()=>expect(inputs().map(action=>(action.input as {kind:string}).kind)).toEqual(Array(3).fill('discard_claude_input_step')));
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  expect(box().value).toBe(draft);expect(readDraft(key)?.text).toBe(draft);
  fireEvent.click(sendButton());await waitFor(()=>expect(inputs().at(-1)?.input).toMatchObject({kind:'commit_prompt'}));
  expect(box().value).toBe(draft);
});

function managedStreamReply(digest:string,runtime:string|undefined,capability:'supported'|'old'|'malformed'='supported',commit?:()=>Promise<unknown>) {
  vi.mocked(invoke).mockImplementation((command,args)=>{
    if(command!=='herdr_chat')throw new Error('must not fall back to stock or terminal');
    const {action}=args as {action:{kind:string;operation?:number;input?:{kind:string;last?:boolean}}};
    if(action.kind==='prompt_stream_capability'){
      if(capability==='old')return Promise.reject({kind:'herdr_chat_unavailable'});
      return Promise.resolve({kind:'prompt_stream_capability',supported:capability==='malformed'?'true':true});
    }
    if((action.kind==='prepare'||action.kind==='confirm')&&runtime){
      const response=action.kind==='prepare'?herdrPrepared:herdrBound;
      return Promise.resolve({...response,destination:{...response.destination,promptRuntime:runtime}});
    }
    if(action.input?.kind==='commit_prompt')return commit?commit():Promise.resolve({kind:'delivered',nextOperation:action.operation!+1,promptSha256:digest});
    if(action.input?.kind==='stage_prompt'&&action.input.last)return Promise.resolve({kind:'delivered',nextOperation:action.operation!+1,stagedSha256:digest});
    return herdrChatReply(command,args);
  });
}
it.each(['supported','bare','ambiguous','old','malformed','missing-runtime','refused','lost'] as const)('uses the native managed prompt stream only on positive capability (%s)',async mode=>{
  const rows=mode==='bare'?claudeBox('').map(row=>row.includes('mode on')?row+' · ← for agents':row):mode==='ambiguous'?claudeBox(''):claudeBox('Try something');
  const pane=paneScreen(rows,mode==='bare'||mode==='ambiguous'?undefined:[2],{x:2,y:2}),draft='é'.repeat(35000)+'tail',digest='a'.repeat(64);
  const seen=rows.slice(1);
  const target=mirrorOf('/stream/managed.jsonl');
  managedStreamReply(digest,mode==='missing-runtime'?undefined:'c'.repeat(64),mode==='old'||mode==='malformed'?mode:'supported',mode==='refused'||mode==='lost'?()=>Promise.reject({kind:mode==='refused'?'herdr_chat_prompt_refused':'herdr_chat_uncertain'}):undefined);
  mount({conversation:target,labels:stockLabels,proof:{kind:'herdr',pane:herdrTarget.pane,terminal:herdrTarget.terminal},screen:pane.source,promptDigests:{latest:true,prompts:[],messageIds:['frontier'],queued:[]}});
  await waitFor(()=>expect(actions().some(action=>action.kind==='prompt_stream_capability')).toBe(true));
  await settled();
  type(draft);
  if(mode==='old'||mode==='malformed'||mode==='missing-runtime'){
    expect(sendButton().disabled).toBe(true);fireEvent.click(sendButton());expect(inputs()).toEqual([]);
  }else if(mode==='ambiguous'){
    await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
    expect(inputs()).toEqual([]);
  }else{
    await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
    await waitFor(()=>expect(inputs().at(-1)?.input).toEqual({kind:'commit_prompt',seen}));
    const staged=inputs().filter(action=>(action.input as {kind:string}).kind==='stage_prompt');
    expect(staged.length).toBeGreaterThan(16);
    expect(staged.map(action=>(action.input as {text:string}).text).join('')).toBe(draft);
    expect(staged.every(action=>new TextEncoder().encode((action.input as {text:string}).text).length<=4096)).toBe(true);
    await settled();
    expect(inputs().filter(action=>(action.input as {kind:string}).kind==='commit_prompt')).toHaveLength(1);
    if(mode==='refused')expect(screen.getByRole('alert').textContent).toContain(t('chatHerdrPromptRefused'));
    if(mode==='lost')expect(sendButton().disabled).toBe(true);
  }
  expect(box().value).toBe(draft);
  expect(agentInputs()).toEqual([]);
});
it('retains an unknown managed transfer through reconnect and settles only its original process receipt',async()=>{
  const target=mirrorOf('/stream/managed-durable.jsonl'),draft='owned managed prompt 😀\n'.repeat(5000),digest='a'.repeat(64),runtime='c'.repeat(64);
  const key=draftKey('host-a','claude',target.report.sessionId);
  const baseline={latest:true,prompts:[],messageIds:['frontier'],queued:[]};
  const pane=paneScreen(claudeBox('Try something'),[2],{x:2,y:2});
  const options={conversation:target,labels:stockLabels,proof:{kind:'herdr' as const,pane:herdrTarget.pane,terminal:herdrTarget.terminal},screen:pane.source,promptDigests:baseline};
  const commit=vi.fn(()=>{
    expect(readDraft(key)?.streamReceipt).toMatchObject({phase:'unknown',identity:{herdr:{promptRuntime:runtime}}});
    return Promise.reject({kind:'herdr_chat_uncertain'});
  });
  managedStreamReply(digest,runtime,'supported',commit);
  mount(options);
  await settled();await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptUnknown'));
  expect(commit).toHaveBeenCalledTimes(1);
  act(flushDrafts);cleanup();
  const matching={...baseline,messageIds:['frontier','new'],prompts:[{id:'new',sha256:digest}]};
  managedStreamReply(digest,'d'.repeat(64));
  mount({...options,sessionId:'new-display',promptDigests:matching});
  await settled();expect(box().value).toBe(draft);expect(sendButton().disabled).toBe(true);
  cleanup();managedStreamReply(digest,runtime);
  mount({...options,sessionId:'original-runtime',promptDigests:matching});
  await waitFor(()=>expect(box().value).toBe(''));
  expect(commit).toHaveBeenCalledTimes(1);
  expect(readDraft(key)?.streamReceipt).toBeUndefined();
});

function streamReply(digest:string,commit?:()=>Promise<unknown>,generation?:string) {
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const action=(args as {action:{kind:string;operation?:number;input?:{kind:string;last?:boolean}}}).action;
    if(action.input?.kind==='commit_prompt'&&commit)return commit();
    const field=action.input?.kind==='commit_prompt'?'promptSha256':action.input?.kind==='stage_prompt'&&action.input.last?'stagedSha256':undefined;
    if(field)return Promise.resolve({kind:'delivered',nextOperation:action.operation!+1,[field]:digest});
    if(generation && (action.kind==='snapshot'||action.kind==='bind')){
      const response=action.kind==='snapshot'?tmuxChatSnapshot:tmuxChatBound;
      return Promise.resolve({...response,destination:{...response.destination,generation}});
    }
    return tmuxChatReply(command,args);
  });
}

it('offers OpenCode undo, says that it restores files, and sends it with no space after it',async()=>{
  const target={agent:'opencode' as const,path:'/owned/opencode.db',transcriptSessionId:'ses_undo',report:{sessionId:'ses_undo',agent:'OpenCode',paneId:'%3'}};
  await bound({conversation:target});
  type('/un');
  fireEvent.keyDown(box(),{key:'Enter'});
  expect(box().value).toBe('/undo');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByText(t('agentComposerUndoFilesNote'))).toBeTruthy();
  fireEvent.keyDown(box(),{key:'Enter'});
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect((inputs()[0].input as {text:string}).text).toBe('/undo');
});

it.each(['multiline','single line'])('streams a large %s OpenCode draft from the verified normal conversation editor',async shape=>{
  const rows=dialogScreen('opencode-input-empty-s'),pane=paneScreen(rows);
  const target={agent:'opencode' as const,path:'/owned/opencode.db',transcriptSessionId:'ses_stream',report:{sessionId:'ses_stream',agent:'OpenCode',paneId:'%3'}};
  const draft=shape==='single line'?'界α'.repeat(15000):'synthetic αβγ δ delta\n'.repeat(3000).trimEnd(),digest='a'.repeat(64);
  streamReply(digest);mount({screen:pane.source,conversation:target,promptDigests:{latest:true,prompts:[],messageIds:['frontier'],queued:[]}});
  await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptAwaited'));
  expect(box().value).toBe(draft);
  const actions=inputs().map(action=>action.input as {kind:string;text?:string});
  expect(actions.at(-1)?.kind).toBe('commit_prompt');
  expect(actions.filter(input=>input.kind==='stage_prompt').map(input=>input.text).join('')).toBe(draft);
});

it.each(['leading whitespace','trailing whitespace'])('keeps a large OpenCode draft with %s without staging',async shape=>{
  const pane=paneScreen(dialogScreen('opencode-input-empty-s'));
  const target={agent:'opencode' as const,path:'/owned/opencode.db',transcriptSessionId:'ses_stream',report:{sessionId:'ses_stream',agent:'OpenCode',paneId:'%3'}};
  const body='owned text\n'.repeat(7000).trimEnd();
  const draft=shape==='leading whitespace'?' \n\t'+body:body+'\n\t ';
  mount({screen:pane.source,conversation:target,promptDigests:{latest:true,prompts:[],messageIds:['frontier'],queued:[]}});
  type(draft);
  await waitFor(()=>expect(box().value.length).toBe(draft.length));
  expect(sendButton().disabled).toBe(true);expect(inputs()).toHaveLength(0);
  await screen.findByText(t('agentOpenCodeBoundaryWhitespace'));
});

it.each([
  ['gemini','Gemini CLI','gemini-0.74.1-stream-editor',3,'agentGeminiBoundaryWhitespace','\n'],
  ['grok-acp','Grok Build','grok-1.0.116-stream-editor',6,'agentGrokTabs','\tend'],
] as const)('streams a large %s draft, but never one it would rewrite',async(agent,name,file,x,refusal,rewritten)=>{
  const rows=dialogScreen(file),pane=paneScreen(rows,undefined,{x,y:19});
  const target={agent,path:`/owned/${agent}-chat.jsonl`,report:{sessionId:`ses_${agent}`,agent:name,paneId:'%3'}};
  const draft='synthetic αβγ δ delta\n'.repeat(3000).trimEnd(),digest='a'.repeat(64);
  streamReply(digest);mount({screen:pane.source,conversation:target,promptDigests:{latest:true,prompts:[],messageIds:['frontier'],queued:[]}});
  type(draft+rewritten);
  await screen.findByText(t(refusal));
  expect(sendButton().disabled).toBe(true);expect(inputs()).toHaveLength(0);
  await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptAwaited'));
  expect(box().value).toBe(draft);
  expect(inputs().at(-1)?.input).toEqual({kind:'commit_prompt',seen:rows.slice(18,21)});
  expect(inputs().map(action=>action.input as {kind:string;text?:string}).filter(input=>input.kind==='stage_prompt').map(input=>input.text).join('')).toBe(draft);
});

it('keeps a transferred large draft until its exact digest is after the verified conversation frontier',async()=>{
  const pane=paneScreen(claudeBox('')),target=mirrorOf('/stream/frontier.jsonl');
  const digest='a'.repeat(64),other='b'.repeat(64),draft='x'.repeat(70000);
  const baseline={latest:true,prompts:[],messageIds:['frontier'],queued:[]};
  streamReply(digest);
  const {view,access,invoke:protectedInvoke}=mount({screen:pane.source,conversation:target,promptDigests:baseline});
  const update=(promptDigests:NonNullable<Parameters<typeof AgentComposer>[0]['promptDigests']>)=>view.rerender(<AgentComposer {...props()} conversation={target} access={access} invoke={protectedInvoke} screen={pane.source} promptDigests={promptDigests}/>);
  await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptAwaited'));
  expect(box().value).toBe(draft);expect(sendButton().disabled).toBe(true);
  update({...baseline,prompts:[{id:'old',sha256:digest}],messageIds:['old','frontier']});
  expect(box().value).toBe(draft);
  update({...baseline,prompts:[{id:'new',sha256:other}],messageIds:['frontier','new']});
  expect(box().value).toBe(draft);
  update({...baseline,latest:false,prompts:[{id:'new',sha256:digest}],messageIds:['frontier','new']});
  expect(box().value).toBe(draft);
  update({...baseline,prompts:[{id:'new',sha256:digest}],messageIds:['new']});
  expect(box().value).toBe(draft);
  update({...baseline,prompts:[{id:'new',sha256:digest}],messageIds:['frontier','new']});
  await waitFor(()=>expect(box().value).toBe(''));
  expect(inputs().filter(action=>(action.input as {kind:string}).kind==='commit_prompt')).toHaveLength(1);
});

it('retains a transferred large draft and its blocked Send after the composer reconnects',async()=>{
  const pane=paneScreen(claudeBox('')),conversation=mirrorOf('/stream/reconnect.jsonl');
  const digest='a'.repeat(64),draft='owned stream\n'.repeat(6000);
  const promptDigests={latest:true,prompts:[],messageIds:['frontier'],queued:[]};
  streamReply(digest);
  const options={screen:pane.source,conversation,promptDigests};
  mount(options);await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptAwaited'));
  expect(box().value).toBe(draft);act(flushDrafts);cleanup();
  mount({...options,sessionId:'reconnected-ssh'});
  expect(box().value).toBe(draft);
  await screen.findByText(t('agentStreamReceiptAwaited'));
  await waitFor(()=>expect(sendButton().disabled).toBe(true));
  expect(inputs().filter(action=>(action.input as {kind:string}).kind==='commit_prompt')).toHaveLength(1);
});

it('persists unknown before dispatch, retains edited text across reconnect, and settles only the same runtime and source',async()=>{
  const pane=paneScreen(claudeBox('')),target=mirrorOf('/stream/unknown.jsonl');
  const key=draftKey('host-a','claude',target.report.sessionId),digest='a'.repeat(64),draft='unknown stream\n'.repeat(5000);
  const baseline={latest:true,prompts:[],messageIds:['frontier'],queued:[digest]};
  const proof={kind:'tmux' as const,paneId:'%3',serverInstance:'c'.repeat(64)};
  let atCommit:ReturnType<typeof readDraft>,persistedAtCommit:unknown;
  streamReply(digest,()=>{
    // Capture outside the assertion: a thrown assertion in invoke would itself look like a lost reply.
    atCommit=readDraft(key);
    persistedAtCommit=JSON.parse(localStorage.getItem('lazysh.agentDrafts.v1')??'{}')[key]?.streamReceipt;
    return Promise.reject({kind:'disconnected',message:'Final response lost'});
  });
  const options={screen:pane.source,conversation:target,promptDigests:baseline,queuedPrompts:['old queued'],proof};
  mount(options);await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptUnknown'));
  expect(atCommit?.text===draft).toBe(true);
  expect(atCommit?.streamReceipt).toMatchObject({phase:'unknown',sha256:digest,frontier:'frontier',beforeQueued:1});
  expect(persistedAtCommit).toEqual(atCommit?.streamReceipt);
  type('keep my next edit');act(flushDrafts);cleanup();
  streamReply(digest,undefined,'32345678-1234-4234-8234-123456789abc');
  const reconnected={...options,sessionId:'new-ssh'};
  const matching={...baseline,prompts:[{id:'new',sha256:digest}],messageIds:['frontier','new']};
  const {view,access,invoke:protectedInvoke}=mount({...reconnected,proof:{...proof,serverInstance:'d'.repeat(64)},promptDigests:matching});
  expect(box().value).toBe('keep my next edit');
  await screen.findByText(t('agentStreamReceiptUnknown'));
  const update=(conversation:typeof target,proofValue:typeof proof,promptDigests:typeof matching)=>view.rerender(<AgentComposer {...props()} {...reconnected} conversation={conversation} proof={proofValue} promptDigests={promptDigests} access={access} invoke={protectedInvoke}/>);
  update({...target,path:'/different-source.jsonl'},proof,matching);
  await settled();expect(sendButton().disabled).toBe(true);
  update(target,proof,{...baseline,prompts:[{id:'old',sha256:digest}],messageIds:['old','frontier']});
  await settled();expect(sendButton().disabled).toBe(true);
  update(target,proof,matching);
  await waitFor(()=>expect(readDraft(key)?.streamReceipt).toBeUndefined());
  expect(box().value).toBe('keep my next edit');expect(inputs().filter(action=>(action.input as {kind:string}).kind==='commit_prompt')).toHaveLength(1);
});

it('never unlocks the old saved draft while a newer unsaved IME edit is still composing',async()=>{
  const pane=paneScreen(claudeBox('')),target=mirrorOf('/stream/composition.jsonl'),digest='a'.repeat(64);
  const key=draftKey('host-a','claude',target.report.sessionId),draft='retained stream\n'.repeat(5000);
  const baseline={latest:true,prompts:[],messageIds:['frontier'],queued:[]};
  streamReply(digest);
  const options={screen:pane.source,conversation:target,promptDigests:baseline};
  const {view,access,invoke:protectedInvoke}=mount(options);
  await sendTyped(draft);await screen.findByText(t('agentStreamReceiptAwaited'));
  fireEvent.compositionStart(box());type('new composition');
  const matching={...baseline,messageIds:['frontier','new'],prompts:[{id:'new',sha256:digest}]};
  view.rerender(<AgentComposer {...props()} {...options} access={access} invoke={protectedInvoke} promptDigests={matching}/>);
  expect(readDraft(key)?.streamReceipt?.phase).toBe('accepted');
  expect(readDraft(key)?.text===draft).toBe(true);
  expect(sendButton().disabled).toBe(true);
  fireEvent.compositionEnd(box());
  await waitFor(()=>expect(readDraft(key)?.streamReceipt).toBeUndefined());
  expect(box().value).toBe('new composition');expect(readDraft(key)?.text).toBe('new composition');
});

it('removes only an undispatched receipt if the conversation binding changes while it is being persisted',async()=>{
  const pane=paneScreen(claudeBox('')),target=mirrorOf('/stream/old-binding.jsonl');
  const key=draftKey('host-a','claude',target.report.sessionId),draft='owned draft\n'.repeat(6000);
  const persist=drafts.beginStreamReceipt;
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  vi.spyOn(drafts,'beginStreamReceipt').mockImplementation(async(...args)=>{
    const saved=await persist(...args);await held;return saved;
  });
  streamReply('a'.repeat(64));
  const options={screen:pane.source,conversation:target,promptDigests:{latest:true,prompts:[],messageIds:[],queued:[]}};
  const {view,access,invoke:protectedInvoke}=mount(options);
  await sendTyped(draft);
  await waitFor(()=>expect(readDraft(key)?.streamReceipt?.phase).toBe('unknown'));
  view.rerender(<AgentComposer {...props()} {...options} conversation={{...target,path:'/stream/new-binding.jsonl'}} access={access} invoke={protectedInvoke}/>);
  await act(async()=>release());
  await waitFor(()=>expect(readDraft(key)?.streamReceipt).toBeUndefined());
  expect(box().value===draft).toBe(true);
  expect(inputs().some(action=>(action.input as {kind:string}).kind==='commit_prompt')).toBe(false);
});

it('cancels staging before any commit if the transfer receipt cannot be persisted',async()=>{
  const pane=paneScreen(claudeBox('')),target=mirrorOf('/stream/storage-quota.jsonl'),draft='large owned draft\n'.repeat(5000);
  const key=draftKey('host-a','claude',target.report.sessionId);
  streamReply('a'.repeat(64));mount({screen:pane.source,conversation:target,promptDigests:{latest:true,prompts:[],messageIds:[],queued:[]}});
  type(draft);const failed=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
  try{
    await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
    await screen.findByText(t('agentStreamReceiptStorageFailed'));
    await waitFor(()=>expect(inputs().at(-1)?.input).toEqual({kind:'cancel_prompt'}));
    expect(inputs().some(action=>(action.input as {kind:string}).kind==='commit_prompt')).toBe(false);
    expect(box().value===draft).toBe(true);expect(readDraft(key)?.streamReceipt).toBeUndefined();
  }finally{failed.mockRestore();act(flushDrafts);}
});

it('retains and blocks a draft whose persisted transfer metadata is malformed',async()=>{
  const target=mirrorOf('/stream/malformed.jsonl'),key=draftKey('host-a','claude',target.report.sessionId);
  localStorage.setItem('lazysh.agentDrafts.v1',JSON.stringify({[key]:{text:'do not replay',attachments:[],at:Date.now(),streamReceipt:{phase:'accepted',sha256:'invalid'}}}));
  mount({conversation:target});
  await waitFor(()=>expect(actions().some(action=>action.kind==='bind')).toBe(true));
  expect(box().value).toBe('do not replay');expect(sendButton().disabled).toBe(true);
  expect(screen.getByText(t('agentStreamReceiptUnknown'))).toBeTruthy();
  fireEvent.keyDown(box(),{key:'Enter'});
  expect(inputs()).toEqual([]);
});

it.each(['discard','reconnected','changed destination','changed instance','unknown commit','stale marker'] as const)('holds the durable native draft after a Codex refusal: %s',async(outcome)=>{
  const path='/stream/rejected-input.jsonl',target:Parameters<typeof AgentComposer>[0]['conversation']={agent:'codex',path,report:{sessionId:path,agent:'Codex',paneId:'%3'}};
  const key=draftKey('host-a','codex',path),rule='─'.repeat(100),draft='x'.repeat(70000)+' [File #1]',digest='e'.repeat(64);
  const attachment={kind:'file' as const,number:1,name:'owned.txt',path:'/owned/owned.txt'};
  saveDraft(key,{text:draft,attachments:[attachment]});flushDrafts();
  const proof={kind:'tmux' as const,paneId:'%3',serverInstance:'a'.repeat(64)};
  const promptDigests={latest:true,prompts:[],messageIds:[],queued:[]};
  const empty=['',rule,'› Ask Codex to do anything',rule,'  gpt-5.4 default · /owned'];
  const pane=paneScreen(empty,[2],{x:2,y:2},100);
  streamReply(digest,outcome==='unknown commit'?()=>Promise.reject(new Error('fixture lost delivery')):undefined);
  const baseline=vi.mocked(invoke).getMockImplementation()!;
  const newerId='42345678-1234-4234-8234-123456789abc';
  let reconnected=false;
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const action=(args as {action:{kind:string;input?:{kind:string}}}).action;
    if(reconnected&&(action.kind==='snapshot'||action.kind==='bind')){
      const response=action.kind==='snapshot'?tmuxChatSnapshot:tmuxChatBound;
      return Promise.resolve({...response,destination:{...response.destination,generation:'32345678-1234-4234-8234-123456789abc'}});
    }
    if(action.input?.kind==='discard_rejected_codex_input'){
      if(outcome==='stale marker'){
        const old=readDraft(key)?.streamReceipt;
        if(old?.phase==='accepted'){saveDraft(key,{streamReceipt:{...old,id:newerId}});flushDrafts();}
      }
      pane.show(empty,[2]);
    }
    return baseline(command,args);
  });
  const options={screen:pane.source,conversation:target,promptDigests,proof};
  const {view,access,invoke:protectedInvoke}=mount(options);
  await sendTyped(draft);
  await screen.findByText(t(outcome==='unknown commit'?'agentStreamReceiptUnknown':'agentStreamReceiptAwaited'));
  const marker=readDraft(key)?.streamReceipt;
  if(!marker||marker.phase==='unverified')throw new Error('Fixture did not persist its stream');
  const refusal=[`■ Message exceeds the maximum length of 65536 characters (${marker.provided} provided).`,rule,`› [Pasted Content ${marker.provided} chars]`,rule,empty[4]];
  act(()=>pane.show(refusal));
  const discard=()=>screen.queryByRole('button',{name:t('agentDiscardCurrentInput')});
  if(outcome==='unknown commit'){
    expect(discard()).toBeNull();expect(sendButton().disabled).toBe(true);expect(box().value).toBe(draft);return;
  }
  if(outcome==='reconnected'){
    reconnected=true;
    view.rerender(<AgentComposer {...props()} {...options} sessionId="new-ssh" access={access} invoke={protectedInvoke}/>);
  }
  await waitFor(()=>expect(discard()).toBeTruthy());
  fireEvent.click(discard()!);
  if(outcome==='changed destination'||outcome==='changed instance'){
    view.rerender(<AgentComposer {...props()} {...options} access={access} invoke={protectedInvoke} proof={outcome==='changed destination'?{...proof,paneId:'%4'}:{...proof,serverInstance:'b'.repeat(64)}}/>);
    expect(screen.queryByRole('button',{name:t('agentDiscardCurrentInputConfirm')})).toBeNull();
    expect(readDraft(key)?.streamReceipt).toEqual(marker);
  }else{
    type('edited draft [File #1]');
    fireEvent.click(screen.getByRole('button',{name:t('agentDiscardCurrentInputConfirm')}));
    if(outcome==='stale marker'){
      await screen.findByText(t('agentDiscardCurrentInputUnverified'));
      expect(sendButton().disabled).toBe(true);
      expect(readDraft(key)?.streamReceipt).toMatchObject({id:newerId,phase:'accepted'});
    }else{
      await waitFor(()=>expect(sendButton().disabled).toBe(false));
      expect(readDraft(key)?.streamReceipt).toBeUndefined();
    }
    expect(box().value).toBe('edited draft [File #1]');
    expect(readDraft(key)?.text).toBe('edited draft [File #1]');
    expect(readDraft(key)?.attachments).toEqual([attachment]);
  }
  expect(inputs().filter(action=>(action.input as {kind:string}).kind==='discard_rejected_codex_input')).toHaveLength(outcome==='discard'||outcome==='reconnected'||outcome==='stale marker'?1:0);
});

type RejectedCodexOutcome='discard'|'old guard'|'changed caret';
/** Sends `draft` through a managed guard, shows Codex's length refusal, and takes the explicit discard path of `outcome`. */
async function rejectManagedCodexPrompt(outcome:RejectedCodexOutcome,key:string,draft:string,digest:string,mountWith:(screen:ReturnType<typeof paneScreen>['source'])=>void) {
  const model='  gpt-5.4 default · /owned';
  const empty=['','› Ask Codex to do anything','',model];
  const pane=paneScreen(empty,[1]);
  let visible:readonly string[]=empty, caret=2;
  managedStreamReply(digest,'c'.repeat(64));
  const baseline=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const action=(args as {action:{kind:string;operation?:number;provided?:number;input?:{kind:string}}}).action;
    if(action.kind==='prompt_stream_capability'&&outcome!=='old guard')return Promise.resolve({kind:action.kind,supported:true,discardRejectedCodex:true});
    if(action.kind==='observe_rejected_codex'){
      const provided=action.provided!;
      const editor=visible[1]===`› [Pasted Content ${provided} chars]`?{seen:visible,provided,x:caret,y:1,width:100}:null;
      return Promise.resolve({kind:'rejected_codex_observed',editor});
    }
    if(action.input?.kind==='discard_rejected_codex_input'){
      pane.show(empty,[1]);
      return Promise.resolve({kind:'delivered',nextOperation:action.operation!+3});
    }
    return baseline(command,args);
  });
  mountWith(pane.source);
  await sendTyped(draft);
  await screen.findByText(t('agentStreamReceiptAwaited'));
  const marker=readDraft(key)?.streamReceipt;
  if(marker?.phase!=='accepted')throw new Error('No durable managed receipt');
  const seen=[`■ Message exceeds the maximum length of 65536 characters (${marker.provided} provided).`,`› [Pasted Content ${marker.provided} chars]`,'',model];
  visible=seen;act(()=>pane.show(seen));
  await screen.findByText(t('agentRuntimePromptLimit',{limit:new Intl.NumberFormat().format(65_536)}));
  const discard=()=>screen.queryByRole('button',{name:t('agentDiscardCurrentInput')});
  if(outcome==='old guard')expect(discard()).toBeNull();
  else{
    fireEvent.click(await screen.findByRole('button',{name:t('agentDiscardCurrentInput')}));
    type('keep my edited native draft');
    if(outcome==='changed caret')caret++;
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:t('agentDiscardCurrentInputConfirm')}));});
  }
  const recovered=outcome==='discard';
  if(recovered)await waitFor(()=>expect(readDraft(key)?.streamReceipt).toBeUndefined());
  return {marker,seen,recovered};
}
it.each(['discard','old guard','changed caret'] as const)('holds a managed Herdr Codex rejection until native discard is verified (%s)',async outcome=>{
  const path='/stream/managed-rejected.jsonl',target={agent:'codex' as const,path,report:{sessionId:path,agent:'Codex'}};
  const key=draftKey('host-a','codex',path),draft='x'.repeat(70_000);
  const {marker,seen,recovered}=await rejectManagedCodexPrompt(outcome,key,draft,'e'.repeat(64),source=>{
    mount({conversation:target,labels:stockLabels,proof:{kind:'herdr',pane:herdrTarget.pane,terminal:herdrTarget.terminal},screen:source,promptDigests:{latest:true,prompts:[],messageIds:[],queued:[]}});
  });
  if(!recovered)expect(readDraft(key)?.streamReceipt).toEqual({...marker,edited:outcome==='changed caret'});
  expect(box().value).toBe(outcome==='old guard'?draft:'keep my edited native draft');
  expect(sendButton().disabled).toBe(!recovered);
  expect(inputs().filter(action=>(action.input as {kind:string}).kind==='discard_rejected_codex_input').map(action=>action.input))
    .toEqual(recovered?[{kind:'discard_rejected_codex_input',provided:marker.provided,seen,x:2,y:1,width:100}]:[]);
  expect(inputs().filter(action=>(action.input as {kind:string}).kind==='commit_prompt')).toHaveLength(1);
  const reads=actions().filter(action=>action.kind==='observe_rejected_codex');
  expect(reads.length>=2).toBe(outcome!=='old guard');
  expect(vi.mocked(invoke).mock.calls.every(([command])=>command==='herdr_chat')).toBe(true);
});

it('puts the composer caret where the terminal cursor is in the agent input box',async()=>{
  const pane=paneScreen(claudeBox('hello wor'),undefined,{x:8,y:2});mount({screen:pane.source,conversation:mirrorOf('/mirror/caret.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  expect(box().selectionStart).toBe(6);
});

it('keeps the composer empty while pre-send and sent text are still visible in the pane',async()=>{
  let confirm=()=>{};
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const action=(args as {action?:{kind:string;input?:{kind:string}}})?.action;
    if(action?.input?.kind==='submit_mirrored_prompt')return new Promise(resolve=>{confirm=()=>void tmuxChatReply(command,args).then(resolve);});
    return tmuxChatReply(command,args);
  });
  const pane=paneScreen(claudeBox('old draft'));
  mount({screen:pane.source,conversation:mirrorOf('/mirror/stale-after-send.jsonl')});
  await waitFor(()=>expect(box().value).toBe('old draft'));
  type('old draft with edits');
  // A mirrored draft is submitted only once the box shows exactly it.
  pane.show(claudeBox('old draft with edits'));await settled();
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(sendButton().disabled).toBe(true));
  expect(inputs()).toHaveLength(1);
  await act(async()=>{confirm();});
  expect(screen.getByText(t('agentReceiptSubmitted'))).toBeTruthy();
  expect(box().value).toBe('');

  pane.show(claudeBox('old draft with edits'));
  await settled();
  expect(box().value).toBe('');
  pane.show(claudeBox(''));
  await settled();
  pane.show(claudeBox('next draft typed in Claude'));
  await waitFor(()=>expect(box().value).toBe('next draft typed in Claude'));
  expect(inputs()).toHaveLength(1);
});

it('takes the text typed in the agent input box into the draft, caret at the end, and keeps what is typed on after it',async()=>{
  const pane=paneScreen(claudeBox('hello wor'));mount({screen:pane.source,conversation:mirrorOf('/mirror/a.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  expect(box().selectionStart).toBe(9);expect(document.querySelector('.agent-composer-note')).toBeNull();
  type('hello world');
  // The same box read again changes nothing; the composer was typed in last.
  pane.show(claudeBox('hello wor'));await settled();expect(box().value).toBe('hello world');
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  expect(box().value).toBe('hello world');expect(inputs()).toHaveLength(0);
  expect(screen.getByText(t('agentMirrorSubmitUnverified'))).toBeTruthy();
  pane.show(claudeBox('hello world'));await settled();
  fireEvent.click(sendButton());
  await waitFor(()=>expect(box().value).toBe(''));
  expect(inputs()[0].input).toEqual({kind:'submit_mirrored_prompt',text:'hello world',seen:claudeBox('hello world').slice(1)});
  // The box shows the sent text for a moment, then is empty: neither comes back into the composer.
  pane.show(claudeBox('hello world'));await settled();expect(box().value).toBe('');
  pane.show(claudeBox('Try "fix lint errors"'));await settled();expect(box().value).toBe('');
});

it.each(['visible','clipped'])('sends the %s Claude frame through host verification without another paste',async(kind)=>{
  const rule='─'.repeat(100), mark='─── ↑ 2 more ';
  const text='first answer\nsecond answer\nvisible suffix';
  const frame=kind==='visible'
    ?[rule,'❯ first answer','  second answer','  visible suffix',rule,'  ⏸ manual mode on']
    :[mark+'─'.repeat(rule.length-mark.length),'  visible suffix',rule,'  ⏸ manual mode on'];
  const pane=paneScreen(frame);
  mount({screen:pane.source,conversation:mirrorOf(`/mirror/${kind}.jsonl`)});
  if(kind==='clipped')type(text);
  await waitFor(()=>expect(box().value).toBe(text));
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(inputs()[0].input).toEqual({kind:'submit_mirrored_prompt',text,seen:frame});
});

it('never overwrites text typed in the composer, and says nothing',async()=>{
  const pane=paneScreen(claudeBox('Try "write tests"'));mount({screen:pane.source,conversation:mirrorOf('/mirror/b.jsonl')});
  await settled();expect(box().value).toBe('');
  type('mine');pane.show(claudeBox('theirs'));
  await settled();expect(box().value).toBe('mine');expect(document.querySelector('.agent-composer-note')).toBeNull();
});

it('mirrors nothing while a dialog is open, a composition is open, or in another conversation',async()=>{
  const pane=paneScreen(dialogScreen('trust'));mount({screen:pane.source,conversation:mirrorOf('/mirror/c.jsonl')});
  await settled();expect(box().value).toBe('');
  fireEvent.compositionStart(box());pane.show(claudeBox('typed in the terminal'));await settled();expect(box().value).toBe('');
  fireEvent.compositionEnd(box());
  await waitFor(()=>expect(box().value).toBe('typed in the terminal'));
  cleanup();
  mount({screen:paneScreen(claudeBox('')).source,conversation:mirrorOf('/mirror/d.jsonl')});
  await settled();expect(box().value).toBe('');
});

// Claude Code's suggested next prompt is drawn faint in its empty input box (row 2 of `claudeBox`): the composer's placeholder, never a draft.
it('shows the faint suggestion as the placeholder without mirroring it, takes it with Tab, and sends it as a typed draft',async()=>{
  const pane=paneScreen(claudeBox('commit this'),[2]);mount({screen:pane.source,conversation:mirrorOf('/suggest/a.jsonl')});
  await waitFor(()=>expect(box().placeholder).toBe('commit this'));
  await settled();expect(box().value).toBe('');expect(document.querySelector('.agent-composer-note')).toBeNull();
  expect(screen.getByRole('button',{name:t('agentComposerUseSuggestionOf',{text:'commit this'})})).toBeTruthy();
  fireEvent.keyDown(box(),{key:'Tab'});
  expect(box().value).toBe('commit this');expect(box().selectionStart).toBe(11);
  expect(screen.queryByRole('button',{name:t('agentComposerUseSuggestionOf',{text:'commit this'})})).toBeNull();
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect((inputs()[0].input as {text:string}).text).toBe('commit this'));
});

it('takes the suggestion with Right Arrow or the Use suggestion chip, and leaves other keys alone',async()=>{
  const pane=paneScreen(claudeBox('commit this'),[2]);mount({screen:pane.source,conversation:mirrorOf('/suggest/b.jsonl')});
  await waitFor(()=>expect(box().placeholder).toBe('commit this'));
  fireEvent.keyDown(box(),{key:'Tab',shiftKey:true});fireEvent.keyDown(box(),{key:'ArrowLeft'});expect(box().value).toBe('');
  fireEvent.keyDown(box(),{key:'ArrowRight'});expect(box().value).toBe('commit this');
  type('');
  await waitFor(()=>expect(screen.getByRole('button',{name:t('agentComposerUseSuggestionOf',{text:'commit this'})})).toBeTruthy());
  fireEvent.click(screen.getByText(t('agentComposerUseSuggestion')));
  expect(box().value).toBe('commit this');
});

it('drops the suggestion when the agent starts a turn, and offers none for text typed in the terminal, a backend without faint cells or a draft',async()=>{
  const pane=paneScreen(claudeBox('commit this'),[2]);mount({screen:pane.source,conversation:mirrorOf('/suggest/c.jsonl')});
  await waitFor(()=>expect(box().placeholder).toBe('commit this'));
  type('mine');expect(box().placeholder).toBe(t('agentComposerLabel'));type('');expect(box().placeholder).toBe('commit this');
  pane.show(claudeBox(''),[]);
  await waitFor(()=>expect(box().placeholder).toBe(t('agentComposerLabel')));
  expect(screen.queryByText(t('agentComposerUseSuggestion'))).toBeNull();
  // The same words, not faint: typed in the terminal, so mirrored.
  pane.show(claudeBox('commit this'),[]);
  await waitFor(()=>expect(box().value).toBe('commit this'));
  cleanup();
  mount({screen:paneScreen(claudeBox('commit this')).source,conversation:mirrorOf('/suggest/d.jsonl')});
  await waitFor(()=>expect(box().value).toBe('commit this'));expect(box().placeholder).toBe(t('agentComposerLabel'));
});

// Text typed in the composer is written into the agent's input box once it has settled (Agent to TUI), without Enter.
const afterSettle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,900));});
const emptiesOnClear=(pane:ReturnType<typeof paneScreen>)=>vi.mocked(invoke).mockImplementation((command,args)=>{
  const input=(args as {action:{kind:string;input?:{kind:string}}}).action.input;
  if(input?.kind==='clear_input')pane.show(claudeBox('Try "fix lint errors"'));
  return tmuxChatReply(command,args);
});

it('writes the OpenCode draft through tmux without sending and reads the result back',async()=>{
  const rows=dialogScreen('opencode-input-typed-h');
  const pane=paneScreen(rows);
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const input=(args as {action:{input?:{kind:string;text?:string}}}).action.input;
    if(input?.kind==='clear_input')pane.show(dialogScreen('opencode-input-empty-h'));
    if(input?.kind==='insert')pane.show(rows.map(row=>row.replace('hello wor',input.text!)));
    return tmuxChatReply(command,args);
  });
  mount({screen:pane.source,conversation:{agent:'opencode',path:'/owned/opencode.db',transcriptSessionId:'ses_mirror',report:{sessionId:'ses_mirror',agent:'OpenCode',paneId:'%3'}}});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('hello');
  await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([expect.objectContaining({kind:'clear_input',lines:1}),{kind:'insert',text:'hello'}]));
  // The clear may move to End first; both key sequences were verified on OpenCode.
  expect([undefined,true]).toContain((inputs()[0].input as {end?:true}).end);
  await afterSettle();expect(box().value).toBe('hello');expect(inputs()).toHaveLength(2);
});

it('empties the input box and pastes the composer text into it, once, when the text is cut short',async()=>{
  const pane=paneScreen(claudeBox('hello wor'));emptiesOnClear(pane);
  mount({screen:pane.source,conversation:mirrorOf('/mirror/e.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('hello');
  await waitFor(()=>expect(inputs().map(action=>(action.input as {kind:string}).kind)).toEqual(['clear_input','insert']));
  expect(inputs().map(action=>action.input)).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'insert',text:'hello'}]);
  expect(inputs().map(action=>action.operation)).toEqual([1,2]);
  await afterSettle();expect(inputs()).toHaveLength(2);expect(box().value).toBe('hello');
});

it('pastes only the added text when the composer continues the box, silently',async()=>{
  const pane=paneScreen(claudeBox('hello wor'));
  let release:()=>void=()=>undefined;
  vi.mocked(invoke).mockImplementation(async(command,args)=>{
    const input=(args as {action:{input?:{kind:string;text?:string}}}).action.input;
    if(input?.kind==='insert')await new Promise<void>(resolve=>{release=resolve;});
    if(input?.kind==='insert')pane.show(claudeBox(`hello wor${input.text}`));
    return tmuxChatReply(command,args);
  });
  mount({screen:pane.source,conversation:mirrorOf('/mirror/append.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('hello world');
  await waitFor(()=>expect(inputs()).toHaveLength(1));
  expect(document.querySelector('.agent-composer-note')).toBeNull();
  release();
  expect(inputs().map(action=>action.input)).toEqual([{kind:'insert',text:'ld'}]);
  await waitFor(()=>expect(sendButton().disabled).toBe(false));expect(box().value).toBe('hello world');
});

// The screen shows no blank at the end of a row, so a box that holds `hello ` reads as `hello` (#5745).
it('keeps the box in step across a pause at a space, and takes that draft back to send it',async()=>{
  const pane=paneScreen(claudeBox('hello'));let held='hello';
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const input=(args as {action:{input?:{kind:string;text?:string}}}).action.input;
    if(input?.kind==='insert')pane.show(claudeBox(held+=input.text));
    if(input?.kind==='clear_input'){held='';pane.show(claudeBox('Try "fix lint errors"'));}
    return tmuxChatReply(command,args);
  });
  await bound({screen:pane.source,conversation:mirrorOf('/mirror/trailing.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello'));
  for(const draft of ['hello ','hello world ']){type(draft);await afterSettle();expect(box().value).toBe(draft);}
  expect(inputs().map(action=>action.input)).toEqual([{kind:'insert',text:' '},{kind:'insert',text:'world '}]);
  expect(document.querySelector('.agent-composer-note')).toBeNull();
  fireEvent.click(sendButton());
  await waitFor(()=>expect(inputs().slice(2).map(action=>action.input)).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'send',text:'hello world '}]));
});

it('clears from the end of the line when the box caret is in the middle of its text',async()=>{
  const pane=paneScreen(claudeBox('hello wXYor'),undefined,{x:10,y:2});emptiesOnClear(pane);
  mount({screen:pane.source,conversation:mirrorOf('/mirror/middle.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wXYor'));
  type('hello wXYorld');
  await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'insert',text:'hello wXYorld'}]));
});

it('asks tmux to prove bracketed paste before clearing the box for a draft with a line break (#2536)',async()=>{
  const pane=paneScreen(claudeBox('hello wor'));emptiesOnClear(pane);
  mount({screen:pane.source,conversation:mirrorOf('/mirror/multiline.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('one\ntwo');
  await waitFor(()=>expect(inputs()[0]?.input).toEqual({kind:'clear_input',lines:1,end:true,paste:true}));
});

it('writes into an empty box without clearing it, and clears a box for an emptied composer',async()=>{
  const pane=paneScreen(claudeBox('Try "write tests"'));emptiesOnClear(pane);
  mount({screen:pane.source,conversation:mirrorOf('/mirror/f.jsonl')});
  await settled();type('draft');
  await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'insert',text:'draft'}]));
  pane.show(claudeBox('draft'));type('');
  await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'insert',text:'draft'},{kind:'clear_input',lines:1,end:true}]));
});

it('leaves the box alone when it holds text typed there since the last sync, or cannot be read',async()=>{
  const pane=paneScreen(claudeBox('Try "write tests"'));emptiesOnClear(pane);
  mount({screen:pane.source,conversation:mirrorOf('/mirror/g.jsonl')});
  await settled();type('mine');pane.show(claudeBox('theirs'));
  await afterSettle();expect(inputs()).toEqual([]);expect(box().value).toBe('mine');
  cleanup();
  const dialog=paneScreen(dialogScreen('trust'));emptiesOnClear(dialog);
  mount({screen:dialog.source,conversation:mirrorOf('/mirror/h.jsonl')});
  type('mine');await afterSettle();expect(inputs()).toEqual([]);
});

it('clears twice and pastes over a box that does not move, keeps the draft when the paste does not show, and writes again as the person types on',async()=>{
  const pane=paneScreen(claudeBox('left of the caret'));
  mount({screen:pane.source,conversation:mirrorOf('/mirror/i.jsonl')});
  await waitFor(()=>expect(box().value).toBe('left of the caret'));
  type('left of the');
  await waitFor(()=>expect(inputs().map(action=>(action.input as {kind:string}).kind)).toEqual(['clear_input','clear_input','insert']),{timeout:5000});
  await settled();expect(box().value).toBe('left of the');
  emptiesOnClear(pane);
  type('left of');
  await waitFor(()=>expect(inputs().map(action=>(action.input as {kind:string}).kind)).toEqual(['clear_input','clear_input','insert','clear_input','insert']));
});

// Zellij and Herdr take the same write through their own commands, which check the pane before each one.
const boxInputs=(calls:ReturnType<typeof agentInputs>)=>calls.map(args=>(args as {input:unknown}).input);
const emptiesOnClearFor=(pane:ReturnType<typeof paneScreen>)=>(args:unknown)=>{
  if((args as {input:{kind:string}}).input.kind==='clear_input')pane.show(claudeBox('Try "fix lint errors"'));
  return null;
};

it('writes the composer text into a Zellij pane with the pane-checked clear and paste, without Enter',async()=>{
  const pane=paneScreen(claudeBox('hello wor'));zellij(emptiesOnClearFor(pane));
  mountZellij({screen:pane.source,conversation:mirrorOf('/mirror/zellij-a.jsonl')});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('hi there\nsecond line');
  await waitFor(()=>expect(boxInputs(zellijInputs())).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'insert',text:'hi there\nsecond line'}]));
  expect(zellijInputs().map(args=>(args as {target:unknown}).target)).toEqual([zellijTarget,zellijTarget]);
  await afterSettle();expect(zellijInputs()).toHaveLength(2);
});

// A failed stock write is tried again after a pause; a composition holds that retry back, and Send must not wait for it (#1840).
it('sends on the first tap from a composition opened while a failed Zellij draft write waits for its retry',async()=>{
  let failures=1;
  const pane=paneScreen(claudeBox('Try "write tests"'));
  zellij(args=>{if((args as {input:{kind:string}}).input.kind==='insert'&&failures-->0)throw {kind:'zellij_chat',message:'Zellij did not answer'};return null;});
  mountZellij({screen:pane.source,conversation:mirrorOf('/mirror/zellij-retry.jsonl')});
  await settled();type('draft');
  await waitFor(()=>expect(sendButton().disabled).toBe(true),{timeout:3000});
  box().focus();fireEvent.compositionStart(box());
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(boxInputs(zellijInputs()).map(input=>(input as {kind:string}).kind)).toEqual(['insert','send']));
});

it('writes into an empty Zellij box without clearing, and writes nothing when Zellij refuses the pane',async()=>{
  const pane=paneScreen(claudeBox('Try "write tests"'));zellij();
  mountZellij({screen:pane.source,conversation:mirrorOf('/mirror/zellij-b.jsonl')});
  await settled();type('draft');
  await waitFor(()=>expect(boxInputs(zellijInputs())).toEqual([{kind:'insert',text:'draft'}]));
  cleanup();
  zellij(()=>{throw {kind:'zellij_chat_stale',message:'The Zellij pane no longer runs this agent'};});
  mountZellij({screen:paneScreen(claudeBox('Try "write tests"')).source,conversation:mirrorOf('/mirror/zellij-c.jsonl')});
  await settled();type('draft');await afterSettle();
  expect(box().value).toBe('draft');expect(document.querySelector('.agent-composer-note')).toBeNull();
});

it('writes the composer text into a stock Herdr pane through Herdr\'s own pane-checked commands, and nothing without the pane target',async()=>{
  const path='abcdefab-1234-4234-8234-123456789abc';
  const pane=paneScreen(claudeBox('hello wor'));stockHerdr(emptiesOnClearFor(pane));
  mountStock({screen:pane.source,conversation:{...stockConversation,path}});
  await waitFor(()=>expect(box().value).toBe('hello wor'));
  type('hi there');
  await waitFor(()=>expect(boxInputs(agentInputs())).toEqual([{kind:'clear_input',lines:1,end:true},{kind:'insert',text:'hi there'}]));
  expect(agentInputs().map(args=>(args as {target:unknown}).target)).toEqual([{...stockTarget,agentSessionId:path},{...stockTarget,agentSessionId:path}]);
  cleanup();
  vi.mocked(invoke).mockClear();stockHerdr();
  mountStock({screen:paneScreen(claudeBox('')).source,conversation:{...stockConversation,path:'bbbbbbbb-1234-4234-8234-123456789abc'},proof:{...stockProof,pane:'other'}});
  await settled();type('nowhere');await afterSettle();
  expect(agentInputs()).toEqual([]);
});

it('writes nothing while an IME composition is open',async()=>{
  const pane=paneScreen(claudeBox(''));
  mount({screen:pane.source,conversation:mirrorOf('/mirror/j.jsonl')});
  await settled();fireEvent.compositionStart(box());type('にほん');await afterSettle();expect(inputs()).toEqual([]);
});

// Drafts are stored per host, agent and the agent's own session, so they outlive a reload, a reconnect and a switch of conversation.
const stored=()=>JSON.parse(localStorage.getItem('lazysh.agentDrafts.v1') ?? '{}') as Record<string,{text:string;attachments:{path:string}[]}>;
const other={...conversation,path:'/home/owner/.claude/projects/work/b.jsonl',report:{...conversation.report,sessionId:'s2'}};

it('keeps a draft in storage after a short delay and shows it again in a new page run',async()=>{
  vi.useFakeTimers({shouldAdvanceTime:true});
  try {
    mount();type('half a thought');
    expect(Object.values(stored())).toEqual([]);
    await act(async()=>{await vi.advanceTimersByTimeAsync(400);});
    expect(Object.values(stored()).map(row=>row.text)).toEqual(['half a thought']);
    cleanup();
  } finally {vi.useRealTimers();}
  mount();
  expect(box().value).toBe('half a thought');
  expect(document.activeElement).not.toBe(box());
});

it('keeps unsaved edits with a native storage warning until the write succeeds',()=>{
  const props=own();mount(props);type('older');act(flushDrafts);
  const failed=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new DOMException('full','QuotaExceededError');});
  try {
    const text='recent 😀\n'.repeat(8000);
    type(text);act(flushDrafts);
    expect(screen.getByText(t('agentDraftStorageFailed'))).toBeTruthy();
    cleanup();mount(props);
    expect(box().value===text).toBe(true);
    expect(screen.getByText(t('agentDraftStorageFailed'))).toBeTruthy();
    failed.mockRestore();act(flushDrafts);
    expect(screen.queryByText(t('agentDraftStorageFailed'))).toBeNull();
    expect(Object.values(stored()).some(row=>row.text===text)).toBe(true);
  } finally {failed.mockRestore();act(flushDrafts);}
});

it('writes the draft at once when the page goes to the background',()=>{
  mount();type('typed just now');
  expect(Object.values(stored())).toEqual([]);
  flushDrafts();
  expect(Object.values(stored()).map(row=>row.text)).toEqual(['typed just now']);
});

it('keeps each conversation, host and agent draft apart and recovers it after a switch',()=>{
  mount();type('for s1');
  cleanup();mount({conversation:other});
  expect(box().value).toBe('');type('for s2');
  cleanup();mount();expect(box().value).toBe('for s1');
  cleanup();mount({conversation:other});expect(box().value).toBe('for s2');
  cleanup();mount({hostId:'host-b'});expect(box().value).toBe('');
});

it('recovers the draft of the same agent conversation under a new connection',()=>{
  mount({sessionId:'ssh-1'});type('keep me');
  cleanup();mount({sessionId:'ssh-2'});
  expect(box().value).toBe('keep me');
});

it('drops the stored draft once it is sent',async()=>{
  await bound();type('first');flushDrafts();expect(Object.keys(stored())).toHaveLength(1);
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await waitFor(()=>expect(box().value).toBe(''));
  expect(stored()).toEqual({});
});

it('keeps the stored draft when the send fails',async()=>{
  await bound();type('first');flushDrafts();
  const reply=vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation((command,args,options)=>(args as {action?:{kind:string}}).action?.kind==='input' ? Promise.reject({kind:'disconnected',message:'Session closed'}) : reply(command,args,options));
  await waitFor(()=>expect(sendButton().disabled).toBe(false));fireEvent.click(sendButton());
  await screen.findByRole('alert');
  expect(box().value).toBe('first');expect(Object.values(stored()).map(row=>row.text)).toEqual(['first']);
});

it('does not store a recalled earlier prompt over the draft',()=>{
  mount();type('mine');flushDrafts();
  fireEvent.keyDown(box(),{key:'ArrowUp'});flushDrafts();
  expect(Object.values(stored()).map(row=>row.text)).toEqual(['mine']);
});

it('restores an uploaded file with its token and drops a token whose file record is lost',async()=>{
  const props=own(),sent=(mount(props),uploads());
  fireEvent.paste(box(),{clipboardData:{files:[png('before.png')]}});
  await waitFor(()=>expect(box().value).toBe('[Image #1] '));
  flushDrafts();expect(sent).toEqual(['before.png']);
  const [[key,row]]=Object.entries(stored());
  cleanup();mount(props);
  expect(box().value).toBe('[Image #1] ');
  expect(chips().map(text=>text?.replace(/\s+/g,' '))).toEqual(['[Image #1] before.png']);
  cleanup();
  localStorage.setItem('lazysh.agentDrafts.v1',JSON.stringify({[key]:{...row,text:`see ${row.text}`,attachments:[{kind:'image',name:'before.png'}]}}));
  mount(props);
  expect(box().value.trim()).toBe('see');
  expect(chips()).toEqual([]);
});

// jsdom has no layout: a field whose text is taller than its box is played by these two sizes.
function overflowing(on:boolean) {
  for(const [name,value] of [['scrollHeight',400],['clientHeight',on?100:400]] as const)Object.defineProperty(HTMLTextAreaElement.prototype,name,{configurable:true,get:()=>value});
}
afterEach(()=>{for(const name of ['scrollHeight','clientHeight'])Reflect.deleteProperty(HTMLTextAreaElement.prototype,name);});
const expandButton=()=>screen.queryByRole('button',{name:t('agentComposerExpand')});
const ready=()=>waitFor(()=>expect(actions().map(action=>action.kind)).toContain('bind')).then(()=>waitFor(()=>expect(screen.queryByText(t('chatTerminalPending'))).toBeNull()));

it('offers the full-screen editor only once the draft is taller than its field',async()=>{
  overflowing(false);mount();await ready();type('one line');expect(box().closest('.agent-composer')!.hasAttribute('data-capped')).toBe(false);
  cleanup();flushDrafts();localStorage.clear();overflowing(true);mount();await ready();expect(box().closest('.agent-composer')!.hasAttribute('data-capped')).toBe(false);type('a long\nprompt');
  expect(box().closest('.agent-composer')!.hasAttribute('data-capped')).toBe(true);expect(expandButton()!.getAttribute('aria-expanded')).toBe('false');
});

it('expands the same field with its text, caret and focus, and Escape collapses it with the draft intact and the focus back on the field',async()=>{
  overflowing(true);const {view}=mount();await ready();
  const sibling=document.createElement('p');view.container.append(sibling);
  type('first\nsecond\nthird');const field=box();field.setSelectionRange(8,8);
  fireEvent.click(expandButton()!);
  const layer=screen.getByRole('dialog',{name:t('agentComposerTitle')});
  expect(layer.getAttribute('aria-modal')).toBe('true');expect(box()).toBe(field);expect(field.value).toBe('first\nsecond\nthird');expect(field.selectionStart).toBe(8);
  expect(document.activeElement).toBe(field);
  // The page behind it takes no focus while it is open.
  expect(sibling.hasAttribute('inert')).toBe(true);
  // The controls of the composer are the editor's controls.
  for(const name of [t('agentComposerSend'),t('chatAddAttachment'),t('agentComposerCollapse')])expect(within(layer).getByRole('button',{name})).toBeTruthy();
  fireEvent.keyDown(field,{key:'Escape'});
  expect(screen.queryByRole('dialog')).toBeNull();expect(box()).toBe(field);expect(field.value).toBe('first\nsecond\nthird');expect(field.selectionStart).toBe(8);
  expect(document.activeElement).toBe(field);expect(expandButton()).not.toBeNull();expect(sibling.hasAttribute('inert')).toBe(false);
});

it('closes on the Android Back, and a slash palette takes the first Escape',async()=>{
  overflowing(true);mount();await ready();
  type('/');fireEvent.click(expandButton()!);expect(screen.getByRole('listbox')).toBeTruthy();
  fireEvent.keyDown(box(),{key:'Escape'});expect(screen.queryByRole('listbox')).toBeNull();expect(screen.getByRole('dialog')).toBeTruthy();
  const back=new Event('lazysh-workspace-back',{cancelable:true});
  act(()=>{window.dispatchEvent(back);});
  expect(back.defaultPrevented).toBe(true);expect(screen.queryByRole('dialog')).toBeNull();
  const unhandled=new Event('lazysh-workspace-back',{cancelable:true});window.dispatchEvent(unhandled);expect(unhandled.defaultPrevented).toBe(false);
});

it('sends from the editor, clears the draft and closes the layer',async()=>{
  overflowing(true);mount();await ready();
  type('Add a test');fireEvent.click(expandButton()!);
  await waitFor(()=>expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(()=>expect(box().value).toBe(''));
  expect(inputs()).toEqual([expect.objectContaining({input:{kind:'send',text:'Add a test'}})]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps an unverified conversation draft native and reconnects without staging, mirroring or sending',async()=>{
  const staged=vi.fn();window.addEventListener('lazysh-prompt-draft',staged as EventListener);
  let wrong=true;
  vi.mocked(invoke).mockImplementation((command,args)=>((args as {action:{kind:string}}).action.kind==='snapshot'&&wrong)
    ?Promise.resolve({...tmuxChatSnapshot,destination:{...tmuxChatTarget,paneId:'%9'}}):tmuxChatReply(command,args));
  try{
    mount({screen:paneScreen(claudeBox('')).source,conversation:mirrorOf('/mirror/reconnect.jsonl')});
    const notice=await screen.findByRole('alert');type('keep here');
    expect(within(notice).queryByRole('button',{name:t('chatStage')})).toBeNull();
    expect(within(notice).queryByRole('button',{name:t('chatOpenTerminal')})).toBeNull();
    wrong=false;
    fireEvent.click(within(notice).getByRole('button',{name:t('agentReceiptInputReconnect')}));
    await waitFor(()=>expect(sendButton().disabled).toBe(false));await afterSettle();
    expect(actions().filter(action=>action.kind==='snapshot')).toHaveLength(2);
    expect(box().value).toBe('keep here');expect(inputs()).toEqual([]);expect(staged).not.toHaveBeenCalled();
    fireEvent.click(sendButton());await waitFor(()=>expect(box().value).toBe(''));
    expect(inputs()).toEqual([expect.objectContaining({input:{kind:'send',text:'keep here'}})]);
  }finally{window.removeEventListener('lazysh-prompt-draft',staged as EventListener);}
});

it('keeps manual destination errors native without a terminal handoff',async()=>{
  vi.mocked(invoke).mockRejectedValue({kind:'tmux_chat_stale',message:'changed'});
  mount({proof:undefined,stage:false});
  type('manual draft');fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));
  const notice=await screen.findByRole('alert');
  expect(within(notice).getByText(t('agentNoticeChanged'))).toBeTruthy();
  expect(screen.queryByText(t('chatTerminalFallback'))).toBeNull();
  expect(within(notice).getByRole('button',{name:t('agentReceiptInputReconnect')})).toBeTruthy();
  expect(box().value).toBe('manual draft');expect(inputs()).toEqual([]);
});

it('mirrors a ten-line Claude draft in guarded chunks and holds Send until readback completes',async()=>{
  const rowsFor=(value:string)=>{const lines=value.split('\n').map((line,index)=>index===0?`❯ ${line}`:`  ${line}`);return [...Array(50-lines.length-3).fill(''),'─'.repeat(100),...lines,'─'.repeat(100),'  ⏵⏵ auto mode on (shift+tab to cycle)'];};
  const caret={x:2,y:47};
  const pane=paneScreen(rowsFor(''),undefined,caret);let shown='';
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const input=(args as {action:{input?:{kind:string;text?:string}}}).action.input;
    if(input?.kind==='insert'){
      shown+=input.text;
      caret.x=2+shown.slice(shown.lastIndexOf('\n')+1).length;
      pane.show(rowsFor(shown));
    }
    return tmuxChatReply(command,args);
  });
  mount({screen:pane.source,conversation:mirrorOf('/mirror/long-chunks.jsonl')});
  const draft=Array.from({length:10},(_,i)=>`Owned draft line ${i+1}`).join('\n');type(draft);
  await waitFor(()=>expect(sendButton().disabled).toBe(true));
  await waitFor(()=>expect(shown).toBe(draft),{timeout:5000});
  await waitFor(()=>expect(sendButton().disabled).toBe(false),{timeout:5000});
  expect(document.querySelector('.agent-composer-note')).toBeNull();
  expect(inputs().map(action=>(action.input as {kind:string}).kind)).toEqual(Array(5).fill('insert'));
  expect(box().value).toBe(draft);
});

it('keeps a clipped long Claude draft in the native composer without writing any prefix',async()=>{
  const pane=paneScreen([...Array(45).fill(''),...claudeBox('')]);
  mount({screen:pane.source,conversation:mirrorOf('/mirror/long-clipped.jsonl')});
  const draft=('This is an owned synthetic prose draft that stays in the composer. '.repeat(40)).slice(0,2000).trimEnd();
  type(draft);
  await afterSettle();expect(document.querySelector('.agent-composer-note')).toBeNull();
  expect(box().value).toBe(draft);expect(inputs()).toEqual([]);
});

const kinds=()=>inputs().map(action=>(action.input as {kind:string}).kind);
/** One first prompt staged in chunks and committed once, every step naming exactly `source`; nothing else is typed. */
async function expectOneFirstPrompt(draft:string,source:unknown) {
  await waitFor(()=>expect(kinds().at(-1)).toBe('commit_prompt'));
  expect(kinds()).not.toContain('send');
  expect(inputs().filter(action=>(action.input as {kind:string}).kind==='stage_prompt').map(action=>(action.input as {text:string}).text).join('')).toBe(draft);
  expect(inputs().every(action=>JSON.stringify((action as unknown as {source:unknown}).source)===JSON.stringify(source))).toBe(true);
}
/** The first prompt is the only one of its runtime: nothing more is sent, and the draft stays until the conversation echoes it. */
async function expectNoSecondPrompt() {
  await settled();
  type('A second prompt');
  expect(sendButton().disabled).toBe(true);
  expect(kinds().filter(kind=>kind==='commit_prompt')).toHaveLength(1);
}

describe('a fresh pane that has reported nothing',()=>{
  const pid=4242,freshOf=(agent:'claude'|'codex',panePid=pid)=>({agent,path:'',fresh:{paneId:'%3',panePid}});
  const rule='─'.repeat(100),codexEmpty=['',rule,'› Ask Codex to do anything',rule,'  gpt-5.4 default · /owned'];
  const baseline={latest:true,prompts:[],messageIds:[],queued:[]};

  it.each([['claude',claudeBox('')],['codex',codexEmpty]] as const)('stages and commits one first %s prompt from the exact empty editor, naming the pane process',async(agent,rows)=>{
    const pane=paneScreen(rows,undefined,{x:2,y:2}),draft='Explain this repository\nand its tests';
    streamReply('a'.repeat(64));
    mount({conversation:freshOf(agent),screen:pane.source,promptDigests:baseline,stage:false});
    await waitFor(()=>expect(actions().find(action=>action.kind==='bind')).toMatchObject({source:{agent,path:'',view:'fresh',inlineImages:false,panePid:pid}}));
    await sendTyped(draft);
    await expectOneFirstPrompt(draft,{agent,path:'',view:'fresh',inlineImages:false,panePid:pid});
    await expectNoSecondPrompt();
  });

  it('keeps no receipt or draft of a first /status once its dialog is shown',async()=>{
    const pane=paneScreen(codexEmpty,undefined,{x:2,y:2});
    streamReply('a'.repeat(64));
    mount({conversation:freshOf('codex'),screen:pane.source,promptDigests:baseline,stage:false});
    await sendTyped('/status');
    await screen.findByText(t('agentStreamReceiptAwaited'));
    act(()=>publishDialogOpen('ssh',true));
    await waitFor(()=>expect(screen.queryByText(t('agentStreamReceiptAwaited'))).toBeNull());
    act(()=>publishDialogOpen('ssh',false));
    expect(box().value).toBe('');
    expect(document.querySelector('.agent-composer-receipt')).toBeNull();
  });

  it('refuses to send while the editor holds text or a dialog, and writes nothing',async()=>{
    const pane=paneScreen(claudeBox('typed in the terminal'),undefined,{x:2,y:2});
    streamReply('a'.repeat(64));
    mount({conversation:freshOf('claude'),screen:pane.source,promptDigests:baseline,stage:false});
    await waitFor(()=>expect(actions().some(action=>action.kind==='bind')).toBe(true));
    await sendTyped('First prompt');
    await settled();
    expect(inputs()).toEqual([]);
    expect(box().value).toBe('First prompt');
    pane.show(['','Do you trust the files in this folder?','','❯ 1. Yes, proceed','  2. No, exit']);
    fireEvent.click(sendButton());
    await settled();
    expect(inputs()).toEqual([]);
  });

  it('keeps the draft of one process and gives another process of the same pane an empty editor',async()=>{
    const pane=paneScreen(claudeBox(''),undefined,{x:2,y:2});
    const first=mount({conversation:freshOf('claude'),screen:pane.source,promptDigests:baseline,stage:false});
    type('Held for the first process');
    act(flushDrafts);
    first.view.unmount();
    mount({conversation:freshOf('claude',pid+1),screen:pane.source,promptDigests:baseline,stage:false});
    expect(box().value).toBe('');
    cleanup();
    mount({conversation:freshOf('claude'),screen:pane.source,promptDigests:baseline,stage:false});
    expect(box().value).toBe('Held for the first process');
  });

  it('does not write to a pane whose host refuses the process id, and may be tried again once nothing was written',async()=>{
    const pane=paneScreen(claudeBox(''),undefined,{x:2,y:2});
    let refuse=true;
    streamReply('a'.repeat(64));
    const prior=vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command,args)=>{
      const action=(args as {action:{kind:string;input?:{kind:string}}}).action;
      if(refuse&&action.input?.kind==='stage_prompt')return Promise.reject({kind:'tmux_chat_stale'});
      return prior(command,args);
    });
    mount({conversation:freshOf('claude'),screen:pane.source,promptDigests:baseline,stage:false});
    await waitFor(()=>expect(actions().some(action=>action.kind==='bind')).toBe(true));
    await sendTyped('First prompt');
    await waitFor(()=>expect(kinds()).toEqual(['stage_prompt']));
    expect(kinds()).not.toContain('commit_prompt');
    refuse=false;
    // The refusal retired the host's authority: only a new bind, which proves the process id again, takes the prompt.
    fireEvent.click(await screen.findByRole('button',{name:t('agentReceiptInputReconnect')}));
    await waitFor(()=>expect(actions().filter(action=>action.kind==='bind')).toHaveLength(2));
    await waitFor(()=>expect(sendButton().disabled).toBe(false));
    fireEvent.click(sendButton());
    await waitFor(()=>expect(kinds()).toContain('commit_prompt'));
  });
});

describe('a fresh managed Herdr runtime that has reported nothing',()=>{
  const {pane,terminal}=herdrTarget,runtime='c'.repeat(64),digest='a'.repeat(64),draft='Explain this repository\nand its tests';
  const freshOf=(agent:'claude'|'codex'='claude',terminalId=terminal)=>({agent,path:'',fresh:{paneId:pane,terminalId}});
  const stored=(terminalId=terminal)=>draftKey('host-a','claude',drafts.freshName({paneId:pane,terminalId}));
  const baseline={latest:true,prompts:[],messageIds:[],queued:[]};
  const rows=claudeBox('Try something');
  const options={labels:stockLabels,proof:{kind:'herdr' as const,pane,terminal},promptDigests:baseline,stage:false};
  const first=()=>paneScreen(rows,[2],{x:2,y:2}).source;

  it('stages and commits one first prompt, naming the runtime by the running guard and nothing else',async()=>{
    managedStreamReply(digest,runtime);
    mount({...options,conversation:freshOf(),screen:first()});
    await waitFor(()=>expect(actions().find(action=>action.kind==='prepare')).toMatchObject({source:{agent:'claude',path:'',view:'fresh',inlineImages:false}}));
    expect(actions().find(action=>action.kind==='prepare')).not.toHaveProperty('source.panePid');
    await sendTyped(draft);
    await expectOneFirstPrompt(draft,{agent:'claude',path:'',view:'fresh',inlineImages:false});
    expect(readDraft(stored())?.streamReceipt).toMatchObject({phase:'accepted',identity:{herdr:{pane,terminal,promptRuntime:runtime}}});
    await expectNoSecondPrompt();
  });

  it('stages the text Claude Code records, so the report can confirm a tabbed or decomposed prompt',async()=>{
    managedStreamReply(digest,runtime);
    mount({...options,conversation:freshOf(),screen:first()});
    await settled();
    await sendTyped('  cafe\u0301:\n\treturn 1\n\n');
    await expectOneFirstPrompt('  caf\u00e9:\n    return 1',{agent:'claude',path:'',view:'fresh',inlineImages:false});
  });

  it('keeps the full draft and says why when the running guard cannot take a first prompt',async()=>{
    managedStreamReply(digest,runtime,'old');
    mount({...options,conversation:freshOf(),screen:first()});
    await screen.findByText(t('agentFreshStreamUnsupported'));
    type(draft);
    expect(sendButton().disabled).toBe(true);fireEvent.click(sendButton());
    await settled();
    expect(inputs()).toEqual([]);expect(box().value).toBe(draft);
    expect(screen.queryByRole('button',{name:t('chatOpenTerminal')})).toBeNull();
  });

  it('refuses to write while the editor holds text, and writes nothing',async()=>{
    managedStreamReply(digest,runtime);
    mount({...options,conversation:freshOf(),screen:paneScreen(claudeBox('typed in the terminal'),undefined,{x:2,y:2}).source});
    await waitFor(()=>expect(actions().some(action=>action.kind==='prepare')).toBe(true));
    await settled();
    type(draft);
    expect(sendButton().disabled).toBe(false);fireEvent.click(sendButton());
    await settled();
    expect(inputs()).toEqual([]);expect(box().value).toBe(draft);
  });

  it('keeps an unknown first transfer through a reload and blocks a second attempt, also for a changed runtime',async()=>{
    managedStreamReply(digest,runtime,'supported',()=>Promise.reject({kind:'herdr_chat_uncertain'}));
    const mounted=mount({...options,conversation:freshOf(),screen:first()});
    await settled();await sendTyped(draft);
    await screen.findByText(t('agentStreamReceiptUnknown'));
    expect(readDraft(stored())).toMatchObject({text:draft,streamReceipt:{phase:'unknown'}});
    act(flushDrafts);mounted.view.unmount();
    for(const promptRuntime of [runtime,'d'.repeat(64)]){
      managedStreamReply(digest,promptRuntime);
      const again=mount({...options,sessionId:`display-${promptRuntime[0]}`,conversation:freshOf(),screen:first()});
      await settled();
      expect(box().value).toBe(draft);expect(sendButton().disabled).toBe(true);
      again.view.unmount();
    }
    expect(kinds().filter(kind=>kind==='commit_prompt')).toHaveLength(1);
    expect(readDraft(stored())?.streamReceipt).toMatchObject({phase:'unknown'});
  });

  it('gives a replaced runtime an empty editor and never its predecessor draft or receipt',async()=>{
    managedStreamReply(digest,runtime);
    const original=mount({...options,conversation:freshOf(),screen:first()});
    type('Held for the first runtime');act(flushDrafts);original.view.unmount();
    mount({...options,proof:{...options.proof,terminal:'terminal-two'},conversation:freshOf('claude','terminal-two'),screen:first()});
    expect(box().value).toBe('');
    cleanup();
    mount({...options,conversation:freshOf(),screen:first()});
    expect(box().value).toBe('Held for the first runtime');
  });

  it.each(['discard','old guard','changed caret'] as const)('clears a rejected first Codex prompt only through its own spent binding, never renewing the first Send (%s)',async outcome=>{
    const key=draftKey('host-a','codex',drafts.freshName({paneId:pane,terminalId:terminal})),big='x'.repeat(70_000);
    const {marker,seen,recovered}=await rejectManagedCodexPrompt(outcome,key,big,digest,source=>{mount({...options,conversation:freshOf('codex'),screen:source});});
    expect(box().value).toBe(outcome==='old guard'?big:'keep my edited native draft');
    // The first Send of this launch stays spent: clearing the editor never offers another.
    expect(sendButton().disabled).toBe(true);fireEvent.click(sendButton());
    await settled();
    expect(inputs().filter(action=>(action.input as {kind:string}).kind==='discard_rejected_codex_input').map(action=>action.input))
      .toEqual(recovered?[{kind:'discard_rejected_codex_input',provided:marker.provided,seen,x:2,y:1,width:100}]:[]);
    expect(kinds().filter(kind=>kind==='commit_prompt')).toHaveLength(1);
    expect(inputs().filter(action=>(action.input as {kind:string;start?:boolean}).kind==='stage_prompt'&&(action.input as {start?:boolean}).start)).toHaveLength(1);
  });

  describe('when the same runtime reports its conversation',()=>{
    const reported={agent:'claude' as const,path:'/home/owner/.claude/projects/work/first.jsonl',report:{sessionId:'first-session',agent:'Claude Code',paneId:pane},herdr:{herdrSession:'owned',paneId:pane,terminalId:terminal}};
    const into=draftKey('host-a','claude','first-session');
    const afterCommit=async()=>{
      managedStreamReply(digest,runtime);
      const mounted=mount({...options,conversation:freshOf(),screen:first()});
      await settled();await sendTyped(draft);
      await waitFor(()=>expect(kinds().at(-1)).toBe('commit_prompt'));
      act(flushDrafts);mounted.view.unmount();
    };

    it('moves the draft and its receipt there once, and only that conversation\'s exact new prompt settles it',async()=>{
      await afterCommit();
      expect(drafts.adoptFreshReceipt(stored(),into,{path:reported.path,reference:false})).toBe(true);
      expect(readDraft(stored())).toBeUndefined();
      expect(readDraft(into)).toMatchObject({text:draft,streamReceipt:{phase:'accepted',identity:{path:reported.path,reference:false,herdr:{pane,terminal,promptRuntime:runtime}}}});
      expect(drafts.adoptFreshReceipt(stored(),into,{path:reported.path,reference:false})).toBe(false);
      const conversationOptions={...options,conversation:reported,proof:options.proof,stage:true};
      for(const stale of [{latest:true,prompts:[{id:'old',sha256:'b'.repeat(64)}],messageIds:['old'],queued:[]},{latest:false,prompts:[],messageIds:[],queued:[]}]){
        managedStreamReply(digest,runtime);
        const held=mount({...conversationOptions,promptDigests:stale,screen:first()});
        await settled();
        expect(box().value).toBe(draft);expect(sendButton().disabled).toBe(true);
        held.view.unmount();
      }
      managedStreamReply(digest,'e'.repeat(64));
      const other=mount({...conversationOptions,sessionId:'another-process',promptDigests:{latest:true,prompts:[{id:'new',sha256:digest}],messageIds:['new'],queued:[]},screen:first()});
      await settled();
      expect(box().value).toBe(draft);
      other.view.unmount();
      managedStreamReply(digest,runtime);
      mount({...conversationOptions,promptDigests:{latest:true,prompts:[{id:'new',sha256:digest}],messageIds:['new'],queued:[]},screen:first()});
      await waitFor(()=>expect(box().value).toBe(''));
      expect(readDraft(into)?.streamReceipt).toBeUndefined();
    });

    it('never replaces a draft the conversation already has',async()=>{
      await afterCommit();
      saveDraft(into,{text:'typed there first'});act(flushDrafts);
      expect(drafts.adoptFreshReceipt(stored(),into,{path:reported.path,reference:false})).toBe(false);
      expect(readDraft(into)?.text).toBe('typed there first');
      expect(readDraft(stored())).toMatchObject({text:draft,streamReceipt:{phase:'accepted'}});
    });
  });
});

it.each(['exact','edited in the terminal','typed in the terminal'] as const)('sends a mirrored Codex draft once only after taking it back out of its box (%s)',async(box_)=>{
  const rule='─'.repeat(100),codex=(text:string)=>['',rule,`› ${text}`,rule,'  gpt-5.4 default · /owned'];
  const pane=paneScreen(codex('Ask Codex to do anything'),[2]),draft='Review the parser';
  await bound({screen:pane.source,conversation:{...mirrorOf(`/mirror/codex-${box_}.jsonl`),agent:'codex' as const}});
  const fromTerminal=box_==='typed in the terminal';
  if(!fromTerminal){
    type(draft);
    await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'insert',text:draft}]),{timeout:2000});
  }
  pane.show(codex(draft));
  if(fromTerminal)await waitFor(()=>expect(box().value).toBe(draft));
  await settled();await settled();
  if(box_==='edited in the terminal')pane.show(codex(`${draft} now`));
  fireEvent.click(sendButton());
  if(box_==='edited in the terminal'){
    expect(await screen.findByText(t('agentMirrorSubmitUnverified'))).toBeTruthy();
    expect(inputs()).toHaveLength(1);expect(box().value).toBe(draft);return;
  }
  const before=fromTerminal?0:1;
  await waitFor(()=>expect(inputs()).toHaveLength(before+1));
  expect(inputs()[before].input).toMatchObject({kind:'clear_input'});
  pane.show(codex('Ask Codex to do anything'),[2]);
  await waitFor(()=>expect(inputs().map(action=>action.input).slice(before+1)).toEqual([{kind:'send',text:draft}]),{timeout:2000});
});

it.each(['the box empties first','the conversation shows it first'])('clears a mirrored draft that was entered in the terminal when %s (#2536)',async order=>{
  const rows=(text:string)=>['','─'.repeat(30),`❯ ${text}`,'─'.repeat(30),'  ⏵⏵ auto mode on'];
  let text='finish this',notify=()=>{};
  const pane={readRows:(first:number,count:number)=>rows(text).slice(first,first+count),viewport:()=>({top:0,rows:5,length:5,following:true}),
    subscribe:(listener:(event:{type:'output'})=>void)=>{notify=()=>listener({type:'output'});return {dispose:()=>{notify=()=>{};}};}} as unknown as ScreenSource;
  const access=captureAccess(),invoke=bindProtectedInvoke(access);
  const composer=(prompts:string[])=><AgentComposer {...props()} sessionId={order} access={access} invoke={invoke} screen={pane} prompts={prompts}/>;
  const view=render(composer(['finish this']));
  await waitFor(()=>expect(box().value).toBe('finish this'));
  const empty=async()=>{text='';await act(async()=>{notify();await new Promise(resolve=>setTimeout(resolve,200));});};
  const echo=()=>view.rerender(composer(['finish this','finish this']));
  if(order==='the box empties first'){
    await empty();
    // An empty box alone never clears the draft, and neither does the older identical prompt.
    expect(box().value).toBe('finish this');
    echo();
  } else {echo();await empty();}
  await waitFor(()=>expect(box().value).toBe(''));
  expect(readDraft(draftKey('host-a',conversation.agent,'s1'))?.text??'').toBe('');
});

it('takes nothing from and sends nothing to the sub-agent Codex shows, and sends again from the main agent (#4583)',async()=>{
  const main=['','› Ask Codex to do anything','','  gpt-5.4 default · /owned'],draft='Review the parser';
  const pane=paneScreen(dialogScreen('codex-0.180.0-subagents-viewing'),[]);
  await bound({screen:pane.source,conversation:{...mirrorOf('/mirror/codex-subagent.jsonl'),agent:'codex' as const}});
  expect(await screen.findByText(t('agentComposerSubagentShown'))).toBeTruthy();
  await settled();
  expect(box().value).toBe('');
  type(draft);await new Promise(resolve=>setTimeout(resolve,800));
  fireEvent.click(sendButton());await settled();
  expect(inputs()).toHaveLength(0);
  pane.show(main,[1]);
  await waitFor(()=>expect(screen.queryByText(t('agentComposerSubagentShown'))).toBeNull());
  await waitFor(()=>expect(inputs().map(action=>action.input)).toEqual([{kind:'insert',text:draft}]),{timeout:2000});
  expect(box().value).toBe(draft);
});
