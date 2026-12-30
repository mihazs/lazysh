// @vitest-environment jsdom
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {render,screen,fireEvent,act,cleanup} from '@testing-library/react';
import {applyAccessStatus} from './access';
import {formatDateTime,t,uiI18n} from './i18n/core';
const {hooks,discover,discoverV6}=vi.hoisted(()=>({hooks:vi.fn(),discover:vi.fn(),discoverV6:vi.fn()}));
vi.mock('./bridge',()=>({api:{companionHooks:hooks,companionHookDiscovery:(session:string,version:number)=>version===6?discoverV6(session,version):discover(session,version)}}));
import CompanionHooksPanel,{parseHookStatus,parseHookDiscovery} from './CompanionHooksPanel';
const inspected={schemaVersion:1,supported:true,state:null,installPlan:'a'.repeat(64),removePlan:'b'.repeat(64),reporting:'notChecked',trust:'notChecked'};
let epoch=1000;
beforeEach(async()=>{hooks.mockReset();discoverV6.mockReset().mockRejectedValue({kind:'remote_command_failed'});discover.mockReset().mockResolvedValue({schemaVersion:5,supported:true,managedSetupSupported:true,agents:[],truncated:false});await uiI18n.changeLanguage('en');applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(++epoch),nonce:'d'.repeat(64)});});
afterEach(cleanup);
function selectProfile(agent='codex'){fireEvent.change(screen.getByLabelText('Hook provider'),{target:{value:agent}});fireEvent.change(screen.getByLabelText('Host profile directory'),{target:{value:'/owned/profile'}});}
it('refuses unsafe plans and treats conflicts and unsupported filesystems as non-writable',()=>{
  expect(parseHookStatus(inspected).installPlan).toBe(inspected.installPlan);
  for(const patch of [{schemaVersion:2},{installPlan:'foreign'},{trust:'trusted'},{reporting:'verified'},{state:'other'}])expect(()=>parseHookStatus({...inspected,...patch})).toThrow();
  expect(parseHookStatus({...inspected,state:'conflict'}).installPlan).toBeUndefined();
  expect(parseHookStatus({schemaVersion:1,supported:false,reason:'HooksAclUnsupported',reporting:'notChecked',trust:'notChecked'}).supported).toBe(false);
});
it('requires inspection and a separate explicit install before refreshing reporting-neutral status',async()=>{
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  render(<CompanionHooksPanel sessionId="owned-ssh" visible/>);selectProfile();
  expect(hooks).not.toHaveBeenCalled();expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  expect(await screen.findByText('Hooks configured. Live reporting has not been verified.')).toBeTruthy();
  expect(hooks.mock.calls[1]).toEqual(['owned-ssh',{agent:'codex',action:'install',profileRoot:'/owned/profile',expectedPlan:inspected.installPlan}]);
  expect(hooks).toHaveBeenCalledTimes(3);
});
it('retires old selections and never restores stale install plans on a new connection',async()=>{
  let finish!:(value:unknown)=>void;hooks.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  const view=render(<CompanionHooksPanel sessionId="old" visible/>);selectProfile();fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  view.rerender(<CompanionHooksPanel sessionId="new" visible/>);
  await act(async()=>{finish(inspected);});
  expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();expect(hooks).toHaveBeenCalledTimes(1);
});
it('requires a fresh inspection after an uncertain write without retrying it',async()=>{
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'uncertain'},reporting:'notChecked',trust:'notChecked'});
  render(<CompanionHooksPanel sessionId="uncertain" visible/>);selectProfile();fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent','Setup could not be confirmed. Inspect again before retrying.');
  expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();expect(hooks).toHaveBeenCalledTimes(2);
});
it.each([['gemini','/home/user/.gemini'],['cursor','/home/user/.cursor'],['droid','/home/user/.factory'],['cline','/home/user/.cline']] as const)('uses the explicit %s profile only after inspection',async(agent,placeholder)=>{
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  render(<CompanionHooksPanel sessionId="new-provider" visible/>);
  fireEvent.change(screen.getByLabelText('Hook provider'),{target:{value:agent}});
  expect(screen.getByLabelText('Host profile directory')).toHaveProperty('placeholder',placeholder);
  expect(hooks).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Host profile directory'),{target:{value:`/owned/${agent} profile`}});
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  await screen.findByText('Hooks configured. Live reporting has not been verified.');
  expect(hooks.mock.calls[1]).toEqual(['new-provider',{agent,action:'install',profileRoot:`/owned/${agent} profile`,expectedPlan:inspected.installPlan}]);
});

it('keeps Cline loading guidance configured-only and reporting unverified',async()=>{
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({...inspected,state:'configured'});
  render(<CompanionHooksPanel sessionId="cline-loading" visible/>);selectProfile('cline');
  const guide='Start a new Cline session with this profile to load the root-only plugin, then start a turn. Existing plugin restrictions still apply.';
  expect(screen.queryByText(guide)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));await screen.findByRole('button',{name:'Install or update hooks'});
  expect(screen.queryByText(guide)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(await screen.findByText(guide)).toBeTruthy();
  expect(screen.getByText('Hooks configured. Live reporting has not been verified.')).toBeTruthy();
  expect(hooks.mock.calls.map(call=>call[1].action)).toEqual(['status','status']);
});

