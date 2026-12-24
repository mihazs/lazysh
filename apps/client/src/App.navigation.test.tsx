// @vitest-environment jsdom
// The harness registers the module mocks, so it has to be the first import.
import {chooseWorkspaceTool, connectAuto, connectForNavigation, enableTransports, mocks, openConnection} from './test/appHarness';
import {t, uiI18n} from './i18n/core';
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {act, cleanup, render, screen, waitFor, within} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import canonicalBedMode from '../../../brand/lazysh/svg/icon-gradient.svg';
import {aboutLocales} from './test/aboutData';
import App from "./App";
import {setGestureInsets, unknownInsets} from './gestureInsets';
import {gestureTourKey,gestureTourVersion} from './gestureTourModel';
import {actionBarKey} from './sideMenuMode';
import {defaults,savePreferences} from './preferences';
import {updateInbox} from './notificationStore';

it('starts the checklist only after an empty host list is loaded and opens the host editor',async()=>{
  mocks.api.listHosts.mockResolvedValue([]);
  const user=userEvent.setup();render(<App/>);
  const checklist=await screen.findByRole('region',{name:'Get started'});
  expect(localStorage.setItem).toHaveBeenCalledWith('lazysh:first-run','active');
  await user.click(within(checklist).getByRole('button',{name:'Add a host'}));
  expect(await screen.findByRole('dialog',{name:'Add a host'})).toBeTruthy();
});

it('finishes the checklist only after the connected host responds and monitoring is enabled',async()=>{
  vi.mocked(localStorage.getItem).mockImplementation(key=>key==='lazysh:first-run'?'active':null);
  mocks.realAgents=true;
  mocks.invoke.mockImplementation(async command=>command==='agent_snapshot' ? {schemaVersion:1,sessions:[]} : {schemaVersion:1,revision:0,transcriptDiscoveryEnabled:true,recordedUsageEnabled:true,deviceToolsEnabled:true});
  act(()=>updateInbox({monitoring:true,error:''},false));
  try {
    const user=await connectForNavigation('first-run-host');
    expect(localStorage.setItem).not.toHaveBeenCalledWith('lazysh:first-run','done');
    await user.click(await screen.findByRole('button',{name:'Set up the companion'}));
    await waitFor(()=>expect(localStorage.setItem).toHaveBeenCalledWith('lazysh:first-run','done'));
  } finally {act(()=>updateInbox({monitoring:false,error:''},false));}
});

it('keeps a completed checklist collapsed after reopening',async()=>{
  mocks.api.listHosts.mockResolvedValue([]);
  vi.mocked(localStorage.getItem).mockImplementation(key=>key==='lazysh:first-run'?'done':null);
  render(<App/>);
  await screen.findByText('Add your first host');
  expect(screen.queryByRole('region',{name:'Get started'})).toBeNull();
});

it('does not start first-run setup for an existing saved-host installation',async()=>{
  render(<App/>);
  await screen.findByRole('button',{name:'Connect to Home'});
  expect(screen.queryByRole('region',{name:'Get started'})).toBeNull();
  expect(localStorage.setItem).not.toHaveBeenCalledWith('lazysh:first-run','active');
});

it('opens AI account usage for the exact connected terminal and returns without duplicate history',async()=>{
  const user=await connectForNavigation('usage-owner');
  const owner=mocks.terminalPaneProps.mock.lastCall?.[0].session;
  expect(mocks.accountUsageSession).toHaveBeenLastCalledWith('usage-owner');
  const bar=screen.getByRole('button',{name:'Open AI account usage'});
  expect(bar.closest('.workspace-footer')).not.toBeNull();await user.click(bar);await user.click(bar);
  expect(await screen.findByRole('region',{name:'AI account usage'})).toBeTruthy();
  await user.click(screen.getByRole('button',{name:'Back'}));
  expect(await screen.findByText('Live SSH terminal')).toBeTruthy();
  expect(mocks.terminalPaneProps.mock.lastCall?.[0]).toMatchObject({session:owner,active:true});
  expect(mocks.backButton).toBeTypeOf('function');
  expect(mocks.api.disconnect).not.toHaveBeenCalled();expect(mocks.api.write).not.toHaveBeenCalled();
});

