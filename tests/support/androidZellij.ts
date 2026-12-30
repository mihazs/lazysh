import {constants} from 'node:fs';
import {open,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {SshFixture,companionFixtureBudget} from './sshFixture';
import {OUTPUT_LIMIT,type OwnedProcess} from './ownedProcess';

type ActiveTab=0|1|null;
const tabNames=['alpha','beta'] as const;
const restoreViewport=['dump-screen','--pane-id','terminal_1'];

/** The active tab of one bounded `list-tabs --json` readback; null while no client is attached. Anything but the owned two tabs is a changed topology. */
export function zellijActiveTab(text:string):ActiveTab {
  let tabs:unknown;
  try{tabs=JSON.parse(text);}catch{throw new Error(`Owned Zellij topology changed (unreadable, ${text.length} bytes)`);}
  if(text.length>16384)throw new Error('Owned Zellij topology changed (readback too large)');
  if(!Array.isArray(tabs) || tabs.length!==2)throw new Error('Owned Zellij topology changed (expected two tabs)');
  if(tabs.some((tab,index)=>tab?.position!==index))throw new Error('Owned Zellij topology changed (unexpected tab positions)');
  if(tabs.some((tab,index)=>tab.name!==tabNames[index]))throw new Error('Owned Zellij topology changed (unexpected tab names)');
  if(tabs.some(tab=>typeof tab.active!=='boolean'))throw new Error('Owned Zellij topology changed (invalid active flags)');
  const active=tabs.filter(tab=>tab.active);
  if(active.length>1)throw new Error('Owned Zellij topology changed (multiple active tabs)');
  return active.length?active[0].position:null;
}
/** A busy session can answer one readback with nothing readable, or with a failed command; only an answer or failure that stays across several samples counts. */
async function readSettled<T>(read:()=>Promise<string>,parse:(text:string)=>T,attempts=10):Promise<T> {
  for(let attempt=1;;attempt++) {
    try{return parse(await read());}
    catch(error){if(attempt>=attempts)throw error;await delay(25);}
  }
}
export function zellijActiveTabSettled(read:()=>Promise<string>,attempts?:number) {
  return readSettled(read,zellijActiveTab,attempts);
}
/** The focused pane of each attached client in one `list-clients` readback: a header row, then one row per client. */
export function zellijClientPanes(text:string) {
  const unreadable=()=>new Error(`Owned Zellij client list unreadable (${text.length} bytes)`);
  if(text.length>16384)throw unreadable();
  const [header,...rows]=text.trim().split('\n');
  if(!/^CLIENT_ID\s+ZELLIJ_PANE_ID\s+RUNNING_COMMAND\s*$/.test(header))throw unreadable();
  const panes:string[]=[];
  for(const row of rows){
    if(!row.trim())continue;
    const [client,pane]=row.trim().split(/\s+/,2);
    const paneId=/^(?:terminal|plugin)_(\d+)$/.exec(pane??'')?.[1];
    // The running command can contain unescaped newlines, so an extra line is not necessarily a client.
    if(!/^\d+$/.test(client)||!paneId||Number(client)>0xffffffff||Number(paneId)>0xffffffff)throw unreadable();
    panes.push(pane);
  }
  return panes;
}
export function zellijClientCount(text:string) {
  return zellijClientPanes(text).length;
}
export function zellijClientCountSettled(read:()=>Promise<string>) {
  return readSettled(read,zellijClientCount);
}
/**
 * Zellij before 0.46.0 can drop its reply (zellij-org/zellij#5630): `dump-screen` then succeeds with no bytes although the pane
 * is intact (#3198). Only that is asked again. A readable screen, even a blank one (it has its newline), is the verdict.
 */
export async function zellijScreenSettled(read:()=>Promise<string>,attempts=10) {
  let screen=await read();
  for(let attempt=1;screen===''&&attempt<attempts;attempt++){await delay(25);screen=await read();}
  return screen;
}
/** Preserve only a closed result, never client rows, stderr details or paths. */
export async function zellijFailureClientReceipt(start:()=>OwnedProcess|Promise<OwnedProcess>) {
  let command:OwnedProcess|undefined;
  let output:string;
  try {
    command=await start();
    output=await command.finish('owned Zellij failure route',3000);
  }catch{
    const missing=command?.child.exitCode===1&&[command.stdout.trim(),command.stderr.trim()].includes('There is no active session!');
    return {state:missing?'no-session':'unavailable'};
  }
  try{return {state:'count',clients:zellijClientCount(output)};}
  catch{return {state:'unreadable'};}
}
/**
 * Attach, numbered Tab 2, tab-close detach, reattach on the remembered tab, numbered Tab 1, Jump To tab 2 and the final detach.
 * With `gestures`, a short header pull and then a two-finger swipe select the next tab before that detach.
 */
export function zellijTabHistoryVerified(history:readonly ActiveTab[],gestures=false) {
  const expected:ActiveTab[]=[null,0,1,null,1,0,1,...(gestures?[0,1] as const:[]),null];
  return history.length===expected.length && expected.every((tab,index)=>history[index]===tab);
}

/** Count only known messages in the owned Zellij 0.45.1 log. PTY I/O errors also occur during successful detach. */
async function ownedZellijLog(directory:string) {
  const unavailable={state:'unavailable'} as const;
  try {
    const file=await open(join(directory,'tmp',`zellij-${process.getuid?.()}`,'zellij-log','zellij.log'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await file.stat();
      if(!info.isFile() || info.uid!==process.getuid?.())return unavailable;
      const buffer=Buffer.alloc(8192);
      const position=Math.max(0,info.size-buffer.length);
      const {bytesRead}=await file.read(buffer,0,buffer.length,position);
      const lines=buffer.toString('utf8',0,bytesRead).split('\n').slice(position?1:0);
      return {state:'available' as const,truncated:position>0,
        serverStarts:lines.filter(line=>/^INFO +\|zellij_server +\|.+: Starting Zellij server! *$/.test(line)).length,
        clientStarts:lines.filter(line=>/^INFO +\|zellij_client +\|.+: Starting Zellij client! *$/.test(line)).length,
        clientExits:lines.filter(line=>/^INFO +\|zellij_client +\|.+: Bye from Zellij! *$/.test(line)).length,
        clientDisconnects:lines.filter(line=>/^ERROR +\|zellij_client +\|.+: Lost connection to the Zellij server *$/.test(line)).length,
        slowClients:lines.filter(line=>/^WARN +\|zellij_server::os_input_o\|.+: client \d+ is processing server messages too slow *$/.test(line)).length};
    } finally {await file.close();}
  } catch {return unavailable;}
}

function restoreMarkerState(sample:PromiseSettledResult<string>,marker:string) {
  if(sample.status==='rejected')return 'unavailable';
  if(sample.value.includes(marker))return 'present';
  if(sample.value.length>=OUTPUT_LIMIT)return 'bounded';
  return sample.value.trim()?'missing':'empty';
}

function restorePaneMapping(sample:PromiseSettledResult<string>) {
  if(sample.status==='rejected' || sample.value.length>=OUTPUT_LIMIT)return 'unavailable';
  try {
    const rows:unknown=JSON.parse(sample.value);
    if(!Array.isArray(rows) || rows.some(row=>!row || typeof row.is_plugin!=='boolean'))return 'unavailable';
    const terminals=rows.filter(row=>!row.is_plugin);
    return terminals.length===tabNames.length && tabNames.every((name,id)=>
      terminals.some(row=>row.id===id && row.tab_position===id && row.tab_name===name))?'expected':'changed';
  } catch {return 'unavailable';}
}

type DetachedMarkerReceipt={
  viewport:ReturnType<typeof restoreMarkerState>;
  scrollback:ReturnType<typeof restoreMarkerState>;
  mapping:ReturnType<typeof restorePaneMapping>;
};

/** Keep the first detached viewport verdict. Supplemental reads only classify a failure. */
export async function zellijDetachedMarker(
  read:(args:string[])=>Promise<string>,marker:string,report:(receipt:DetachedMarkerReceipt)=>void,
) {
  const screen=(args:string[])=>zellijScreenSettled(()=>read(args));
  const [viewport]=await Promise.allSettled([screen(restoreViewport)]);
  const state=restoreMarkerState(viewport,marker);
  if(state==='present')return true;
  const [scrollback,panes]=await Promise.allSettled([
    screen([...restoreViewport,'--full']),read(['list-panes','--tab','--json']),
  ]);
  try {
    report({viewport:state,scrollback:restoreMarkerState(scrollback,marker),mapping:restorePaneMapping(panes)});
  } catch {/* A diagnostic failure must leave the first viewport verdict intact. */}
  if(viewport.status==='rejected')throw viewport.reason;
  return false;
}

// The session is created through the fixture's own sshd, so its server lives in sshd's
// private PID namespace and retiring SSH retires it with every pane it started.
export class ZellijFixture {
  readonly name:string;
  private history:ActiveTab[]=[];
  private zooms:boolean[]=[false];
  private panes:string[]=[];
  private constructor(readonly ssh:SshFixture,private readonly markers:Record<(typeof tabNames)[number],string>,name?:string) {this.name=name??`owned-zellij-${ssh.nonce.slice(0,12)}`;}
  /** `name` fixes the session's name for a saved host that must name it before the fixture exists. */
  static async start(binary=process.env.LAZYSH_TEST_ZELLIJ,name?:string) {
    if(!binary || !binary.startsWith('/'))throw new Error('Explicit pinned Zellij binary required');
    const ssh=await SshFixture.start(undefined,{privateTtyGroup:true,zellijBinary:binary,shellSeconds:companionFixtureBudget/1000});
    const markers={alpha:`ZELLIJ_ALPHA_${ssh.nonce}`,beta:`ZELLIJ_BETA_${ssh.nonce}`};
    const owned=new ZellijFixture(ssh,markers,name);
    try {
      const version=(await ssh.zellij(['--version'])).trim();
      if(version!=='zellij 0.45.1')throw new Error('Owned Zellij version unavailable');
      console.log(`Owned Android Zellij fixture ${version}`);
      // One command pane per tab; each records every start so a restarted pane is detectable, and borderless keeps its title out of the screen.
      const tab=(name:(typeof tabNames)[number])=>`tab name="${name}" { pane command="sh" borderless=true { args "-c" "echo started >> '${owned.starts(name)}'; echo '${markers[name]}'; exec sleep 3600"; }; }`;
      await writeFile(join(ssh.directory,'config','zellij','layouts','owned.kdl'),`layout {\n${tabNames.map(tab).join('\n')}\n}\n`,{mode:0o600});
      await (await ssh.client(true,`zellij attach --create-background '${owned.name}' options --default-layout owned`)).finish('owned Zellij session creation',10_000);
      const deadline=performance.now()+10_000;
      while(true) {
        if(await owned.read().then(()=>true,()=>false))break;
        if(performance.now()>=deadline)throw new Error('Owned Zellij startup deadline');
        await delay(50);
      }
      for(const name of tabNames)await owned.waitStarted(name,deadline);
      return owned;
    } catch(error) {
      try{await owned.stop();}catch{console.error('Owned Zellij startup cleanup also failed');}
      throw error;
    }
  }
  private starts(name:(typeof tabNames)[number]) {return join(this.ssh.directory,`starts-${name}`);}
  private async waitStarted(name:(typeof tabNames)[number],deadline:number) {
    while(await readFile(this.starts(name),'utf8').catch(()=>'')!=='started\n') {
      if(performance.now()>=deadline)throw new Error('Owned Zellij pane start unavailable');
      await delay(25);
    }
  }
  private listTabs() {return this.ssh.zellij(['--session',this.name,'action','list-tabs','--json']);}
  private read() {return zellijActiveTabSettled(()=>this.listTabs());}
  /** One host sample of the session's own active tab, the client's focused pane and whether any tab has a zoomed pane; only changes are kept. */
  async observe() {
    let tabs='';
    const active=await zellijActiveTabSettled(async()=>tabs=await this.listTabs());
    const zoomed=(JSON.parse(tabs) as {is_fullscreen_active?:unknown}[]).some(tab=>tab.is_fullscreen_active===true);
    const [pane]=active===null?[]:await readSettled(()=>this.ssh.zellij(['--session',this.name,'action','list-clients']),zellijClientPanes);
    if(pane!==undefined && this.panes.at(-1)!==pane) {
      if(this.panes.length>=16)throw new Error('Owned Zellij pane history exceeded');
      this.panes.push(pane);
    }
    if(this.zooms.at(-1)!==zoomed) {
      if(this.zooms.length>=8)throw new Error('Owned Zellij zoom history exceeded');
      this.zooms.push(zoomed);
    }
    if(this.history.at(-1)!==active) {
      if(this.history.length>=12)throw new Error('Owned Zellij attach history exceeded');
      this.history.push(active);
    }
  }
  /** Closed numeric evidence only; never pane text, paths or process IDs. */
  diagnostic() {return {schemaVersion:1,history:[...this.history],tabs:tabNames.length};}
  /** Sample both known routes after instrumentation reports failure, not at the original click. */
  async failureClientRoutes() {
    if(!/^owned-zellij-[a-f0-9]{12}$/.test(this.name))throw new Error('Owned Zellij session required');
    const [fixture,ssh]=await Promise.all([
      zellijFailureClientReceipt(()=>this.ssh.zellijProcess(['--session',this.name,'action','list-clients'])),
      zellijFailureClientReceipt(()=>this.ssh.client(true,`zellij --session ${this.name} action list-clients`)),
    ]);
    return {schemaVersion:1,scope:'post-instrumentation-failure',fixture,ssh};
  }
  async failureDiagnostic() {return {...this.diagnostic(),schemaVersion:2,log:await ownedZellijLog(this.ssh.directory)};}
  async verifyDetachedAndReattached(gestures=false) {
    const deadline=performance.now()+5000;
    while(true) {
      await this.observe();
      if(this.history.at(-1)===null || performance.now()>=deadline)break;
      await delay(25);
    }
    if(!zellijTabHistoryVerified(this.history,gestures))throw new Error(`Owned Zellij attach, numbered tabs${gestures?', header pull, two-finger swipe':''} and detach were not observed`);
    // The original command panes ran exactly once: no detach, reattach or tab switch restarted them.
    await this.checkOriginal();
  }
  /** One pinch zoomed a pane and the next one restored it, as the session itself reported them. */
  verifyPinchZoom() {
    if(this.zooms.join()!=='false,true,false')throw new Error('Owned Zellij pinch zoom and unzoom were not observed');
  }
  /** After the split focused its new pane, one two-finger swipe moved the client to the other pane and the next one back. */
  verifyPaneSwipes() {
    // The split's new pane appears once, so only both swipes make the last four alternate between two panes.
    const [before,split,other,back]=this.panes.slice(-4);
    if(back===undefined || before!==other || split!==back || other===split)throw new Error(`Owned Zellij two-finger pane swipes were not observed: ${this.panes.join(' ')}`);
  }
  private async checkOriginal() {
    if((await this.ssh.zellij(['list-sessions','--short','--no-formatting'])).trim()!==this.name)throw new Error('Owned Zellij sessions changed');
    // Each command pane started exactly once: its shell is the original process, not a restarted one.
    for(const name of tabNames)if(await readFile(this.starts(name),'utf8')!=='started\n')throw new Error('Owned Zellij pane restarted');
  }
  /** One restore sample: the original session and panes are intact; returns the attached display clients. */
  async observeRestore() {
    await this.read();
    await this.checkOriginal();
    return {clients:await zellijClientCountSettled(()=>this.ssh.zellij(['--session',this.name,'action','list-clients']))};
  }
  private screen(args:string[]) {return zellijScreenSettled(()=>this.ssh.zellij(['--session',this.name,'action',...args]));}
  /** Closed facts sampled while the initial display is still attached. */
  async initialRestoreDiagnostic() {
    const active=await this.read();
    await this.checkOriginal();
    const screen=await this.screen(['dump-screen','--pane-id','terminal_0']);
    return {active,alphaPresent:screen.includes(this.markers.alpha)};
  }
  /** Whether the second tab's pane (`terminal_1`, the one the restore cases type into) still shows `text`. */
  async paneHolds(text:string) {return (await this.screen(restoreViewport)).includes(text);}
  detachedPaneHolds(text:string,report:(receipt:DetachedMarkerReceipt)=>void) {
    return zellijDetachedMarker(args=>this.ssh.zellij(['--session',this.name,'action',...args]),text,report);
  }
  metadata() {return {name:this.name,tabs:tabNames.map((name,position)=>({position,name,marker:this.markers[name]}))};}
  private stopping:Promise<void>|undefined;
  /** Idempotent: every caller observes the one teardown's result. */
  stop() {return this.stopping??=this.ssh.stop();}
}
