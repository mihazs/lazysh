import Modal from './Modal';
import {adoptDraft,clearDraft,flushDrafts,herdrRuntimeId,launchDraftKey,paneDraftKey,pendingInitialDrafts,saveInitialDraft,useDraftHydration} from './agentDrafts';
import {validTerminalDraft} from './ChatTerminalInput';
import {Ellipsis,FolderPlus,GitBranchPlus,SquarePlus} from 'lucide-react';
import {useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {bindProtectedInvoke,type AccessLease} from './access';
import AgentLaunchOptionsFields,{YoloNote} from './AgentLaunchOptionsFields';
import {initialOptions,launchArguments,noOptions,yoloFlags,type ArgumentProblem} from './agentLaunchOptions';
import {agentNames} from './agentImagePreferences';
import DirectoryPicker,{type Load} from './DirectoryPicker';
import Spinner from './Spinner';
import type {Starting} from './startingProgress';
import type {ReportedSessionSource} from './HerdrSessionDetails';
import {agentName,branchFromLabel,newTerminalId,knownDirectories,launchPromptTooLarge,suggestWorktreePath,validAbsolutePath,validBase,validBranch,validLabel,validPrompt,validSessionId,validWindowsAbsolutePath,workspaceDirectory,worktreeSource} from './herdrCreate';
import {t,useUi} from './i18n/core';
import {pathBasename} from './relativeTime';
import {captureUiError,uiErrorText,type UiErrorCause} from './i18n/localError';
import type {HerdrTree} from './useHerdrNavigation';
import './HerdrWorkspaceCreateDialog.css';

type AgentKind={kind:string;label:string;executable:string;prompt:boolean;installed:boolean;nativeWindows?:true;shim?:true};
type Repository={root:string;main:string;head:string;detached:boolean;worktrees:string[]};
type Stage='folder'|'folderCheck'|'worktree'|'workspace'|'tab'|'window'|'pane'|'terminal'|'agentCheck'|'agent';
type Step={stage:Stage;argv:string[];command:string};
type Outcome={folder?:string;worktree?:string;workspaceId?:string;tabId?:string;paneId?:string;terminalId?:string;agent?:string;failure?:{stage:Stage;message:string}};
type Target={type:'directory';label:string;directory:string;create?:boolean}|{type:'worktree';repository:string;branch:string;base:string;path:string};
type Request={target:Target;/** Herdr only: a new tab of this workspace instead of a new workspace. */placement?:{type:'tab';workspace:string};agent?:{kind:string;name:string;prompt?:string;resume?:string;args?:string[]};/** A new terminal session only: the identifier the agent's hooks report back. */terminalId?:string};
export type AgentLaunchRequest=Request;
/** Opens the new terminal session of a launch that has no multiplexer; it rejects when the session cannot be opened. */
export type OpenTerminal=(request:Request,draft?:string)=>Promise<void>;
/** The session's tmux or Zellij, which the launcher starts the agent in; Herdr is addressed by `server`. */
type Multiplexer={kind:'tmux'|'rmux'|'zellij';name:string;tmuxServer?:string};
type Location='folder'|'new'|'worktree';
type Placement='workspace'|'tab';
type Shared={sessionId:string;server:string;/** The host and multiplexer server whose fresh Claude Code or Codex pane can claim a first prompt too long for the launch argument; only the Agent view that can claim it passes one. */draftOwner?:string;lease:AccessLease;disabled:boolean;tree?:HerdrTree;reports?:ReportedSessionSource;/** Known host folders when `tree` and `reports` give none. */projects?:readonly string[];/** Called with the new Herdr workspace, or the new tmux or Zellij pane, and what was started there. */onCreated:(id:string,started?:Pick<Starting,'agent'|'folder'>)=>void};
type Source={workspace_id:string;label:string;directory:string};
type Invalid='herdrCreateInvalidLabel'|'herdrCreateInvalidDirectory'|'herdrCreateNotRepository'|'herdrCreateInvalidBranch'|'herdrCreateInvalidBase'|'herdrCreateAgentRequired'|'herdrCreateInvalidPrompt'|'agentLaunchAgentRequired'|'agentLaunchInvalidPrompt'|'agentLaunchPromptTooLong'|'agentLaunchInvalidDraft'|'agentLaunchWindowsPath';
const deferrable=(kind?:string)=>kind==='claude'||kind==='codex';

const stageKeys={folder:'agentLaunchStageFolder',folderCheck:'agentLaunchStageFolderCheck',worktree:'herdrCreateStageWorktree',workspace:'herdrCreateStageWorkspace',tab:'agentLaunchStageTab',window:'agentLaunchStageWindow',pane:'agentLaunchStagePane',terminal:'agentLaunchStageTerminal',agentCheck:'herdrCreateStageAgentCheck',agent:'herdrCreateStageAgent'} as const;
const placementKeys={workspace:'agentLaunchPlacementWorkspace',tab:'agentLaunchPlacementTab'} as const;
const locationKeys={folder:'agentLaunchFolderExisting',new:'agentLaunchFolderNew',worktree:'agentLaunchWorktree'} as const;

/** Opens the "New workspace" flow; nothing runs before the reviewed commands are confirmed. `agentFirst` opens it with "start an agent" already chosen. */
export function HerdrWorkspaceCreate({label,agentFirst,...props}:Shared&{label?:string;agentFirst?:boolean}) {
  useUi();
  const [open,setOpen]=useState(false);
  return <>
    <button className="subtle-button herdr-create-trigger" disabled={props.disabled} onClick={()=>setOpen(true)}><FolderPlus size={16} aria-hidden="true"/>{label??t('herdrCreateWorkspace')}</button>
    {open && <CreateFlow {...props} agentFirst={agentFirst} close={()=>setOpen(false)}/>}
  </>;
}
/** Opens the worktree flow of the focused workspace (else the first one that reported a directory) with "start an agent" already chosen; nothing runs before the reviewed commands are confirmed. */
export function HerdrWorktreeCreate({label,tree,...props}:Shared&{tree:HerdrTree;label:string}) {
  useUi();
  const [open,setOpen]=useState(false);
  const source=worktreeSource(tree);
  if(!source)return null;
  return <>
    <button type="button" className="subtle-button herdr-create-trigger" disabled={props.disabled} onClick={()=>setOpen(true)}><GitBranchPlus size={16} aria-hidden="true"/>{label}</button>
    {open && <CreateFlow {...props} tree={tree} source={source} agentFirst close={()=>setOpen(false)}/>}
  </>;
}
/** The session's multiplexer as the flow addresses it: Herdr by `server`, tmux, rmux and Zellij by `multiplexer`. */
type LaunchHost=Multiplexer|{kind:'herdr';name:string};
const flowHost=(multiplexer:LaunchHost)=>({server:multiplexer.name,multiplexer:multiplexer.kind==='herdr'?undefined:multiplexer});
type LaunchProps=Omit<Shared,'server'|'disabled'>&({multiplexer:LaunchHost;openTerminal?:undefined}|{multiplexer?:undefined;openTerminal:OpenTerminal});
/** The Agent view's New agent flow: the attached multiplexer, or a new terminal session when there is none (`openTerminal`), an existing or new folder or a new worktree, and an agent that must be chosen. Nothing runs before the reviewed commands are confirmed. */
export function AgentLaunchFlow({multiplexer,openTerminal,close,...props}:LaunchProps&{close:()=>void}) {
  return <CreateFlow {...props} disabled={false} {...(multiplexer?flowHost(multiplexer):{server:''})} openTerminal={openTerminal} launcher close={close}/>;
}
/** A New agent button that opens the flow. */
export function AgentLaunch({label,disabled,...props}:LaunchProps&{label:string;disabled:boolean}) {
  useUi();
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className="subtle-button herdr-create-trigger" disabled={disabled} onClick={()=>setOpen(true)}><SquarePlus size={16} aria-hidden="true"/>{label}</button>
    {open && <AgentLaunchFlow {...props} close={()=>setOpen(false)}/>}
  </>;
}
/** The launch that continues an earlier session with the agent's own resume command, in a new pane of its folder; nothing when the ID or the folder is not valid on the host. */
export function resumeRequest(agent:'claude'|'codex',id:string,folder:string):Request|undefined {
  if(!validSessionId(id) || !validAbsolutePath(folder))return undefined;
  const label=pathBasename(folder);
  return {target:{type:'directory',label:validLabel(label)?label:agent,directory:folder},agent:{kind:agent,name:agentName(agent),resume:id}};
}
/** Resumes an earlier session in a new pane: the dialog opens on the review of the exact commands, and nothing runs before they are confirmed. */
export function AgentResume({multiplexer,openTerminal,request,close,...props}:LaunchProps&{request:Request;close:()=>void}) {
  useUi();
  const [reviewRequest]=useState(()=>openTerminal?{...request,terminalId:newTerminalId()}:request);
  return <CreateFlow {...props} {...(multiplexer?flowHost(multiplexer):{server:''})} openTerminal={openTerminal} disabled={false} resume={reviewRequest} close={close}/>;
}
/** A space's overflow menu, opened by its button or a long press; "New worktree" needs a reported directory, which the dialog checks is in a Git repository. Escape is handled while capturing so the phone sidebar's own Escape (close the sidebar) never sees it. */
export function HerdrSpaceActions({workspace,open,onOpenChange,...props}:Shared&{tree:HerdrTree;workspace:{workspace_id:string;label:string};open:boolean;onOpenChange:(open:boolean)=>void}) {
  useUi();
  const [creating,setCreating]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
  const change=useRef(onOpenChange);change.current=onOpenChange;
  useEffect(()=>{
    if(!open)return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const back=(event:Event)=>{event.preventDefault();event.stopImmediatePropagation();change.current(false);trigger.current?.focus();};
    window.addEventListener('lazysh-workspace-back',back,true);
    return()=>window.removeEventListener('lazysh-workspace-back',back,true);
  },[open]);
  const directory=workspaceDirectory(props.tree,workspace.workspace_id);
  if(!directory)return null;
  const name=t('herdrSpaceActions',{name:workspace.label});
  return <div className="herdr-space-actions" onBlur={event=>{if(open && !event.currentTarget.contains(event.relatedTarget))onOpenChange(false);}}
    onKeyDownCapture={event=>{if(open && event.key==='Escape'){event.preventDefault();event.stopPropagation();onOpenChange(false);trigger.current?.focus();}}}>
    <button ref={trigger} type="button" className="icon-button" title={name} aria-label={name} aria-haspopup="menu" aria-expanded={open} disabled={props.disabled} onClick={()=>onOpenChange(!open)}><Ellipsis size={18} aria-hidden="true"/></button>
    {open && <div ref={menu} className="herdr-space-menu" role="menu" aria-label={name}>
      <button type="button" role="menuitem" disabled={props.disabled} onClick={()=>{trigger.current?.focus();onOpenChange(false);setCreating(true);}}><GitBranchPlus size={17} aria-hidden="true"/>{t('herdrCreateWorktree',{name:workspace.label})}</button>
    </div>}
    {creating && <CreateFlow {...props} source={{...workspace,directory}} close={()=>setCreating(false)}/>}
  </div>;
}


function CreateFlow({sessionId,server,lease,tree,reports,projects:known,source,onCreated,close,agentFirst,multiplexer,openTerminal,launcher,resume,draftOwner}:Shared&{source?:Source;close:()=>void;agentFirst?:boolean;multiplexer?:Multiplexer;openTerminal?:OpenTerminal;launcher?:boolean;/** A launch that is already chosen: the flow starts at its review. */resume?:Request}) {
  useUi();
  const invoke=useMemo(()=>bindProtectedInvoke(lease),[lease]);
  const alive=useRef(true);
  // Set again on mount: React's development StrictMode runs the cleanup once before the dialog is shown.
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const owns=()=>alive.current && lease.current();
  const busy=(text:string)=><p role="status" className="herdr-create-status"><Spinner/>{text}</p>;
  const [phase,setPhase]=useState<'form'|'review'|'running'|'result'>(resume?'review':'form');
  const [problem,setProblem]=useState<UiErrorCause>('');
  const [invalid,setInvalid]=useState<Invalid>();
  const [label,setLabel]=useState('');
  const [directory,setDirectory]=useState('');
  const [location,setLocation]=useState<Location>('folder');
  const [repository,setRepository]=useState<Load<Repository>|undefined>(source?{state:'loading'}:undefined);
  const [branch,setBranch]=useState('');
  const [base,setBase]=useState('');
  const [path,setPath]=useState('');
  const [pathEdited,setPathEdited]=useState(false);
  const [placement,setPlacement]=useState<Placement>('workspace');
  const [tabWorkspace,setTabWorkspace]=useState('');
  const [startAgent,setStartAgent]=useState(!!agentFirst || !!launcher);
  const [kinds,setKinds]=useState<Load<AgentKind[]>>();
  const [kind,setKind]=useState('');
  const [prompt,setPrompt]=useState('');
  // A Herdr flow names its session by `server`; tmux and Zellij name theirs by `multiplexer`, and a new terminal has neither.
  const herdrFlow=!multiplexer && !openTerminal;
  const unclaimed=useDraftHydration()==='ready'&&draftOwner?pendingInitialDrafts(draftOwner):[];
  // A recovered text is discarded from storage once the launch holds it again.
  const recovered=useRef<string|undefined>(undefined);
  const [options,setOptions]=useState(noOptions);
  const [argumentProblem,setArgumentProblem]=useState<ArgumentProblem>();
  const [review,setReview]=useState<{request:Request;steps:Step[];draft?:string;held?:boolean}>();
  const [outcome,setOutcome]=useState<Outcome>();
  // One Herdr agent name per kind, so reviewing again shows the same command.
  const names=useRef(new Map<string,string>());
  const nameFor=(kind:string)=>{const name=names.current.get(kind)??agentName(kind);names.current.set(kind,name);return name;};
  const selected=kinds?.state==='ready'?kinds.value.find(item=>item.kind===kind && item.installed):undefined;
  const nativeWindows=!!openTerminal && kinds?.state==='ready' && kinds.value.some(item=>item.nativeWindows);
  const shim=nativeWindows && selected?.shim;
  const validPath=nativeWindows?validWindowsAbsolutePath:validAbsolutePath;
  const invalidPath=nativeWindows?'agentLaunchWindowsPath':'herdrCreateInvalidDirectory';
  // A new worktree branches from a repository: the workspace's own, or the folder the launcher read.
  const worktree=!!source || (!!launcher && location==='worktree');
  // tmux, Zellij and a new terminal hand the prompt to the agent as one argument, so it may span lines.
  const multiline=!!multiplexer || !!openTerminal;
  const projects=known ?? (reports?.available && reports.host===sessionId && reports.lease.current()?[...reports.rows].sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(row=>row.project):[]);
  const recent=knownDirectories(tree,projects,nativeWindows);
  function readRepository(directory:string,name:string) {
    setRepository({state:'loading'});
    void invoke<Repository>('herdr_repository',{sessionId,directory}).then(value=>{
      if(!owns())return;
      setRepository({state:'ready',value});
      const suggested=branchFromLabel(name,value.head);
      setBranch(suggested);setBase(value.head);setPath(suggestWorktreePath(value,suggested,nativeWindows));setPathEdited(false);
    },error=>{if(owns())setRepository({state:'failed',cause:captureUiError(error)});});
  }
  useEffect(()=>{if(source)readRepository(source.directory,source.label);},[]);
  function chooseAgent(value:boolean) {
    setStartAgent(value);setInvalid(undefined);
    if(!value || (kinds && kinds.state!=='failed'))return;
    setKinds({state:'loading'});
    void invoke<AgentKind[]>('herdr_agent_kinds',{sessionId,...(openTerminal?{terminalLaunch:true}:{})}).then(value=>{if(owns())setKinds({state:'ready',value});},error=>{if(owns())setKinds({state:'failed',cause:captureUiError(error)});});
  }
  useEffect(()=>{if(agentFirst || launcher)chooseAgent(true);},[]);
  function chooseDirectory(value:string) {
    setDirectory(value);
    // A repository read for another folder no longer applies.
    if(launcher)setRepository(undefined);
  }
  // Herdr's launcher puts the agent in a new workspace or in a new tab of one of the session's workspaces, the focused one first.
  const herdr=!!launcher && !multiplexer && !nativeWindows;
  const workspaces=[...tree?.workspaces??[]].sort((a,b)=>Number(b.focused)-Number(a.focused));
  const tabbed=herdr && placement==='tab' && !!tabWorkspace;
  function chooseWorkspace(id:string) {
    setTabWorkspace(id);
    // The folder starts where that workspace works; it can still be changed.
    const folder=tree && location!=='new'?workspaceDirectory(tree,id):undefined;
    if(folder)chooseDirectory(folder);
  }
  function choosePlacement(value:Placement) {
    setPlacement(value);setInvalid(undefined);
    if(value==='tab')chooseWorkspace(tabWorkspace || workspaces[0]?.workspace_id || '');
  }
  function target():Target|Invalid {
    if(!worktree) {
      // The launcher's label is optional: the folder's name stands in for it.
      const name=launcher?label.trim() || pathBasename(directory) || selected?.label || '':label;
      if(!validLabel(name))return 'herdrCreateInvalidLabel';
      if(!validPath(directory))return invalidPath;
      return {type:'directory',label:name,directory,...(location==='new'?{create:true}:{})};
    }
    if(repository?.state!=='ready')return 'herdrCreateNotRepository';
    if(!validBranch(branch))return 'herdrCreateInvalidBranch';
    if(!validBase(base))return 'herdrCreateInvalidBase';
    if(!validPath(path))return invalidPath;
    return {type:'worktree',repository:repository.value.root,branch,base,path};
  }
  async function submit(event:FormEvent) {
    event.preventDefault();
    const value=target();
    // Too long for the argument (or, on Herdr, over several lines): tmux or a managed Herdr starts Claude Code or Codex without it and keeps the whole text as an unsent draft of that pane.
    const held=!!draftOwner && (multiplexer?.kind==='tmux' || herdrFlow) && deferrable(selected?.kind) && !!selected?.prompt && (launchPromptTooLarge(prompt) || herdrFlow && /[\r\n]/.test(prompt));
    const promptIssue:Invalid|undefined=held?(validTerminalDraft(prompt,Infinity)?undefined:'agentLaunchInvalidDraft'):selected?.prompt && !shim
      ? launchPromptTooLarge(prompt)?'agentLaunchPromptTooLong':!validPrompt(prompt,multiline)?(multiline?'agentLaunchInvalidPrompt':'herdrCreateInvalidPrompt'):undefined
      : undefined;
    const choice:Invalid|undefined=!startAgent?undefined:!selected?(launcher?'agentLaunchAgentRequired':'herdrCreateAgentRequired'):promptIssue;
    // The launcher asks for the agent first, the workspace dialogs for the location first.
    const check=launcher?choice??(typeof value==='string'?value:undefined):typeof value==='string'?value:choice;
    setInvalid(check);
    const launch=startAgent && selected && !shim ? launchArguments(selected.kind,options) : undefined;
    setArgumentProblem(launch && 'problem' in launch ? launch.problem : undefined);
    if(check || typeof value==='string' || (launch && 'problem' in launch))return;
    // An old request has no `args`: they are sent only when there are some.
    const args=launch && 'args' in launch && launch.args.length>0 ? {args:launch.args} : {};
    const request:Request={target:value,...(tabbed?{placement:{type:'tab',workspace:tabWorkspace}}:{}),...(startAgent && selected?{agent:{kind:selected.kind,name:nameFor(selected.kind),...(!shim && !held && selected.prompt && prompt.trim()?{prompt}:{}),...args}}:{}),...(openTerminal?{terminalId:newTerminalId()}:{})};
    await showPlan(request,shim && prompt.trim() || held?prompt:undefined,held);
  }
  async function showPlan(request:Request,draft?:string,held?:boolean) {
    setProblem('');
    try {
      const plan=await invoke<{steps:Step[]}>(openTerminal?'terminal_launch_plan':multiplexer?'multiplexer_launch_plan':'herdr_workspace_plan',openTerminal?{request,...(nativeWindows?{sessionId}:{})}:multiplexer?{multiplexer,request}:{name:server,request});
      if(owns()){setReview({request,steps:plan.steps,draft,held});setPhase('review');}
    } catch(error){if(owns())setProblem(captureUiError(error));}
  }
  useEffect(()=>{if(resume)void showPlan(resume);},[]);
  const running=useRef(false);
  /** The launch whose reply was lost: its text stays saved, and the same review never starts a second agent. */
  const dispatched=useRef<Request|undefined>(undefined);
  async function confirm() {
    if(!review || phase!=='review' || running.current || dispatched.current===review.request)return;
    running.current=true;setPhase('running');setProblem('');
    const agent=review.request.agent?.kind;
    const launchKey=review.held && draftOwner && agent ? launchDraftKey(draftOwner,agent,newTerminalId()) : undefined;
    try {
      // The whole text is committed before anything starts, so a failed launch or a reload never loses it.
      if(launchKey && !await saveInitialDraft(launchKey,review.draft!)) {
        if(owns()){setProblem(t('agentLaunchDraftNotSaved'));setPhase('review');}
        return;
      }
      if(launchKey)dispatched.current=review.request;
      if(launchKey && recovered.current){clearDraft(recovered.current);recovered.current=undefined;}
      const result=await invoke<Outcome>(openTerminal?'terminal_launch_prepare':multiplexer?'multiplexer_launch':'herdr_workspace_create',openTerminal?{sessionId,request:review.request}:multiplexer?{sessionId,multiplexer,request:review.request}:{sessionId,name:server,request:review.request});
      if(!owns())return;
      // The folder and worktree exist; the new terminal session is the last step, run by the app.
      if(openTerminal && !result.failure) {
        try{await (review.draft!==undefined?openTerminal(review.request,review.draft):openTerminal(review.request));close();}
        catch(error){if(owns()){setOutcome({...result,failure:{stage:'terminal',message:uiErrorText(captureUiError(error))}});setPhase('result');}}
        return;
      }
      const created=result.workspaceId??result.paneId;
      // A tmux pane is named by its id; a Herdr runtime also needs the terminal it reported, or the text stays unclaimed in New agent.
      const runtime=herdrFlow ? result.paneId && result.terminalId ? herdrRuntimeId(result.paneId,result.terminalId) : undefined : result.paneId;
      if(launchKey && !result.failure && runtime && draftOwner && agent) {
        // The new pane's own agent claims the text; nothing is typed or sent from here.
        adoptDraft(launchKey,paneDraftKey(draftOwner,agent,runtime));await flushDrafts();
      }
      if(!result.failure && created){
        const {target,agent}=review.request;
        const label=agent && (kinds?.state==='ready'?kinds.value.find(item=>item.kind===agent.kind)?.label:undefined) || (agent && agent.kind in agentNames?agentNames[agent.kind as keyof typeof agentNames]:agent?.kind) || '';
        close();onCreated(created,{agent:label,folder:target.type==='worktree'?target.path:target.directory});return;
      }
      setOutcome(result);setPhase('result');
    } catch(error){if(owns()){setProblem(captureUiError(error));setPhase('review');}}
    finally{running.current=false;}
  }
  const title=resume?t(openTerminal?'agentHistoryResumeChild':'agentHistoryResumeNew'):launcher?t('agentLaunchTitle'):source?t('herdrCreateWorktree',{name:source.label}):t('herdrNewWorkspace');
  const agentFields=<>
    {kinds?.state==='loading' && busy(t('herdrCreateDetecting'))}
    {kinds?.state==='failed' && <p className="inline-error" role="alert">{uiErrorText(kinds.cause)}</p>}
    {kinds?.state==='ready' && (!kinds.value.some(item=>item.installed)?<p role="status">{t('herdrCreateNoAgents')}</p>:<>
      <label>{t('herdrCreateAgent')}<select required value={kind} onChange={event=>{setKind(event.target.value);setInvalid(undefined);setArgumentProblem(undefined);setOptions(value=>({...value,yolo:initialOptions(event.target.value).yolo}));}}><option value="">{t('herdrCreateChooseAgent')}</option>{kinds.value.filter(item=>launcher || item.installed).map(item=><option key={item.kind} value={item.kind} disabled={!item.installed}>{item.label} ({item.executable}){item.installed?'':` · ${t('agentLaunchNotInstalled')}`}</option>)}</select></label>
      {(selected?.prompt || shim) && <label>{t('herdrCreatePrompt')}{multiline||herdrFlow&&!!draftOwner?<textarea rows={3} value={prompt} onChange={event=>setPrompt(event.target.value)}/>:<input value={prompt} onChange={event=>setPrompt(event.target.value)}/>}</label>}
      {unclaimed.length>0 && <div className="form-stack"><p className="muted">{t('agentLaunchDraftRecover')}</p>{unclaimed.map(saved=>
        <button key={saved.key} type="button" className="subtle-button" disabled={!!prompt} onClick={()=>{setKind(saved.agent);setOptions(noOptions);setPrompt(saved.text);setInvalid(undefined);recovered.current=saved.key;}}>{agentNames[saved.agent as 'claude'|'codex']}: {saved.text.slice(0,80)}</button>)}</div>}
      {shim && <p className="muted">{t('agentLaunchShimDraft')}</p>}
      {selected && !shim && <AgentLaunchOptionsFields agent={selected.kind} name={selected.label} value={options} problem={argumentProblem} onChange={setOptions}/>}
    </>)}
  </>;
  const radios=<fieldset className="herdr-create-agent" disabled={phase!=='form'}>
    <legend>{t('herdrCreateAgentQuestion')}</legend>
    <label><input type="radio" name="herdr-create-agent" checked={!startAgent} onChange={()=>chooseAgent(false)}/>{t('herdrCreateAgentNo')}</label>
    <label><input type="radio" name="herdr-create-agent" checked={startAgent} onChange={()=>chooseAgent(true)}/>{t('herdrCreateAgentYes')}</label>
    {startAgent && agentFields}
  </fieldset>;
  const picker=<DirectoryPicker sessionId={sessionId} invoke={invoke} owns={owns} value={directory} onChange={chooseDirectory} recent={recent} nativeWindows={nativeWindows} detecting={!!openTerminal && (!kinds || kinds.state==='loading')} label={launcher?t(location==='worktree'?'agentLaunchRepository':'agentLaunchFolder'):undefined}/>;
  const stepNote=shim?t('agentLaunchShimDraft'):openTerminal?t('agentLaunchNoteTerminal'):multiplexer?multiplexer.kind==='zellij'?t('agentLaunchNoteZellij'):t('agentLaunchNoteTmux',{name:multiplexer.kind}):t('herdrCreatePanePlaceholder');
  // Closing while the host runs would hide what was created, so wait for the outcome.
  return <Modal title={title} close={()=>{if(!running.current)close();}} step={phase}>
    {phase==='form' && <form className="form-stack herdr-create-form" onSubmit={event=>void submit(event)} noValidate>
      {launcher && <>
        {herdr && <fieldset className="herdr-create-agent" disabled={phase!=='form'}>
          <legend>{t('agentLaunchPlacement')}</legend>
          {(Object.keys(placementKeys) as Placement[]).map(value=><label key={value}><input type="radio" name="agent-launch-placement" checked={placement===value} disabled={value==='tab' && workspaces.length===0} onChange={()=>choosePlacement(value)}/>{t(placementKeys[value])}</label>)}
          {placement==='tab' && <label>{t('agentLaunchWorkspacePick')}<select value={tabWorkspace} onChange={event=>chooseWorkspace(event.target.value)}>{workspaces.map(item=>{const folder=tree && workspaceDirectory(tree,item.workspace_id);return <option key={item.workspace_id} value={item.workspace_id}>{folder?`${item.label} · ${folder}`:item.label}</option>;})}</select></label>}
        </fieldset>}
        <fieldset className="herdr-create-agent" disabled={phase!=='form'}><legend>{t('herdrCreateAgent')}</legend>{agentFields}</fieldset>
        <fieldset className="herdr-create-agent" disabled={phase!=='form'}>
          <legend>{t('agentLaunchWhere')}</legend>
          {(Object.keys(locationKeys) as Location[]).map(value=><label key={value}><input type="radio" name="agent-launch-location" checked={location===value} onChange={()=>{setLocation(value);setInvalid(undefined);setRepository(undefined);}}/>{t(locationKeys[value])}</label>)}
          {picker}
          {location==='worktree'
            ? <button type="button" className="subtle-button" disabled={repository?.state==='loading'} onClick={()=>{if(validPath(directory))readRepository(directory,pathBasename(directory));else setInvalid(invalidPath);}}><GitBranchPlus size={15} aria-hidden="true"/>{t('agentLaunchReadRepository')}</button>
            : <label>{t(!herdr?'agentLaunchLabel':placement==='tab'?'agentLaunchTabLabel':'agentLaunchWorkspaceName')}<input value={label} maxLength={200} onChange={event=>setLabel(event.target.value)}/></label>}
        </fieldset>
      </>}
      {!source && !launcher && <>
        <label>{t('herdrLabel')}<input value={label} maxLength={200} onChange={event=>setLabel(event.target.value)}/></label>
        {picker}
      </>}
      {source && <p className="muted">{t('herdrCreateSource')} <code>{source.directory}</code></p>}
      {worktree && <>
        {repository?.state==='loading' && busy(t('herdrCreateReadingRepository'))}
        {repository?.state==='failed' && <div role="alert"><p>{t('herdrCreateNotRepository')}</p><pre className="herdr-create-output">{uiErrorText(repository.cause)}</pre></div>}
        {repository?.state==='ready' && <>
          <p className="muted">{t('herdrCreateRepository')} <code>{repository.value.root}</code></p>
          <label>{t('herdrCreateBranch')}<input value={branch} maxLength={200} onChange={event=>{setBranch(event.target.value);if(!pathEdited)setPath(suggestWorktreePath(repository.value,event.target.value,nativeWindows));}}/></label>
          <label>{t('herdrCreateBase')}<input value={base} maxLength={256} onChange={event=>setBase(event.target.value)}/></label>
          <label>{t('herdrCreatePath')}<input value={path} maxLength={4096} onChange={event=>{setPath(event.target.value);setPathEdited(true);}}/></label>
        </>}
      </>}
      {!launcher && radios}
      {(invalid || problem) && <p className="inline-error" role="alert">{invalid?t(invalid):uiErrorText(problem)}</p>}
      <div className="dialog-actions"><button type="button" className="subtle-button" onClick={close}>{t('appCancel')}</button><button type="submit" className="primary-button" disabled={worktree && repository?.state!=='ready'}>{t('herdrCreateReview')}</button></div>
    </form>}
    {phase==='review' && !review && <div className="form-stack herdr-create-review">
      {problem?<div role="alert"><pre className="herdr-create-output">{uiErrorText(problem)}</pre></div>:busy(t('agentResumePlanning'))}
      <div className="dialog-actions"><button type="button" className="subtle-button" onClick={close}>{t('appCancel')}</button></div>
    </div>}
    {(phase==='review' || phase==='running') && review && <div className="form-stack herdr-create-review" aria-busy={phase==='running'}>
      <p>{t('herdrCreateConfirmIntro')}</p>
      <ol>{review.steps.map((step,index)=><li key={index}><strong>{t(step.stage==='agent' && review.request.placement?'agentLaunchStageAgentTab':stageKeys[step.stage])}</strong><pre className="herdr-create-output"><code>{step.command}</code></pre></li>)}</ol>
      {!shim && options.yolo && review.request.agent && yoloFlags[review.request.agent.kind] && <YoloNote agent={review.request.agent.kind} name={selected?.label ?? review.request.agent.kind}/>}
      {review.held && <p role="status">{t('agentLaunchDraftReview')}</p>}
      {review.request.agent?<p className="muted">{review.request.placement?t('agentLaunchNoteTab'):stepNote}</p>:<p><strong>{t('herdrCreateNoAgentNote')}</strong></p>}
      {phase==='running' && busy(t('herdrCreateRunning'))}
      {problem && <div role="alert"><p>{t(dispatched.current===review.request?'agentLaunchDraftDispatched':'herdrCreateFailedNothing')}</p><pre className="herdr-create-output">{uiErrorText(problem)}</pre></div>}
      <div className="dialog-actions"><button type="button" className="subtle-button" disabled={phase==='running'} onClick={()=>{if(resume)close();else{setPhase('form');setProblem('');}}}>{t(resume?'appCancel':'navigationBack')}</button><button type="button" className="primary-button" disabled={phase==='running' || dispatched.current===review.request} aria-busy={phase==='running'} onClick={()=>void confirm()}>{phase==='running'?<><Spinner/>{t('herdrCreateStarting')}</>:t(resume?openTerminal?'agentHistoryResumeChild':'agentResumeConfirm':review.request.agent?'herdrCreateConfirmAgent':'herdrCreateConfirm')}</button></div>
    </div>}
    {phase==='result' && outcome?.failure && <div className="form-stack herdr-create-review" role="alert">
      {outcome.folder && <p>{t('agentLaunchKeptFolder',{path:outcome.folder})}</p>}
      {outcome.worktree && <p>{t('herdrCreateKeptWorktree',{path:outcome.worktree})}</p>}
      {outcome.workspaceId && <p>{t(outcome.tabId?'agentLaunchKeptTab':'herdrCreateKeptWorkspace')}</p>}
      <p><strong>{t(stageKeys[outcome.failure.stage])}</strong> · {t('herdrCreateStageFailed')}</p>
      <pre className="herdr-create-output">{outcome.failure.message}</pre>
      {review?.draft && <label>{t('agentLaunchHeldDraft')}<textarea rows={3} value={review.draft} readOnly/></label>}
      <p className="muted">{t('herdrCreateNothingRemoved')}</p>
      <div className="dialog-actions"><button type="button" className="subtle-button" onClick={close}>{t('herdrCreateClose')}</button>{outcome.workspaceId && <button type="button" className="primary-button" onClick={()=>{close();onCreated(outcome.workspaceId!);}}>{t('herdrCreateOpen')}</button>}</div>
    </div>}
  </Modal>;
}
