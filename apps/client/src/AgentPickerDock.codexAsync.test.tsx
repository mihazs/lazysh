// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {publishComposerControl, publishDockSlot, useDocked, useDialogOpen} from './agentDialogAnswer';
import {mountPicker} from './test/mountPicker';
import {dialogScreen} from './test/agentDialogScreens';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';

const queue = dialogScreen('codex-0.175.0-async-queued');
const choice = dialogScreen('codex-0.175.0-async-choice');
const text = dialogScreen('codex-0.175.0-async-text');
const control = (answer: TerminalControl['answer'], asyncQuestions=true):TerminalControl => ({
  ready:true,busy:false,failed:false,asyncQuestions,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:vi.fn(async()=>undefined),
});
const dockSlot=(node:HTMLDivElement|null)=>{publishDockSlot('s',node??undefined);};
function HoldProbe(){const docked=useDocked('s'),open=useDialogOpen('s');return <><div ref={dockSlot}/><span>{open||docked?'Composer held':'Composer available'}</span></>;}
const button = (name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
afterEach(()=>{act(()=>publishComposerControl('s',undefined));cleanup();});

it('shows the pending queue without holding the composer, opens it once and answers the expanded choice and text',async()=>{
  const mounted=mountPicker(queue,{agent:'Codex'});
  render(<HoldProbe/>);
  const answers:DialogAnswer[]=[];
  const answer=async(body:DialogAnswer)=>{
    answers.push(body);
    if(body.kind==='open_async_question') mounted.screenOf.set(choice);
    else if(body.kind==='pick' && !body.enter) mounted.screenOf.set(choice.map(row=>row.replace('  › 1. Red','    1. Red').replace('    2. Green','  › 2. Green')));
    else if(body.kind==='pick' && body.enter) mounted.screenOf.set(answers.some(x=>x.kind==='type_async_question') ? ['› Ask Codex to do anything'] : text);
    else if(body.kind==='type_async_question') mounted.screenOf.set(text.map(row=>row.replace('Type your answer',body.text)));
    return true;
  };
  act(()=>publishComposerControl('s',control(answer)));
  expect(screen.getByText('Pending questions: 2')).toBeTruthy();
  expect(screen.getByText('Composer available')).toBeTruthy();
  await waitFor(()=>expect(button('Answer questions').disabled).toBe(false));
  fireEvent.click(button('Answer questions'));
  // The question and the composer-hold probe commit in separate React roots.
  await waitFor(()=>{
    expect(screen.getByText('Which color should we choose?')).toBeTruthy();
    expect(screen.getByText('Composer held')).toBeTruthy();
    expect(button('Green').disabled).toBe(false);
  });
  fireEvent.click(button('Green'));
  const input=await screen.findByRole('textbox',{name:'Your answer'});
  fireEvent.change(input,{target:{value:'Mosaic'}});
  await waitFor(()=>{
    expect(screen.getByText('Composer held')).toBeTruthy();
    expect(button('Submit answer').disabled).toBe(false);
  });
  fireEvent.click(button('Submit answer'));
  await waitFor(()=>expect(screen.getByText('Composer available')).toBeTruthy(), {timeout:3000});
  expect(answers.map(body=>body.kind)).toEqual(['open_async_question','pick','pick','type_async_question','pick']);
  expect(answers[0]).toEqual({kind:'open_async_question',seen:queue.slice(0,3)});
  expect(answers[3]).toMatchObject({kind:'type_async_question',text:'Mosaic'});
});

it('never opens a replaced queue or an unsupported backend',async()=>{
  const mounted=mountPicker(queue,{agent:'Codex'});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer,false)));
  expect(screen.queryByRole('button',{name:'Answer questions'})).toBeNull();
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Answer questions').disabled).toBe(false));
  mounted.guard.mockImplementation(async()=>{mounted.screenOf.set(['› different prompt']);return true;});
  fireEvent.click(button('Answer questions'));
  await waitFor(()=>expect(mounted.guard).toHaveBeenCalled());
  expect(answer).not.toHaveBeenCalled();
});

it('does not submit when the typed response differs from what the pane shows',async()=>{
  const mounted=mountPicker(text,{agent:'Codex'});
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question') mounted.screenOf.set(text.map(row=>row.replace('Type your answer','Different text')));
    return true;
  });
  act(()=>publishComposerControl('s',control(answer)));
  fireEvent.change(await screen.findByRole('textbox',{name:'Your answer'}),{target:{value:'Mosaic'}});
  await waitFor(()=>expect(button('Submit answer').disabled).toBe(false));
  fireEvent.click(button('Submit answer'));
  await screen.findByText('Different text');
  await waitFor(()=>expect(screen.getByText('The dialog is still open. Check the terminal.')).toBeTruthy(), {timeout:6000});
  expect(answer).toHaveBeenCalledTimes(1);
  expect(answer.mock.calls[0][0].kind).toBe('type_async_question');
});
