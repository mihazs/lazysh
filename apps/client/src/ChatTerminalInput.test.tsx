// @vitest-environment jsdom
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useLayoutEffect,type ComponentProps} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {applyAccessStatus,bindProtectedInvoke,captureAccess} from './access';
import {databaseAgents,isDatabaseAgent,transcriptAgents,type TranscriptAgentId} from './transcriptSources';
import {t,uiI18n} from './i18n/core';
import ChatTerminalInput,{type TerminalControl,parseAsyncOtherEditor,parseTerminalBinding,parseTerminalCycle,parseTerminalDelivered,parseTerminalSnapshot,parseHerdrPrepared,parseHerdrCapabilities,validTerminalSource,validTerminalDraft} from './ChatTerminalInput';

import {herdrCandidate,herdrReceipt,herdrTarget,herdrPrepared,herdrBound,herdrCapabilities,herdrBlockingQuestionCapability,herdrBlockingQuestionPagesCapability,herdrAsyncOtherCapability,herdrChatReply} from './test/herdrChat';
import {confirmChatTerminal as confirm} from './test/confirmChatTerminal';
vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}));
import {tmuxChatSource as source,tmuxChatTarget as target,tmuxChatReceipt as receipt,tmuxChatSnapshot as snapshot,tmuxChatBound as bound,tmuxChatReply as nativeReply,tmuxChatReaderSource} from './test/tmuxChat';
let generation=0;
function access(locked=false) {
  applyAccessStatus({initialized:true,supported:true,enabled:true,reason:'',locked,generation:String(++generation),...(locked?{}:{nonce:'a'.repeat(64)})});
}
function actions(){return vi.mocked(invoke).mock.calls.map(([,args])=>(args as {action:Record<string,unknown>}).action);}
beforeEach(()=>{generation+=10;access();vi.mocked(invoke).mockReset().mockImplementation(nativeReply);});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
function fixture(overrides:Partial<ComponentProps<typeof ChatTerminalInput>>={}) {
  const lease=captureAccess(),sent=vi.fn();
  const props:ComponentProps<typeof ChatTerminalInput>={sessionId:'ssh-display',source,labels:{backend:'tmux' as const,hostLabel:'Connected host',terminalLabel:'Agent terminal'},access:lease,invoke:bindProtectedInvoke(lease),draft:'  你好 😀  ',draftRevision:7,composing:{current:false},onSent:sent,...overrides};
  return {props,sent,view:render(<ChatTerminalInput {...props}/>)};
}
it('keeps the first explicit destination read pending when Choose is pressed as the control mounts',async()=>{
  let resolveSnapshot!:(value:unknown)=>void;
  vi.mocked(invoke).mockImplementationOnce(()=>new Promise(resolve=>{resolveSnapshot=resolve;}));
  const lease=captureAccess();
  function FirstVisibleChoose(){
    useLayoutEffect(()=>screen.getByRole('button',{name:t('chatTerminalChoose')}).click(),[]);
    return <ChatTerminalInput sessionId="ssh-display" source={tmuxChatReaderSource('jcode')}
      labels={{backend:'tmux',hostLabel:'Connected host',terminalLabel:'Agent terminal'}}
      access={lease} invoke={bindProtectedInvoke(lease)} draft="" draftRevision={0} composing={{current:false}} onSent={()=>{}}/>;
  }
  render(<FirstVisibleChoose/>);
  expect(actions()).toEqual([{kind:'snapshot'}]);
  expect(screen.getByRole('button',{name:t('chatTerminalChoose')})).toHaveProperty('disabled',true);
  await act(async()=>resolveSnapshot(snapshot));
  expect(screen.getByRole('button',{name:t('chatTerminalConfirm')})).toBeTruthy();
  expect(actions()).toEqual([{kind:'snapshot'}]);
});
const recordedSources=[source,{...tmuxChatReaderSource('codex'),view:'conversation' as const}];
it.each(['  你好 😀  ', '  first\n\té; \'"$()#{pane_id}\\ 世界\nlast  '].flatMap(draft=>recordedSources.map(reader=>({draft,reader}))))('requires confirmation and sequences exact Send/Stop bytes for $reader.agent / $draft',async ({draft,reader})=>{
  const {sent}=fixture({draft,source:reader});expect(invoke).not.toHaveBeenCalled();expect(screen.getByText(t('chatTerminalPasteNote'))).toBeTruthy();await confirm();
  expect(screen.getByText('Agent terminal')).toBeTruthy();expect(screen.getByText('Agent work')).toBeTruthy();expect(screen.getByText('Claude workspace')).toBeTruthy();
  for(const opaque of [target.generation,target.sessionId,target.windowId,target.paneId,receipt])expect(screen.queryByText(opaque)).toBeNull();
  expect(actions()).toEqual([{kind:'snapshot'},{kind:'bind',destination:target,source:reader}]);
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));await screen.findByText(t('chatTerminalSent'));
  expect(actions()[2]).toEqual({kind:'input',receipt,source:reader,operation:1,input:{kind:'send',text:draft}});
  expect(sent).toHaveBeenCalledExactlyOnceWith(draft,7);
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalStop')}));await screen.findByText(t('chatTerminalStopRequested'));
  expect(actions()[3]).toEqual({kind:'input',receipt,source:reader,operation:2,input:{kind:'request_stop'}});
  expect(sent).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenLastCalledWith('tmux_chat',expect.anything(),{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
});
it.each(['one line','first\n\tsecond'])('retains draft and never retries uncertain input for %j',async draft=>{
  const {sent}=fixture({draft});await confirm();let fail!:(error:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args)=>((args as {action:{kind:string}}).action.kind==='input')?new Promise((_yes,no)=>{fail=no;}):nativeReply(command,args));
  const send=screen.getByRole('button',{name:t('chatTerminalSend')});fireEvent.click(send);fireEvent.click(send);
  await waitFor(()=>expect(actions().filter(action=>action.kind==='input')).toHaveLength(1));
  await act(async()=>{fail({message:'Raw lost acknowledgement'});});
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','Raw lost acknowledgement');expect(screen.getByText(t(draft.includes('\n')?'chatTerminalPasteUncertain':'chatTerminalUncertain'))).toBeTruthy();
  expect(screen.queryByRole('button',{name:t('chatTerminalSend')})).toBeNull();expect(sent).not.toHaveBeenCalled();
  expect(actions().filter(action=>action.kind==='input')).toHaveLength(1);expect(actions().at(-1)).toEqual({kind:'release',receipt});
});
const openCodeStopSource={...tmuxChatReaderSource('opencode'),agent:'opencode' as const,transcriptSessionId:'original-opencode',view:'conversation' as const};
const nativeInputs=()=>actions().filter(action=>action.kind==='input');

