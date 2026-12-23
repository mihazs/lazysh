import {useEffect,useState} from 'react';
import {formatDateTime,formatNumber,t,useUi} from './i18n/core';
import {useProtectedInvoke} from './access';
import Modal from './Modal';
import {errorMessage} from './SessionTools';
import {parseSnapshot} from './agentReports';
import type {MultiplexerKind,MultiplexerTool,MuxSession} from './bridge';
import './ConnectedSheet.css';

type Offered={kind:MultiplexerKind;name:string}&Partial<Pick<MuxSession,'windows'|'attached'|'created'>>;
type Tree={tmuxAvailable?:boolean;herdrAvailable?:boolean;zellijAvailable?:boolean;tools?:MultiplexerTool[]};
type Invoke=ReturnType<typeof useProtectedInvoke>;

/** Each source is optional: a host without a multiplexer or the companion just offers less. */
async function readOffers(sessionId:string,invoke:Invoke) {
  const list=async <T,>(command:string,args:Record<string,unknown>={})=>{
    try { const value=await invoke<T[]>(command,{sessionId,...args});return Array.isArray(value)?value:[]; } catch { return []; }
  };
  const [tree,agents]=await Promise.all([
    invoke<Tree>('multiplexer_tree',{sessionId}).catch(()=>undefined),
    invoke('agent_snapshot',{sessionId}).then(parseSnapshot).catch(()=>[]),
  ]);
  const named=async(kind:'herdr'|'zellij')=>(await list<{name:string}>('multiplexer_sessions',{kind})).map(({name}):Offered=>({kind,name}));
  const sessions:Offered[]=[
    ...tree?.tmuxAvailable ? (await list<MuxSession>('list_multiplexer_sessions')).map((item):Offered=>({...item,kind:'tmux'})) : [],
    // The same rule as Sessions: only a fully supported Herdr attaches to a listed session.
    ...tree?.herdrAvailable && tree.tools?.some(tool=>tool.kind==='herdr' && tool.support==='full') ? await named('herdr') : [],
    ...tree?.zellijAvailable ? await named('zellij') : [],
  ];
  const directories=[...new Set(agents.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(row=>row.project)
    .filter(path=>path.startsWith('/') && !/[\x00-\x1f\x7f]/.test(path)))].slice(0,10);
  return {sessions,directories};
}
/** A `cd` for the fresh shell, typed without Enter so the person runs it. */
const changeDirectory=(path:string)=>`cd -- '${path.replaceAll("'","'\\''")}'`;

/** After a connect from a host row: what is already running on the host, and where work happened last. */
export default function ConnectedSheet({sessionId,onAttach,onType,close}:{sessionId:string;onAttach:(name:string,kind:MultiplexerKind,existing:boolean)=>Promise<void>;onType:(text:string)=>Promise<void>;close:()=>void}) {
  useUi();
  const invoke=useProtectedInvoke();
  const [offers,setOffers]=useState<Awaited<ReturnType<typeof readOffers>>>();
  const [page,setPage]=useState<'sessions'|'directories'>('sessions');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    void readOffers(sessionId,invoke).then(value=>{
      if(!current)return;
      if(!value.sessions.length && !value.directories.length){close();return;}
      setOffers(value);setPage(value.sessions.length?'sessions':'directories');
    });
    return()=>{current=false;};
  },[sessionId]);
  if(!offers)return null;
  async function choose(action:()=>Promise<void>) {
    setBusy(true);setError('');
    try { await action();close(); } catch(cause) { setError(errorMessage(cause));setBusy(false); }
  }
  return <Modal title={t('connectedSheetTitle')} step="offers" presentation="sheet" close={close}>
    <div className="connected-sheet">
      <div className="segmented" role="group" aria-label={t('connectedSheetTitle')}>
        <button type="button" aria-pressed={page==='sessions'} onClick={()=>setPage('sessions')}>{t('connectedSheetSessions')}</button>
        <button type="button" aria-pressed={page==='directories'} onClick={()=>setPage('directories')}>{t('connectedSheetDirectories')}</button>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {page==='sessions' ? offers.sessions.length ? <ul>{offers.sessions.map(item=><li key={`${item.kind}:${item.name}`}>
        <button type="button" disabled={busy} onClick={()=>void choose(()=>onAttach(item.name,item.kind,item.kind!=='tmux'))}>
          <strong>{item.name}</strong>
          <small>{[item.kind,
            item.windows===undefined?'':t('muxWindows',{total:formatNumber(item.windows),count:item.windows}),
            item.attached?t('connectedSheetInUse'):'',
            item.created?t('connectedSheetCreated',{date:formatDateTime(item.created*1000)}):'',
          ].filter(Boolean).join(' · ')}</small>
        </button></li>)}</ul> : <p>{t('connectedSheetNoSessions')}</p>
      : offers.directories.length ? <><p className="muted">{t('connectedSheetDirectoryHint')}</p><ul>{offers.directories.map(path=><li key={path}>
        <button type="button" disabled={busy} onClick={()=>void choose(()=>onType(changeDirectory(path)))}><strong>{path}</strong></button></li>)}</ul></> : <p>{t('muxNoProjects')}</p>}
      <button type="button" className="subtle-button" onClick={close}>{t('connectedSheetSkip')}</button>
    </div>
  </Modal>;
}
