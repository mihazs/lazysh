import {expect,type Page} from '@playwright/test';
import {onAdapter,terminalBounds} from './terminalState';

/** The soft keyboard opening over a window that does not resize: only the visual viewport loses `drop` pixels of height. */
export const shrinkVisualViewport=(page:Page,drop:number)=>page.evaluate(drop=>{
  const viewport=window.visualViewport!;
  Object.defineProperty(viewport,'height',{configurable:true,value:viewport.height-drop});
  viewport.dispatchEvent(new Event('resize'));
},drop);

/** Open the synthetic keyboard and measure only after the terminal fits its smaller viewport. */
export async function shrinkTerminalForKeyboard(page:Page,drop:number) {
  await onAdapter(page,adapter=>adapter.focus());
  const full=(await terminalBounds(page))!.height;
  await shrinkVisualViewport(page,drop);
  await expect.poll(async()=>(await terminalBounds(page))!.height).toBeLessThan(full);
  return terminalBounds(page);
}
