import {expect,it,vi} from 'vitest';
import {mirrorStep,replaceBox} from './useInputMirror';
import type {InputBox} from './agentInputLift';

const text=(value:string)=>({kind:'text',text:value}) as const;
it.each([
  ['takes the box when the composer is empty',text('hi'),'','',{set:'hi',last:'hi'}],
  ['takes the caret the box shows along with its text',{kind:'text',text:'hi there',caret:2},'','',{set:'hi there',caret:2,last:'hi there'}],
  ['takes a changed box over the text last mirrored',text('hi there'),'hi','hi',{set:'hi there',last:'hi there'}],
  ['never clears a draft from an empty reading',{kind:'empty'},'hi','hi',{last:'hi',skipped:true}],
  ['never cuts a draft to a partial reading',text('hi th'),'hi there','hi there',{last:'hi there',skipped:true}],
  ['keeps the draft typed since the last sync',text('theirs'),'mine','',{last:'',skipped:true}],
  ['keeps the draft when the box is unchanged since the last sync',text('hi'),'hi and more','hi',{last:'hi'}],
  ['keeps an emptied draft when the box is unchanged since the last sync',text('hi'),'','hi',{last:'hi'}],
  ['does nothing when both agree',text('same'),'same','',{last:'same'}],
  ['reads nothing from a screen it cannot lift',{kind:'unknown'},'mine','',undefined],
  ['keeps the space last written that the screen does not show',text('hi'),'hi ','hi ',{last:'hi '}],
  ['keeps the new line last written that the screen does not show',text('hi'),'hi\n','hi\n',{last:'hi\n'}],
  ['remembers a space deleted in the composer, to write the box without it',text('hi'),'hi','hi ',{last:'hi '}],
  ['takes a box that shows the draft but for its space as holding what it shows',text('hi'),'hi ','',{last:'hi'}],
  ['takes a new line typed in the terminal',text('hi\n'),'hi','hi',{set:'hi\n',last:'hi\n'}],
] as const)('%s',(_,box,draft,last,expected)=>{expect(mirrorStep(box,draft,last)).toEqual(expected);});

it('never replaces the draft while the person is in the composer',()=>{
  expect(mirrorStep(text('hi there'),'hi','hi',{typing:true,appeared:true})).toEqual({last:'hi',skipped:true});
});

const writes=(calls:string[],cleared=true)=>({clear:async(lines:number,end?:true)=>{calls.push(`clear ${lines}${end?' end':''}`);return cleared;},insert:async(value:string)=>{calls.push(`insert ${value}`);return true;}});
const idle=async()=>undefined;
it.each([
  ['clears one line for each line of the box, then inserts',[text('a\nb\nc'),{kind:'empty'}],'a\nb\nc','new',['clear 3 end','insert new'],'synced'],
  ['inserts into an empty box without clearing',[{kind:'empty'}],'','new',['insert new'],'synced'],
  ['only clears for an emptied composer',[text('old'),{kind:'empty'}],'old','',['clear 1 end'],'synced'],
  ['writes nothing when the box already shows the text',[text('same')],'x','same',[],'synced'],
  ['writes nothing into a box typed in since the last sync',[text('theirs')],'mine','new',[],'skipped'],
  ['writes nothing into a box it cannot read',[{kind:'unknown'}],'','new',[],'unreadable'],
  ['pastes over text that does not move, and says stuck when it does not show',[text('old'),text('other')],'old','new',['clear 1 end','clear 1 end','insert new'],'stuck'],
  ['pastes only what the composer added when the box holds the start of it',[text('hello wor'),text('hello world')],'hello wor','hello world',['insert ld'],'synced'],
  ['pastes only the added line after a multi-line box',[text('a\nb'),text('a\nb\nc')],'a\nb','a\nb\nc',['insert \nc'],'synced'],
  ['pastes after a caret known to be at the end',[{kind:'text',text:'hello',caret:5},text('hello there')],'hello','hello there',['insert  there'],'synced'],
  ['clears, from the end of its line, a box whose caret is in the middle',[{kind:'text',text:'hello wXYor',caret:8},{kind:'empty'}],'hello wXYor','hello wXYorld',['clear 1 end','insert hello wXYorld'],'synced'],
  ['clears and pastes again for text deleted in the composer',[text('hello world'),{kind:'empty'}],'hello world','hello','clear 1 end,insert hello'.split(','),'synced'],
  ['writes nothing while the box shows a recalled history entry',[{kind:'text',text:'old',history:true}],'old','old more',[],'unreadable'],
  ['leaves text typed in the terminal while the suffix was pasted alone',[text('hello wor'),text('hello wor!')],'hello wor','hello world',['insert ld'],'skipped'],
  ['reads a pasted space back as written',[text('hi'),text('hi')],'hi','hi ',['insert  '],'synced'],
  ['pastes on after a space the screen does not show',[{kind:'text',text:'hi',caret:2},text('hi there')],'hi ','hi there',['insert there'],'synced'],
  ['pastes on after a new line the reader drops',[text('hi'),text('hi\nthere')],'hi\n','hi\nthere',['insert there'],'synced'],
  ['writes out a space deleted in the composer',[text('hi'),{kind:'empty'}],'hi ','hi',['clear 1 end','insert hi'],'synced'],
  ['leaves text typed in the terminal after that space',[text('hi you')],'hi ','hi there',[],'skipped'],
] as const)('replaceBox %s',async(_,screens,last,draft,expected,outcome)=>{
  const calls:string[]=[];let index=0;
  const read=()=>screens[Math.min(index++,screens.length-1)] as InputBox;
  expect(await replaceBox({read,writer:writes(calls),text:draft,last,wait:idle})).toBe(outcome);
  expect(calls).toEqual(expected);
});
it('replaceBox fails without inserting when the guarded clear is refused',async()=>{
  const calls:string[]=[];
  expect(await replaceBox({read:()=>text('old'),writer:writes(calls,false),text:'new',last:'old',wait:idle})).toBe('failed');
  expect(calls).toEqual(['clear 1 end']);
});