it('explains required native Droid standalone setup without enabling mutation',async()=>{
  hooks.mockResolvedValue({schemaVersion:1,supported:false,reason:'HooksDroidStandaloneRequired',reporting:'notChecked',trust:'notChecked'});
  render(<CompanionHooksPanel sessionId="droid-fallback" visible/>);selectProfile('droid');fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(await screen.findByText('Create standalone hooks.json in Droid’s /hooks UI, then inspect again. Existing settings and legacy hooks are not migrated.')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();expect(hooks).toHaveBeenCalledTimes(1);
});

it('reveals the exact hook workflow once without inspecting or installing and preserves its drafts',()=>{
  const request={sessionId:'owned-hook-setup'};
  const view=render(<CompanionHooksPanel sessionId="owned-hook-setup" visible reveal={request}/>);
  const disclosure=view.container.querySelector('details')!;
  expect(disclosure.open).toBe(true);
  expect(document.activeElement).toBe(disclosure.querySelector('summary'));
  selectProfile();expect(hooks).not.toHaveBeenCalled();
  fireEvent.click(disclosure.querySelector('summary')!);expect(disclosure.open).toBe(false);
  view.rerender(<CompanionHooksPanel sessionId="owned-hook-setup" visible={false} reveal={request}/>);
  view.rerender(<CompanionHooksPanel sessionId="owned-hook-setup" visible reveal={request}/>);
  expect(disclosure.open).toBe(false);expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','/owned/profile');
  view.rerender(<CompanionHooksPanel sessionId="owned-hook-setup" visible reveal={{sessionId:'owned-hook-setup'}}/>);
  expect(disclosure.open).toBe(true);expect(hooks).not.toHaveBeenCalled();
});

it.each(['hidden','other-source','revoked'])('drops a %s reveal request without replaying it later',state=>{
  if(state==='revoked')applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:true,generation:String(++epoch)});
  const request={sessionId:state==='other-source'?'old-source':'owned-hook-setup'};
  const view=render(<CompanionHooksPanel sessionId="owned-hook-setup" visible={state!=='hidden'} reveal={request}/>);
  const disclosure=view.container.querySelector('details')!;
  expect(disclosure.open).toBe(false);expect(hooks).not.toHaveBeenCalled();
  if(state==='revoked')applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(++epoch),nonce:'d'.repeat(64)});
  view.rerender(<CompanionHooksPanel sessionId={request.sessionId} visible reveal={request}/>);
  expect(disclosure.open).toBe(false);expect(hooks).not.toHaveBeenCalled();
});

const detected={schemaVersion:1,supported:true,managedSetupSupported:true,agents:[{agent:'codex',setup:'managed',executable:{path:'/owned/bin/codex',source:'path'},profiles:[{path:'/owned/custom profile',source:'CODEX_HOME',state:'directory'}]}],truncated:false};
const detectedV2={...detected,schemaVersion:2};
const detectedV3={...detected,schemaVersion:3};
const detectedV4={...detected,schemaVersion:4};
const detectedV5={...detected,schemaVersion:5};
const unsupportedCompanion={kind:'remote_command_failed',message:'owned unsupported schema'};
function openDiscovery(container:HTMLElement){const details=container.querySelector('details')!;details.open=true;fireEvent(details,new Event('toggle'));return details;}
it('validates bounded discovery and refuses unknown providers, capabilities and private payload fields',()=>{
  expect(parseHookDiscovery(detected).agents[0].profiles[0].path).toBe('/owned/custom profile');
  for(const patch of [{schemaVersion:2},{privateConfig:'must not be accepted'},{supported:'yes'},{managedSetupSupported:'yes'},{truncated:1},{supported:false},{agents:Array(12).fill(detected.agents[0])},{agents:[detected.agents[0],detected.agents[0]]}])expect(()=>parseHookDiscovery({...detected,...patch})).toThrow();
  expect(parseHookDiscovery({...detected,agents:[{...detected.agents[0],agent:'cline'}]}).agents[0].setup).toBe('managed');
  expect(()=>parseHookDiscovery({...detected,agents:[{agent:'cline',setup:'healthOnly',executable:null,profiles:[]}]})).toThrow();
  const original=detected.agents[0];
  for(const patch of [{agent:'unknown'},{setup:'healthOnly'},{executable:{path:'/owned/codex',source:'other'}},{profiles:[{path:null,source:'default',state:'directory'}]},{profiles:[{path:'/owned/../foreign',source:'default',state:'directory'}]},{executable:{path:'relative/codex',source:'path'}},{privateContents:'refused'},{profiles:[{path:'/owned/profile',source:'default',state:'configured'}]},{profiles:[{path:'x'.repeat(4097),source:'default',state:'missing'}]},{profiles:[{path:'/owned/profile',source:'default\nprivate',state:'directory'}]},{profiles:Array(9).fill(original.profiles[0])}])expect(()=>parseHookDiscovery({...detected,agents:[{...original,...patch}]})).toThrow();
});
it('accepts current and legacy Kimi metadata in frozen v1 while retaining seven managed providers',()=>{
  const profiles=[{path:'/owned/.kimi-code',source:'HOME',state:'directory'},{path:'/owned/.kimi',source:'HOME',state:'missing'}];
  const kimi={agent:'kimi',setup:'manual',executable:{path:'/owned/bin/kimi',source:'path'},profiles};
  expect(parseHookDiscovery({...detected,agents:[kimi]}).agents[0].profiles).toEqual(profiles);
  for(const [index,source] of ['KIMI_CODE_HOME','KIMI_SHARE_DIR'].entries()){
    for(const profile of [{path:'/owned/current-or-legacy ',source,state:'directory'},{path:'/owned/missing',source,state:'missing'},{path:null,source,state:'invalid'}]){
      const selected=profiles.map((entry,i)=>i===index?profile:entry);
      expect(parseHookDiscovery({...detected,agents:[{...kimi,profiles:selected}]}).agents[0].profiles).toEqual(selected);
    }
  }
  for(const agent of ['claude','codex','droid','gemini','cursor','opencode','cline'])expect(parseHookDiscovery({...detected,agents:[{...detected.agents[0],agent}]}).agents[0].setup).toBe('managed');
  for(const state of ['unavailable','invalid']){
    const fallback={path:null,source:'HOME',state};
    expect(parseHookDiscovery({...detected,agents:[{...kimi,profiles:[fallback]}]}).agents[0].profiles).toEqual([fallback]);
    expect(()=>parseHookDiscovery({...detected,agents:[{...kimi,profiles:[fallback,fallback]}]})).toThrow();
  }
  expect(()=>parseHookDiscovery({...detected,agents:[{...kimi,setup:'managed'}]})).toThrow();
  expect(()=>parseHookDiscovery({...detected,schemaVersion:2,agents:[kimi]})).toThrow();
});
it('detects only opened visible setup and requires an explicit profile selection and inspected install',async()=>{
  discover.mockResolvedValue(detectedV5);hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  const view=render(<CompanionHooksPanel sessionId="discovered-host" visible/>);
  expect(discover).not.toHaveBeenCalled();expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','');
  openDiscovery(view.container);
  const row=await screen.findByRole('button',{name:/Codex.*Installed executable/});
  expect(discover).toHaveBeenCalledExactlyOnceWith('discovered-host',5);expect(row.getAttribute('aria-pressed')).toBe('false');expect(hooks).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);
  fireEvent.click(row);expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','/owned/custom profile');expect(hooks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  await screen.findByText('Hooks configured. Live reporting has not been verified.');
  expect(hooks.mock.calls[1]).toEqual(['discovered-host',{agent:'codex',action:'install',profileRoot:'/owned/custom profile',expectedPlan:inspected.installPlan}]);
});
it('keeps installed executable, missing profile, manual setup and health-only capabilities separate',async()=>{
  discover.mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockResolvedValue({...detectedV3,truncated:true,agents:[{...detected.agents[0],profiles:[{path:'/missing',source:'CODEX_HOME',state:'missing'}]},{agent:'kimi',setup:'manual',executable:{path:'/owned/bin/kimi',source:'path'},profiles:[{path:'/owned/.kimi-code',source:'KIMI_CODE_HOME',state:'directory'},{path:'/owned/.kimi',source:'HOME',state:'directory'}]},{agent:'aider',setup:'healthOnly',executable:{path:'/owned/bin/aider',source:'path'},profiles:[]}]});
  const view=render(<CompanionHooksPanel sessionId="capabilities" visible/>);openDiscovery(view.container);
  expect(await screen.findByRole('button',{name:/Codex.*Profile missing/})).toHaveProperty('disabled',true);
  for(const row of screen.getAllByRole('button',{name:/Kimi.*Manual setup/}))expect(row).toHaveProperty('disabled',true);expect(screen.getByRole('button',{name:/Aider.*Callback health only/})).toHaveProperty('disabled',true);
  expect(screen.getByText('Some locations were not checked. Use a manual path if needed.')).toBeTruthy();expect(hooks).not.toHaveBeenCalled();
  selectProfile();expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',false);
});
it.each(['hidden','source','closed','locked'])('drops late discovery on %s without selecting a profile',async(state)=>{
  let finish!:(value:unknown)=>void;discover.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  const view=render(<CompanionHooksPanel sessionId="old-discovery" visible/>);const details=openDiscovery(view.container);
  await act(async()=>{});const completeOld=finish;
  if(state==='hidden')view.rerender(<CompanionHooksPanel sessionId="old-discovery" visible={false}/>);
  if(state==='source')view.rerender(<CompanionHooksPanel sessionId="new-discovery" visible/>);
  if(state==='closed'){details.open=false;fireEvent(details,new Event('toggle'));}
  if(state==='locked')applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:true,generation:String(++epoch)});
  await act(async()=>completeOld(detectedV5));
  expect(screen.queryByRole('button',{name:/Codex.*Installed executable/})).toBeNull();expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','');expect(hooks).not.toHaveBeenCalled();
});
it('retains manual inspection when discovery is unavailable, but disables managed setup when explicitly unsupported',async()=>{
  discover.mockRejectedValueOnce(new Error('Old companion'));
  const view=render(<CompanionHooksPanel sessionId="legacy" visible/>);openDiscovery(view.container);
  await screen.findByText('Detection unavailable. Update the companion or choose a profile manually.');selectProfile();expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',false);
  discover.mockResolvedValue({...detectedV5,managedSetupSupported:false});view.rerender(<CompanionHooksPanel sessionId="unsupported" visible/>);
  await screen.findByText('Managed hook setup is not supported on this host filesystem yet.');selectProfile();expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);expect(hooks).not.toHaveBeenCalled();
});

