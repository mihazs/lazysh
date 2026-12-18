import {useCallback,useEffect,useRef} from 'react';
import {clearDraft,readDraft,saveDraft,useDraftHydration} from './agentDrafts';
import type {ComposerAttachment} from './composerTokens';

const same=(a:readonly ComposerAttachment[],b:readonly ComposerAttachment[])=>JSON.stringify(a.map(({kind,number,name,path})=>[kind,number,name,path]))===JSON.stringify(b.map(({kind,number,name,path})=>[kind,number,name,path]));

/** Keeps the terminal composer's draft and the stored Agent draft of `owner` one draft (see `useTerminalDraftOwner`). `owner` is a key to share, null to keep the draft the terminal's own and undefined while it is unverified.
 * The stored draft wins whenever a terminal that was away is shown again or another conversation takes over; a draft left over from another pane is cleared and never sent. `load` replaces the composer's draft.
 * `pending` is true while no draft may be sent; `sent` clears the stored draft of the conversation a send went to, once, when it still holds the text that was sent. */
export function useSharedTerminalDraft(owner:string|null|undefined,active:boolean,draft:string,attachments:readonly ComposerAttachment[],load:(text:string,attachments:readonly ComposerAttachment[])=>void) {
  const hydration=useDraftHydration();
  const target=hydration==='failed'?null:hydration==='loading'&&owner!==null?undefined:owner;
  /** The conversation whose draft the composer shows, undefined for a draft of its own. */
  const shown=useRef<string|undefined>(undefined);
  /** Edits made while the owner was being read again, saved once it is the same conversation. */
  const unsaved=useRef(false);
  /** A loaded draft the composer has not rendered yet: its first render is not an edit. */
  const loading=useRef<{text:string;attachments:readonly ComposerAttachment[]}|undefined>(undefined);
  const latest=useRef({draft,attachments,load});latest.current={draft,attachments,load};
  const persist=(key:string,text:string,list:readonly ComposerAttachment[])=>{
    const stored=readDraft(key);
    if((stored?.text??'')===text&&same(stored?.attachments??[],list))return;
    if(!text&&!list.length)clearDraft(key);else saveDraft(key,{text,attachments:list});
  };
  const replace=(text:string,list:readonly ComposerAttachment[])=>{
    const {draft:now,attachments:held,load}=latest.current;
    if(text===now&&same(list,held))return;
    loading.current={text,attachments:list};load(text,list);
  };
  useEffect(()=>{
    if(target===undefined||!active)return;
    const {draft:now,attachments:held}=latest.current;
    if(target===null){
      if(shown.current!==undefined){shown.current=undefined;unsaved.current=false;replace('',[]);}
      return;
    }
    const stored=readDraft(target);
    if(shown.current===target&&unsaved.current||shown.current===undefined&&!stored?.text&&!stored?.attachments.length&&(now||held.length)){
      shown.current=target;unsaved.current=false;persist(target,now,held);return;
    }
    shown.current=target;unsaved.current=false;
    // Uploads the composer already knows keep their previews.
    replace(stored?.text??'',(stored?.attachments??[]).map(file=>held.find(known=>known.number===file.number&&known.path===file.path)??file));
  },[target,active]);
  useEffect(()=>{
    const waiting=loading.current;
    if(waiting){loading.current=undefined;if(draft===waiting.text&&attachments===waiting.attachments)return;}
    if(typeof target==='string'&&shown.current===target)persist(target,draft,attachments);
    else if(shown.current!==undefined)unsaved.current=true;
  },[draft,attachments]);
  const sent=useCallback((key:string|undefined,text:string)=>{if(key!==undefined&&readDraft(key)?.text===text)clearDraft(key);},[]);
  return {pending:target===undefined,shown,sent};
}
