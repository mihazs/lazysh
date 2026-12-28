// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {invoke} from '@tauri-apps/api/core';
const setup=vi.hoisted(()=>vi.fn());
const install=vi.hoisted(()=>vi.fn());
const device=vi.hoisted(()=>vi.fn());
const offer=vi.hoisted(()=>vi.fn());
const herdrInstall=vi.hoisted(()=>vi.fn());
vi.mock('./bridge',()=>({api:{companionSetup:setup,installCompanion:install,installCompanionFromDevice:device,managedHerdrOffer:offer,installSetupManagedHerdr:herdrInstall}}));
vi.mock('@tauri-apps/api/core',async original=>(await import('./test/nativeCoreMock')).mockNativeCore(original));
import HostSetupCard from './HostSetupCard';
import CompanionUpdateConsent,{CompanionConsentSetting} from './CompanionUpdateConsent';
import {applyAccessStatus} from './access';
import {companionUpdatedEvent} from './companionUpdate';
import {setupConsent,type HookState,type HostSetupOutcome,type SetupAgent} from './hostSetup';
import {uiI18n} from './i18n/core';

let generation=3000;
beforeEach(async()=>{
  setup.mockReset();install.mockReset();device.mockReset();offer.mockReset().mockResolvedValue(false);herdrInstall.mockReset();vi.mocked(invoke).mockReset();localStorage.clear();await uiI18n.changeLanguage('en');
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(++generation),nonce:'a'.repeat(64)});
});
afterEach(()=>cleanup());

const report=(action:'check'|'apply',shim:'absent'|'installed'|'unsupported',complete=true,hooks:[SetupAgent,HookState][]=[]):HostSetupOutcome=>({status:'report',schemaVersion:1,action,version:'9.9.9',complete,recorded:{shim:shim==='installed',hooks:[]},items:{shim:{state:shim,reason:null},hooks:hooks.map(([agent,state])=>({agent,state,profileRoot:`/home/me/.${agent}`}))}});
const installed={schemaVersion:1,status:'installed',version:'9.9.9',path:'/home/me/.local/share/lazysh/companion/lazysh-agent',cleanup:'complete'};
const requests=()=>setup.mock.calls.map(([,request])=>request);
const mount=(props:{visible?:boolean}={})=>render(<><HostSetupCard sessionId="s1" host="host-a" label="Build box" visible={props.visible??true}/><CompanionConsentSetting host="host-a" store={setupConsent} label="hostSetupConsentSetting"/></>);
const title=()=>screen.findByRole('heading',{name:'Set up lazysh on Build box'});