it('retires inspected plans when another detected profile is explicitly selected',async()=>{
  discover.mockResolvedValue({...detectedV5,agents:[{...detected.agents[0],profiles:[...detected.agents[0].profiles,{path:'/owned/second',source:'HOME',state:'directory'}]}]});
  hooks.mockResolvedValue(inspected);
  const view=render(<CompanionHooksPanel sessionId="profile-choice" visible/>);openDiscovery(view.container);
  fireEvent.click(await screen.findByRole('button',{name:/Codex.*custom profile/}));
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));await screen.findByRole('button',{name:'Install or update hooks'});
  fireEvent.click(screen.getByRole('button',{name:/Codex.*second/}));
  expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();expect(hooks).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','/owned/second');expect(document.activeElement).toBe(screen.getByRole('button',{name:'Inspect setup'}));
});
it('late discovery never overwrites an explicitly entered target or inspects it',async()=>{
  let finish!:(value:unknown)=>void;discover.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  const view=render(<CompanionHooksPanel sessionId="manual-during-discovery" visible/>);openDiscovery(view.container);
  await act(async()=>{});
  fireEvent.change(screen.getByLabelText('Hook provider'),{target:{value:'gemini'}});fireEvent.change(screen.getByLabelText('Host profile directory'),{target:{value:'/owned/manual'}});
  await act(async()=>finish(detectedV5));
  expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','gemini');expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','/owned/manual');expect(hooks).not.toHaveBeenCalled();
});

it('unselects a pressed detected row and retires its inspected plan without hook actions',async()=>{
  discover.mockResolvedValue(detectedV5);hooks.mockResolvedValue(inspected);
  const view=render(<CompanionHooksPanel sessionId="unselect-profile" visible/>);openDiscovery(view.container);
  const row=await screen.findByRole('button',{name:/Codex.*Installed executable/});
  fireEvent.click(row);expect(document.activeElement).toBe(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));await screen.findByRole('button',{name:'Install or update hooks'});
  expect(row.getAttribute('aria-pressed')).toBe('true');row.focus();fireEvent.click(row);
  expect(row.getAttribute('aria-pressed')).toBe('false');expect(document.activeElement).toBe(row);
  expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','');expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','');
  expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();
  expect(hooks).toHaveBeenCalledExactlyOnceWith('unselect-profile',{agent:'codex',action:'status',profileRoot:'/owned/custom profile'});
});

