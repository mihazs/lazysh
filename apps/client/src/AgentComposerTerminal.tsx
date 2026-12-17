import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {LoaderCircle,Play} from 'lucide-react';
import type {AccessLease,bindProtectedInvoke} from './access';
import {captureUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import {formatNumber,t,useUi} from './i18n/core';
import {commandProblem,COMMAND_LIMIT,quickTerminalRequest,tabName,validFolder,type CommandProblem,type QuickTerminalLaunch,type QuickTerminalOutcome,type QuickTerminalTarget} from './quickTerminal';

type Invoke=ReturnType<typeof bindProtectedInvoke>;
const problemKeys={control:'agentTerminalInvalidControl',long:'agentTerminalInvalidLong',dash:'agentTerminalInvalidDash'} as const;
const folderName=(directory:string)=>directory.split('/').filter(Boolean).pop() ?? '/';

/** The panel above the composer: one command, run in a new tab of the multiplexer the terminal is attached to. The message draft is never read or written here. */
export default function AgentComposerTerminal({sessionId,invoke,access,cwd,target,onStarted,onClose}:{
  sessionId:string;invoke:Invoke;access:AccessLease;cwd?:string;target:QuickTerminalTarget;
  onStarted:(started:QuickTerminalLaunch)=>void;onClose:()=>void;
}) {
  useUi();
  const [command,setCommand]=useState('');
  const [directory,setDirectory]=useState(cwd ?? '');
  const [running,setRunning]=useState(false);
  const [failure,setFailure]=useState<{cause:UiErrorCause;created:boolean}>();
  const busy=useRef(false),mounted=useRef(false);
  const field=useRef<HTMLInputElement>(null);
  useEffect(()=>{field.current?.focus({preventScroll:true});},[]);
  useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const problem:CommandProblem|undefined=command ? commandProblem(command) : undefined;
  const folderOk=validFolder(directory);
  const ready=!!command.trim() && !problem && folderOk && !running;
  async function run() {
    if(busy.current || !ready || !access.current())return;
    busy.current=true;setRunning(true);setFailure(undefined);
    try {
      const request=quickTerminalRequest(command,directory,target.workspace);
      const outcome=await invoke<QuickTerminalOutcome>('terminal_tab_run',{sessionId,multiplexer:target.multiplexer,request});
      if(!mounted.current||!access.current())return;
      if(outcome.failure)setFailure({cause:outcome.failure.message,created:true});
      else {
        const receipt=outcome.outputReceipt;
        const outputReceipt=typeof receipt==='string'&&/^[\x21-\x7e]{1,128}$/.test(receipt)?receipt:undefined;
        onStarted({name:request.name,tab:outcome.tab,...outputReceipt&&{outputReceipt}});
      }
    } catch(error){if(mounted.current&&access.current())setFailure({cause:captureUiError(error),created:false});}
    finally{busy.current=false;if(mounted.current&&access.current())setRunning(false);}
  }
  return <form className="agent-composer-terminal" role="group" aria-label={t('agentTerminalOpen')} onSubmit={event=>{event.preventDefault();void run();}}
    onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose();}}}>
    <label>{t('agentTerminalCommand')}
      <input ref={field} type="text" value={command} maxLength={COMMAND_LIMIT} autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" inputMode="text" aria-invalid={!!problem || undefined}
        onChange={event=>{setCommand(event.target.value);setFailure(undefined);}}/>
    </label>
    {problem && problem!=='empty' && <p role="alert" className="agent-composer-note">{t(problemKeys[problem],{limit:formatNumber(COMMAND_LIMIT)})}</p>}
    <details open={!cwd}>
      <summary>{t('agentTerminalFolder')}: <code>{directory ? folderName(directory) : '…'}</code></summary>
      <input type="text" value={directory} aria-label={t('agentTerminalFolder')} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={!folderOk || undefined} onChange={event=>setDirectory(event.target.value)}/>
      {!folderOk && <p role="alert" className="agent-composer-note">{t('agentTerminalInvalidFolder')}</p>}
    </details>
    <button type="submit" className="primary-button" disabled={!ready || !access.current()}>
      {running ? <LoaderCircle size={18} aria-hidden="true"/> : <Play size={18} aria-hidden="true"/>}{t('agentTerminalRun')}
    </button>
    {running && <p role="status" className="agent-composer-note">{t('agentTerminalRunning',{name:tabName(command,directory)})}</p>}
    {failure && <p role="alert" className="agent-composer-note">{t(failure.created?'agentTerminalFailedRun':'agentTerminalFailedTab',{message:uiErrorText(failure.cause)})}</p>}
  </form>;
}

/** After a success: where the command runs and a button that selects that tab, then shows the terminal. */
export function QuickTerminalStarted({sessionId,invoke,target,started,onOpenTerminal}:{sessionId:string;invoke:Invoke;target:QuickTerminalTarget;started:{name:string;tab?:string};onOpenTerminal?:()=>void}) {
  useUi();
  const [focusing,setFocusing]=useState(false);
  const [failure,setFailure]=useState<UiErrorCause>();
  const pending=useRef(false);
  const {tab,name}=started;
  const {multiplexer}=target;
  useLayoutEffect(()=>()=>{pending.current=false;},[]);

  async function show() {
    if(!onOpenTerminal || pending.current)return;
    if(!tab) {
      // Zellij selects the tab during creation, even on versions that omit its ID.
      if(multiplexer.kind==='zellij')onOpenTerminal();
      return;
    }
    pending.current=true;
    setFocusing(true);
    setFailure(undefined);
    const error=await invoke('terminal_tab_focus',{sessionId,multiplexer,tab}).then(()=>undefined,captureUiError);
    if(!pending.current)return;
    pending.current=false;
    setFocusing(false);
    if(error===undefined)onOpenTerminal();
    else setFailure(error);
  }

  return <>
    <p role="status" className="agent-composer-note">{t('agentTerminalStarted',{name})}{onOpenTerminal && (tab || multiplexer.kind==='zellij') && <> <button type="button" className="subtle-button" disabled={focusing} onClick={()=>void show()}>{t('agentTerminalShow')}</button></>}</p>
    {failure!==undefined && <p role="alert" className="agent-composer-note">{t('agentTerminalFailedFocus',{message:uiErrorText(failure)})}</p>}
  </>;
}
