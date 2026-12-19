import {useEffect} from 'react';
import {useProtectedApi} from './access';
import {api as nativeApi} from './bridge';
import {companionUpdatedEvent} from './companionUpdate';

/** Sent on `window` when a host's setup was repaired or removed, so open views read it again. */
export const hostSetupChangedEvent='lazysh-host-setup-changed';

/** After a host's companion was updated, runs its `setup --repair` once: what the user opted into (the shell shim, the hooks)
 * works again without a click. A host that never opted in is left exactly as it is, and a failure stays visible in Settings. */
export function useRepairAfterCompanionUpdate() {
  const api=useProtectedApi(nativeApi);
  useEffect(()=>{
    const running=new Set<string>();
    const repair=(event:Event)=>{
      const sessionId=(event as CustomEvent<{sessionId?:unknown}|undefined>).detail?.sessionId;
      if(typeof sessionId!=='string'||running.has(sessionId))return;
      running.add(sessionId);
      void api.companionSetup(sessionId,{action:'repair'}).then(
        ()=>window.dispatchEvent(new CustomEvent(hostSetupChangedEvent,{detail:{sessionId}})),
        ()=>{},
      ).finally(()=>running.delete(sessionId));
    };
    window.addEventListener(companionUpdatedEvent,repair);
    return()=>window.removeEventListener(companionUpdatedEvent,repair);
  },[api]);
}
