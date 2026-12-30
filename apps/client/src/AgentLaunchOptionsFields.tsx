import {Fragment,useReducer} from 'react';
import {agentNames} from './agentImagePreferences';
import {t,useUi} from './i18n/core';
import {argumentLimits,rememberedYolo,rememberYolo,yoloFlags,type ArgumentProblem,type LaunchOptions} from './agentLaunchOptions';

/** What YOLO does, said wherever it is on: the dialog and its review step. */
export function YoloNote({agent,name}:{agent:string;name:string}) {
  useUi();
  return <p role="note">{t(agent==='kimi'?'agentLaunchKimiYoloHint':agent==='cursor'?'agentLaunchCursorYoloHint':'agentLaunchYoloHint',{agent:name,flag:yoloFlags[agent]})}</p>;
}

/** The two choices a launch dialog adds after the agent and folder: free-text arguments, and the agent's YOLO flag (off by default,
 * offered only for an agent whose flag is verified). */
export default function AgentLaunchOptions({agent,name,value,problem,onChange}:{agent:string;name:string;value:LaunchOptions;problem?:ArgumentProblem;onChange:(value:LaunchOptions)=>void}) {
  useUi();
  const flag=yoloFlags[agent];
  const [,refresh]=useReducer((count:number)=>count+1,0);
  // Remembering is opt-in and only for a ticked YOLO, so unticking YOLO forgets it too.
  const remember=(keep:boolean)=>{rememberYolo(agent,keep);refresh();};
  return <>
    <label>{t('agentLaunchArguments')}<input value={value.text} spellCheck={false} autoCapitalize="none" autoCorrect="off" aria-describedby="agent-launch-arguments-hint" aria-invalid={!!problem} onChange={event=>onChange({...value,text:event.target.value})}/></label>
    <p id="agent-launch-arguments-hint">{t('agentLaunchArgumentsHint')}</p>
    {problem && <p className="inline-error" role="alert">{problem==='limit' ? t('agentLaunchArgumentsLimit',{count:argumentLimits.count,length:argumentLimits.bytes}) : t(problem==='quote' ? 'agentLaunchArgumentsQuote' : 'agentLaunchArgumentsPlain')}</p>}
    {flag && <label><input type="checkbox" checked={value.yolo} onChange={event=>{if(!event.target.checked)remember(false);onChange({...value,yolo:event.target.checked});}}/>{t(agent==='kimi'?'agentLaunchKimiYolo':agent==='cursor'?'agentLaunchCursorYolo':'agentLaunchYolo',{flag})}</label>}
    {flag && value.yolo && <label><input type="checkbox" checked={rememberedYolo(agent)} onChange={event=>remember(event.target.checked)}/>{t('agentLaunchYoloRemember',{agent:name})}</label>}
    {flag && value.yolo && <YoloNote agent={agent} name={name}/>}
  </>;
}

const yoloNames:Record<string,string>={...agentNames,qwen:'Qwen Code',kimi:'Kimi Code CLI',cursor:'Cursor Agent'};
/** The remembered choice of every agent with a YOLO flag, set in Preferences without starting one. */
export function YoloDefaults() {
  useUi();
  const [,refresh]=useReducer((count:number)=>count+1,0);
  return <fieldset>
    <legend>{t('agentYoloDefaultsTitle')}</legend>
    {Object.keys(yoloFlags).map(agent=>{const name=yoloNames[agent],kept=rememberedYolo(agent);return <Fragment key={agent}>
      <label><input type="checkbox" checked={kept} onChange={event=>{rememberYolo(agent,event.target.checked);refresh();}}/>{t('agentLaunchYoloRemember',{agent:name})}</label>
      {kept && <YoloNote agent={agent} name={name}/>}
    </Fragment>;})}
  </fieldset>;
}
