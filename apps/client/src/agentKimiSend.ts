import {readKimiBox} from './agentDialogLiftKimi';
import type {DialogAnswer} from './ChatTerminalInput';

export type KimiSend = 'sent' | 'changed' | 'terminal' | 'refused' | 'screen';
/** The box wraps its rows, so what it holds is compared without spaces and line breaks. */
const squash = (text: string) => text.replace(/\s+/g, '');

/** Send `draft` from Kimi Code's input box, which holds `from`: an edited draft replaces it (guarded Ctrl+U, then one paste, read back), and Enter is
 * pressed only while the pane shows that box. Kimi Code reads a leading `!` as a shell command and folds a long paste into a token that cannot be read
 * back (over 10 lines or 1000 characters), so neither is written. */
export async function sendKimiDraft({read, answer, pause = ms => new Promise(resolve => setTimeout(resolve, ms))}: Readonly<{
  read: () => Promise<readonly string[]>; answer: (answer: DialogAnswer) => Promise<boolean>; pause?: (ms: number) => Promise<void>;
}>, from: string, draft: string): Promise<KimiSend> {
  if (draft.startsWith('!') || draft.length > 1000 || draft.split('\n').length > 10) return 'terminal';
  const settle = async (done: (text: string) => boolean) => {
    for (let attempt = 0; attempt < 20; attempt++) {
      const box = readKimiBox(await read());
      if (box?.text !== undefined && done(box.text)) return box;
      await pause(150);
    }
    return undefined;
  };
  let box = readKimiBox(await read());
  if (box?.text !== from) return 'changed';
  if (draft !== from) {
    if (from) {
      if (!await answer({kind: 'clear_input', lines: box.rows.length - 2, end: true, ...(/[\n\t]/.test(draft) && {paste: true})})) return 'refused';
      if (!await settle(text => !text)) return 'screen';
    }
    if (!await answer({kind: 'insert', text: draft})) return 'refused';
    box = await settle(text => squash(text) === squash(draft));
    if (!box) return 'screen';
  }
  if (!await answer({kind: 'pick', rows: 0, enter: true, seen: box.rows})) return 'refused';
  return await settle(text => !text) ? 'sent' : 'screen';
}
