import {liftCodexDialog} from './agentDialogLiftCodex';
import type {LiftedDialog} from './agentDialogLift';

const header=/^ {2}Question ([1-9])\/([1-9])(?: \(([1-9]) unanswered\))?$/;
const confirmationTitle='  Submit with unanswered questions?';
const footer=(rows:readonly string[])=>rows.map(row=>row.trim()).join(' ').replace(/[|\s]+/g,' ').trim();
const line=/^ {2}─{8,}$/;
type Page=Readonly<{number:number;total:number;unanswered:number}>;
export type BlockingNotesScreen=Readonly<{dialog:LiftedDialog;rows:readonly string[];value?:string;notes:boolean;stored:boolean;page?:Page;confirmation?:number;navigable:boolean;submitAll:boolean;identity:string}>;

/** The exact unanswered-question review is independent of a transcript record. Its two choices are never inferred from a page transition. */
function confirmation(rows:readonly string[]):BlockingNotesScreen|undefined {
  const at=rows.indexOf(confirmationTitle);
  if(at<0||rows.lastIndexOf(confirmationTitle)!==at)return undefined;
  const foot=rows.findIndex((row,i)=>i>at&&row.startsWith('  Press enter to confirm'));
  if(foot<0)return undefined;
  let end=foot+1;
  while(end<=rows.length&&footer(rows.slice(foot,end))!=='Press enter to confirm or esc to go back')end++;
  if(end>rows.length||rows.slice(end).filter(Boolean).length>2)return undefined;
  const lifted=liftCodexDialog([...rows.slice(at,foot),'  Press enter to confirm or esc to cancel']);
  if(lifted.kind!=='dialog'||lifted.dialog.title!==confirmationTitle.trim()||lifted.dialog.body.length!==1)return undefined;
  const dialog=lifted.dialog,count=/^([1-8]) unanswered questions?$/.exec(dialog.body[0]);
  if(!count)return undefined;
  const description=`${count[1]} unanswered question${count[1]==='1'?'':'s'}`;
  if(dialog.body[0]!==description||dialog.options.length!==2||dialog.options[0].label!=='Proceed'||dialog.options[0].detail!==`Submit with ${description}`||dialog.options[1].label!=='Go back'||dialog.options[1].detail!=='Return to the first unanswered question')return undefined;
  return {dialog,rows:rows.slice(at,end),notes:false,stored:false,confirmation:Number(count[1]),navigable:false,submitAll:false,identity:JSON.stringify(['confirm',count[1]])};
}

/** Exact live blocking Codex pages; the frame, focus, page and footer establish the editor, not a transcript guess. */
export function readCodexBlockingNotes(screen:readonly string[]):BlockingNotesScreen|undefined {
  if(screen.some(row=>/[\x00-\x1f\x7f-\x9f]/.test(row)))return undefined;
  const rows=screen.map(row=>row.trimEnd());
  if(rows.includes(confirmationTitle))return confirmation(rows);
  const headers=rows.flatMap((row,index)=>header.test(row)?[index]:[]);
  if(headers.length!==1)return undefined;
  const at=headers[0],match=header.exec(rows[at])!;
  const page={number:Number(match[1]),total:Number(match[2]),unanswered:Number(match[3]??0)};
  if(page.number>page.total||page.unanswered>page.total||(!page.unanswered&&page.total===1)||rows.slice(at+1).some(row=>row.startsWith('  Question ')))return undefined;
  const submitAll=page.total>1&&page.number===page.total,submit=submitAll?'all':'answer';
  const nav=page.total>1?' ←/→ to navigate questions':'';
  const notesFooter=`tab or esc to clear notes enter to submit ${submit}`;
  const choicesFooter=`tab to add notes enter to submit ${submit}${nav} esc to interrupt`;
  const foot=rows.findIndex((row,i)=>i>at&&row.startsWith('  tab '));
  if(foot<0)return undefined;
  // A narrow saved-note footer wraps navigation onto its own row. Prefer the complete longer match, never the editing prefix.
  const candidates=[choicesFooter,notesFooter+nav,notesFooter];
  const ends=rows.slice(foot).map((_,i)=>foot+i+1);
  const end=candidates.map(candidate=>ends.find(at=>footer(rows.slice(foot,at))===candidate)).find(at=>at!==undefined);
  if(end===undefined||rows.slice(end).filter(Boolean).length>2)return undefined;
  const footText=footer(rows.slice(foot,end)),notes=footText!==choicesFooter,stored=notes&&page.total>1&&footText===notesFooter+nav;
  if(notes&&!stored&&page.total>1&&rows.slice(end).find(row=>row.trim())?.trimStart().startsWith('←/→'))return undefined;
  const seen=rows.slice(at,end);
  let value:string|undefined,choiceRows=seen;
  if(notes){
    // On the packaged tmux pane both editor borders can be blank rather than drawn.
    const top=foot-at-3;
    if(top<1||seen[top]!==seen[top+2]||!(seen[top]===''||line.test(seen[top]))||!seen[top+1].startsWith('  › '))return undefined;
    const field=seen[top+1].slice(4);
    if(!field.trim()||(stored&&field==='Add notes'))return undefined;
    value=field==='Add notes'?undefined:field;
    choiceRows=[...seen.slice(0,top),'',`  tab to add notes | enter to submit ${submit}${nav?' |'+nav:''} | esc to interrupt`];
  }
  // Codex omits the unanswered suffix when all pages are answered. The synthetic header is only for the existing display lift.
  if(!page.unanswered)choiceRows=[choiceRows[0]+' (0 unanswered)',...choiceRows.slice(1)];
  const lifted=liftCodexDialog(choiceRows);
  if(lifted.kind!=='dialog'||lifted.dialog.more||lifted.dialog.body[0]!==`Question ${page.number}/${page.total} (${page.unanswered} unanswered)`)return undefined;
  const dialog=lifted.dialog,last=dialog.options.at(-1);
  if(dialog.options.length<3||dialog.options.length>9||last?.label!=='None of the above'||last.detail!=='Optionally, add details in notes (tab)')return undefined;
  return {dialog,rows:seen,notes,stored,value,page,navigable:page.total>1&&(!notes||stored),submitAll,identity:JSON.stringify([page.number,page.total,dialog.title,dialog.options])};
}

/** These shapes refuse generic choice digits even when the form is too narrow or unrecognized. */
export const codexNotesVisible=(screen:readonly string[])=>screen.some(row=>/^\s*tab or esc to clear notes\b/.test(row)||row.trim()===confirmationTitle.trim());
