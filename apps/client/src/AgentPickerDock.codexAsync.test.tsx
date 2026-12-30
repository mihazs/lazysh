// @vitest-environment jsdom
import {afterEach, expect, it, vi} from 'vitest';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {publishComposerControl, publishDockSlot, useDocked, useDialogOpen} from './agentDialogAnswer';
import {mountPicker} from './test/mountPicker';
import {dialogScreen} from './test/agentDialogScreens';
import {hostRead,hostScreen} from './agentHerdrAnswer';
import AgentPickerDock from './AgentPickerDock';
import type {DialogAnswer, TerminalControl} from './ChatTerminalInput';

const queue = dialogScreen('codex-0.175.0-async-queued');
const choice = dialogScreen('codex-0.175.0-async-choice');
const text = dialogScreen('codex-0.175.0-async-text');
const control = (answer: TerminalControl['answer'], asyncQuestions=true):TerminalControl => ({
  ready:true,busy:false,failed:false,asyncQuestions,advancedAsyncQuestions:asyncQuestions,send:vi.fn(),stop:vi.fn(),retry:vi.fn(),answer,cycleMode:vi.fn(async()=>undefined),
});
const dockSlot=(node:HTMLDivElement|null)=>{publishDockSlot('s',node??undefined);};
function HoldProbe(){const docked=useDocked('s'),open=useDialogOpen('s');return <><div ref={dockSlot}/><span>{open||docked?'Composer held':'Composer available'}</span></>;}
const button = (name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
async function submitTextAnswer(value: string) {
  fireEvent.change(await screen.findByRole('textbox',{name:'Your answer'}),{target:{value}});
  await waitFor(()=>expect(button('Submit answer').disabled).toBe(false));
  fireEvent.click(button('Submit answer'));
}
afterEach(()=>{act(()=>publishComposerControl('s',undefined));cleanup();});

it.each([
  {title:'retains a Codex answer draft during a failed host screen read and closes on verified output', rows:text, fieldName:'Your answer'},
  {title:'retains a Codex Other draft during consecutive failed host reads and closes on verified output',
    rows:dialogScreen('codex-0.175.0-async-other'), fieldName:'Custom answer'},
])('$title',async({rows,fieldName})=>{
  const read=vi.fn(async()=>hostRead(rows));
  const terminal=hostScreen(read,60_000);
  const answer=vi.fn(async()=>true);
  mountPicker([], {agent:'Codex',asyncOnly:true,terminal});
  render(<HoldProbe/>);
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:inspectOther}));
  const field=await screen.findByRole('textbox',{name:fieldName}) as HTMLInputElement;
  await waitFor(()=>expect(field.disabled).toBe(false));
  fireEvent.change(field,{target:{value:'Mosaic'}});

  for(let count=0;count<2;count++){
    read.mockRejectedValueOnce(new Error('fixture read failed'));
    await act(()=>terminal.readAgain());
    await waitFor(()=>expect(field).toHaveProperty('disabled',true));
    expect(screen.queryByRole('textbox',{name:fieldName})).toBe(field);
    expect(screen.getByRole('status').textContent).toBe('Waiting for a fresh view of this question.');
    expect(field.value).toBe('Mosaic');
    expect(screen.getByText('Composer held')).toBeTruthy();
    fireEvent.click(button('Submit answer'));
  }
  expect(answer).not.toHaveBeenCalled();

  await act(()=>terminal.readAgain());
  await waitFor(()=>expect(field.disabled).toBe(false));
  expect(field.value).toBe('Mosaic');
  read.mockResolvedValue(hostRead([])); // A closed pane stays closed, whoever reads it next.
  await act(()=>terminal.readAgain());
  await waitFor(()=>expect(screen.getByText('Composer available')).toBeTruthy());
  expect(screen.queryByRole('textbox',{name:fieldName})).toBeNull();
  expect(answer).not.toHaveBeenCalled();
});

