// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {useRepairAfterCompanionUpdate} from './hostSetupRepair';
import type {HostSetupOutcome,HostSetupReport,HostSetupRequest} from './hostSetup';
const setup=vi.hoisted(()=>vi.fn());
vi.mock('./bridge',()=>({api:{companionSetup:setup}}));
import HostSetupSection from './HostSetupSection';
import {applyAccessStatus} from './access';
import {companionUpdatedEvent} from './companionUpdate';
import {uiI18n} from './i18n/core';

let generation=3000;
beforeEach(async()=>{
  setup.mockReset();await uiI18n.changeLanguage('en');
  applyAccessStatus({initialized:true,supported:true,reason:'',enabled:true,locked:false,generation:String(++generation),nonce:'a'.repeat(64)});
});
afterEach(()=>cleanup());

const report=(edit:Partial<HostSetupReport>={}):HostSetupOutcome=>({
  status:'report',schemaVersion:1,action:'check',version:'1.2.3',complete:true,
  recorded:{shim:true,hooks:['claude']},
  items:{shim:{state:'installed',reason:null},hooks:[{agent:'claude',state:'configured',profileRoot:'/home/me/.claude'}]},
  ...edit,
});
const never=report({recorded:{shim:false,hooks:[]},items:{shim:{state:'absent',reason:null},hooks:[]}});
/** A fake host: the companion's answers to the requests the section sends. */
function host(state:{current:HostSetupOutcome},afterRemoval?:HostSetupOutcome|Error) {
  const requests:HostSetupRequest[]=[];
  setup.mockImplementation(async(_id:string,request:HostSetupRequest)=>{
    requests.push(request);
    if(request.action==='check'){if(state.current instanceof Error)throw state.current;return state.current;}
    if(afterRemoval instanceof Error)throw afterRemoval;
    if(afterRemoval)return afterRemoval;
    state.current=never;
    return {...never,action:request.action==='uninstall'?'uninstall':'repair'} as HostSetupOutcome;
  });
  return requests;
}
const mount=()=>render(<HostSetupSection session={{id:'s1',hostName:'Build box'}}/>);
const removeButton=()=>screen.findByRole('button',{name:'Remove lazysh from this host'});