describe('inbox account usage',()=>{
  afterEach(()=>act(()=>savePreferences(defaults)));
it('shows the connected account usage in the inbox even with the toolbar meter hidden',async()=>{
  const user=await connectForNavigation('inbox-usage-owner');
  const owner=mocks.terminalPaneProps.mock.lastCall?.[0].session;
  act(()=>savePreferences({...defaults,usageItem:'hidden'}));
  expect(mocks.accountUsageActive).toHaveBeenLastCalledWith(false);
  const trigger=screen.getByRole('button',{name:'Notification inbox'});
  await user.click(trigger);
  await screen.findByRole('dialog',{name:'Notification inbox'});
  const inbox=()=>within(screen.getByRole('dialog',{name:'Notification inbox'}));
  expect(inbox().getByRole('button',{name:'Agent inbox'}).getAttribute('aria-pressed')).toBe('true');
  await user.click(inbox().getByRole('button',{name:'Usage'}));
  expect(await inbox().findByRole('region',{name:'AI account usage'})).toBeTruthy();
  expect(inbox().getByRole('button',{name:'Use latest report for Watch'})).toBeTruthy();
  expect(mocks.accountUsageSession).toHaveBeenLastCalledWith('inbox-usage-owner');
  expect(mocks.accountUsageActive).toHaveBeenLastCalledWith(true);
  await user.click(inbox().getByRole('button',{name:'Agent inbox'}));
  expect(inbox().queryByRole('region',{name:'AI account usage'})).toBeNull();
  expect(mocks.accountUsageActive).toHaveBeenLastCalledWith(false);
  await user.click(inbox().getByRole('button',{name:'Usage'}));
  await user.click(inbox().getByRole('button',{name:'Close Notification inbox'}));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mocks.terminalPaneProps.mock.lastCall?.[0]).toMatchObject({session:owner,active:true});
  await user.click(trigger);
  expect(within(await screen.findByRole('dialog',{name:'Notification inbox'})).getByRole('button',{name:'Agent inbox'}).getAttribute('aria-pressed')).toBe('true');
  expect(mocks.api.connect).toHaveBeenCalledTimes(1);
  expect(mocks.api.disconnect).not.toHaveBeenCalled();expect(mocks.api.write).not.toHaveBeenCalled();
});

it('keeps one usage content owner when the inbox opens from the existing Usage view',async()=>{
  const user=await connectForNavigation('usage-inbox-origin');
  await user.click(screen.getByRole('button',{name:'Open AI account usage'}));
  await user.click(screen.getByRole('button',{name:'Notification inbox'}));
  const dialog=within(await screen.findByRole('dialog',{name:'Notification inbox'}));
  await user.click(dialog.getByRole('button',{name:'Usage'}));
  expect(document.querySelectorAll('[aria-label="AI account usage"]')).toHaveLength(1);
  expect(screen.getAllByText('Use latest report for Watch')).toHaveLength(1);
  await user.click(dialog.getByRole('button',{name:'Close Notification inbox'}));
  expect(screen.getByRole('region',{name:'AI account usage'})).toBeTruthy();
  await user.click(screen.getByRole('button',{name:'Back'}));
  expect(await screen.findByText('Live SSH terminal')).toBeTruthy();
});

});

it('restores the actual Agents origin when returning from usage',async()=>{
  const user=await connectForNavigation('agent-origin');
  await user.click(screen.getByRole('button',{name:t('navigationAgents')}));
  await user.click(screen.getByRole('button',{name:'Open AI account usage'}));
  await user.click(await screen.findByRole('button',{name:'Back'}));
  expect(screen.getByRole('button',{name:t('navigationAgents')}).getAttribute('aria-current')).toBe('page');
  expect(screen.getByText('Agent companion').closest('[hidden]')).toBeNull();
  expect(mocks.api.connect).toHaveBeenCalledTimes(1);expect(mocks.api.disconnect).not.toHaveBeenCalled();
});

it('dismisses the top dialog before navigating and releases native Back at the root',async()=>{
  const user=await connectForNavigation('back-owner');
  await user.click(screen.getByRole('button',{name:'Open AI account usage'}));
  await waitFor(()=>expect(mocks.backButton).toBeTypeOf('function'));
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  await screen.findByRole('dialog',{name:'Workspace tools'});
  act(()=>mocks.backButton?.({canGoBack:false}));
  expect(screen.queryByRole('dialog')).toBeNull();expect(screen.getByRole('region',{name:'AI account usage'})).toBeTruthy();
  act(()=>mocks.backButton?.({canGoBack:false}));
  await screen.findByText('Live SSH terminal');
  // The listener stays registered (#1578), so a Back at the root asks the native side for the default Back.
  expect(mocks.invoke).not.toHaveBeenCalledWith('android_default_back');
  act(()=>mocks.backButton?.({canGoBack:false}));
  expect(mocks.invoke).toHaveBeenCalledWith('android_default_back');
  expect(screen.getByText('Live SSH terminal')).toBeTruthy();expect(mocks.api.disconnect).not.toHaveBeenCalled();
});

it('gives a visible dialog priority over the terminal local Back callback',async()=>{
  const user=await connectForNavigation('local-back');
  const publish=mocks.terminalPaneProps.mock.lastCall?.[0].onBackChange;
  const close=vi.fn(()=>true);act(()=>publish('local-back',close));
  await waitFor(()=>expect(mocks.backButton).toBeTypeOf('function'));
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  act(()=>mocks.backButton?.({canGoBack:false}));
  expect(screen.queryByRole('dialog')).toBeNull();expect(close).not.toHaveBeenCalled();
  act(()=>mocks.backButton?.({canGoBack:false}));expect(close).toHaveBeenCalledTimes(1);
  act(()=>publish('local-back',null));
  await waitFor(()=>expect(mocks.backButton).toBeTypeOf('function'));
  expect(mocks.api.write).not.toHaveBeenCalled();expect(mocks.api.disconnect).not.toHaveBeenCalled();
});