// Measured on OpenCode 2.6.7 and Codex 0.180.0: a longer paste shows as a token, so the box could not be read back or emptied for Send.
it.each([
  ['OpenCode','x'.repeat(150),'x'.repeat(151)],
  ['OpenCode','one\ntwo','one\ntwo\nthree'],
  ['Codex','x'.repeat(1000),'x'.repeat(1001)],
])('replaceBox never pastes into %s what it would collapse, and takes its earlier text back out (%#)',async(agent,fits,long)=>{
  for(const [draft,last,outcome,expected] of [
    [fits,'','synced',[`insert ${fits}`]],
    [long,'','unverified',[]],
    [long,'edited','unverified',['clear 1 end']],
  ] as const){
    const calls:string[]=[];let box:InputBox=last?text(last):{kind:'empty'};
    const writer={clear:async(lines:number,end?:true)=>{calls.push(`clear ${lines}${end?' end':''}`);box={kind:'empty'};return true;},insert:async(value:string)=>{calls.push(`insert ${value}`);box=text(value);return true;}};
    expect(await replaceBox({read:()=>box,writer,text:draft,last,agent,wait:idle})).toBe(outcome);
    expect(calls).toEqual(expected);
  }
});

// A box that answers each key the way the agent would: `on` gives the box after a clear or an insert.
const live=(box:InputBox,on:{clear?:(lines:number,end?:true)=>InputBox;insert?:(value:string)=>InputBox}) => {
  const calls:string[]=[];
  const writer={clear:async(lines:number,end?:true)=>{calls.push(`clear ${lines}${end?' end':''}`);box=on.clear?.(lines,end)??box;return true;},insert:async(value:string)=>{calls.push(`insert ${value}`);box=on.insert?.(value)??box;return true;}};
  return {calls,run:(text:string,last:string,onBox?:(value:string)=>void,agent?:string)=>replaceBox({read:()=>box,writer,text,last,agent,wait:idle,onBox})};
};
it('replaceBox clears what a caret in a middle line left, once more from the end of its line',async()=>{
  const box=live({kind:'text',text:'a\nb\nc',caret:3},{clear:(lines,end)=>end&&lines===3?text('c'):{kind:'empty'}});
  expect(await box.run('new','a\nb\nc')).toBe('synced');
  expect(box.calls).toEqual(['clear 3 end','clear 1 end','insert new']);
});
it('replaceBox gives up on other text that stays after the clear rounds and the paste over it',async()=>{
  const box=live(text('old'),{clear:()=>text('other')});
  expect(await box.run('new','old')).toBe('stuck');
  expect(box.calls).toEqual(['clear 1 end','clear 1 end','insert new']);
});
it('replaceBox clears and pastes the whole text when the pasted suffix did not show',async()=>{
  const box=live(text('hello wor'),{clear:()=>({kind:'empty'})});
  expect(await box.run('hello world','hello wor')).toBe('synced');
  expect(box.calls).toEqual(['insert ld','clear 1 end','insert hello world']);
});
it('replaceBox does not paste the suffix again into a box that shows part of it',async()=>{
  const box=live(text('hello wor'),{insert:()=>text('hello worl'),clear:()=>({kind:'empty'})});
  expect(await box.run('hello world','hello wor')).toBe('synced');
  expect(box.calls).toEqual(['insert ld','clear 1 end','insert hello world']);
});

