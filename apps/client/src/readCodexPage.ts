import {Channel,invoke} from '@tauri-apps/api/core';
import {subscribeAccess,type AccessLease} from './access';
import {type WindowRequest,windowArguments} from './historyWindow';
import {LocalUiError} from './i18n/localError';
import type {WatchEvent} from './transcriptWatch';
import type {WatchTarget} from './watchChannel';

type PageResult={kind:'page';page:unknown}|{kind:'unsupported'}|{kind:'cancelled'};

/** A one-shot verified page owns its channel and token independently of the live transcript watch. */
export function readCodexPage({sessionId,target,window:request,lease,signal,onProgress}:{
  sessionId:string;target:WatchTarget;window:WindowRequest;lease:AccessLease;signal:AbortSignal;onProgress:(bytes:number)=>void;
}):PageResult|Promise<PageResult> {
  if(signal.aborted||!lease.current())return {kind:'cancelled'};
  let events:Channel<WatchEvent>;
  try{events=new Channel<WatchEvent>();}
  catch(error){
    const bridge=(window as Window&{__TAURI_INTERNALS__?:{transformCallback?:unknown}}).__TAURI_INTERNALS__;
    if(typeof bridge?.transformCallback!=='function')return {kind:'unsupported'};
    throw error;
  }
  return new Promise((resolve,reject)=>{
    let settled=false,hello=false,scanned=0,watchId:string|undefined;
    const stop=(watchId:string)=>void invoke('agent_watch_stop',{sessionId,watchId}).catch(()=>{});
    const finish=(result?:PageResult,error?:unknown)=>{
      if(settled)return;
      settled=true;
      events.onmessage=()=>{};
      signal.removeEventListener('abort',cancel);
      unsubscribe();
      if(watchId)stop(watchId);
      if(result)resolve(result);else reject(error);
    };
    const cancel=()=>finish({kind:'cancelled'});
    const fail=()=>finish(undefined,new LocalUiError('chatInvalidResponse'));
    const unsubscribe=subscribeAccess(()=>{if(!lease.current())cancel();});
    signal.addEventListener('abort',cancel,{once:true});
    events.onmessage=event=>{
      if(settled)return;
      if(!lease.current())return cancel();
      if(!event||typeof event!=='object')return fail();
      if(event.type==='unavailable'&&event.reason==='companion_required'&&!hello)return finish({kind:'unsupported'});
      if(event.type==='closed')return finish(undefined,new LocalUiError('chatTranscriptReadFailed'));
      if(event.type!=='frame'||!event.frame||typeof event.frame!=='object')return fail();
      const frame=event.frame as Record<string,unknown>;
      if(frame.type==='hello'){
        if(hello||frame.protocol!==1||frame.mode!=='page'||frame.agent!=='codex'
          ||typeof frame.limit!=='number'||!Number.isSafeInteger(frame.limit)||frame.limit<1
          ||typeof frame.companion!=='string'||!frame.companion)return fail();
        hello=true;
        return;
      }
      if(!hello)return fail();
      if(frame.type==='progress'){
        const bytes=frame.scannedBytes;
        if(typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<=scanned)return fail();
        scanned=bytes;
        onProgress(scanned);
        return;
      }
      if(frame.type==='page')return finish({kind:'page',page:frame.page});
      if(frame.type==='end'){
        const key=frame.reason==='TooLarge'?'agentHistoryTooLarge'
          :frame.reason==='InvalidEvent'?'chatChanged'
          :frame.reason==='IoError'||frame.reason==='InvalidArgument'?'chatTranscriptReadFailed':undefined;
        return key?finish(undefined,new LocalUiError(key)):fail();
      }
      fail();
    };
    // Keep the exact lease on Start and keep the eventual token for teardown even if access changes.
    void invoke<string>('agent_watch_start',{sessionId,target,events,page:windowArguments(request)??{}},{headers:lease.headers})
      .then(token=>{
        if(typeof token!=='string'||!token)return fail();
        if(settled)stop(token);else watchId=token;
      },()=>finish(undefined,new LocalUiError('chatTranscriptReadFailed')));
  });
}
