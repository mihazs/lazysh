import {expect,it} from 'vitest';
import {mirrorStep,replaceBox} from './useInputMirror';
import type {InputBox} from './agentInputLift';

const text=(value:string)=>({kind:'text',text:value}) as const;
it.each([
  ['takes the box when the composer is empty',text('hi'),'','',{set:'hi',last:'hi'}],
  ['takes the caret the box shows along with its text',{kind:'text',text:'hi there',caret:2},'','',{set:'hi there',caret:2,last:'hi there'}],
  ['takes a changed box over the text last mirrored',text('hi there'),'hi','hi',{set:'hi there',last:'hi there'}],
  ['clears the draft when the box was emptied or sent',{kind:'empty'},'hi','hi',{set:'',last:''}],
  ['keeps the draft typed since the last sync',text('theirs'),'mine','',{last:'',skipped:true}],
  ['keeps the draft when the box is unchanged since the last sync',text('hi'),'hi and more','hi',{last:'hi'}],
  ['keeps an emptied draft when the box is unchanged since the last sync',text('hi'),'','hi',{last:'hi'}],
  ['does nothing when both agree',text('same'),'same','',{last:'same'}],
  ['reads nothing from a screen it cannot lift',{kind:'unknown'},'mine','',undefined],
] as const)('%s',(_,box,draft,last,expected)=>{expect(mirrorStep(box,draft,last)).toEqual(expected);});

const writes=(calls:string[],cleared=true)=>({clear:async(lines:number,end?:true)=>{calls.push(`clear ${lines}${end?' end':''}`);return cleared;},insert:async(value:string)=>{calls.push(`insert ${value}`);return true;}});
const idle=async()=>undefined;
it.each([
  ['clears one line for each line of the box, then inserts',[text('a\nb\nc'),{kind:'empty'}],'a\nb\nc','new',['clear 3','insert new'],'synced'],
  ['inserts into an empty box without clearing',[{kind:'empty'}],'','new',['insert new'],'synced'],
  ['only clears for an emptied composer',[text('old'),{kind:'empty'}],'old','',['clear 1'],'synced'],
  ['writes nothing when the box already shows the text',[text('same')],'x','same',[],'synced'],
  ['writes nothing into a box typed in since the last sync',[text('theirs')],'mine','new',[],'skipped'],
  ['writes nothing into a box it cannot read',[{kind:'unknown'}],'','new',[],'unreadable'],
  ['inserts nothing when the box does not empty',[text('old'),text('old left')],'old','new',['clear 1'],'stuck'],
  ['pastes only what the composer added when the box holds the start of it',[text('hello wor'),text('hello world')],'hello wor','hello world',['insert ld'],'synced'],
  ['pastes only the added line after a multi-line box',[text('a\nb'),text('a\nb\nc')],'a\nb','a\nb\nc',['insert \nc'],'synced'],
  ['pastes after a caret known to be at the end',[{kind:'text',text:'hello',caret:5},text('hello there')],'hello','hello there',['insert  there'],'synced'],
  ['clears, from the end of its line, a box whose caret is in the middle',[{kind:'text',text:'hello wXYor',caret:8},{kind:'empty'}],'hello wXYor','hello wXYorld',['clear 1 end','insert hello wXYorld'],'synced'],
  ['clears and pastes again for text deleted in the composer',[text('hello world'),{kind:'empty'}],'hello world','hello','clear 1,insert hello'.split(','),'synced'],
  ['writes nothing while the box shows a recalled history entry',[{kind:'text',text:'old',history:true}],'old','old more',[],'unreadable'],
  ['leaves text typed in the terminal while the suffix was pasted alone',[text('hello wor'),text('hello wor!')],'hello wor','hello world',['insert ld'],'skipped'],
] as const)('replaceBox %s',async(_,screens,last,draft,expected,outcome)=>{
  const calls:string[]=[];let index=0;
  const read=()=>screens[Math.min(index++,screens.length-1)] as InputBox;
  expect(await replaceBox({read,writer:writes(calls),text:draft,last,wait:idle})).toBe(outcome);
  expect(calls).toEqual(expected);
});
it('replaceBox fails without inserting when the guarded clear is refused',async()=>{
  const calls:string[]=[];
  expect(await replaceBox({read:()=>text('old'),writer:writes(calls,false),text:'new',last:'old',wait:idle})).toBe('failed');
  expect(calls).toEqual(['clear 1']);
});

// A box that answers each key the way the agent would: `on` gives the box after a clear or an insert.
const live=(box:InputBox,on:{clear?:(lines:number,end?:true)=>InputBox;insert?:(value:string)=>InputBox}) => {
  const calls:string[]=[];
  const writer={clear:async(lines:number,end?:true)=>{calls.push(`clear ${lines}${end?' end':''}`);box=on.clear?.(lines,end)??box;return true;},insert:async(value:string)=>{calls.push(`insert ${value}`);box=on.insert?.(value)??box;return true;}};
  return {calls,run:(text:string,last:string)=>replaceBox({read:()=>box,writer,text,last,wait:idle})};
};
it('replaceBox clears what a caret in a middle line left, once more from the end of its line',async()=>{
  const box=live({kind:'text',text:'a\nb\nc',caret:3},{clear:(lines,end)=>end&&lines===3?text('c'):{kind:'empty'}});
  expect(await box.run('new','a\nb\nc')).toBe('synced');
  expect(box.calls).toEqual(['clear 3 end','clear 1 end','insert new']);
});
it('replaceBox gives up on text a clear left that is not a part of the box',async()=>{
  const box=live(text('old'),{clear:()=>text('other')});
  expect(await box.run('new','old')).toBe('stuck');
  expect(box.calls).toEqual(['clear 1']);
});
it('replaceBox clears and pastes the whole text when the pasted suffix did not show',async()=>{
  const box=live(text('hello wor'),{clear:()=>({kind:'empty'})});
  expect(await box.run('hello world','hello wor')).toBe('synced');
  expect(box.calls).toEqual(['insert ld','clear 1','insert hello world']);
});
it('replaceBox does not paste the suffix again into a box that shows part of it',async()=>{
  const box=live(text('hello wor'),{insert:()=>text('hello worl'),clear:()=>({kind:'empty'})});
  expect(await box.run('hello world','hello wor')).toBe('synced');
  expect(box.calls).toEqual(['insert ld','clear 1','insert hello world']);
});
