import {useEffect,useMemo,useRef,useState,type RefObject} from 'react';
import {useProtectedApi} from './access';
import {api as nativeApi} from './bridge';
import {checkAttachment,imageSize} from './attachment';
import {attachmentPathText} from './attachmentPaste';
import {atomicComposerEdit,expandComposerDraft,insertComposerToken,liveComposerAttachments,nextComposerAttachmentNumber,removeComposerToken,snapComposerSelection,type ComposerAttachment,type StagedComposerAttachment} from './composerTokens';
import {captureUiError,LocalUiError,type UiErrorCause} from './i18n/localError';
import {useHostUpload} from './useHostUpload';
import {readDraft,saveDraft} from './agentDrafts';

/** Uploaded files in the Agent composer, as the terminal composer holds them: a numbered token in the draft that stays whole
 * under any edit and becomes the host path the upload returned only when the draft is sent. Pasting or dropping a file uploads it
 * through the same attachment path as the paperclip. */
/** The files each unsent draft refers to through `[Image #n]` / `[File #n]` live as long as the draft does, in the stored draft `stored`
 * (their paths, not their previews). */
export function useAgentAttachments({key,stored,shown,sessionId,draft,caret,composing,edit,place}:{
  key:string;stored:string;shown:boolean;sessionId:string;draft:string;caret:number;composing:RefObject<boolean>;
  /** Replace the whole draft. */
  edit:(next:string)=>void;
  /** Put the caret here once the replaced draft is on screen. */
  place:(caret:number)=>void;
}) {
  const [all,setAll]=useState<readonly ComposerAttachment[]>(()=>readDraft(stored)?.attachments??[]);
  const [error,setError]=useState<UiErrorCause>('');
  const api=useProtectedApi(nativeApi);
  const failed=useRef(false);
  const job=useHostUpload(api,sessionId,failure=>{failed.current=true;setError(captureUiError(failure));});
  const operation=useRef(0);
  const pending=useRef<number | undefined>(undefined);
  const [reading,setReading]=useState(false);
  const deferred=useRef<StagedComposerAttachment[]>([]);
  const owner=useRef(key);
  if(owner.current!==key){owner.current=key;operation.current++;deferred.current=[];}
  useEffect(()=>()=>{operation.current++;},[key,sessionId]);
  const latest=useRef({draft,caret,all,stored});latest.current={draft,caret,all,stored};
  const before=useRef<{value:string;attachments:readonly ComposerAttachment[]}|null>(null);
  const lastCaret=useRef<number|undefined>(undefined);
  const save=(next:readonly ComposerAttachment[])=>{saveDraft(latest.current.stored,{attachments:next});latest.current.all=next;setAll(next);};
  useEffect(()=>{setAll(readDraft(stored)?.attachments??[]);setError('');},[key,stored]);
  // The terminal composer edits the same stored draft while this view is hidden.
  useEffect(()=>{if(shown&&!composing.current)setAll(readDraft(stored)?.attachments??[]);},[shown]);
  // A sent or cleared draft takes its attachments with it, so the next one numbers from one again.
  useEffect(()=>{if(!draft && all.length)save([]);},[draft,all]);
  const list=useMemo(()=>liveComposerAttachments(draft,all),[draft,all]);
  const expanded=useMemo(()=>{try{return expandComposerDraft(draft,list);}catch{return '';}},[draft,list]);
  /** Add an uploaded file as a token at the caret; throws a `LocalUiError` for a path the terminal cannot receive literally. */
  function add(staged:StagedComposerAttachment) {
    attachmentPathText(staged.path);
    const {draft,caret,all}=latest.current;
    const attachment:ComposerAttachment={...staged,number:nextComposerAttachmentNumber(draft,all)};
    const inserted=insertComposerToken(draft,caret,attachment,liveComposerAttachments(draft,all));
    // Several files can arrive before the next render, so the next insertion starts from this one.
    latest.current.draft=inserted.value;latest.current.caret=inserted.caret;
    save([...all,attachment]);edit(inserted.value);place(inserted.caret);
  }
  async function upload(files:readonly File[]) {
    if(pending.current!==undefined || job.active())return false;
    const current=++operation.current;pending.current=current;setReading(true);
    failed.current=false;setError('');
    try {
    for(const file of files) {
      try {
        checkAttachment(file);
        const bytes=new Uint8Array(await file.arrayBuffer());
        if(current!==operation.current)return false;
        const size=imageSize(bytes);
        if(size && file.type && file.type!==size.mime && file.type!=='application/octet-stream')throw new LocalUiError('attachmentTypeMismatch');
        const image=!!size || file.type.startsWith('image/');
        const preview=image?new Blob([bytes],{type:size?.mime??file.type}):undefined;
        await job.start(async()=>({path:file.name,bytes,temporary:true}),path=>{if(current===operation.current){const staged={kind:image?'image' as const:'file' as const,path,name:file.name,preview};if(composing.current)deferred.current.push(staged);else add(staged);}});
        if(current!==operation.current || failed.current)return false;
      } catch(failure) {if(current===operation.current)setError(captureUiError(failure));return false;}
    }
    return current===operation.current;
    } finally {if(pending.current===current){pending.current=undefined;setReading(false);}}
  }
  return {
    list,expanded,error,busy:reading || job.busy,cancelled:job.cancelled,add,upload,
    cancel:()=>{operation.current++;job.cancel();},
    dismiss:()=>setError(''),
    remove:(attachment:ComposerAttachment)=>edit(removeComposerToken(latest.current.draft,attachment)),
    /** An edit that touches part of a token removes the whole token; IME composition is corrected once it commits. */
    change(next:string,composing:boolean) {
      if(composing){edit(next);return;}
      const corrected=atomicComposerEdit(latest.current.draft,next,list);
      edit(corrected.value);
      if(corrected.caret!==undefined)place(corrected.caret);
    },
    compose:{
      begin:()=>{before.current={value:latest.current.draft,attachments:list};},
      end(committed:string) {
        const start=before.current;before.current=null;
        if(start){
          const corrected=atomicComposerEdit(start.value,committed,start.attachments);
          latest.current.draft=corrected.value;
          if(corrected.caret!==undefined){latest.current.caret=corrected.caret;edit(corrected.value);place(corrected.caret);}
        }
        const waiting=deferred.current;deferred.current=[];
        for(const staged of waiting){try{add(staged);}catch(failure){setError(captureUiError(failure));break;}}
      },
    },
    /** Keep the caret and selection outside a token. */
    snap(element:HTMLTextAreaElement) {
      if(!list.length){lastCaret.current=element.selectionEnd;return;}
      const snapped=snapComposerSelection(element.value,list,element.selectionStart,element.selectionEnd,lastCaret.current);
      if(snapped.start!==element.selectionStart || snapped.end!==element.selectionEnd)element.setSelectionRange(snapped.start,snapped.end);
      lastCaret.current=snapped.end;
    },
  };
}
