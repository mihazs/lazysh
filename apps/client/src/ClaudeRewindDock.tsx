import {useEffect,useRef,useState} from 'react';
import type {ScreenSource} from './AgentPickerDock';
import type {DialogAnswer,TerminalControl} from './ChatTerminalInput';
import DialogDock,{type DockAction} from './AgentDialogDock';
import {nativeDialogStatus,phaseNote,reconnectDialog,type Phase} from './AgentFormDock';
import {readClaudeRewind} from './agentRewind';
import {isSummary,readClaudeRestore,readClaudeSummary,SUMMARY_CONTEXT,type ClaudeRestoreFrame,type ClaudeSummaryFrame,type RestoreChoice} from './claudeRewindRestore';
import {readInputBox} from './agentInputLift';
import {readScreen} from './agentQuestionPage';
import {t} from './i18n/core';

type Frame=Extract<ReturnType<typeof readClaudeRewind>,{kind:'list'}>|ClaudeRestoreFrame|ClaudeSummaryFrame;
type Key=Extract<DialogAnswer,{kind:'claude_rewind'}>['key'];
const frameOf=(rows:readonly string[]):Frame|undefined=>{const restored=readClaudeRestore(rows)??readClaudeSummary(rows);if(restored)return restored;const list=readClaudeRewind(rows);return list.kind==='list'?list:undefined;};
const seen=(frame:Frame)=>frame.kind==='list'?frame.dialog.rows:frame.rows;
const exact=(a:Frame,b:Frame|undefined)=>!!b&&JSON.stringify(seen(a))===JSON.stringify(seen(b));
const choiceKeys:Record<RestoreChoice,Key>={both:'restore_both',conversation:'restore_conversation',code:'restore_code',from:'summarize',upTo:'summarize',cancel:'cancel_restore'};
/** A wrapped context comes back over several rows, split at spaces or inside a long word. */
const unspaced=(text?:string)=>text?.replace(/\s+/g,'');
const risky=(choice:RestoreChoice)=>choice==='both'||choice==='code';
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