it('replaceBox clears again and again while each round removes lines, then pastes',async()=>{
  const rows=['a\nb\nc\nd','c\nd','d'];let round=0;
  const box=live(text(rows[0]),{clear:()=>round<rows.length-1?text(rows[++round]):{kind:'empty'}});
  expect(await box.run('new',rows[0])).toBe('synced');
  expect(box.calls).toEqual(['clear 4 end','clear 2 end','clear 1 end','insert new']);
});
// Claude Code draws its suggested next prompt back into an emptied box, and a screen without faint cells reads it as text.
const suggestion=()=>{
  let box:InputBox=text('is it done yet?');
  const calls:string[]=[];
  const writer={clear:async(lines:number,end?:true)=>{calls.push(`clear ${lines}${end?' end':''}`);return true;},insert:async(value:string)=>{calls.push(`insert ${value}`);box=text(value);return true;}};
  return {calls,run:(draft:string,onBox?:(value:string)=>void)=>replaceBox({read:()=>box,writer,text:draft,last:'is it done yet?',wait:idle,onBox})};
};
it('replaceBox types over the suggestion an emptied box draws again, and reads the text back',async()=>{
  const box=suggestion();
  expect(await box.run('is it')).toBe('synced');
  expect(box.calls).toEqual(['clear 1 end','clear 1 end','insert is it']);
});
it('replaceBox types over a suggestion that comes back in place of the text it cleared',async()=>{
  const box=live(text('is it'),{clear:()=>text('is it done yet?'),insert:value=>text(value)});
  expect(await box.run('hello','is it')).toBe('synced');
  expect(box.calls).toEqual(['clear 1 end','clear 1 end','insert hello']);
});
it('replaceBox leaves the suggestion in the box for an emptied draft, and records that the box holds it',async()=>{
  const box=suggestion(),kept:string[]=[];
  expect(await box.run('',value=>kept.push(value))).toBe('synced');
  expect(box.calls).toEqual(['clear 1 end','clear 1 end']);
  expect(kept).toEqual(['is it done yet?']);
});
it('replaceBox says stuck when the paste over unmoved text does not read back',async()=>{
  const box=live(text('old'),{});
  expect(await box.run('new','old')).toBe('stuck');
  expect(box.calls).toEqual(['clear 1 end','clear 1 end','insert new']);
});
it('replaceBox gives up after the clear rounds when each one leaves a little',async()=>{
  let left=9;
  const box=live(text('a\n'.repeat(9)+'z'),{clear:()=>text('a\n'.repeat(--left)+'z')});
  expect(await box.run('new','a\n'.repeat(9)+'z')).toBe('stuck');
  expect(box.calls).toHaveLength(4);
});
it('replaceBox tells what each round left in the box, so a later write is not refused as typed-in text',async()=>{
  const kept:string[]=[];
  const box=live(text('a\nb\nc'),{clear:lines=>lines===3?text('c'):{kind:'empty'}});
  expect(await box.run('new','a\nb\nc',value=>kept.push(value))).toBe('synced');
  expect(kept).toEqual(['c','']);
});

it.each([
  ['ten lines',Array.from({length:10},(_,index)=>`Line ${index+1}: this is the owned draft.`).join('\n')],
  ['two thousand characters',('This is an owned synthetic prose draft that stays in the composer. '.repeat(40)).slice(0,2000).trimEnd()],
])('mirrors Claude %s inline without a pasted text token',async(_,draft)=>{
  let current:InputBox={kind:'empty'};
  const inserted:string[]=[];
  const writer={
    clear:async()=>{current={kind:'empty'};return true;},
    insert:async(value:string)=>{
      inserted.push(value);
      if(value.length>800||value.split('\n').length>3||value.startsWith('\n')) current={kind:'unknown'};
      else {
        const echoed=(current.kind==='text'?current.text:'')+value;
        current={...text(echoed),caret:echoed.length};
      }
      return true;
    },
  };
  expect(await replaceBox({read:()=>current,writer,text:draft,last:'',agent:'Claude Code',viewport:{columns:140,rows:20},wait:idle})).toBe('synced');
  expect(current).toEqual({...text(draft),caret:draft.length});
  expect(inserted.length).toBeGreaterThan(1);
  expect(inserted.join('')).toBe(draft);
});

