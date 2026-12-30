// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,renderHook} from '@testing-library/react';
import {settleMirror,useInputMirror,writeDelayMs,retryDelayMs,type BoxWriter} from './useInputMirror';
import type {ScreenSource} from './AgentPickerDock';

const rule='─'.repeat(30);
/** A Claude Code pane whose box holds `text`, as the screen reads it. */
const pane=(text:string)=>['',rule,`❯ ${text}`,rule,'  ⏵⏵ auto mode on'];
/** The same pane once Claude's editor outgrew its rows: the top rule counts the hidden ones. */
const clippedPane=['','─── ↑ 2 more '.padEnd(30,'─'),'  visible suffix',rule,'  ⏵⏵ auto mode on'];
const noop=()=>undefined;

/** A fake pane: `box` is what the agent's input box holds, `on` says what each key does to it. */
const setup=(options:{box?:string;clear?:(box:string)=>string;insert?:(box:string,text:string)=>string|undefined}={})=>{
  const state={box:options.box??'',clipped:false,running:0,overlapped:false,clears:0,inserts:[] as string[]};
  const rows=()=>state.clipped?clippedPane:pane(state.box);
  let notify:()=>void=noop;
  const subscribe:ScreenSource['subscribe']=listener=>{notify=()=>listener({type:'output'});return {dispose:()=>{notify=noop;}};};
  const screen:ScreenSource={readRows:(first:number,count:number)=>rows().slice(first,first+count),readFaintRows:undefined,readStyledRows:undefined,viewport:()=>({top:0,rows:5,length:5,following:true}),subscribe} as unknown as ScreenSource;
  const guard=async<T,>(run:()=>T):Promise<T>=>{if(state.running++)state.overlapped=true;await new Promise(resolve=>setTimeout(resolve,40));state.running--;return run();};
  const writer:BoxWriter={
    clear:()=>guard(()=>{state.clears++;state.box=(options.clear??(()=>''))(state.box);return true;}),
    insert:text=>guard(()=>{const next=(options.insert??((box,value)=>box+value))(state.box,text);state.inserts.push(text);if(next===undefined)return false;state.box=next;return true;}),
  };
  return {state,screen,writer,draw:(text:string)=>{state.box=text;notify();},clip:(on:boolean)=>{state.clipped=on;notify();}};
};
let key=0;
const mount=(fake:ReturnType<typeof setup>,draft:string,name=`k${key++}`)=>{
  return renderHook(({draft,paused=false}:{draft:string;paused?:boolean})=>useInputMirror({screen:fake.screen,agent:'Claude Code',active:true,mirrorKey:name,draft,hold:false,paused,adopt:noop,writer:fake.writer}),{initialProps:{draft} as {draft:string;paused?:boolean}});
};
// Effects run when an act ends, so time passes in small steps: each write and retry is armed by the render that follows the one before.
const settle=async(ms:number)=>{for(let spent=0;spent<ms;spent+=100)await act(()=>vi.advanceTimersByTimeAsync(100));};

beforeEach(()=>{vi.useFakeTimers();});
afterEach(()=>{cleanup();vi.useRealTimers();});

it('defers the next draft write until the pane clears the sent text',async()=>{
  const name='after-submit';
  const fake=setup({box:'old'});
  const view=mount(fake,'old',name);
  await settle(200);

  settleMirror(name,'old with edits');
  fake.draw('old with edits');
  view.rerender({draft:'next draft'});
  await settle(writeDelayMs+200);
  expect(fake.state.inserts).toEqual([]);
  expect(fake.state.clears).toBe(0);

  fake.draw('');
  await settle(writeDelayMs+500);
  expect(fake.state.inserts).toEqual(['next draft']);
  expect(fake.state.clears).toBe(0);
});

it('writes only the last draft of a typing burst, one write at a time',async()=>{
  const fake=setup();
  const view=mount(fake,'');
  for(const draft of ['h','he','hel','hell','hello']){view.rerender({draft});await settle(200);}
  await settle(writeDelayMs+3000);
  expect(fake.state.box).toBe('hello');
  expect(fake.state.overlapped).toBe(false);
  expect(fake.state.inserts).toEqual(['hello']);
  expect(view.result.current).toBeUndefined();
});

