import {useEffect,useRef,useState,type RefObject} from 'react';
import type {AccessLease,bindProtectedInvoke} from './access';
import type {PaneTty} from './agentReports';
import {validTerminalDraft,type TerminalControl,type TerminalProblem} from './ChatTerminalInput';

const refusals={not_foreground:'agentPtyNotForeground',gone:'agentPtyGone',replaced:'agentPtyGone',no_session_tty:'agentPtyUnverified',other_terminal:'agentPtyUnverified'} as const;
function reply(value:unknown):{delivered:boolean;partial:boolean;key?:typeof refusals[keyof typeof refusals]} {
  const row=value as {delivered?:unknown;partial?:unknown;reason?:unknown}|null;
  if(typeof row?.delivered!=='boolean'||typeof row.partial!=='boolean')throw new Error('invalid reply');
  return {delivered:row.delivered,partial:row.partial,key:typeof row.reason==='string'&&Object.hasOwn(refusals,row.reason)?refusals[row.reason as keyof typeof refusals]:undefined};
}

/** Confirmed input for a plain session (#1422): the session's own terminal, which the host writes only while it proves,
 * before each write, that the agent is in its foreground. Nothing is bound ahead of a send and nothing is resent. */
export default function PtyTerminalInput({sessionId,agent,access,invoke,draft,draftRevision,composing,endComposition,onControl,onSent,onFailed}:{
  sessionId:string;agent:PaneTty;access:AccessLease;invoke:ReturnType<typeof bindProtectedInvoke>;
  draft:string;draftRevision:number;composing:RefObject<boolean>;endComposition:()=>boolean;
  onControl:(control?:TerminalControl)=>void;onSent:(text:string,revision:number)=>void;onFailed:(kind:'refused'|'unknown')=>void;
}) {
  const [busy,setBusy]=useState(false);
  const [problem,setProblem]=useState<TerminalProblem>();
  const flight=useRef(false);
  const latest=useRef({agent,draft,draftRevision,onSent,onFailed});latest.current={agent,draft,draftRevision,onSent,onFailed};
  async function send() {
    const {agent,draft:text,draftRevision:revision}=latest.current;
    if(flight.current||endComposition()||composing.current||!access.current()||!validTerminalDraft(text))return;
    flight.current=true;setBusy(true);setProblem(undefined);
    try {
      const {delivered,partial,key}=reply(await invoke('pty_agent_input',{sessionId,agent,text,submit:true}));
      if(delivered)latest.current.onSent(text,revision);
      else {
        setProblem({key:key??'agentPtyUnverified',uncertain:partial?'paste':''});
        latest.current.onFailed(partial?'unknown':'refused');
      }
    } catch(error) {
      const kind=(error as {kind?:unknown}|null)?.kind;
      const refused=kind==='pty_input_unsupported'||kind==='pty_input_invalid';
      setProblem({key:'agentPtyUnverified',uncertain:refused?'':'keys'});
      latest.current.onFailed(refused?'refused':'unknown');
    } finally {flight.current=false;setBusy(false);}
  }
  const run=useRef(send);run.current=send;
  useEffect(()=>{
    const write=()=>void run.current();
    onControl({ready:true,busy,failed:false,problem,send:write,retry:write,stop:()=>{},answer:async()=>false,cycleMode:async()=>undefined});
  },[busy,problem,onControl]);
  useEffect(()=>()=>onControl(undefined),[onControl]);
  return null;
}
