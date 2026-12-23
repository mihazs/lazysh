import {createRoot} from 'react-dom/client';
import AgentView from '../../src/AgentView';
import '../../src/AgentView.css';
import {accessSnapshot,acknowledgeAccessReady,applyAccessStatus} from '../../src/access';
import {tmuxChatBound,tmuxChatReply,tmuxChatSnapshot} from '../../src/test/tmuxChat';
import {herdrNavigationTree} from '../../src/test/herdrNavigation';

/** `terminal` is a session with no multiplexer: the launch opens a new terminal session. */
export type Kind='tmux'|'rmux'|'zellij'|'herdr'|'terminal';
type Request={target:Record<string,unknown>;placement?:{type:'tab';workspace:string};agent?:{kind:string;name:string;prompt?:string;resume?:string;args?:string[]};terminalId?:string};
const quote=(value:string)=>`'${value.replaceAll("'","'\\''")}'`;
const step=(stage:string,argv:string[])=>({stage,argv,command:argv.map(quote).join(' ')});
const session={tmux:'work',rmux:'work',zellij:'main',herdr:'default'} as const;
/** A stand-in for the native plan, with the argv the Rust plan builders produce (their exact words are asserted against real tmux, Zellij and Herdr by the cargo tests): the dialog must show what it returns. */
function plan(kind:Kind,{target,agent,placement,terminalId}:Request) {
  const worktree=target.type==='worktree';
  const directory=String(worktree?target.path:target.directory),label=String(worktree?target.branch:target.label);
  const steps=[step('agentCheck',['command','-v','--',agent!.kind])];
  if(target.create)steps.push(step('folder',['mkdir','-p','--',directory]));
  else if(!worktree && kind!=='herdr')steps.push(step('folderCheck',['test','-d',directory]));
  if(worktree)steps.push(step('worktree',['git','-C',String(target.repository),'worktree','add','-b',String(target.branch),'--',directory,String(target.base)]));
  const trailing=[...(agent!.args??[]),...(agent!.resume?[agent!.kind==='claude'?'--resume':'resume',agent!.resume]:agent!.prompt?[agent.prompt]:[])];
  const launch=[agent!.kind,...trailing];
  if(kind==='tmux')steps.push(step('window',['tmux','-u','-L','default','new-window','-P','-F','#{pane_id}','-t','=work:','-n',label,'-c',directory,'--',...launch]));
  else if(kind==='rmux')steps.push(step('window',['rmux','-u','-L','lab','new-window','-P','-F','#{pane_id}','-t','=work:','-n',label,'-c',directory,'--',...launch]));
  else if(kind==='terminal')steps.push(step('terminal',['sh','-c','cd "$1" && shift && exec "$@"','sh',directory,...(terminalId?['env',`LAZYSH_TERMINAL=${terminalId}`]:[]),...launch]));
  else if(kind==='zellij')steps.push(step('pane',['zellij','--session=main','run',`--cwd=${directory}`,`--name=${label}`,'--',...launch]));
  else steps.push(placement?step('tab',['herdr','--session','default','tab','create','--no-focus','--workspace',placement.workspace,'--label',label,'--cwd',directory]):step('workspace',['herdr','--session','default','workspace','create','--no-focus','--label',label,'--cwd',directory]),step('agent',['herdr','--session','default','agent','start',agent!.name,'--kind',agent!.kind,'--pane','<new-workspace-pane>','--timeout','60000',...(trailing.length?['--',...trailing]:[])]));
  return {steps};
}
const page={schemaVersion:1,agent:'codex',view:'active_branch',nextOffset:0,hasMore:false,messages:[
  {id:'p',role:'user',blocks:[{type:'text',text:'Say hello'}]},
  {id:'a',role:'assistant',blocks:[{type:'text',text:'Hello from the new agent'}]},
]};