it.each(['session','screen source'])('discards the cached Codex Other form when its %s changes',async changed=>{
  const read=vi.fn(async()=>hostRead(dialogScreen('codex-0.175.0-async-other')));
  const terminal=hostScreen(read,60_000);
  const guard=vi.fn(async()=>true);
  const picker=(sessionId:string,source=terminal)=><AgentPickerDock {...{sessionId,guard}} terminal={source} shown answerable asyncOnly agent="Codex"/>;
  const view=render(picker('s'));
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:inspectOther}));
  await screen.findByRole('textbox',{name:'Custom answer'});

  read.mockRejectedValue(new Error('fixture read failed'));
  await act(()=>terminal.readAgain());
  await screen.findByText('Waiting for a fresh view of this question.');
  view.rerender(changed==='session'?picker('next'):picker('s',hostScreen(read,60_000)));
  expect(screen.queryByRole('textbox',{name:'Custom answer'})).toBeNull();
  expect(answer).not.toHaveBeenCalled();
});

it('shows the pending queue without holding the composer, opens it once and answers the expanded choice and text',async()=>{
  const mounted=mountPicker(queue,{agent:'Codex',asyncOnly:true});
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
  await waitFor(()=>expect((input as HTMLInputElement).disabled).toBe(false));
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

it.each(['refused','unavailable'] as const)('allows explicit submit of echoed text after pane verification is %s',async failure=>{
  const mounted=mountPicker(text,{agent:'Codex',asyncOnly:true});
  render(<HoldProbe/>);
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question'){
      if(failure==='refused') mounted.guard.mockResolvedValueOnce(false);
      else mounted.guard.mockRejectedValueOnce(new Error('Owned pane snapshot unavailable'));
      mounted.screenOf.set(text.map(row=>row.replace('Type your answer',body.text)));
    }else if(body.kind==='pick' && body.enter) mounted.screenOf.set(['› Ask Codex to do anything']);
    return true;
  });
  act(()=>publishComposerControl('s',control(answer)));
  await submitTextAnswer('Mosaic');

  await screen.findByText('The answer was not confirmed. No automatic retry.',{}, {timeout:3000});
  expect(screen.getByText('Mosaic')).toBeTruthy();
  expect(screen.getByText('Composer held')).toBeTruthy();
  expect(answer.mock.calls.map(([body])=>body.kind)).toEqual(['type_async_question']);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  await waitFor(()=>expect(button('Submit answer').disabled).toBe(false));
  fireEvent.click(button('Submit answer'));
  await waitFor(()=>expect(screen.getByText('Composer available')).toBeTruthy());
  expect(answer.mock.calls.map(([body])=>body.kind)).toEqual(['type_async_question','pick']);
  expect(answer.mock.calls[1][0]).toMatchObject({kind:'pick',rows:0,enter:true});
});

it('never opens a replaced queue or an unsupported backend',async()=>{
  const mounted=mountPicker(queue,{agent:'Codex'});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer,false)));
  expect(button('Answer questions').disabled).toBe(true);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Answer questions').disabled).toBe(false));
  mounted.guard.mockImplementation(async()=>{mounted.screenOf.set(['› different prompt']);return true;});
  fireEvent.click(button('Answer questions'));
  await waitFor(()=>expect(mounted.guard).toHaveBeenCalled());
  expect(answer).not.toHaveBeenCalled();
});

it('opens a queue that is still counting down, whatever number it shows by the tap',async()=>{
  const counting=(left:string)=>queue.map(row=>row.replace('2 questions',`2 questions · ${left}`));
  const mounted=mountPicker(counting('17s'),{agent:'Codex'});
  const answer=vi.fn(async(_input:DialogAnswer)=>true);
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Answer questions').disabled).toBe(false));
  mounted.screenOf.set(counting('16s'));
  fireEvent.click(button('Answer questions'));
  await waitFor(()=>expect(answer).toHaveBeenCalledOnce());
  expect(answer.mock.calls[0][0]).toEqual({kind:'open_async_question',seen:queue.slice(0,3)});
});