it.each([
  ['codex','Start a new Codex session with this profile, open /hooks to review the lazysh hooks, then start a turn. Disabled hooks stay disabled.'],
  ['claude','Start a new Claude Code session with this profile, open /hooks to inspect loaded hooks, then start a turn. Existing hook restrictions still apply.'],
  ['opencode','Plugins load when the OpenCode server starts with this profile. Start a new turn to verify reporting.'],
] as const)('guides configured %s reporting without executing provider commands',async(agent,guide)=>{
  hooks.mockResolvedValue({...inspected,state:'configured'});
  render(<CompanionHooksPanel sessionId="owned-guide" visible/>);
  selectProfile(agent);
  expect(screen.queryByText(guide)).toBeNull();expect(hooks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(await screen.findByText(guide)).toBeTruthy();
  expect(screen.getByText('Hooks configured. Live reporting has not been verified.')).toBeTruthy();
  expect(hooks.mock.calls).toEqual([['owned-guide',{agent,action:'status',profileRoot:'/owned/profile'}]]);
  fireEvent.change(screen.getByLabelText('Host profile directory'),{target:{value:'/owned/other-profile'}});
  expect(screen.queryByText(guide)).toBeNull();expect(hooks).toHaveBeenCalledTimes(1);
});

it('retains generic trust guidance for other configured providers',async()=>{
  hooks.mockResolvedValue({...inspected,state:'configured'});
  render(<CompanionHooksPanel sessionId="owned-fallback" visible/>);
  selectProfile('gemini');
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  await screen.findByText('Hooks configured. Live reporting has not been verified.');
  expect(screen.getByText('Review the provider\'s trust settings and start a new session to verify reporting. Codex trust is never accepted for you.')).toBeTruthy();
  expect(hooks).toHaveBeenCalledTimes(1);
});

it('keeps frozen v1 manual Copilot separate from explicit v2 managed capability',()=>{
  const copilot={...detected.agents[0],agent:'copilot',setup:'manual'};
  expect(parseHookDiscovery({...detected,agents:[copilot]}).agents[0].setup).toBe('manual');
  const managedCopilot={...copilot,setup:'managed'};
  expect(()=>parseHookDiscovery({...detected,agents:[managedCopilot]})).toThrow();
  const v2={...detectedV2,agents:[managedCopilot]};
  expect(parseHookDiscovery(v2,2).agents[0].setup).toBe('managed');
  expect(()=>parseHookDiscovery(v2)).toThrow();
  expect(()=>parseHookDiscovery({...detected,agents:[copilot]},2)).toThrow();
  expect(()=>parseHookDiscovery({...v2,agents:[{...copilot,setup:'healthOnly'}]},2)).toThrow();
});
it('requires known v2 Copilot capability for inspection but retains legacy manual providers on failure',async()=>{
  discover.mockResolvedValue(detected);
  const view=render(<CompanionHooksPanel sessionId="old-copilot-companion" visible/>);openDiscovery(view.container);
  await screen.findByText('Detection unavailable. Update the companion or choose a profile manually.');
  selectProfile('copilot');fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(hooks).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);
  selectProfile('claude');expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',false);
});
it('uses v4 detection and separate inspected consent to install Copilot without asserting reporting',async()=>{
  discover.mockResolvedValue({...detectedV5,agents:[{...detected.agents[0],agent:'copilot',profiles:[{path:'/owned/copilot ',source:'COPILOT_HOME',state:'directory'}]}]});
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  const view=render(<CompanionHooksPanel sessionId="managed-copilot" visible/>);openDiscovery(view.container);
  fireEvent.click(await screen.findByRole('button',{name:/GitHub Copilot.*COPILOT_HOME/}));
  expect(hooks).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  expect(await screen.findByText(/Start a new Copilot session/)).toBeTruthy();
  expect(hooks.mock.calls[1]).toEqual(['managed-copilot',{agent:'copilot',action:'install',profileRoot:'/owned/copilot ',expectedPlan:inspected.installPlan}]);
  expect(screen.getByText('Hooks configured. Live reporting has not been verified.')).toBeTruthy();
});

it('allows manual Copilot inspection and removal on a capable v2 host without detected executable rows',async()=>{
  discover.mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockResolvedValue(detectedV2);
  hooks.mockResolvedValueOnce({...inspected,state:'configured'}).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'removed'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'removed'});
  const view=render(<CompanionHooksPanel sessionId="manual-copilot-off-path" visible/>);openDiscovery(view.container);
  await act(async()=>{});
  expect(screen.getByRole('option',{name:'GitHub Copilot CLI'})).toHaveProperty('disabled',false);
  selectProfile('copilot');fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(await screen.findByRole('button',{name:'Remove lazysh hooks'}));
  await act(async()=>{});
  expect(hooks.mock.calls[0]).toEqual(['manual-copilot-off-path',{agent:'copilot',action:'status',profileRoot:'/owned/profile'}]);
  expect(hooks.mock.calls[1]).toEqual(['manual-copilot-off-path',{agent:'copilot',action:'remove',profileRoot:'/owned/profile',expectedPlan:inspected.removePlan}]);
  expect(hooks).toHaveBeenCalledTimes(3);
});