it('keeps OpenCode Stop in flight between its two guarded Escapes',async()=>{
  let control:TerminalControl|undefined;
  const {props}=fixture({source:openCodeStopSource,onControl:value=>{control=value;}});
  await confirm();
  vi.useFakeTimers();
  try {
    await act(async()=>{control!.stop();await vi.advanceTimersByTimeAsync(0);});
    expect(nativeInputs().map(action=>action.input)).toEqual([{kind:'request_stop'}]);
    // A competing mirror write can still be waiting for its native acknowledgement when the second Escape is due.
    vi.mocked(invoke).mockImplementation((command,args)=>{
      const action=(args as {action:{input?:{kind:string}}}).action;
      return action.input?.kind==='insert'?new Promise(()=>{}):nativeReply(command,args);
    });
    await act(async()=>{
      void control!.answer({kind:'insert',text:'mirror draft'});
      props.composing.current=true;
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(nativeInputs().map(({receipt,operation,input})=>({receipt,operation,input}))).toEqual(
      [1,2].map(operation=>({receipt,operation,input:{kind:'request_stop'}})));
    expect(control!.busy).toBe(false);
  } finally {vi.useRealTimers();}
});

it('never sends the second OpenCode Escape to a new binding',async()=>{
  let control:TerminalControl|undefined;
  const {props,view}=fixture({source:openCodeStopSource,proves:()=>true,onControl:value=>{control=value;}});
  await waitFor(()=>expect(control?.ready).toBe(true));
  vi.useFakeTimers();
  try {
    await act(async()=>{control!.stop();await vi.advanceTimersByTimeAsync(0);});
    const changed={...openCodeStopSource,transcriptSessionId:'different-session'};
    await act(async()=>{view.rerender(<ChatTerminalInput {...props} source={changed}/>);});
    expect(control?.ready).toBe(true);
    expect(actions()).toContainEqual({kind:'bind',destination:target,source:changed});
    await act(async()=>{await vi.advanceTimersByTimeAsync(400);});
    expect(nativeInputs()).toEqual([{kind:'input',receipt,operation:1,source:openCodeStopSource,input:{kind:'request_stop'}}]);
  } finally {vi.useRealTimers();}
});

it.each(['tmux_chat_invalid','tmux_chat_stale','tmux_chat_busy'])('retires UI authority after native %s without automatic rebind or resend',async kind=>{
  const {sent}=fixture();await confirm();
  vi.mocked(invoke).mockImplementation((command,args)=>((args as {action:{kind:string}}).action.kind==='input')?Promise.reject({kind,message:'Native detail'}):nativeReply(command,args));
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));await screen.findByRole('alert');
  expect(screen.queryByRole('button',{name:t('chatTerminalSend')})).toBeNull();expect(screen.queryByText(t('chatTerminalUncertain'))).toBeNull();
  expect(actions().filter(action=>action.kind==='bind')).toHaveLength(1);expect(actions().filter(action=>action.kind==='input')).toHaveLength(1);expect(sent).not.toHaveBeenCalled();
});
it('names the tmux requirement when the host cannot paste a summary context',async()=>{
  fixture();await confirm();
  vi.mocked(invoke).mockImplementation((command,args)=>((args as {action:{kind:string}}).action.kind==='input')?Promise.reject({kind:'tmux_chat_context_unavailable',message:'Native detail'}):nativeReply(command,args));
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));
  expect((await screen.findByRole('alert')).textContent).toBe(t('chatTerminalContextUnavailable'));expect(screen.queryByText(t('chatTerminalUncertain'))).toBeNull();
});
it('keeps the binding and shows no failure when the host refuses a pick because the pane no longer shows its dialog',async()=>{
  let control:TerminalControl|undefined;
  fixture({onControl:value=>{control=value;}});await confirm();
  const seen=['Select model','1. One','2. Two','Enter to select'];let refuse=true;
  vi.mocked(invoke).mockImplementation((command,args)=>((args as {action:{kind:string}}).action.kind==='input' && refuse && !(refuse=false))?Promise.reject({kind:'tmux_chat_screen',message:'Native detail'}):nativeReply(command,args));
  await act(async()=>{expect(await control!.answer({kind:'pick',rows:1,enter:false,seen})).toBe(false);});
  // Nothing was written, so the destination stands: no alert, no release, and the refused pick consumed no operation number.
  expect(screen.queryByRole('alert')).toBeNull();expect(control!.ready).toBe(true);
  await act(async()=>{expect(await control!.answer({kind:'pick',rows:1,enter:false,seen})).toBe(true);});
  expect(actions().filter(action=>action.kind==='input').map(action=>[action.operation,(action.input as {seen:string[]}).seen])).toEqual([[1,seen],[1,seen]]);
  expect(actions().filter(action=>action.kind==='release')).toEqual([]);
});
it('refuses plain text through a pick-only startup binding before spending an operation',async()=>{
  let control:TerminalControl|undefined;
  fixture({source:{agent:'claude',path:'',view:'dialog',inlineImages:false},onControl:value=>{control=value;}});
  await confirm();await waitFor(()=>expect(control?.ready).toBe(true));
  expect(control?.dialogText).toBe(false);
  await act(async()=>{expect(await control!.answer({kind:'type',text:'/srv/project'})).toBe(false);});
  const seen=['Select model','1. One','2. Two','Enter to select'];
  await act(async()=>{expect(await control!.answer({kind:'pick',rows:0,enter:true,seen})).toBe(true);});
  expect(actions().filter(action=>action.kind==='input')).toEqual([expect.objectContaining({operation:1,input:{kind:'pick',rows:0,enter:true,seen}})]);
});
it.each(['claude','codex'] as const)('takes a secret line from a tmux %s first-run binding, as one guarded kind with the field it was read from',async agent=>{
  let control:TerminalControl|undefined;
  fixture({source:{agent,path:'',view:'dialog',inlineImages:false},onControl:value=>{control=value;}});
  await confirm();await waitFor(()=>expect(control?.ready).toBe(true));
  expect(control?.secretText).toBe(true);
  const seen=['Paste your API key','╭──────╮','│ sk-… │','╰──────╯','Enter to save'];
  await act(async()=>{expect(await control!.answer({kind:'type_secret',text:'sk-test',seen})).toBe(true);});
  expect(actions().filter(action=>action.kind==='input')).toEqual([expect.objectContaining({operation:1,input:{kind:'type_secret',text:'sk-test',seen}})]);
  await act(async()=>{expect(await control!.answer({kind:'type_secret',text:'x'.repeat(1001),seen})).toBe(false);});
});
it('refuses a secret line for a Codex conversation, without spending an operation',async()=>{
  let control:TerminalControl|undefined;
  const seen=['Paste your API key','╭──────╮','│ sk-… │','╰──────╯','Enter to save'];
  fixture({source:{...tmuxChatReaderSource('codex'),view:'conversation'},proves:()=>true,onControl:value=>{control=value;}});
  await waitFor(()=>expect(control?.ready).toBe(true));
  expect(control?.secretText).toBe(false);
  await act(async()=>{expect(await control!.answer({kind:'type_secret',text:'sk-test',seen})).toBe(false);});
  expect(actions().filter(action=>action.kind==='input')).toEqual([]);
});
it('reconnects Codex question controls without replaying the composer draft or an answer',async()=>{
  let control:TerminalControl|undefined;
  const reader={...tmuxChatReaderSource('codex'),view:'conversation' as const};
  vi.mocked(invoke).mockRejectedValueOnce({kind:'tmux_chat_stale',message:'Binding was lost'});
  const {sent}=fixture({source:reader,proves:()=>true,onControl:value=>{control=value;}});
  await waitFor(()=>expect(control?.failed).toBe(true));
  act(()=>control!.rebind!());
  await waitFor(()=>expect(control?.asyncQuestions).toBe(true));
  expect(actions().filter(action=>action.kind==='input')).toEqual([]);
  expect(sent).not.toHaveBeenCalled();
});
it('keeps old-companion and key-shaped raw errors literal with manual fallback',async()=>{
  vi.mocked(invoke).mockRejectedValueOnce({message:'old companion: tmux_chat unavailable'});fixture();
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));expect(await screen.findByRole('alert')).toHaveProperty('textContent','old companion: tmux_chat unavailable');
  expect(screen.getByText(t('chatTerminalFallback'))).toBeTruthy();expect(actions()).toEqual([{kind:'snapshot'}]);
});
it('reads the program the pane runs when the host names it, and a host that predates it',()=>{
  expect(parseTerminalSnapshot({...snapshot,paneCommand:'claude'}).paneCommand).toBe('claude');
  expect(parseTerminalSnapshot(snapshot).paneCommand).toBeUndefined();
});
it('rejects malformed/forged destination, receipt, source and operation shapes',()=>{
  for(const value of [null,{...snapshot,extra:true},{...snapshot,paneIndex:-1},{...snapshot,paneIndex:0x100000000},{...snapshot,paneCommand:'cla\nude'},{...snapshot,paneCommand:7},{...snapshot,paneCommand:'x'.repeat(257)},{...snapshot,sessionName:'x'.repeat(1025)},
    {...snapshot,destination:{...target,paneId:'%1\n'}},{...snapshot,destination:{...target,sessionId:['$1']}},{...snapshot,destination:{...target,generation:'NOT-A-UUID'}}])expect(()=>parseTerminalSnapshot(value)).toThrow();
  for(const value of [{...bound,receipt:'forged'},{...bound,nextOperation:2},{...bound,destination:{...target,paneId:'%4'}},{...bound,unexpected:0}])expect(()=>parseTerminalBinding(value,target)).toThrow();
  for(const nextOperation of [0,1,3,-1,0x100000000])expect(()=>parseTerminalDelivered({kind:'delivered',nextOperation},1)).toThrow();
  expect(parseTerminalDelivered({kind:'delivered',nextOperation:2},1)).toBe(2);
  for(const nextOperation of [2,3,35,0xffffffff,'4'])expect(()=>parseTerminalDelivered({kind:'delivered',nextOperation},1,true)).toThrow();
  expect(parseTerminalDelivered({kind:'delivered',nextOperation:4},1,true)).toBe(4);
  expect(parseTerminalDelivered({kind:'delivered',nextOperation:34},1,true)).toBe(34);
  expect(parseTerminalCycle({kind:'delivered',nextOperation:2,mode:'plan'},1)).toEqual({nextOperation:2,mode:'plan'});
  for(const value of [{kind:'delivered',nextOperation:2},{kind:'delivered',nextOperation:2,mode:'yolo'},{kind:'delivered',nextOperation:3,mode:'plan'},{kind:'delivered',nextOperation:2,mode:'plan',extra:1}])expect(()=>parseTerminalCycle(value,1)).toThrow();
  for(const value of [{...source,agent:'qwen'},{...source,view:'future'},{...source,path:'bad\npath'},{...source,transcriptSessionId:'invented'}])expect(validTerminalSource(value)).toBe(false);
});
it('rejects a malformed input acknowledgement as uncertain and never clears or resends the draft',async()=>{
  const {sent}=fixture();await confirm();vi.mocked(invoke).mockResolvedValueOnce({kind:'delivered',nextOperation:9});
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));await screen.findByRole('alert');
  expect(screen.getByText(t('chatTerminalUncertain'))).toBeTruthy();expect(sent).not.toHaveBeenCalled();expect(actions().filter(action=>action.kind==='input')).toHaveLength(1);
});
it('checks actual UTF-8 limits and malformed Unicode before TextEncoder replacement, preserving spaces',()=>{
  for(const value of ['  literal spaces  ','first\n\tsecond','\n'.repeat(4096),'😀'.repeat(1024),'a'.repeat(4096)])expect(validTerminalDraft(value)).toBe(true);
  for(const value of ['',...['\r','\x00','\x08','\x0b','\x1b','\x7f','\x85','\u2028','\u2029'].map(control=>'a'+control+'b'),'😀'.repeat(1024)+'x','a'.repeat(4097)])expect(validTerminalDraft(value)).toBe(false);
  const encode=vi.spyOn(TextEncoder.prototype,'encode');
  for(const value of ['\ud800','\udfff','a\ud800z'])expect(validTerminalDraft(value)).toBe(false);
  expect(encode).not.toHaveBeenCalled();
});
it('scans an unchanged very large draft once however often a render validates it',()=>{
  const draft='a'.repeat(65537),scan=vi.spyOn(RegExp.prototype,'test'),encode=vi.spyOn(TextEncoder.prototype,'encode');
  for(let call=0;call<10;call++){expect(validTerminalDraft(draft,Infinity)).toBe(true);expect(validTerminalDraft(draft,65536)).toBe(false);}
  expect(scan.mock.calls.filter(([value])=>value===draft)).toHaveLength(2);
  expect(encode).not.toHaveBeenCalled();
  expect(validTerminalDraft(draft+'\x1b',Infinity)).toBe(false);
  expect(validTerminalDraft(draft,Infinity)).toBe(true);
});
it.each(['one line','first\nsecond'])('does not dispatch during IME composition for %j',async draft=>{
  const {props}=fixture({draft});await confirm();props.composing.current=true;
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));fireEvent.click(screen.getByRole('button',{name:t('chatTerminalStop')}));
  expect(actions().filter(action=>action.kind==='input')).toHaveLength(0);
});
const staleCases=(['snapshot','bind','input'] as const).flatMap(kind=>(['source','session','lease','unmount'] as const).flatMap(transition=>(['success','failure'] as const).flatMap(outcome=>(kind==='input'?['one line','first\n\tsecond']:['one line']).map(draft=>({kind,transition,outcome,draft})))));
it.each(staleCases.flatMap(row=>(row.kind==='bind'||row.kind==='input') && (row.transition==='source'||row.transition==='lease') ? recordedSources.map(reader=>({...row,reader})) : [{...row,reader:source}]))('drops stale $reader.agent $kind $outcome after $transition for $draft',async({kind,transition,outcome,draft,reader})=>{
  let finish!:(value:unknown)=>void,fail!:(error:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args)=>((args as {action:{kind:string}}).action.kind===kind)?new Promise((yes,no)=>{finish=yes;fail=no;}):nativeReply(command,args));
  const {props,sent,view}=fixture({draft,source:reader});
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));
  if(kind!=='snapshot')fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalConfirm')}));
  if(kind==='input')fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalSend')}));
  await waitFor(()=>expect(finish).toBeTypeOf('function'));
  if(transition==='source')view.rerender(<ChatTerminalInput {...props} source={{...reader,path:'/different.jsonl'}}/>);
  else if(transition==='session')view.rerender(<ChatTerminalInput {...props} sessionId="ssh-replacement"/>);
  else if(transition==='lease')await act(async()=>{access(true);access();});
  else view.unmount();
  await act(async()=>{if(outcome==='failure')fail({message:'obsolete native detail'});else finish(kind==='snapshot'?snapshot:kind==='bind'?bound:{kind:'delivered',nextOperation:2});});
  expect(sent).not.toHaveBeenCalled();expect(screen.queryByRole('alert')).toBeNull();expect(screen.queryByText(t('chatTerminalSent'))).toBeNull();
  if(kind==='bind' && outcome==='success' && transition!=='lease')await waitFor(()=>expect(actions()).toContainEqual({kind:'release',receipt}));
  if(kind==='input')expect(actions().filter(action=>action.kind==='input')).toHaveLength(1); // Already admitted intent is not recalled by closing the view.
});
it.each(['en','pt-BR','es'])('translates destination actions and retained raw errors without IPC replay in %s',async locale=>{
  const {view}=fixture({draft:'first\n\tsecond'});await confirm();vi.mocked(invoke).mockRejectedValueOnce({message:'chatTerminalStale'});
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));await screen.findByRole('alert');const count=vi.mocked(invoke).mock.calls.length;
  try {await act(async()=>{await uiI18n.changeLanguage(locale);});expect(screen.getByRole('button',{name:t('chatTerminalChoose')})).toBeTruthy();expect(screen.getByRole('alert')).toHaveProperty('textContent','chatTerminalStale');expect(screen.getByText(t('chatTerminalPasteNote'))).toBeTruthy();expect(screen.getByText(t('chatTerminalPasteUncertain'))).toBeTruthy();expect(invoke).toHaveBeenCalledTimes(count);}
  finally {view.unmount();await act(async()=>{await uiI18n.changeLanguage('en');});}
});
it.each(['generation','receipt','sessionId','windowId','paneId'] as const)('rejects a trailing terminator in returned %s before it grants authority',field=>{
  for(const suffix of ['\n','\r\n','\u2028','\u2029']) {
    if(field==='receipt')expect(()=>parseTerminalBinding({...bound,receipt:receipt+suffix},target)).toThrow();
    else expect(()=>parseTerminalSnapshot({...snapshot,destination:{...target,[field]:target[field]+suffix}})).toThrow();
  }
});
it.each([{...bound,nextOperation:2},{...bound,destination:{...target,paneId:'%9'}},{...bound,extra:true}])('does not grant input from malformed bind output and releases the known candidate receipt',async reply=>{
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='bind'?Promise.resolve(reply):nativeReply(command,args));fixture();
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalConfirm')}));
  await screen.findByRole('alert');expect(screen.queryByRole('button',{name:t('chatTerminalSend')})).toBeNull();
  expect(actions()).toContainEqual({kind:'release',receipt});expect(actions().filter(action=>action.kind==='input')).toHaveLength(0);
});
it.each([
  ['en','Text and Enter sent to the confirmed pane.','Escape sent to the confirmed pane. The process may still be running.'],
  ['pt-BR','Texto e Enter enviados ao painel confirmado.','Escape enviado ao painel confirmado. O processo pode continuar em execução.'],
  ['es','Texto y Enter enviados al panel confirmado.','Escape enviado al panel confirmado. El proceso puede seguir en ejecución.'],
])('limits acknowledgement copy to the confirmed pane and an unverified process in %s',async(locale,sent,stop)=>{
  try {
    await uiI18n.changeLanguage(locale);fixture();await confirm();fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));await screen.findByText(sent);
    fireEvent.click(screen.getByRole('button',{name:t('chatTerminalStop')}));await screen.findByText(stop);
  } finally {cleanup();await uiI18n.changeLanguage('en');}
});

