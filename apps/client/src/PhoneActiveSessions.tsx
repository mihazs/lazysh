import {t,useUi} from './i18n/core';
import type {LiveSession} from './terminal';
import SessionThumbnail from './SessionThumbnail';
import './PhoneActiveSessions.css';

type Card=Pick<LiveSession,'id'|'name'|'destination'|'connected'|'local'|'mosh'|'et'|'adapter'>;
const transportTag=(session:Card)=>session.local?'Local':session.mosh?'Mosh':session.et?'ET':'SSH';
function SessionCard({session,onChoose}:{session:Card;onChoose:(id:string)=>void}) {
  return <li><button type="button" aria-label={t('homeOpenActiveValue1',{value1:session.name})} onClick={()=>onChoose(session.id)}>
    <span className="phone-active-title"><strong>{session.name}</strong><span className="host-transport">{transportTag(session)}</span></span>
    <small>{session.destination}</small>
    <SessionThumbnail adapter={session.adapter}/>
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
