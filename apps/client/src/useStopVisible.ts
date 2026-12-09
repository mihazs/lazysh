import {useEffect,useState} from 'react';

/** How long Stop stays after the last working signal, so a state that blinks between two reports does not flicker the button. */
export const STOP_GRACE_MS=600;

/** Stop is offered only on positive evidence of a running turn: the agent can take input, no dialog holds it, and `running` says it works.
 * An unknown, stale, idle, waiting or blocked agent has no `running`, so it gets no Stop. */
export const stopWanted=(input:{stoppable:boolean;running:boolean;dialog:boolean})=>input.stoppable && input.running && !input.dialog;

/** `wanted` made steady: true the moment it is wanted, false only once it has stayed unwanted for `grace` ms. */
export function useStopVisible(wanted:boolean,grace=STOP_GRACE_MS) {
  const [lingering,setLingering]=useState(wanted);
  useEffect(()=>{
    if(wanted){setLingering(true);return;}
    const timer=setTimeout(()=>setLingering(false),grace);
    return ()=>clearTimeout(timer);
  },[wanted,grace]);
  return wanted || lingering;
}
