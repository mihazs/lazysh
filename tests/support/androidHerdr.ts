import {chmod,copyFile,mkdir,open,readdir,readFile,readlink,rename,stat,symlink,writeFile,lstat,realpath} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {OwnedProcess,identity,type OwnedPid} from './ownedProcess';
import {SshFixture,companionFixtureBudget,stopOwnedServer,stopOwnedTree,type HerdrTools} from './sshFixture';
import {setTimeout as delay} from 'node:timers/promises';

const HERDR_NAMESPACES=['herdr','herdr-dev','lazysh-herdr'] as const;

/** Select exactly one owned history socket without following links. */
export async function ownedHistorySocket(directory:string,name:string):Promise<string> {
  const paths=await Promise.all(HERDR_NAMESPACES.map(async flavor=>{
      const path=join(directory,'config',flavor,'sessions',name,'herdr.sock');
      const info=await lstat(path).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;});
      if(!info)return;
      if(!info.isSocket() || info.isSymbolicLink() || info.uid!==process.getuid!() || await realpath(path)!==path)
        throw new Error('Owned history socket identity invalid');
      return path;
    }));
  const sockets=paths.filter((path):path is string=>!!path);
  if(sockets.length!==1)throw new Error('Owned history socket unavailable');
  return sockets[0];
}

const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
type ReportedAgent={terminalId:string;workspaceId:string;tabId:string;paneId:string};
/** Stock Herdr's own names for a hook-reported agent that is running (Working) or waiting on the user (Needs attention). */
export type OwnedAgentState='working'|'blocked';
/** What `startAgents` seeds, for the specs that read it: the session and prompt on screen, the tabs to choose an agent by, the receiver directory and the recorded account report. */
export const agentsFixture={
  codexSession:'11111111-1111-4111-8111-111111111111',claudeSession:'22222222-2222-4222-8222-222222222222',
  prompt:'Owned conversation prompt',reply:'Owned conversation reply',codexTab:'E2E_CODEX',claudeTab:'E2E_CLAUDE',receiver:'composer',
  blockedSession:'33333333-3333-4333-8333-333333333333',blockedTab:'E2E_BLOCKED',shellTab:'E2E_SHELL',blockedReceiver:'blocked',
  // The host default is a third account, so a bar that shows Claude or Codex followed the pane and not the default.
  /** The Claude agent's conversation holds one running dynamic workflow of this name, with one agent. */
  workflow:'owned-review',workflowAgent:'Owned planner',
  usage:()=>({schema_version:1,primary:'copilot',entries:[['anthropic','Claude','cld',100],['openai','Codex','gpt',35],['copilot','GitHub Copilot','ghc',7]].map(([id,name,short,used])=>({id,display_name:name,short_name:short,plan:'Pro',status:'ready',stale:false,
    fetched_at:'@NOW@',sections:[{type:'metric',label:'Weekly',value:`${used}%`,percent:used,headline:'percent',reading:'used'}]}))}),
};
export function ownedHerdrContext(snapshot:{workspaces:Record<string,unknown>[];tabs:Record<string,unknown>[]},agent:ReportedAgent,cwd:unknown,directory:string) {
  const workspaces=snapshot.workspaces.filter(value=>value.workspace_id===agent.workspaceId);
  const tabs=snapshot.tabs.filter(value=>value.tab_id===agent.tabId && value.workspace_id===agent.workspaceId);
  if(workspaces.length!==1 || tabs.length!==1 || ![workspaces[0]?.label,tabs[0]?.label].every(value=>typeof value==='string' && value.length>0 && value.length<=256 && !/[\x00-\x1f\x7f-\x9f]/.test(value)) || cwd!==directory)
    throw new Error('Owned Herdr navigation context changed');
  return [workspaces[0].label,tabs[0].label,cwd].join(' / ');
}
/**
 * What the Android Herdr panel leaves behind: one workspace with the given label whose original tab is split into exactly two
 * panes with its zoom flag on, plus one more tab that carries the panel-created label and a single pane. Anything else is a
 * changed topology, a missing zoom or a missing tab.
 */
export function herdrPanelRows(snapshot:{workspaces?:Record<string,unknown>[];tabs?:Record<string,unknown>[];panes?:Record<string,unknown>[];layouts?:Record<string,unknown>[]},label:string,tabLabel:string) {
  const workspaces=(snapshot.workspaces??[]).filter(value=>value.label===label);
  if(workspaces.length!==1 || typeof workspaces[0].workspace_id!=='string')throw new Error('Owned Herdr panel workspace not observed');
  const id=workspaces[0].workspace_id;
  const labelled=(snapshot.tabs??[]).filter(value=>value.label===tabLabel);
  const inOriginal=(value:Record<string,unknown>)=>value.workspace_id===id && !labelled.some(tab=>tab.tab_id===value.tab_id);
  const tabs=(snapshot.tabs??[]).filter(inOriginal),panes=(snapshot.panes??[]).filter(inOriginal),layouts=(snapshot.layouts??[]).filter(inOriginal);
  if(tabs.length!==1 || panes.length!==2 || layouts.length!==1 || layouts[0].tab_id!==tabs[0].tab_id || panes.some(value=>value.tab_id!==tabs[0].tab_id))
    throw new Error('Owned Herdr panel topology changed');
  if(layouts[0].zoomed!==true)throw new Error('Owned Herdr panel zoom was not observed');
  if(labelled.length>1)throw new Error('Owned Herdr panel topology changed');
  if(labelled.length!==1 || labelled[0].workspace_id!==id || typeof labelled[0].tab_id!=='string')throw new Error('Owned Herdr panel tab not observed');
  const tabPanes=(snapshot.panes??[]).filter(value=>value.tab_id===labelled[0].tab_id);
  if(tabPanes.length!==1 || tabPanes[0].workspace_id!==id)throw new Error('Owned Herdr panel topology changed');
  return {workspaceId:id,tabId:tabs[0].tab_id as string,paneCwds:panes.map(value=>value.cwd),createdTab:{tabId:labelled[0].tab_id,paneCwds:tabPanes.map(value=>value.cwd)}};
}
/** The zoom flag of the split tab in the workspace labelled `label`; undefined until Herdr reports that split. */
export function herdrSplitZoom(snapshot:{workspaces?:Record<string,unknown>[];panes?:Record<string,unknown>[];layouts?:Record<string,unknown>[]},label:string) {
  const id=snapshot.workspaces?.find(value=>value.label===label)?.workspace_id;
  const layout=snapshot.layouts?.find(value=>id!==undefined && value.workspace_id===id && snapshot.panes?.filter(pane=>pane.tab_id===value.tab_id).length===2);
  return layout && layout.zoomed===true;
}
/** `tab/pane` of the focus while it is in the workspace labelled `label`; undefined while it is elsewhere. */
export function herdrFocusIn(snapshot:{workspaces?:Record<string,unknown>[];panes?:Record<string,unknown>[];focused_pane_id?:unknown},label:string) {
  const id=snapshot.workspaces?.find(value=>value.label===label)?.workspace_id;
  const pane=snapshot.panes?.find(value=>value.pane_id===snapshot.focused_pane_id);
  return id!==undefined && pane?.workspace_id===id?`${pane.tab_id}/${pane.pane_id}`:undefined;
}
/**
 * From the split's first pane: a swipe to the other pane and one back, a swipe to the other tab and one back, a header
 * pull to that tab again and a swipe back.
 */
