// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react';
import CompanionUpdateNotice from './CompanionUpdateNotice';
import {answer} from './test/routedInvoke';
import {uiI18n} from './i18n/core';
import {companionUpdatedEvent} from './companionUpdate';

vi.mock('@tauri-apps/api/core',async original=>({...await original<typeof import('@tauri-apps/api/core')>(),invoke:vi.fn()}));
afterEach(async()=>{cleanup();vi.clearAllMocks();await uiI18n.changeLanguage('en');});

it('shows the host version and opens the update action',async()=>{
  answer({companion_update_notice:[{version:'1.2.3',available:'1.3.0'}]});
  const open=vi.fn();render(<CompanionUpdateNotice sessionId="host-a" visible onOpen={open}/>);
  expect(await screen.findByText('Companion 1.2.3')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Update available: 1.3.0'}));expect(open).toHaveBeenCalledOnce();
});

it('discards a response from a previous host',async()=>{
  let finish!:(value:unknown)=>void;
  answer({companion_update_notice:[()=>new Promise(resolve=>{finish=resolve;}),{version:'2.0.0',available:null}]});
  const view=render(<CompanionUpdateNotice sessionId="old" visible/>);
  view.rerender(<CompanionUpdateNotice sessionId="new" visible/>);
  await screen.findByText('Companion 2.0.0');
  await act(async()=>finish({version:'1.0.0',available:'1.1.0'}));
  expect(screen.queryByText('Companion 1.0.0')).toBeNull();
  expect(screen.queryByRole('button',{name:/Update available/})).toBeNull();
});

it('keeps the latest refresh when an older host response arrives late',async()=>{
  let finish!:(value:unknown)=>void;
  answer({companion_update_notice:[()=>new Promise(resolve=>{finish=resolve;}),{version:'1.2.3',available:null}]});
  render(<CompanionUpdateNotice sessionId="owned" visible onOpen={()=>{}}/>);
  window.dispatchEvent(new CustomEvent(companionUpdatedEvent));
  await screen.findByText('Companion 1.2.3');
  await act(async()=>finish({version:'1.2.3',available:'1.3.0'}));
  expect(screen.queryByRole('button',{name:/Update available/})).toBeNull();
});

it.each([['pt-BR','Atualização disponível: 1.3.0'],['es','Actualización disponible: 1.3.0']])('translates the notice for %s',async(locale,label)=>{
  await uiI18n.changeLanguage(locale);
  answer({companion_update_notice:[{version:'1.2.3',available:'1.3.0'}]});
  render(<CompanionUpdateNotice sessionId="owned" visible onOpen={()=>{}}/>);
  expect(await screen.findByRole('button',{name:label})).toBeTruthy();
});
