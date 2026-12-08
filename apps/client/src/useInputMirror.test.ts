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

const writes=(calls:string[],cleared=true)=>({clear:async(lines:number)=>{calls.push(`clear ${lines}`);return cleared;},insert:async(value:string)=>{calls.push(`insert ${value}`);return true;}});
const idle=async()=>undefined;
it.each([
  ['clears one line for each line of the box, then inserts',[text('a\nb\nc'),{kind:'empty'}],'a\nb\nc','new',['clear 3','insert new'],'synced'],
  ['inserts into an empty box without clearing',[{kind:'empty'}],'','new',['insert new'],'synced'],
  ['only clears for an emptied composer',[text('old'),{kind:'empty'}],'old','',['clear 1'],'synced'],
  ['writes nothing when the box already shows the text',[text('same')],'x','same',[],'synced'],
  ['writes nothing into a box typed in since the last sync',[text('theirs')],'mine','new',[],'skipped'],
  ['writes nothing into a box it cannot read',[{kind:'unknown'}],'','new',[],'unreadable'],
  ['inserts nothing when the box does not empty',[text('old'),text('old left')],'old','new',['clear 1'],'skipped'],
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
