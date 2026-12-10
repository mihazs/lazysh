import {useEffect,useRef,useState} from 'react';
import DialogDock from './AgentDialogDock';
import {phaseNote,type Phase} from './AgentFormDock';
import type {ScreenSource} from './AgentPickerDock';
import type {DialogAnswerer} from './ChatTerminalInput';
import {readScreen} from './agentQuestionPage';
import {readCodexBlockingNotes,type BlockingNotesScreen} from './agentDialogLiftCodexBlocking';
import {t} from './i18n/core';

const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const exact=(a:BlockingNotesScreen,b:BlockingNotesScreen)=>a.rows.length===b.rows.length&&a.rows.every((row,index)=>row===b.rows[index]);

/** Codex's separate blocking notes editor. Only a proven current question can move, toggle, type, or submit. */
export default function CodexBlockingNotesDock({block,last,screen,dock,answerer,available,noteSupported,connectionStatus,reconnect}: {
  block?:BlockingNotesScreen;last:BlockingNotesScreen;screen:ScreenSource;dock?:string;answerer?:DialogAnswerer;available:boolean;noteSupported:boolean;connectionStatus?:string;reconnect:readonly {id:string;label:string;disabled?:boolean;onClick:()=>void}[];
}) {
  const [noteMode,setNoteMode]=useState(false),[phase,setPhase]=useState<Phase>('idle'),[armed,setArmed]=useState(false);
  const flight=useRef(false);
  const current=useRef({block,screen,answerer,available,noteSupported});current.current={block,screen,answerer,available,noteSupported};
  useEffect(()=>{setArmed(false);setNoteMode(false);setPhase('idle');const timer=setTimeout(()=>setArmed(true),400);return()=>clearTimeout(timer);},[last.identity,screen]);
  const busy=!armed||!block||!available||phase==='sending';
  async function act(action:'choose'|'open'|'clear'|'type'|'submit',choice?:number,text?:string) {
    const {block:shown,screen:source,answerer:answer,available:ready,noteSupported:notes}=current.current;
    if(!shown||!ready||!answer||!armed||flight.current||(action!=='choose'&&!notes))return;
    flight.current=true;setPhase('sending');
    const read=async()=>readCodexBlockingNotes(await readScreen(source));
    const scope=()=>current.current.screen===source&&current.current.block?.identity===shown.identity;
    const wait=async(test:(next:BlockingNotesScreen)=>boolean)=>{
      for(let attempt=0;attempt<20;attempt++){
        await pause(150);const next=await read();
        if(!next||next.identity!==shown.identity||!scope())return undefined;
        if(test(next))return next;
      }
      return undefined;
    };
    try {
      let now=await read();
      if(!now||!exact(now,shown)||!scope()){setPhase('stale');return;}
      if(action==='choose'||action==='open'){
        if(now.notes||choice===undefined||choice<0||choice>=now.dialog.options.length){setPhase('stale');return;}
        const delta=choice-now.dialog.highlighted;
        if(delta){
          if(!await answer({kind:'pick_blocking_question',rows:delta,enter:false,seen:now.rows})){setPhase('failed');return;}
          now=await wait(next=>!next.notes&&next.dialog.highlighted===choice);
          if(!now){setPhase('notMoved');return;}
        }
        if(action==='open'){
          if(!await answer({kind:'toggle_blocking_notes',seen:now.rows})){setPhase('failed');return;}
          setPhase(await wait(next=>next.notes&&next.dialog.highlighted===choice)?'idle':'still');setNoteMode(false);return;
        }
      } else if(action==='clear'){
        if(!now.notes||!await answer({kind:'toggle_blocking_notes',seen:now.rows})){setPhase('failed');return;}
        setPhase(await wait(next=>!next.notes)?'idle':'still');return;
      } else if(action==='type'){
        if(!now.notes||now.value!==undefined||!text?.trim()||text==='Add notes'){setPhase('stale');return;}
        const selected=now.dialog.highlighted;
        if(!await answer({kind:'type_blocking_notes',text,seen:now.rows})){setPhase('failed');return;}
        now=await wait(next=>next.notes&&next.dialog.highlighted===selected&&next.value===text);
        if(!now){setPhase('still');return;}
      } else if(!now.notes||now.value===undefined){setPhase('stale');return;}
      if(!scope()||!await answer({kind:'pick_blocking_question',rows:0,enter:true,seen:now.rows})){setPhase('failed');return;}
      // An acknowledged Enter is not a receipt; a matching screen can stay open. Never resend it automatically.
      for(let attempt=0;attempt<20;attempt++){
        await pause(150);const next=await read();if(!next||!exact(next,now)){setPhase('idle');return;}
      }
      setPhase('still');
    } catch {setPhase('failed');} finally {flight.current=false;}
  }
  const shown=block??last,selected=shown.dialog.highlighted,custom=selected===shown.dialog.options.length-1;
  const unavailable=shown.notes&&!noteSupported?t('agentDialogUnavailable'):connectionStatus;
  return <DialogDock sessionId={dock} dialog={{
    id:'codex-blocking:'+shown.identity,title:shown.dialog.title,label:t('chatQuestionTitle'),body:shown.dialog.body,
    options:shown.dialog.options.map((option,index)=>({...option,current:index===selected,disabled:busy||shown.notes||(noteMode&&!noteSupported),onSelect:()=>void act(noteMode?'open':'choose',index)})),
    other:shown.notes&&shown.value===undefined?{label:t(custom?'agentAsyncQuestionCustomAnswer':'agentBlockingNotesText'),submit:t('agentAsyncQuestionSubmit'),disabled:busy||!noteSupported,onSubmit:text=>void act('type',undefined,text)}:undefined,
    note:shown.notes&&shown.value!==undefined?shown.value:noteMode?t('agentBlockingNotesChoose'):undefined,
    status:!block?t('agentAsyncQuestionUnreadable'):unavailable,alert:phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined,
    actions:shown.notes?[
      ...shown.value!==undefined?[{id:'submit',label:t('agentAsyncQuestionSubmit'),disabled:busy||!noteSupported,onClick:()=>void act('submit')}]:[],
      {id:'clear',label:t('agentBlockingNotesClear'),disabled:busy||!noteSupported,onClick:()=>void act('clear')},...reconnect
    ]:[{id:'notes',label:t(noteMode?'agentPickerRememberCancel':'agentBlockingNotesOpen'),disabled:busy||!noteSupported,onClick:()=>setNoteMode(!noteMode)},...reconnect],
  }}/>;
}