it.each([['Usage',false,'Return to terminal'],['Usage',true,'Return to terminal'],['Transcript',false,'Back'],['Transcript',true,'Return to terminal']] as const)('returns from %s to the opening terminal or a surviving session (closed=%s)',async(view,closeOrigin,back)=>{
  const user=await connectForNavigation('origin');
  mocks.api.connect.mockResolvedValue({sessionId:'other'});
  await user.click(screen.getByRole('button',{name:'Connect to Home'}));
  await user.type(screen.getByLabelText('Password'),'temporary-secret');await user.click(screen.getByRole('button',{name:'Connect'}));
  await waitFor(()=>expect(screen.getAllByRole('tab')).toHaveLength(2));
  await user.click(screen.getAllByRole('tab')[0]);
  if(view==='Usage')await user.click(screen.getByRole('button',{name:'Open AI account usage'}));
  else await chooseWorkspaceTool(user,'Transcript');
  await user.click(screen.getAllByRole('tab')[1]);
  if(view==='Usage')expect(mocks.accountUsageSession).toHaveBeenLastCalledWith('other');
  if(closeOrigin){await user.click(within(screen.getAllByRole('tab')[0].closest('.session-tab') as HTMLElement).getByRole('button',{name:'Disconnect Home'}));await waitFor(()=>expect(screen.getAllByRole('tab')).toHaveLength(1));}
  await user.click(screen.getByRole('button',{name:back}));
  expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true');
  const target=closeOrigin?'other':'origin';
  if(view==='Usage')expect(mocks.accountUsageSession).toHaveBeenLastCalledWith(target);
  expect(mocks.terminalPaneProps.mock.calls.slice().reverse().find(([props])=>props.session.id===target)?.[0].active).toBe(true);
  expect(mocks.api.connect).toHaveBeenCalledTimes(2);expect(mocks.api.disconnect).toHaveBeenCalledTimes(closeOrigin?1:0);expect(mocks.api.write).not.toHaveBeenCalled();
});

it('opens the Preferences installer from account usage setup without starting installation',async()=>{
  mocks.accountUsageCompanionRequired=true;mocks.realAgents=true;
  mocks.api.connect.mockResolvedValue({sessionId:'usage-needs-companion'});
  const user=await openConnection();await user.click(screen.getByRole('button',{name:'Connect'}));
  await screen.findByText('Live SSH terminal');await user.click(screen.getByRole('button',{name:'Open AI account usage'}));
  await user.click(await screen.findByRole('button',{name:'Install or update companion'}));
  expect((await screen.findByRole('button',{name:'Install companion'})).closest('[hidden]')).toBeNull();
  const preferences=within(screen.getByRole('dialog',{name:'Preferences'}));
  expect(preferences.getByRole('button',{name:'Install companion'})).toBeTruthy();
  expect(mocks.invoke.mock.calls.some(([command])=>command==='companion_install')).toBe(false);
  expect(mocks.api.disconnect).not.toHaveBeenCalled();
  await user.click(preferences.getByRole('button',{name:'Back'}));
  await user.type(preferences.getByRole('searchbox',{name:'Search settings'}),'About lazysh');
  await user.click(preferences.getByRole('button',{name:'About lazysh'}));
  await user.click(screen.getByRole('button',{name:'Close About lazysh'}));
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  await user.click(screen.getByRole('button',{name:'Preferences'}));
  const reopened=within(screen.getByRole('dialog',{name:'Preferences'}));
  expect(reopened.getByRole('button',{name:'Connections'})).toBeTruthy();
  expect(reopened.queryByRole('region',{name:'Host companion settings'})).toBeNull();
});

it('opens attachments from the live toolbar and retires held callbacks after navigation or unmount',async()=>{
  mocks.api.connect.mockResolvedValue({sessionId:'toolbar-attachments'});
  const user=await openConnection();await user.click(screen.getByRole('button',{name:'Connect'}));
  await screen.findByText('Live SSH terminal');
  const open=mocks.terminalPaneProps.mock.lastCall![0].onOpenAttachments;
  expect(open).toBeTypeOf('function');
  await act(async()=>open());await screen.findByText('Attach to this host');
  await chooseWorkspaceTool(user,'Usage');
  await screen.findByRole('button',{name:'Use latest report for Watch'});
  await act(async()=>open());expect(screen.queryByText('Attach to this host')).toBeNull();
  cleanup();await act(async()=>open());expect(mocks.api.write).not.toHaveBeenCalled();
});

it('uses the canonical Bed Mode mark decoratively beside one app name',async()=>{
  const {container}=render(<App/>);
  await screen.findByRole('button',{name:'Connect to Home'});
  const brand=container.querySelector('.brand')!;
  const mark=brand.querySelector('img')!;
  expect(mark).not.toBeNull();
  expect(mark.getAttribute('src')).toBe(canonicalBedMode);
  expect(mark.getAttribute('alt')).toBe('');
  expect(mark.getAttribute('aria-hidden')).toBe('true');
  expect(within(brand as HTMLElement).queryAllByRole('img',{name:/lazysh|Bed Mode/})).toHaveLength(0);
  expect(brand.textContent?.match(/lazysh/g)).toHaveLength(1);
  expect(brand.textContent).not.toContain('l_');
});