it('keeps ordinary choices native when the running guard lacks advanced question actions',async()=>{
  mountPicker(choice,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',{...control(answer),advancedAsyncQuestions:false}));
  await waitFor(()=>expect(button('Green').disabled).toBe(false));
  expect((screen.getByRole('textbox',{name:'Custom answer'}) as HTMLInputElement).disabled).toBe(true);
  for(const name of ['Back to main prompt','Next question','Skip question'])expect(button(name).disabled).toBe(true);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  expect(answer).not.toHaveBeenCalled();
});

it.each([
  ['page','1 of 2','2 of 2'],
  ['other option','1. Red','1. Blue'],
])('does not submit a Codex choice after the %s changes during movement',async(_,before,after)=>{
  vi.useFakeTimers();
  try {
    const mounted=mountPicker(choice,{agent:'Codex',asyncOnly:true});
    const answer=vi.fn(async(body:DialogAnswer)=>{
      if(body.kind==='pick'&&!body.enter)mounted.screenOf.set(choice.map(row=>row
        .replace('  › 1. Red','    1. Red').replace('    2. Green','  › 2. Green').replace(before,after)));
      return true;
    });
    act(()=>publishComposerControl('s',control(answer)));
    await act(async()=>{await vi.advanceTimersByTimeAsync(400);});
    expect(button('Green').disabled).toBe(false);
    fireEvent.click(button('Green'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(3500);});
    expect(answer.mock.calls.map(([input])=>input)).toEqual([{kind:'pick',rows:1,enter:false,seen:choice.slice(0,-1)}]);
    await act(async()=>{await vi.advanceTimersByTimeAsync(400);});
    expect(button('Green').disabled).toBe(false);
    expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
    fireEvent.click(button('Green'));
    await act(async()=>{await vi.advanceTimersByTimeAsync(3500);});
    expect(answer.mock.calls[1]?.[0]).toMatchObject({kind:'pick',rows:0,enter:true});
    expect(answer).toHaveBeenCalledTimes(2);
  } finally {vi.useRealTimers();}
});

it('does not submit when the typed response differs from what the pane shows',async()=>{
  const mounted=mountPicker(text,{agent:'Codex'});
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question') mounted.screenOf.set(text.map(row=>row.replace('Type your answer','Different text')));
    return true;
  });
  act(()=>publishComposerControl('s',control(answer)));
  await submitTextAnswer('Mosaic');
  await screen.findByText('Different text');
  await waitFor(()=>expect(screen.getByText('The dialog is still open. Wait for a live update.')).toBeTruthy(), {timeout:6000});
  expect(answer).toHaveBeenCalledTimes(1);
  expect(answer.mock.calls[0][0].kind).toBe('type_async_question');
});

it('keeps a refused long answer in the field and says it must fit on one line',async()=>{
  mountPicker(text,{agent:'Codex'});
  const answer=vi.fn(async()=>false), long='a long answer '.repeat(10).trim();
  act(()=>publishComposerControl('s',control(answer)));
  await submitTextAnswer(long);
  expect(await screen.findByText('Nothing was submitted. A long answer must fit on one line of the agent’s pane: shorten it and try again.')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('textbox',{name:'Your answer'}).value).toBe(long);
  expect(answer).toHaveBeenCalledTimes(1);
});

it('keeps the recognized choice in the working-agent view before a guarded binding exists',async()=>{
  mountPicker(choice,{agent:'Codex',asyncOnly:true});
  expect(await screen.findByText('Which color should we choose?')).toBeTruthy();
  expect(button('Green').disabled).toBe(true);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Green').disabled).toBe(false));
  expect(answer).not.toHaveBeenCalled();
});

it('preserves the native text field and draft while a live question binding is busy',async()=>{
  mountPicker(text,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer)));
  const input=await screen.findByRole('textbox',{name:'Your answer'}) as HTMLInputElement;
  await waitFor(()=>expect(input.disabled).toBe(false));
  fireEvent.change(input,{target:{value:'Mosaic'}});
  act(()=>publishComposerControl('s',{...control(answer),busy:true}));
  expect(screen.getByRole('textbox',{name:'Your answer'})).toBe(input);
  expect(input.value).toBe('Mosaic');
  expect(input.disabled).toBe(true);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Submit answer').disabled).toBe(false));
  expect(input.value).toBe('Mosaic');
  expect(answer).not.toHaveBeenCalled();
});

