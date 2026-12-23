import {useEffect,useRef,useState} from 'react';
import {type AccessLease,type bindProtectedInvoke} from './access';
import DialogDock from './AgentDialogDock';
import {DIALOG_TEXT_BYTES} from './ChatTerminalInput';
import {validAbsolutePath} from './herdrCreate';
import {t,useUi} from './i18n/core';
import Modal from './Modal';
import './AgentNativeCodex.css';

type Invoke=ReturnType<typeof bindProtectedInvoke>;
type Question={id:string;header:string;question:string;options:{label:string;description:string}[];isOther:boolean;isSecret:boolean};
type Request={token:string;questions:Question[]};
type Event={type:'text';text:string}|({type:'question'}&Request)|{type:'questionClosed';token:string}
  |{type:'finished'|'blocked'|'closed'};
type Phase='review'|'starting'|'ready'|'running'|'blocked'|'ended';
type Entry={role:'user'|'agent';text:string};
const historyPageSize=40;

function Questions({request,busy,failed,answer}:{request:Request;busy:boolean;failed:boolean;answer:(token:string,answers:Record<string,string>)=>void}) {
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<Record<string,string>>({});
  const [secret,setSecret]=useState('');
  const question=request.questions[page];
  const other=question.isOther||!question.options.length;
  const progress={page:page+1,pages:request.questions.length};
  function select(value:string) {
    if(busy)return;
    const next={...selected,[question.id]:value};
    setSecret('');
    if(page+1===request.questions.length)answer(request.token,next);
    else {setSelected(next);setPage(page+1);}
  }
  const submit=t('agentAcpFormSubmit');
  return <DialogDock key={page} dialog={{
    id:`${request.token}:${question.id}`,title:question.header||t('agentNativeCodexQuestion'),body:[question.question],
    ...(request.questions.length>1?{progress}:{}),
    alert:failed?t('agentAcpFormRetry'):undefined,
    options:question.options.map(({label,description})=>({label,detail:description,current:selected[question.id]===label,disabled:busy,onSelect:()=>select(label)})),
    other:other&&!question.isSecret?{label:t('agentNativeCodexAnswer'),submit,disabled:busy,onSubmit:select}:undefined,
    children:other&&question.isSecret && <form className="agent-dialog-other" onSubmit={event=>{
      event.preventDefault();
      if(secret && new TextEncoder().encode(secret).length<=DIALOG_TEXT_BYTES)select(secret);
    }}>
      <input type="password" autoComplete="off" aria-label={t('agentNativeCodexAnswer')} value={secret} disabled={busy} onChange={event=>setSecret(event.target.value)}/>
      <button type="submit" disabled={busy||!secret||new TextEncoder().encode(secret).length>DIALOG_TEXT_BYTES}>{submit}</button>
    </form>,
    actions:page>0?[{id:'back',label:t('navigationBack'),disabled:busy,onClick:()=>{setSecret('');setPage(page-1);}}]:undefined,
  }}/>;
}