export function herdrGestureFocusVerified(history:readonly string[]) {
  const [first,second,,tab]=history;
  if(history.length!==7 || new Set([first,second,tab]).size!==3)return false;
  const tabOf=(focus:string)=>focus.split('/')[0];
  return tabOf(first!)===tabOf(second!) && tabOf(first!)!==tabOf(tab!) && history.join()===[first,second,first,tab,first,tab,first].join();
}
export function herdrHistoryFailureStage(error:unknown) {
  try {
    if(!(error instanceof Error))return 'unknown';
    const stages:Record<string,string>={
      'Owned history unavailable':'server-or-history-identity','Owned history request invalid':'history-identity',
      'Owned history socket identity invalid':'socket-identity','Owned history socket unavailable':'socket-unavailable',
      'Owned history API failed':'history-reply','Owned history observation invalid':'history-validation',
      'Owned receiver output missing':'receiver-output','Owned receiver bytes differ':'receiver-bytes',
      'Owned receiver identity changed':'receiver-identity',
    };
    const message=error.message;
    return Object.hasOwn(stages,message)?stages[message]:'unknown';
  } catch {return 'unknown';}
}

/**
 * The interactive display clients of one Herdr session among `processes`: the fixture's own binary run as `herdr --session NAME`
 * and nothing else, or for a host's own unguarded Herdr also `... client`, which the app runs for an existing-only attach (#3457).
 * The server (`... server`), an API call (`... pane list`) and another session's client are not displays.
 */
type HerdrDisplayMode='unguarded'|'ssh'|'mosh';
export function herdrDisplayClients(processes:readonly {exe:string;argv:readonly string[]}[],binary:string,session:string,mode:HerdrDisplayMode='unguarded') {
  const args=['--session',session];
  if(mode!=='unguarded')args.push('--guarded-attach');
  if(mode==='mosh')args.push('--startup-fd','3');
  const forms=mode==='unguarded'?[args,[...args,'client']]:[args];
  return processes.filter(({exe,argv})=>exe===binary && forms.some(form=>argv.length===form.length+1 && form.every((arg,index)=>argv[index+1]===arg))).length;
}

/** The display clients of `session` among the live processes of this host that run `binary`. */
export async function runningHerdrDisplayClients(binary:string,session:string,mode:HerdrDisplayMode='unguarded') {
  const processes:{exe:string;argv:string[]}[]=[],gone=(error:unknown)=>['ENOENT','ESRCH','EACCES'].includes((error as NodeJS.ErrnoException).code??'');
  for(const entry of await readdir('/proc')) {
    if(!/^[0-9]+$/.test(entry))continue;
    try {
      const exe=await readlink(`/proc/${entry}/exe`);
      if(exe===binary)processes.push({exe,argv:(await readFile(`/proc/${entry}/cmdline`,'utf8')).split('\0').slice(0,-1)});
    } catch(error){if(!gone(error))throw error;}
  }
  return herdrDisplayClients(processes,binary,session,mode);
}

/** Fixed public static paint before the original Mosh receiver starts; no input/RPC. */
export function ownedMoshResizePaint() {
  return "i=0; while [ \"$i\" -lt 511 ]; do printf 'OWNED_MOSH_ROW_%03d\\r\\n' \"$i\"; i=$((i+1)); done; printf 'OWNED_MOSH_ROW_511'; ";
}
export function ownedHerdrStartupPaint(mosh:boolean,navigation:boolean) {
  return mosh?ownedMoshResizePaint():navigation?'':"printf '\\033[2J\\033[HOWNED_QUESTION\\n> OPTION_ONE\\n  OPTION_TWO\\n'; ";
}

/** Wait for the owned server to publish the stand-in and, when requested, its session. */
export async function waitForHerdrAgent(herdr:HerdrFixture,pane:string,agent:string,session?:string) {
  const deadline=Date.now()+10_000;
  for (;;) {
    const rows=JSON.parse(await herdr.run(['api','snapshot'])).result.snapshot.agents;
    if(rows.some((row:{pane_id:string;agent:string;agent_session?:{value:string}})=>row.pane_id===pane && row.agent===agent && (session===undefined || row.agent_session?.value===session)))return;
    if(Date.now()>deadline)throw new Error(session===undefined?'Owned agent stand-in was not detected':'Owned agent session was not published');
    await delay(100);
  }
}