it('keeps the current build version on the same About action through locale changes', async () => {
  render(<App/>);
  const button = await screen.findByRole('button', { name: 'About lazysh · 2.3.4' });
  try {
    for (const labels of aboutLocales) {
      await act(async () => { await uiI18n.changeLanguage(labels.locale); });
      expect(screen.getByRole('button', { name: `${labels.region} · 2.3.4` })).toBe(button);
    }
  } finally { await act(async () => { await uiI18n.changeLanguage('en'); }); }
});

it.each(['LOCAL_LAUNCH_UNAVAILABLE','LOCAL_LAUNCH_WARM_UNSUPPORTED','LOCAL_LAUNCH_DIRECTORY_UNSUPPORTED','HOST_LAUNCH_MISSING','HOST_LAUNCH_AMBIGUOUS','HOST_LAUNCH_CHANGED','HOST_LAUNCH_BUSY','HOST_LAUNCH_INVALID'])('keeps an unrelated raw global sentinel lookalike verbatim: %s',async raw=>{
  render(<App/>);
  await screen.findByRole('button',{name:'Connect to Home'});
  try {
    await act(async()=>{window.dispatchEvent(new CustomEvent('lazysh-error',{detail:raw}));});
    for(const locale of ['en','pt-BR','es']) {
      await act(async()=>{await uiI18n.changeLanguage(locale);});
      expect(screen.getByRole('alert').querySelector('span')?.textContent).toBe(raw);
    }
  } finally { await act(async()=>{await uiI18n.changeLanguage('en');}); }
});

it('starts Workspace tools on seven primary destinations with the other tool groups as labelled pages',async()=>{
  const stored=new Map<string,string>();
  vi.stubGlobal('localStorage',{setItem:(key:string,value:string)=>stored.set(key,value),getItem:(key:string)=>stored.get(key)??null,removeItem:(key:string)=>stored.delete(key),length:0});
  const user=await connectForNavigation('short-tools');
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  const dialog=screen.getByRole('dialog',{name:'Workspace tools'});
  expect(dialog.querySelectorAll('details')).toHaveLength(0);
  const carousel=within(dialog).getByRole('region',{name:'Workspace tool pages'});
  expect(carousel.getAttribute('aria-roledescription')).toBe('carousel');
  const tabs=within(carousel).getAllByRole('tab');
  expect(tabs.map(tab=>tab.getAttribute('aria-label'))).toEqual(['Session views','More tools','Connections','Application options']);
  expect(tabs.map(tab=>tab.getAttribute('aria-selected'))).toEqual(['true','false','false','false']);
  expect(tabs.map(tab=>tab.tabIndex)).toEqual([0,-1,-1,-1]);
  const current=within(carousel).getByRole('tabpanel');
  expect(current.getAttribute('aria-label')).toBe('Session views, 1 of 4');
  expect(current.getAttribute('aria-roledescription')).toBe('page');
  expect(within(current).getAllByRole('button').map(button=>button.textContent)).toEqual(['Workspaces','Terminal','Agents','Files','Sessions','Usage','Attach']);
  expect(within(dialog).queryByRole('button',{name:'Transcript'})).toBeNull();
  expect((within(carousel).getByRole('button',{name:'Previous tools page'}) as HTMLButtonElement).disabled).toBe(true);
  const end=within(dialog).getByRole('button',{name:'End Home connection'});
  expect(end.closest('.workspace-tools-carousel')).toBeNull();expect(end.classList.contains('danger-button')).toBe(true);
  await user.click(within(carousel).getByRole('button',{name:'Next tools page'}));
  expect(within(carousel).getByRole('tabpanel').getAttribute('aria-label')).toBe('More tools, 2 of 4');
  expect(within(within(carousel).getByRole('tabpanel')).getAllByRole('button').map(button=>button.textContent)).toEqual(['Apple status','Transcript','Diff','Preview','Dictate','Devices']);
  // Arrow keys move the selected page tab and its focus; Home and End reach the ends.
  tabs[1].focus();await user.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(tabs[2]);expect(tabs[2].getAttribute('aria-selected')).toBe('true');
  expect(within(within(carousel).getByRole('tabpanel')).getByRole('button',{name:'New connection'})).toBeTruthy();
  await user.keyboard('{End}');expect(document.activeElement).toBe(tabs[3]);
  expect((within(carousel).getByRole('button',{name:'Next tools page'}) as HTMLButtonElement).disabled).toBe(true);
  await user.keyboard('{Home}');expect(document.activeElement).toBe(tabs[0]);
  await user.click(tabs[1]);
  await user.click(within(dialog).getByRole('button',{name:'Transcript'}));
  expect(screen.queryByRole('dialog',{name:'Workspace tools'})).toBeNull();
  // Reopening the sheet returns to the page last turned to, which outlives this session.
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  const reopened=within(screen.getByRole('dialog',{name:'Workspace tools'})).getByRole('tabpanel');
  expect(reopened.getAttribute('aria-label')).toBe('More tools, 2 of 4');
  expect(mocks.api.disconnect).not.toHaveBeenCalled();expect(mocks.api.write).not.toHaveBeenCalled();
  // A restarted app with a new connection still opens on that page.
  cleanup();
  const restarted=await connectForNavigation('short-tools-restarted');
  await restarted.click(screen.getByRole('button',{name:'Workspace tools'}));
  expect(within(screen.getByRole('dialog',{name:'Workspace tools'})).getByRole('tabpanel').getAttribute('aria-label')).toBe('More tools, 2 of 4');
});

