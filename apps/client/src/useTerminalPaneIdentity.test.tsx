// @vitest-environment jsdom
import {expect,it,vi} from 'vitest';
import {act,cleanup,render,screen} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
import {installFakeTimerAccess} from './test/fakeTimerAccess';
import {useTerminalPaneIdentity} from './useTerminalPaneIdentity';
import {tmuxChatSnapshot} from './test/tmuxChat';

vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));
installFakeTimerAccess();

const at=(paneId:string,generation=tmuxChatSnapshot.destination.generation)=>({...tmuxChatSnapshot,destination:{...tmuxChatSnapshot.destination,paneId,generation}});
const otherGeneration='11111111-2222-4333-8444-555555555555';
function Probe({kind='tmux',sessionId='ssh1',enabled=true}:{kind?:string;sessionId?:string;enabled?:boolean}) {
  const identity=useTerminalPaneIdentity(sessionId,{kind},enabled);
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
it('is none outside tmux and reads nothing while disabled',async()=>{
  render(<Probe kind="zellij"/>);await settle();expect(text()).toBe('none');
  cleanup();render(<Probe enabled={false}/>);await vi.advanceTimersByTimeAsync(5000);
  expect(invoke).not.toHaveBeenCalled();
});