/** A separate, reviewed session using the exact live Codex request handles from the app-owned process. */
export default function AgentNativeCodex({hostSession,initialFolder,access,invoke,close,returnFocus}:{hostSession:string;initialFolder?:string;access:AccessLease;invoke:Invoke;close:()=>void;returnFocus:()=>HTMLElement|null}) {
  useUi();
  const [folder,setFolder]=useState(initialFolder??'');
  const [phase,setPhase]=useState<Phase>('review');
  const [draft,setDraft]=useState('');
  const [entries,setEntries]=useState<Entry[]>([]);
  const [historyPages,setHistoryPages]=useState(1);
  const [question,setQuestion]=useState<Request>();
  const [accepted,setAccepted]=useState(false);
  const [answering,setAnswering]=useState(false);
  const [answerFailed,setAnswerFailed]=useState(false);
  const [failed,setFailed]=useState(false);
  const alive=useRef(false), id=useRef<string|undefined>(undefined), token=useRef<string|undefined>(undefined);
  const starting=useRef(false), running=useRef(false), submitting=useRef(false);
  const editor=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{
    alive.current=true;
    return ()=>{
      alive.current=false;
      const current=id.current;
      id.current=undefined;
      token.current=undefined;
      if(current)void invoke('codex_native_close',{hostSession,id:current}).catch(()=>{});
    };
  },[hostSession,invoke]);
  const owns=(current:string)=>alive.current&&access.current()&&id.current===current;

  function append(role:Entry['role'],text:string) {
    if(!text)return;
    setEntries(previous=>{
      const last=previous.at(-1);
      return role==='agent'&&last?.role==='agent'
        ? [...previous.slice(0,-1),{role,text:last.text+text}]
        : [...previous,{role,text}];
    });
  }
  function clearQuestion() {
    token.current=undefined;
    submitting.current=false;
    setQuestion(undefined);
    setAnswering(false);
    setAnswerFailed(false);
  }
  function end(current:string,error=false) {
    if(!owns(current))return;
    id.current=undefined;
    running.current=false;
    clearQuestion();
    setFailed(error);
    setPhase('ended');
    void invoke('codex_native_close',{hostSession,id:current}).catch(()=>{});
  }
  async function follow(current:string) {
    try {
      while(owns(current)){
        const event=await invoke<Event>('codex_native_next',{hostSession,id:current});
        if(!owns(current))return;
        switch(event.type){
          case 'text':append('agent',event.text);break;
          case 'question':
            if(!event.questions.length)throw new Error('Missing Codex questions');
            token.current=event.token;
            submitting.current=false;
            setAnswering(false);
            setAnswerFailed(false);
            setQuestion(event);
            break;
          case 'questionClosed':if(token.current===event.token)clearQuestion();break;
          case 'finished':running.current=false;clearQuestion();setPhase('ready');break;
          case 'blocked':end(current);setPhase('blocked');return;
          case 'closed':end(current);return;
        }
      }
    }catch{end(current,true);}
  }
  async function open() {
    if(!alive.current||!access.current()||starting.current||!validAbsolutePath(folder))return;
    starting.current=true;
    setFailed(false);
    setPhase('starting');
    try {
      const opened=await invoke<{id:string}>('codex_native_open',{hostSession,cwd:folder});
      if(!alive.current||!access.current()){
        void invoke('codex_native_close',{hostSession,id:opened.id}).catch(()=>{});
        return;
      }
      id.current=opened.id;
      await invoke('codex_native_start',{hostSession,id:opened.id});
      if(!owns(opened.id))return;
      setPhase('ready');
      void follow(opened.id);
    }catch{
      const current=id.current;
      if(current)end(current,true);
      if(alive.current&&access.current()){setFailed(true);setPhase('review');}
    }
    finally{starting.current=false;}
  }
  async function send() {
    const current=id.current,text=draft;
    if(!current||!owns(current)||phase!=='ready'||running.current||token.current||!text.trim())return;
    running.current=true;
    setPhase('running');
    setAccepted(false);
    append('user',text);
    try {
      await invoke('codex_native_send',{hostSession,id:current,text});
      if(owns(current)){setAccepted(true);setDraft(value=>value===text?'':value);}
    }catch{end(current,true);}
  }
  async function stop() {
    const current=id.current;
    if(!current||!owns(current)||!running.current)return;
    try {await invoke('codex_native_stop',{hostSession,id:current});}
    catch{end(current,true);}
  }
  async function answer(request:string,answers:Record<string,string>) {
    const current=id.current;
    if(!current||!owns(current)||token.current!==request||submitting.current)return;
    submitting.current=true;
    setAnswering(true);
    setAnswerFailed(false);
    try {
      const accepted=await invoke<boolean>('codex_native_answer',{hostSession,id:current,token:request,answers});
      if(!owns(current)||token.current!==request)return;
      if(accepted)clearQuestion();
      else {
        submitting.current=false;
        setAnswering(false);
        setAnswerFailed(true);
      }
    }catch{if(owns(current)&&token.current===request)end(current,true);}
  }
  useEffect(()=>{
    if(!question&&(phase==='ready'||phase==='running'))editor.current?.focus({preventScroll:true});
  },[question,phase]);

  const firstVisible=Math.max(0,entries.length-historyPages*historyPageSize);
  return <Modal title={t('agentNativeCodexTitle')} close={close} step={phase==='review'||phase==='starting'?'review':'conversation'} returnFocus={returnFocus}>
    {phase==='review'||phase==='starting'?<form className="agent-native-codex-review" onSubmit={event=>{event.preventDefault();void open();}}>
      <p>{t('agentNativeCodexReview')}</p>
      <label>{t('agentNativeCodexFolder')}<input value={folder} disabled={phase==='starting'} onChange={event=>setFolder(event.target.value)} required/></label>
      {failed&&<p role="alert">{t('agentNativeCodexUnavailable')}</p>}
      <button type="submit" className="primary-button" disabled={phase==='starting'||!validAbsolutePath(folder)}>{t(phase==='starting'?'agentNativeCodexStarting':'agentNativeCodexStart')}</button>
    </form>:<div className="agent-native-codex">
      {firstVisible>0&&<button type="button" onClick={()=>setHistoryPages(pages=>pages+1)}>{t('chatHistoryOlder')}</button>}
      {entries.length>0&&<ol className="agent-native-codex-transcript" aria-label={t('agentNativeCodexConversation')} aria-live="polite">
        {entries.slice(firstVisible).map(({role,text},index)=><li key={firstVisible+index}><strong>{role==='user'?t('agentAcpYou'):'Codex'}</strong><p>{text}</p></li>)}
      </ol>}
      {phase==='blocked'&&<p role="alert">{t('agentNativeCodexBlocked')}</p>}
      {phase==='ended'&&<p role={failed?'alert':'status'}>{t(failed?'agentNativeCodexUnavailable':'agentNativeCodexEnded')}</p>}
      {question&&<Questions key={question.token} request={question} busy={answering} failed={answerFailed} answer={answer}/>}
      {phase==='running'&&<button type="button" disabled={!accepted} onClick={()=>void stop()}>{t('agentStop')}</button>}
      <form className="agent-native-codex-editor" hidden={!!question} onSubmit={event=>{event.preventDefault();void send();}}>
        <textarea ref={editor} aria-label={t('agentAcpMessage')} value={draft} onChange={event=>setDraft(event.target.value)}/>
        <button className="primary-button" type="submit" disabled={phase!=='ready'||!draft.trim()}>{t('agentComposerSend')}</button>
      </form>
    </div>}
  </Modal>;
}
