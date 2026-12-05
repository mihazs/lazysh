import type {Page,TestInfo} from '@playwright/test';
import {requestedBackend} from '../../src/e2eTerminalBackend';
import {openClipboardTerminal} from './localTerminal';
import {terminalCell} from './terminalState';

/** The shared setup of the specs that read what the terminal does with the clipboard, opened links and host files. */
export const nativeBinary=requestedBackend()==='native'?process.env.LAZYSH_CONTROL_STDIO:undefined;
export const open=(page:Page)=>openClipboardTerminal(page,nativeBinary);
export const output=(page:Page,text:string)=>page.evaluate(text=>window.simpleShortcutOutput(text),text);
export const readClipboard=(page:Page)=>page.evaluate(()=>navigator.clipboard.readText());

/** A finger tap on a phone; on a desktop a mouse hovers before it clicks, which is how xterm learns that a link is under the pointer. */
export async function tap(page:Page,testInfo:TestInfo,row:number,column:number) {
  const target=await terminalCell(page,row,column);
  if(testInfo.project.name==='phone')await page.touchscreen.tap(target.x,target.y);
  else {await page.mouse.move(target.x,target.y);await page.mouse.move(target.x+1,target.y);await page.mouse.click(target.x+1,target.y);}
}