it('admits Amp from explicit v3 while preserving v1 and v2 mappings',()=>{
  const amp={...detected.agents[0],agent:'amp',setup:'manual'};
  for(const version of [1,2] as const){
    expect(parseHookDiscovery({...detected,schemaVersion:version,agents:[amp]},version).agents[0].setup).toBe('manual');
    expect(()=>parseHookDiscovery({...detected,schemaVersion:version,agents:[{...amp,setup:'managed'}]},version)).toThrow();
  }
  expect(parseHookDiscovery({...detectedV3,agents:[{...amp,setup:'managed'}]},3).agents[0].setup).toBe('managed');
  expect(()=>parseHookDiscovery({...detectedV3,agents:[{...amp,setup:'healthOnly'}]},3)).toThrow();
  expect(()=>parseHookDiscovery({...detected,schemaVersion:7},7 as never)).toThrow();
});
it('falls back through each older schema on native remote-command rejection to v2 without enabling Amp or Kimi Code',async()=>{
  discover.mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockResolvedValue(detectedV2);
  const view=render(<CompanionHooksPanel sessionId="owned-version-fallback" visible/>);openDiscovery(view.container);
  await screen.findByRole('button',{name:/Codex.*Installed executable/});
  expect(discover.mock.calls).toEqual([['owned-version-fallback',5],['owned-version-fallback',4],['owned-version-fallback',3],['owned-version-fallback',2]]);
  expect(screen.getByRole('option',{name:'GitHub Copilot CLI'})).toHaveProperty('disabled',false);
  expect(screen.getByRole('option',{name:'Amp'})).toHaveProperty('disabled',true);
  expect(screen.getByRole('option',{name:'Grok Build'})).toHaveProperty('disabled',true);
  selectProfile('amp');expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));expect(hooks).not.toHaveBeenCalled();
});
it.each(['malformed','wrong-version','invalid-output','other-rejection','unsupported'])('never negotiates again after %s v5 discovery',async kind=>{
  if(kind==='invalid-output')discover.mockRejectedValue({kind:'invalid_output',message:'owned malformed native JSON'});
  else if(kind==='other-rejection')discover.mockRejectedValue(new Error('owned unsupported version'));
  else discover.mockResolvedValue(kind==='malformed'?{}:kind==='wrong-version'?detectedV2:{schemaVersion:5,supported:false,managedSetupSupported:false,agents:[],truncated:false});
  const view=render(<CompanionHooksPanel sessionId="no-negotiation" visible/>);openDiscovery(view.container);
  await screen.findByText('Detection unavailable. Update the companion or choose a profile manually.');
  expect(discover.mock.calls).toEqual([['no-negotiation',5]]);expect(hooks).not.toHaveBeenCalled();
  for(const name of ['Amp','Kimi Code'])expect(screen.getByRole('option',{name})).toHaveProperty('disabled',true);
});
it.each(['hidden','closed','locked','source','unmounted'])('never sends an older-schema fallback after %s invalidates discovery ownership',async state=>{
  let reject!:(reason:unknown)=>void;discover.mockImplementation(()=>new Promise((_,fail)=>{reject=fail;}));
  const view=render(<CompanionHooksPanel sessionId="retired-version-source" visible/>);const details=openDiscovery(view.container);
  await act(async()=>{});const rejectOld=reject;
  if(state==='hidden')view.rerender(<CompanionHooksPanel sessionId="retired-version-source" visible={false}/>);
  if(state==='closed'){details.open=false;fireEvent(details,new Event('toggle'));}
  if(state==='locked')applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:true,generation:String(++epoch)});
  if(state==='source')view.rerender(<CompanionHooksPanel sessionId="new-version-source" visible/>);
  if(state==='unmounted')view.unmount();
  await act(async()=>rejectOld({kind:'remote_command_failed',message:'owned late rejection'}));
  expect(discover.mock.calls.filter(call=>call[0]==='retired-version-source')).toEqual([['retired-version-source',5]]);
  expect(hooks).not.toHaveBeenCalled();
});
it.each(['malformed','unsupported','rejected'])('never authorizes Copilot or Amp after %s v2 fallback',async kind=>{
  discover.mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion);
  if(kind==='rejected')discover.mockRejectedValue(unsupportedCompanion);
  else discover.mockResolvedValue(kind==='malformed'?detectedV3:{schemaVersion:2,supported:false,managedSetupSupported:false,agents:[],truncated:false});
  const view=render(<CompanionHooksPanel sessionId="invalid-fallback" visible/>);openDiscovery(view.container);
  await screen.findByText('Detection unavailable. Update the companion or choose a profile manually.');
  expect(discover.mock.calls).toEqual([['invalid-fallback',5],['invalid-fallback',4],['invalid-fallback',3],['invalid-fallback',2]]);
  for(const name of ['Amp','Kimi Code','Grok Build','GitHub Copilot CLI'])expect(screen.getByRole('option',{name})).toHaveProperty('disabled',true);
  expect(hooks).not.toHaveBeenCalled();
});
const ampShadow={...inspected,agent:'amp',state:'configured',reason:'HooksAmpShadow',installPlan:null};
it('accepts a removable Amp shadow only for the exact selected provider and closed reason',()=>{
  expect(parseHookStatus(ampShadow,'amp')).toEqual({supported:true,state:'configured',reason:'HooksAmpShadow',removePlan:inspected.removePlan});
  for(const agent of [undefined,'copilot','codex'] as const)expect(()=>parseHookStatus(ampShadow,agent)).toThrow();
  for(const patch of [{agent:'copilot'},{reason:'other'},{reason:undefined},{installPlan:inspected.installPlan},{removePlan:null},{removePlan:'invalid'},{state:'conflict'}])expect(()=>parseHookStatus({...ampShadow,...patch},'amp')).toThrow();
});
it('keeps manual Amp exact-owned removal enabled through a same-name shadow with no detected rows',async()=>{
  hooks.mockResolvedValueOnce(ampShadow).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'removed'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...ampShadow,state:'removed'});
  const view=render(<CompanionHooksPanel sessionId="owned-amp-shadow" visible/>);openDiscovery(view.container);await act(async()=>{});
  selectProfile('amp');fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(await screen.findByRole('button',{name:'Install or update hooks'})).toHaveProperty('disabled',true);
  expect(screen.getByText('A separate same-name plugin blocks installation. Removing lazysh hooks preserves it.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Remove lazysh hooks'}));await act(async()=>{});
  expect(hooks.mock.calls[1]).toEqual(['owned-amp-shadow',{agent:'amp',action:'remove',profileRoot:'/owned/profile',expectedPlan:inspected.removePlan}]);
  expect(hooks.mock.calls.map(call=>call[1].action)).toEqual(['status','remove','status']);
});

