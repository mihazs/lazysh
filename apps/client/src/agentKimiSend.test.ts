import {describe, expect, it} from 'vitest';
import {readKimiBox} from './agentDialogLiftKimi';
import {sendKimiDraft} from './agentKimiSend';
import {dialogScreen} from './test/agentDialogScreens';

const prompt = 'list the files of the project and then explain what the config loader does with them\n\n  see https://example.test/a/very/long/path/that/does/not/fit/on/one/row/of/a/narrow/pane/at/all';
/** A box 30 columns wide inside its borders, as Kimi Code draws one, its rows already wrapped. */
const box = (...rows: string[]) => [`╭${'─'.repeat(30)}╮`, ...rows.map((row, index) => `│ ${index ? ' ' : '>'} ${row.padEnd(26)} │`), `╰${'─'.repeat(30)}╯`, ' mock-model  /tmp/proj'];

describe('readKimiBox', () => {
  it('reads the prompt a rewind put back from the recorded narrow pane', () => {
    expect(readKimiBox(dialogScreen('kimi-code-2.6.3-draft-narrow'))?.text).toBe(prompt);
    expect(readKimiBox(dialogScreen('kimi-code-2.6.3-idle'))?.text).toBe('');
  });
  it('does not guess a folded paste, a scrolled box or shell mode', () => {
    expect(readKimiBox(box('[paste #1 +11 lines]'))?.text).toBeUndefined();
    expect(readKimiBox(box('[paste #2 1001 chars]'))?.text).toBeUndefined();
    expect(readKimiBox([`╭${'─'.repeat(8)} ↑ 3 more ${'─'.repeat(12)}╮`, ...box('line 9').slice(1)])).toBeUndefined();
    expect(readKimiBox([`╭ ! shell mode ${'─'.repeat(15)}╮`, '│ ! ls                         │', ...box('').slice(2)])).toBeUndefined();
  });
});

describe('sendKimiDraft', () => {
  /** A stand-in box that takes the guarded keys, and `drop` the kinds it swallows. */
  const run = async (from: string, draft: string, {holds = from, drop = ''} = {}) => {
    let text = holds;
    const keys: unknown[] = [];
    const outcome = await sendKimiDraft({pause: async () => {}, read: async () => box(...text.split('\n')), answer: async input => {
      keys.push(input);
      if (input.kind !== drop) text = input.kind === 'insert' ? input.text : '';
      return true;
    }}, from, draft);
    return {outcome, keys};
  };
  it('presses only Enter, on the box it read, for an unedited draft', async () => {
    expect(await run('Say echo', 'Say echo')).toEqual({outcome: 'sent', keys: [{kind: 'pick', rows: 0, enter: true, seen: box('Say echo').slice(0, 3)}]});
  });
  it('replaces an edited draft, reads it back and then presses Enter', async () => {
    const {outcome, keys} = await run('Say echo', 'Say bravo\nplease');
    expect(outcome).toBe('sent');
    expect(keys).toEqual([{kind: 'clear_input', lines: 1, end: true, paste: true}, {kind: 'insert', text: 'Say bravo\nplease'},
      {kind: 'pick', rows: 0, enter: true, seen: box('Say bravo', 'please').slice(0, 4)}]);
  });
  it('presses no Enter while the box does not read back as the draft', async () => {
    const {outcome, keys} = await run('Say echo', 'Say bravo', {drop: 'insert'});
    expect([outcome, keys.length]).toEqual(['screen', 2]);
  });
  it('writes nothing over text typed in the terminal', async () => {
    expect(await run('Say echo', 'Say bravo', {holds: 'typed there'})).toEqual({outcome: 'changed', keys: []});
  });
  it('leaves a shell command and a draft Kimi Code would fold to the terminal', async () => {
    for (const draft of ['!rm -rf build', 'x'.repeat(1001), 'line\n'.repeat(11)])
      expect(await run('Say echo', draft)).toEqual({outcome: 'terminal', keys: []});
  });
});
