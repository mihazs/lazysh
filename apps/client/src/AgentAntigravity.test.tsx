// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import AgentAntigravity from './AgentAntigravity';
import {captureAccess} from './access';

afterEach(cleanup);

async function started(prompt:()=>Promise<unknown>=async()=>undefined) {
  const next:((frame:unknown)=>void)[]=[];
  const invoke=vi.fn(async(command:string,_args?:unknown)=>command==='acp_open'?{id:'owned-handle',sessionId:'provider-session'}:command==='acp_next'?new Promise(resolve=>next.push(resolve)):command==='acp_prompt'?prompt():undefined);
  render(<AgentAntigravity hostSession="ssh" cwd="/work" owner="owner" access={captureAccess()} invoke={invoke as never}/>);
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Start Antigravity conversation'}));});
  const field=()=>screen.getByRole('textbox',{name:'Message'}) as HTMLTextAreaElement;
  const send=async(text:string)=>{
    fireEvent.change(field(),{target:{value:text}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Send'}));});
  };
  const sent=()=>invoke.mock.calls.filter(([command])=>command==='acp_prompt').map(([,args])=>args);
  return {field,send,sent,receive:(frame:unknown)=>act(async()=>{next.shift()!(frame);})};
}

// 16,385 two-byte characters: under 32,768 characters, one character over one 32 KiB frame.
const long='é'.repeat(16_385);

it('sends a prompt over one ACP frame whole',async()=>{
  const {field,send,sent}=await started();
  expect(field().maxLength).toBe(-1);
  await send(long);
  expect(sent()).toEqual([{hostSession:'ssh',id:'owned-handle',text:long}]);
  expect(screen.queryByRole('button',{name:'Reload conversation history'})).toBeNull();
});

it('holds a message Antigravity would cut off, whole, until it fits',async()=>{
  const {field,send,sent}=await started();
  // One byte over in UTF-8, far under in characters.
  const over='é'.repeat(95_500)+'x';
  await send(over);
  expect(field().value).toBe(over);
  expect((screen.getByRole('button',{name:'Send'}) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('191 KB');
  expect(sent()).toHaveLength(0);
  await send(over.slice(0,-1));
  expect(sent()).toEqual([{hostSession:'ssh',id:'owned-handle',text:over.slice(0,-1)}]);
});

it('keeps the message and the conversation when the companion is too old for a long prompt',async()=>{
  const {field,send,sent}=await started(async()=>{throw {kind:'companion_outdated'};});
  await send(long);
  expect(field().value).toBe(long);
  expect(field().disabled).toBe(false);
  expect(screen.getByRole('status').textContent).toContain('too old');
  expect(screen.queryByText(long,{exact:false,selector:'p'})).toBeNull();
  expect(sent()).toHaveLength(1);
});

it('gives the message back after a failed turn without sending it again',async()=>{
  const {field,send,sent,receive}=await started();
  await send(long);
  await receive({sessionId:'other-session'});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Try again'}));});
  expect(field().value).toBe(long);
  expect(sent()).toHaveLength(1);
});