it('keeps Workspace tools open when Agents becomes unavailable',async()=>{
  let receive!:(event:import('./bridge').SshEvent)=>void;
  mocks.api.connect.mockImplementation(async(_id,_credentials,onEvent)=>{receive=onEvent;return {sessionId:'agents-disconnect'};});
  const user=await openConnection();
  await user.click(screen.getByRole('button',{name:'Connect'}));
  await screen.findByText('Live SSH terminal');
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  const dialog=screen.getByRole('dialog',{name:'Workspace tools'});
  const agents=within(dialog).getByRole('button',{name:'Agents'});
  expect(agents).toHaveProperty('disabled',false);
  await act(async()=>{receive({type:'closed',message:'Connection closed'});});
  expect(agents).toHaveProperty('disabled',true);
  await user.click(agents);
  expect(screen.getByRole('dialog',{name:'Workspace tools'})).toBe(dialog);
});

it('opens remote push settings through Preferences',async()=>{
  const user=userEvent.setup();
  render(<App/>);
  await user.click(await screen.findByRole('button',{name:'Workspace tools'}));
  const tools=within(screen.getByRole('dialog',{name:'Workspace tools'}));
  expect(tools.queryByRole('button',{name:'Remote push settings'})).toBeNull();
  await user.click(tools.getByRole('button',{name:'Preferences'}));
  await user.click(screen.getByRole('button',{name:'Notifications'}));
  expect(await screen.findByText('Native push registration controls')).toBeTruthy();
});

it('opens Cloud service settings without a terminal session',async()=>{
  const user=userEvent.setup();render(<App/>);
  await user.click(await screen.findByRole('button',{name:'Workspace tools'}));
  await user.click(within(screen.getByRole('dialog',{name:'Workspace tools'})).getByRole('button',{name:'Preferences'}));
  await user.click(screen.getByRole('button',{name:'Cloud service'}));
  expect(await screen.findByLabelText('Cloud service origin')).toBeTruthy();
  expect(mocks.api.connect).not.toHaveBeenCalled();
});

async function openAppleStatus() {
  mocks.api.connect.mockResolvedValue({sessionId:'apple-current'});
  const user=await openConnection();
  await user.click(screen.getByRole('button',{name:'Connect'}));
  await screen.findByText('Live SSH terminal');
  await chooseWorkspaceTool(user,'Apple status');
  return user;
}

it('opens Apple status for the exact active session and routes review to agents',async()=>{
  const user=await openAppleStatus();
  expect(await screen.findByText('Apple controls for apple-current')).toBeTruthy();
  await user.click(screen.getByRole('button',{name:'Review Apple approval'}));
  expect(await screen.findByText('Agent companion')).toBeTruthy();
});

it('brings the exact approval a Watch review named into view without deciding it',async()=>{
  mocks.realAgents=true;mocks.appleApprovalId='b714333f-82b1-4ee0-a383-6fd6dc1eca02';
  const request=(id:string,command:string)=>({id,expectedHash:'a'.repeat(64),agent:'claude',sessionId:'agent-session',project:'/work',paneId:'%7',toolName:'Bash',toolInput:{command},createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+300000).toISOString()});
  const fallback=mocks.invoke.getMockImplementation();
  mocks.invoke.mockImplementation(async(command,args)=>command==='agent_approvals'?{schemaVersion:1,requests:[request('b714333f-82b1-4ee0-a383-6fd6dc1eca01','first'),request(mocks.appleApprovalId!,'second')]}:command==='agent_snapshot'?{schemaVersion:1,sessions:[]}:fallback?.(command,args));
  const user=await openAppleStatus();
  await user.click(await screen.findByRole('button',{name:'Review Apple approval'}));
  await waitFor(()=>expect(document.activeElement?.getAttribute('aria-labelledby')).toBe(`approval-${mocks.appleApprovalId}`));
  expect(mocks.invoke.mock.calls.some(([command])=>command==='resolve_agent_approval')).toBe(false);
});

it('runs workspace tools and application actions from the keyboard-only command palette',async()=>{
  mocks.api.connect.mockResolvedValue({sessionId:'palette-session'});
  const user=await openConnection();await user.click(screen.getByRole('button',{name:'Connect'}));
  await screen.findByText('Live SSH terminal');
  await user.keyboard('{Control>}k{/Control}');
  const search=await screen.findByRole('combobox',{name:'Search hosts, sessions and commands'});
  expect(within(screen.getByRole('listbox')).getByRole('option',{name:/^Home.*Current$/})).toBeTruthy();
  await user.keyboard('usage{Enter}');
  await screen.findByRole('button',{name:'Use latest report for Watch'});
  expect(screen.queryByRole('dialog',{name:'Command palette'})).toBeNull();
  expect(search.isConnected).toBe(false);
  await user.keyboard('{Control>}k{/Control}');
  await user.keyboard('prefs');
  expect(screen.getAllByRole('option')[0].textContent).toContain('Preferences');
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog',{name:'Preferences'})).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.keyboard('{Control>}k{/Control}');
  await user.keyboard('terminal{Escape}');
  expect(screen.queryByRole('dialog',{name:'Command palette'})).toBeNull();
  await screen.findByRole('button',{name:'Use latest report for Watch'});
});

