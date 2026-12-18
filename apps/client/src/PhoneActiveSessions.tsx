import {useEffect,useState} from 'react';
import {t,useUi} from './i18n/core';
import type {LiveSession} from './terminal';
import './PhoneActiveSessions.css';

type Card=Pick<LiveSession,'id'|'name'|'destination'|'connected'|'local'|'mosh'|'et'|'adapter'>;
const transportTag=(session:Card)=>session.local?'Local':session.mosh?'Mosh':session.et?'ET':'SSH';
function lastLine(session:Card) {
  const read=session.adapter.readRows;
  if(!read)return '';
  const {length}=session.adapter.viewport(),rows=read.call(session.adapter,Math.max(0,length-24),24);
  return rows.map(row=>row.trim()).filter(Boolean).pop()??'';
}
function SessionCard({session,onChoose}:{session:Card;onChoose:(id:string)=>void}) {
  const [line,setLine]=useState(()=>lastLine(session));
  useEffect(()=>{
    setLine(lastLine(session));
    const subscription=session.adapter.subscribe(()=>setLine(lastLine(session)),['output']);
    return()=>subscription.dispose();
  },[session]);
  return <li><button type="button" aria-label={t('homeOpenActiveValue1',{value1:session.name})} onClick={()=>onChoose(session.id)}>
    <span className="phone-active-title"><strong>{session.name}</strong><span className="host-transport">{transportTag(session)}</span></span>
    <small>{session.destination}</small>
    <code>{line}</code>
  </button></li>;
}
/** The connected sessions on the phone home, above the saved connections; choosing one resumes it. */
export default function PhoneActiveSessions({sessions,onChoose}:{sessions:readonly Card[];onChoose:(id:string)=>void}) {
  useUi();
  const connected=sessions.filter(session=>session.connected);
  if(!connected.length)return null;
  return <section className="phone-active-sessions" aria-labelledby="phone-active-title">
    <h2 id="phone-active-title">{t('homeActiveSessions')}</h2>
    <ul>{connected.map(session=><SessionCard key={session.id} session={session} onChoose={onChoose}/>)}</ul>
  </section>;
}