it.each(Object.keys(transcriptAgents))('admits explicit Records context for the supported %s adapter',agent=>{
  const value={...source,agent,...(isDatabaseAgent(agent)?{transcriptSessionId:'literal-session'}:{})};
  expect(validTerminalSource(value)).toBe(true);
});

it.each(Object.keys(transcriptAgents) as TranscriptAgentId[])('enforces the native-reader option matrix for %s',agent=>{
  for(const view of ['records','conversation'])for(const inlineImages of [false,true]){
    const context={...tmuxChatReaderSource(agent),view,inlineImages};
    const expected=(view==='records'||['claude','grok-acp','opencode','codex','gemini'].includes(agent)) && (!inlineImages||agent==='claude'||(view==='records'&&['codex','grok-acp'].includes(agent)));
    expect(validTerminalSource(context)).toBe(expected);
  }
});
it('rejects unknown agents and extra selector fields, retaining strict UTF-8 database selectors',()=>{
  for(const agent of ['qwen','future','constructor','__proto__','qoder_ide'])expect(validTerminalSource({...source,agent})).toBe(false);
  for(const transcriptSessionId of [null,undefined,'','invented'])expect(validTerminalSource({...source,transcriptSessionId})).toBe(false);
  for(const agent of databaseAgents){
    expect(validTerminalSource({...source,agent})).toBe(false);
    for(const transcriptSessionId of [null,undefined,'','😀'.repeat(65),'a'.repeat(257),'id\n','id\u0085','\ud800'])expect(validTerminalSource({...source,agent,transcriptSessionId})).toBe(false);
    for(const transcriptSessionId of ['  literal $t(id) 界  ','😀'.repeat(64),'a'.repeat(256)])expect(validTerminalSource({...source,agent,transcriptSessionId})).toBe(true);
  }
});
it('accepts a dialog-only source for Claude Code and Codex alone, with no transcript fields',()=>{
  const dialog={agent:'claude',path:'',view:'dialog',inlineImages:false};
  expect(validTerminalSource(dialog)).toBe(true);
  expect(validTerminalSource({...dialog,agent:'codex'})).toBe(true);
  for(const change of [{agent:'gemini'},{agent:'opencode',transcriptSessionId:'id'},{path:'/owned'},{inlineImages:true},{transcriptSessionId:'id'}])expect(validTerminalSource({...dialog,...change})).toBe(false);
});
it('accepts a fresh source for Claude Code and Codex with one real process id, and reads the pane process the host names',()=>{
  const fresh={agent:'claude',path:'',view:'fresh',inlineImages:false,panePid:4242};
  expect(validTerminalSource(fresh)).toBe(true);
  expect(validTerminalSource({...fresh,agent:'codex'})).toBe(true);
  for(const change of [{agent:'gemini'},{agent:'opencode',transcriptSessionId:'id'},{path:'/owned'},{inlineImages:true},{transcriptSessionId:'id'},{panePid:1},{panePid:0},{panePid:-3},{panePid:1.5},{panePid:'4242'},{panePid:2**32},{panePid:undefined},{startup:true}])expect(validTerminalSource({...fresh,...change})).toBe(false);
  expect(parseTerminalSnapshot({...snapshot,freshPid:4242}).freshPid).toBe(4242);
  expect(parseTerminalSnapshot(snapshot).freshPid).toBeUndefined();
  for(const freshPid of [0,1,-1,1.5,'4242',null])expect(()=>parseTerminalSnapshot({...snapshot,freshPid})).toThrow();
});