it('honors the connection shortcut and protects credential dialogs from global shortcuts',async()=>{
  const user=userEvent.setup();
  render(<App/>);
  await screen.findByRole('button',{name:'Connect to Home'});
  await user.keyboard('{Control>}n{/Control}');
  expect(screen.getByLabelText('Search hosts, sessions and commands')).toBeTruthy();
  await user.click(screen.getByRole('option',{name:/Home.*dev@home.local/}));
  await user.click(screen.getByLabelText('Password'));
  await user.keyboard('{Control>}k{/Control}');
  expect(screen.queryByLabelText('Search hosts, sessions and commands')).toBeNull();
  expect(screen.getByLabelText('Password')).toBeTruthy();
});

it('switches tabs by numbered shortcut and accepts gestures only from the active session',async()=>{
  mocks.api.connect.mockResolvedValueOnce({sessionId:'first'}).mockResolvedValueOnce({sessionId:'second'});
  const user=await openConnection();
  await user.click(screen.getByRole('button',{name:'Connect'}));
  await screen.findByText('Live SSH terminal');
  await user.click(screen.getByRole('button',{name:'Connect to Home'}));
  await user.type(screen.getByLabelText('Password'),'second-secret');
  await user.click(screen.getByRole('button',{name:'Connect'}));
  await waitFor(()=>expect(screen.getAllByRole('tab',{name:'Home'})).toHaveLength(2));
  const tabs=()=>screen.getAllByRole('tab',{name:'Home'});
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
  act(()=>window.dispatchEvent(new CustomEvent('lazysh-terminal-action',{detail:{sessionId:'first',action:'nextSession'}})));
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
  act(()=>window.dispatchEvent(new CustomEvent('lazysh-terminal-action',{detail:{sessionId:'second',action:'nextSession'}})));
  expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
  await user.keyboard('{Control>}2{/Control}');
  expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
  await user.keyboard('{Control>}o{/Control}');
  expect(screen.getByText('Switch terminal session')).toBeTruthy();
  await user.click(screen.getByRole('button',{name:'Close Switch terminal session'}));
  await user.keyboard('{Control>}w{/Control}');
  await waitFor(()=>expect(mocks.api.disconnect).toHaveBeenCalledWith('second'));
  expect(screen.getAllByRole('tab',{name:'Home'})).toHaveLength(1);
});

it('uses the existing guarded dialog shell for long mobile tasks and keeps choices separate', async () => {
  const user=userEvent.setup(); render(<App />);
  const preferences=await screen.findByRole('button',{name:'Preferences'});
  await user.click(preferences);
  const dialog=screen.getByRole('dialog',{name:'Preferences'});
  expect(dialog.parentElement?.getAttribute('data-mobile-presentation')).toBe('page');
  expect(dialog.querySelector('.dialog-content')).not.toBeNull();
  const connections=within(dialog).getByRole('button',{name:'Connections'});
  expect(within(dialog).queryByRole('region',{name:'Default multiplexer'})).toBeNull();
  await user.click(connections);
  expect(within(dialog).getByRole('region',{name:'Default multiplexer'})).toBeTruthy();
  // #2535: the device-wide Data saver needs no session here.
  await user.click(within(dialog).getByRole('checkbox',{name:'Data saver'}));
  expect(localStorage.setItem).toHaveBeenCalledWith('lazysh.hostBrowserDataSaver.v1','true');
  await user.click(within(dialog).getByRole('button',{name:'Back'}));
  const security=within(dialog).getByRole('button',{name:'Security and app lock'});
  expect(within(dialog).queryByRole('region',{name:'App lock settings'})).toBeNull();
  await user.click(security);
  expect(within(dialog).getByRole('region',{name:'App lock settings'})).toBeTruthy();
  expect(within(dialog).getByText(/Require device authentication when returning/)).toBeTruthy();
  within(dialog).getByRole('button',{name:'Close Preferences'}).focus();
  await user.keyboard('{Escape}'); expect(screen.getByRole('dialog',{name:'Preferences'})).toBe(dialog);
  await user.keyboard('{Escape}'); expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(preferences);
  await user.click(screen.getByRole('button',{name:'Connect to Home'}));
  const connection=screen.getByRole('dialog',{name:'Connect to Home'});
  expect(connection.parentElement?.getAttribute('data-mobile-presentation')).toBe('page');
  await user.click(within(connection).getByRole('button',{name:'Close Connect to Home'}));
  expect(screen.queryByRole('dialog')).toBeNull();
});