it('starts the next Codex text question with a blank native answer',async()=>{
  const first=text.map(row=>row.replace('main prompt','main prompt   shift+← next question'));
  const next=text.map(row=>row.replace('What name should we use?','What size should we use?'));
  const {screenOf}=mountPicker(first,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>{screenOf.set(next);return true;});
  act(()=>publishComposerControl('s',control(answer)));
  const advance=button('Next question');
  await waitFor(()=>expect(advance.disabled).toBe(false));
  fireEvent.change(screen.getByRole('textbox',{name:'Your answer'}),{target:{value:'Mosaic'}});
  const wrapped=first.flatMap(row=>row.replace('   shift+← next question','\n  shift+← next question').split('\n'));
  act(()=>screenOf.set(wrapped));
  await waitFor(()=>expect(advance.disabled).toBe(true));
  await waitFor(()=>expect(advance.disabled).toBe(false));
  expect(screen.getByRole('textbox',{name:'Your answer'})).toHaveProperty('value','Mosaic');
  fireEvent.click(advance);

  await screen.findByText('What size should we use?');
  expect(screen.getByRole('textbox',{name:'Your answer'})).toHaveProperty('value','');
  expect(button('Submit answer').disabled).toBe(true);
  expect(answer).toHaveBeenCalledExactlyOnceWith({kind:'navigate_async_question',next:true,seen:expect.any(Array)});
});

it('reconnects the input binding in the question card without sending or retrying a draft',()=>{
  mountPicker(queue,{agent:'Codex'});
  const answer=vi.fn(async()=>true), rebind=vi.fn(),retry=vi.fn();
  act(()=>publishComposerControl('s',{...control(answer),ready:false,failed:true,rebind,retry}));
  expect(button('Answer questions').disabled).toBe(true);
  fireEvent.click(button('Reconnect question controls'));
  expect(rebind).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
  expect(answer).not.toHaveBeenCalled();
});

it('keeps an unrecognized async screen read-only instead of sending guessed input or directing the user away',()=>{
  mountPicker(choice.map(row=>row.replace('enter submit','unknown footer')),{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer)));
  expect(screen.getByText('The question is not recognized yet. Waiting for a live update.')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Red'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
  expect(answer).not.toHaveBeenCalled();
});

