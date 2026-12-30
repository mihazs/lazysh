import {validTmuxServer, type SessionAttachment} from './workspace';
import { observeCurrent } from "./asyncState";
import {bindProtectedInvoke, captureAccess} from './access';
import type {DesktopMuxRequest} from './useDesktopLaunch';
import {t,useUi,formatNumber} from './i18n/core';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { Layers, RefreshCw } from 'lucide-react';
import { errorMessage } from './SessionTools';
import type { MultiplexerKind, MultiplexerTool } from './bridge';
import { isTmuxFamily } from './multiplexerFamily';
import HerdrPanel from './HerdrPanel';
import ManagedHerdrPanel from './ManagedHerdrPanel';
import ZellijPanel from './ZellijPanel';
import MultiplexerShortcuts from './MultiplexerShortcuts';
import MultiplexerHistory from './MultiplexerHistory';
import { parseSnapshot } from './AgentPanel';
import { readMuxLayout, writeMuxLayout, type MuxLayout } from './muxLayout';

type Pane = { id: string; index: number; active: boolean; command: string; path: string; width: number; height: number; title: string };
type Window = { id: string; index: number; name: string; active: boolean; panes: Pane[] };
type Session = { id: string; name: string; windows: Window[] };
/** `serverToken` names the tmux server instance the rows were read from; a close, rename or resize carries it back so a replaced server refuses it (#2044). */
type Tree = { tmuxAvailable: boolean; herdrAvailable: boolean; zellijAvailable: boolean; rmuxAvailable?: boolean; tools?: MultiplexerTool[]; serverToken?: string; sessions: Session[] };
const limitedNotice = { tmux: 'muxLimitedTmux', rmux: 'muxLimitedRmux', zellij: 'muxLimitedZellij', herdr: 'muxLimitedHerdr' } as const;
/** Why a present tool is not admitted; the daemon one needs a restart, not a reinstall. */
const unsupportedNotice = { capabilities: 'muxUnsupportedRmux', daemonWire: 'muxUnsupportedRmuxDaemon' } as const;
type Action =
  | { type: 'createSession'; name: string; directory: string }
  | { type: 'renameSession' | 'renameWindow'; target: string; name: string }
  | { type: 'createWindow'; target: string; name: string; directory: string }
  | { type: 'selectWindow' | 'selectPane' | 'zoomPane' | 'closeSession' | 'closePane'; target: string }
  | { type: 'renamePane'; target: string; title: string }
  | { type: 'resizePane'; target: string; direction: 'left' | 'right' | 'up' | 'down'; amount: number }
  | { type: 'splitPane'; target: string; horizontal: boolean; directory: string };
type Edit = { type: 'createSession' } | { type: 'createWindow' | 'renameSession' | 'renameWindow' | 'renamePane'; target: string };
/** `server` is the token of the tree the person was looking at when the confirmation opened. */
type Closing = { action: { type: 'closeSession' | 'closePane'; target: string }; message: string; server?: string };
const fenced = new Set(['closeSession', 'closePane', 'renamePane', 'resizePane']);
// One keypress moves a divider this many cells; the host clamps it to what the layout allows.
const resizeStep = 5;
const resizeLabels = { left: 'muxResizeLeft', right: 'muxResizeRight', up: 'muxResizeUp', down: 'muxResizeDown' } as const;
const resizeGlyphs = { left: '←', right: '→', up: '↑', down: '↓' } as const;

