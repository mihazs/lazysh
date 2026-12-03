import {useEffect,useId,useMemo,useRef,useState,type RefObject} from 'react';
import {useAccessSnapshot,type AccessLease,type bindProtectedInvoke} from './access';
import {errorMessage} from './i18n/localError';
import {t,useUi} from './i18n/core';
import {parseTerminalDelivered,uuid,validTerminalDraft,validTerminalSource,type TerminalSource} from './ChatTerminalInput';
import {paneChoices,parsePaneBound,parsePanePrepared,type PaneOccupant} from './herdrPaneInput';
import {useHerdrNavigation} from './useHerdrNavigation';

type Step=Readonly<{kind:'choose'}|{kind:'review';candidate:string;occupant:PaneOccupant}|{kind:'bound';receipt:string;occupant:PaneOccupant;next:number}>;
type Key='chatPaneRefused'|'chatPaneStale'|'chatPaneRetired'|'chatPaneUncertain'|'chatPaneUnsupported'|'chatTerminalBusy'|'chatTerminalInvalid'|'chatTerminalInvalidReply'|'chatTerminalInvalidDraft';
type Problem={key:Key}|{raw:string};
/** What each native error kind means for the confirmation. Only a refusal or a busy actor leaves it standing; nothing is ever retried. */
const outcomes:Readonly<Record<string,{key:Key;keeps:boolean}>>={
  herdr_pane_input_refused:{key:'chatPaneRefused',keeps:true},
  herdr_pane_input_busy:{key:'chatTerminalBusy',keeps:true},
  herdr_pane_input_stale:{key:'chatPaneStale',keeps:false},
  herdr_pane_input_retired:{key:'chatPaneRetired',keeps:false},
  herdr_pane_input_uncertain:{key:'chatPaneUncertain',keeps:false},
  herdr_pane_input_unsupported:{key:'chatPaneUnsupported',keeps:false},
  herdr_pane_input_invalid:{key:'chatTerminalInvalid',keeps:false},
  herdr_pane_input_invalid_reply:{key:'chatTerminalInvalidReply',keeps:false},
};
const nativeKind=(error:unknown)=>error && typeof error==='object' && 'kind' in error && typeof error.kind==='string'?error.kind:'';

/** Explicit Chat input to one named pane of an unchanged stock Herdr (#655): the user picks a pane of the attached server,
 * reviews its current occupant and confirms it. The host cannot promise the original process, only the pane's occupant at
 * the time of each write, so every screen says so. Stage stays the default; nothing here focuses, resizes or attaches. */
