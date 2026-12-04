import {expect,it} from 'vitest';
import {mergePrompts,promptsOf,recall,rememberPrompt,step,type Recall} from './agentComposerHistory';

const none: Recall = {index: null, text: ''};

it('walks back through the prompts from an empty composer and forward again to an empty one',()=>{
  const history = ['first', 'second', 'third'];
  const a = recall(history, none, '', 'up')!;
  expect(a).toEqual({index: 2, text: 'third'});
  const b = recall(history, a, 'third', 'up')!;
  expect(b).toEqual({index: 1, text: 'second'});
  expect(recall(history, {index: 0, text: 'first'}, 'first', 'up')).toEqual({index: 0, text: 'first'});
  expect(recall(history, b, 'second', 'down')).toEqual({index: 2, text: 'third'});
  expect(recall(history, {index: 2, text: 'third'}, 'third', 'down')).toEqual({index: null, text: ''});
});

it('never replaces text the person typed or edited, and does nothing without history',()=>{
  expect(recall(['a'], none, 'typing', 'up')).toBeUndefined();
  expect(recall(['a'], {index: 0, text: 'a'}, 'a edited', 'up')).toBeUndefined();
  expect(recall(['a'], {index: 0, text: 'a'}, 'a edited', 'down')).toBeUndefined();
  expect(recall([], none, '', 'up')).toBeUndefined();
  expect(recall(['a'], none, '', 'down')).toBeUndefined();
});

it('remembers each prompt once, newest last, per conversation and bounded',()=>{
  rememberPrompt('one', 'x');rememberPrompt('one', 'y');rememberPrompt('one', 'x');
  expect(promptsOf('one')).toEqual(['y', 'x']);
  expect(promptsOf('two')).toEqual([]);
  for (let index = 0; index < 80; index++) rememberPrompt('long', `p${index}`);
  expect(promptsOf('long')).toHaveLength(50);
  expect(promptsOf('long').at(-1)).toBe('p79');
});

it('merges transcript and sent prompts oldest first, each once at its latest place, bounded',()=>{
  expect(mergePrompts(['a', 'b', 'c'], ['b', 'd', ''])).toEqual(['a', 'c', 'b', 'd']);
  const many = Array.from({length: 80}, (_, index) => `p${index}`);
  expect(mergePrompts(many, [])).toEqual(many.slice(-50));
});

it('stashes the typed text on the first step older and gives it back past the newest prompt',()=>{
  const history = ['one', 'two'];
  const a = step(history, none, 'typed', 'older')!;
  expect(a).toEqual({index: 1, text: 'two', stash: 'typed'});
  const b = step(history, a, 'two', 'older')!;
  expect(b).toEqual({index: 0, text: 'one', stash: 'typed'});
  expect(step(history, b, 'one', 'older')!.index).toBe(0);
  const c = step(history, b, 'one', 'newer')!;
  expect(c).toEqual({index: 1, text: 'two', stash: 'typed'});
  expect(step(history, c, 'two', 'newer')).toEqual({index: null, text: 'typed'});
  expect(step(history, none, 'typed', 'newer')).toBeUndefined();
  expect(step([], none, 'typed', 'older')).toBeUndefined();
});
