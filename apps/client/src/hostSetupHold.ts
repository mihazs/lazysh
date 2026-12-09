import {useSyncExternalStore} from 'react';

/** Sessions whose "Set up this host" card may still install the companion: the update question waits for it, so a host is never asked twice. */
const held=new Set<string>();
const listeners=new Set<()=>void>();
export function holdUpdateConsent(sessionId:string,on:boolean) {
  if(on===held.has(sessionId))return;
  if(on)held.add(sessionId);else held.delete(sessionId);
  listeners.forEach(listener=>listener());
}
export const updateConsentHeld=(sessionId:string)=>held.has(sessionId);
export const useUpdateConsentHeld=(sessionId:string)=>useSyncExternalStore(listener=>{listeners.add(listener);return()=>void listeners.delete(listener);},()=>held.has(sessionId));
