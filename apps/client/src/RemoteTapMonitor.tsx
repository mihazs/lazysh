import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {bindProtectedInvoke,captureAccess,isAccessReady,subscribeAccess,useAccessSnapshot} from './access';
import {isAndroidApp} from './isAndroidApp';
import {parsePushTap,resolvePushTap,type PushTap,type PushTapOpen,type PushTapSession} from './pushTapResolution';

type Pending={receiptId:string;event:PushTap|undefined};
const receiptPattern=/^(?!00000000-0000-0000-0000-000000000000$)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Receipts survive a cold launch until access and the user's workspace restoration have settled. */
export default function RemoteTapMonitor({sessions,ready,onOpen,onFallback}:{sessions:readonly PushTapSession[];ready:boolean;onOpen:(target:PushTapOpen)=>Promise<boolean>;onFallback:()=>Promise<boolean>}) {
  const accessReady=useSyncExternalStore(subscribeAccess,isAccessReady,isAccessReady);
  const {epoch}=useAccessSnapshot();
  const [pending,setPending]=useState<Pending>();
  const currentSessions=useRef(sessions);currentSessions.current=sessions;
  const fallback=useRef(onFallback);fallback.current=onFallback;
  const open=useRef(onOpen);open.current=onOpen;
  const serial=useRef(0);
  const sessionKey=JSON.stringify(sessions.map(({id,hostId,connected,attached})=>({id,hostId,connected,attached})));
  const currentKey=useRef(sessionKey);currentKey.current=sessionKey;
  useEffect(()=>{
    if(!isAndroidApp() || !accessReady)return;
    const lease=captureAccess();const invoke=bindProtectedInvoke(lease);
    let alive=true,running=false,again=false;
    const drain=async()=>{
      if(!alive || !lease.current())return;
      if(running){again=true;return;}
      running=true;
      try {
        const value=await invoke<unknown>('push_take_open');
        if(!alive || !lease.current() || !value || typeof value!=='object')return;
        const row=value as Record<string,unknown>;
        if(row.tapped===true && typeof row.receiptId==='string' && receiptPattern.test(row.receiptId)){serial.current++;setPending({receiptId:row.receiptId,event:parsePushTap(row.event)});}
      } catch { /* A locked or unavailable native bridge leaves the receipt for a later attempt. */ }
      finally {running=false;if(again){again=false;void drain();}}
    };
    const foreground=()=>{if(!document.hidden)void drain();};
    window.addEventListener('focus',foreground);document.addEventListener('visibilitychange',foreground);
    window.addEventListener('lazysh-remote-push-tap',drain);
    void drain();
    return()=>{alive=false;window.removeEventListener('lazysh-remote-push-tap',drain);
      window.removeEventListener('focus',foreground);document.removeEventListener('visibilitychange',foreground);};
  },[accessReady,epoch]);
  useEffect(()=>{
    if(!ready || !pending || !accessReady)return;
    const lease=captureAccess();const invoke=bindProtectedInvoke(lease);
    const token=serial.current,key=sessionKey;
    let alive=true;
    const current=()=>alive && lease.current() && token===serial.current && key===currentKey.current;
    void (async()=>{
      const target=pending.event ? await resolvePushTap(pending.event,currentSessions.current,invoke,current) : undefined;
      if(!current())return;
      let handled=false;
      try {
        if(target)handled=await open.current(target);
        if(!handled && current())handled=await fallback.current();
      } catch { return; }
      if(!current() || !handled)return;
      try { await invoke('push_ack_open',{receiptId:pending.receiptId}); } catch { return; }
      if(current())setPending(undefined);
    })();
    return()=>{alive=false;};
  },[pending,ready,accessReady,epoch,sessionKey]);
  return null;
}