export default function ChatHerdrPaneInput({sessionId,herdrSession,hostLabel,source,access,invoke,draft,draftRevision,composing,compositionActive,onSent,notes=true}:{
  sessionId:string;herdrSession:string;hostLabel:string;source:TerminalSource;access:AccessLease;invoke:ReturnType<typeof bindProtectedInvoke>;
  draft:string;draftRevision:number;composing:RefObject<boolean>;compositionActive:boolean;onSent:(text:string,revision:number)=>void;notes?:boolean;
}) {
  useUi();
  const accessState=useAccessSnapshot();
  const context=JSON.stringify([sessionId,herdrSession,source]);
  const latest=useRef(context);latest.current=context;
  const alive=useRef(false),epoch=useRef(0),flight=useRef(false),token=useRef<string|undefined>(undefined),heading=useRef<HTMLHeadingElement>(null);
  const [step,setStep]=useState<Step>({kind:'choose'});
  const [picked,setPicked]=useState('');
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState<Problem>();
  const [status,setStatus]=useState<''|'chatPaneSent'|'chatPaneEscaped'>('');
  const group=useId(),note=useId();
  const navigation=useHerdrNavigation({sessionId,herdrSession,visible:step.kind==='choose'});
  const options=useMemo(()=>paneChoices(navigation.data,herdrSession,hostLabel),[navigation.data,herdrSession,hostLabel]);
  const choice=options.find(option=>option.key===picked);
  const sourceValid=validTerminalSource(source);
  const current=(original:{context:string;epoch:number})=>alive.current && latest.current===original.context && epoch.current===original.epoch && access.current();
  const call=(action:Record<string,unknown>)=>invoke('herdr_pane_input',{sessionId,action});
  function release(receipt:unknown) {
    if(uuid(receipt))void invoke('herdr_pane_input',{sessionId,action:{kind:'release',receipt}}).catch(()=>{});
  }
  function retire() {
    const previous=token.current;token.current=undefined;release(previous);
  }
  useEffect(()=>{
    alive.current=true;setStep({kind:'choose'});setPicked('');setProblem(undefined);setStatus('');setBusy(false);
    return()=>{alive.current=false;epoch.current++;retire();};
  },[context,access,invoke,accessState.epoch]);
  // A new step replaces the control that had focus: keep keyboard and screen-reader users at its heading.
  useEffect(()=>{heading.current?.focus();},[step.kind]);
  function fail(error:unknown,phase:'prepare'|'confirm'|'input') {
    const known=outcomes[nativeKind(error)];
    if(!(phase==='input' && known?.keeps)){retire();setStep({kind:'choose'});setPicked('');}
    // Once a send began, an answer that is not a known outcome leaves delivery unknown, and it is never resent.
    setProblem(known?{key:known.key}:phase==='input'?{key:'chatPaneUncertain'}:{raw:errorMessage(error)});
  }
  /** One native call at a time; a reply that arrives after the view moved on is discarded and its token released. */
  async function run(phase:'prepare'|'confirm'|'input',work:(original:{context:string;epoch:number})=>Promise<void>) {
    if(flight.current || !sourceValid || !access.current())return;
    const original={context,epoch:epoch.current};flight.current=true;setBusy(true);setProblem(undefined);setStatus('');
    try {await work(original);}
    catch(error) {if(current(original))fail(error,phase);}
    finally {flight.current=false;if(current(original))setBusy(false);}
  }
  const review=()=>choice && run('prepare',async original=>{
    retire();
    const reply=await call({kind:'prepare',herdrSession,pane:choice.pane,source});
    const candidate=reply && typeof reply==='object' && 'candidate' in reply?reply.candidate:undefined;
    try {
      const value=parsePanePrepared(reply,choice.pane);
      if(!current(original)){release(value.candidate);return;}
      // The list showed another terminal in this pane: it is not the one the user chose.
      if(choice.terminal && choice.terminal!==value.occupant.terminalId)throw {kind:'herdr_pane_input_stale'};
      token.current=value.candidate;setStep({kind:'review',candidate:value.candidate,occupant:value.occupant});
    } catch(error) {release(candidate);throw error;}
  });
  const confirm=()=>step.kind==='review' && run('confirm',async original=>{
    const reply=await call({kind:'confirm',candidate:step.candidate,source});
    const receipt=reply && typeof reply==='object' && 'receipt' in reply?reply.receipt:undefined;
    try {
      const value=parsePaneBound(reply,step.occupant);
      if(!current(original)){release(value.receipt);return;}
      token.current=value.receipt;setStep({kind:'bound',receipt:value.receipt,occupant:value.occupant,next:1});
    } catch(error) {release(receipt);throw error;}
  });
  const input=(kind:'send'|'request_stop')=>step.kind==='bound' && !composing.current && (kind!=='send' || validTerminalDraft(draft)) && run('input',async original=>{
    const text=draft,revision=draftRevision,operation=step.next;
    const next=parseTerminalDelivered(await call({kind:'input',receipt:step.receipt,source,operation,input:kind==='send'?{kind,text}:{kind}}),operation);
    if(!current(original))return;
    if(next===0xffffffff){retire();setStep({kind:'choose'});}
    else setStep({...step,next});
    setStatus(kind==='send'?'chatPaneSent':'chatPaneEscaped');
    if(kind==='send')onSent(text,revision);
  });
  const clear=()=>{retire();setStep({kind:'choose'});setStatus('');setProblem(undefined);};
  const occupant=step.kind==='choose'?undefined:step.occupant;
  const unreported=t('chatPaneNotReported');
  const usable=!busy && access.current();
  return <section aria-label={t('chatTerminalTitle')} style={{overflowWrap:'anywhere'}}>
    <h4 ref={heading} tabIndex={-1}>{step.kind==='choose'?t('chatTerminalTitle'):t('chatPaneConfirmTitle')}</h4>
    <p hidden={!notes}>{t('chatPaneExplanation')}</p>
    {step.kind==='choose' && <>
      {navigation.failure && <p role="alert">{t('chatPaneUnreadable')}</p>}
      {!navigation.failure && !navigation.data?.loaded && <p role="status">{t('chatPaneReading')}</p>}
      {navigation.data?.loaded && !navigation.failure && options.length===0 && <p>{t('chatPaneNone')}</p>}
      {options.length>0 && <fieldset className="chat-pane-choice" disabled={busy}><legend>{t('chatPaneList')}</legend>
        {options.map(option=><label key={option.key}><input type="radio" name={group} value={option.key} checked={picked===option.key} onChange={()=>setPicked(option.key)}/>
          <span><strong>{option.agent??t('chatPaneShell')}</strong> · {option.place} · {option.pane}{option.cwd && <small>{option.cwd}</small>}</span></label>)}
      </fieldset>}
      <button type="button" disabled={!choice || !usable || !sourceValid} onClick={()=>void review()}>{t('chatPaneReview')}</button>
    </>}
    {occupant && <>
      <dl><dt>{t('chatTerminalHost')}</dt><dd>{hostLabel}</dd><dt>{t('chatPaneServer')}</dt><dd>{herdrSession}</dd><dt>{t('chatTerminalPane')}</dt><dd>{occupant.paneId}</dd>
        <dt>{t('chatPaneTerminalId')}</dt><dd>{occupant.terminalId}</dd><dt>{t('chatPaneAgent')}</dt><dd>{occupant.agent??unreported}</dd><dt>{t('chatPaneCwd')}</dt><dd>{occupant.cwd??unreported}</dd>
        <dt>{t('chatPaneLabel')}</dt><dd>{occupant.label??unreported}</dd><dt>{t('chatPaneTitle')}</dt><dd>{occupant.title??unreported}</dd></dl>
      <p id={note}>{t('chatPaneOccupant')}</p>
    </>}
    {step.kind==='review' && <div className="button-row" style={{flexWrap:'wrap'}}>
      <button type="button" aria-describedby={note} disabled={!usable} onClick={()=>void confirm()}>{t('chatPaneConfirm')}</button>
      <button type="button" disabled={busy} onClick={clear}>{t('chatTerminalCancel')}</button>
    </div>}
    {step.kind==='bound' && <>
      <div className="button-row" style={{flexWrap:'wrap'}}>
        <button type="button" disabled={!usable || !validTerminalDraft(draft) || compositionActive} onClick={()=>void input('send')}>{t('chatPaneSend')}</button>
        <button type="button" disabled={!usable || compositionActive} onClick={()=>void input('request_stop')}>{t('chatPaneEscape')}</button>
        <button type="button" disabled={busy} onClick={clear}>{t('chatTerminalClear')}</button>
      </div>
      <p hidden={!notes}>{t('chatHerdrPasteNote')}</p>
      {!validTerminalDraft(draft) && <p>{t('chatTerminalInvalidDraft')}</p>}
    </>}
    {!sourceValid && <p>{t('chatTerminalInvalid')}</p>}
    {busy && <p role="status">{t('chatTerminalPending')}</p>}
    {status && <p role="status">{t(status)}</p>}
    {problem && <div><p role="alert">{'key' in problem?t(problem.key):problem.raw}</p><p>{t('chatPaneDraftKept')}</p></div>}
  </section>;
}
