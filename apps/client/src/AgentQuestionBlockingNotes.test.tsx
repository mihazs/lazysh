// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,renderHook} from '@testing-library/react';
import QuestionAnswers from './AgentQuestionAnswer';
import {mountPicker} from './test/mountPicker';
import {publishBlockingQuestionGuard,publishComposerControl,useBlockingQuestionAnswerer,publishQuestionCard} from './agentDialogAnswer';
import {dialogScreen,fakeTerminal} from './test/agentDialogScreens';
import {readCodexBlockingNotes} from './agentDialogLiftCodexBlocking';
import {blockingPage as multiPage,blockingPageNotes as pageNotes,blockingConfirmation as review,markBlockingOption as marked} from './test/codexBlockingScreens';
import type {DialogAnswer,TerminalControl} from './ChatTerminalInput';

const capture=(name:string)=>dialogScreen('codex-0.175.0-blocking-'+name);
const choices=capture('choices'),empty=capture('empty');
const questions=[{question:'Which color should we choose?',multiple:false,options:[{label:'Red',description:'Choose red.'},{label:'Green',description:'Choose green.'}]}];
const idle=['› Ask Codex to do anything'];
// The written capture differs from the empty one only by highlight and the literal note.
const written=marked(empty,3).map(row=>row.replace('Add notes','Violet'));
const multiRecords=[...questions,{question:'Which fruit should we choose?',multiple:false,options:[{label:'Apple',description:'Choose apple.'},{label:'Pear',description:'Choose pear.'}]}];
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const ready=(name:string)=>waitFor(()=>expect(button(name).disabled).toBe(false));
afterEach(()=>{act(()=>{for(const id of ['s','block']){publishComposerControl(id,undefined);publishBlockingQuestionGuard(id,undefined);publishQuestionCard(id,false);}});cleanup();});
function mount(rows:string[],reply:(body:DialogAnswer)=>string[]|undefined,blockingNotes=true,standalone=false,records=questions,blockingPages=blockingNotes){
  const terminal=standalone?mountPicker(rows,{agent:'Codex'}).screenOf:fakeTerminal(rows),sent:DialogAnswer[]=[];
  const answer=vi.fn(async(body:DialogAnswer)=>{sent.push(body);const next=reply(body);if(next)terminal.set(next);return true;});
  const control:TerminalControl={ready:true,busy:false,failed:false,blockingNotes,blockingPages,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:vi.fn(async()=>undefined)};
  act(()=>{publishComposerControl(standalone?'s':'block',control);if(standalone)publishBlockingQuestionGuard('s',async()=>true);});
  if(!standalone)render(<QuestionAnswers questions={records} keys="codex" screen={terminal.terminal} dock="block" answerer={answer} blockingAnswerer={blockingNotes?answer:undefined}/>);
  return {terminal,sent};
}
it('keeps the working-session blocking guard closed to generic keys and refuses a replaced report',async()=>{
  const answer=vi.fn(async()=>true),guard=vi.fn(async()=>false);
  act(()=>{publishComposerControl('block',{ready:true,busy:false,failed:false,blockingNotes:true,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:vi.fn(async()=>undefined)});publishBlockingQuestionGuard('block',guard);});
  const {result}=renderHook(()=>useBlockingQuestionAnswerer('block'));
  expect(await result.current!({kind:'select',option:1,of:2})).toBe(false);expect(guard).not.toHaveBeenCalled();
  const action={kind:'toggle_blocking_notes' as const,seen:readCodexBlockingNotes(choices)!.rows};
  expect(await result.current!(action)).toBe(false);expect(answer).not.toHaveBeenCalled();
  guard.mockResolvedValue(true);expect(await result.current!(action)).toBe(true);expect(answer).toHaveBeenCalledExactlyOnceWith(action);
});
it('recognizes the captured full narrow option and notes blocks, refuses changed/wrapped notes',()=>{
  expect(readCodexBlockingNotes(choices)?.dialog.options.map(option=>option.label)).toEqual(['Red','Green','None of the above']);
  expect(readCodexBlockingNotes(empty)).toMatchObject({notes:true,value:undefined});
  expect(readCodexBlockingNotes(written)).toMatchObject({notes:true,value:'Violet'});
  const blank=(rows:string[])=>rows.map(row=>/^ {2}─+$/.test(row)?'':row);
  expect(readCodexBlockingNotes(blank(empty))).toMatchObject({notes:true,value:undefined});
  expect(readCodexBlockingNotes(blank(written))).toMatchObject({notes:true,value:'Violet'});
  expect(readCodexBlockingNotes(blank(written).flatMap(row=>row.includes('Violet')?[row,'  wrap']:row))).toBeUndefined();
  for(const bad of [written.map(row=>row.replace('Violet','Violet\n  wrap')),written.map(row=>row.replace('tab or esc','random')), [...choices,...choices],written.map(row=>row.replace('None of the above','Unknown choice'))])expect(readCodexBlockingNotes(bad)).toBeUndefined();
});
it.each([['Green',2,'Your notes','Mosaic',false],['None of the above',3,'Custom answer','Violet',false],['None of the above',3,'Custom answer','Violet',true]] as const)('answers %s with a native note read back before Enter (standalone=%s)',async(label,to,fieldName,text,standalone)=>{
  const {sent}=mount(choices,body=>{
    if(body.kind==='pick_blocking_question'&&!body.enter)return marked(choices,to);
    if(body.kind==='toggle_blocking_notes')return marked(empty,to);
    if(body.kind==='type_blocking_notes')return marked(written,to).map(row=>row.replace('Violet',body.text));
    if(body.kind==='pick_blocking_question'&&body.enter)return idle;
  },true,standalone);
  await ready('Add notes or custom answer');fireEvent.click(button('Add notes or custom answer'));
  expect(sent).toEqual([]);fireEvent.click(button(label));
  const field=await screen.findByRole('textbox',{name:fieldName}) as HTMLInputElement;
  await waitFor(()=>expect(field.disabled).toBe(false));fireEvent.change(field,{target:{value:text}});fireEvent.click(button('Submit answer'));
  await waitFor(()=>expect(sent.map(body=>body.kind)).toEqual(['pick_blocking_question','toggle_blocking_notes','type_blocking_notes','pick_blocking_question']));
  expect(sent[0]).toMatchObject({rows:to-1,enter:false});expect(sent[2]).toMatchObject({text});
  expect(sent[3]).toEqual({kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining([`  › ${text}`])});
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});
it('keeps an acknowledged note docked until a delayed positive ordinary editor, not a same or unreadable screen',async()=>{
  const {terminal,sent}=mount(written,()=>undefined);
  await ready('Submit answer');fireEvent.click(button('Submit answer'));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('The dialog is still open'),{timeout:5000});
  expect(button('Submit answer').disabled).toBe(false);
  act(()=>terminal.set(['unrecognized redraw']));
  await waitFor(()=>expect(screen.getByText('The question is not recognized yet. Waiting for a live update.')).toBeTruthy());
  expect(button('Submit answer').disabled).toBe(true);
  expect(screen.queryByText('Answer submitted. Waiting for the agent to record it.')).toBeNull();
  act(()=>terminal.set(dialogScreen('codex-input-empty')));
  await screen.findByText('Answer submitted. Waiting for the agent to record it.');
  expect(screen.queryByRole('button',{name:'Submit answer'})).toBeNull();
  // A late redraw of the old page cannot turn the inline receipt into another input target.
  act(()=>terminal.set(written));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,250));});
  expect(screen.queryByRole('button',{name:'Submit answer'})).toBeNull();
  expect(sent).toEqual([{kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  › Violet'])}]);
},10000);

it('does not press Enter when the native note did not echo exactly',async()=>{
  const {sent}=mount(empty,body=>body.kind==='type_blocking_notes'?marked(written,2).map(row=>row.replace('Violet','Wrong')):undefined);
  const field=await screen.findByRole('textbox',{name:'Your notes'}) as HTMLInputElement;
  await waitFor(()=>expect(field.disabled).toBe(false));fireEvent.change(field,{target:{value:'Mosaic'}});fireEvent.click(button('Submit answer'));
  await screen.findByRole('alert',{}, {timeout:6000});expect(sent).toHaveLength(1);expect(sent[0].kind).toBe('type_blocking_notes');
});
it('clears the existing note through Tab and retains native choices',async()=>{
  const {sent}=mount(written,body=>body.kind==='toggle_blocking_notes'?marked(choices,3):undefined);
  await ready('Clear notes');fireEvent.click(button('Clear notes'));
  await ready('Add notes or custom answer');expect(sent).toEqual([{kind:'toggle_blocking_notes',seen:expect.any(Array)}]);
});
it('does not send choice digits or unsupported notes actions while an old backend shows a notes editor',async()=>{
  const {sent}=mount(empty,()=>undefined,false);
  const field=await screen.findByRole('textbox',{name:'Your notes'}) as HTMLInputElement;
  expect(field.disabled).toBe(true);expect(button('Red').disabled).toBe(true);expect(button('Clear notes').disabled).toBe(true);
  fireEvent.click(button('Red'));expect(sent).toEqual([]);expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('leaves the exact live blocking question to a recorded native card when one owns it',async()=>{
  act(()=>publishQuestionCard('s',true));
  mount(choices,()=>undefined,true,true);
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,500));});
  expect(screen.queryByRole('button',{name:'Add notes or custom answer'})).toBeNull();
});

