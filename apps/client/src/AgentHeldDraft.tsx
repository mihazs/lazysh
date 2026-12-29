import {useState} from 'react';
import {discardDraft,readDraft,showDraft,useOtherDraft} from './agentDrafts';
import {t} from './i18n/core';

/** The conversation's draft the editor does not show, which the person can open or discard. */
export default function AgentHeldDraft({to,shown,busy}:{to:string;shown:string;busy:boolean}) {
  const other=useOtherDraft(to,shown);
  const [armed,setArmed]=useState<string>();
  if(!other)return null;
  const excerpt=readDraft(other)?.text.trim().slice(0,80);
  return <div role="group" aria-label={t('agentHeldDraft')} className="agent-composer-note">
    <p>{t('agentHeldDraft')}{excerpt && <>: <q>{excerpt}</q></>}</p>
    <button type="button" className="subtle-button" disabled={busy} onClick={()=>showDraft(to,other)}>{t('agentHeldDraftOpen')}</button>
    <button type="button" className="subtle-button" disabled={busy} onClick={()=>{
      if(armed!==other){setArmed(other);return;}
      setArmed(undefined);discardDraft(other);
    }}>{t(armed===other?'agentHeldDraftDiscardConfirm':'agentHeldDraftDiscard')}</button>
  </div>;
}
