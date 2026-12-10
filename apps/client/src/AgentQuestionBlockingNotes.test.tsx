// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,renderHook} from '@testing-library/react';
import QuestionAnswers from './AgentQuestionAnswer';
import {mountPicker} from './test/mountPicker';
import {publishBlockingQuestionGuard,publishComposerControl,useBlockingQuestionAnswerer,publishQuestionCard} from './agentDialogAnswer';
import {dialogScreen,fakeTerminal} from './test/agentDialogScreens';
import {readCodexBlockingNotes} from './agentDialogLiftCodexBlocking';
import type {DialogAnswer,TerminalControl} from './ChatTerminalInput';

const capture=(name:string)=>dialogScreen('codex-0.175.0-blocking-'+name);
const choices=capture('choices'),empty=capture('empty');
const questions=[{question:'Which color should we choose?',multiple:false,options:[{label:'Red',description:'Choose red.'},{label:'Green',description:'Choose green.'}]}];
const idle=['› Ask Codex to do anything'];
const marked=(rows:string[],to:number)=>rows.map(row=>row.replace(/^ {2}[› ] (\d)\. /,(_,number:string)=>`  ${Number(number)===to?'›':' '} ${number}. `));
// The written capture differs from the empty one only by highlight and the literal note.
const written=marked(empty,3).map(row=>row.replace('Add notes','Violet'));
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const ready=(name:string)=>waitFor(()=>expect(button(name).disabled).toBe(false));
afterEach(()=>{act(()=>{for(const id of ['s','block']){publishComposerControl(id,undefined);publishBlockingQuestionGuard(id,undefined);publishQuestionCard(id,false);}});cleanup();});
function mount(rows:string[],reply:(body:DialogAnswer)=>string[]|undefined,blockingNotes=true,standalone=false){
  const terminal=standalone?mountPicker(rows,{agent:'Codex'}).screenOf:fakeTerminal(rows),sent:DialogAnswer[]=[];
  const answer=vi.fn(async(body:DialogAnswer)=>{sent.push(body);const next=reply(body);if(next)terminal.set(next);return true;});
  const control:TerminalControl={ready:true,busy:false,failed:false,blockingNotes,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:vi.fn(async()=>undefined)};
  act(()=>{publishComposerControl(standalone?'s':'block',control);if(standalone)publishBlockingQuestionGuard('s',async()=>true);});
  if(!standalone)render(<QuestionAnswers questions={questions} keys="codex" screen={terminal.terminal} dock="block" answerer={answer} blockingAnswerer={blockingNotes?answer:undefined}/>);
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