it('recognizes the captured multi-page navigation, stored note and incomplete-answer confirmation',()=>{
  const first=multiPage(1,2),last=multiPage(2,0),stored=pageNotes(marked(last,3),'Violet',true);
  expect(readCodexBlockingNotes(first)).toMatchObject({page:{number:1,total:2,unanswered:2},navigable:true,submitAll:false});
  expect(readCodexBlockingNotes(stored)).toMatchObject({page:{number:2,total:2,unanswered:0},notes:true,stored:true,navigable:true,submitAll:true,value:'Violet'});
  expect(readCodexBlockingNotes(stored)?.rows.at(-1)).toBe('  ←/→ to navigate questions');
  expect(readCodexBlockingNotes(review)).toMatchObject({confirmation:1,notes:false,dialog:{title:'Submit with unanswered questions?',highlighted:0}});
  expect(readCodexBlockingNotes(first.map(row=>row.replace('1/2','3/2')))).toBeUndefined();
  expect(readCodexBlockingNotes(review.map(row=>row.replace('Submit with 1','Submit with 2')))).toBeUndefined();
});

it.each([true,false])('navigates and answers the exact two pages with native notes (unrecorded=%s)',async standalone=>{
  const first=multiPage(1,2),second=multiPage(2,1);
  let current=first;
  const {sent}=mount(first,body=>{
    if(body.kind==='navigate_blocking_question')current=body.next?multiPage(2,2):first;
    else if(body.kind==='pick_blocking_question'&&!body.enter)current=marked(current,readCodexBlockingNotes(current)!.dialog.highlighted+1+body.rows);
    else if(body.kind==='toggle_blocking_notes')current=pageNotes(current,'Add notes');
    else if(body.kind==='type_blocking_notes')current=current.map(row=>row.replace('Add notes',body.text));
    else if(body.kind==='pick_blocking_question'&&body.enter)current=readCodexBlockingNotes(current)?.page?.number===1?second:idle;
    return current;
  },true,standalone,multiRecords);
  await ready('Next question');fireEvent.click(button('Next question'));
  await ready('Previous question');fireEvent.click(button('Previous question'));
  await ready('Add notes or custom answer');fireEvent.click(button('Add notes or custom answer'));fireEvent.click(button('Green'));
  const field=await screen.findByRole('textbox',{name:'Your notes'}) as HTMLInputElement;
  await waitFor(()=>expect(field.disabled).toBe(false));fireEvent.change(field,{target:{value:'Mosaic'}});fireEvent.click(button('Submit answer'));
  await ready('Add notes or custom answer');expect(screen.getByRole('heading',{name:'Which fruit should we choose?'})).toBeTruthy();
  fireEvent.click(button('Add notes or custom answer'));fireEvent.click(button('None of the above'));
  const custom=await screen.findByRole('textbox',{name:'Custom answer'}) as HTMLInputElement;
  await waitFor(()=>expect(custom.disabled).toBe(false));fireEvent.change(custom,{target:{value:'Violet'}});fireEvent.click(button('Submit answers'));
  await waitFor(()=>expect(sent).toHaveLength(10));
  expect(sent.map(body=>body.kind)).toEqual(['navigate_blocking_question','navigate_blocking_question',...Array(2).fill(['pick_blocking_question','toggle_blocking_notes','type_blocking_notes','pick_blocking_question']).flat()]);
  expect(sent[5]).toMatchObject({kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  › Mosaic'])});
  expect(sent[9]).toMatchObject({kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  › Violet'])});
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it.each([['Go back',true],['Proceed',false]] as const)('requires an explicit native %s on the separate unanswered-question confirmation',async(decision,standalone)=>{
  const last=multiPage(2,2),first=multiPage(1,1);
  let current=last;
  const {sent}=mount(last,body=>{
    if(body.kind==='pick_blocking_question'&&body.enter){current=current===last?review:decision==='Proceed'?idle:first;}
    else if(body.kind==='pick_blocking_question')current=marked(review,2);
    return current;
  },true,standalone,multiRecords);
  await ready('Apple');fireEvent.click(button('Apple'));
  await ready(decision);expect(sent).toHaveLength(1); // Showing the review never submits it.
  fireEvent.click(button(decision));await waitFor(()=>expect(sent).toHaveLength(decision==='Proceed'?2:3));
  expect(sent.at(-1)).toMatchObject({kind:'pick_blocking_question',rows:0,enter:true,seen:expect.arrayContaining(['  Submit with unanswered questions?'])});
});

it.each(['Submit answers','Clear notes'])('focuses a stored note before %s, never presses Enter on the stored state',async action=>{
  const last=marked(multiPage(2,0),3),stored=pageNotes(last,'Violet',true),editing=pageNotes(last,'Violet');
  let current=stored;
  const {sent}=mount(stored,body=>{
    if(body.kind==='toggle_blocking_notes')current=current===stored?editing:marked(multiPage(2,1),3);
    if(body.kind==='pick_blocking_question')current=idle;
    return current;
  },true,true,multiRecords);
  await ready(action);fireEvent.click(button(action));
  await waitFor(()=>expect(sent).toHaveLength(2));
  expect(sent[0]).toMatchObject({kind:'toggle_blocking_notes',seen:expect.arrayContaining(['  ←/→ to navigate questions'])});
  expect(sent[1]).toMatchObject({kind:action==='Submit answers'?'pick_blocking_question':'toggle_blocking_notes',seen:expect.not.arrayContaining(['  ←/→ to navigate questions'])});
  if(action==='Clear notes')expect(sent.every(body=>body.kind==='toggle_blocking_notes')).toBe(true);
});

it('shows an old single-question guard the multi-page controls read-only without a specialized write',async()=>{
  const {sent}=mount(pageNotes(marked(multiPage(2,1),3),'Add notes'),()=>undefined,true,true,multiRecords,false);
  expect(button('Clear notes').disabled).toBe(true);
  expect((screen.getByRole('textbox',{name:'Custom answer'}) as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(button('Clear notes'));expect(sent).toEqual([]);
});