const inspectOther:NonNullable<TerminalControl['inspectAsyncOther']>=async seen=>{
  const value=seen.find(row=>row.startsWith('  › '))?.split('. ')[1];
  return value?{value:value==='Other'?'':value,atEnd:true}:undefined;
};
async function submitOther(answer:TerminalControl['answer'],inspect=inspectOther,text='Mosaic') {
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:inspect}));
  const field=await screen.findByRole('textbox',{name:'Custom answer'});
  await waitFor(()=>expect((field as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(field,{target:{value:text}});
  fireEvent.click(button('Submit answer'));
}

it.each(['Mosaic','café 日本'])('answers the native custom Other choice %s only after an exact echo',async(value)=>{
  const mounted=mountPicker(choice,{agent:'Codex',asyncOnly:true});
  const other=dialogScreen('codex-0.175.0-async-other');
  const echoed=dialogScreen('codex-0.175.0-async-other-typed').map(row=>row.replace('Mosaic',value));
  const sequence:DialogAnswer[]=[];
  const answer=async(body:DialogAnswer)=>{
    sequence.push(body);
    if(body.kind==='pick'&&!body.enter) mounted.screenOf.set(other);
    else if(body.kind==='type_async_question') mounted.screenOf.set(echoed);
    else if(body.kind==='edit_async_other'&&body.key==='submit') mounted.screenOf.set(text);
    return true;
  };
  await submitOther(answer,inspectOther,value);
  await screen.findByText('What name should we use?',{}, {timeout:4000});
  expect(sequence.map(input=>input.kind)).toEqual(['pick','type_async_question','edit_async_other']);
  expect(sequence[0]).toMatchObject({rows:2,enter:false});
  expect(sequence[1]).toMatchObject({text:value,seen:other.slice(0,-1)});
  expect(sequence[2]).toEqual({kind:'edit_async_other',key:'submit',seen:echoed.slice(0,-1)});
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('does not submit the custom choice when the echoed row differs or its question changes',async()=>{
  const other=dialogScreen('codex-0.175.0-async-other');
  const mounted=mountPicker(other,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question')mounted.screenOf.set(dialogScreen('codex-0.175.0-async-other-typed').map(row=>row.replace('Mosaic','Wrong')));
    return true;
  });
  await submitOther(answer);
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('The dialog changed'),{timeout:4000});
  expect(answer).toHaveBeenCalledTimes(1);
  expect(answer.mock.calls[0][0].kind).toBe('type_async_question');
});

it('navigates only actions advertised by the expanded live question and never switches views',async()=>{
  const mounted=mountPicker(choice,{agent:'Codex',asyncOnly:true});
  const next=dialogScreen('codex-0.175.0-async-next-unanswered');
  const sequence:DialogAnswer[]=[];
  const answer=async(body:DialogAnswer)=>{
    sequence.push(body);
    if(body.kind==='open_async_question')mounted.screenOf.set(choice);
    else if(body.kind==='navigate_async_question')mounted.screenOf.set(body.next?next:body.seen.some(row=>row.includes('prev question'))?choice:queue);
    else if(body.kind==='skip_async_question')mounted.screenOf.set(body.seen.some(row=>row.includes('Which color'))?text:['› Ask Codex to do anything']);
    return true;
  };
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Back to main prompt').disabled).toBe(false));
  fireEvent.click(button('Back to main prompt'));
  await screen.findByText('Pending questions: 2');
  await waitFor(()=>expect(button('Answer questions').disabled).toBe(false));
  fireEvent.click(button('Answer questions'));
  await waitFor(()=>expect(button('Next question').disabled).toBe(false));
  fireEvent.click(button('Next question'));
  await screen.findByText('What name should we use?');
  expect(screen.queryByRole('button',{name:'Next question'})).toBeNull();
  await waitFor(()=>expect(button('Previous question').disabled).toBe(false));
  fireEvent.click(button('Previous question'));
  await screen.findByText('Which color should we choose?');
  await waitFor(()=>expect(button('Skip question').disabled).toBe(false));
  fireEvent.click(button('Skip question'));
  await screen.findByText('What name should we use?');
  await waitFor(()=>expect(button('Skip question').disabled).toBe(false));
  fireEvent.click(button('Skip question'));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Skip question'})).toBeNull());
  expect(sequence).toEqual([
    {kind:'navigate_async_question',next:false,seen:expect.any(Array)},
    {kind:'open_async_question',seen:expect.any(Array)},
    {kind:'navigate_async_question',next:true,seen:expect.any(Array)},
    {kind:'navigate_async_question',next:false,seen:expect.any(Array)},
    {kind:'skip_async_question',seen:expect.any(Array)},
    {kind:'skip_async_question',seen:expect.any(Array)},
  ]);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('does not navigate an async question whose guarded readback changed',async()=>{
  const mounted=mountPicker(choice,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Back to main prompt').disabled).toBe(false));
  mounted.guard.mockImplementation(async()=>{mounted.screenOf.set(text);return true;});
  fireEvent.click(button('Back to main prompt'));
  await screen.findByText('What name should we use?');
  expect(answer).not.toHaveBeenCalled();
});

async function submitText(value='Mosaic'){
  const field=await screen.findByRole('textbox',{name:'Your answer'}) as HTMLInputElement;
  await waitFor(()=>expect(field.disabled).toBe(false));
  fireEvent.change(field,{target:{value}});
  fireEvent.click(button('Submit answer'));
  return field;
}

it('keeps a draft wrapped over several rows read-only with native skip and back',async()=>{
  const mounted=mountPicker(dialogScreen('codex-0.175.0-async-text-wrapped'),{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async(_body:DialogAnswer)=>{mounted.screenOf.set(['› Ask Codex to do anything']);return true;});
  act(()=>publishComposerControl('s',control(answer)));
  expect(await screen.findByText('What name should we use?')).toBeTruthy();
  expect(screen.getByText(/longer than one line/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button',{name:'Submit answer'})).toBeNull();
  expect(screen.queryByRole('button',{name:'Clear answer'})).toBeNull();
  expect(button('Back to main prompt')).toBeTruthy();
  await waitFor(()=>expect(button('Skip question').disabled).toBe(false));
  fireEvent.click(button('Skip question'));
  await waitFor(()=>expect(screen.queryByRole('button',{name:'Skip question'})).toBeNull());
  expect(answer).toHaveBeenCalledExactlyOnceWith({kind:'skip_async_question',seen:expect.any(Array)});
});

it('clears an existing exact text draft in place and accepts a replacement only after readback',async()=>{
  const draft=dialogScreen('codex-0.175.0-async-text-draft');
  const mounted=mountPicker(draft,{agent:'Codex',asyncOnly:true});
  const sequence:DialogAnswer[]=[];
  const answer=async(body:DialogAnswer)=>{
    sequence.push(body);
    if(body.kind==='clear_async_question')mounted.screenOf.set(text);
    else if(body.kind==='type_async_question')mounted.screenOf.set(text.map(row=>row.replace('Type your answer',body.text)));
    else if(body.kind==='pick'&&body.enter)mounted.screenOf.set(['› Ask Codex to do anything']);
    return true;
  };
  act(()=>publishComposerControl('s',control(answer)));
  expect(await screen.findByText('Lime')).toBeTruthy();
  await waitFor(()=>expect(button('Clear answer').disabled).toBe(false));
  fireEvent.click(button('Clear answer'));
  await submitText();
  await waitFor(()=>expect(sequence.map(input=>input.kind)).toEqual(['clear_async_question','type_async_question','pick']),{timeout:4000});
  await waitFor(()=>expect(screen.queryByText('What name should we use?')).toBeNull());
});

it('submits the existing visible draft without retyping or clearing it',async()=>{
  const draft=dialogScreen('codex-0.175.0-async-text-draft');
  const mounted=mountPicker(draft,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>{mounted.screenOf.set(['› Ask Codex to do anything']);return true;});
  act(()=>publishComposerControl('s',control(answer)));
  await waitFor(()=>expect(button('Submit answer').disabled).toBe(false));
  fireEvent.click(button('Submit answer'));
  await waitFor(()=>expect(answer).toHaveBeenCalledOnce());
  expect(answer).toHaveBeenCalledWith({kind:'pick',rows:0,enter:true,seen:draft.slice(0,-1)});
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('recovers native controls if an acknowledged text submit leaves the exact question open without replay',async()=>{
  const mounted=mountPicker(text,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question') mounted.screenOf.set(text.map(row=>row.replace('Type your answer',body.text)));
    return true;
  });
  act(()=>publishComposerControl('s',control(answer)));
  await submitText();
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('The dialog is still open'),{timeout:6500});
  expect(button('Clear answer').disabled).toBe(false);
  expect(button('Submit answer').disabled).toBe(false);
  expect(answer.mock.calls.map(([input])=>input.kind)).toEqual(['type_async_question','pick']);
},9000);

it.each([false,true])('submits a verified literal free-text answer already typed=%s without replaying input',async(alreadyTyped)=>{
  const literal='Type your answer';
  const mounted=mountPicker(text,{agent:'Codex',asyncOnly:true});
  let editor=alreadyTyped?literal:'';
  const inspect=vi.fn(async()=>({value:editor,atEnd:true}));
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question')editor=body.text;
    if(body.kind==='edit_async_other'&&body.key==='submit')mounted.screenOf.set(['› Ask Codex to do anything']);
    return true;
  });
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:inspect}));
  await submitText(literal);
  await waitFor(()=>expect(answer.mock.calls.map(([input])=>input.kind)).toEqual(alreadyTyped?['edit_async_other']:['type_async_question','edit_async_other']),{timeout:4000});
  await waitFor(()=>expect(screen.queryByText('What name should we use?')).toBeNull());
  expect(inspect.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it.each(['faint','changed page'] as const)('refuses Enter after literal typing when editor proof is %s',async(failure)=>{
  const mounted=mountPicker(text,{agent:'Codex',asyncOnly:true});
  const literal='Type your answer';
  let typed=false;
  const inspect=vi.fn(async()=>{
    if(!typed || failure==='faint')return {value:'',atEnd:true};
    mounted.screenOf.set(dialogScreen('codex-0.175.0-async-next-unanswered'));
    return {value:literal,atEnd:true};
  });
  const answer=vi.fn(async(_input:DialogAnswer)=>{typed=true;return true;});
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:inspect}));
  await submitText(literal);
  if(failure==='faint')await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy(),{timeout:6500});
  else await screen.findByText('2 of 2',undefined,{timeout:4000});
  expect(answer.mock.calls.map(([input])=>input.kind)).toEqual(['type_async_question']);
},9000);

it('retains a literal free-text answer natively when the host has no editor proof',async()=>{
  mountPicker(text,{agent:'Codex',asyncOnly:true});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer)));
  const field=await submitText('Type your answer');
  await waitFor(()=>expect(screen.getByRole('alert')).toBeTruthy());
  expect(answer).not.toHaveBeenCalled();
  expect(field).toHaveProperty('value','Type your answer');
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('never treats an unverified edited final Other row as an ordinary selectable option',async()=>{
  mountPicker(dialogScreen('codex-0.175.0-async-other-typed'),{agent:'Codex'});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',control(answer)));
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,500));});
  expect(screen.getByText('Mosaic')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Mosaic'})).toBeNull();expect(answer).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it.each(['clear','submit'] as const)('uses only the verified edited Other keys to %s after reaching the exact end',async key=>{
  const edited=dialogScreen('codex-0.175.0-async-other-typed'),blank=dialogScreen('codex-0.175.0-async-other');
  const mounted=mountPicker(edited,{agent:'Codex'});
  let atEnd=false;
  const inspect=vi.fn(async(seen:readonly string[])=>seen.some(row=>row.includes('› 3. Other'))?{value:'',atEnd:true}:{value:'Mosaic',atEnd});
  const answers:DialogAnswer[]=[];
  const answer=async(body:DialogAnswer)=>{
    answers.push(body);
    if(body.kind==='edit_async_other'){
      if(body.key==='end')atEnd=true;
      else mounted.screenOf.set(body.key==='clear'?blank:text);
    }
    return true;
  };
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:inspect}));
  const action=key==='clear'?'Clear answer':'Submit answer';
  await waitFor(()=>expect(button(action).disabled).toBe(false));
  fireEvent.click(button(action));
  await waitFor(()=>expect(answers).toHaveLength(2));
  expect(answers).toEqual([{kind:'edit_async_other',key:'end',seen:expect.any(Array)},{kind:'edit_async_other',key,seen:expect.any(Array)}]);
  await screen.findByRole('textbox',{name:key==='clear'?'Custom answer':'Your answer'});
  expect(screen.queryByRole('button',{name:'Show terminal'})).toBeNull();
});

