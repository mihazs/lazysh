import {useId,useState} from 'react';
import {t} from './i18n/core';

type Option = {const:string;title:string;description?:string};
type Field = {type:'string'|'integer'|'number'|'boolean'|'array';title?:string;description?:string;default?:unknown;enum?:string[];oneOf?:Option[];items?:{enum?:string[];anyOf?:Option[]};minLength?:number;maxLength?:number;pattern?:string|null;format?:string|null;minimum?:number;maximum?:number;minItems?:number;maxItems?:number};
export type FormRequest = {token:string;message:string;toolCallId:string|null;schema:{title?:string;description?:string;properties:Record<string,Field>;required?:string[]};expiresInSeconds:number};
type Content = Record<string,unknown>;

function choices(field:Field):Option[]|undefined {
  const options=field.type==='array'?field.items:field;
  return options?.enum?.map(value=>({const:value,title:value})) ?? ('oneOf' in (options??{})?(options as Field).oneOf:(options as NonNullable<Field['items']>|undefined)?.anyOf);
}
function optionLabel(option:Option):string {return option.description?`${option.title} — ${option.description}`:option.title;}
function valid(field:Field,value:unknown):boolean {
  const offered=choices(field);
  if(field.type==='array')return Array.isArray(value) && value.length >= (field.minItems??0) && value.length <= (field.maxItems??64) && value.length<=64 && new Set(value).size===value.length && value.every(item=>typeof item==='string' && offered?.some(option=>option.const===item));
  if(field.type==='boolean')return typeof value==='boolean';
  if(field.type==='number'||field.type==='integer')return typeof value==='number' && Number.isFinite(value) && (field.type!=='integer'||Number.isSafeInteger(value)) && value >= (field.minimum??-Infinity) && value <= (field.maximum??Infinity);
  return typeof value==='string' && Array.from(value).length >= (field.minLength??0) && Array.from(value).length <= (field.maxLength??4096) && new TextEncoder().encode(value).length<=4096 && (!offered||offered.some(option=>option.const===value));
}

/** A form remains reviewable until the user explicitly submits or dismisses it. */
export default function AgentAcpForm({request,onAnswer,busy,submitError}:{request:FormRequest;onAnswer:(action:'accept'|'decline'|'cancel',content?:Content)=>void;busy:boolean;submitError:boolean}) {
  const fields=Object.entries(request.schema.properties),prefix=useId();
  const [values,setValues]=useState<Content>(()=>Object.fromEntries(fields.filter(([,field])=>field.default!==undefined && field.default!==null).map(([key,field])=>[key,field.default])));
  const [review,setReview]=useState(false);
  const [error,setError]=useState(false);
  const set=(name:string,value:unknown)=>{setValues(previous=>Object.fromEntries([...Object.entries(previous).filter(([key])=>key!==name),...(value===undefined?[]:[[name,value]])]));setError(false);};
  const reviewAnswers=()=>{
    if(new TextEncoder().encode(JSON.stringify(values)).length>16384 || (request.schema.required??[]).some(name=>!Object.hasOwn(values,name)) || fields.some(([name,field])=>Object.hasOwn(values,name)&&!valid(field,values[name]))) {setError(true);return;}
    setReview(true);
  };
  return <section role="group" aria-label={t('agentAcpFormTitle')}>
    <h4>{t('agentAcpFormTitle')}</h4><p>{request.message}</p>{request.toolCallId && <p>{t('agentAcpToolId',{id:request.toolCallId})}</p>}
    {request.schema.title && <h5>{request.schema.title}</h5>}{request.schema.description && <p>{request.schema.description}</p>}
    <p>{t('agentAcpFormPrivacy')}</p>
    {submitError && <p role="alert">{t('agentAcpFormRetry')}</p>}
    <fieldset disabled={busy}><legend className="sr-only">{t('agentAcpFormFields')}</legend>{review ? <><p>{t('agentAcpFormReview')}</p><pre>{JSON.stringify(values,null,2)}</pre><button type="button" onClick={()=>setReview(false)}>{t('agentAcpFormEdit')}</button><button type="button" onClick={()=>onAnswer('accept',values)}>{t('agentAcpFormSubmit')}</button></> : <>
      {fields.map(([name,field],index)=>{
        const label=field.title || name, offered=choices(field), required=(request.schema.required??[]).includes(name);
        const current=Object.hasOwn(values,name)?values[name]:undefined;
        const hintId=`${prefix}-${index}`;
        const constraints=<>{field.format && <span>{t('agentAcpFormFormat',{format:field.format})}</span>}{field.pattern && <span>{t('agentAcpFormPattern',{pattern:field.pattern})}</span>}</>;
        if(field.type==='array')return <fieldset key={name}><legend>{label}{required?' *':''}</legend>{field.description && <p>{field.description}</p>}{offered?.map(option=><label key={option.const}><input type="checkbox" checked={Array.isArray(current) && current.includes(option.const)} onChange={event=>{const selected=Array.isArray(current)?current as string[]:[];set(name,event.target.checked?[...selected,option.const]:selected.filter(item=>item!==option.const));}}/>{optionLabel(option)}</label>)}{!Object.hasOwn(values,name) && <button type="button" onClick={()=>set(name,[])}>{t('agentAcpFormSelectNone')}</button>}</fieldset>;
        if(field.type==='boolean' || offered) {
          const options=field.type==='boolean'?[{const:'true',title:t('agentAcpFormYes')},{const:'false',title:t('agentAcpFormNo')}]:offered!;
          const index=current===undefined?-1:options.findIndex(option=>option.const===String(current));
          return <label key={name}>{label}{required?' *':''}<span id={hintId}>{field.description}{constraints}</span><select aria-label={label+(required?' *':'')} aria-describedby={hintId} value={index<0?'':String(index+1)} onChange={event=>{const selected=options[Number(event.target.value)-1];set(name,!selected?undefined:field.type==='boolean'?selected.const==='true':selected.const);}}><option value="">{t('agentAcpFormChoose')}</option>{options.map((option,i)=><option key={option.const} value={String(i+1)}>{optionLabel(option)}</option>)}</select></label>;
        }
        return <label key={name}>{label}{required?' *':''}<span id={hintId}>{field.description}{constraints}</span><input aria-label={label+(required?' *':'')} aria-describedby={hintId} type={field.type==='string'?'text':'number'} value={current===undefined?'':String(current)} onChange={event=>set(name,field.type==='string'?event.target.value:event.target.value===''?undefined:Number(event.target.value))}/></label>;
      })}
      {error && <p role="alert">{t('agentAcpFormInvalid')}</p>}<button type="button" onClick={reviewAnswers}>{t('agentAcpFormReviewButton')}</button>
    </>}
    <button type="button" onClick={()=>onAnswer('decline')}>{t('agentAcpFormDecline')}</button><button type="button" onClick={()=>onAnswer('cancel')}>{t('agentAcpFormCancel')}</button></fieldset>
  </section>;
}
