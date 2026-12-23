// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {type ComponentProps} from 'react';
import {afterEach,expect,it,vi} from 'vitest';
import AgentNativeCodex from './AgentNativeCodex';

function deferred<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {promise,resolve};
}

const hostSession='local:owned-test';
const sessionId='owned-codex';
const question={id:'choice',header:'Confirm',question:'Which option?',options:[
  {label:'Keep',description:'Keep the current choice'},
  {label:'Change',description:'Choose another value'},
],isOther:true,isSecret:false};

function harness() {
  const opening=deferred<{id:string}>();
  const starting=deferred<void>();
  const queued:unknown[]=[];
  let reading:ReturnType<typeof deferred<unknown>>|undefined;
  const writes=[deferred<boolean>(),deferred<boolean>()];
  const invoke=vi.fn((command:string)=>{
    if(command==='codex_native_open')return opening.promise;
    if(command==='codex_native_start')return starting.promise;
    if(command==='codex_native_next'){
      if(queued.length)return Promise.resolve(queued.shift());
      reading=deferred<unknown>();
      return reading.promise;
    }
    if(command==='codex_native_answer'){
      const next=writes.shift();
      if(!next)throw new Error('unexpected answer');
      return next.promise;
    }
    return Promise.resolve();
  });
  function push(event:unknown) {
    if(reading){const current=reading;reading=undefined;current.resolve(event);}
    else queued.push(event);
  }
  function mount() {
    return render(<AgentNativeCodex hostSession={hostSession} initialFolder="/owned/project"
      access={{current:()=>true} as ComponentProps<typeof AgentNativeCodex>['access']}
      invoke={invoke as unknown as ComponentProps<typeof AgentNativeCodex>['invoke']} close={vi.fn()} returnFocus={()=>null}/>);
  }
  async function start() {
    mount();
    fireEvent.click(screen.getByRole('button',{name:'Start Codex in Plan mode'}));
    await act(async()=>opening.resolve({id:sessionId}));
    await act(async()=>starting.resolve());
    return screen.getByRole('textbox',{name:'Message'});
  }
  return {invoke,push,opening,starting,mount,start,writes:[...writes]};
}

afterEach(cleanup);

it('reviews a valid folder before opening the separate read-only session',async()=>{
  const fixture=harness();
  fixture.mount();
  expect(fixture.invoke).not.toHaveBeenCalled();
  const start=screen.getByRole('button',{name:'Start Codex in Plan mode'});
  const folder=screen.getByRole('textbox',{name:'Local project folder'});
  fireEvent.change(folder,{target:{value:'../unreviewed'}});
  expect(start).toHaveProperty('disabled',true);
  fireEvent.change(folder,{target:{value:'/owned/selected'}});
  fireEvent.click(start);
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_open',{hostSession,cwd:'/owned/selected'});
  await act(async()=>fixture.opening.resolve({id:sessionId}));
  await act(async()=>fixture.starting.resolve());
  expect(await screen.findByRole('textbox',{name:'Message'})).toBeTruthy();
});

it('keeps a replacement question and the composer draft when an older answer finishes late',async()=>{
  const fixture=harness();
  const editor=await fixture.start();
  const prompt='Start the owned turn '.repeat(1000);
  fireEvent.change(editor,{target:{value:prompt}});
  fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_send',{hostSession,id:sessionId,text:prompt});
  await waitFor(()=>expect(editor).toHaveProperty('value',''));
  fireEvent.change(editor,{target:{value:'Draft for the next turn'}});
  await act(async()=>fixture.push({type:'question',token:'request-a',questions:[question]}));
  fireEvent.click(screen.getByRole('button',{name:'Keep'}));
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_answer',{hostSession,id:sessionId,token:'request-a',answers:{choice:'Keep'}});
  await act(async()=>{
    fixture.push({type:'questionClosed',token:'request-a'});
    fixture.push({type:'question',token:'request-b',questions:[question]});
  });
  await act(async()=>fixture.writes[0].resolve(false));
  expect(screen.getByRole('heading',{name:'Confirm'})).toBeTruthy();
  expect(fixture.invoke.mock.calls.filter(([command])=>command==='codex_native_close')).toHaveLength(0);
  fireEvent.change(screen.getByRole('textbox',{name:'Your answer'}),{target:{value:'Choose a third option'}});
  fireEvent.click(screen.getByRole('button',{name:'Send answers'}));
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_answer',{hostSession,id:sessionId,token:'request-b',answers:{choice:'Choose a third option'}});
  await act(async()=>fixture.writes[1].resolve(true));
  await act(async()=>fixture.push({type:'finished'}));
  expect(screen.queryByRole('heading',{name:'Confirm'})).toBeNull();
  expect(editor).toHaveProperty('value','Draft for the next turn');
  expect(document.activeElement).toBe(editor);
});

it('releases a late reservation without starting Codex after dismissal',async()=>{
  const fixture=harness();
  const view=fixture.mount();
  fireEvent.click(screen.getByRole('button',{name:'Start Codex in Plan mode'}));
  view.unmount();
  await act(async()=>fixture.opening.resolve({id:sessionId}));
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_close',{hostSession,id:sessionId});
  expect(fixture.invoke.mock.calls.map(([command])=>command)).toEqual(['codex_native_open','codex_native_close']);
});

it('cancels Codex startup when the user leaves during the handshake',async()=>{
  const fixture=harness();
  const view=fixture.mount();
  fireEvent.click(screen.getByRole('button',{name:'Start Codex in Plan mode'}));
  await act(async()=>fixture.opening.resolve({id:sessionId}));
  view.unmount();
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_close',{hostSession,id:sessionId});
  await act(async()=>fixture.starting.resolve());
  expect(fixture.invoke.mock.calls.map(([command])=>command)).toEqual(['codex_native_open','codex_native_start','codex_native_close']);
});


it('stops the running reply, also while a question is open, and allows the next message',async()=>{
  const fixture=harness();
  const editor=await fixture.start();
  expect(screen.queryByRole('button',{name:'Stop'})).toBeNull();
  fireEvent.change(editor,{target:{value:'Plan it'}});
  await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Send to the agent'}));});
  await act(async()=>fixture.push({type:'question',token:'request-a',questions:[question]}));
  fireEvent.click(screen.getByRole('button',{name:'Stop'}));
  expect(fixture.invoke).toHaveBeenCalledWith('codex_native_stop',{hostSession,id:sessionId});
  await act(async()=>fixture.push({type:'finished'}));
  expect(screen.queryByRole('heading',{name:'Confirm'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Stop'})).toBeNull();
  fireEvent.change(editor,{target:{value:'Try again'}});
  expect(screen.getByRole('button',{name:'Send to the agent'})).toHaveProperty('disabled',false);
});

it('loads earlier messages without dropping them from a long conversation',async()=>{
  const fixture=harness();
  const editor=await fixture.start();
  const send=screen.getByRole('button',{name:'Send to the agent'});
  for(let i=1;i<=21;i++){
    fireEvent.change(editor,{target:{value:`Prompt ${i}`}});
    fireEvent.click(send);
    await act(async()=>{
      fixture.push({type:'text',text:`Reply ${i}`});
      fixture.push({type:'finished'});
    });
  }
  expect(screen.queryByText('Prompt 1')).toBeNull();
  expect(screen.getByText('Reply 21')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Load earlier messages'}));
  expect(screen.getByText('Prompt 1')).toBeTruthy();
  expect(screen.getByText('Reply 21')).toBeTruthy();
});