/** #1380 and #1435: the visible navigation action opens the page, and Android Back always closes it first. */
describe('the navigation page and Android Back on a phone',()=>{
  const phone=()=>vi.stubGlobal('matchMedia',vi.fn((query:string)=>({matches:query.includes('max-width')||query.includes('coarse'),media:query,addEventListener:vi.fn(),removeEventListener:vi.fn()})));
  const page=()=>screen.getByRole('complementary',{name:'Hosts and connections'});
  const handle=()=>document.querySelector<HTMLElement>('.gesture-action-chrome [aria-label="Open hosts"]');
  // The first-run tour opens 0.9 s after connecting and covers the page; these tests are about the page, not the tour.
  const stored=(values:Record<string,string>)=>vi.mocked(localStorage.getItem).mockImplementation(key=>values[key]??null);
  const tourSeen={[gestureTourKey]:String(gestureTourVersion)};
  beforeEach(()=>{phone();stored({...tourSeen,[actionBarKey]:'true'});act(()=>setGestureInsets({left:32,right:32,bottom:48,mandatoryBottom:48,navigation:'gesture'}));});
  afterEach(()=>{act(()=>{setGestureInsets(unknownInsets);savePreferences(defaults);});});

  it('offers the navigation action while the page is closed and makes it inert while the page is open, and Back closes the page',async()=>{
    const user=await connectForNavigation('handle-owner');
    await waitFor(()=>expect(handle()).not.toBeNull());
    expect(page().classList.contains('sidebar-open')).toBe(false);
    await user.click(handle()!);
    expect(page().classList.contains('sidebar-open')).toBe(true);
    expect(handle()?.closest('[inert]')).not.toBeNull();
    expect(mocks.backButton).toBeTypeOf('function');
    act(()=>mocks.backButton?.({canGoBack:false}));
    expect(page().classList.contains('sidebar-open')).toBe(false);
    await waitFor(()=>expect(handle()).not.toBeNull());
    expect(mocks.api.disconnect).not.toHaveBeenCalled();
  });

  it('hides the action bar by default and shows it again when the setting is on', async()=>{
    stored(tourSeen);
    await connectForNavigation('default-owner');
    await waitFor(()=>expect(screen.getByText('Live SSH terminal')).toBeTruthy());
    expect(document.querySelector('.gesture-action-chrome')).toBeNull();
    cleanup();
    stored({...tourSeen,[actionBarKey]:'true'});
    await connectForNavigation('on-owner');
    await waitFor(()=>expect(handle()).not.toBeNull());
  });

  it.each([['view-switch','viewSwitch'],['bottom-menu','bottomMenu']])('keeps the action bar with the setting off when the %s gesture is switched off, so its action is not gesture-only',async(_name,gesture)=>{
    stored(tourSeen);
    act(()=>savePreferences({...defaults,edgeGestures:{...defaults.edgeGestures,leftMenu:true,bottomMenu:true,viewSwitch:true,zoneWidth:40,[gesture]:false}}));
    await connectForNavigation('gesture-off-owner');
    await waitFor(()=>expect(handle()).not.toBeNull());
  });

  it('keeps a Back handler registered, closes the page every time, and never leaves the app',async()=>{
    const user=await connectForNavigation('cycle-owner');
    await waitFor(()=>expect(handle()).not.toBeNull());
    for(let cycle=0;cycle<100;cycle++){
      await user.click(handle()!);
      expect(page().classList.contains('sidebar-open'),`cycle ${cycle}: open`).toBe(true);
      // Android leaves the app on a Back that has no handler, so the handler must exist the moment the page can be seen.
      expect(mocks.backButton,`cycle ${cycle}: handler`).toBeTypeOf('function');
      act(()=>mocks.backButton?.({canGoBack:false}));
      expect(page().classList.contains('sidebar-open'),`cycle ${cycle}: closed`).toBe(false);
      await waitFor(()=>expect(handle()).not.toBeNull());
    }
    expect(mocks.api.disconnect).not.toHaveBeenCalled();
    expect(screen.getByText('Live SSH terminal')).toBeTruthy();
    // A hundred open and close cycles take about 5 s: past the default timeout on a loaded runner.
  },30_000);
});