const herdrLabels={backend:'herdr' as const,hostLabel:'Original host',terminalLabel:'Original Herdr display'};
function herdrFixture(overrides:Partial<ComponentProps<typeof ChatTerminalInput>>={}) {
  vi.mocked(invoke).mockImplementation(herdrChatReply);
  return fixture({labels:herdrLabels,...overrides});
}
it.each(['prepare','confirm'] as const)('waits for the %s another input of the session left behind, so the host is not asked while it is busy',async stage=>{
  let reply!:(value:unknown)=>void,held=false,pause=true;
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const {kind}=(args as {action:{kind:string}}).action;
    // The host holds the pane from a preparation until the release of what that preparation became.
    if(kind==='release'&&(args as {action:{receipt:string}}).action.receipt===(stage==='prepare'?herdrCandidate:herdrReceipt))held=false;
    if(kind==='prepare') {
      if(held)return Promise.reject({kind:'herdr_chat_busy'});
      held=true;
    }
    if(kind===stage&&pause){pause=false;return new Promise(resolve=>{reply=resolve;});}
    return herdrChatReply(command,args);
  });
  const first=fixture({labels:herdrLabels,proves:()=>true});
  await waitFor(()=>expect(actions().some(action=>action.kind===stage)).toBe(true));
  first.view.unmount();
  let control:TerminalControl|undefined;
  fixture({labels:herdrLabels,proves:()=>true,onControl:value=>{control=value;}});
  await act(async()=>{reply(stage==='prepare'?herdrPrepared:herdrBound);});
  await waitFor(()=>expect(control?.ready).toBe(true));
});
it.each(['prompt_stream_capability','prepare','confirm','capabilities'])('retries a busy %s of the automatic binding without a notice',async busy=>{
  let refused=false,control:TerminalControl|undefined;
  const problems:unknown[]=[];
  herdrFixture({source:{...tmuxChatReaderSource('codex'),view:'conversation'},proves:()=>true,onControl:value=>{control=value;if(value?.problem)problems.push(value.problem);}});
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const {kind}=(args as {action:{kind:string}}).action;
    if(kind===busy&&!refused){refused=true;return Promise.reject({kind:'herdr_chat_busy'});}
    if(kind==='prompt_stream_capability')return Promise.resolve({kind,supported:true});
    return herdrChatReply(command,args);
  });
  await waitFor(()=>expect(control?.ready).toBe(true),{timeout:3000});
  expect(actions().filter(action=>action.kind===busy)).toHaveLength(2);
  expect(problems).toEqual([]);
});
it.each(['old','malformed','current'] as const)('uses only the exact running Herdr feature proof (%s)',async mode=>{
  let control:TerminalControl|undefined;
  const reader={...tmuxChatReaderSource('codex'),view:'conversation' as const};
  herdrFixture({source:reader,onControl:value=>{control=value;}});
  vi.mocked(invoke).mockImplementation((command,args)=>{
    if((args as {action:{kind:string}}).action.kind==='capabilities') {
      if(mode==='old')return Promise.reject({kind:'herdr_chat_unavailable'});
      return Promise.resolve(mode==='malformed'?{...herdrCapabilities,unexpected:true}:herdrCapabilities);
    }
    return herdrChatReply(command,args);
  });
  await confirm();await waitFor(()=>expect(control?.ready).toBe(true));
  const advertised=mode==='current';
  expect(control).toMatchObject({pickSpace:advertised,asyncQuestions:advertised,advancedAsyncQuestions:advertised});
  const seen=['Pick one','1. Yes','Enter to confirm'];
  await act(async()=>{expect(await control!.answer({kind:'pick',rows:0,enter:false,space:true,seen})).toBe(advertised);});
  await act(async()=>{expect(await control!.answer({kind:'pick',rows:0,enter:true,seen})).toBe(true);});
  expect(actions().filter(a=>a.kind==='input').map(a=>a.operation)).toEqual(advertised?[1,2]:[1]);
  expect(actions().filter(a=>a.kind==='release')).toEqual([]);
  expect(control?.ready).toBe(true);
});
it.each(['old','false','malformed','current'] as const)('negotiate blocking notes separately without revoking ordinary Herdr input (%s)',async mode=>{
  let control:TerminalControl|undefined;
  herdrFixture({source:{...tmuxChatReaderSource('codex'),view:'conversation'},onControl:value=>{control=value;}});
  vi.mocked(invoke).mockImplementation((command,args)=>{
    if((args as {action:{kind:string}}).action.kind==='blocking_question_capability'){
      if(mode==='old')return Promise.reject({kind:'herdr_chat_unavailable'});
      if(mode==='malformed')return Promise.resolve({...herdrBlockingQuestionCapability,extra:true});
      return Promise.resolve({...herdrBlockingQuestionCapability,supported:mode==='current'});
    }
    return herdrChatReply(command,args);
  });
  await confirm();await waitFor(()=>expect(control?.ready).toBe(true));
  const supported=mode==='current',seen=['Question','1. Yes','Enter to confirm'];
  expect(control).toMatchObject({pickSpace:true,asyncQuestions:true,blockingNotes:supported});
  await act(async()=>{expect(await control!.answer({kind:'toggle_blocking_notes',seen})).toBe(supported);});
  await act(async()=>{expect(await control!.answer({kind:'pick',rows:0,enter:true,seen})).toBe(true);});
  expect(actions().filter(action=>action.kind==='input').map(action=>action.operation)).toEqual(supported?[1,2]:[1]);
  expect(actions().filter(action=>action.kind==='release')).toEqual([]);
});
it.each([true,false])('requires a separate page proof but keeps single-question input (%s)',async supported=>{
  let control:TerminalControl|undefined;
  herdrFixture({source:{...tmuxChatReaderSource('codex'),view:'conversation'},onControl:value=>{control=value;}});
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='blocking_question_pages_capability'&&!supported?Promise.reject({kind:'herdr_chat_unavailable'}):herdrChatReply(command,args));
  await confirm();await waitFor(()=>expect(control?.ready).toBe(true));
  expect(control).toMatchObject({blockingNotes:true,blockingPages:supported});
  const single=['  Question 1/1 (1 unanswered)','  Color?'],multi=['  Question 1/2 (2 unanswered)','  Color?'];
  await act(async()=>{expect(await control!.answer({kind:'toggle_blocking_notes',seen:single})).toBe(true);});
  await act(async()=>{expect(await control!.answer({kind:'navigate_blocking_question',next:true,seen:multi})).toBe(supported);});
  await act(async()=>{expect(await control!.answer({kind:'toggle_blocking_notes',seen:multi})).toBe(supported);});
  expect(actions().filter(action=>action.kind==='input').map(action=>action.operation)).toEqual(supported?[1,2,3]:[1]);
  expect(actions().filter(action=>action.kind==='release')).toEqual([]);
});
it.each([true,false])('requires the edited Other capability without consuming an ordinary operation (%s)',async supported=>{
  let control:TerminalControl|undefined;
  herdrFixture({source:{...tmuxChatReaderSource('codex'),view:'conversation'},onControl:value=>{control=value;}});
  vi.mocked(invoke).mockImplementation((command,args)=>{
    const kind=(args as {action:{kind:string}}).action.kind;
    if(kind==='async_other_capability'&&!supported)return Promise.reject({kind:'herdr_chat_unavailable'});
    if(kind==='observe_async_other')return Promise.resolve({kind:'async_other',editor:{value:'Mosaic',atEnd:true}});
    return herdrChatReply(command,args);
  });
  await confirm();await waitFor(()=>expect(control?.ready).toBe(true));
  const seen=['• Queued follow-up inputs','  Which color?','    1. Red','  › 2. Mosaic','  enter submit   ^] skip   shift+→ main prompt'];
  expect(Boolean(control?.inspectAsyncOther)).toBe(supported);
  if(supported)await act(async()=>expect(await control!.inspectAsyncOther!(seen)).toEqual({value:'Mosaic',atEnd:true}));
  await act(async()=>expect(await control!.answer({kind:'edit_async_other',key:'clear',seen})).toBe(supported));
  await act(async()=>expect(await control!.answer({kind:'pick',rows:0,enter:true,seen})).toBe(true));
  expect(actions().filter(action=>action.kind==='input').map(action=>action.operation)).toEqual(supported?[1,2]:[1]);
  expect(actions().filter(action=>action.kind==='release')).toEqual([]);
});
it.each(['managed','old','false','malformed','missing runtime','stock','tmux'] as const)('routes Codex discard only through a capable bound conversation (%s)',async mode=>{
  let control:TerminalControl|undefined;
  const reader={...tmuxChatReaderSource('codex'),view:'conversation' as const};
  const stock={herdrSession:'owned',pane:herdrTarget.pane,terminal:herdrTarget.terminal,agent:'codex' as const,agentSessionId:'owned'};
  const options={source:reader,stock,onControl:(value:TerminalControl|undefined)=>{control=value;}};
  const {sent,view,props}=mode==='tmux'?fixture(options):herdrFixture(options);
  const editor={seen:['› [Pasted Content 1100000 chars]'],provided:1_100_000,x:2,y:0,width:80};
  let observed:unknown=editor;
  if(mode!=='tmux')vi.mocked(invoke).mockImplementation((command,args)=>{
    const {action}=(args as {action:{kind:string;operation?:number;input?:{kind:string}}});
    const {kind}=action;
    if(kind==='observe_rejected_codex')return Promise.resolve({kind:'rejected_codex_observed',editor:observed});
    if(kind==='status'&&mode==='stock')return Promise.resolve({kind,available:false});
    if(kind==='prompt_stream_capability')return Promise.resolve({kind,supported:true,...mode!=='old'&&{discardRejectedCodex:mode==='malformed'?'true':mode!=='false'}});
    if((kind==='prepare'||kind==='confirm')&&mode!=='missing runtime'){
      const reply=kind==='prepare'?herdrPrepared:herdrBound;
      return Promise.resolve({...reply,destination:{...reply.destination,promptRuntime:'c'.repeat(64),}});
    }
    if(action.input?.kind==='discard_rejected_codex_input')return Promise.resolve({kind:'delivered',nextOperation:action.operation!+5});
    return herdrChatReply(command,args);
  });
  if(mode==='stock')fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));
  else await confirm();
  await waitFor(()=>expect(control?.ready).toBe(true));
  const expected=mode==='managed'||mode==='tmux';
  expect(control?.discardRejectedCodexInput).toBe(expected);
  expect(Boolean(control?.inspectRejectedCodex)).toBe(mode==='managed');
  const input={kind:'discard_rejected_codex_input' as const,...editor};
  await act(async()=>expect(await control!.answer(input)).toBe(expected));
  expect(actions().filter(action=>action.kind==='input')).toEqual(expected?[{kind:'input',receipt:mode==='tmux'?receipt:herdrReceipt,source:reader,operation:1,input}]:[]);
  if(mode==='managed'){
    expect(await control!.inspectRejectedCodex!(editor.provided)).toEqual(editor);
    expect(actions().at(-1)).toEqual({kind:'observe_rejected_codex',receipt:herdrReceipt,source:reader,provided:editor.provided});
    for(const wrong of [null,{...editor,x:80},{...editor,width:'80'},{...editor,provided:1},{...editor,extra:true}]){
      observed=wrong;
      expect(await control!.inspectRejectedCodex!(editor.provided)).toBeUndefined();
    }
    await act(async()=>expect(await control!.answer({kind:'request_stop'})).toBe(true));
    expect(actions().filter(action=>action.kind==='input').map(action=>action.operation)).toEqual([1,6]);
    const previous=control!;
    view.rerender(<ChatTerminalInput {...props} sessionId="new-ssh-display"/>);
    await confirm();await waitFor(()=>expect(control?.discardRejectedCodexInput).toBe(true));
    await act(async()=>expect(await previous.answer(input)).toBe(false));
    const before=actions().length;
    expect(await previous.inspectRejectedCodex!(editor.provided)).toBeUndefined();
    expect(actions()).toHaveLength(before);
    expect(actions().filter(action=>action.kind==='input').map(action=>action.operation)).toEqual([1,6]);
  }
  expect(sent).not.toHaveBeenCalled();
  expect(vi.mocked(invoke).mock.calls.every(([command])=>command===(mode==='tmux'?'tmux_chat':'herdr_chat'))).toBe(true);
});
it('rejects inconsistent or extra running-guard feature fields',()=>{
  expect(parseHerdrCapabilities(herdrCapabilities)).toEqual({pickSpace:true,asyncQuestions:true,advancedAsyncQuestions:true});
  for(const value of [{...herdrCapabilities,unexpected:true},{...herdrCapabilities,asyncQuestions:false},{}])expect(()=>parseHerdrCapabilities(value)).toThrow();
});

