import {createElement,type FunctionComponent} from 'react';
import {act,cleanup,fireEvent,render,within} from '@testing-library/react';
import {afterEach,beforeEach,vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {bindProtectedInvoke,captureAccess,type AccessLease} from '../access';
import type {AgentSession} from '../AgentPanel';
import {chatFollowAccess as access} from './chatFollowAccess';

/** The commands the mocked host received, by name, with their arguments. */
export const calls=(name:string)=>vi.mocked(invoke).mock.calls.filter(([command])=>command===name).map(([,args])=>args);
export const advance=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});};
/** A fresh mocked host, fake timers and an open access lease for every test; call it once at the top of a test file that mocks `invoke`. */
export function useAgentViewHarness() {
  beforeEach(()=>{localStorage.clear();vi.useFakeTimers();vi.mocked(invoke).mockReset();access();Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});});
  afterEach(()=>{cleanup();vi.useRealTimers();});
}
type DockProps={sessionId:string;shown:boolean;row?:AgentSession;access:AccessLease;invoke:ReturnType<typeof bindProtectedInvoke>};
/** Shows a dock for the session `ssh`. Its listing renders at the end of the first step; a card takes a moment more before it answers a tap. */
export async function mountDock(Dock:FunctionComponent<DockProps>,row?:AgentSession,shown=true) {
  const lease=captureAccess();
  render(createElement(Dock,{sessionId:'ssh',shown,row,access:lease,invoke:bindProtectedInvoke(lease)}));
  await advance(0);await advance(500);
}
export const ask=(questions:object[])=>[{id:'p',role:'user',blocks:[{type:'text',text:'Ask me'}]},{id:'a',role:'assistant',blocks:[{type:'tool_use',id:'q1',name:'AskUserQuestion',text:'{}',card:{kind:'question',questions}}]}];
export const color={question:'Which color do you pick?',header:'Color',multiple:false,options:[{label:'Red'},{label:'Blue'}]};
/** Types `text` in the free-text field of an open question card and sends it. */
export async function typeOwnAnswer(card:HTMLElement,text:string,click:(name:string)=>Promise<void>) {
  fireEvent.change(within(card).getByLabelText('Or type your own answer'),{target:{value:text}});
  await click('Send typed answer');
}