describe('the first connect to a host',()=>{
  it('lists exactly what it will write, offers Always, Not now and Never, and writes nothing until the answer',async()=>{
    setup.mockResolvedValue({status:'companionTooOld'});
    mount();await title();
    expect(screen.getAllByRole('listitem').map(item=>item.textContent)).toEqual([
      'The lazysh companion, in your user data folder',
      'The browser shim: links in your user data folder and one marked block in your shell startup files',
      'Lifecycle hooks for every agent found on this host, and lazysh skills for Claude Code and Codex. Untick to choose them one by one.',
    ]);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(['Always','Not now','Never'].map(name=>screen.getByRole('button',{name}).textContent)).toEqual(['Always','Not now','Never']);
    expect(requests()).toEqual([{action:'check'}]);expect(install).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/run lazysh-agent|install-companion/i);
  });
  it('Always installs the companion through the host, enables the shim, tells the user to restart the shell and remembers the host',async()=>{
    setup.mockResolvedValueOnce({status:'companionTooOld'}).mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed')).mockResolvedValueOnce(report('check','installed'));
    install.mockResolvedValue(installed);
    const heard=vi.fn();window.addEventListener(companionUpdatedEvent,heard);
    mount();await title();
    fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect(await screen.findByText('Build box is set up. Restart your shell there to use the browser shim.')).toBeTruthy();
    expect(install).toHaveBeenCalledExactlyOnceWith('s1',expect.any(Function));expect(device).not.toHaveBeenCalled();
    expect(requests()).toEqual([{action:'check'},{action:'check'},{action:'apply',shim:true},{action:'check'}]);
    expect(setupConsent.read('host-a')).toBe('always');
    expect((heard.mock.calls[0][0] as CustomEvent).detail).toEqual({sessionId:'s1'});
    window.removeEventListener(companionUpdatedEvent,heard);
  });
  it('enables only the shim on a host whose companion is current, and offers nothing when the shim is already on',async()=>{
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    const first=mount();await title();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'Always'}));
    await screen.findByText(/is set up/);expect(install).not.toHaveBeenCalled();
    first.unmount();localStorage.clear();setup.mockReset();setup.mockResolvedValue(report('check','installed'));
    mount();await waitFor(()=>expect(setup).toHaveBeenCalledOnce());
    expect(screen.queryByRole('heading')).toBeNull();expect(requests()).toEqual([{action:'check'}]);
  });
  it('Not now hides the card for this connection and stores nothing; Never is remembered and the host is not read again',async()=>{
    setup.mockResolvedValue({status:'companionTooOld'});
    const first=mount();await title();
    fireEvent.click(screen.getByRole('button',{name:'Not now'}));
    expect(screen.queryByRole('heading',{name:'Set up lazysh on Build box'})).toBeNull();
    expect(setupConsent.read('host-a')).toBeUndefined();expect(install).not.toHaveBeenCalled();
    first.unmount();setup.mockClear();
    const second=mount();await title();
    fireEvent.click(screen.getByRole('button',{name:'Never'}));
    expect(setupConsent.read('host-a')).toBe('never');expect(install).not.toHaveBeenCalled();expect(requests()).toEqual([{action:'check'}]);
    second.unmount();setup.mockClear();
    mount();await act(async()=>{});
    expect(setup).not.toHaveBeenCalled();expect(screen.queryByRole('heading',{name:'Set up lazysh on Build box'})).toBeNull();
  });
  it('lets the user take Never back in the settings, and the card asks again',async()=>{
    setupConsent.write('host-a','never');setup.mockResolvedValue({status:'companionTooOld'});
    mount();
    fireEvent.change(await screen.findByRole('combobox',{name:'Setting up this host'}),{target:{value:'ask'}});
    await title();
  });
  it('with Always already given, sets the host up without asking, and says nothing when the host is done',async()=>{
    setupConsent.write('host-a','always');
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    mount();
    expect(await screen.findByText(/is set up/)).toBeTruthy();expect(screen.queryByRole('button',{name:'Always'})).toBeNull();
    expect(requests()).toEqual([{action:'check'},{action:'apply',shim:true}]);
  });
  it('does nothing while the terminal is not showing, and stays silent when the host cannot answer',async()=>{
    setup.mockResolvedValue({status:'companionTooOld'});
    const hidden=mount({visible:false});await act(async()=>{});expect(setup).not.toHaveBeenCalled();hidden.unmount();
    setup.mockRejectedValue({kind:'ssh_error'});mount();await waitFor(()=>expect(setup).toHaveBeenCalledOnce());
    expect(screen.queryByRole('heading')).toBeNull();expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a setup that does not finish',()=>{
  it('names the failure and offers the install through this device only when the host cannot download',async()=>{
    setup.mockResolvedValueOnce({status:'companionTooOld'}).mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed')).mockResolvedValueOnce(report('check','installed'));
    install.mockRejectedValue({kind:'companion_host_network'});device.mockResolvedValue(installed);
    mount();await title();fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect((await screen.findByRole('alert')).textContent).toMatch(/download/i);
    expect(requests()).toEqual([{action:'check'}]);
    fireEvent.click(screen.getByRole('button',{name:'Install through this device'}));
    expect(await screen.findByText(/is set up/)).toBeTruthy();
    expect(device).toHaveBeenCalledExactlyOnceWith('s1',expect.any(Function));expect(requests()).toEqual([{action:'check'},{action:'check'},{action:'apply',shim:true},{action:'check'}]);
  });
  it('shows no device fallback for another failure, and tries again on request without asking twice',async()=>{
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','absent',false)).mockResolvedValueOnce(report('apply','installed'));
    mount();await title();fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect((await screen.findByRole('alert')).textContent).toContain('Setting up the host did not finish.');
    expect(screen.queryByRole('button',{name:'Install through this device'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Try again'}));
    await screen.findByText(/is set up/);expect(setup).toHaveBeenCalledTimes(3);
  });
  it('says so when the host cannot have the shim',async()=>{
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','unsupported',false));
    mount();await title();fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect((await screen.findByRole('alert')).textContent).toContain('This host cannot use the browser shim.');
  });
});

describe('the companion update question',()=>{
  it('waits for the setup card on a host that needs the companion, so the host is asked once',async()=>{
    setup.mockResolvedValue({status:'companionTooOld'});vi.mocked(invoke).mockResolvedValue({schemaVersion:1,version:'0.0.1',installable:true});
    render(<><HostSetupCard sessionId="s1" host="host-a" label="Build box" visible/><CompanionUpdateConsent sessionId="s1" host="host-a" ready companionReplied={false} onInstalled={vi.fn()}/></>);
    await title();await act(async()=>{});
    expect(screen.queryByRole('heading',{name:'Update the host companion to match this app?'})).toBeNull();
    expect(vi.mocked(invoke).mock.calls.filter(([command])=>command==='companion_version')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button',{name:'Never'}));
  });
  it('asks as before when the card has nothing to offer',async()=>{
    setup.mockResolvedValue(report('check','installed'));vi.mocked(invoke).mockResolvedValue({schemaVersion:1,version:'0.0.1',installable:true});
    render(<><HostSetupCard sessionId="s1" host="host-a" label="Build box" visible/><CompanionUpdateConsent sessionId="s1" host="host-a" ready companionReplied={false} onInstalled={vi.fn()}/></>);
    expect(await screen.findByRole('heading',{name:'Update the host companion to match this app?'})).toBeTruthy();
  });
});

describe('the hooks of detected agents',()=>{
  const detected:[SetupAgent,HookState][]=[['claude','absent'],['codex','prepared'],['gemini','conflict'],['droid','installed']];
  it('offers each detected agent that has none, default on, shows a conflict without a box, and installs only the ticked ones with the shim',async()=>{
    setup.mockResolvedValueOnce(report('check','absent',true,detected)).mockResolvedValueOnce(report('apply','installed'));
    mount();await title();
    expect(screen.getAllByRole('checkbox').map(box=>[box.parentElement?.textContent,(box as HTMLInputElement).checked])).toEqual([
      ['Lifecycle hooks and lazysh skills for Claude Code, in its profile folder',true],['Lifecycle hooks and lazysh skills for Codex, in its profile folder',true]]);
    expect(screen.getByText('Gemini CLI already has hooks of its own there. They stay as they are.')).toBeTruthy();
    expect(requests()).toEqual([{action:'check'}]);
    fireEvent.click(screen.getByRole('checkbox',{name:/Codex/}));
    fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect(await screen.findByText('Build box is set up. Restart your shell there to use the browser shim.')).toBeTruthy();
    expect(requests()).toEqual([{action:'check'},{action:'apply',shim:true,hooks:['claude']}]);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
  it('on a host without the companion, one answer sets up the shim and the hooks of every agent the new companion finds',async()=>{
    setup.mockResolvedValueOnce({status:'companionTooOld'}).mockResolvedValueOnce(report('check','absent',true,detected)).mockResolvedValueOnce(report('apply','installed')).mockResolvedValueOnce(report('check','installed',true,[['claude','installed'],['codex','installed'],['gemini','conflict']]));
    install.mockResolvedValue(installed);
    mount();await title();fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect(await screen.findByText('Hooks are set up on Build box: Claude Code, Codex.')).toBeTruthy();
    expect(screen.getByText('Gemini CLI already has hooks of its own there. They stay as they are.')).toBeTruthy();
    expect(requests()).toEqual([{action:'check'},{action:'check'},{action:'apply',shim:true,hooks:['claude','codex']},{action:'check'}]);
    expect(screen.queryByRole('button',{name:'Set up hooks'})).toBeNull();
  });
  it('with that box unticked, sets up no hook and offers them agent by agent once the companion can see them',async()=>{
    setup.mockResolvedValueOnce({status:'companionTooOld'}).mockResolvedValueOnce(report('apply','installed')).mockResolvedValueOnce(report('check','installed',true,[['claude','absent']])).mockResolvedValueOnce(report('apply','installed',true,[['claude','installed']]));
    install.mockResolvedValue(installed);
    mount();await title();fireEvent.click(screen.getByRole('checkbox'));fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect(await screen.findByRole('heading',{name:'Set up agent hooks on Build box'})).toBeTruthy();
    expect(screen.getByText('Build box is set up. Restart your shell there to use the browser shim.')).toBeTruthy();
    expect(requests()).toEqual([{action:'check'},{action:'apply',shim:true},{action:'check'}]);
    fireEvent.click(screen.getByRole('button',{name:'Set up hooks'}));
    expect(await screen.findByText('Hooks are set up on Build box: Claude Code.')).toBeTruthy();
    expect(requests().at(-1)).toEqual({action:'apply',hooks:['claude']});
  });
  it('with Always remembered, sets up the shim alone and still waits for the answer on the hooks',async()=>{
    setupConsent.write('host-a','always');
    setup.mockResolvedValueOnce(report('check','absent',true,[['claude','absent']])).mockResolvedValueOnce(report('apply','installed'));
    mount();
    expect(await screen.findByRole('heading',{name:'Set up agent hooks on Build box'})).toBeTruthy();
    expect(requests()).toEqual([{action:'check'},{action:'apply',shim:true}]);
  });
  it('on a host with the shim already on offers only the hooks, writes nothing before the click, and leaves them for later on Not now',async()=>{
    setupConsent.write('host-a','always');setup.mockResolvedValue(report('check','installed',true,[['claude','absent']]));
    const first=mount();await screen.findByRole('heading',{name:'Set up agent hooks on Build box'});
    expect(requests()).toEqual([{action:'check'}]);
    fireEvent.click(screen.getByRole('checkbox'));expect((screen.getByRole('button',{name:'Set up hooks'}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Not now'}));expect(screen.queryByRole('heading')).toBeNull();
    first.unmount();mount();expect(await screen.findByRole('heading',{name:'Set up agent hooks on Build box'})).toBeTruthy();
  });
  it('offers nothing for conflicts alone, and reports a hook the companion could not set up',async()=>{
    setup.mockResolvedValue(report('check','installed',true,[['gemini','conflict']]));
    const first=mount();await waitFor(()=>expect(setup).toHaveBeenCalledOnce());expect(screen.queryByRole('heading')).toBeNull();first.unmount();
    setupConsent.write('host-a','always');setup.mockReset();
    setup.mockResolvedValueOnce(report('check','installed',true,[['claude','absent']])).mockResolvedValueOnce(report('apply','installed',false,[['claude','failed']]));
    mount();fireEvent.click(await screen.findByRole('button',{name:'Set up hooks'}));
    expect((await screen.findByRole('alert')).textContent).toContain('Setting up the host did not finish.');
  });
});

describe('the managed Herdr offer',()=>{
  const herdrFile={...installed,path:'/home/me/.local/share/lazysh/herdr/herdr'};
  const box=()=>screen.getByRole('checkbox',{name:/Herdr/}) as HTMLInputElement;
  it('is a box that is off by default, and Always without ticking it installs and selects no Herdr',async()=>{
    offer.mockResolvedValue(true);setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    mount();await title();
    expect(box().checked).toBe(false);expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'Always'}));
    await screen.findByText(/is set up/);
    expect(herdrInstall).not.toHaveBeenCalled();expect(screen.queryByText(/Herdr opens/)).toBeNull();
  });
  it('when ticked installs it after the setup and makes it the host default multiplexer',async()=>{
    offer.mockResolvedValue(true);setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    herdrInstall.mockResolvedValue({install:herdrFile,selected:true});
    const changed=vi.fn();window.addEventListener('lazysh-hosts-changed',changed);
    mount();await title();fireEvent.click(box());fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect(await screen.findByText('Herdr opens the next time you connect to Build box.')).toBeTruthy();
    expect(herdrInstall).toHaveBeenCalledExactlyOnceWith('s1',expect.any(Function));
    expect(changed).toHaveBeenCalledOnce();window.removeEventListener('lazysh-hosts-changed',changed);
  });
  it('keeps ordinary setup available when native denies the offer or the check fails',async()=>{
    setup.mockResolvedValue(report('check','absent'));
    for(const answer of [false,new Error('offline')] as const) {
      cleanup();offer.mockReset();answer instanceof Error?offer.mockRejectedValue(answer):offer.mockResolvedValue(answer);
      mount();await title();expect(screen.queryByRole('checkbox')).toBeNull();
    }
  });
  it('never installs it on its own for a host that already said Always, even when it is offered',async()=>{
    setupConsent.write('host-a','always');offer.mockResolvedValue(true);
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    mount();await screen.findByText(/is set up/);
    expect(herdrInstall).not.toHaveBeenCalled();
  });
  it('reports installation without promising next-connect selection after another setting wins',async()=>{
    offer.mockResolvedValue(true);
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    herdrInstall.mockResolvedValue({install:herdrFile,selected:false});
    mount();await title();fireEvent.click(box());fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect(await screen.findByText('Herdr was installed. Your saved multiplexer choice was left as is.')).toBeTruthy();
    expect(screen.queryByText(/Herdr opens/)).toBeNull();
  });
  it('retains completed setup and only retries Herdr after the optional install fails',async()=>{
    offer.mockResolvedValue(true);
    setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    herdrInstall.mockRejectedValueOnce({kind:'herdr_setup_target_changed'}).mockResolvedValueOnce({install:herdrFile,selected:true});
    mount();await title();fireEvent.click(box());fireEvent.click(screen.getByRole('button',{name:'Always'}));
    const failure=await screen.findByRole('alert');
    expect(failure.textContent).toContain('Build box is set up');
    expect(failure.textContent).toContain('The host changed before Herdr setup could start.');
    expect(herdrInstall).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'Try again'}));
    expect(await screen.findByText(/Herdr opens/)).toBeTruthy();
    expect(setup).toHaveBeenCalledTimes(2);
    expect(herdrInstall).toHaveBeenCalledTimes(2);
  });
  it('does not select a Herdr whose install could not be confirmed, and says so',async()=>{
    offer.mockResolvedValue(true);setup.mockResolvedValueOnce(report('check','absent')).mockResolvedValueOnce(report('apply','installed'));
    herdrInstall.mockResolvedValue({install:{...herdrFile,status:'uncertain',reason:'commitResponseLost'},selected:false});
    mount();await title();fireEvent.click(box());fireEvent.click(screen.getByRole('button',{name:'Always'}));
    expect((await screen.findByRole('alert')).textContent).toContain('could not be confirmed');
  });
});