/** The real Agent view over a recorded synthetic bridge for one multiplexer: starting an agent makes the next reads report it where the terminal is. */
/** `input` lets the Agent view type into its tmux pane or managed Herdr pane, which is what lets a fresh pane claim a first prompt too long for the launch argument. */
export function mountAgentLauncher(kind:Kind,input=false) {
  const calls:{command:string;args:Record<string,unknown>}[]=[];
  const terminal={shown:0};
  /** The requests the app was asked to open a new terminal session for. */
  const terminals:Request[]=[];
  let launched:{directory:string}|undefined;
  /** `launch` holds multiplexer_launch until `release()`; `report: false` keeps the new agent from reporting after it started. */
  const gate={launch:false,report:true,release:()=>{}};
  const reported=()=>!!launched&&gate.report;
  /** A terminal launch has no pane until it opens: its agent's hooks then report `lazysh:<id>` for the identifier of the request. */
  let pane={tmux:'%7',rmux:'%7',zellij:'zellij:main:4',herdr:'wNEW:p1',terminal:''}[kind];
  const row=()=>({sessionId:'codex-new',agent:'Codex',project:launched!.directory,state:'working',updatedAt:new Date().toISOString(),summary:'Working',paneId:pane,eventCount:1});
  const herdrTree=()=>reported()&&calls.some(call=>call.command==='herdr_action')?{
    workspaces:[{workspace_id:'w2E',label:'Work',focused:false,agent_status:'idle'},{workspace_id:'wNEW',label:'new',focused:true,agent_status:'working'}],
    tabs:[{tab_id:'w2E:tC',workspace_id:'w2E',label:'Code',number:1,focused:false,agent_status:'idle'},{tab_id:'wNEW:t1',workspace_id:'wNEW',label:'1',number:1,focused:true,agent_status:'working'}],
    panes:[{...herdrNavigationTree.panes[0],focused:false,agent_status:'idle'},{pane_id:pane,terminal_id:'term-new',workspace_id:'wNEW',tab_id:'wNEW:t1',cwd:launched.directory,focused:true,agent_status:'working'}],
    agents:[{terminal_id:'term-new',name:'codex-new',agent:'codex',workspace_id:'wNEW',tab_id:'wNEW:t1',pane_id:pane,agent_status:'working',agent_session:{source:'herdr:codex',agent:'codex',kind:'id',value:'session-new'}}],
  }:{...herdrNavigationTree,agents:[],panes:herdrNavigationTree.panes.map(item=>({...item,agent_status:'idle'}))};
  applyAccessStatus({initialized:true,supported:true,enabled:true,locked:false,reason:'Synthetic launcher authority',generation:String(BigInt(accessSnapshot().status?.generation??'0')+1n),nonce:'e'.repeat(64)});acknowledgeAccessReady(accessSnapshot().epoch);
  Object.defineProperty(window,'__TAURI_INTERNALS__',{configurable:true,value:{invoke:async(command:string,args:Record<string,unknown>)=>{
    calls.push({command,args});
    const request=args.request as Request|undefined;
    switch(command) {
      case 'multiplexer_sessions':return [{name:'default'}];
      case 'herdr_tree':return herdrTree();
      case 'herdr_action':return {};
      case 'agent_snapshot':return {schemaVersion:1,sessions:reported()&&kind!=='herdr'?[row()]:[]};
      case 'tmux_chat':{
        const reply=await tmuxChatReply(command,args) as Record<string,unknown>;
        const destination={...tmuxChatSnapshot.destination,paneId:reported()?pane:'%3'};
        return reply.kind==='destination'?{...tmuxChatSnapshot,destination}:reply.kind==='bound'?{...tmuxChatBound,destination}:reply;
      }
      case 'agent_reported_history_reference':return {schemaVersion:1,sessionId:'codex-new',status:'available',reference:'7f0d5c1e-8a4b-4e57-9c1a-2b6f3d9e0a11',reportedAt:'2026-11-14T10:00:00Z',paneId:pane};
      case 'agent_reported_conversation':case 'agent_herdr_conversation':return page;
      case 'agent_history':return {schemaVersion:1,agent:args.agent,sessions:args.agent==='codex'?[{agent:'codex',sessionId:'019aaaaa-0000-7000-8000-000000000000',path:'/owned/prior.jsonl',title:'Earlier design',modifiedAt:new Date().toISOString(),bytes:100}]:[]};
      case 'agent_transcript':return {...page,messages:[page.messages[0],{id:'older-a',role:'assistant',blocks:[{type:'text',text:'Earlier fixture answer'}]}]};
      case 'list_directory':return args.path==='/'?[{name:'srv',isDir:true,size:0}]:[];
      case 'herdr_repository':return {root:'/srv/app',main:'/srv/app',head:'main',detached:false,worktrees:['/srv/app']};
      case 'herdr_agent_kinds':return [{kind:'codex',label:'Codex',executable:'codex',prompt:true,installed:true},{kind:'claude',label:'Claude Code',executable:'claude',prompt:true,installed:false},{kind:'opencode',label:'OpenCode',executable:'opencode',prompt:false,installed:true}];
      case 'multiplexer_launch_plan':case 'herdr_workspace_plan':case 'terminal_launch_plan':return plan(kind,request!);
      case 'terminal_launch_prepare':return {};
      case 'multiplexer_launch':case 'herdr_workspace_create':{
        const target=request!.target;
        if(gate.launch)await new Promise<void>(resolve=>{gate.release=resolve;});
        launched={directory:String(target.type==='worktree'?target.path:target.directory)};
        return kind==='herdr'?{workspaceId:request!.placement?.workspace??'wNEW',...(request!.placement?{tabId:`${request!.placement.workspace}:t9`}:{}),paneId:pane,terminalId:'term-new'}:{paneId:kind==='tmux'||kind==='rmux'?pane:'terminal_4',...(target.type==='worktree'?{worktree:launched.directory}:{}),...(target.create?{folder:launched.directory}:{})};
      }
      default:throw new Error(`Unexpected launcher fixture command: ${command}`);
    }
  }}});
  const host=document.createElement('section');
  Object.assign(host.style,{position:'fixed',inset:'0',display:'grid',zIndex:'20',background:'var(--background)'});
  document.body.append(host);
  const root=createRoot(host);
  const view=(launchedTerminal?:string)=><AgentView key={launchedTerminal??"parent"} sessionId="launcher-host" shown tmux={kind==='tmux'} paneServer={kind==='rmux'?'rmux:lab':undefined} terminalInput={input&&kind==='tmux'?{backend:'tmux',hostLabel:'host',terminalLabel:'work'}:input&&kind==='herdr'?{backend:'herdr',hostLabel:'host',terminalLabel:'work',herdrSession:session.herdr}:undefined} tmuxSession={kind==='tmux'||kind==='rmux'?session.tmux:undefined} zellijSession={kind==='zellij'?session.zellij:undefined}
    herdrSession={kind==='herdr'?session.herdr:undefined} herdrLaunch={kind==='herdr'} onEnterHerdr={async()=>{}} onShowTerminal={()=>{terminal.shown++;}}
    launchedTerminal={launchedTerminal}
    onOpenTerminal={kind==='terminal'?async request=>{
      terminals.push(request as Request);
      // As the app does: the new terminal's Agent view is told the identifier the launch exported.
      pane=`lazysh:${request.terminalId}`;launched={directory:String(request.target.type==='worktree'?request.target.path:request.target.directory)};
      root.render(view(request.terminalId));
    }:undefined}/>;
  root.render(view());
  return {calls,terminal,terminals,gate,dispose(){root.unmount();host.remove();}};
}
