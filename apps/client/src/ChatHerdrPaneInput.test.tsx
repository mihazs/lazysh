// @vitest-environment jsdom
import type {ComponentProps} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {t,uiI18n} from './i18n/core';
import {applyAccessStatus,bindProtectedInvoke,captureAccess} from './access';
import ChatHerdrPaneInput from './ChatHerdrPaneInput';
import {parsePaneBound,parsePanePrepared} from './herdrPaneInput';
import {tmuxChatSource as source} from './test/tmuxChat';
import {paneBound,paneCandidate,paneFailure,paneInputReply,paneOccupant,panePrepared,paneReceipt} from './test/herdrPaneInput';
vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}));
let generation=0;
const access=(locked=false)=>applyAccessStatus({initialized:true,supported:true,enabled:true,reason:'',locked,generation:`${++generation}`,...locked?{}:{nonce:'a'.repeat(64)}});
const native=()=>vi.mocked(invoke).mock.calls.filter(([command])=>command==='herdr_pane_input').map(([,args])=>(args as {action:Record<string,unknown>}).action);
const draft='  first\n\t世界 😀  ';
beforeEach(()=>{generation+=10;access();vi.mocked(invoke).mockReset().mockImplementation(paneInputReply);});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
function fixture(overrides:Partial<ComponentProps<typeof ChatHerdrPaneInput>>={}) {
  const lease=captureAccess(),sent=vi.fn();
  const props:ComponentProps<typeof ChatHerdrPaneInput>={sessionId:'ssh-display',herdrSession:'work',hostLabel:'owner@fixture.invalid',source,access:lease,invoke:bindProtectedInvoke(lease),draft,draftRevision:7,composing:{current:false},compositionActive:false,onSent:sent,...overrides};
  return {props,sent,view:render(<ChatHerdrPaneInput {...props}/>)};
}
const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
async function review() {
  fireEvent.click(await screen.findByRole('radio',{name:/w2E:pF/}));click(t('chatPaneReview'));
  await screen.findByRole('button',{name:t('chatPaneConfirm')});
}
async function bound() {
  await review();click(t('chatPaneConfirm'));await screen.findByRole('button',{name:t('chatPaneSend')});
}
/** Makes the first native request of this kind fail the way the bridge reports it. */
function failing(kind:string,error:unknown) {
  vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind===kind?Promise.reject(error):paneInputReply(command,args));
}

