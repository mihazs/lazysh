import {rule} from './agentDialogLift';

/** Claude Code 2.1.326 and 2.1.354, captured at 100 and 42 columns. A restore changes its explanatory text as the highlight moves. */
const heading='Restore to the point before you sent this message:';
const warning='⚠ Restored files go back whole, losing later changes by anyone. Bash changes to other files are not undone.';
const footer='enter to confirm · esc to go back';
const before='The conversation goes back to before this message.';
const keepConversation='The conversation will be unchanged.';
const keepCode='The code will be unchanged.';
const restored='The code will be restored ';
const labels={both:'Restore code and conversation',conversation:'Restore conversation',code:'Restore code',from:'Summarize from here',upTo:'Summarize up to here',cancel:'Never mind'} as const;
export type RestoreChoice=keyof typeof labels;
const simple:readonly RestoreChoice[]=['conversation','from','upTo','cancel'];
const withCode:readonly RestoreChoice[]=['both','conversation','code','from','upTo','cancel'];
const optionRow=/^ {2,5}(?:(❯|↑|↓) )?([1-6])\. (\S.*)$/;
const join=(rows:readonly string[])=>rows.map(row=>row.trim()).filter(Boolean).join(' ');
export type ClaudeRestoreFrame=Readonly<{kind:'restore';prompt:string;effect:string;options:readonly {number:number;label:string;choice:RestoreChoice}[];selected:number;code:boolean;warning?:string;fullWarning:boolean;rows:readonly string[]}>;

/** The actual selected row and its effect, not a generic numbered list. A clipped file effect or an unknown option has no authority. */
export function readClaudeRestore(screen:readonly string[]):ClaudeRestoreFrame|undefined {
  const lines=screen.map(row=>row.trimEnd());
  const titles=lines.flatMap((row,index)=>row.trim()==='Rewind'&&index>0&&rule.test(lines[index-1].trim())?[index]:[]);
  if(titles.length!==1)return;
  const start=titles[0],body=lines.slice(start+1);
  const quote=body.findIndex(row=>row.trimStart().startsWith('│ '));
  if(quote<0||join(body.slice(0,quote))!==heading)return;
  const prompt=body[quote].trim().slice(2),age=body[quote+1]?.trim();
  if(!prompt||/[\x00-\x1f\x7f…]|\.\.\./.test(prompt)||!/^│ \(\d+[smhd] ago\)$/.test(age??''))return;
  const first=body.findIndex((row,index)=>index>quote+1&&optionRow.test(row));
  if(first<0)return;
  const effect=join(body.slice(quote+2,first));
  let end=first;while(end<body.length&&optionRow.test(body[end]))end++;
  const parsed=body.slice(first,end).map(row=>optionRow.exec(row)!);
  const nums=parsed.map(match=>Number(match[2])),marks=parsed.map(match=>match[1]);
  const selected=marks.indexOf('❯');
  if(selected<0||marks.lastIndexOf('❯')!==selected)return;
  // 2.1.326 scrolls its six code choices five at a time; 2.1.354 draws them all.
  const code=['1,2,3,4,5','2,3,4,5,6','1,2,3,4,5,6'].includes(nums.join(','));
  const expected=code?withCode:simple;
  if(!code&&nums.join(',')!=='1,2,3,4')return;
  if(marks.some((mark,index)=>mark==='↑'&&(!code||index!==0||nums[0]!==2)||mark==='↓'&&(!code||index!==marks.length-1||nums.at(-1)!==5)))return;
  if(code&&((nums[0]===2&&marks[0]!=='↑')||(nums.at(-1)===5&&marks.at(-1)!=='↓'&&selected!==marks.length-1)))return;
  const options=parsed.map((match,index)=>{
    const choice=expected[nums[index]-1],label=labels[choice];
    return {number:nums[index],choice,label,valid:match[3]===label||(index===selected&&(choice==='from'||choice==='upTo')&&match[3]===label+': add context (optional)')};
  });
  if(options.some(option=>!option.valid))return;
  const choice=options[selected].choice;
  const prefix=choice==='both'?before+' ':choice==='code'?keepConversation+' ':'';
  const codeEffect=prefix&&effect.startsWith(prefix+restored)&&effect.endsWith('.')&&effect.length>(prefix+restored).length+1&&!/[\x00-\x1f\x7f…↓]|\.\.\./.test(effect);
  if(choice==='both'||choice==='code'){if(!codeEffect)return;}
  else if(effect!==({conversation:before+' '+keepCode,cancel:keepConversation+' '+keepCode,from:'Messages after this point will be summarized.',upTo:'Earlier messages will be summarized. This message and later ones stay as they are.'} as const)[choice])return;
  let last=end,warningText:string|undefined,fullWarning=false;
  if(code){
    while(last<body.length&&!body[last])last++;
    if(!body[last]?.trimStart().startsWith('⚠ '))return;
    const at=last;
    do{last++;warningText=join(body.slice(at,last));}while(last<body.length&&warningText!==warning&&!warningText.endsWith(' ↓')&&body[last]);
    fullWarning=warningText===warning;
    if(!fullWarning&&!(warningText.endsWith(' ↓')&&warning.startsWith(warningText.slice(0,-2))))return;
  }
  // 2.1.354 ends the chooser with its own footer, part of the guarded block.
  const next=body.findIndex((row,index)=>index>=last&&!!row);
  if(body[next]?.trim()===footer)last=next+1;
  // A status line may follow the pane in a display, never part of the guarded block.
  if(body.slice(last).filter(Boolean).some(row=>!/^\s*\[.+\]\s/.test(row)))return;
  return {kind:'restore',prompt,effect,options,selected,code,warning:warningText,fullWarning,rows:lines.slice(start,start+1+last)};
}
