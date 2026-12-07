import {expect,it} from 'vitest';
import {mirrorStep} from './useInputMirror';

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
