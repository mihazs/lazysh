import {useEffect,useRef,useState} from 'react';
import {accessSnapshot,type bindProtectedInvoke,type AccessLease} from './access';
import {t,useUi} from './i18n/core';
import AgentAcpForm from './AgentAcpForm';
import type {FormRequest} from './AgentAcpForm';

type Invoke = ReturnType<typeof bindProtectedInvoke>;
type Handle = {id:string;sessionId:string;entries?:Entry[]};
type Entry = {role:'user'|'agent'|'tool';text:string};
type Permission = {token:string;title:string;toolCallId:string;input:unknown;options:{id:string;name:string;kind:'allow_once'|'reject_once'}[];expiresInSeconds:number};
const LIMIT = 200_000;
// One ACP frame carries this much (UTF-8 bytes); the native side sends a longer prompt in parts.
const FRAME_PROMPT_BYTES = 32 * 1024;
// `agy` 1.6.4 cuts a user request at 192,000 bytes, its own wrapper (about 400) included, and answers as
// if it had read it all. `antigravity_acp_real_cli.rs` measures that cut.
const PROVIDER_PROMPT_BYTES = 191_000;
type RestoreReceipt = {id:string;expires:number};
const remembered = new Map<string,Promise<RestoreReceipt|undefined>>();

/** A new ACP conversation belongs to this selected host and project, not the terminal's reported session. */
export default function AgentAntigravity({hostSession,cwd,owner,access,invoke}:{hostSession:string;cwd:string;owner:string;access:AccessLease;invoke:Invoke}) {
  useUi();
  const [state,setState]=useState<'idle'|'starting'|'ready'|'busy'|'cancelling'|'reconnecting'|'error'>('idle');
  const [draft,setDraft]=useState('');
  const [restoreReceipt,setRestoreReceipt]=useState<RestoreReceipt>();
  const [notice,setNotice]=useState<'done'|'cancelled'|'ended'|'resumed'|'replayed'|'unavailable'|'historyUnavailable'|'companionOutdated'>();
  const [entries,setEntries]=useState<Entry[]>([]);
  const [permission,setPermission]=useState<Permission>();
  const [form,setForm]=useState<FormRequest>();
  const [formBusy,setFormBusy]=useState(false),[formError,setFormError]=useState(false);
  const pending=useRef<string|undefined>(undefined),deciding=useRef(false);
  // The last prompt, to give back if its turn fails. A long one also rules out reloading history:
  // the provider may replay it as one line that no frame can hold.
  const sent=useRef(''), long=useRef(false), [longSent,setLongSent]=useState(false);
  const alive=useRef(false), handle=useRef<Handle|undefined>(undefined), opening=useRef(false), flight=useRef(false), cancelling=useRef(false), reconnecting=useRef<"resume"|"history"|undefined>(undefined);
  const historyKey=JSON.stringify([accessSnapshot().epoch,hostSession,owner,cwd]);
  useEffect(()=>{
    let mounted=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    setRestoreReceipt(undefined);
    void remembered.get(historyKey)?.then(receipt=>{
      if(!mounted || !receipt || receipt.expires<=Date.now())return;
      setRestoreReceipt(receipt);
      timer=setTimeout(()=>setRestoreReceipt(undefined),receipt.expires-Date.now());
    });
    return ()=>{mounted=false;clearTimeout(timer);};
  },[historyKey]);
  useEffect(()=>{
    alive.current=true;
    return ()=>{
      alive.current=false;
      const current=handle.current;
      handle.current=undefined;pending.current=undefined;
      if(!current)return;
      const remember=access.current()&&!flight.current&&!reconnecting.current&&!long.current;
      const closed=invoke<number|null>('acp_close',{hostSession,id:current.id,...(remember?{remember:true}:{})});
      if(remember) {
        remembered.delete(historyKey);
        const closingAt=Date.now();
        remembered.set(historyKey,closed.then(seconds=>seconds?{id:current.id,expires:closingAt+seconds*1000}:undefined,()=>undefined));
        if(remembered.size>4)remembered.delete(remembered.keys().next().value!);
      } else void closed.catch(()=>{});
    };
  },[hostSession,historyKey,access,invoke]);
  const owns=(id:string)=>alive.current && access.current() && handle.current?.id===id;
  function append(role:Entry['role'],text:string) {
    if(!text)return;
    setEntries(previous=>{
      const next=previous.slice();
      if(role==='agent' && next.at(-1)?.role==='agent') {
        const last=next.pop()!;
        next.push({role,text:(last.text+text).slice(-LIMIT)});
      } else next.push({role,text:text.slice(0,LIMIT)});
      if(next.length>200)next.splice(0,next.length-200);
      let remaining=LIMIT;
      return next.reverse().filter(item=>{remaining-=item.text.length;return remaining>=0;}).reverse();
    });
  }
  function fail() {
    if(flight.current)setDraft(sent.current);
    handle.current=undefined;flight.current=false;setState('error');
  }
  async function follow(current:Handle) {
    try {
      while(owns(current.id)) {
        const frame=await invoke<{type?:string;sessionId?:string;event?:{params?:{update?:{sessionUpdate?:string;title?:string;status?:string;content?:{type?:string;text?:string}}}};result?:{stopReason?:string};request?:Permission & FormRequest & {reason?:string};entries?:Entry[]}>('acp_next',{hostSession,id:current.id});
        if(!owns(current.id))return;
        if(frame.sessionId!==current.sessionId)throw new Error('session mismatch');
        if(frame.type==='update') {
          const update=frame.event?.params?.update;
          if(update?.sessionUpdate==='agent_message_chunk' && update.content?.type==='text' && typeof update.content.text==='string')append('agent',update.content.text);
          else if(update?.sessionUpdate==='tool_call' && typeof update.title==='string')append('tool',t('agentAcpTool',{title:update.title.slice(0,500)}));
          else if(update?.sessionUpdate==='tool_call_update' && typeof update.status==='string')append('tool',t('agentAcpToolStatus',{status:update.status.slice(0,100)}));
        } else if(frame.type==='permission') {
          const request=frame.request;
          if(!flight.current || cancelling.current || pending.current || !request || typeof request.token!=='string' || typeof request.title!=='string' || typeof request.toolCallId!=='string' || !Array.isArray(request.options) || !request.options.length || !request.options.every(option=>typeof option.id==='string' && typeof option.name==='string' && (option.kind==='allow_once'||option.kind==='reject_once')) || !Number.isFinite(request.expiresInSeconds) || request.expiresInSeconds<=0 || request.expiresInSeconds>60)throw new Error('invalid permission');
          pending.current=request.token;deciding.current=false;setPermission(request);
        } else if(frame.type==='permissionClosed') {
          if(frame.request?.token===pending.current){pending.current=undefined;setPermission(undefined);}
        } else if(frame.type==='form') {
          const request=frame.request;
          if(!flight.current || cancelling.current || pending.current || !request || typeof request.token!=='string' || typeof request.message!=='string' || !request.schema || typeof request.schema.properties!=='object' || request.schema.properties===null || !Number.isFinite(request.expiresInSeconds) || request.expiresInSeconds<=0 || request.expiresInSeconds>60)throw new Error('invalid form');
          pending.current=request.token;deciding.current=false;setFormError(false);setFormBusy(false);setForm(request);
        } else if(frame.type==='formClosed') {
          if(frame.request?.token===pending.current){pending.current=undefined;setForm(undefined);}
        } else if(frame.type==='finished') {
          pending.current=undefined;setPermission(undefined);setForm(undefined);flight.current=false;cancelling.current=false;setNotice(frame.result?.stopReason==='cancelled'?'cancelled':frame.result?.stopReason==='end_turn'?'done':'ended');setState('ready');
        } else if(frame.type==='replayed') {
          if(reconnecting.current!=='history' || !Array.isArray(frame.entries) || frame.entries.length>256 ||
            !frame.entries.every(entry=>entry && (entry.role==='user'||entry.role==='agent') && typeof entry.text==='string'))throw new Error('invalid replay');
          setEntries(frame.entries);reconnecting.current=undefined;setNotice('replayed');setState('ready');
        } else if(frame.type==='resumed' || frame.type==='resumeUnavailable') {
          if(!reconnecting.current || (frame.type==='resumed' && reconnecting.current!=='resume'))throw new Error('unexpected resume');
          setNotice(frame.type==='resumed'?'resumed':reconnecting.current==='history'?'historyUnavailable':'unavailable');reconnecting.current=undefined;setState('ready');
        } else if(frame.type!=='accepted')throw new Error('invalid frame');
      }
    } catch {
      if(owns(current.id)){fail();pending.current=undefined;setPermission(undefined);setForm(undefined);void invoke('acp_close',{hostSession,id:current.id}).catch(()=>{});}
    }
  }
  async function start(restore=false) {
    if(!alive.current || !access.current() || opening.current || (state!=='idle' && state!=='error'))return;
    opening.current=true;pending.current=undefined;setPermission(undefined);setForm(undefined);setEntries([]);setNotice(undefined);long.current=false;setLongSent(false);flight.current=false;cancelling.current=false;reconnecting.current=undefined;setState('starting');
    try {
      remembered.delete(historyKey);
      const previous=restore && restoreReceipt && restoreReceipt.expires>Date.now()?restoreReceipt.id:undefined;
      if(!alive.current || !access.current())return;
      if(restore&&!previous)throw new Error('history unavailable');
      const result=await invoke<Handle>('acp_open',{hostSession,cwd,permissions:true,...(previous?{previous}:{})});
      if(!result || typeof result.id!=='string' || typeof result.sessionId!=='string' || !result.id || !result.sessionId) {
        if(result && typeof result.id==='string' && result.id)void invoke('acp_close',{hostSession,id:result.id}).catch(()=>{});
        throw new Error('invalid session');
      }
      if(!alive.current || !access.current()){void invoke('acp_close',{hostSession,id:result.id}).catch(()=>{});return;}
      if(previous) {
        if(!Array.isArray(result.entries) || !result.entries.every(entry=>entry && (entry.role==='agent'||entry.role==='user') && typeof entry.text==='string')){
          void invoke('acp_close',{hostSession,id:result.id}).catch(()=>{});
          throw new Error('invalid restored history');
        }
        setEntries(result.entries);setNotice('replayed');
      }
      handle.current=result;setState('ready');void follow(result);
    } catch {if(alive.current && access.current())setState('error');}
    finally {opening.current=false;}
  }
  const tooLong=new TextEncoder().encode(draft.trim()).length>PROVIDER_PROMPT_BYTES;
  async function submit() {
    const current=handle.current, text=draft.trim();
    if(!current || !owns(current.id) || flight.current || !text)return;
    const whole=draft, parts=new TextEncoder().encode(text).length>FRAME_PROMPT_BYTES;
    flight.current=true;sent.current=whole;setNotice(undefined);setState('busy');setDraft('');append('user',text);
    try {
      await invoke('acp_prompt',{hostSession,id:current.id,text});
      if(parts){long.current=true;setLongSent(true);}
    } catch (error) {
      if(!owns(current.id))return;
      // Refused before anything was sent: the conversation and the message both stay.
      if(error && typeof error==='object' && 'kind' in error && error.kind==='companion_outdated'){
        flight.current=false;setEntries(previous=>previous.slice(0,-1));setDraft(whole);setNotice('companionOutdated');setState('ready');
      } else {fail();void invoke('acp_close',{hostSession,id:current.id}).catch(()=>{});}
    }
  }
  async function reconnect(history=false) {
    const current=handle.current;
    if(!current || !owns(current.id) || flight.current || opening.current || state!=='ready')return;
    opening.current=true;reconnecting.current=history?'history':'resume';setNotice(undefined);setState('reconnecting');
    try {await invoke('acp_resume',{hostSession,id:current.id,...(history?{history:true}:{})});}
    catch {if(owns(current.id)){handle.current=undefined;reconnecting.current=undefined;setState('error');void invoke('acp_close',{hostSession,id:current.id}).catch(()=>{});}}
    finally {opening.current=false;}
  }
  async function cancel() {
    const current=handle.current;
    if(!current || !owns(current.id) || !flight.current || cancelling.current)return;
    cancelling.current=true;pending.current=undefined;setPermission(undefined);setForm(undefined);setState('cancelling');
    try {await invoke('acp_cancel',{hostSession,id:current.id});}
    catch {if(owns(current.id)){handle.current=undefined;flight.current=false;setState('error');void invoke('acp_close',{hostSession,id:current.id}).catch(()=>{});}}
  }
  async function decide(option:string) {
    const current=handle.current, request=permission;
    if(!current || !request || !owns(current.id) || !flight.current || cancelling.current || deciding.current || pending.current!==request.token || !request.options.some(item=>item.id===option))return;
    deciding.current=true;pending.current=undefined;setPermission(undefined);
    try {await invoke('acp_decide',{hostSession,id:current.id,token:request.token,option});}
    catch {if(owns(current.id)){handle.current=undefined;flight.current=false;setState('error');void invoke('acp_close',{hostSession,id:current.id}).catch(()=>{});}}
  }
  async function answerForm(action:'accept'|'decline'|'cancel',content?:Record<string,unknown>) {
    const current=handle.current, request=form;
    if(!current || !request || !owns(current.id) || !flight.current || cancelling.current || deciding.current || pending.current!==request.token)return;
    deciding.current=true;setFormBusy(true);setFormError(false);
    try {
      await invoke('acp_answer_form',{hostSession,id:current.id,token:request.token,action,...(content===undefined?{}:{content})});
      if(owns(current.id) && pending.current===request.token){pending.current=undefined;setForm(undefined);}
    } catch (error) {
      if(owns(current.id) && pending.current===request.token) {
        if(error && typeof error==='object' && 'kind' in error && error.kind==='invalid_form_answer'){deciding.current=false;setFormError(true);}
        else {handle.current=undefined;pending.current=undefined;setForm(undefined);flight.current=false;setState('error');void invoke('acp_close',{hostSession,id:current.id}).catch(()=>{});}
      }
    } finally {if(owns(current.id) && pending.current===request.token)setFormBusy(false);}
  }
  useEffect(()=>{
    if(!form)return;
    const timer=setTimeout(()=>{if(pending.current===form.token){pending.current=undefined;setForm(undefined);}},form.expiresInSeconds*1000);
    return()=>clearTimeout(timer);
  },[form]);
  useEffect(()=>{
    if(!permission)return;
    const timer=setTimeout(()=>{if(pending.current===permission.token)void cancel();},permission.expiresInSeconds*1000);
    return()=>clearTimeout(timer);
  },[permission]);
  return <section aria-label={t('agentAcpTitle')} className="agent-view-fallback">
    <h3>{t('agentAcpTitle')}</h3><p>{t('agentAcpSeparate',{path:cwd})}</p><p>{t('agentAcpPermission')}</p><p>{t('agentAcpQuestions')}</p>
    {state==='idle' && <>
      <button type="button" onClick={()=>void start()}>{t('agentAcpStart')}</button>
      {restoreReceipt && <button type="button" onClick={()=>void start(true)}>{t('agentAcpRestore')}</button>}
    </>}
    {state==='starting' && <p role="status">{t('agentAcpStarting')}</p>}
    {notice && <p role="status">{t(notice==='done'?'agentAcpDone':notice==='cancelled'?'agentAcpCancelled':notice==='resumed'?'agentAcpResumed':notice==='replayed'?'agentAcpReplayed':notice==='unavailable'?'agentAcpResumeUnavailable':notice==='historyUnavailable'?'agentAcpHistoryUnavailable':notice==='companionOutdated'?'agentAcpCompanionOutdated':'agentAcpEnded')}</p>}
    {state==='reconnecting' && <p role="status">{t('agentAcpReconnecting')}</p>}
    {state==='ready' && <p>{t('agentAcpResumeNote')}</p>}
    {state==='error' && <><p role="alert">{t('agentAcpError')}</p><p>{t('agentAcpSetupHint')}</p><button type="button" onClick={()=>void start()}>{t('agentAcpRetry')}</button></>}
    {entries.length>0 && <div aria-live="polite">{entries.map((entry,index)=><p key={index}>{entry.role!=='tool' && <strong>{entry.role==='user'?t('agentAcpYou'):t('agentAcpAgent')}: </strong>}{entry.text}</p>)}</div>}
    {permission && <div role="group" aria-label={t('agentAcpPermissionRequest')}><h4>{permission.title}</h4><p>{t('agentAcpToolId',{id:permission.toolCallId})}</p><pre>{JSON.stringify(permission.input,null,2)}</pre><div className="button-row">{permission.options.map(option=><button type="button" key={option.id} onClick={()=>void decide(option.id)}>{t(option.kind==='allow_once'?'agentAcpAllow':'agentAcpReject')}: {option.name}</button>)}<button type="button" onClick={()=>void cancel()}>{t('agentAcpDismiss')}</button></div></div>}
    {form && <AgentAcpForm key={form.token} request={form} busy={formBusy} submitError={formError} onAnswer={(action,content)=>void answerForm(action,content)}/>}
    {(state==='ready'||state==='busy'||state==='cancelling') && <div className="button-row">
      <label>{t('agentAcpMessage')}<textarea value={draft} onChange={event=>setDraft(event.target.value)} disabled={state!=='ready'}/></label>
      <button type="button" disabled={state!=='ready'||!draft.trim()||tooLong} onClick={()=>void submit()}>{t('agentAcpSend')}</button>
      {tooLong && <p role="alert">{t('agentAcpTooLong')}</p>}
      {state==='ready' && <>
        <button type="button" onClick={()=>void reconnect()}>{t('agentAcpReconnect')}</button>
        {!longSent && <button type="button" onClick={()=>void reconnect(true)}>{t('agentAcpReloadHistory')}</button>}
      </>}
      {(state==='busy'||state==='cancelling') && <button type="button" disabled={state==='cancelling'} onClick={()=>void cancel()}>{t('agentAcpCancel')}</button>}
    </div>}
  </section>;
}