it('keeps up with typing while a write is running: the draft typed meanwhile follows, never overlapping',async()=>{
  const fake=setup({box:'hello wor',clear:()=>''});
  const view=mount(fake,'hello wor');
  await settle(200);
  view.rerender({draft:'hello wo'});            // text deleted: a clear and a whole paste
  await settle(writeDelayMs+20);                 // the write is now running
  view.rerender({draft:'hello world'});
  await settle(writeDelayMs+5000);
  expect(fake.state.box).toBe('hello world');
  expect(fake.state.overlapped).toBe(false);
});

/** 'hello' typed and its first write failed: the retry is waiting. */
const failedOnce=async()=>{
  let failures=1;
  const fake=setup({insert:(box,text)=>failures-->0?undefined:box+text});
  const view=mount(fake,'');
  view.rerender({draft:'hello'});
  await settle(writeDelayMs+500);
  return {fake,view};
};

it('tries a write the host failed again before it says anything, and says nothing once it takes',async()=>{
  const {fake,view}=await failedOnce();
  expect(view.result.current?.note).toBe('syncing');
  await settle(retryDelayMs+500);
  expect(fake.state.box).toBe('hello');
  expect(view.result.current).toBeUndefined();
});

it('says no write is running while a composition holds its retry back, and retries once the composition ends (#1840)',async()=>{
  const {fake,view}=await failedOnce();
  view.rerender({draft:'hello',paused:true});
  await settle(retryDelayMs*3);
  // Send stays off while the note says syncing, and only a tap on Send or elsewhere ends the composition.
  expect(view.result.current?.note).not.toBe('syncing');
  expect(fake.state.box).toBe('');
  view.rerender({draft:'hello',paused:false});
  await settle(retryDelayMs+500);
  expect(fake.state.box).toBe('hello');
  expect(view.result.current).toBeUndefined();
});

it('keeps saying a write is running when a composition starts during it',async()=>{
  const fake=setup();
  const view=mount(fake,'');
  view.rerender({draft:'hello'});
  await settle(writeDelayMs);
  expect(fake.state.running).toBeGreaterThan(0);
  view.rerender({draft:'hello',paused:true});
  expect(view.result.current?.note).toBe('syncing');
});

it('says "did not take the text" after the retries, and a draft typed on after it is written and clears the note', async()=>{
  let refuse=true;
  const fake=setup({insert:(box,text)=>refuse?undefined:box+text});
  const view=mount(fake,'');
  view.rerender({draft:'hello'});
  await settle(writeDelayMs+retryDelayMs*3+2000);
  expect(view.result.current?.note).toBe('failed');
  expect(fake.state.inserts).toHaveLength(3);
  refuse=false;
  view.rerender({draft:'hello there'});
  await settle(writeDelayMs+3000);
  expect(fake.state.box).toBe('hello there');
  expect(view.result.current).toBeUndefined();
});

it('does not latch after a box that would not empty: the next draft typed is written once the box does',async()=>{
  let stubborn=true;
  const fake=setup({box:'old text',clear:box=>stubborn?box.slice(0,-1):''});
  const view=mount(fake,'old text');
  await settle(100);
  view.rerender({draft:'new'});
  await settle(writeDelayMs+30000);
  expect(view.result.current?.note).toBe('stuck');
  stubborn=false;
  view.rerender({draft:'newer'});
  await settle(writeDelayMs+8000);
  expect(fake.state.box).toBe('newer');
  expect(view.result.current).toBeUndefined();
});

it('writes into a box whose emptied state shows the agent suggestion again',async()=>{
  // Claude Code draws its suggestion back into an emptied box; this screen has no faint cells, so it reads as text.
  const suggestion='is it done yet?';
  const fake=setup({box:suggestion,clear:()=>suggestion,insert:(_,text)=>text});
  const view=mount(fake,suggestion);
  await settle(100);
  view.rerender({draft:'is it'});
  await settle(writeDelayMs+15000);
  expect(fake.state.box).toBe('is it');
  expect(view.result.current).toBeUndefined();
});

