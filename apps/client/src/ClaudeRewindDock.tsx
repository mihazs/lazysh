import {useEffect,useRef,useState} from 'react';
import type {ScreenSource} from './AgentPickerDock';
import type {DialogAnswer,TerminalControl} from './ChatTerminalInput';
import DialogDock,{type DockAction} from './AgentDialogDock';
import {nativeDialogStatus,phaseNote,reconnectDialog,type Phase} from './AgentFormDock';
import {readClaudeRewind} from './agentRewind';
import {readClaudeRestore,type ClaudeRestoreFrame,type RestoreChoice} from './claudeRewindRestore';
import {readInputBox} from './agentInputLift';
import {readScreen} from './agentQuestionPage';
import {t} from './i18n/core';

type Frame=Extract<ReturnType<typeof readClaudeRewind>,{kind:'list'}>|ClaudeRestoreFrame;
type Key=Extract<DialogAnswer,{kind:'claude_rewind'}>['key'];
const frameOf=(rows:readonly string[]):Frame|undefined=>{const restored=readClaudeRestore(rows);if(restored)return restored;const list=readClaudeRewind(rows);return list.kind==='list'?list:undefined;};
const seen=(frame:Frame)=>frame.kind==='list'?frame.dialog.rows:frame.rows;
const exact=(a:Frame,b:Frame|undefined)=>!!b&&JSON.stringify(seen(a))===JSON.stringify(seen(b));
const choiceKeys:Partial<Record<RestoreChoice,Key>>={both:'restore_both',conversation:'restore_conversation',code:'restore_code',cancel:'cancel_restore'};
const risky=(choice:RestoreChoice)=>choice==='both'||choice==='code';
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

/** The first Enter opens Claude's separate restore choice. A second Enter is never inferred from the selected prompt. */
export default function ClaudeRewindDock({rows,screen,sessionId,guard,control,answerable,onResult}:{rows:readonly string[];screen:ScreenSource;sessionId:string;guard:()=>Promise<boolean>;control?:TerminalControl;answerable:boolean;onResult:(source:ScreenSource,note?:'different'|'unread')=>void}) {
  const frame=frameOf(rows),signature=frame&&JSON.stringify(seen(frame));
  const [ready,setReady]=useState<string>(),[phase,setPhase]=useState<Phase>('idle'),[armed,setArmed]=useState<{signature:string;choice:RestoreChoice;sessionId:string;screen:ScreenSource;guard:()=>Promise<boolean>}>();
  const flying=useRef(false);
  const live={sessionId,screen,guard,control,answerable};
  const latest=useRef(live);latest.current=live;
  const matches=(source:{sessionId:string;screen:ScreenSource;guard:()=>Promise<boolean>})=>source.sessionId===sessionId&&source.screen===screen&&source.guard===guard;
  useEffect(()=>{setReady(undefined);setArmed(old=>old&&old.signature===signature&&matches(old)?old:undefined);if(!signature)return;const timer=setTimeout(()=>setReady(signature),400);return()=>clearTimeout(timer);},[signature,screen,guard,sessionId]);
  const supported=!!control?.claudeRewind&&answerable;
  const busy=!frame||!supported||!control?.ready||control.draftEmpty!==true||!!control.busy||flying.current||phase==='sending'||ready!==signature;
  const current=()=>matches(latest.current)&&latest.current.answerable&&latest.current.control?.ready&&latest.current.control.claudeRewind;
  const read=async()=>frameOf(await readScreen(screen));
  const send=async(before:Frame,key:Key)=>{
    if(!current()||!exact(before,await read())||!await guard()||!current()||!exact(before,await read()))return false;
    const active=latest.current.control;
    return !!active&&active.draftEmpty===true&&current()&&await active.answer({kind:'claude_rewind',key,seen:seen(before)});
  };
  const settled=async(check:(next:Frame)=>boolean)=>{
    for(let n=0;n<20;n++){await pause(150);if(!current())return;const next=await read();if(next&&check(next))return next;}
    return undefined;
  };
  async function act(kind:'select'|'move'|'confirm'|'dismiss',target?:number) {
    if(busy||!frame||flying.current)return;
    const approval=armed;setArmed(undefined);flying.current=true;setPhase('sending');onResult(screen);
    try{
      let now=await read();
      if(!now||!exact(frame,now)||!current()){setPhase('stale');return;}
      if(kind==='dismiss'){
        setPhase(now.kind==='list'&&await send(now,'dismiss')?'idle':'failed');return;
      }
      if(kind==='confirm'){
        if(now.kind!=='restore'||approval?.signature!==JSON.stringify(now.rows)||!matches(approval)||approval.choice!==now.options[now.selected].choice){setPhase('stale');return;}
        const choice=approval.choice,key=choiceKeys[choice];
        if(!key||(risky(choice)&&!now.fullWarning)||!await send(now,key)){setPhase('failed');return;}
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
        if(choiceKeys[choice]&&(!risky(choice)||now.fullWarning))setArmed({signature:JSON.stringify(now.rows),choice,sessionId,screen,guard});
      }
      setPhase('idle');
    } catch {setPhase('failed');} finally {flying.current=false;}
  }
  const reconnect=reconnectDialog(control),status=nativeDialogStatus(control,supported,phase==='sending');
  if(!frame)return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-unknown',title:t('agentRewind'),status:t('agentDialogUnrecognized'),children:<pre className="agent-dialog-screen">{rows.join('\n')}</pre>,actions:reconnect}}/>;
  if(frame.kind==='list')return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-list',title:t('agentRewind'),body:frame.dialog.body,options:frame.dialog.options.map((option,index)=>({...option,current:index===frame.dialog.highlighted,disabled:busy||option.label==='(current)',onSelect:()=>void act('select',index)})),status,alert:phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined,actions:[{id:'cancel',label:t('agentPickerCancel'),disabled:busy,onClick:()=>void act('dismiss')},...reconnect]}}/>;
  const selected=frame.options[frame.selected],confirmed=!!armed&&armed.signature===signature&&armed.choice===selected.choice&&matches(armed);
  const finalLabels={both:'agentRewindConfirmBoth',conversation:'agentRewindConfirmConversation',code:'agentRewindConfirmCode',cancel:'agentRewindCancelRestore'} as const;
  const actions:DockAction[]=[
    ...selected.number>1?[{id:'previous',label:t('agentRewindPreviousOption'),disabled:busy,onClick:()=>void act('move',selected.number-1)}]:[],
    ...selected.number<(frame.code?6:4)?[{id:'next',label:t('agentRewindNextOption'),disabled:busy,onClick:()=>void act('move',selected.number+1)}]:[],
    ...confirmed&&selected.choice in finalLabels?[{id:'confirm',label:t(finalLabels[selected.choice as keyof typeof finalLabels]),tone:'primary' as const,disabled:busy,onClick:()=>void act('confirm')}]:[],...reconnect,
  ];
  return <DialogDock sessionId={sessionId} dialog={{id:'claude-rewind-restore',title:t('agentRewindRestore'),body:[frame.prompt,frame.effect,...frame.warning?[frame.warning]:[]],options:frame.options.map((option,index)=>({label:option.label,current:index===frame.selected,disabled:busy,onSelect:()=>void act('select',option.number)})),status,alert:phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined,
    note:risky(selected.choice)&&!frame.fullWarning?t('agentRewindImpactClipped'):!choiceKeys[selected.choice]?t('agentRewindSummaryUnavailable'):confirmed&&risky(selected.choice)?t('agentRewindConfirmRisk'):undefined,actions}}/>;
}
