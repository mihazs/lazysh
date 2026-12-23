// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import AgentAntigravity from './AgentAntigravity';
import {captureAccess} from './access';

afterEach(cleanup);

it('keeps a prompt over the Antigravity byte limit whole and unsent, then sends it once it fits',async()=>{
  const invoke=vi.fn(async(command:string,_args?:unknown)=>command==='acp_open'?{id:'owned-handle',sessionId:'provider-session'}:command==='acp_next'?new Promise(()=>{}):undefined);
  render(<AgentAntigravity hostSession="ssh" cwd="/work" owner="owner" access={captureAccess()} invoke={invoke as never}/>);
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Start Antigravity conversation'}));});
  const field=screen.getByRole('textbox',{name:'Message'}) as HTMLTextAreaElement;
  const send=screen.getByRole('button',{name:'Send'}) as HTMLButtonElement;
  // 16,385 two-byte characters: under 32,768 characters, one character over 32 KiB.
  const long='é'.repeat(16_385);
  fireEvent.change(field,{target:{value:long}});
  expect(field.maxLength).toBe(-1);
  expect(field.value).toBe(long);
  expect(send.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('32 KB');
  fireEvent.change(field,{target:{value:long.slice(1)}});
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async()=>{fireEvent.click(send);});
  expect(invoke.mock.calls.filter(([command])=>command==='acp_prompt').map(([,args])=>args)).toEqual([{hostSession:'ssh',id:'owned-handle',text:long.slice(1)}]);
});
