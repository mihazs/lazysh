import { useEffect, useState } from 'react';
import CloudVoiceSettingsPanel from './CloudVoiceSettingsPanel';
import type { CloudSnapshot } from './cloudVoice';

/** Imported statically by App on purpose: a second lazy route to the Cloud panel made Bun's chunk splitting emit a shared chunk as the HTML entry, so the app never started on Android. */
export default function CloudVoicePreferences({disabled,onBusy}:{disabled:boolean;onBusy:(busy:boolean)=>void}) {
  const [snapshot,setSnapshot]=useState<CloudSnapshot>();
  useEffect(()=>{onBusy(true);return()=>onBusy(false);},[onBusy]);
  return <CloudVoiceSettingsPanel snapshot={snapshot} onSnapshot={setSnapshot} disabled={disabled} onBusy={()=>{}}/>;
}