it('says a clipped Claude editor is kept as it is and writes nothing into it, then reports what it holds once it is whole again',async()=>{
  const fake=setup({box:'hello'});
  fake.state.clipped=true;
  const view=mount(fake,'hello');
  await settle(writeDelayMs+500);
  expect(view.result.current?.note).toBe('clipped');
  view.rerender({draft:'hello world'});
  await settle(writeDelayMs+3000);
  expect(view.result.current?.note).toBe('clipped');
  expect(fake.state.clears).toBe(0);
  expect(fake.state.inserts).toEqual([]);

  fake.clip(false);
  await settle(writeDelayMs+3000);
  // Whole again, the box holds text this composer never mirrored: it is reported as other text and still not overwritten.
  expect(view.result.current?.note).toBe('other');
  expect(fake.state.clears).toBe(0);
  expect(fake.state.inserts).toEqual([]);
});

it('writes a draft still settling at once when the view is left, and says it is leaving until then (#2536)',async()=>{
  const fake=setup();
  const view=renderHook(({draft,active})=>useInputMirror({screen:fake.screen,agent:'Claude Code',active,mirrorKey:'left',draft,hold:false,paused:false,adopt:noop,writer:fake.writer}),{initialProps:{draft:'',active:true}});
  view.rerender({draft:'left at once',active:true});
  view.rerender({draft:'left at once',active:false});
  expect(view.result.current?.leaving).toBe(true);
  await settle(100);
  expect(fake.state.inserts).toEqual(['left at once']);
  await settle(300);
  expect(view.result.current?.leaving).toBeUndefined();
});

it('reads a clipped draft whole into an empty composer once, when the host can, and writes nothing',async()=>{
  const fake=setup();
  fake.state.clipped=true;
  const adopt=vi.fn(),readClipped=vi.fn(async()=>'the whole draft');
  const view=renderHook(({reader,draft})=>useInputMirror({screen:fake.screen,agent:'Claude Code',active:true,mirrorKey:'clipped-read',draft,hold:false,paused:false,adopt,writer:fake.writer,readClipped:reader}),
    {initialProps:{reader:undefined as undefined|typeof readClipped,draft:''}});
  await settle(200);
  expect(adopt).not.toHaveBeenCalled();

  view.rerender({reader:readClipped,draft:''});   // the input finished binding
  await settle(200);
  expect(readClipped).toHaveBeenCalledExactlyOnceWith(clippedPane.slice(1));
  expect(adopt).toHaveBeenCalledExactlyOnceWith('the whole draft');
  view.rerender({reader:readClipped,draft:'the whole draft'});
  fake.clip(true);
  await settle(writeDelayMs+500);
  expect(readClipped).toHaveBeenCalledOnce();
  expect(fake.state.inserts).toEqual([]);
  expect(fake.state.clears).toBe(0);
});

it('does not move the caret of a clipped editor under a typed draft, or one that was clipped after the view appeared',async()=>{
  const readClipped=vi.fn(async()=>'never');
  const open=(fake:ReturnType<typeof setup>,draft:string)=>{const name=`unread${key++}`;return renderHook(()=>useInputMirror({screen:fake.screen,agent:'Claude Code',active:true,mirrorKey:name,draft,hold:false,paused:false,adopt:noop,writer:fake.writer,readClipped}));};
  const typed=setup();
  typed.state.clipped=true;
  open(typed,'typed here');
  await settle(200);
  const later=setup({box:'short'});
  open(later,'');
  await settle(200);
  later.clip(true);
  await settle(500);
  expect(readClipped).not.toHaveBeenCalled();
});

it('keeps what was typed while the clipped draft was being read',async()=>{
  const fake=setup();
  fake.state.clipped=true;
  const adopt=vi.fn();
  let finish:(text:string)=>void=noop;
  const readClipped=()=>new Promise<string>(resolve=>{finish=resolve;});
  const view=renderHook(({draft})=>useInputMirror({screen:fake.screen,agent:'Claude Code',active:true,mirrorKey:'clipped-typed',draft,hold:false,paused:false,adopt,writer:fake.writer,readClipped}),{initialProps:{draft:''}});
  await settle(200);
  view.rerender({draft:'typed meanwhile'});
  await act(async()=>finish('the whole draft'));
  expect(adopt).not.toHaveBeenCalled();
});