it('requires explicit guarded Herdr preparation and confirmation on the original child session',async()=>{
  const {sent}=herdrFixture({source:tmuxChatReaderSource('hermes','original-db-session'),draft:'- first\n\t世界'});
  expect(invoke).not.toHaveBeenCalled();expect(screen.queryByText(t('chatTerminalPasteNote'))).toBeNull();await confirm();
  expect(actions()).toEqual([{kind:'status'},{kind:'prepare',source:tmuxChatReaderSource('hermes','original-db-session')},{kind:'confirm',candidate:herdrCandidate,source:tmuxChatReaderSource('hermes','original-db-session')},{kind:'capabilities'}]);
  for(const value of [herdrTarget.workspace,herdrTarget.tab,herdrTarget.pane,herdrTarget.terminal])expect(screen.getByText(value)).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalSend')}));await screen.findByText(t('chatHerdrSent'));
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalStop')}));await screen.findByText(t('chatHerdrStopRequested'));
  expect(actions().slice(4)).toEqual([{kind:'input',receipt:herdrReceipt,source:tmuxChatReaderSource('hermes','original-db-session'),operation:1,input:{kind:'send',text:'- first\n\t世界'}},{kind:'input',receipt:herdrReceipt,source:tmuxChatReaderSource('hermes','original-db-session'),operation:2,input:{kind:'request_stop'}}]);
  expect(sent).toHaveBeenCalledExactlyOnceWith('- first\n\t世界',7);
  expect(vi.mocked(invoke).mock.calls.every(([command,args])=>command==='herdr_chat' && (args as {sessionId:string}).sessionId==='ssh-display')).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith('herdr_chat',expect.anything(),{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
});
it('releases an unconfirmed candidate on Cancel and never auto prepares again',async()=>{
  herdrFixture();fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalCancel')}));
  expect(actions()).toEqual([{kind:'status'},{kind:'prepare',source},{kind:'release',receipt:herdrCandidate}]);
  expect(screen.queryByRole('button',{name:t('chatTerminalSend')})).toBeNull();
});
it('keeps stock Herdr unavailable with Stage fallback and no preparation',async()=>{
  herdrFixture();vi.mocked(invoke).mockResolvedValueOnce({kind:'status',available:false});
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatHerdrUnavailable'));
  expect(actions()).toEqual([{kind:'status'}]);
});
it('validates exact public Herdr destinations without losing u64 precision',()=>{
  expect(parseHerdrPrepared(herdrPrepared).destination.runtimeGeneration).toBe('18446744073709551615');
  const promptRuntime='c'.repeat(64);
  const managed=parseHerdrPrepared({...herdrPrepared,destination:{...herdrTarget,promptRuntime}}).destination;
  expect(managed.promptRuntime).toBe(promptRuntime);
  expect(parseTerminalBinding({...herdrBound,destination:managed},managed).destination).toEqual(managed);
  for(const value of [null,{},'x'.repeat(64),'c'.repeat(65),'C'.repeat(64)])expect(()=>parseHerdrPrepared({...herdrPrepared,destination:{...herdrTarget,promptRuntime:value}})).toThrow();
  expect(()=>parseTerminalBinding({...herdrBound,destination:{...managed,promptRuntime:'d'.repeat(64)}},managed)).toThrow();
  for(const generation of ['0','01','18446744073709551616','1\n',1])expect(()=>parseHerdrPrepared({...herdrPrepared,destination:{...herdrTarget,runtimeGeneration:generation}})).toThrow();
  for(const destination of [{...herdrTarget,ownership:'never-display'},{...herdrTarget,workspace:'x'.repeat(129)},{...herdrTarget,pane:'bad\n'},{...herdrTarget,viewport:{...herdrTarget.viewport,width:0}},{...herdrTarget,viewport:{...herdrTarget.viewport,x:65536}}])expect(()=>parseHerdrPrepared({...herdrPrepared,destination})).toThrow();
  expect(parseTerminalBinding({...herdrBound,destination:{...herdrTarget,viewport:{height:24,width:80,y:1,x:0}}},herdrTarget).receipt).toBe(herdrReceipt);
  expect(()=>parseTerminalBinding({...herdrBound,destination:{...herdrTarget,terminal:'other'}},herdrTarget)).toThrow();
});
const herdrStaleCases=(['status','prepare','confirm','capabilities','blocking_question_capability','blocking_question_pages_capability','async_other_capability','input'] as const).flatMap(stage=>(['session','source','backend','lease','unmount'] as const).flatMap(change=>(['success','failure'] as const).map(outcome=>({stage,change,outcome}))));
it.each(herdrStaleCases)('retires Herdr $stage $outcome after $change without replay',async({stage,change,outcome})=>{
  const {props,sent,view}=herdrFixture((stage.startsWith('blocking_question_')||stage==='async_other_capability')?{source:{...tmuxChatReaderSource('codex'),view:'conversation'}}:{});let finish!:(value:unknown)=>void,reject!:(error:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind===stage?new Promise((yes,no)=>{finish=yes;reject=no;}):herdrChatReply(command,args));
  fireEvent.click(screen.getByRole('button',{name:t('chatTerminalChoose')}));
  if(stage==='confirm'||stage==='capabilities'||stage==='blocking_question_capability'||stage==='blocking_question_pages_capability'||stage==='async_other_capability'||stage==='input')fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalConfirm')}));
  if(stage==='input')fireEvent.click(await screen.findByRole('button',{name:t('chatTerminalSend')}));
  await waitFor(()=>expect(finish).toBeTypeOf('function'));
  if(change==='session')view.rerender(<ChatTerminalInput {...props} sessionId="replacement"/>);
  else if(change==='source')view.rerender(<ChatTerminalInput {...props} source={{...source,path:'/replacement.jsonl'}}/>);
  else if(change==='backend')view.rerender(<ChatTerminalInput {...props} labels={{...herdrLabels,backend:'tmux'}}/>);
  else if(change==='lease')await act(async()=>{access(true);access();});
  else view.unmount();
  await act(async()=>{if(outcome==='failure')reject({message:'obsolete detail'});else finish(stage==='status'?{kind:'status',available:true}:stage==='prepare'?herdrPrepared:stage==='confirm'?herdrBound:stage==='capabilities'?herdrCapabilities:stage==='blocking_question_capability'?herdrBlockingQuestionCapability:stage==='blocking_question_pages_capability'?herdrBlockingQuestionPagesCapability:stage==='async_other_capability'?herdrAsyncOtherCapability:{kind:'delivered',nextOperation:2});});
  expect(sent).not.toHaveBeenCalled();expect(screen.queryByRole('alert')).toBeNull();
  if(stage==='status')expect(actions().filter(action=>action.kind==='prepare')).toHaveLength(0);
  if((stage==='capabilities'||stage.startsWith('blocking_question_')||stage==='async_other_capability'||(outcome==='success' && ['prepare','confirm'].includes(stage))) && change!=='lease')expect(actions()).toContainEqual({kind:'release',receipt:stage==='prepare'?herdrCandidate:herdrReceipt});
  expect(actions().filter(action=>action.kind==='input')).toHaveLength(stage==='input'?1:0);
});
it.each(['en','pt-BR','es'])('keeps Herdr confirmation and raw target labels through %s locale changes',async locale=>{
  const {view}=herdrFixture();await confirm();const count=vi.mocked(invoke).mock.calls.length;
  try {await act(async()=>{await uiI18n.changeLanguage(locale);});expect(screen.getByText(herdrTarget.tab)).toBeTruthy();expect(screen.getByRole('button',{name:t('chatTerminalSend')})).toBeTruthy();expect(invoke).toHaveBeenCalledTimes(count);}
  finally {view.unmount();await act(async()=>{await uiI18n.changeLanguage('en');});}
});

it('inspects the current tmux Other editor without consuming an operation, then admits only the closed editor key',async()=>{
  let control:TerminalControl|undefined;
  const reader={...tmuxChatReaderSource('codex'),view:'conversation' as const};
  fixture({source:reader,proves:()=>true,onControl:value=>{control=value;}});
  await waitFor(()=>expect(control?.inspectAsyncOther).toBeTypeOf('function'));
  const seen=['• Queued follow-up inputs','  Which color?','    1. Red','  › 2. Mosaic','  enter submit   ^] skip   shift+→ main prompt'];
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='observe_async_other'
    ?Promise.resolve({kind:'async_other',editor:{value:'Mosaic',atEnd:true}}):nativeReply(command,args));
  await act(async()=>expect(await control!.inspectAsyncOther!(seen)).toEqual({value:'Mosaic',atEnd:true}));
  expect(actions().at(-1)).toEqual({kind:'observe_async_other',receipt,source:reader,seen});
  await act(async()=>expect(await control!.answer({kind:'edit_async_other',key:'clear',seen})).toBe(true));
  expect(actions().filter(action=>action.kind==='input')).toEqual([{kind:'input',receipt,source:reader,operation:1,input:{kind:'edit_async_other',key:'clear',seen}}]);
});

it('rejects malformed editor observations and a delayed proof after a fresh binding',async()=>{
  for(const value of [{kind:'async_other',editor:{value:'',atEnd:false}},{kind:'async_other',editor:{value:'Mosaic ',atEnd:true}},{kind:'async_other',editor:{value:'Mosaic',atEnd:true,extra:true}}])expect(()=>parseAsyncOtherEditor(value)).toThrow();
  expect(parseAsyncOtherEditor({kind:'async_other',editor:{value:'café 日本',atEnd:true}})).toEqual({value:'café 日本',atEnd:true});
  expect(()=>parseAsyncOtherEditor({kind:'async_other',editor:{value:'café\u2028日本',atEnd:true}})).toThrow();
  expect(parseAsyncOtherEditor({kind:'async_other',editor:null})).toBeUndefined();
  expect(parseAsyncOtherEditor({kind:'async_other',editor:{value:'Other',atEnd:false}})).toEqual({value:'Other',atEnd:false});
  let control:TerminalControl|undefined;
  fixture({source:{...tmuxChatReaderSource('codex'),view:'conversation'},proves:()=>true,onControl:value=>{control=value;}});
  await waitFor(()=>expect(control?.inspectAsyncOther).toBeTypeOf('function'));
  let complete:(value:unknown)=>void=()=>undefined;
  vi.mocked(invoke).mockImplementation((command,args)=>(args as {action:{kind:string}}).action.kind==='observe_async_other'
    ?new Promise(resolve=>{complete=resolve;}):nativeReply(command,args));
  const pending=control!.inspectAsyncOther!(['owned']);
  await waitFor(()=>expect(actions().at(-1)?.kind).toBe('observe_async_other'));
  act(()=>control!.rebind!());
  await waitFor(()=>expect(actions().filter(action=>action.kind==='bind')).toHaveLength(2));
  complete({kind:'async_other',editor:{value:'Mosaic',atEnd:true}});
  expect(await pending).toBeUndefined();expect(actions().filter(action=>action.kind==='input')).toEqual([]);
});