export class HerdrFixture {
  readonly name:string;
  readonly record:string;
  readonly transcript:string;
  readonly bytes:string;
  readonly pidFile:string;
  private server:OwnedProcess|undefined;
  private receiver:OwnedPid|undefined;
  private agent:ReportedAgent|undefined;
  private agentContext:string|undefined;
  private historyPane:ReportedAgent|undefined;
  private historyReceiver:OwnedPid|undefined;
  private stopped=false;
  private navigationReceivers:{directory:string;receiver:OwnedPid}[]=[];
  private navigation: {source:ReportedAgent & {marker:string;label:string;status:OwnedAgentState};shell:ReportedAgent & {marker:string;label:string};agent:ReportedAgent & {marker:string;label:string;status:OwnedAgentState};workspaceLabel:string}|undefined;
  private agentReceivers:OwnedPid[]=[];
  private constructor(readonly ssh:SshFixture) {
    this.name='owned-guard';
    this.record='OWNED_HERDR_RECORD_'+ssh.nonce;
    this.transcript=join(ssh.directory,'owned-transcript.jsonl');
    this.bytes=join(ssh.directory,'received-bytes');
    this.pidFile=join(ssh.directory,'receiver-pid');
  }
  get draft(){return '  literal{'+this.ssh.nonce+'}<text>\nsecond\t世界  ';}
  /** Reports the state through the hook mechanism and returns only after the real server's snapshot shows it on that agent's pane. */
  async reportAgentState(pane:string,state:OwnedAgentState) {
    await this.run(['pane','report-agent',pane,'--source','lazysh-owned-ui','--agent','codex','--state',state]);
    const agent=(JSON.parse(await this.run(['api','snapshot']))?.result?.snapshot?.agents as Record<string,unknown>[]|undefined)?.find(row=>row.pane_id===pane);
    if(agent?.agent!=='codex' || agent.agent_status!==state)throw new Error('Owned Herdr agent state not applied');
  }
  async run(args:string[],session=this.name) {
    const env=this.ssh.environment;
    if(!env)throw new Error('Owned Herdr environment required');
    return new OwnedProcess(join(this.ssh.directory,'bin/herdr'),['--session',session,...args],this.ssh.directory,env)
      .finish('owned Herdr command',3000);
  }
  private async awaitServer(server:OwnedProcess,session=this.name) {
    const until=performance.now()+3000;
    while(!await this.run(['api','snapshot'],session).then(()=>true,()=>false)){
      if(performance.now()>=until||!await server.liveIdentity())throw new Error('Owned Herdr startup deadline');
      await delay(10);
    }
  }
  static async start(tools:HerdrTools,moshBinary?:string,navigation=false,longLived=false) {
    // `longLived` gives a UI session the 600 s command budget of the navigation fixture instead of the 90 s of a plain shell.
    const ssh=await SshFixture.start(tools,moshBinary?{moshBinary,privateTtyGroup:true,observeMoshBootstraps:true}:{sharedNavigation:navigation||longLived,shellSeconds:companionFixtureBudget/1000});
    const owned=new HerdrFixture(ssh);
    try {
      for(const name of HERDR_NAMESPACES) {
        const directory=join(ssh.environment!.XDG_CONFIG_HOME!,name);
        await mkdir(directory,{mode:0o700});
        await writeFile(join(directory,'config.toml'),"onboarding = false\n[terminal]\ndefault_shell = '/bin/sh'\nshell_mode = 'non_login'\n[update]\nversion_check = false\nmanifest_check = false\n",{mode:0o600});
      }
      await writeFile(owned.transcript,JSON.stringify({type:'user',uuid:'owned-'+ssh.nonce,message:{role:'user',content:owned.record}})+'\n',{mode:0o600});
      owned.server=ssh.herdrServer(['--session',owned.name,'server']);
      await owned.awaitServer(owned.server);
      await owned.run(['workspace','create','--focus','--label','HERDR_'+ssh.nonce,'--cwd',ssh.directory]);
      const snapshot=JSON.parse(await owned.run(['api','snapshot']));
      const pane=snapshot?.result?.snapshot?.focused_pane_id;
      if(typeof pane!=='string' || !pane || pane.length>128 || /[\x00-\x1f\x7f-\x9f]/.test(pane))throw new Error('Invalid owned receiver pane');
      owned.receiver=await owned.startReceiver(pane,ssh.directory,navigation?'NAV_SOURCE_'+ssh.nonce:undefined,ownedHerdrStartupPaint(!!moshBinary,navigation));
      // A custom hook report has no elapsed-time TTL. Seed only after the
      // original receiver is running; never heartbeat or mask its retirement.
      await owned.run(['pane','report-agent',pane,'--source','lazysh-owned-ui','--agent','codex','--state','unknown']);
      const reported=JSON.parse(await owned.run(['api','snapshot']))?.result?.snapshot;
      const rows=reported?.agents;
      const panes=reported?.panes;
      if(!Array.isArray(rows) || rows.length!==1 || !Array.isArray(panes) || panes.length!==1 || !Array.isArray(reported.workspaces) || !Array.isArray(reported.tabs))
        throw new Error('Owned Herdr agent snapshot unavailable');
      const row=rows[0],source=panes[0];
      if(!row || !source || row.agent!=='codex' || row.agent_status!=='unknown'
        || row.pane_id!==pane || source.pane_id!==pane || row.terminal_id!==source.terminal_id
        || row.workspace_id!==source.workspace_id || row.tab_id!==source.tab_id
        || typeof row.terminal_id!=='string' || !row.terminal_id || row.terminal_id.length>256
        || /[\x00-\x1f\x7f-\x9f]/.test(row.terminal_id)
        || typeof row.workspace_id!=='string' || row.workspace_id.length>50 || !/^w[0-9]+$/.test(row.workspace_id)
        || typeof row.tab_id!=='string' || row.tab_id.length>50 || !/^w[0-9]+:t[0-9]+$/.test(row.tab_id)
        || pane.length>50 || !/^w[0-9]+:p[0-9]+$/.test(pane)
        || !row.tab_id.startsWith(row.workspace_id+':') || !pane.startsWith(row.workspace_id+':'))
        throw new Error('Owned Herdr agent identity changed');
      owned.agent={terminalId:row.terminal_id,workspaceId:row.workspace_id,tabId:row.tab_id,paneId:pane};
      owned.agentContext=ownedHerdrContext(reported,owned.agent,source.cwd,ssh.directory);
      await owned.expectBytes(Buffer.alloc(0));
      if(navigation)await owned.prepareNavigation();
      else {
        const created=JSON.parse(await owned.run(['tab','create','--workspace',row.workspace_id,'--cwd',ssh.directory,'--label','OWNED_SCROLL','--no-focus'])).result;
        const history=created?.root_pane;
        if(!history || typeof history.pane_id!=='string' || !/^w[0-9]+:p[0-9]+$/.test(history.pane_id)
          || history.pane_id.length>50 || history.workspace_id!==row.workspace_id
          || typeof history.tab_id!=='string' || !/^w[0-9]+:t[0-9]+$/.test(history.tab_id) || history.tab_id.length>50
          || history.tab_id!==created.tab?.tab_id || !history.tab_id.startsWith(row.workspace_id+':')
          || !history.pane_id.startsWith(row.workspace_id+':') || history.pane_id===pane || history.tab_id===row.tab_id
          || typeof history.terminal_id!=='string' || !history.terminal_id || history.terminal_id.length>256
          || /[\x00-\x1f\x7f-\x9f]/.test(history.terminal_id) || history.terminal_id===row.terminal_id)
          throw new Error('Owned history identity invalid');
        owned.historyPane={paneId:history.pane_id,tabId:history.tab_id,workspaceId:history.workspace_id,terminalId:history.terminal_id};
        const directory=join(ssh.directory,'scroll');await mkdir(directory,{mode:0o700});
        owned.historyReceiver=await owned.startReceiver(history.pane_id,directory,undefined,
          `i=0; while [ "$i" -lt 512 ]; do printf 'OLD%03d\\n' "$i"; i=$((i+1)); done; printf 'NEW512\\n'; `);
        const initial=await owned.history();
        if(initial.offset!==0 || initial.max<=0 || initial.rows>=512 || !initial.newTail
          || JSON.parse(await owned.run(['api','snapshot'])).result.snapshot.focused_pane_id!==pane)
          throw new Error('Owned history initial state invalid');
      }
      return owned;
    } catch(error) {
      try{await owned.stop();}catch{console.error('Owned Herdr startup cleanup also failed');}
      throw error;
    }
  }
  private async startReceiver(pane:string,directory:string,marker?:string,prefix='',executable=join(this.ssh.directory,'bin','owned-terminal-receiver'),session=this.name) {
    const command=prefix+(marker?"printf '\\033[2J\\033[H%s' "+quote(marker)+"; ":'')+'exec '+quote(executable)+' '+quote(directory);
    await this.run(['pane','run',pane,command],session);
    const deadline=performance.now()+3000;
    while(true) {
      const text=await readFile(join(directory,'receiver-pid'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
      if(/^[1-9][0-9]*\n$/.test(text)) {
        const pid=Number(text.trim()),receiver=Number.isSafeInteger(pid)?await identity(pid):undefined;
        if(receiver && !['Z','X'].includes(receiver.state))return receiver;
      }
      if(performance.now()>=deadline)throw new Error('Owned receiver startup deadline');
      await delay(10);
    }
  }
  async startCodexReceiver(pane:string,directory:string,session:string,prefix='') {
    await mkdir(directory,{mode:0o700});
    const codex=join(directory,'codex');
    await symlink(join(this.ssh.directory,'bin','owned-terminal-receiver'),codex);
    const report=prefix+'export LAZYSH_OWNED_CODEX_SESSION='+quote(session)+'; ';
    const receiver=await this.startReceiver(pane,directory,undefined,report,codex);
    this.agentReceivers.push(receiver);
    await waitForHerdrAgent(this,pane,'codex',session);
    return receiver;
  }
  private async navigationTarget(session=this.name) {
    const snapshot=JSON.parse(await this.run(['api','snapshot'],session))?.result?.snapshot;
    const pane=snapshot?.panes?.find((row:Record<string,unknown>)=>row.pane_id===snapshot.focused_pane_id);
    if(!pane || !/^w[0-9]{1,49}$/.test(pane.workspace_id) || !/^w[0-9]+:t[0-9]+$/.test(pane.tab_id)
      || !/^w[0-9]+:p[0-9]+$/.test(pane.pane_id) || pane.tab_id.length>50 || pane.pane_id.length>50
      || !pane.tab_id.startsWith(pane.workspace_id+':') || !pane.pane_id.startsWith(pane.workspace_id+':')
      || typeof pane.terminal_id!=='string' || !pane.terminal_id || pane.terminal_id.length>256 || /[\x00-\x1f\x7f-\x9f]/.test(pane.terminal_id))throw new Error('Invalid owned navigation identity');
    return {workspaceId:pane.workspace_id,tabId:pane.tab_id,paneId:pane.pane_id,terminalId:pane.terminal_id} as ReportedAgent;
  }
  private async prepareNavigation() {
    const nonce=this.ssh.nonce,workspaceLabel='NAV_WORKSPACE_'+nonce;
    const source={...this.agent!,marker:'NAV_SOURCE_'+nonce,label:'HERDR_'+nonce,status:'working' as OwnedAgentState};
    await this.run(['workspace','create','--focus','--label',workspaceLabel,'--cwd',this.ssh.directory]);
    const shell={...await this.navigationTarget(),marker:'NAV_SHELL_'+nonce,label:'NAV_SHELL_TAB_'+nonce};
    await this.run(['tab','rename',shell.tabId,shell.label]);
    await this.run(['tab','create','--workspace',shell.workspaceId,'--focus','--label','NAV_AGENT_TAB_'+nonce,'--cwd',this.ssh.directory]);
    const agent={...await this.navigationTarget(),marker:'NAV_AGENT_'+nonce,label:'NAV_AGENT_TAB_'+nonce,status:'blocked' as OwnedAgentState};
    if(source.workspaceId===shell.workspaceId || shell.workspaceId!==agent.workspaceId || shell.tabId===agent.tabId)throw new Error('Owned navigation topology differs');
    for(const [kind,target] of [['shell',shell],['agent',agent]] as const) {
      const directory=join(this.ssh.directory,'navigation-'+kind);await mkdir(directory,{mode:0o700});
      this.navigationReceivers.push({directory,receiver:await this.startReceiver(target.paneId,directory,target.marker)});
    }
    // One live agent per status group: the source works, the other needs attention, both from the real server.
    await this.reportAgentState(agent.paneId,agent.status);
    await this.reportAgentState(source.paneId,source.status);
    await this.run(['workspace','focus',source.workspaceId]);
    this.navigation={source,shell,agent,workspaceLabel};
    for(const name of ['herdr','lazysh-agent','owned-terminal-receiver']) {
      const path=join(this.ssh.directory,'bin',name),size=(await stat(path)).size;
      if(!size || size>512*1024*1024)throw new Error('Owned navigation binary size');
      const hash=createHash('sha256');let bytes=0;
      for await(const chunk of createReadStream(path)){bytes+=chunk.length;if(bytes>size)throw new Error('Owned navigation binary changed');hash.update(chunk);}
      if(bytes!==size)throw new Error('Owned navigation binary changed');
      console.log(`Owned navigation binary ${name} sha256=${hash.digest('hex')}`);
    }
    await this.expectNavigationBytes();
  }
  /** A Claude Code session under HOME with a running `Workflow` call and the progress files Claude Code keeps beside it. */
  private async writeClaudeWorkflow() {
    const {claudeSession:id,workflow,workflowAgent}=agentsFixture,project=join(this.ssh.directory,'.claude','projects','owned'),run=join(project,id,'workflows');
    await mkdir(run,{recursive:true,mode:0o700});
    const at=new Date().toISOString(),record=(uuid:string,parentUuid:string|null,type:'user'|'assistant',content:unknown)=>JSON.stringify({type,uuid,parentUuid,sessionId:id,timestamp:at,message:{role:type,content}});
    await writeFile(join(project,`${id}.jsonl`),[record('w0',null,'user','Run the owned review'),
      record('w1','w0','assistant',[{type:'tool_use',id:'flow',name:'Workflow',input:{name:workflow}}]),
      record('w2','w1','user',[{type:'tool_result',tool_use_id:'flow',content:'Transcript dir: /owned/workflows/wf_owned'}])].join('\n')+'\n',{mode:0o600});
    await writeFile(join(run,'wf_owned.json'),JSON.stringify({workflowName:workflow,status:'running',phases:[{title:'Plan'}],
      workflowProgress:[{type:'workflow_agent',agentId:'wa1',label:workflowAgent,state:'progress',phaseTitle:'Plan',tokens:1200,toolCalls:3}]}),{mode:0o600});
  }
  /**
   * What the Agent view and the usage item need on a stock Herdr: a Claude agent in one tab, and in the focused tab a Codex agent
   * with a conversation (a session file under HOME) whose pane records what it is sent (the receiver run under the name `codex`).
   * Herdr admits a lifecycle report only while it detects the agent, so each pane runs a process of that name. The host also gets a
   * recorded account report, which the companion reads through the external `ai-usagebar` command, so no provider is asked.
   */
  async startAgents() {
    const {ssh}=this,{workspaceId}=this.agent!,bin=join(ssh.directory,'bin'),sessions=join(ssh.directory,'.codex','sessions','2026','11','10');
    await mkdir(sessions,{recursive:true,mode:0o700});
    for(const id of [agentsFixture.codexSession,agentsFixture.blockedSession]) {
      const records=[{type:'session_meta',payload:{id,history_mode:'legacy'}},{type:'event_msg',payload:{type:'user_message',message:agentsFixture.prompt}},{type:'event_msg',payload:{type:'agent_message',message:agentsFixture.reply}}];
      await writeFile(join(sessions,`rollout-2026-11-10T00-00-00-${id}.jsonl`),records.map(row=>JSON.stringify(row)).join('\n')+'\n',{mode:0o600});
    }
    await this.writeClaudeWorkflow();
    await symlink('/bin/sleep',join(bin,'claude'));
    const startPane=async(agent:'codex'|'claude',session:string,tab:string,focus:boolean,start:(pane:string)=>Promise<unknown>,status?:string)=>{
      const pane=JSON.parse(await this.run(['tab','create','--workspace',workspaceId,'--cwd',ssh.directory,'--label',tab,focus?'--focus':'--no-focus'])).result.root_pane.pane_id as string;
      await start(pane);
      const deadline=Date.now()+10_000;
      while(!JSON.parse(await this.run(['api','snapshot'])).result.snapshot.agents.some((row:{pane_id:string;agent:string})=>row.pane_id===pane && row.agent===agent)) {
        if(Date.now()>deadline)throw new Error(session===undefined?'Owned agent stand-in was not detected':'Owned agent session was not published');
        await delay(100);
      }
      // Herdr reads a blocked title only on a pane in front, so the pane is waited for before the next tab takes the focus.
      while(status && JSON.parse(await this.run(['api','snapshot'])).result.snapshot.agents.find((row:{pane_id:string})=>row.pane_id===pane)?.agent_status!==status) {
        if(Date.now()>deadline+10_000)throw new Error('Owned agent stand-in did not reach '+status);
        await delay(100);
      }
      await this.run(['pane','report-agent',pane,'--source','herdr:'+agent,'--agent',agent,'--state','idle']);
      if(agent==='claude')await this.run(['pane','report-agent-session',pane,'--source','herdr:claude','--agent','claude','--agent-session-id',session]);
    };
    const receiver=(name:string,session:string,prefix='')=>(pane:string)=>this.startCodexReceiver(pane,join(ssh.directory,name),session,prefix);
    // A tab with no agent, to show the bar of a pane that has none.
    await this.run(['tab','create','--workspace',workspaceId,'--cwd',ssh.directory,'--label',agentsFixture.shellTab,'--no-focus']);
    await startPane('claude',agentsFixture.claudeSession,agentsFixture.claudeTab,false,pane=>this.run(['pane','run',pane,`exec ${quote(join(bin,'claude'))} 86400`]));
    // Herdr refuses a prompt for an agent that waits for an answer, which is how a send fails on a real host. Codex says so in its terminal title.
    await startPane('codex',agentsFixture.blockedSession,agentsFixture.blockedTab,true,receiver(agentsFixture.blockedReceiver,agentsFixture.blockedSession,"printf '\\033]0;Action Required\\007'; "),'blocked');
    await startPane('codex',agentsFixture.codexSession,agentsFixture.codexTab,true,receiver(agentsFixture.receiver,agentsFixture.codexSession));
    const config=join(ssh.environment!.XDG_CONFIG_HOME!,'lazysh');await mkdir(config,{recursive:true,mode:0o700});
    await writeFile(join(config,'account-usage.toml'),'# The companion asks the stand-in ai-usagebar, which prints a recorded report, instead of the providers.\n[context]\nenabled = false\n[notifications]\nenabled = false\n',{mode:0o600});
    await writeFile(join(bin,'ai-usagebar'),`#!/bin/sh\n# A report older than ten minutes is stale and the bar adds "stale" to it, so it is stamped when the companion asks, not when the host was set up.\nsed "s/@NOW@/$(date -u +%Y-%m-%dT%H:%M:%SZ)/g" <<'REPORT'\n${JSON.stringify(agentsFixture.usage())}\nREPORT\n`,{mode:0o700});
  }
  async expectNavigationBytes(expected=Buffer.alloc(0)) {
    if(!this.navigation)throw new Error('Owned navigation topology required');
    await this.expectBytes(expected);
    for(const {directory,receiver} of this.navigationReceivers)await this.expectBytes(Buffer.alloc(0),join(directory,'received-bytes'),receiver);
  }
  /** Only the owned RPC socket moves; the original GUI display remains attached. */
  async withReplacementSocket(exercise:()=>Promise<void>) {
    const source=this.navigation?.source;
    if(!source||!await this.server?.liveIdentity())throw new Error('Owned original Herdr server and source required');
    const name='owned-replacement',root=this.ssh.directory,directory=join(root,name);
    await mkdir(directory,{mode:0o700});
    const replacement=this.ssh.herdrServer(['--session',name,'server']);
    let receiver:OwnedPid|undefined;
    try {
      await this.awaitServer(replacement,name);
      await this.run(['workspace','create','--focus','--label','OWNED_REPLACEMENT','--cwd',directory],name);
      const pane=await this.navigationTarget(name);
      if(pane.paneId!==source.paneId)throw new Error('Replacement did not reuse the original owned pane ID');
      receiver=await this.startReceiver(pane.paneId,directory,undefined,undefined,undefined,name);
      const original=await ownedHistorySocket(root,this.name),other=await ownedHistorySocket(root,name);
      const held=original+'.held-'+this.ssh.nonce;
      await rename(original,held);
      try {
        await rename(other,original);
        try {
          await exercise();
          await this.expectBytes(Buffer.alloc(0),join(directory,'received-bytes'),receiver);
        } finally {await rename(original,other);}
      } finally {await rename(held,original);}
    } finally {
      await stopOwnedTree(replacement,'Herdr',true);
      if(receiver && await this.receiverAlive(receiver))throw new Error('Owned replacement receiver survived teardown');
    }
  }
  /** Interactive clients attached to this session now, read from /proc. The app's SSH channel runs one for its display. */
  managedBinaryPath() {
    return join(this.ssh.environment!.XDG_DATA_HOME??join(this.ssh.directory,'.local','share'),'lazysh','herdr','herdr');
  }

  async installManagedBinary(source:string) {
    const managed=this.managedBinaryPath();
    await mkdir(dirname(managed),{recursive:true,mode:0o700});
    await copyFile(source,managed);
    await chmod(managed,0o700);
    return managed;
  }

  async displayClients(binary=join(this.ssh.directory,'bin/herdr'),mode:HerdrDisplayMode='unguarded') {
    return runningHerdrDisplayClients(binary,this.name,mode);
  }
  private async bytesNow(path:string) {return readFile(path).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return Buffer.alloc(0);throw error;});}
  /**
   * One host sample for the restore case (stock navigation topology): the original server and all three receivers are alive, the
   * two receivers nobody types into hold nothing, and the source receiver holds what was typed or a leading part of it (the app's
   * paste arrives in pieces), never anything else. Returns the attached display clients and whether all of it has arrived. Never waits.
   */
  async observeRestore(typed:string, suffix='') {
    if(!this.navigation)throw new Error('Owned navigation topology required');
    if(!await this.server?.liveIdentity())throw new Error('Owned Herdr server identity changed');
    for(const receiver of [this.receiver,...this.navigationReceivers.map(item=>item.receiver)])
      if(!await this.receiverAlive(receiver))throw new Error('Owned receiver identity changed');
    for(const {directory} of this.navigationReceivers)
      if((await this.bytesNow(join(directory,'received-bytes'))).length)throw new Error('Owned receiver bytes differ');
    const received=await this.bytesNow(this.bytes),expected=Buffer.from(typed+'\r'+suffix);
    if(received.length>expected.length || !expected.subarray(0,received.length).equals(received))throw new Error('Owned receiver bytes differ');
    return {clients:await this.displayClients(),typed:received.length===expected.length};
  }
  /** Whether the source receiver holds exactly the bytes typed through the app, waiting for them to land. */
  async restoreBytesHold(typed:string) {
    return this.expectBytes(Buffer.from(typed+'\r')).then(()=>true,()=>false);
  }
  private async receiverAlive(receiver=this.receiver) {
    const current=receiver && await identity(receiver.pid);
    return !!current && current.start===receiver?.start && !['Z','X'].includes(current.state);
  }
  async expectBytes(expected:Buffer,path=this.bytes,receiver=this.receiver) {
    const deadline=performance.now()+3000;
    while(true) {
      const file=await open(path,'r').catch(error=>{
        if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;
        throw error;
      });
      if(!file){if(performance.now()>=deadline)throw new Error('Owned receiver output missing');await delay(10);continue;}
      let received:Buffer;
      try {
        const bytes=Buffer.alloc(expected.length+1);
        const {bytesRead}=await file.read(bytes,0,bytes.length,0);
        received=bytes.subarray(0,bytesRead);
      } finally {await file.close();}
      if(received.equals(expected))break;
      if(received.length>expected.length || performance.now()>=deadline)throw new Error('Owned receiver bytes differ');
      await delay(10);
    }
    if(!await this.receiverAlive(receiver))throw new Error('Owned receiver identity changed');
  }
  private async historyRead(offset?:number):Promise<any> {
    const pane=this.historyPane;
    if(!pane || !await this.server?.liveIdentity())throw new Error('Owned history unavailable');
    const historySocket=await ownedHistorySocket(this.ssh.directory,this.name);
    return new Promise((resolve,reject)=>{
      const socket=createConnection(historySocket);let bytes=Buffer.alloc(0),settled=false;
      const finish=(value?:unknown)=>{
        if(settled)return;settled=true;clearTimeout(timer);socket.destroy();
        if(value)resolve(value);else reject(new Error('Owned history API failed'));
      };
      const timer=setTimeout(()=>finish(),3000);
      socket.on('error',()=>finish());socket.on('end',()=>finish());
      socket.on('connect',()=>socket.write(JSON.stringify({id:'owned-history',
        method:offset===undefined?'pane.read':'pane.scroll',params:offset===undefined?
          {pane_id:pane.paneId,source:'visible',lines:1000,format:'text',strip_ansi:true}:
          {pane_id:pane.paneId,offset_from_bottom:offset}})+'\n'));
      socket.on('data',data=>{
        if(typeof data==='string' || bytes.length+data.length>65536 || data.includes(0)){finish();return;}
        bytes=Buffer.concat([bytes,data]);
        const end=bytes.indexOf(10);if(end<0)return;
        try {
          if(end!==bytes.length-1)throw new Error();
          const frame=JSON.parse(bytes.subarray(0,end).toString('utf8'));
          if(frame.id!=='owned-history' || frame.error || frame.result?.type!==(offset===undefined?'pane_read':'pane_info'))throw new Error();
          finish(frame.result);
        } catch {finish();}
      });
    });
  }
  // Offset writes are for the real host contract owner only, never the Android swipe action.
  async history(offset?:number, allowExistingBytes=false) {
    const pane=this.historyPane;
    if(!pane || (offset!==undefined && (!Number.isSafeInteger(offset) || offset<0 || offset>512)))
      throw new Error('Owned history request invalid');
    const ledger=join(this.ssh.directory,'scroll','received-bytes');
    let expected=Buffer.alloc(0);
    if(allowExistingBytes) {
      // A previous Appium worker may have intentionally delivered a toolbar key. Preserve its ledger, including across a reset.
      const file=await open(ledger,'r');
      try {
        const buffer=Buffer.alloc(65537),{bytesRead}=await file.read(buffer,0,buffer.length,0);
        if(bytesRead>65536)throw new Error('Owned receiver bytes differ');
        expected=buffer.subarray(0,bytesRead);
      } finally {await file.close();}
      await this.expectBytes(expected,ledger,this.historyReceiver);
    }
    if(offset!==undefined)await this.historyRead(offset);
    const info=JSON.parse(await this.run(['pane','get',pane.paneId])).result?.pane;
    const read=(await this.historyRead()).read;
    if(!info || info.pane_id!==pane.paneId || info.terminal_id!==pane.terminalId || info.tab_id!==pane.tabId
      || info.workspace_id!==pane.workspaceId || !read || read.pane_id!==pane.paneId || read.tab_id!==pane.tabId
      || read.workspace_id!==pane.workspaceId || read.source!=='visible' || read.format!=='text' || read.truncated!==false
      || typeof read.text!=='string' || Buffer.byteLength(read.text)>65536
      || !info.scroll || ![info.scroll.offset_from_bottom,info.scroll.max_offset_from_bottom,info.scroll.viewport_rows]
        .every(value=>Number.isSafeInteger(value) && value>=0 && value<=65536)
      || info.scroll.viewport_rows===0 || info.scroll.offset_from_bottom>info.scroll.max_offset_from_bottom)
      throw new Error('Owned history observation invalid');
    await this.expectBytes(expected,ledger,this.historyReceiver);
    const rows=read.text.split('\n').map((line:string)=>line.trim());
    const old=rows.flatMap((line:string)=>{const match=/^OLD([0-9]{3})$/.exec(line);return match && Number(match[1])<=511?[Number(match[1])]:[];});
    return {offset:info.scroll.offset_from_bottom,max:info.scroll.max_offset_from_bottom,rows:info.scroll.viewport_rows,
      oldRows:rows.filter((line:string)=>/^OLD[0-9]{3}$/.test(line)).length,newTail:rows.includes('NEW512'),synthetic:{oldMin:old.length?Math.min(...old):null,oldMax:old.length?Math.max(...old):null,newestRow:rows.indexOf('NEW512')}};
  }
  async historyDiagnostic(allowExistingBytes=false) {
    const scope='post-instrumentation-pre-host-stop';
    let stage:'history-read'|'focus-read'='history-read';
    try {
      const read=()=>allowExistingBytes?this.history(undefined,true):this.history();
      const {offset,max,rows,oldRows,newTail,synthetic}=await read();
      // Each sample obtains pane.get before pane.read. The second get brackets
      // the first read, but matching offsets alone do not prove quiescence.
      const after=await read();
      const offsetStability=after.offset===offset && after.max===max && after.rows===rows?'same':'changed';
      const markerSummaryStability=after.oldRows===oldRows && after.newTail===newTail && JSON.stringify(after.synthetic)===JSON.stringify(synthetic)?'same':'changed';
      stage='focus-read';
      const focused=JSON.parse(await this.run(['api','snapshot'])).result.snapshot.focused_pane_id;
      if(typeof focused!=='string'||!focused||focused.length>128||/[\x00-\x1f\x7f-\x9f]/.test(focused))return {scope,state:'unavailable',stage};
      return {scope,state:'available',offset,max,rows,oldRows,newTail,synthetic,offsetStability,markerSummaryStability,
        focusHistory:focused===this.historyPane?.paneId,focusOriginal:focused===this.agent?.paneId};
    } catch(error) {return {scope,state:'unavailable',stage:stage==='focus-read'?stage:herdrHistoryFailureStage(error)};}
  }
  async expectHistoryScrolled(focused=this.agent?.paneId) {
    const sample=await this.history();
    if(sample.offset<=0 || sample.oldRows===0 || sample.newTail
      || JSON.parse(await this.run(['api','snapshot'])).result.snapshot.focused_pane_id!==focused)
      throw new Error('Owned remote history did not scroll and restore');
  }
  private zooms:boolean[]=[];
  private focuses:string[]=[];
  /** One host sample of the panel-made split's zoom flag and the focus in its workspace while the app runs; only changes are kept. */
  async observeZoom(label:string) {
    const snapshot=JSON.parse(await this.run(['api','snapshot'])).result.snapshot;
    const focus=herdrFocusIn(snapshot,label);
    if(focus!==undefined && focus!==this.focuses.at(-1)) {
      if(this.focuses.length>=16)throw new Error('Owned Herdr focus history exceeded');
      this.focuses.push(focus);
    }
    const zoomed=herdrSplitZoom(snapshot,label);
    if(zoomed===undefined || zoomed===this.zooms.at(-1))return;
    if(this.zooms.length>=8)throw new Error('Owned Herdr zoom history exceeded');
    this.zooms.push(zoomed);
  }
  /** The panel zoomed the split, then one pinch restored it and the next zoomed it again. */
  verifyPinchZoom() {
    if(!this.zooms.join().endsWith('true,false,true'))throw new Error('Owned Herdr pinch unzoom and zoom were not observed');
  }
  /** The two-finger swipes and the short header pull moved Herdr's own focus between the split's panes and the two tabs. */
  verifyGestures() {
    if(!herdrGestureFocusVerified(this.focuses))throw new Error(`Owned Herdr pane swipes, tab swipes and header pull were not observed: ${this.focuses.join(' ')}`);
  }
  /**
   * The Android Herdr panel created a workspace in the fixture directory, renamed it, split its pane, zoomed it and created a tab in it.
   * Herdr itself is read back: the labels, directories, pane and tab counts and zoom flag, with the three navigation workspaces and panes kept.
   */
  async verifyPanelActions(created:string,renamed:string,tab:string) {
    const snapshot=JSON.parse(await this.run(['api','snapshot'])).result.snapshot;
    if((snapshot.workspaces as Record<string,unknown>[]).some(value=>value.label===created))throw new Error('Owned Herdr panel rename was not observed');
    const rows=herdrPanelRows(snapshot,renamed,tab);
    const directory=await realpath(this.ssh.directory);
    for(const cwd of [...rows.paneCwds,...rows.createdTab.paneCwds])if(typeof cwd!=='string' || await realpath(cwd)!==directory)throw new Error('Owned Herdr panel directory differs');
    const labels=(snapshot.workspaces as Record<string,unknown>[]).map(value=>value.label).sort();
    if(JSON.stringify(labels)!==JSON.stringify([renamed,'HERDR_'+this.ssh.nonce,'NAV_WORKSPACE_'+this.ssh.nonce].sort()) || snapshot.panes.length!==6 || snapshot.tabs.length!==5)
      throw new Error('Owned Herdr panel changed an original workspace');
  }
  /** Ids from the real server: the reported agent and the second tab's pane (outside navigation mode). */
  get targets() {
    if(!this.agent || !this.historyPane)throw new Error('Owned Herdr targets required');
    return {agent:this.agent,history:this.historyPane};
  }
  metadata() {
    if(!this.agent || !this.agentContext)throw new Error('Owned Herdr agent report required');
    return {name:this.name,transcript:this.transcript,record:this.record,draft:this.draft,agent:this.agent,agentContext:this.agentContext,...(this.navigation?{navigation:this.navigation}:{history:this.historyPane})};
  }
  async stop() {
    if(this.stopped)return;
    await stopOwnedServer(this.ssh,this.server,'Herdr',async()=>await this.receiverAlive() || await this.receiverAlive(this.historyReceiver)
      || (await Promise.all(this.agentReceivers.map(receiver=>this.receiverAlive(receiver)))).some(Boolean)
      || (await Promise.all(this.navigationReceivers.map(({receiver})=>this.receiverAlive(receiver)))).some(Boolean));
    this.stopped=true;
  }
}
export function herdrTools(binaryVariable: 'LAZYSH_TEST_HERDR' | 'LAZYSH_TEST_HERDR_GUARDED' | 'LAZYSH_TEST_HERDR_MANAGED' = 'LAZYSH_TEST_HERDR'):HerdrTools {
  const herdrBinary=process.env[binaryVariable];
  const agentBinary=process.env.LAZYSH_TEST_AGENT_BIN;
  const receiverBinary=process.env.LAZYSH_TEST_RECEIVER_BIN;
  if(!herdrBinary || !agentBinary || !receiverBinary)throw new Error('Explicit current-source Herdr and companion binaries required');
  return {herdrBinary,agentBinary,receiverBinary};
}