export function MuxPanel({ sessionId, onAttach, attached, requested, onTools, onCancel, onLocalHerdrChanged }: { sessionId: string; onAttach: (name: string, kind?: MultiplexerKind, tmuxServer?: string, existing?: boolean) => Promise<void>; attached?: SessionAttachment; requested?:DesktopMuxRequest; onTools?: (tools: MultiplexerTool[]) => void; onCancel?:()=>void; onLocalHerdrChanged?:()=>void }) {
  useUi();
  const [lease]=useState(()=>requested?.lease ?? captureAccess());
  const invoke=useMemo(()=>bindProtectedInvoke(lease),[lease]);
  const requestedHerdr=requested?.mux.kind==='herdr';
  const requestedMux=requested?.mux.kind==='herdr' ? undefined : requested?.mux;
  const requestedFamily=requestedMux?.kind;
  const fixedFamily=requestedFamily ?? (isTmuxFamily(attached?.kind) ? attached.kind : undefined);
  const [selectedFamily, setSelectedFamily] = useState<'tmux'|'rmux'>('tmux');
  const family=fixedFamily ?? selectedFamily;
  const fixedServer=requestedMux ? requestedMux.tmuxServer : isTmuxFamily(attached?.kind) ? attached.tmuxServer ?? 'default' : undefined;
  const [selectedServer, setSelectedServer] = useState(fixedServer ?? 'default');
  const [serverDraft, setServerDraft] = useState(selectedServer);
  const tmuxServer = fixedServer ?? selectedServer;
  const serverArgs = {...(tmuxServer === 'default' ? {} : {tmuxServer}), ...(family === 'rmux' ? {kind: 'rmux'} : {})};
  const [tree, setTree] = useState<Tree | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<Edit | null>(null);
  const [closing, setClosing] = useState<Closing | null>(null);
  const [name, setName] = useState('');
  const [directory, setDirectory] = useState('.');
  const [persistent, setPersistent] = useState<Record<string, { name: string; label?: string }[]>>({});
  const [persistentName, setPersistentName] = useState('');
  const [herdr, setHerdr] = useState('');
  const [zellij, setZellij] = useState('');
  const [projects, setProjects] = useState<string[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [layout, setLayout] = useState(readMuxLayout);
  const generation = useRef(0);
  const locked = useRef(false);
  const currentOwner=(version:number)=>generation.current===version && lease.current() && (!requested || requested.sessionId===sessionId);
  async function readWorkspaces() {
    const tree=await invoke<Tree>('multiplexer_tree',{sessionId,...serverArgs});
    const sessions=requestedHerdr && tree.herdrAvailable
      ? await invoke<{name:string}[]>('multiplexer_sessions',{sessionId,kind:'herdr'}) : undefined;
    return {tree,sessions};
  }
  function acceptWorkspaces(value:Awaited<ReturnType<typeof readWorkspaces>>) {
    setTree(value.tree);setEdit(null);setClosing(null);if(value.tree.tools)onTools?.(value.tree.tools);
    if(value.sessions)setPersistent({herdr:value.sessions});
  }
  useEffect(() => {
    const current = ++generation.current;
    if(!currentOwner(current))return;
    setTree(null); setEdit(null); setClosing(null); setPersistent({}); setHerdr(''); setZellij(''); setProjects([]); setProjectsLoaded(false); setError(''); setBusy(true);
    observeCurrent(readWorkspaces(), () => currentOwner(current),
      acceptWorkspaces, error => setError(errorMessage(error)), () => setBusy(false));
    return () => { generation.current++; };
  }, [sessionId, tmuxServer, family]);
  useEffect(() => writeMuxLayout(layout), [layout]);
  async function run(action?: Action, attach?: string, kind?: MultiplexerKind, server = tree?.serverToken, existing = false) {
    if (locked.current || !currentOwner(generation.current)) return;
    locked.current = true;
    const current = generation.current;
    setBusy(true); setError('');
    try {
      if (attach !== undefined) {
        if (kind) { if (existing) await onAttach(attach, kind, undefined, true); else await onAttach(attach, kind); }
        else if (family === 'rmux') await onAttach(attach, 'rmux', tmuxServer === 'default' ? undefined : tmuxServer);
        else if (tmuxServer === 'default') await onAttach(attach);
        else await onAttach(attach, 'tmux', tmuxServer);
      }
      else {
        if (action && fenced.has(action.type) && !server) throw new Error(t('muxServerIdentityMissing'));
        if (action) await invoke('tmux_action', { sessionId, action: fenced.has(action.type) ? { ...action, server } : action, ...serverArgs });
        const value=await readWorkspaces();
        if(currentOwner(current))acceptWorkspaces(value);
      }
    } catch (e) { if (currentOwner(current)) setError(errorMessage(e)); }
    finally { locked.current = false; if (currentOwner(current)) setBusy(false); }
  }
  async function loadPersistent(kind: 'herdr' | 'zellij' | 'rex') {
    if (locked.current || !currentOwner(generation.current)) return;
    locked.current = true;
    const current = generation.current;
    setBusy(true); setError('');
    try {
      const sessions = await invoke<{ name: string; label?: string }[]>('multiplexer_sessions', { sessionId, kind });
      if (currentOwner(current)) setPersistent(value => ({ ...value, [kind]: sessions }));
    } catch (e) { if (currentOwner(current)) setError(errorMessage(e)); }
    finally { locked.current = false; if (currentOwner(current)) setBusy(false); }
  }
  /** The controlled session was renamed, or closed when no name is given: the open panel and the listed sessions follow it. */
  function changeZellij(renamed?: string) {
    setPersistent(value => ({ ...value, zellij: value.zellij?.flatMap(session => session.name !== zellij ? [session] : renamed ? [{ name: renamed }] : []) }));
    setZellij(renamed ?? '');
  }
  async function loadProjects() {
    if (locked.current || !currentOwner(generation.current)) return;
    locked.current = true;
    const current = generation.current;
    setBusy(true); setError('');
    try {
      const rows = parseSnapshot(await invoke('agent_snapshot', { sessionId }));
      const values = [...new Set(rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).map(row => row.project).filter(path => path.length > 0 && !/[\x00-\x1f\x7f]/.test(path)))];
      if (currentOwner(current)) { setProjects(values); setProjectsLoaded(true); }
    } catch (e) { if (currentOwner(current)) setError(errorMessage(e)); }
    finally { locked.current = false; if (currentOwner(current)) setBusy(false); }
  }
  function toolStatus(kind: MultiplexerKind, available: boolean) {
    const tool = tree?.tools?.find(item => item.kind === kind);
    if (!available) return t('muxMissing');
    if (!tool) return t(isTmuxFamily(kind) ? 'muxAvailable' : 'muxDetected');
    return `${tool.version ?? ''} (${t(tool.support === 'full' ? 'muxSupported' : tool.support === 'unsupported' ? 'muxUnsupported' : 'muxLimited')})`.trim();
  }
  const rmuxUnsupported = !!tree?.tools?.some(tool => tool.kind === 'rmux' && tool.support === 'unsupported');
  const familyAvailable = family === 'rmux' ? !!tree?.rmuxAvailable && !rmuxUnsupported : !!tree?.tmuxAvailable;
  function begin(value: Edit, initial = '') { setEdit(value); setClosing(null); setName(initial); setError(''); }
  function confirmClose(value: Omit<Closing, 'server'>) { setClosing({ ...value, server: tree?.serverToken }); setEdit(null); setError(''); }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!edit || !name.trim()) return;
    if (edit.type === 'createSession') void run({ ...edit, name, directory });
    else if (edit.type === 'createWindow') void run({ type: 'createWindow', target: edit.target, name, directory });
    else if (edit.type === 'renamePane') void run({ type: 'renamePane', target: edit.target, title: name });
    else void run({ type: edit.type, target: edit.target, name });
  }
  return <section className="tool-panel multiplexer-panel" aria-label={t('muxTitle')}>
    {requested && <p className="security-note">{t('desktopLaunchMuxPicker')}</p>}
    {onCancel && <button type="button" className="subtle-button" onClick={onCancel}>{t('appCancel')}</button>}
    {!requestedHerdr && <div className="tool-bar"><label>{t(family === 'rmux' ? 'muxServerRmux' : 'muxServer')}<input value={fixedServer ?? serverDraft} disabled={busy || fixedServer!==undefined} onChange={event=>setServerDraft(event.target.value)} placeholder="default" /></label>
      {fixedServer===undefined && <button className="subtle-button" disabled={busy || !validTmuxServer(serverDraft)} onClick={()=>{setError('');setSelectedServer(serverDraft);}}>{t('muxBrowseServer')}</button>}<span>{t('muxServerValue',{server:tmuxServer})}</span></div>}
    <div className="tool-bar"><h3>{t('muxWorkspaces')}</h3><button className="subtle-button" disabled={busy} onClick={() => void run()}><RefreshCw size={15} /> {t('agentsRefresh')}</button>
      {!requested && familyAvailable && <button className="subtle-button" disabled={busy} onClick={() => begin({ type: 'createSession' })}>{t('muxNewSession')}</button>}
      {!requested && fixedFamily === undefined && tree && (family === 'rmux' ? tree.tmuxAvailable : tree.rmuxAvailable && !rmuxUnsupported) && <button className="subtle-button" disabled={busy} onClick={() => setSelectedFamily(family === 'rmux' ? 'tmux' : 'rmux')}>{t(family === 'rmux' ? 'muxBrowseTmux' : 'muxBrowseRmux')}</button>}</div>
    {!requested && <div className="tool-bar"><label>{t('muxLayout')}<select value={layout} onChange={e => setLayout(e.target.value as MuxLayout)}><option value="list">{t('muxList')}</option><option value="accordion">{t('jumpAccordion')}</option><option value="grid">{t('jumpGrid')}</option></select></label><button className="subtle-button" disabled={busy} onClick={() => void loadProjects()}>{t('muxProjects')}</button></div>}
    {projects.length > 0 && <label>{t('muxRecentDirectory')}<select value={projects.includes(directory) ? directory : ''} onChange={e => setDirectory(e.target.value)}><option value="" disabled>{t('muxChooseProject')}</option>{projects.map(project => <option key={project} value={project}>{project}</option>)}</select></label>}
    {projectsLoaded && projects.length === 0 && <p>{t('muxNoProjects')}</p>}
    {attached && attached.kind !== 'zellij' && attached.kind !== 'rex' && !(attached.kind==='herdr' && tree?.tools?.some(tool=>tool.kind==='herdr' && tool.support==='degraded')) && <MultiplexerShortcuts key={`${sessionId}:${attached.kind}`} sessionId={sessionId} kind={attached.kind} />}
    {attached && attached.kind !== 'rex' && !requested && tree && !tree.tools?.some(tool => tool.kind === attached.kind && tool.missing.includes('history')) && <MultiplexerHistory key={`${sessionId}:${attached.kind}:${attached.name}:${attached.tmuxServer ?? ''}`} sessionId={sessionId} attached={attached} />}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {busy && <p className="loading" role="status">{t('muxReading')}</p>}
    {requested && tree && !(requestedHerdr ? tree.herdrAvailable : familyAvailable) && <p role="status">{t(onCancel?'desktopLaunchLocalMuxUnavailable':'desktopLaunchMuxUnavailable',{kind:requested.mux.kind})}</p>}
    {!requested && tree && <p className="muted">tmux {toolStatus('tmux', tree.tmuxAvailable)} · rmux {toolStatus('rmux', !!tree.rmuxAvailable)} · Herdr {toolStatus('herdr', tree.herdrAvailable)} · Zellij {toolStatus('zellij', tree.zellijAvailable)}</p>}
    {!requested && (!sessionId.startsWith('local:') || onLocalHerdrChanged) && <ManagedHerdrPanel sessionId={sessionId} onChanged={onLocalHerdrChanged && (()=>{onLocalHerdrChanged();void run();})} />}
    {tree?.tools?.filter(tool => tool.support !== 'full' && (!requested || tool.kind===requested.mux.kind)).map(tool => <p key={tool.kind} className="security-note" role="note">{tool.kind==='herdr' && tool.schemaVersion!==undefined && tool.schemaVersion!==1 ? t('muxLimitedHerdrSchema',{schema:tool.schemaVersion}) : t(tool.support === 'unsupported' ? unsupportedNotice[tool.reason ?? 'capabilities'] : tool.kind==='rmux' && !tool.missing.includes('confirmedInput') ? 'muxLimitedRmuxBound' : limitedNotice[tool.kind])}</p>)}
    {(requestedHerdr ? tree?.herdrAvailable : !requested && (tree?.herdrAvailable || tree?.zellijAvailable)) && <div>{!requested && <label>{t('muxPersistentName')}<input value={persistentName} onChange={e => setPersistentName(e.target.value)} maxLength={200} disabled={busy} /></label>}
      {(['herdr', 'zellij'] as const).filter(kind => (!requested || kind==='herdr') && (kind === 'herdr' ? tree!.herdrAvailable : tree!.zellijAvailable)).map(kind => <div key={kind}>
        {!requested && <div className="tool-bar"><button className="subtle-button" disabled={busy} onClick={() => void loadPersistent(kind)}>{t('muxListSessions',{kind})}</button>
          {(kind !== 'herdr' || tree!.tools?.some(tool=>tool.kind==='herdr' && !tool.missing.includes('create'))) && <button className="subtle-button" disabled={busy || !persistentName.trim()} onClick={() => void run(undefined, persistentName, kind)}>{t('muxOpenSession',{kind})}</button>}</div>}
        {persistent[kind]?.length === 0 && <p>{t('muxNoSessions',{kind})}</p>}
        {persistent[kind]?.map(session => <div className="mux-row" key={session.name}><strong>{kind}: {session.name}</strong>{(kind !== 'herdr' || tree!.tools?.some(tool=>tool.kind==='herdr' && tool.support==='full')) && <button className="subtle-button" disabled={busy} onClick={() => void run(undefined, session.name, kind, undefined, true)}>{t('muxAttachKind',{kind,name:session.name})}</button>}{!requested && (kind === 'herdr' ? <button className="subtle-button" disabled={busy} onClick={() => setHerdr(session.name)}>{t('muxBrowseHerdr',{name:session.name})}</button> : <button className="subtle-button" disabled={busy} onClick={() => setZellij(session.name)}>{t('muxControlZellij',{name:session.name})}</button>)}</div>)}
      </div>)}{!requested && <p>{t('muxPersistentHint')}</p>}</div>}
    {!requested && tree && !sessionId.startsWith('local:') && <details>
      <summary>{t('muxRexTitle')}</summary>
      <div className="tool-bar"><button className="subtle-button" disabled={busy} onClick={() => void loadPersistent('rex')}>{t('muxListSessions',{kind:'Rex'})}</button></div>
      {persistent.rex?.length === 0 && <p>{t('muxNoSessions',{kind:'Rex'})}</p>}
      {persistent.rex?.map(block => <div className="mux-row" key={block.name}><div><strong>{block.label ?? 'Rex'}</strong><small>{block.name}</small></div>
        <button className="subtle-button" disabled={busy} onClick={() => void run(undefined, block.name, 'rex', undefined, true)}>{t('muxAttachKind',{kind:'Rex',name:block.label ?? block.name})}</button></div>)}
      <p>{t('muxRexHint')}</p>
    </details>}
    {herdr && <HerdrPanel sessionId={sessionId} name={herdr} projectDirectory={directory} navigationOnly={tree?.tools?.some(tool=>tool.kind==='herdr' && tool.support==='degraded')} />}
    {zellij && <ZellijPanel key={`${sessionId}:${zellij}`} sessionId={sessionId} name={zellij} projectDirectory={directory} missing={tree?.tools?.find(tool=>tool.kind==='zellij')?.missing} attachedHere={attached?.kind==='zellij' && attached.name===zellij} onRenamed={renamed=>changeZellij(renamed)} onClosed={()=>changeZellij()} />}
    {closing && <div role="alertdialog" aria-label={t('muxConfirmClose')} aria-describedby="mux-close-message" className="security-note"><p id="mux-close-message">{closing.message}</p>
      <button className="subtle-button" disabled={busy} onClick={() => void run(closing.action, undefined, undefined, closing.server)}>{t('muxConfirmClose')}</button><button className="subtle-button" disabled={busy} onClick={() => setClosing(null)}>{t('appCancel')}</button></div>}
    {edit && <form onSubmit={submit} aria-label={t('muxDetails')}><label>{t('appName')}<input autoFocus maxLength={200} value={name} onChange={e => setName(e.target.value)} required disabled={busy} /></label>
      {(edit.type === 'createSession' || edit.type === 'createWindow') && <label>{t('muxDirectory')}<input value={directory} onChange={e => setDirectory(e.target.value)} required disabled={busy} placeholder="/home/user/project" /></label>}
      <button className="subtle-button" type="submit" disabled={busy || !name.trim()}>{t('muxSave')}</button><button className="subtle-button" type="button" disabled={busy} onClick={() => setEdit(null)}>{t('appCancel')}</button></form>}
    {!requestedHerdr && tree?.sessions.length === 0 && !busy && <div className="panel-empty"><Layers size={28} /><h3>{t(family === 'rmux' ? 'muxNoRmux' : 'muxNoTmux')}</h3>{!requested && <p>{t('muxCreateHint')}</p>}</div>}
    <div className={`mux-list mux-layout-${layout}`}>{!requestedHerdr && tree?.sessions.map(session => <details key={`${layout}:${session.id}`} open={layout !== 'accordion'}>
      <summary>{family === 'rmux' ? `rmux: ${session.name}` : session.name} · {t('muxWindows',{total:formatNumber(session.windows.length),count:session.windows.length})}</summary>
      <div className="tool-bar"><button className="subtle-button" disabled={busy} onClick={() => void run(undefined, session.name)}>{t('muxAttach',{name:session.name})}</button>
        {!requested && <button className="subtle-button" disabled={busy} onClick={() => begin({ type: 'renameSession', target: session.id }, session.name)}>{t('muxRenameSession')}</button>}
        {!requested && <button className="subtle-button" disabled={busy} onClick={() => begin({ type: 'createWindow', target: session.id })}>{t('muxNewWindow')}</button>}
        {!requested && <button className="subtle-button" disabled={busy} onClick={() => confirmClose({ action: { type: 'closeSession', target: session.id }, message: t('muxConfirmCloseSession', { name: session.name }) })}>{t('muxCloseSession')}</button>}</div>
      {!requested && session.windows.map(window => <details key={window.id} open><summary>{formatNumber(window.index)}: {window.name}{window.active ? ` · ${t('muxActive')}` : ''}</summary>
        <div className="tool-bar"><button className="subtle-button" disabled={busy} onClick={() => void run({ type: 'selectWindow', target: window.id })}>{t('muxSelectWindow',{index:formatNumber(window.index)})}</button>
          <button className="subtle-button" disabled={busy} onClick={() => begin({ type: 'renameWindow', target: window.id }, window.name)}>{t('muxRenameWindow')}</button></div>
        {window.panes.map(pane => <div className="mux-row" key={pane.id}><div><strong>{pane.command} · {pane.id}{pane.active ? ` · ${t('muxActive')}` : ''}</strong><small>{pane.path} · {formatNumber(pane.width)}×{formatNumber(pane.height)}{pane.title ? ` · ${pane.title}` : ''}</small></div>
          <button className="subtle-button" disabled={busy} onClick={() => void run({ type: 'selectPane', target: pane.id })}>{t('muxSelect',{id:pane.id})}</button>
          <button className="subtle-button" disabled={busy} onClick={() => void run({ type: 'zoomPane', target: pane.id })}>{t('muxZoom',{id:pane.id})}</button>
          <button className="subtle-button" disabled={busy} onClick={() => void run({ type: 'splitPane', target: pane.id, horizontal: true, directory: pane.path })}>{t('muxSplitHorizontal',{id:pane.id})}</button>
          <button className="subtle-button" disabled={busy} onClick={() => void run({ type: 'splitPane', target: pane.id, horizontal: false, directory: pane.path })}>{t('muxSplitVertical',{id:pane.id})}</button>
          <button className="subtle-button" disabled={busy} onClick={() => begin({ type: 'renamePane', target: pane.id }, pane.title)}>{t('muxRenamePane',{id:pane.id})}</button>
          {(['left', 'right', 'up', 'down'] as const).map(direction => <button key={direction} className="subtle-button" disabled={busy} aria-label={t(resizeLabels[direction],{id:pane.id})} onClick={() => void run({ type: 'resizePane', target: pane.id, direction, amount: resizeStep })}>{resizeGlyphs[direction]}</button>)}
          <button className="subtle-button" disabled={busy} onClick={() => confirmClose({ action: { type: 'closePane', target: pane.id }, message: t('muxConfirmClosePane', { id: pane.id, command: pane.command, path: pane.path }) })}>{t('muxClosePane',{id:pane.id})}</button>
        </div>)}
      </details>)}
    </details>)}</div>
    <p>{t('muxDetachHint')}</p>
  </section>;
}
