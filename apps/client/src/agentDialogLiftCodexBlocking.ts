import {liftCodexDialog} from './agentDialogLiftCodex';
import type {LiftedDialog} from './agentDialogLift';

const header='  Question 1/1 (1 unanswered)';
const footer= (rows:readonly string[])=>rows.map(row=>row.trim()).join(' ').replace(/[|\s]+/g,' ').trim();
const notesFooter='tab or esc to clear notes enter to submit answer';
const choicesFooter='tab to add notes enter to submit answer esc to interrupt';
const line=/^ {2}─{8,}$/;
export type BlockingNotesScreen=Readonly<{dialog:LiftedDialog;rows:readonly string[];value?:string;notes:boolean;identity:string}>;

/** A single live blocking Codex question; the exact frame, focus, and footer establish the editor, not a transcript guess. */
export function readCodexBlockingNotes(screen:readonly string[]):BlockingNotesScreen|undefined {
  if(screen.some(row=>/[\x00-\x1f\x7f-\x9f]/.test(row)))return undefined;
  const rows=screen.map(row=>row.trimEnd());
  const at=rows.indexOf(header);
  if(at<0||rows.lastIndexOf(header)!==at)return undefined;
  const foot=rows.findIndex((row,i)=>i>at&&row.startsWith('  tab '));
  if(foot<0)return undefined;
  let end=foot+1;
  while(end<=rows.length&&![notesFooter,choicesFooter].includes(footer(rows.slice(foot,end))))end++;
  if(end>rows.length||rows.slice(end).filter(Boolean).length>2)return undefined;
  const notes=footer(rows.slice(foot,end))===notesFooter;
  const seen=rows.slice(at,end);
  let value:string|undefined,choiceRows=seen;
  if(notes){
    // On the packaged tmux pane both editor borders can be blank rather than drawn.
    const top=foot-at-3;
    if(top<1||seen[top]!==seen[top+2]||!(seen[top]===''||line.test(seen[top]))||!seen[top+1].startsWith('  › '))return undefined;
    const field=seen[top+1].slice(4);
    if(!field.trim())return undefined;
    value=field==='Add notes'?undefined:field;
    choiceRows=[...seen.slice(0,top),'','  tab to add notes | enter to submit answer | esc to interrupt'];
  }
  const lifted=liftCodexDialog(choiceRows);
  if(lifted.kind!=='dialog'||lifted.dialog.more||lifted.dialog.body[0]!=='Question 1/1 (1 unanswered)')return undefined;
  const dialog=lifted.dialog,last=dialog.options.at(-1);
  if(dialog.options.length<3||dialog.options.length>9||last?.label!=='None of the above'||last.detail!=='Optionally, add details in notes (tab)')return undefined;
  return {dialog,rows:seen,notes,value,identity:JSON.stringify([dialog.title,dialog.options])};
}

/** A notes footer is enough to refuse unguarded choice digits, even when the form is too narrow or unrecognized. */
export const codexNotesVisible=(screen:readonly string[])=>screen.some(row=>/^\s*tab or esc to clear notes\b/.test(row));
