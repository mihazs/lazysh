import {rule} from './agentDialogLift';

/** Claude Code 2.1.326 (captured at 100×40 and 42×24) and 2.1.354 (`claude-2.1.354-rewind-summary.json`, recorded by `docs/reference/agent-file-edit-records/rewind.py`).
 * A restore changes its explanatory text as the highlight moves. 2.1.354 adds a footer, types a summary's optional context into the highlighted row,
 * and scrolls a page taller than the pane with PageDown. A `↑`/`↓` at a row's right edge is that scroll's indicator. */
const heading='Restore to the point before you sent this message:';
const warning='⚠ Restored files go back whole, losing later changes by anyone. Bash changes to other files are not undone.';
const footer='enter to confirm · esc to go back';
const before='The conversation goes back to before this message.';
const keepConversation='The conversation will be unchanged.';
const keepCode='The code will be unchanged.';
const restored='The code will be restored ';
const summaries={from:'Messages after this point will be summarized.',upTo:'Earlier messages will be summarized. This message and later ones stay as they are.'} as const;
const labels={both:'Restore code and conversation',conversation:'Restore conversation',code:'Restore code',from:'Summarize from here',upTo:'Summarize up to here',cancel:'Never mind'} as const;
/** The longest context one row is typed with: at 42×24 a longer one pushes the prompt off the page, where it cannot be read back. */
export const SUMMARY_CONTEXT=80;
export type RestoreChoice=keyof typeof labels;
export const isSummary=(choice:RestoreChoice):choice is 'from'|'upTo'=>choice==='from'||choice==='upTo';
const simple:readonly RestoreChoice[]=['conversation','from','upTo','cancel'];
const withCode:readonly RestoreChoice[]=['both','conversation','code','from','upTo','cancel'];
const optionRow=/^ {2,5}(?:(❯|↑|↓) )?([1-6])\. (\S.*)$/;
const wrappedRow=/^ {7,}\S/;
const unscrolled=(row:string)=>row.replace(/\s+[↑↓]$/,'');
const join=(rows:readonly string[])=>rows.map(row=>unscrolled(row).trim()).filter(Boolean).join(' ');
type Option=Readonly<{number:number;label:string;choice:RestoreChoice;/** The context a summary row holds. */context?:string}>;
export type ClaudeRestoreFrame=Readonly<{kind:'restore';prompt:string;effect:string;options:readonly Option[];selected:number;code:boolean;warning?:string;fullWarning:boolean;/** The page takes Esc back to the list. */back:boolean;rows:readonly string[]}>;
export type ClaudeSummaryFrame=Readonly<{kind:'summarizing';prompt:string;effect:string;rows:readonly string[]}|{kind:'failed';error:string;rows:readonly string[]}>;