it('does not clear an edited Other whose caret or value cannot be verified after End',async()=>{
  mountPicker(dialogScreen('codex-0.175.0-async-other-typed'),{agent:'Codex'});
  let moved=false;
  const answer=vi.fn(async()=>{moved=true;return true;});
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:async()=>moved?undefined:{value:'Mosaic',atEnd:false}}));
  await waitFor(()=>expect(button('Clear answer').disabled).toBe(false));fireEvent.click(button('Clear answer'));
  await screen.findByRole('alert');
  expect(answer).toHaveBeenCalledExactlyOnceWith({kind:'edit_async_other',key:'end',seen:expect.any(Array)});
});

it('submits literal Other only after its native style proof changes from empty to edited',async()=>{
  const other=dialogScreen('codex-0.175.0-async-other'),mounted=mountPicker(other,{agent:'Codex'});
  let typed=false;
  const answer=vi.fn(async(body:DialogAnswer)=>{
    if(body.kind==='type_async_question')typed=true;
    if(body.kind==='edit_async_other'&&body.key==='submit')mounted.screenOf.set(text);
    return true;
  });
  await submitOther(answer,async()=>({value:typed?'Other':'',atEnd:true}),'Other');
  await screen.findByText('What name should we use?',{}, {timeout:4000});
  expect(answer.mock.calls.map(([input])=>input)).toEqual([
    {kind:'type_async_question',text:'Other',seen:expect.any(Array)},
    {kind:'edit_async_other',key:'submit',seen:expect.any(Array)},
  ]);
});
it('shows an existing literal Other as edited and never types into it at the beginning',async()=>{
  const other=dialogScreen('codex-0.175.0-async-other');
  mountPicker(other,{agent:'Codex'});
  const answer=vi.fn(async()=>true);
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:async()=>({value:'Other',atEnd:false})}));
  await waitFor(()=>expect(button('Clear answer').disabled).toBe(false));
  expect(screen.queryByRole('textbox',{name:'Custom answer'})).toBeNull();
  expect(answer).not.toHaveBeenCalled();
});

it('rechecks after End even when an existing answer first appears to be at its visible end',async()=>{
  mountPicker(dialogScreen('codex-0.175.0-async-other-typed'),{agent:'Codex'});
  let moved=false;
  const answer=vi.fn(async()=>{moved=true;return true;});
  act(()=>publishComposerControl('s',{...control(answer),inspectAsyncOther:async()=>moved?undefined:{value:'Mosaic',atEnd:true}}));
  await waitFor(()=>expect(button('Submit answer').disabled).toBe(false));fireEvent.click(button('Submit answer'));
  await screen.findByRole('alert');
  expect(answer).toHaveBeenCalledExactlyOnceWith({kind:'edit_async_other',key:'end',seen:expect.any(Array)});
});