const readiness=(localEvent:unknown)=>({schemaVersion:1,localEvent,providerReloaded:'notChecked',projectTrusted:'notChecked',paneBound:'notChecked',remoteDelivery:'notChecked'});
const lastEventAt='2026-11-15T10:20:30.123456Z';
it('reads the additive readiness report and keeps an older or newer companion working',()=>{
  expect(parseHookStatus({...inspected,readiness:readiness({state:'received',lastEventAt})}).localEvent).toEqual({state:'received',lastEventAt:Date.parse(lastEventAt)});
  expect(parseHookStatus({...inspected,readiness:readiness({state:'none'})}).localEvent).toEqual({state:'none'});
  expect(parseHookStatus({...inspected,state:'conflict',readiness:readiness({state:'notChecked'})}).localEvent).toEqual({state:'notChecked'});
  // An older companion sends no report; a newer or malformed one is ignored rather than failing the status.
  for(const report of [undefined,null,'received',{...readiness({state:'none'}),schemaVersion:2},readiness({state:'alive'}),readiness({state:'received',lastEventAt:'yesterday'}),readiness(undefined)])
    expect(parseHookStatus({...inspected,readiness:report}).localEvent).toBeUndefined();
  expect(()=>parseHookStatus({...inspected,trust:'trusted',readiness:readiness({state:'none'})})).toThrow();
});
async function inspectWith(report:unknown){
  hooks.mockResolvedValueOnce({...inspected,state:'configured',...(report===undefined?{}:{readiness:report})});
  render(<CompanionHooksPanel sessionId="readiness" visible/>);selectProfile();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  return screen.findByRole('list',{name:'Readiness'});
}
const silent='Hooks are configured, but this host has recorded no event from this agent. Start a new session, review the provider’s hook trust prompt and run a prompt.';
it('shows a configured but silent agent apart from one with a received local event',async()=>{
  const none=await inspectWith(readiness({state:'none'}));
  expect([...none.querySelectorAll('li')].map(row=>row.textContent)).toEqual([
    'Companion installed: Yes','Hook files configured: Yes','Provider reloaded after the change: Not checked','Project trusted by the provider: Not checked',
    'Lifecycle event received on this host: None recorded','Current pane bound to the session: Not checked','Remote delivery and approval: Not checked']);
  expect(screen.getByText(silent)).toBeTruthy();
  cleanup();hooks.mockReset();
  const received=await inspectWith(readiness({state:'received',lastEventAt}));
  expect(received.textContent).toContain(`Lifecycle event received on this host: Last event ${formatDateTime(Date.parse(lastEventAt))} (history, not proof the agent is running)`);
  expect(received.textContent).not.toContain('None recorded');
  expect(screen.queryByText(silent)).toBeNull();
});
it('reads an older companion without a readiness report as not checked, never as silent',async()=>{
  const rows=await inspectWith(undefined);
  expect(rows.textContent).toContain('Lifecycle event received on this host: Not checked');
  expect(screen.queryByText(silent)).toBeNull();
});
it.each([['pt-BR','Prontidão','Nenhum registrado'],['es','Preparación','Ninguno registrado']])('renders the readiness report in %s',async(language,title,none)=>{
  await uiI18n.changeLanguage(language);
  hooks.mockResolvedValueOnce({...inspected,state:'configured',readiness:readiness({state:'none'})});
  render(<CompanionHooksPanel sessionId="readiness-locale" visible/>);
  fireEvent.change(screen.getByLabelText(language==='pt-BR'?'Provedor do hook':'Proveedor del hook'),{target:{value:'codex'}});
  fireEvent.change(screen.getByLabelText(language==='pt-BR'?'Diretório do perfil no servidor':'Directorio del perfil del servidor'),{target:{value:'/owned/profile'}});
  fireEvent.click(screen.getByRole('button',{name:language==='pt-BR'?'Verificar configuração':'Inspeccionar configuración'}));
  expect((await screen.findByRole('list',{name:title})).textContent).toContain(none);
});
const kimiRow={agent:'kimi',setup:'managed',executable:{path:'/owned/bin/kimi',source:'path'},profiles:[{path:'/owned/.kimi-code',source:'HOME',state:'directory'},{path:'/owned/.kimi',source:'HOME',state:'directory'}]};
it('admits managed Kimi only in schema 4 and keeps every earlier schema manual',()=>{
  for(const version of [1,2,3] as const){
    expect(parseHookDiscovery({...detected,schemaVersion:version,agents:[{...kimiRow,setup:'manual'}]},version).agents[0].setup).toBe('manual');
    expect(()=>parseHookDiscovery({...detected,schemaVersion:version,agents:[kimiRow]},version)).toThrow();
  }
  expect(parseHookDiscovery({...detectedV4,agents:[kimiRow]},4).agents[0].setup).toBe('managed');
  expect(()=>parseHookDiscovery({...detectedV4,agents:[{...kimiRow,setup:'healthOnly'}]},4)).toThrow();
  // Schema 4 keeps the providers earlier schemas made managed.
  for(const agent of ['copilot','amp'])expect(parseHookDiscovery({...detectedV4,agents:[{...detected.agents[0],agent}]},4).agents[0].setup).toBe('managed');
});
it('selects only the current Kimi Code profile and installs under the closed kimi-code agent',async()=>{
  discover.mockResolvedValue({...detectedV5,agents:[kimiRow]});
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  const view=render(<CompanionHooksPanel sessionId="managed-kimi" visible/>);openDiscovery(view.container);
  const [current,legacy]=await screen.findAllByRole('button',{name:/Kimi/});
  expect(current).toHaveProperty('disabled',false);expect(legacy).toHaveProperty('disabled',true);
  fireEvent.click(legacy);expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','');
  fireEvent.click(current);
  expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','kimi-code');expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value','/owned/.kimi-code');
  expect(current.getAttribute('aria-pressed')).toBe('true');expect(hooks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  expect(await screen.findByText(/Restart Kimi Code/)).toBeTruthy();
  expect(hooks.mock.calls[0]).toEqual(['managed-kimi',{agent:'kimi-code',action:'status',profileRoot:'/owned/.kimi-code'}]);
  expect(hooks.mock.calls[1]).toEqual(['managed-kimi',{agent:'kimi-code',action:'install',profileRoot:'/owned/.kimi-code',expectedPlan:inspected.installPlan}]);
});
it('keeps Kimi Code unavailable on an older companion and never sends its status request',async()=>{
  discover.mockRejectedValueOnce(unsupportedCompanion).mockRejectedValueOnce(unsupportedCompanion).mockResolvedValue({...detectedV3,agents:[{...kimiRow,setup:'manual'}]});
  const view=render(<CompanionHooksPanel sessionId="old-kimi-companion" visible/>);openDiscovery(view.container);
  for(const row of await screen.findAllByRole('button',{name:/Kimi.*Manual setup/}))expect(row).toHaveProperty('disabled',true);
  selectProfile('kimi-code');
  expect(screen.getByRole('option',{name:'Kimi Code'})).toHaveProperty('disabled',true);
  expect(screen.getByText('Update the companion to discover managed Kimi Code setup.')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);expect(hooks).not.toHaveBeenCalled();
});
it('reports a missing Kimi Code config.toml only for the kimi-code provider and offers no install',async()=>{
  const missing={schemaVersion:1,supported:false,reason:'HooksKimiConfigRequired',reporting:'notChecked',trust:'notChecked'};
  expect(parseHookStatus(missing,'kimi-code')).toEqual({supported:false,state:null,reason:'HooksKimiConfigRequired'});
  for(const agent of [undefined,'codex','amp'] as const)expect(()=>parseHookStatus(missing,agent)).toThrow();
  discover.mockResolvedValue({...detectedV5,agents:[kimiRow]});hooks.mockResolvedValue(missing);
  const view=render(<CompanionHooksPanel sessionId="kimi-no-config" visible/>);openDiscovery(view.container);
  fireEvent.click((await screen.findAllByRole('button',{name:/Kimi/}))[0]);
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(await screen.findByText(/has no config\.toml/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();
});

it.each([
  ['HooksForeignRecord',/was written for another folder.*Delete the \.lazysh-hooks-\*\.json file/],
  ['HooksUnsafeBinary',/companion executable cannot be bound safely.*Update the companion/],
  ['HooksStalePlan',/changed after it was inspected/],
  ['HooksSomethingNew',/Hook setup could not finish/],
] as const)('shows what to do for the companion failure %s and never the internal kind',async(kind,text)=>{
  hooks.mockRejectedValue({kind:'remote_command_failed',message:`lazysh-agent: ${kind}: operation failed`});
  render(<CompanionHooksPanel sessionId="owned-failure" visible/>);selectProfile('claude');
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  const alert=await screen.findByRole('alert');
  expect(alert.textContent).toMatch(text);
  expect(alert.textContent).not.toMatch(/Hooks[A-Z]|operation failed/);
});
it('reports a status the companion refuses because of another folder record without an install plan',async()=>{
  hooks.mockResolvedValue({schemaVersion:1,supported:false,reason:'HooksForeignRecord',reporting:'notChecked',trust:'notChecked'});
  render(<CompanionHooksPanel sessionId="owned-record" visible/>);selectProfile('claude');
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  expect(await screen.findByText(/was written for another folder/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Install or update hooks'})).toBeNull();
});
it('admits Grok Build only in explicit v5 and rejects it as manual or in older schemas',()=>{
  const grok={...detected.agents[0],agent:'grok',setup:'managed'};
  expect(parseHookDiscovery({...detectedV5,agents:[grok]},5).agents[0].setup).toBe('managed');
  expect(()=>parseHookDiscovery({...detectedV5,agents:[{...grok,setup:'healthOnly'}]},5)).toThrow();
  for(const version of [1,2,3,4] as const)for(const setup of ['managed','manual'])expect(()=>parseHookDiscovery({...detected,schemaVersion:version,agents:[{...grok,setup}]},version)).toThrow();
  const setups:Record<string,string>={aider:'healthOnly'};
  const every=['claude','codex','droid','gemini','cursor','opencode','cline','kimi','copilot','amp','grok','aider'].map(agent=>({...detected.agents[0],agent,setup:setups[agent]??'managed'}));
  expect(parseHookDiscovery({...detectedV5,agents:every},5).agents).toHaveLength(12);
  expect(()=>parseHookDiscovery({...detectedV5,agents:[...every,every[0]]},5)).toThrow();
});
const grokProfile={path:'/owned/.grok ',source:'GROK_HOME',state:'directory'};
it('detects Grok Build and installs it only from an inspected plan, with the Grok trust and managed-policy guide',async()=>{
  discover.mockResolvedValue({...detectedV5,agents:[{...detected.agents[0],agent:'grok',profiles:[grokProfile]}]});
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  const view=render(<CompanionHooksPanel sessionId="managed-grok" visible/>);openDiscovery(view.container);
  fireEvent.click(await screen.findByRole('button',{name:/Grok Build.*GROK_HOME/}));
  expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','grok');expect(hooks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  expect(await screen.findByText(/Start a new Grok Build session/)).toBeTruthy();
  expect(screen.getByText(/allow_managed_hooks_only/)).toBeTruthy();
  expect(hooks.mock.calls.map(call=>call[1])).toEqual([{agent:'grok',action:'status',profileRoot:'/owned/.grok '},{agent:'grok',action:'install',profileRoot:'/owned/.grok ',expectedPlan:inspected.installPlan},{agent:'grok',action:'status',profileRoot:'/owned/.grok '}]);
  expect(screen.getByText('Hooks configured. Live reporting has not been verified.')).toBeTruthy();
});
it.each([['pt-BR','Inicie uma nova sessão do Grok Build'],['es','Inicia una nueva sesión de Grok Build']])('shows the Grok Build guide in %s',async(locale,start)=>{
  await uiI18n.changeLanguage(locale);
  hooks.mockResolvedValueOnce({...inspected,state:'configured'});
  const view=render(<CompanionHooksPanel sessionId={`grok-${locale}`} visible/>);openDiscovery(view.container);await act(async()=>{});
  fireEvent.change(screen.getByLabelText(t('hooksProvider')),{target:{value:'grok'}});fireEvent.change(screen.getByLabelText(t('hooksProfile')),{target:{value:'/owned/profile'}});
  fireEvent.click(screen.getByRole('button',{name:t('hooksInspect')}));
  expect(await screen.findByText(new RegExp(`^${start}`))).toBeTruthy();
  expect(screen.getByText(/allow_managed_hooks_only/)).toBeTruthy();
});

it('discovers Antigravity on v6 and uses its inspected profile for installation',async()=>{
  const row={agent:'antigravity',setup:'managed',executable:{path:'/owned/bin/agy',source:'path'},profiles:[{path:'/owned/.gemini/config',source:'HOME',state:'directory'}]};
  expect(()=>parseHookDiscovery({...detectedV5,agents:[row]},5)).toThrow();
  discoverV6.mockResolvedValue({...detected,schemaVersion:6,agents:[row]});
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'});
  const view=render(<CompanionHooksPanel sessionId="owned-antigravity" visible/>);openDiscovery(view.container);
  fireEvent.click(await screen.findByRole('button',{name:/Antigravity.*HOME/}));
  expect(screen.getByLabelText('Hook provider')).toHaveProperty('value','antigravity');
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));
  fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  await screen.findByText('Hooks configured. Live reporting has not been verified.');
  expect(hooks.mock.calls[1]).toEqual(['owned-antigravity',{agent:'antigravity',action:'install',profileRoot:'/owned/.gemini/config',expectedPlan:inspected.installPlan}]);
});
const windowsProfile='C:\\Users\\me é\\.config\\opencode';
const windowsHost={schemaVersion:6,supported:true,managedSetupSupported:true,truncated:false,agents:[
  {agent:'opencode',setup:'managed',executable:{path:'C:\\Tools\\opencode.CMD',source:'path'},profiles:[{path:windowsProfile,source:'USERPROFILE',state:'directory'}]},
  {agent:'codex',setup:'manual',executable:{path:'C:\\Tools\\codex.EXE',source:'path'},profiles:[{path:'C:\\Users\\me é\\.codex',source:'USERPROFILE',state:'directory'}]},
]};
it('accepts Windows drive and share profile roots and refuses device, stream and dot-segment paths',()=>{
  const profile=(path:string)=>parseHookDiscovery({...detected,agents:[{...detected.agents[0],profiles:[{path,source:'CODEX_HOME',state:'directory'}]}]});
  for(const path of ['C:\\Users\\me\\.codex','c:/Users/me/.codex','\\\\server\\share\\me\\.codex','D:\\a b\\é'])expect(profile(path).agents[0].profiles[0].path).toBe(path);
  for(const path of ['C:','C:\\','C:relative\\x','relative\\x','\\\\?\\C:\\x','\\\\.\\pipe\\x','\\\\server\\share','C:\\a\\..\\b','C:\\a\\.\\b','C:/a/../b','C:\\a:stream','C:\\a\\b:$DATA','C:\\a\nb','C:\\'+'x'.repeat(4100)])expect(()=>profile(path),path).toThrow();
});
it('keeps every character of a profile path typed faster than React renders between keys',async()=>{
  render(<CompanionHooksPanel sessionId="fast-typing" visible/>);
  await act(async()=>{});
  const field=screen.getByLabelText('Host profile directory') as HTMLInputElement;
  const native=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;
  const path=`${windowsProfile}\\${'a'.repeat(80)}`;
  // A driver, an input method or a password manager queues keys with no task between them; `act` would flush after each one.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',false);
  try {
    for(const key of path){native.call(field,field.value+key);field.dispatchEvent(new Event('input',{bubbles:true}));}
    expect(field.value).toBe(path);
  } finally {vi.unstubAllGlobals();}
});
it('inspects, installs and removes a Windows profile root unchanged and offers only the providers the host qualified',async()=>{
  discoverV6.mockResolvedValue(windowsHost);
  hooks.mockResolvedValueOnce(inspected).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'configured'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce({...inspected,state:'configured'}).mockResolvedValueOnce({schemaVersion:1,outcome:{status:'removed'},reporting:'notChecked',trust:'notChecked'}).mockResolvedValueOnce(inspected);
  const view=render(<CompanionHooksPanel sessionId="windows-host" visible/>);
  openDiscovery(view.container);
  const codex=await screen.findByRole('button',{name:/Codex.*Manual setup/});
  expect(codex).toHaveProperty('disabled',true);
  expect(screen.getByText(windowsProfile)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button',{name:/OpenCode.*Installed executable/}));
  expect(screen.getByLabelText('Host profile directory')).toHaveProperty('value',windowsProfile);
  fireEvent.click(screen.getByRole('button',{name:'Inspect setup'}));fireEvent.click(await screen.findByRole('button',{name:'Install or update hooks'}));
  await screen.findByText('Hooks configured. Live reporting has not been verified.');
  fireEvent.click(await screen.findByRole('button',{name:'Remove lazysh hooks'}));
  await act(async()=>{await Promise.resolve();});
  expect(hooks.mock.calls.map(([,request])=>[request.action,request.agent,request.profileRoot])).toEqual([['status','opencode',windowsProfile],['install','opencode',windowsProfile],['status','opencode',windowsProfile],['remove','opencode',windowsProfile],['status','opencode',windowsProfile]]);
  // A typed Windows path for a provider the host did not qualify is never sent.
  fireEvent.change(screen.getByLabelText('Hook provider'),{target:{value:'codex'}});
  fireEvent.change(screen.getByLabelText('Host profile directory'),{target:{value:'C:\\Users\\me é\\.codex'}});
  expect(screen.getByRole('button',{name:'Inspect setup'})).toHaveProperty('disabled',true);
  expect(screen.getByText(t('hooksProviderUnqualified'))).toBeTruthy();
  expect(hooks).toHaveBeenCalledTimes(5);
});