const confirmedHostKey='lazysh.hostBrowserConfirmed.v1';
function hostBrowserSwitch(confirmed:boolean,enabled:()=>boolean) {
  vi.mocked(localStorage.getItem).mockImplementation(key=>key===confirmedHostKey && confirmed ? JSON.stringify(['home']) : null);
  mocks.invoke.mockImplementation(async command=>command==='get_host_browser_settings'?{schemaVersion:1,revision:1,hostBrowserEnabled:enabled()}:false);
}
it.each([['confirmed on this device and on in the host\'s settings',true,true,true],['on in the host but never confirmed here',false,true,false],['confirmed here but off in the host',true,false,false]])('offers the Host browser tool only for a host whose switch is on and confirmed: %s',async(_name,confirmed,enabled,offered)=>{
  hostBrowserSwitch(confirmed,()=>enabled);
  const user=await connectForNavigation('browser-host');
  await user.click(screen.getByRole('button',{name:'Workspace tools'}));
  const dialog=screen.getByRole('dialog',{name:'Workspace tools'});
  await user.click(within(dialog).getByRole('button',{name:'Next tools page'}));
  await waitFor(()=>expect(within(within(dialog).getByRole('tabpanel')).queryByRole('button',{name:'Host browser'})!==null).toBe(offered));
  expect(mocks.invoke.mock.calls.some(([command])=>command==='get_host_browser_settings')).toBe(confirmed);
});
it.each(['Preview','Files','Diff'])('shows %s once after the Host browser was opened, without remounting the Host browser',async tool=>{
  hostBrowserSwitch(true,()=>true);
  const errors=vi.spyOn(console,'error').mockImplementation(()=>undefined);
  const user=await connectForNavigation('browser-host');
  await waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('get_host_browser_settings',{sessionId:'browser-host'},expect.anything()));
  await chooseWorkspaceTool(user,'Host browser');
  expect((await screen.findByText('Host browser for browser-host')).hidden).toBe(false);
  await chooseWorkspaceTool(user,tool);
  await waitFor(()=>expect(screen.getByText('Host browser for browser-host').hidden).toBe(true));
  await new Promise(resolve=>setTimeout(resolve,50));
  expect(mocks.hostBrowser.mock.calls).toEqual([['mount','browser-host']]);
  expect(errors.mock.calls.some(call=>String(call[0]).includes('same key'))).toBe(false);
  errors.mockRestore();
});
it('shows the Host browser on a page asked for by a tap, and ignores a request when the tool is not offered',async()=>{
  hostBrowserSwitch(true,()=>true);
  const {requestHostBrowserOpen}=await import('./hostBrowser/openRequest');
  await connectForNavigation('browser-host');
  await waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('get_host_browser_settings',{sessionId:'browser-host'},expect.anything()));
  expect(mocks.hostBrowser).not.toHaveBeenCalled();
  act(()=>{requestHostBrowserOpen('another-session','https://other.example/');});
  expect(mocks.hostBrowser).not.toHaveBeenCalled();
  act(()=>{requestHostBrowserOpen('browser-host','https://example.com/docs');});
  const link=await screen.findByRole('link',{name:'open 1 https://example.com/docs'});
  expect((link.parentElement as HTMLElement).hidden).toBe(false);
  act(()=>{requestHostBrowserOpen('browser-host','https://example.com/next');});
  await screen.findByRole('link',{name:'open 2 https://example.com/next'});
  expect(mocks.hostBrowser.mock.calls).toEqual([['mount','browser-host']]);
});
it('keeps an opened Host browser running while another tool shows, and ends it when the switch is turned off',async()=>{
  let enabled=true;
  hostBrowserSwitch(true,()=>enabled);
  const user=await connectForNavigation('browser-host');
  await waitFor(()=>expect(mocks.invoke).toHaveBeenCalledWith('get_host_browser_settings',{sessionId:'browser-host'},expect.anything()));
  expect(mocks.hostBrowser).not.toHaveBeenCalled();
  await chooseWorkspaceTool(user,'Host browser');
  expect((await screen.findByText('Host browser for browser-host')).hidden).toBe(false);
  expect(mocks.hostBrowser.mock.calls).toEqual([['mount','browser-host']]);
  await chooseWorkspaceTool(user,'Usage');
  await waitFor(()=>expect(screen.getByText('Host browser for browser-host').hidden).toBe(true));
  await chooseWorkspaceTool(user,'Host browser');
  await waitFor(()=>expect(screen.getByText('Host browser for browser-host').hidden).toBe(false));
  expect(mocks.hostBrowser.mock.calls).toEqual([['mount','browser-host']]);
  enabled=false;
  const {announceHostBrowserSwitch}=await import('./hostBrowserConfirmation');
  await act(async()=>announceHostBrowserSwitch());
  await waitFor(()=>expect(mocks.hostBrowser.mock.calls).toEqual([['mount','browser-host'],['unmount','browser-host']]));
  expect(screen.queryByText('Host browser for browser-host')).toBeNull();
  expect(await screen.findByText('Live SSH terminal')).toBeTruthy();
});

it('opens the host browser external target on the device and the loopback target in Preview',async()=>{
  hostBrowserSwitch(true,()=>true);
  const user=await connectForNavigation('browser-host');
  await chooseWorkspaceTool(user,'Host browser');
  await user.click(await screen.findByRole('button',{name:'Open browser test external'}));
  await waitFor(()=>expect(mocks.api.openWebUrl).toHaveBeenCalledWith('https://example.org/'));
  mocks.invoke.mockImplementation(async command=>command==='list_previews'?[]:command==='start_preview'?{id:'p1',remotePort:5173,remoteAddress:'127.0.0.1',localPort:41234,url:'http://127.0.0.1:41234/'}:false);
  await user.click(screen.getByRole('button',{name:'Open browser test preview'}));
  const frame=await screen.findByTitle('Host browser preview on port 5173');
  expect(frame.getAttribute('src')).toBe('http://127.0.0.1:41234/hello?q=1');
});

it('keeps the retained Host browser mounted when Preview opens',async()=>{
  const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
  hostBrowserSwitch(true,()=>true);
  const user=await connectForNavigation('browser-host');
  await chooseWorkspaceTool(user,'Host browser');
  expect(await screen.findByText('Host browser for browser-host')).toBeTruthy();
  mocks.invoke.mockImplementation(async command=>command==='list_previews'?[]:false);
  await chooseWorkspaceTool(user,'Preview');
  expect(await screen.findByRole('region',{name:'Browser previews'})).toBeTruthy();
  expect(mocks.hostBrowser.mock.calls).toEqual([['mount','browser-host']]);
  expect(errors.mock.calls.some(call=>String(call[0]).includes('same key'))).toBe(false);
});