/** The confirmation wording each language must carry: the pane's current occupant and what stock Herdr cannot promise. */
const occupantWording={en:/current occupant.*no terminal ID or revision check/,'pt-BR':/quem ocupa o painel selecionado agora.*não tem ID de terminal nem verificação de revisão/,es:/lo que ocupa el panel seleccionado.*no tiene ID de terminal ni comprobación de revisión/} as const;
describe.each(['en','pt-BR','es'] as const)('%s',locale=>{
  beforeEach(async()=>{await act(async()=>{await uiI18n.changeLanguage(locale);});});
  afterEach(async()=>{cleanup();await act(async()=>{await uiI18n.changeLanguage('en');});});
  it('lists the server panes, sends nothing until the user reviews and confirms, then sends text plus Enter and Escape',async()=>{
    const {sent}=fixture();
    fireEvent.click(await screen.findByRole('radio',{name:/w2E:pG/}));
    expect(screen.getByRole('radio',{name:new RegExp(t('chatPaneShell'))})).toBeTruthy();expect(screen.getByText('~/shell dir')).toBeTruthy();
    expect(native()).toEqual([]);
    fireEvent.click(screen.getByRole('radio',{name:/w2E:pF/}));
    expect(screen.getByText('builder')).toBeTruthy();
    click(t('chatPaneReview'));await screen.findByRole('button',{name:t('chatPaneConfirm')});
    // The confirmation names the current occupant and says what stock Herdr cannot promise.
    for(const value of [paneOccupant.terminalId,paneOccupant.agent,paneOccupant.cwd,paneOccupant.label,paneOccupant.title,'work','owner@fixture.invalid'])expect(screen.getByText(value)).toBeTruthy();
    const note=screen.getByText(t('chatPaneOccupant'));expect(note.textContent).toMatch(occupantWording[locale]);
    expect(screen.getByRole('button',{name:t('chatPaneConfirm')}).getAttribute('aria-describedby')).toBe(note.id);
    expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();expect(native()).toEqual([{kind:'prepare',herdrSession:'work',pane:'w2E:pF',source}]);
    click(t('chatPaneConfirm'));await screen.findByRole('button',{name:t('chatPaneSend')});
    click(t('chatPaneSend'));await screen.findByText(t('chatPaneSent'));
    expect(sent).toHaveBeenCalledExactlyOnceWith(draft,7);
    click(t('chatPaneEscape'));await screen.findByText(t('chatPaneEscaped'));
    expect(native()).toEqual([{kind:'prepare',herdrSession:'work',pane:'w2E:pF',source},{kind:'confirm',candidate:paneCandidate,source},
      {kind:'input',receipt:paneReceipt,source,operation:1,input:{kind:'send',text:draft}},{kind:'input',receipt:paneReceipt,source,operation:2,input:{kind:'request_stop'}}]);
    expect(sent).toHaveBeenCalledTimes(1);
    // Only reads of the tree and the explicit pane commands: nothing focuses, resizes or attaches.
    expect(new Set(vi.mocked(invoke).mock.calls.map(([command])=>command))).toEqual(new Set(['multiplexer_sessions','herdr_tree','herdr_pane_input']));
    expect(invoke).toHaveBeenLastCalledWith('herdr_pane_input',expect.anything(),{headers:{'X-Lazysh-Access':'a'.repeat(64)}});
  });
  it('keeps the confirmation and the operation number after a refusal, and the draft stays',async()=>{
    const {sent}=fixture();await bound();failing('input',paneFailure('refused'));
    click(t('chatPaneSend'));expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneRefused'));
    expect(screen.getByText(t('chatPaneDraftKept'))).toBeTruthy();expect(sent).not.toHaveBeenCalled();
    vi.mocked(invoke).mockImplementation(paneInputReply);
    click(t('chatPaneSend'));await screen.findByText(t('chatPaneSent'));
    expect(native().filter(action=>action.kind==='input').map(action=>action.operation)).toEqual([1,1]);expect(sent).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['stale','chatPaneStale'],['retired','chatPaneRetired'],['uncertain','chatPaneUncertain'],['unsupported','chatPaneUnsupported'],['invalid','chatTerminalInvalid'],
  ] as const)('retires the confirmation after a native %s answer, keeps the draft and never resends',async(kind,key)=>{
    const {sent}=fixture();await bound();failing('input',paneFailure(kind));
    click(t('chatPaneSend'));expect(await screen.findByRole('alert')).toHaveProperty('textContent',t(key));
    expect(screen.getByText(t('chatPaneDraftKept'))).toBeTruthy();expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();expect(screen.queryByRole('button',{name:t('chatPaneEscape')})).toBeNull();
    expect(screen.getByRole('button',{name:t('chatPaneReview')})).toBeTruthy();expect(sent).not.toHaveBeenCalled();
    expect(native().filter(action=>action.kind==='input')).toHaveLength(1);expect(native().filter(action=>action.kind==='prepare')).toHaveLength(1);
  });
  it.each([{message:'Raw lost acknowledgement'},{kind:'disconnected',message:'The connection ended'}])('treats an unknown answer to a send as an unconfirmed delivery and does not resend (%j)',async error=>{
    const {sent}=fixture();await bound();failing('input',error);
    click(t('chatPaneSend'));expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneUncertain'));
    expect(sent).not.toHaveBeenCalled();expect(native().filter(action=>action.kind==='input')).toHaveLength(1);expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();
  });
  it('treats a malformed acknowledgement as unconfirmed',async()=>{
    const {sent}=fixture();await bound();vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind==='input'?Promise.resolve({kind:'delivered',nextOperation:9}):paneInputReply(command,args));
    click(t('chatPaneSend'));expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneUncertain'));expect(sent).not.toHaveBeenCalled();
  });
  it('sends one request for a double click',async()=>{
    const {sent}=fixture();await bound();let finish!:(value:unknown)=>void;
    vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind==='input'?new Promise(yes=>{finish=yes;}):paneInputReply(command,args));
    const send=screen.getByRole('button',{name:t('chatPaneSend')});fireEvent.click(send);fireEvent.click(send);
    await waitFor(()=>expect(finish).toBeTypeOf('function'));expect(native().filter(action=>action.kind==='input')).toHaveLength(1);
    await act(async()=>{finish({kind:'delivered',nextOperation:2});});await screen.findByText(t('chatPaneSent'));expect(sent).toHaveBeenCalledTimes(1);
  });
  it('retires a pane whose occupant is another terminal than the list showed, releasing the candidate',async()=>{
    fixture();vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind==='prepare'?Promise.resolve({...panePrepared,occupant:{...paneOccupant,terminalId:'term-other'}}):paneInputReply(command,args));
    fireEvent.click(await screen.findByRole('radio',{name:/w2E:pF/}));click(t('chatPaneReview'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneStale'));expect(screen.queryByRole('button',{name:t('chatPaneConfirm')})).toBeNull();
    expect(native()).toContainEqual({kind:'release',receipt:paneCandidate});
  });
  it('retires when the host reads another terminal at confirmation',async()=>{
    fixture();await review();
    vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind==='confirm'?Promise.resolve({...paneBound,occupant:{...paneOccupant,terminalId:'term-other'}}):paneInputReply(command,args));
    click(t('chatPaneConfirm'));expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneStale'));
    expect(native()).toContainEqual({kind:'release',receipt:paneReceipt});expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();
  });
  it('shows a host without the updated companion as one unsupported state and keeps the draft',async()=>{
    const {sent}=fixture();failing('prepare',paneFailure('unsupported'));
    fireEvent.click(await screen.findByRole('radio',{name:/w2E:pF/}));click(t('chatPaneReview'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneUnsupported'));expect(screen.getByText(t('chatPaneDraftKept'))).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();expect(screen.queryByRole('button',{name:t('chatPaneConfirm')})).toBeNull();
  });
  it('keeps an unreadable tree and an unrecognised failure literal, and offers no pane to review',async()=>{
    vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_tree'?Promise.reject({message:'tree unreadable'}):paneInputReply(command,args));
    fixture();expect(await screen.findByRole('alert')).toHaveProperty('textContent',t('chatPaneUnreadable'));
    expect(screen.getByRole('button',{name:t('chatPaneReview')})).toHaveProperty('disabled',true);expect(native()).toEqual([]);
  });
  it('shows the raw message of a failure that happened before anything was written',async()=>{
    fixture();failing('prepare',{kind:'timeout',message:'Starting Herdr pane input timed out'});
    fireEvent.click(await screen.findByRole('radio',{name:/w2E:pF/}));click(t('chatPaneReview'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent','Starting Herdr pane input timed out');
  });
  it.each(['source','session','server','lease','unmount'] as const)('releases the confirmation and never replays after the %s changes',async change=>{
    const {props,view,sent}=fixture();await bound();
    if(change==='source')view.rerender(<ChatHerdrPaneInput {...props} source={{...source,path:'/replacement.jsonl'}}/>);
    else if(change==='session')view.rerender(<ChatHerdrPaneInput {...props} sessionId="replacement"/>);
    else if(change==='server')view.rerender(<ChatHerdrPaneInput {...props} herdrSession="other"/>);
    else if(change==='lease')await act(async()=>{access(true);access();});
    else view.unmount();
    if(change!=='lease')expect(native()).toContainEqual({kind:'release',receipt:paneReceipt});
    expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();expect(sent).not.toHaveBeenCalled();expect(native().filter(action=>action.kind==='input')).toHaveLength(0);
  });
  it('discards a late reply of a replaced source and releases what it carried',async()=>{
    const {props,view,sent}=fixture();await review();let finish!:(value:unknown)=>void;
    vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind==='confirm'?new Promise(yes=>{finish=yes;}):paneInputReply(command,args));
    click(t('chatPaneConfirm'));await waitFor(()=>expect(finish).toBeTypeOf('function'));
    view.rerender(<ChatHerdrPaneInput {...props} source={{...source,path:'/replacement.jsonl'}}/>);
    await act(async()=>{finish(paneBound);});
    expect(native()).toContainEqual({kind:'release',receipt:paneReceipt});expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();expect(sent).not.toHaveBeenCalled();
  });
  it('does not send while composing, and blocks drafts the host would refuse',async()=>{
    const {props,view,sent}=fixture();await bound();
    view.rerender(<ChatHerdrPaneInput {...props} compositionActive/>);expect(screen.getByRole('button',{name:t('chatPaneSend')})).toHaveProperty('disabled',true);
    view.rerender(<ChatHerdrPaneInput {...props} draft={'a'.repeat(4097)}/>);expect(screen.getByRole('button',{name:t('chatPaneSend')})).toHaveProperty('disabled',true);expect(screen.getByText(t('chatTerminalInvalidDraft'))).toBeTruthy();
    view.rerender(<ChatHerdrPaneInput {...props} draft={'\u001b[31m'}/>);expect(screen.getByRole('button',{name:t('chatPaneSend')})).toHaveProperty('disabled',true);
    expect(sent).not.toHaveBeenCalled();expect(native().filter(action=>action.kind==='input')).toHaveLength(0);
  });
  it('clears and cancels without sending, releasing what was prepared',async()=>{
    fixture();await review();click(t('chatTerminalCancel'));expect(native().at(-1)).toEqual({kind:'release',receipt:paneCandidate});
    await review();click(t('chatPaneConfirm'));await screen.findByRole('button',{name:t('chatPaneSend')});click(t('chatTerminalClear'));
    expect(native().at(-1)).toEqual({kind:'release',receipt:paneReceipt});expect(screen.getByRole('button',{name:t('chatPaneReview')})).toBeTruthy();
  });
  it('moves focus to the heading of each step',async()=>{
    fixture();await review();expect(document.activeElement).toBe(screen.getByRole('heading',{name:t('chatPaneConfirmTitle')}));
  });
  it('keeps the destination and draft through a language change',async()=>{
    const {sent,view}=fixture();await review();const count=vi.mocked(invoke).mock.calls.length;
    await act(async()=>{await uiI18n.changeLanguage(locale==='en'?'es':'en');});
    expect(screen.getByRole('button',{name:t('chatPaneConfirm')})).toBeTruthy();expect(screen.getByText(paneOccupant.terminalId)).toBeTruthy();expect(invoke).toHaveBeenCalledTimes(count);expect(sent).not.toHaveBeenCalled();
    view.unmount();
  });
});
it('discards a pending confirmation when its source changes away and back',async()=>{
  const {props,view,sent}=fixture();await review();let finish!:(value:unknown)=>void;
  vi.mocked(invoke).mockImplementation((command,args)=>command==='herdr_pane_input' && (args as {action:{kind:string}}).action.kind==='confirm'?new Promise(yes=>{finish=yes;}):paneInputReply(command,args));
  click(t('chatPaneConfirm'));await waitFor(()=>expect(finish).toBeTypeOf('function'));
  view.rerender(<ChatHerdrPaneInput {...props} source={{...source,path:'/replacement.jsonl'}}/>);
  view.rerender(<ChatHerdrPaneInput {...props}/>);
  await act(async()=>{finish(paneBound);});
  expect(native()).toContainEqual({kind:'release',receipt:paneReceipt});
  expect(screen.queryByRole('button',{name:t('chatPaneSend')})).toBeNull();expect(sent).not.toHaveBeenCalled();
});
it('rejects malformed or forged pane replies and shows terminal control characters as plain text',()=>{
  expect(parsePanePrepared(panePrepared,paneOccupant.paneId).occupant).toEqual({paneId:paneOccupant.paneId,terminalId:'term-one',agent:'codex',cwd:'/work/codex',label:'Build 世界',title:'codex · build'});
  expect(parsePanePrepared({...panePrepared,occupant:{...paneOccupant,agent:null,cwd:null,label:null,title:'\u001b]0;x\u0007 title'}},paneOccupant.paneId).occupant).toMatchObject({agent:null,cwd:null,label:null,title:'�]0;x� title'});
  for(const value of [null,{...panePrepared,extra:true},{...panePrepared,candidate:'forged'},{...panePrepared,kind:'bound'},{...panePrepared,occupant:{...paneOccupant,paneId:'w2E:pX'}},{...panePrepared,occupant:{...paneOccupant,terminalId:''}},
    {...panePrepared,occupant:{...paneOccupant,terminalId:'term\n'}},{...panePrepared,occupant:{...paneOccupant,terminalId:'t'.repeat(257)}},{...panePrepared,occupant:{...paneOccupant,agent:3}},{...panePrepared,occupant:{...paneOccupant,focused:'yes'}},{...panePrepared,occupant:{...paneOccupant,unknown:1}}])
    expect(()=>parsePanePrepared(value,paneOccupant.paneId)).toThrow();
  const shown=parsePanePrepared(panePrepared,paneOccupant.paneId).occupant;
  expect(parsePaneBound(paneBound,shown).receipt).toBe(paneReceipt);
  for(const value of [{...paneBound,receipt:'forged'},{...paneBound,nextOperation:2},{...paneBound,kind:'prepared'},{...paneBound,extra:0}])expect(()=>parsePaneBound(value,shown)).toThrow();
  expect(()=>parsePaneBound({...paneBound,occupant:{...paneOccupant,terminalId:'term-other'}},shown)).toThrowError(expect.objectContaining({kind:'herdr_pane_input_stale'}));
});
