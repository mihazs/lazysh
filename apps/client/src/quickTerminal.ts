import {validAbsolutePath} from './herdrCreate';

/** Mirrors the native checks of `terminal_tab_run`, so the panel explains a problem before any host call. */
export const COMMAND_LIMIT=4096;
const control=/[\x00-\x1f\x7f-\x9f]/u;
export type CommandProblem='empty'|'control'|'long'|'dash';
/** One line of shell text; the host runs it in the new tab's shell. Control characters (a line break, NUL) are refused. */
export function commandProblem(command:string):CommandProblem|undefined {
  if(!command.trim())return 'empty';
  if(new TextEncoder().encode(command).length>COMMAND_LIMIT)return 'long';
  if(control.test(command))return 'control';
  if(command.startsWith('-'))return 'dash';
  return undefined;
}
export const validFolder=validAbsolutePath;
/** The tab's name: the command's first word (at most 40 characters), else the folder's name. The host takes no backslash in a name. */
export function tabName(command:string,directory:string):string {
  const word=[...command.trim().split(/\s+/)[0].replace(/[\\\x00-\x1f\x7f-\x9f]/gu,'')].slice(0,40).join('');
  return word || directory.split('/').filter(Boolean).pop()?.replace(/\\/g,'') || 'terminal';
}
export type QuickTerminalTarget={multiplexer:{kind:'herdr'|'tmux'|'zellij';name:string};/** Herdr: the workspace that receives the tab. */workspace?:string};
export type QuickTerminalOutcome={tab?:string;outputReceipt?:string;failure?:{stage:string;message:string}};
export type QuickTerminalLaunch={name:string;tab?:string;outputReceipt?:string};
export const quickTerminalRequest=(command:string,directory:string,workspace?:string)=>({name:tabName(command,directory),directory,command,...(workspace?{workspace}:{})});
