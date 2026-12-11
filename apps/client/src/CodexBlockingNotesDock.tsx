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
export default function CodexBlockingNotesDock({block,last,screen,dock,answerer,available,noteSupported,connectionStatus,reconnect,onSubmitted}: {
  block?:BlockingNotesScreen;last:BlockingNotesScreen;screen:ScreenSource;dock?:string;answerer?:DialogAnswerer;available:boolean;noteSupported:boolean;connectionStatus?:string;reconnect:readonly {id:string;label:string;disabled?:boolean;onClick:()=>void}[];onSubmitted?:(source?:ScreenSource)=>void;
}) {
  const [noteMode,setNoteMode]=useState(false),[phase,setPhase]=useState<Phase>('idle'),[armedIdentity,setArmedIdentity]=useState<string>();
  const flight=useRef(false);
  const current=useRef({block,screen,answerer,available,noteSupported});current.current={block,screen,answerer,available,noteSupported};
  useEffect(()=>{setArmedIdentity(undefined);setNoteMode(false);if(!flight.current)setPhase('idle');const timer=setTimeout(()=>setArmedIdentity(last.identity),400);return()=>clearTimeout(timer);},[last.identity,screen]);
  const busy=armedIdentity!==last.identity||!block||!available||phase==='sending'||flight.current;
  async function act(action:'choose'|'open'|'clear'|'type'|'submit'|'navigate',choice?:number,text?:string) {
    const {block:shown,screen:source,answerer:answer,available:ready,noteSupported:notes}=current.current;
    if(!shown||!ready||!answer||armedIdentity!==shown.identity||flight.current||(action!=='choose'&&!notes))return;
    flight.current=true;setPhase('sending');onSubmitted?.(undefined);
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
      if(action==='navigate'){
        const next=choice===1,page=now.page,target=(page?.number??0)+(next?1:-1);
        if(!page||!now.navigable||target<1||target>page.total){setPhase('stale');return;}
        if(!await answer({kind:'navigate_blocking_question',next,seen:now.rows})){setPhase('failed');return;}
        for(let attempt=0;attempt<20;attempt++){
          await pause(150);const after=await read();
          if(current.current.screen!==source||!after){setPhase('stale');return;}
          if(after.page?.total===page.total&&after.page.number===target){setPhase('idle');return;}
          if(after.identity!==now.identity){setPhase('stale');return;}
        }
        setPhase('still');return;
      }
      // A revisited saved note is visible but not focused. Make it the exact editor first, before clearing or submitting.
      if((action==='clear'||action==='submit')&&now.stored){
        const value=now.value,selected=now.dialog.highlighted;
        if(!await answer({kind:'toggle_blocking_notes',seen:now.rows})){setPhase('failed');return;}
        now=await wait(next=>next.notes&&!next.stored&&next.value===value&&next.dialog.highlighted===selected);
        if(!now){setPhase('still');return;}
      }
      if(action==='choose'||action==='open'){
        if(now.notes||(action==='open'&&now.confirmation!==undefined)||choice===undefined||choice<0||choice>=now.dialog.options.length){setPhase('stale');return;}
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
        if(!now.notes||now.stored||now.value!==undefined||!text?.trim()||text==='Add notes'){setPhase('stale');return;}
        const selected=now.dialog.highlighted;
        if(!await answer({kind:'type_blocking_notes',text,seen:now.rows})){setPhase('failed');return;}
        now=await wait(next=>next.notes&&next.dialog.highlighted===selected&&next.value===text);
        if(!now){setPhase('still');return;}
      } else if(!now.notes||now.value===undefined){setPhase('stale');return;}
      if(!scope()||!await answer({kind:'pick_blocking_question',rows:0,enter:true,seen:now.rows})){setPhase('failed');return;}
      const final=now.page?.number===now.page?.total&&!!now.page||now.confirmation!==undefined&&now.dialog.options[now.dialog.highlighted]?.label==='Proceed';
      if(final&&current.current.screen===source)onSubmitted?.(source);
      // An acknowledged Enter is not a receipt; a matching screen can stay open. Never resend it automatically.
      for(let attempt=0;attempt<20;attempt++){
        await pause(150);const next=await read();if(!next||!exact(next,now)){setPhase('idle');return;}
      }
      setPhase('still');
    } catch {setPhase('failed');} finally {flight.current=false;}
  }
  const shown=block??last,selected=shown.dialog.highlighted,custom=selected===shown.dialog.options.length-1;
  const unavailable=(shown.notes||shown.confirmation!==undefined)&&!noteSupported?t('agentDialogUnavailable'):connectionStatus;
  const submitLabel=t(shown.submitAll?'agentQuestionSubmitAnswers':'agentAsyncQuestionSubmit');
  const navigation=shown.navigable&&shown.page?[...shown.page.number>1?[{id:'previous',label:t('agentAsyncQuestionPrevious'),disabled:busy||!noteSupported,onClick:()=>void act('navigate',-1)}]:[],...shown.page.number<shown.page.total?[{id:'next',label:t('agentAsyncQuestionNext'),disabled:busy||!noteSupported,onClick:()=>void act('navigate',1)}]:[]]:[];
  return <DialogDock sessionId={dock} dialog={{
    id:'codex-blocking:'+shown.identity,title:shown.dialog.title,label:t('chatQuestionTitle'),body:shown.dialog.body,
    options:shown.dialog.options.map((option,index)=>({...option,current:index===selected,disabled:busy||shown.notes||(noteMode&&!noteSupported),onSelect:()=>void act(noteMode?'open':'choose',index)})),
    other:shown.notes&&shown.value===undefined?{label:t(custom?'agentAsyncQuestionCustomAnswer':'agentBlockingNotesText'),submit:submitLabel,disabled:busy||!noteSupported,onSubmit:text=>void act('type',undefined,text)}:undefined,
    note:shown.notes&&shown.value!==undefined?shown.value:noteMode?t('agentBlockingNotesChoose'):shown.submitAll?t('agentBlockingSubmitAllHint'):undefined,
    status:!block?t('agentAsyncQuestionUnreadable'):unavailable,alert:phase!=='idle'&&phase!=='sending'?phaseNote(phase):undefined,
    actions:shown.confirmation!==undefined?[...reconnect]:shown.notes?[
      ...shown.value!==undefined?[{id:'submit',label:submitLabel,disabled:busy||!noteSupported,onClick:()=>void act('submit')}]:[],
      {id:'clear',label:t('agentBlockingNotesClear'),disabled:busy||!noteSupported,onClick:()=>void act('clear')},...navigation,...reconnect
    ]:[{id:'notes',label:t(noteMode?'agentPickerRememberCancel':'agentBlockingNotesOpen'),disabled:busy||!noteSupported,onClick:()=>setNoteMode(!noteMode)},...navigation,...reconnect],
  }}/>;
}
