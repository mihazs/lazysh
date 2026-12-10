import {dialogScreen} from './agentDialogScreens';

// The actual narrow captures share their option/footer frame; the derived two pages were compared byte-for-byte with the captured screens.
const choices=dialogScreen('codex-0.175.0-blocking-choices'),empty=dialogScreen('codex-0.175.0-blocking-empty');
export const markBlockingOption=(rows:string[],to:number)=>rows.map(row=>row.replace(/^ {2}[› ] (\d)\. /,(_,number:string)=>`  ${Number(number)===to?'›':' '} ${number}. `));
const fruit=[...choices.slice(0,1),'  Which fruit should we choose?','','  › 1. Apple              Choose','                          apple.','    2. Pear               Choose pear.',...choices.slice(6)];
export const blockingPage=(number:number,unanswered:number)=> (number===1?choices:fruit).flatMap(row=>{
  if(row.startsWith('  Question '))return [`  Question ${number}/2${unanswered?` (${unanswered} unanswered)`:''}`];
  if(row==='  esc to interrupt')return ['  ←/→ to navigate questions',row];
  return [number===2?row.replace('enter to submit answer','enter to submit all'):row];
});
export const blockingPageNotes=(rows:string[],value:string,stored=false)=>{
  const foot=rows.findIndex(row=>row.startsWith('  tab ')),rule=empty.find(row=>/^ {2}─+$/.test(row))!;
  return [...rows.slice(0,foot-1),rule,'  › '+value,rule,'  tab or esc to clear notes',rows[foot+1],...stored?['  ←/→ to navigate questions']:[]];
};
export const blockingConfirmation=dialogScreen('codex-0.175.0-blocking-confirm');
