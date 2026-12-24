import {useEffect,useState} from 'react';
import type {LiveSession} from './terminal';
import './SessionThumbnail.css';

/** The last rows with output. The whole screen is read: a fresh shell writes at the top of a tall one. */
function recentRows(adapter:LiveSession['adapter']) {
  if(!adapter.readRows)return '';
  const {length,rows:screen}=adapter.viewport(),first=Math.max(0,length-screen-4);
  const rows=adapter.readRows(first,length-first).map(row=>row.trimEnd());
  while(rows.length && !rows[rows.length-1])rows.pop();
  return rows.slice(-4).join('\n').replace(/^\n+/,'');
}
/** A live miniature of a session's terminal. It is hidden from assistive technology: the card's name already identifies the session. */
export default function SessionThumbnail({adapter}:{adapter:LiveSession['adapter']}) {
  const [text,setText]=useState(()=>recentRows(adapter));
  useEffect(()=>{
    setText(recentRows(adapter));
    const subscription=adapter.subscribe(()=>setText(recentRows(adapter)),['output']);
    return()=>subscription.dispose();
  },[adapter]);
  return text ? <code className="session-thumbnail" aria-hidden="true">{text}</code> : null;
}