/** The first Enter opens Claude's separate restore choice. A second Enter is never inferred from the selected prompt, and no key is ever sent twice. */
export default function ClaudeRewindDock({rows,screen,sessionId,guard,control,answerable,onResult}:{rows:readonly string[];screen:ScreenSource;sessionId:string;guard:()=>Promise<boolean>;control?:TerminalControl;answerable:boolean;onResult:(source:ScreenSource,note?:'different'|'unread')=>void}) {
  const frame=frameOf(rows),signature=frame&&JSON.stringify(seen(frame));
  const [ready,setReady]=useState<string>(),[phase,setPhase]=useState<Phase>('idle'),[armed,setArmed]=useState<{signature:string;choice:RestoreChoice;sessionId:string;screen:ScreenSource;guard:()=>Promise<boolean>}>();
  const flying=useRef(false);
  const live={sessionId,screen,guard,control,answerable};
  const latest=useRef(live);latest.current=live;
  const matches=(source:{sessionId:string;screen:ScreenSource;guard:()=>Promise<boolean>})=>source.sessionId===sessionId&&source.screen===screen&&source.guard===guard;
  useEffect(()=>{setReady(undefined);setArmed(old=>old&&old.signature===signature&&matches(old)?old:undefined);if(!signature)return;const timer=setTimeout(()=>setReady(signature),400);return()=>clearTimeout(timer);},[signature,screen,guard,sessionId]);
  const supported=!!control?.claudeRewind&&answerable,restoreOnly=!!control?.claudeRewindRestoreOnly;
  const busy=!frame||!supported||!control?.ready||control.draftEmpty!==true||!!control.busy||flying.current||phase==='sending'||ready!==signature;
  const current=()=>matches(latest.current)&&latest.current.answerable&&latest.current.control?.ready&&latest.current.control.claudeRewind;
  const read=async()=>frameOf(await readScreen(screen));
  const send=async(before:Frame,key:Key,text?:string)=>{
    if(!current()||!exact(before,await read())||!await guard()||!current()||!exact(before,await read()))return false;
    const active=latest.current.control;
    return !!active&&active.draftEmpty===true&&current()&&await active.answer({kind:'claude_rewind',key,seen:seen(before),...text===undefined?{}:{text}});
  };
  const settled=async(check:(next:Frame)=>boolean)=>{
    for(let n=0;n<20;n++){await pause(150);if(!current())return;const next=await read();if(next&&check(next))return next;}
    return undefined;
  };
  const gone=async(kind:Frame['kind'])=>{
    for(let n=0;n<20;n++){await pause(150);if(!current())return false;if(frameOf(await readScreen(screen))?.kind!==kind)return true;}
    return false;
  };
  async function act(kind:'select'|'move'|'confirm'|'dismiss'|'warning'|'context',target?:number,context='') {
    if(busy||!frame||flying.current)return;
    const approval=armed;setArmed(undefined);flying.current=true;setPhase('sending');onResult(screen);
    try{
      let now=await read();
      if(!now||!exact(frame,now)||!current()){setPhase('stale');return;}
      if(kind==='dismiss'){
        if(!await send(now,'dismiss')){setPhase('failed');return;}
        setPhase(now.kind==='list'||await gone(now.kind)?'idle':'still');return;
      }
      if(kind==='warning'){
        if(now.kind!=='restore'||!await send(now,'page_down')){setPhase('failed');return;}
        const before=now,number=before.options[before.selected].number;
        setPhase(await settled(next=>next.kind==='restore'&&next.prompt===before.prompt&&next.options[next.selected].number===number&&next.fullWarning)?'idle':'still');return;
      }
      if(kind==='context'){
        const option=now.kind==='restore'?now.options[now.selected]:undefined;
        if(now.kind!=='restore'||!option||!isSummary(option.choice)||option.context!==undefined||approval?.signature!==JSON.stringify(now.rows)||!matches(approval)||approval.choice!==option.choice){setPhase('stale');return;}
        const before=now;
        if(!context.trim()||context.length>SUMMARY_CONTEXT||/\p{Cc}/u.test(context)||!await send(before,'context',context)){setPhase('failed');return;}
        // Enter only once the row reads back as the text typed; otherwise it stays in the field with nothing submitted.
        const typed=await settled(next=>next.kind==='restore'&&next.prompt===before.prompt&&next.options[next.selected].choice===option.choice&&unspaced(next.options[next.selected].context)===unspaced(context));
        if(!typed){setPhase('still');return;}
        if(!await send(typed,'summarize')){setPhase('failed');return;}
        setPhase(await gone('restore')?'idle':'still');return;
      }
      if(kind==='confirm'){
        if(now.kind!=='restore'||approval?.signature!==JSON.stringify(now.rows)||!matches(approval)||approval.choice!==now.options[now.selected].choice){setPhase('stale');return;}
        const choice=approval.choice;
        if((risky(choice)&&!now.fullWarning)||!await send(now,choiceKeys[choice])){setPhase('failed');return;}
        if(isSummary(choice)){
          // The summary runs on the page itself, which the next frame shows with its own Cancel.
          setPhase(await gone('restore')?'idle':'still');return;
        }
        if(choice==='cancel'){
          setPhase(await settled(next=>next.kind==='list')?'idle':'still');return;
        }
        for(let n=0;n<40;n++){
          await pause(150);if(!current())return;
          const screenRows=await readScreen(screen);
          if(frameOf(screenRows))continue;
          const box=readInputBox('Claude Code',screenRows).box;
          if(box.kind==='unknown')continue;
          if(choice!=='code'&&(box.kind!=='text'||box.text!==now.prompt))onResult(screen,'different');
          setPhase('idle');return;
        }
        onResult(screen,'unread');setPhase('still');return;
      }
      if(target===undefined){setPhase('stale');return;}
      if(now.kind!=='list'&&now.kind!=='restore'){setPhase('stale');return;}
      if(now.kind==='list'){
        const before=now.dialog;
        const chosen=before.options[target];
        if(kind!=='select'||!chosen||chosen.label==='(current)'||/[ …]$/.test(chosen.label)||chosen.label.includes('...')||before.options.filter(option=>option.label===chosen.label).length!==1){setPhase('stale');return;}
        while(now.kind==='list'&&now.dialog.highlighted!==target){
          const index=now.dialog.highlighted+(target>now.dialog.highlighted?1:-1);
          if(!await send(now,index>now.dialog.highlighted?'down':'up')){setPhase('failed');return;}
          const next=await settled(value=>value.kind==='list'&&value.dialog.signature===before.signature&&value.dialog.highlighted===index);
          if(next?.kind!=='list'){setPhase('notMoved');return;} now=next;
        }
        if(now.kind!=='list'||!await send(now,'choose')){setPhase('failed');return;}
        setPhase(await settled(next=>next.kind==='restore'&&next.prompt===chosen.label)?'idle':'still');return;
      }
      const before=now;
      if(kind==='select'&&!before.options.some(option=>option.number===target)){setPhase('stale');return;}
      while(now.kind==='restore'&&now.options[now.selected].number!==target){
        const selected=now.options[now.selected].number,index=selected+(target>selected?1:-1);
        if(!await send(now,index>selected?'down':'up')){setPhase('failed');return;}
        const next=await settled(value=>value.kind==='restore'&&value.prompt===before.prompt&&value.code===before.code&&value.options[value.selected].number===index);
        if(next?.kind!=='restore'){setPhase('notMoved');return;}now=next;
      }
      if(now.kind!=='restore'){setPhase('stale');return;}
      if(kind==='select'){
        const choice=now.options[now.selected].choice;
        if((!risky(choice)||now.fullWarning)&&!(restoreOnly&&isSummary(choice)))setArmed({signature:JSON.stringify(now.rows),choice,sessionId,screen,guard});
      }
      setPhase('idle');
    } catch {setPhase('failed');} finally {flying.current=false;}
  }
  const reconnect=reconnectDialog(control),status=nativeDialogStatus(control,supported,phase==='sending');
  if(!frame)return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-unknown',title:t('agentRewind'),status:t('agentDialogUnrecognized'),children:<pre className="agent-dialog-screen">{rows.join('\n')}</pre>,actions:reconnect}}/>;
  if(frame.kind==='list')return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-list',title:t('agentRewind'),body:frame.dialog.body,options:frame.dialog.options.map((option,index)=>({...option,current:index===frame.dialog.highlighted,disabled:busy||option.label==='(current)',onSelect:()=>void act('select',index)})),status,alert:phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined,actions:[{id:'cancel',label:t('agentPickerCancel'),disabled:busy,onClick:()=>void act('dismiss')},...reconnect]}}/>;
  const alert=phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined;
  const cancel:DockAction={id:'cancel',label:t('agentPickerCancel'),disabled:busy,onClick:()=>void act('dismiss')};
  if(frame.kind==='summarizing'||frame.kind==='failed')return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-summary',title:t('agentRewindRestore'),body:frame.kind==='failed'?[t('agentRewindSummaryFailed'),frame.error]:[frame.prompt,frame.effect],status:status??(frame.kind==='summarizing'?t('agentRewindSummarizing'):undefined),alert,actions:[...restoreOnly?[]:[cancel],...reconnect]}}/>;
  const selected=frame.options[frame.selected],confirmed=!!armed&&armed.signature===signature&&armed.choice===selected.choice&&matches(armed);
  const finalLabels={both:'agentRewindConfirmBoth',conversation:'agentRewindConfirmConversation',code:'agentRewindConfirmCode',from:'agentRewindConfirmFrom',upTo:'agentRewindConfirmUpTo',cancel:'agentRewindCancelRestore'} as const;
  const clipped=risky(selected.choice)&&!frame.fullWarning;
  const actions:DockAction[]=[
    // Esc leaves the page, and drops a typed context with it.
    ...frame.back&&!restoreOnly?[cancel]:[],
    ...selected.number>1?[{id:'previous',label:t('agentRewindPreviousOption'),disabled:busy,onClick:()=>void act('move',selected.number-1)}]:[],
    ...selected.number<(frame.code?6:4)?[{id:'next',label:t('agentRewindNextOption'),disabled:busy,onClick:()=>void act('move',selected.number+1)}]:[],
    ...clipped&&!restoreOnly?[{id:'warning',label:t('agentRewindShowWarning'),disabled:busy,onClick:()=>void act('warning')}]:[],
    ...confirmed?[{id:'confirm',label:t(finalLabels[selected.choice]),tone:'primary' as const,disabled:busy,onClick:()=>void act('confirm')}]:[],...reconnect,
  ];
  const other=confirmed&&isSummary(selected.choice)&&selected.context===undefined?{label:t('agentRewindContext'),submit:t('agentRewindSummarizeWithContext'),disabled:busy,maxLength:SUMMARY_CONTEXT,onSubmit:(text:string)=>void act('context',undefined,text)}:undefined;
  return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-restore',title:t('agentRewindRestore'),body:[frame.prompt,frame.effect,...frame.warning?[frame.warning]:[]],options:frame.options.map((option,index)=>({label:option.label,detail:option.context,current:index===frame.selected,disabled:busy,onSelect:()=>void act('select',option.number)})),other,status,alert,
    note:clipped?t('agentRewindImpactClipped'):isSummary(selected.choice)&&(!supported||restoreOnly)?t('agentRewindSummaryUnavailable'):confirmed&&risky(selected.choice)?t('agentRewindConfirmRisk'):undefined,actions}}/>;
}
