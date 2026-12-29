import {useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {useAccessSnapshot,type AccessLease,type bindProtectedInvoke} from './access';
import {t,useUi} from './i18n/core';
import type {QuickTerminalLaunch} from './quickTerminal';

type Output={text:string;truncated:boolean};
type OpenOutput={busy:boolean;output?:Output;failed?:true};
const MAX_OUTPUT_BYTES=16384;

function parseOutput(value:unknown):Output|undefined {
  if(!value||typeof value!=='object')return;
  const {text,truncated}=value as Partial<Output>;
  if(typeof text==='string'&&typeof truncated==='boolean'&&text.length<=MAX_OUTPUT_BYTES
    && new TextEncoder().encode(text).length<=MAX_OUTPUT_BYTES&& !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text))return {text,truncated};
}

/** A read-only look at the exact command pane, without selecting it or restarting the command. */
export default function QuickTerminalOutput({sessionId,invoke,access,started,children}:{
  sessionId:string;invoke:ReturnType<typeof bindProtectedInvoke>;access:AccessLease;started:QuickTerminalLaunch;
  /** Replaces the default status line, for a multiplexer that also offers to select the tab. */
  children?:ReactNode;
}) {
  useUi();
  useAccessSnapshot();
  const [view,setView]=useState<OpenOutput>();
  const operation=useRef(0),busy=useRef(false);
  const button=useRef<HTMLButtonElement>(null);
  const regionId=useId();
  useLayoutEffect(()=>()=>{operation.current++;},[]);
  const receipt=started.outputReceipt;

  async function read() {
    if(!receipt||busy.current||!access.current())return;
    const current=++operation.current;
    const valid=()=>operation.current===current&&access.current();
    busy.current=true;
    setView(previous=>({busy:true,output:previous?.output}));
    try{
      const reply=parseOutput(await invoke('terminal_tab_output',{sessionId,receipt}));
      if(valid())setView(reply?{busy:false,output:reply}:{busy:false,failed:true});
    }catch{if(valid())setView({busy:false,failed:true});}
    finally{if(valid())busy.current=false;}
  }

  function close() {
    operation.current++;busy.current=false;setView(undefined);
    button.current?.focus({preventScroll:true});
  }

  if(!access.current())return null;
  return <div className="agent-command-output">
    {children || <p className="agent-composer-note" role="status">{t('agentTerminalStarted',{name:started.name})}</p>}
    {receipt ? <>
      <div className="agent-command-output-actions">
        <button ref={button} type="button" className="subtle-button" aria-expanded={!!view}
          aria-controls={view?regionId:undefined} aria-disabled={view?.busy||undefined} onClick={()=>void read()}>
          {t(view?'agentsRefresh':'agentTerminalViewOutput')}
        </button>
        {view && <button type="button" className="subtle-button" onClick={close}>{t('agentTerminalCloseOutput')}</button>}
      </div>
      {view && <section id={regionId} aria-label={t('agentTerminalOutput')} aria-busy={view.busy}>
        {view.busy && <p role="status" className="agent-composer-note">{t('agentTerminalReadingOutput')}</p>}
        {view.failed && <p role="alert" className="agent-composer-note">{t('agentTerminalOutputUnavailable')}</p>}
        {view.output && <>
          {view.output.truncated && <p role="note" className="agent-composer-note">{t('agentTerminalOutputTruncated')}</p>}
          {view.output.text ? <pre className="mux-history" tabIndex={0}>{view.output.text}</pre>
            : <p className="agent-composer-note">{t('agentTerminalOutputEmpty')}</p>}
        </>}
      </section>}
    </> : <p role="status" className="agent-composer-note">{t('agentTerminalOutputUnavailable')}</p>}
  </div>;
}
