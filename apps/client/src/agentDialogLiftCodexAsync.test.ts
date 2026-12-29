import {expect, it} from 'vitest';
import {dialogScreen, onTmux} from './test/agentDialogScreens';
import {liftCodexDialog} from './agentDialogLiftCodex';
import {readCodexAsyncScreen} from './agentDialogLiftCodexAsync';

const queue = dialogScreen('codex-0.175.0-async-queued');
const choice = dialogScreen('codex-0.175.0-async-choice');
const text = dialogScreen('codex-0.175.0-async-text');

it('recognizes the real 0.175 queue and the two distinct expanded screens', () => {
  expect(readCodexAsyncScreen(queue)).toMatchObject({kind:'queue', count:2, rows:queue.slice(0,3)});
  expect(liftCodexDialog(queue)).toEqual({kind:'unliftable'});
  expect(liftCodexDialog(onTmux(choice))).toMatchObject({kind:'dialog', dialog:{
    title:'Which color should we choose?', body:['1 of 2'], asyncQuestion:true, highlighted:0, noCancel:true,
    options:[{label:'Red'},{label:'Green'},{label:'Other'}], rows:choice.filter((_,i)=>i<choice.length-1),
  }});
  expect(readCodexAsyncScreen(onTmux(text))).toMatchObject({kind:'text', title:'What name should we use?'});
});

it('recognizes only the exact observed queue/key and fails closed for changed or ambiguous screens', () => {
  for(const rows of [
    queue.map(row=>row.replace('shift+←','←')),
    queue.map(row=>row.replace('2 questions','1 questions')),
    [...queue,...queue],
    choice.map(row=>row.replace('enter submit','enter select')),
    choice.map(row=>row.replace('    2. Green','  › 2. Green')),
  ]) expect(readCodexAsyncScreen(rows)?.kind).toBe('unknown');
  expect(readCodexAsyncScreen(text.map(row=>row.replace('Type your answer','Existing typed answer')))).toMatchObject({kind:'text',value:'Existing typed answer'});
  expect(readCodexAsyncScreen(dialogScreen('codex-question'))).toBeUndefined();
});

it('reads the queue while a new question counts down, without the number that changes every second', () => {
  // The row Codex 0.180.0 draws from about 10 to 30 seconds after it asks.
  const counting=(suffix:string)=>readCodexAsyncScreen(queue.map(row=>row.replace('2 questions',`2 questions${suffix}`)));
  for(const suffix of [' · 20s',' · 1s'])expect(counting(suffix)).toEqual(readCodexAsyncScreen(queue));
  for(const suffix of [' · 20',' · soon',' 20s'])expect(counting(suffix)?.kind).toBe('unknown');
});
