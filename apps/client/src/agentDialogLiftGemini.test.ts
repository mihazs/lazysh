import {describe, expect, it} from 'vitest';
import {keysFor, readDialog} from './agentDialogModel';
import {dialogScreen} from './test/agentDialogScreens';

const read = (name: string, edit: (rows: readonly string[]) => readonly string[] = rows => rows) => readDialog('Gemini CLI', edit(dialogScreen(`gemini-0.72.0-${name}`)));

describe('Gemini CLI rewind', () => {
  it('lists the prompts with what each turn changed, and moves to one with arrows', () => {
    const list = read('rewind')!;
    expect(list.options.map(option => [option.label, option.detail]).slice(1)).toEqual([
      ['say hello', 'No files have been changed'], ['please add a file called notes', '1 file changed +1'],
      ['what is in it', 'No files have been changed'], ['Stay at current position', 'Cancel rewind and stay here']]);
    expect(keysFor(list, 3)).toEqual(['Down', 'Enter']);
    expect(list.cancel).toBe(true);
  });
  it('asks a second tap for every choice that reverts code', () => {
    expect(read('rewind-confirm')!.options.map(option => option.danger)).toEqual(['caution', 'none', 'caution', 'none']);
    expect(read('rewind-confirm-no-code')!.options.map(option => option.label)).toEqual(['Rewind conversation', 'Do nothing (esc)']);
  });
  it('keeps the confirmation the same dialog while its age changes', () => {
    expect(read('rewind-confirm', rows => rows.map(row => row.replace('just now', '1m ago  ')))!.signature).toBe(read('rewind-confirm')!.signature);
  });
  it('reads no options from a page it does not know, and nothing once the composer is back', () => {
    expect(read('rewind', rows => rows.map(row => row.replace('1 file changed +1', '                 ')))!.kind).toBe('unknown');
    expect(read('rewind-confirm', rows => rows.map(row => row.replace('4. Do nothing (esc)', '4. Something else   ')))!.kind).toBe('unknown');
    expect(read('rewind', rows => [...rows, ' *   Type your message or @path/to/file'])).toBeUndefined();
  });
});