describe('the setup section in Settings',()=>{
  it('shows nothing for a host lazysh never set up, an old companion or an unreachable host',async()=>{
    for(const answer of [never,{status:'companionTooOld'} as HostSetupOutcome,new Error('down') as unknown as HostSetupOutcome]) {
      const requests=host({current:answer});
      const view=mount();
      await waitFor(()=>expect(requests).toEqual([{action:'check'}]));
      expect(view.container.textContent).toBe('');
      cleanup();
    }
  });
  it('shows nothing without a connected host',()=>{
    const view=render(<HostSetupSection/>);
    expect(view.container.textContent).toBe('');expect(setup).not.toHaveBeenCalled();
  });
  it('says a healthy setup is healthy and offers only its removal',async()=>{
    host({current:report()});mount();
    expect((await screen.findByRole('status')).textContent).toBe('lazysh is set up on Build box.');
    expect(screen.queryByRole('button',{name:'Repair'})).toBeNull();
    expect((await removeButton() as HTMLButtonElement).disabled).toBe(false);
  });
  it('repairs a stale shim from the button and reads the host again',async()=>{
    const state={current:report({items:{shim:{state:'partial',reason:null},hooks:[]}})};
    const requests=host(state);mount();
    expect(await screen.findByText('Part of the setup on Build box needs repair.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Repair'}));
    state.current=report();
    expect(await screen.findByText('Repaired on Build box.')).toBeTruthy();
    await waitFor(()=>expect(screen.getByText('lazysh is set up on Build box.')).toBeTruthy());
    expect(requests.map(request=>request.action)).toEqual(['check','repair','check']);
  });
  it('treats a recorded hook that went stale as needing repair, but not an agent the user never recorded',async()=>{
    host({current:report({recorded:{shim:true,hooks:['claude']},items:{shim:{state:'installed',reason:null},hooks:[{agent:'claude',state:'absent',profileRoot:'/x'},{agent:'codex',state:'conflict',profileRoot:'/y'}]}})});
    mount();
    expect(await screen.findByRole('button',{name:'Repair'})).toBeTruthy();
    cleanup();
    host({current:report({items:{shim:{state:'installed',reason:null},hooks:[{agent:'claude',state:'installed',profileRoot:'/x'},{agent:'codex',state:'conflict',profileRoot:'/y'}]}})});
    mount();
    await removeButton();
    expect(screen.queryByRole('button',{name:'Repair'})).toBeNull();
  });
  it('asks before removing, keeps the companion unless told otherwise, and says it was removed',async()=>{
    const requests=host({current:report()});mount();
    fireEvent.click(await removeButton());
    expect(screen.getByText(/restores your shell startup files/)).toBeTruthy();
    expect(requests.map(request=>request.action)).toEqual(['check']);
    fireEvent.click(screen.getByRole('button',{name:'Remove'}));
    expect(await screen.findByText('Removed from Build box.')).toBeTruthy();
    expect(requests).toContainEqual({action:'uninstall',purge:false});
    expect(screen.queryByRole('button',{name:'Remove lazysh from this host'})).toBeNull();
  });
  it('cancelling the confirmation changes nothing and forgets the purge choice',async()=>{
    const requests=host({current:report()});mount();
    fireEvent.click(await removeButton());
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
    fireEvent.click(await removeButton());
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect(requests.map(request=>request.action)).toEqual(['check']);
  });
  it('purges the companion only when the box is ticked, and keeps its answer after the host stops answering',async()=>{
    const state={current:report()};
    const requests=host(state,{...never,action:'uninstall',purged:true} as HostSetupOutcome);
    mount();
    fireEvent.click(await removeButton());
    fireEvent.click(screen.getByRole('checkbox',{name:'Also delete the companion from Build box'}));
    state.current=new Error('companion gone') as unknown as HostSetupOutcome;
    fireEvent.click(screen.getByRole('button',{name:'Remove'}));
    expect(await screen.findByText('Removed from Build box.')).toBeTruthy();
    expect(requests).toContainEqual({action:'uninstall',purge:true});
  });
  it('does not claim a purge that did not happen',async()=>{
    host({current:report()},{...never,action:'uninstall',purged:false} as HostSetupOutcome);mount();
    fireEvent.click(await removeButton());
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button',{name:'Remove'}));
    expect((await screen.findByRole('alert')).textContent).toBe('Some items on Build box could not be changed. Try again.');
  });
  it('reports an incomplete removal and an unreachable host as alerts and keeps the offer',async()=>{
    host({current:report()},report({action:'uninstall',complete:false}));mount();
    fireEvent.click(await removeButton());
    fireEvent.click(screen.getByRole('button',{name:'Remove'}));
    expect((await screen.findByRole('alert')).textContent).toBe('Some items on Build box could not be changed. Try again.');
    cleanup();
    host({current:report()},new Error('offline'));mount();
    fireEvent.click(await removeButton());
    fireEvent.click(screen.getByRole('button',{name:'Remove'}));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the setup on Build box.');
    expect((screen.getByRole('button',{name:'Remove'}) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('repair after a companion update',()=>{
  function Mount(){useRepairAfterCompanionUpdate();return null;}
  const update=(detail?:unknown)=>act(()=>{window.dispatchEvent(new CustomEvent(companionUpdatedEvent,detail===undefined?undefined:{detail}));});
  it('repairs the host that was updated, once while one repair runs, and tells open views',async()=>{
    let finish=()=>{};
    setup.mockImplementation(()=>new Promise(resolve=>{finish=()=>resolve(report({action:'repair'}));}));
    const changed=vi.fn();window.addEventListener('lazysh-host-setup-changed',changed);
    render(<Mount/>);
    update({sessionId:'s1'});update({sessionId:'s1'});
    expect(setup.mock.calls).toEqual([['s1',{action:'repair'}]]);
    await act(async()=>{finish();});
    await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));
    update({sessionId:'s1'});
    expect(setup).toHaveBeenCalledTimes(2);
    window.removeEventListener('lazysh-host-setup-changed',changed);
  });
  it('ignores an update that names no host, repairs each host on its own and survives a failure',async()=>{
    setup.mockRejectedValue(new Error('offline'));
    render(<Mount/>);
    update();update({});update({sessionId:7});
    expect(setup).not.toHaveBeenCalled();
    update({sessionId:'a'});update({sessionId:'b'});
    expect(setup.mock.calls.map(([id])=>id)).toEqual(['a','b']);
    await waitFor(()=>expect(setup).toHaveBeenCalledTimes(2));
  });
  it('stops listening when the app goes away',()=>{
    const view=render(<Mount/>);view.unmount();update({sessionId:'s1'});
    expect(setup).not.toHaveBeenCalled();
  });
});