/** One option row and the rows it wraps onto: its label, and what a summary row holds after it. A narrow pane draws the empty field beside a wrapped label. */
function readOption(choice:RestoreChoice,current:boolean,first:string,rest:readonly string[]):{context?:string}|undefined {
  const label=labels[choice],text=[first,...rest].join(' ');
  if(text===label)return {};
  if(!isSummary(choice))return;
  const placeholder='add context (optional)';
  if(current){
    if(text===`${label}: ${placeholder}`)return {};
    const beside=/^(.*?)\s{2,}(add context \([^…]*)…?$/.exec(first);
    if(beside&&placeholder.startsWith(beside[2])&&[beside[1],...rest].join(' ')===label+':')return {};
  }
  return text.startsWith(label+': ')?{context:text.slice(label.length+2)}:undefined;
}

function block(screen:readonly string[]) {
  const lines=screen.map(row=>row.trimEnd());
  // The page starts right under its rule; scrolled by PageDown, its title is off the top and the heading is what shows there.
  let above='';
  const starts=lines.flatMap((row,index)=>{
    const text=unscrolled(row).trim(),found=rule.test(above)&&(text==='Rewind'||!!text&&heading.startsWith(text));
    if(row.trim())above=row.trim();
    return found?[index]:[];
  });
  if(starts.length!==1)return;
  const start=starts[0];
  let end=start;
  lines.forEach((row,index)=>{if(index>start&&row&&!/^\s*\[.+\]\s/.test(row))end=index;});
  // A status line may follow the pane in a display, never part of the guarded block.
  if(lines.slice(end+1).some(row=>row&&!/^\s*\[.+\]\s/.test(row)))return;
  const titled=lines[start].trim()==='Rewind';
  return {rows:lines.slice(start,end+1),body:lines.slice(titled?start+1:start,end+1)};
}

/** The quoted prompt and what the highlighted choice does with it, up to row `until` of the body. */
function quoted(body:readonly string[],until:(row:string)=>boolean) {
  const quote=body.findIndex(row=>row.trimStart().startsWith('│ '));
  if(quote<0||join(body.slice(0,quote))!==heading)return;
  const prompt=unscrolled(body[quote]).trim().slice(2),age=body[quote+1]?.trim();
  if(!prompt||/[\x00-\x1f\x7f…]|\.\.\./.test(prompt)||!/^│ \(\d+[smhd] ago\)$/.test(unscrolled(age??'')))return;
  const first=body.findIndex((row,index)=>index>quote+1&&until(row));
  return first<0?undefined:{prompt,effect:join(body.slice(quote+2,first)),first};
}

/** A summary that runs, or failed: Esc is all either takes. The spinner's glyph changes, so the guarded block stops above it. */
export function readClaudeSummary(screen:readonly string[]):ClaudeSummaryFrame|undefined {
  const found=block(screen);
  if(!found)return;
  const {rows,body}=found,last=body.at(-1)?.trim(),text=body.filter(row=>row.trim());
  if(last!=='esc to cancel')return;
  if(text[0]?.trim()==='✘ Couldn\'t summarize:'&&text.length>2)return {kind:'failed',error:join(text.slice(1,-1)),rows};
  const spinner=/^ {2,5}\S Summarizing…$/,running=quoted(body,row=>spinner.test(row));
  if(!running||running.effect!==summaries.from&&running.effect!==summaries.upTo)return;
  let end=rows.findIndex(row=>spinner.test(row));
  while(end>0&&!rows[end-1])end--;
  return {kind:'summarizing',prompt:running.prompt,effect:running.effect,rows:rows.slice(0,end)};
}

/** The actual selected row and its effect, not a generic numbered list. A clipped file effect or an unknown option has no authority. */
export function readClaudeRestore(screen:readonly string[]):ClaudeRestoreFrame|undefined {
  const found=block(screen);
  if(!found)return;
  const {rows,body}=found,header=quoted(body,row=>optionRow.test(row));
  if(!header)return;
  const {prompt,effect,first}=header;
  const parsed:{mark?:string;number:number;first:string;rest:string[]}[]=[];
  let end=first;
  for(;end<body.length;end++){
    const row=unscrolled(body[end]),match=optionRow.exec(row);
    if(match)parsed.push({mark:match[1],number:Number(match[2]),first:match[3],rest:[]});
    else if(wrappedRow.test(row))parsed.at(-1)!.rest.push(row.trim());
    else break;
  }
  const nums=parsed.map(option=>option.number),marks=parsed.map(option=>option.mark);
  const selected=marks.indexOf('❯');
  if(selected<0||marks.lastIndexOf('❯')!==selected)return;
  const code=nums[0]===2||parsed[0].first===labels.both;
  const expected=code?withCode:simple;
  if(nums.some((number,index)=>number!==nums[0]+index)||nums[0]!==1&&!(code&&nums[0]===2)||nums.at(-1)!>expected.length)return;
  const back=body.at(-1)!.trim()===footer;
  // A page cut off at the bottom of the pane ends with the scroll indicator; only then may rows be missing from the list.
  const cut=!back&&/\s↓$/.test(body.at(-1)!);
  if(marks.some((mark,index)=>mark==='↑'&&(!code||index!==0||nums[0]!==2)||mark==='↓'&&(!code||index!==marks.length-1||nums.at(-1)!==5)))return;
  if(nums[0]===2&&marks[0]!=='↑')return;
  if(!cut&&(code?nums.at(-1)!<5||nums.at(-1)===5&&marks.at(-1)!=='↓'&&selected!==marks.length-1:nums.length!==4))return;
  const options:Option[]=[];
  for(const [index,option] of parsed.entries()){
    const choice=expected[option.number-1],read=readOption(choice,index===selected,option.first,option.rest);
    if(!read)return;
    options.push({number:option.number,choice,label:labels[choice],...read});
  }
  const choice=options[selected].choice;
  const prefix=choice==='both'?before+' ':choice==='code'?keepConversation+' ':'';
  const codeEffect=prefix&&effect.startsWith(prefix+restored)&&effect.endsWith('.')&&effect.length>(prefix+restored).length+1&&!/[\x00-\x1f\x7f…↓]|\.\.\./.test(effect);
  if(choice==='both'||choice==='code'){if(!codeEffect)return;}
  else if(effect!==({conversation:before+' '+keepCode,cancel:keepConversation+' '+keepCode,...summaries} as const)[choice])return;
  const after=body.slice(end,back?-1:undefined).filter(row=>unscrolled(row).trim());
  // Only the warning may follow the options; a short pane cuts it, or leaves it wholly below.
  const warningText=after.length?join(after):undefined;
  if(warningText!==undefined&&(!code||!warningText.startsWith('⚠ ')||!warning.startsWith(warningText)))return;
  // A restore choice needs the warning on screen; only a summary's typed context pushes it wholly off the page.
  if(code&&warningText===undefined&&!isSummary(choice))return;
  return {kind:'restore',prompt,effect,options,selected,code,warning:warningText,fullWarning:warningText===warning,back,rows};
}