it('does not insert another Claude draft chunk without exact prefix readback',async()=>{
  const draft='owned text '.repeat(200).trimEnd();
  let writes=0;
  const writer={clear:async()=>true,insert:async()=>{writes++;return true;}};
  expect(await replaceBox({read:()=>({kind:'empty'}),writer,text:draft,last:'',agent:'Claude Code',wait:idle})).toBe('unverified');
  expect(writes).toBe(1);
});

it.each(['','owned text '])('halts long mirroring without a visible caret after prefix %j',async(initial)=>{
  const draft='owned text '.repeat(140).trimEnd();
  let shown=initial;
  const writer={clear:vi.fn(async()=>true),insert:vi.fn(async(value:string)=>{shown+=value;return true;})};
  expect(await replaceBox({read:()=>shown?text(shown):{kind:'empty'},writer,text:draft,last:initial,agent:'Claude Code',wait:idle})).toBe('unverified');
  expect(writer.insert).toHaveBeenCalledTimes(initial?0:1);
  expect(writer.clear).not.toHaveBeenCalled();
});


it('keeps a too-tall Claude draft native without starting an unverifiable partial paste',async()=>{
  const draft=('This is an owned synthetic prose draft that stays in the composer. '.repeat(40)).slice(0,2000).trimEnd();
  const writer={clear:vi.fn(async()=>true),insert:vi.fn(async()=>true)};
  expect(await replaceBox({read:()=>({kind:'empty'}),writer,text:draft,last:'',agent:'Claude Code',viewport:{columns:100,rows:20},wait:idle})).toBe('unverified');
  expect(writer.insert).not.toHaveBeenCalled();expect(writer.clear).not.toHaveBeenCalled();
});


it('halts chunked Claude mirroring when the draft changes after a confirmed prefix',async()=>{
  const draft='owned text '.repeat(200).trimEnd();
  let shown='',current=true;
  const writer={clear:async()=>true,insert:vi.fn(async(value:string)=>{shown+=value;current=false;return true;})};
  const onBox=vi.fn();
  expect(await replaceBox({read:()=>shown?{...text(shown),caret:shown.length}:{kind:'empty'},writer,text:draft,last:'',agent:'Claude Code',current:()=>current,wait:idle,onBox})).toBe('skipped');
  expect(writer.insert).toHaveBeenCalledOnce();
  expect(onBox).toHaveBeenCalledExactlyOnceWith(shown);
});

// Measured on Grok Build 1.0.116 in tmux: four pasted lines become a token and a tab is drawn as spaces.
it.each(['one\ntwo\nthree\nfour','a\tb'])('replaceBox never pastes %j into Grok Build, and takes its earlier text back out',async(draft)=>{
  const {calls,run}=live(text('edited'),{clear:()=>({kind:'empty'})});
  expect(await run(draft,'edited',undefined,'Grok Build')).toBe('unverified');
  expect(calls).toEqual(['clear 1 end']);
});
// A box that scrolls, a full wrapped row and a slash command's argument hint are not read, and Send takes a draft back only from a box it reads.
it('replaceBox takes back out a paste that Grok Build draws as a box it does not read',async()=>{
  const {calls,run}=live({kind:'empty'},{insert:()=>({kind:'unknown'}),clear:()=>({kind:'empty'})});
  expect(await run('/model ','',undefined,'Grok Build')).toBe('unverified');
  expect(calls).toEqual(['insert /model ','clear 1 end']);
});
it('replaceBox gives Grok Build the whole text again when the composer adds to it',async()=>{
  const {calls,run}=live(text('hello'),{clear:()=>({kind:'empty'}),insert:value=>text(value)});
  expect(await run('hello there','hello',undefined,'Grok Build')).toBe('synced');
  expect(calls).toEqual(['clear 1 end','insert hello there']);
});
